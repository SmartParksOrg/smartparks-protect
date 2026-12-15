"""History a platform kept, brought in after a source is connected (decision D484).

A platform that stores what its devices sent can hand it back for the time before Protect
listened. Where it kept the uplinks decoded and the device's driver can write the frame again
(`frame_from_decoded`), each stored sample becomes a source event with that frame and goes
through the decoder like a live uplink: the same records under the same canonical keys. The
platform's own record is the payload; `rebuilt_from` in the provider metadata says the frame
is a reconstruction.

Bounded: one call stores at most `budget` samples and says how many wait, so the caller asks
again. A sample whose time a source event of the identity already carries is known and left
out, which makes a second run and the overlap with live uplinks harmless.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from shared.bus import RedisStreamsBus
from shared.connectivity.base import InboundMessage, StoredSample
from shared.connectivity.registry import ADAPTERS
from shared.device_drivers.base import DeviceDriver, SourceEventData
from shared.device_drivers.registry import DRIVERS
from shared.domain.attribution import extend_first_assignments, publish_job
from shared.enums import AcquisitionChannel, IngestionMethod
from shared.ingest import commit_and_publish, data_source_context, store_inbound
from shared.models import DataSource, Device, DeviceType, ExternalIdentity, SourceEvent
from shared.timeutil import EARLIEST_RECORD_TIME
from shared.trace import ApplicationError

#: Samples stored by one call at most.
DEFAULT_BUDGET = 1000
#: Linked identities of one source looked at by one call at most.
MAX_IDENTITIES = 500
#: Source events committed and published together.
CHUNK = 200
REBUILT_FROM = "decoded_history"


@dataclass(slots=True)
class HistoryImport:
    devices: int = 0  # linked devices whose driver can read decoded history
    found: int = 0  # samples the platform holds for them
    known: int = 0  # already in Protect, by their time
    unreadable: int = 0  # fields the driver cannot write as a frame
    imported: int = 0  # stored by this call
    remaining: int = 0  # readable, new, and over this call's budget


def _oldest_record(
    driver: DeviceDriver,
    firmware: str | None,
    todo: list[tuple[StoredSample, int, bytes]],
) -> datetime:
    """The oldest record the samples will give. A fix is older than the uplink that carried
    it, by seconds or, for a position sent again, by days, so the sample's own time is not the
    floor (seen on dev, 2026-12-15: one fix a few seconds before its device's project began)."""
    oldest = todo[0][0].time
    for sample, port, frame in todo:
        try:
            records = driver.decode(
                SourceEventData(
                    id=0,
                    event_type="uplink",
                    payload={},
                    provider_metadata={},
                    network_received_at=sample.time,
                    ingested_at=sample.time,
                    device_attributes={},
                    device_type_settings={},
                    frame=frame,
                    f_port=port,
                    acquisition_channel=AcquisitionChannel.LORAWAN,
                    firmware_version=firmware,
                )
            )
        except ApplicationError:
            continue  # the decoder will say why on the event's trace
        records.drop_before(EARLIEST_RECORD_TIME)
        for group in (records.positions, records.measurements, records.states, records.events):
            oldest = min([oldest, *(r.time for r in group)])
    return oldest


def history_lister(source: DataSource) -> Any:
    """The source's `list_history`, or None when its adapter keeps no history to read."""
    adapter = ADAPTERS.get(source.adapter_key)
    factory = getattr(adapter, "management_connector", None)
    connector = factory(data_source_context(source)) if factory else None
    return getattr(connector, "list_history", None)


async def import_history(
    session: AsyncSession,
    bus: RedisStreamsBus,
    source: DataSource,
    *,
    budget: int = DEFAULT_BUDGET,
) -> HistoryImport:
    result = HistoryImport()
    lister = history_lister(source)
    if lister is None:
        return result
    source_id: uuid.UUID = source.id
    linked = (
        await session.execute(
            select(ExternalIdentity.id, Device.id, DeviceType.driver_key, Device.firmware_version)
            .join(Device, Device.id == ExternalIdentity.device_id)
            .join(DeviceType, DeviceType.id == Device.device_type_id)
            .where(ExternalIdentity.data_source_id == source_id, ~ExternalIdentity.ignored)
            .order_by(ExternalIdentity.external_id)
            .limit(MAX_IDENTITIES)
        )
    ).all()
    for identity_id, device_id, driver_key, firmware in linked:
        driver = DRIVERS.get(driver_key)
        rebuild = getattr(driver, "frame_from_decoded", None)
        if driver is None or rebuild is None:
            continue
        result.devices += 1
        identity = await session.get(ExternalIdentity, identity_id)
        assert identity is not None
        external_id, identity_type = identity.external_id, identity.identity_type
        samples: list[StoredSample] = await lister(external_id, dict(identity.attributes or {}))
        result.found += len(samples)
        if not samples:
            continue
        known = set(
            await session.scalars(
                select(SourceEvent.network_received_at).where(
                    SourceEvent.data_source_id == source_id,
                    SourceEvent.external_identity_id == identity_id,
                    # an identity's events are never older than its source
                    SourceEvent.ingested_at >= source.created_at,
                )
            )
        )
        todo: list[tuple[StoredSample, int, bytes]] = []
        for sample in samples:
            if sample.time in known:
                result.known += 1
                continue
            rebuilt = rebuild(sample.fields)
            if rebuilt is None:
                result.unreadable += 1
                continue
            todo.append((sample, *rebuilt))
        take = todo[: max(budget - result.imported, 0)]
        result.remaining += len(todo) - len(take)
        if not take:
            continue
        # the device gets its history: its only project and entity assignments move back to
        # the oldest record, so the records land in the project (decisions D330 and D395)
        _, jobs = await extend_first_assignments(
            session, device_id, _oldest_record(driver, firmware, todo), reason="history.import"
        )
        last_seen = identity.last_seen_at
        await session.commit()
        for job in jobs:
            await publish_job(bus, job)
        for start in range(0, len(take), CHUNK):
            stored = [
                await store_inbound(
                    session,
                    source,
                    InboundMessage(
                        external_id=external_id,
                        event_type="uplink",
                        payload=sample.raw,
                        acquisition_channel=AcquisitionChannel.LORAWAN,
                        ingestion_method=IngestionMethod.POLLING,
                        provider_metadata={
                            "frame_hex": frame.hex(),
                            "f_port": port,
                            "rebuilt_from": REBUILT_FROM,
                        },
                        network_received_at=sample.time,
                        identity_type=identity_type,
                    ),
                )
                for sample, port, frame in take[start : start + CHUNK]
            ]
            await commit_and_publish(session, bus, stored)
            result.imported += len(stored)
        # storing counts as a sighting now; the device was last heard when it was
        identity = await session.get(ExternalIdentity, identity_id)
        assert identity is not None
        identity.last_seen_at = max(last_seen or take[-1][0].time, take[-1][0].time)
        await session.commit()
    return result
