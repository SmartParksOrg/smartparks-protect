"""Source event to canonical rows (architecture 25, 26, 28.5).

For one source event: select the driver from the device type, decode, resolve the canonical time
per record, compute the canonical key, deduplicate against existing rows (a repeat delivery links
to the existing row and creates nothing), resolve project and entity at the canonical time, write
canonical rows and current state in one transaction, then publish domain events after commit.
Every step lands on the trace the ingest started. Expected failures raise `ApplicationError`
with a code; the bus dead-letters them without retry because a decode failure does not fix
itself.
"""

import base64
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from geoalchemy2.shape import from_shape
from shapely.geometry import Point
from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from shared.bus import RedisStreamsBus, Topic
from shared.config import get_settings
from shared.connectivity.network_location import (
    ESTIMATE_RECORD_TYPES,
    NETWORK_RECORD_TYPE,
    NetworkLocation,
)
from shared.connectivity.satellite import SatelliteSession, estimate_disagreement
from shared.control.batches import feed as feed_setting_batch
from shared.control.commands import (
    apply_provider_signal,
    apply_satellite_delivery,
    interpret_device_records,
)
from shared.curation.clock import correct_on_arrival
from shared.curation.effective import device_fix, effective_geom, effective_time, visible
from shared.device_drivers.base import (
    DecodedEvent,
    DecodedMeasurement,
    DecodedPosition,
    DecodedRecords,
    SourceEventData,
    canonical_key,
    fingerprint,
    lorawan_frame,
    raw_frame,
)
from shared.device_drivers.registry import DRIVERS
from shared.domain.assignments import Attribution, resolve_attribution, resolve_attributions
from shared.domain.contacts import (
    HUMAN_PRESENCE_EVENT,
    HUMAN_PRESENCE_METRIC,
    HUMAN_PRESENCE_NOTE,
    HUMAN_PRESENCE_TITLE,
    Resolver,
    human_presence_description,
    resolver_for,
    scanning_of,
    watches_for_people,
)
from shared.domain.contacts import normalise as normalise_address
from shared.domain.device_settings import record_settings_frame
from shared.domain.fence import (
    FENCE_STATUS_EVENT,
    SEVERITY_OF,
    changed_level,
    recompute_fence,
    status_title,
)
from shared.domain.lp0 import credentials_for, last_counter, remember_counter
from shared.domain.movement import (
    AXES,
    Sample,
    activity_between,
    complete_samples,
    derive_activity,
    fix_moved,
    movement_times,
)
from shared.domain.outliers import ATTRIBUTE as OUTLIER_ATTRIBUTE
from shared.domain.outliers import CONFIRMED_EVENT_TYPE as JUMP_CONFIRMED_EVENT_TYPE
from shared.domain.outliers import EVENT_TYPE as OUTLIER_EVENT_TYPE
from shared.domain.outliers import Outlier, agrees, outlier_of
from shared.domain.reboot import detect_reboots, previous_uptime
from shared.domain.speed import speed_measurements
from shared.domain.static_place import Sighting, place_sightings
from shared.domain.trap import (
    TRAP_ENTITY_TYPE,
    closed_when_active,
    derive_trap,
    previous_closed,
)
from shared.enums import (
    AcquisitionChannel,
    ConnectivityStatus,
    ContactResolution,
    ErrorCode,
    LocationSource,
    ProcessingStatus,
    Severity,
    TraceStatus,
    ValueType,
)
from shared.geodesy import haversine_m
from shared.logger import get_logger
from shared.models import (
    ConnectivityState,
    Device,
    DeviceContact,
    DeviceCurrentState,
    DeviceStateHistory,
    DeviceType,
    Entity,
    EntityCurrentState,
    Event,
    Measurement,
    Metric,
    Position,
    SourceDelivery,
    SourceEvent,
)
from shared.storage import get_object
from shared.timeutil import (
    EARLIEST_RECORD_TIME,
    clock_ahead,
    clock_behind,
    delivers_live,
    utc_now,
)
from shared.trace import ApplicationError, Tracer

log = get_logger("decoder")

AttributionAt = Callable[[datetime], Awaitable[Attribution]]
# Channels whose deliveries carry a LoRaWAN port: the network, and an offload station's card.
PORTED_CHANNELS = frozenset({AcquisitionChannel.LORAWAN, AcquisitionChannel.LP0})
# Channels whose deliveries are raw frames without a LoRaWAN port (architecture 25.1).
FRAME_CHANNELS = frozenset(
    {AcquisitionChannel.WEBBLE, AcquisitionChannel.LOG_FILE, AcquisitionChannel.IRIDIUM}
)


@dataclass(slots=True)
class Outcome:
    source_event_id: int
    status: ProcessingStatus
    created: dict[str, int] = field(
        default_factory=lambda: {
            "positions": 0,
            "measurements": 0,
            "states": 0,
            "events": 0,
            "contacts": 0,
        }
    )
    duplicates: int = 0
    messages: list[tuple[str, dict[str, Any]]] = field(default_factory=list)
    trace_id: uuid.UUID | None = None
    earliest: datetime | None = None
    latest: datetime | None = None
    firmware_version: str | None = None
    decoder_version: str | None = None
    # records whose device time ran ahead of the delivery (decision D119), kept invalid
    clock_ahead: int = 0
    clock_ahead_seconds: float = 0.0
    #: The device times of the positions and measurements among them: the records a known
    #: clock error may correct on arrival (decision D451).
    clock_ahead_times: set[datetime] = field(default_factory=set)
    # fixes flagged as outliers (decision D221), kept invalid until approved; their times, so
    # the current state skips them
    outliers: int = 0
    outlier_times: set[datetime] = field(default_factory=set)
    #: The times of the frame's valid fixes that lay beyond the jitter bar from the valid fix
    #: before them (decision D363): the fixes' word on movement.
    fix_movement_times: set[datetime] = field(default_factory=set)
    # flagged fixes the next fix confirmed (decision D360): the device moved, the run is valid
    confirmed_jumps: int = 0
    # settings the device reported that changed what Protect knew (decision D229)
    settings_changed: int = 0
    # contacts whose address named more than one device, so they belong to neither (D254)
    ambiguous_contacts: int = 0


async def _previous_fix(
    session: AsyncSession, device_id: uuid.UUID, before: datetime
) -> tuple[float, float, datetime] | None:
    """The device's last valid own fix before `before`, at its effective time and place (a
    fix written earlier in this transaction counts, so a log file is judged in order)."""
    row = (
        await session.execute(
            select(
                func.ST_Y(effective_geom()),
                func.ST_X(effective_geom()),
                effective_time(Position).label("at"),
            )
            .where(
                Position.device_id == device_id,
                effective_time(Position) < before,
                visible(Position),
                device_fix(),
            )
            .order_by(effective_time(Position).desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return None
    return float(row[0]), float(row[1]), row[2]


@dataclass(slots=True)
class _Flagged:
    """A fix flagged as an outlier that the next fix may confirm (decision D360): its point,
    its figures, and where it sits, in this frame (`index` into the rows to insert and
    `event_index` into the frame's events) or in the table (`row`)."""

    point: tuple[float, float, datetime]
    outlier: Outlier
    index: int | None = None
    event_index: int | None = None
    row: Position | None = None


async def _flagged_fix(
    session: AsyncSession, device_id: uuid.UUID, *, after: datetime, before: datetime
) -> _Flagged | None:
    """The device's newest own fix before `before` that waits as a flagged outlier and lies
    after the last valid fix `after`: the one fix the fix at `before` may confirm."""
    row = (
        await session.execute(
            select(
                Position,
                func.ST_Y(effective_geom()),
                func.ST_X(effective_geom()),
                effective_time(Position).label("at"),
            )
            .where(
                Position.device_id == device_id,
                effective_time(Position) < before,
                effective_time(Position) > after,
                Position.valid.is_(False),
                Position.attributes.has_key(OUTLIER_ATTRIBUTE),
                device_fix(),
            )
            .order_by(effective_time(Position).desc())
            .limit(1)
        )
    ).first()
    if row is None:
        return None
    position, lat, lon, at = row
    figures = (position.attributes or {}).get(OUTLIER_ATTRIBUTE) or {}
    try:
        outlier = Outlier.from_attribute(figures)
    except (KeyError, ValueError, TypeError):
        return None  # flagged by an older version without the figures; a person decides
    return _Flagged(point=(float(lat), float(lon), at), outlier=outlier, row=position)


def _jump_event(flagged: _Flagged, confirmed_by: DecodedPosition) -> DecodedEvent:
    """One event for a confirmed jump, at the moment of the flagged fix."""
    return DecodedEvent(
        time=flagged.point[2],
        event_type=JUMP_CONFIRMED_EVENT_TYPE,
        title=flagged.outlier.confirmed_title(),
        severity=Severity.INFO,
        context={
            **flagged.outlier.attribute(
                max_speed_mps=get_settings().outlier_max_speed_mps,
                min_jump_m=get_settings().outlier_min_jump_m,
            ),
            "confirmed_by": confirmed_by.time.isoformat(),
            "record_type": confirmed_by.record_type,
        },
        latitude=flagged.point[0],
        longitude=flagged.point[1],
    )


def _delivery_time(event: SourceEvent, record_time: datetime) -> datetime:
    """The moment a record was delivered, for the clock rules. An offload card's line is
    stamped by the station's clock (decision D324), but a station cannot have received a frame
    before the tracker recorded it: when its reception runs behind the record beyond the
    tolerance, the station's clock is the one at fault and the upload is the delivery
    (decision D340; Tim, 2026-10-19: SP052099 stamped September while the trackers' records
    said October, so 696 positions never became a current position and the tracker stayed off
    the map)."""
    received = event.network_received_at or event.ingested_at
    if (
        event.network_received_at is not None
        and event.acquisition_channel == AcquisitionChannel.LP0
        and (record_time - event.network_received_at).total_seconds()
        > get_settings().clock_ahead_tolerance_seconds
    ):
        return event.ingested_at
    return received


def _note_station_clock(event: SourceEvent, records: DecodedRecords, step: Any) -> None:
    """What a station's frame says of the station's clock (decision D354; Tim, 2026-10-24: the
    Offload page said SP052104's last offload was two days ago while the card came off the
    station that morning; the station stamped 2026-10-22 on frames carrying fixes of
    2026-10-24). A frame cannot be received before the tracker made the records it carries,
    so the newest record time of a frame is a floor under its reception; when the station's
    stamp runs behind it beyond the tolerance, the clock is behind by at least that much. The
    frame's metadata keeps `newest_record_at` and `station_clock_behind_s`, and the Offload
    page reads the moment of an offload as the later of the stamp and the records. A record
    past the upload itself (a tracker whose own clock runs ahead, decision D119) says nothing
    of the station and is left out."""
    tolerance = get_settings().clock_ahead_tolerance_seconds
    ceiling = event.ingested_at + timedelta(seconds=tolerance)
    times = [
        r.time
        for group in (records.positions, records.measurements, records.states, records.events)
        for r in group
        if r.time <= ceiling
    ]
    meta = dict(event.provider_metadata or {})
    meta.pop("newest_record_at", None)
    meta.pop("station_clock_behind_s", None)
    if times:
        newest = max(times)
        meta["newest_record_at"] = newest.isoformat()
        if event.network_received_at is not None:
            behind = (newest - event.network_received_at).total_seconds()
            if behind > tolerance:
                meta["station_clock_behind_s"] = int(behind)
                step.metadata["station_clock_behind_s"] = int(behind)
    event.provider_metadata = meta


async def _correct_known_clock(
    session: AsyncSession, tracer: Tracer, event: SourceEvent, device: Device, outcome: Outcome
) -> None:
    """A device with a known clock error (decision D451): the records of this live delivery
    the clock rule just held are corrected when their own error is the known one, so the
    device keeps its place on the map while its clock is wrong. The records were written
    invalid a moment ago in this transaction; the corrections are the ones a clock repair
    writes, so the record's history reads the same either way."""
    arrival = await correct_on_arrival(
        session,
        device_id=device.id,
        source_event_id=event.id,
        delivered_at=event.network_received_at or event.ingested_at,
        ingested_at=event.ingested_at,
        times=outcome.clock_ahead_times,
    )
    if arrival is None:
        return
    async with tracer.step("decoder", "known clock error corrected") as step:
        step.metadata.update(
            clock_offset_seconds=arrival.offset_seconds,
            corrected=arrival.corrected,
            left_invalid=arrival.left,
        )
        if arrival.corrected:
            step.metadata["note"] = (
                f"{arrival.corrected} records moved back by the device's known clock error of "
                f"{arrival.offset_seconds / 86400:.1f} days and made valid"
            )
        else:
            step.skip("the records' clock error is not the device's known one; they stay invalid")
    outcome.messages += arrival.messages


def _ahead_of_delivery(event: SourceEvent, record_time: datetime) -> float:
    """Seconds the record's device time runs ahead of the delivery beyond the tolerance."""
    return clock_ahead(
        record_time,
        _delivery_time(event, record_time),
        get_settings().clock_ahead_tolerance_seconds,
    )


def _behind_delivery(event: SourceEvent, record_time: datetime) -> float:
    """Seconds the record's device time runs behind its delivery beyond the tolerance (D259).

    Only on a path that delivers as it happens: a log file carries the past on purpose, and a
    device out of coverage delivers late for good reasons. Zero when the clock is believable."""
    if not delivers_live(event.acquisition_channel):
        return 0.0
    return clock_behind(
        record_time, event.ingested_at, get_settings().clock_behind_tolerance_seconds
    )


def _believed_time(
    event: SourceEvent, record_time: datetime, stored: bool = False
) -> tuple[datetime, float]:
    """When a record is filed, and by how far its device disagreed (decision D259).

    Every record of one scan has to be filed the same way, or the scan lands twice under two
    times: SP051464's clock runs 45 hours behind, and its sightings were corrected while the scan
    that made them was not, so the same scan sat 45 hours apart in two tables and the chart of
    what a reader heard ended two days before its own sightings did.

    Only records the driver marks `device_clock`, which are the ones whose time is the same
    reading the contacts carry. Not every old record in a delivery: a genuine backfill over a
    live channel carries the past on purpose and moving it would be a lie of its own. And not
    positions, since rewriting when an animal was somewhere moves tracks and attribution, which
    is a heavier thing than moving a reading and is Tim's to decide.

    A stored stream (`DecodedRecords.stored`, a flash log read out over LoRaWAN) is such a
    backfill: the baboons' port 29 downloads carried five days of cardiac readings, every one
    was filed at the download time, and the canonical key then folded a frame's six sightings
    into one (2026-09-23)."""
    if stored:
        return record_time, 0.0
    behind = _behind_delivery(event, record_time)
    return (event.ingested_at if behind else record_time), behind


def event_age(record_time: datetime, ingested_at: datetime) -> float:
    """Seconds between the canonical time of a record and its arrival (architecture 25.8)."""
    return (ingested_at - record_time).total_seconds()


def _add_network_position(event: SourceEvent, records: DecodedRecords) -> None:
    """A location the network provided (decision D162) becomes a position of its own record
    type next to the driver's records: the radius as accuracy, the method in the attributes.
    The canonical key keeps it apart from a device fix at the same moment."""
    location = NetworkLocation.from_dict((event.provider_metadata or {}).get("network_location"))
    if location is None:
        return
    records.positions.append(
        DecodedPosition(
            time=location.time,
            latitude=location.latitude,
            longitude=location.longitude,
            record_type=NETWORK_RECORD_TYPE,
            altitude_m=location.altitude_m,
            accuracy_m=location.accuracy_m,
            attributes={"method": location.method, **(location.attributes or {})},
        )
    )


def _note_estimate_disagreement(event: SourceEvent, records: DecodedRecords) -> None:
    """A decoded fix far outside the satellite network's location estimate is worth a note on
    the trace (decision D158): a GNSS fault, a clock fault or a device that travelled a long
    way between the fix and the session."""
    satellite = SatelliteSession.from_dict((event.provider_metadata or {}).get("satellite_session"))
    if satellite is None or not records.positions:
        return
    farthest = max(
        (
            estimate_disagreement(satellite, p.latitude, p.longitude) or 0.0
            for p in records.positions
            if p.record_type not in ESTIMATE_RECORD_TYPES
        ),
        default=0.0,
    )
    if farthest > 0:
        records.notes.append(
            f"a fix lies {farthest / 1000:.0f} km from the Iridium estimate "
            f"(CEP {satellite.cep_km:g} km)"
        )


def network_event_records(event: SourceEvent, payload: dict[str, Any]) -> DecodedRecords:
    """Records from network-level events that need no device driver (architecture 8.1): a
    LoRaWAN status event carries battery level and link margin; joins and downlink
    acknowledgements only touch connectivity state, handled in `_update_current_state`."""
    records = DecodedRecords(decoder_version="network")
    time = event.network_received_at or event.ingested_at
    if event.event_type == "status":
        level = payload.get("batteryLevel")
        if isinstance(level, int | float) and not payload.get("batteryLevelUnavailable"):
            records.measurements.append(
                DecodedMeasurement(
                    time=time,
                    metric_key="battery_level",
                    value=float(level),
                    record_type="network_status",
                )
            )
        margin = payload.get("margin")
        if isinstance(margin, int | float):
            records.measurements.append(
                DecodedMeasurement(
                    time=time,
                    metric_key="link_margin",
                    value=float(margin),
                    record_type="network_status",
                )
            )
    return records


async def load_source_event(
    session: AsyncSession, source_event_id: int, ingested_at: datetime
) -> SourceEvent:
    event = await session.scalar(
        select(SourceEvent).where(
            SourceEvent.id == source_event_id, SourceEvent.ingested_at == ingested_at
        )
    )
    if event is None:
        raise ApplicationError(
            code=ErrorCode.INTERNAL_ERROR,
            message=f"source event {source_event_id} at {ingested_at.isoformat()} not found",
            component="decoder",
        )
    return event


async def payload_of(event: SourceEvent) -> dict[str, Any]:
    if event.payload is not None:
        return event.payload
    if event.payload_object_key is None:
        raise ApplicationError(
            code=ErrorCode.INTERNAL_ERROR,
            message="source event has no payload",
            component="decoder",
        )
    import json

    data = json.loads(
        await get_object(get_settings().minio_bucket_uploads, event.payload_object_key)
    )
    return data if isinstance(data, dict) else {"value": data}


async def process_source_event(
    session: AsyncSession,
    source_event_id: int,
    ingested_at: datetime,
    *,
    reprocess: bool = False,
    device_id: uuid.UUID | None = None,
) -> Outcome:
    """Decode one source event inside the caller's session. Commits nothing; the caller commits
    and publishes `outcome.messages`. `device_id` is the device an event without one gets: the
    identity was linked after the event arrived and the walk names the device (decision D121),
    so the row is written once, here, with its outcome."""
    event = await load_source_event(session, source_event_id, ingested_at)
    outcome = Outcome(
        source_event_id=event.id, status=ProcessingStatus.PROCESSED, trace_id=event.trace_id
    )
    if event.processing_status == ProcessingStatus.PROCESSED and not reprocess:
        outcome.status = ProcessingStatus.PROCESSED
        return outcome
    if event.device_id is None and device_id is not None:
        event.device_id = device_id
    if event.device_id is None:
        event.processing_status = ProcessingStatus.UNASSIGNED
        outcome.status = ProcessingStatus.UNASSIGNED
        return outcome

    tracer = (
        await Tracer.resume(session, event.trace_id)
        if event.trace_id
        else Tracer(
            session,
            root_object_type="source_event",
            root_object_id=str(event.id),
            compact=True,
            device_id=event.device_id,
        )
    )
    if event.trace_id is None:
        await tracer.start()
        event.trace_id = tracer.trace_id
        outcome.trace_id = tracer.trace_id
    tracer.trace.device_id = event.device_id

    commands_moved = False
    try:
        async with tracer.step(
            "decoder", "driver selected", input_ref=f"device:{event.device_id}"
        ) as step:
            device = await session.get(Device, event.device_id)
            if device is None:
                raise ApplicationError(
                    code=ErrorCode.DEVICE_NOT_FOUND,
                    message=f"device {event.device_id} not found",
                    component="decoder",
                    user_actionable=True,
                )
            device_type = await session.get(DeviceType, device.device_type_id)
            assert device_type is not None
            driver = DRIVERS.get(device_type.driver_key)
            if driver is None:
                raise ApplicationError(
                    code=ErrorCode.PAYLOAD_DECODE_FAILED,
                    message=f"no driver {device_type.driver_key!r} for type {device_type.key}",
                    component="decoder",
                    user_actionable=True,
                )
            step.output_ref = f"driver:{driver.key}"

        async with tracer.step("decoder", "payload decoded") as step:
            payload = await payload_of(event)
            frame, f_port = (None, None)
            if event.acquisition_channel == AcquisitionChannel.LORAWAN:
                frame, f_port = lorawan_frame(payload, event.provider_metadata)
            elif event.acquisition_channel == AcquisitionChannel.LP0:
                frame, f_port = await _unwrap_lp0(session, event, device, payload, step)
            elif event.acquisition_channel in FRAME_CHANNELS:
                frame = raw_frame(payload, event.provider_metadata)
            if (
                event.event_type in driver.decodable_event_types
                and event.acquisition_channel in PORTED_CHANNELS
                and (f_port == 0 or frame == b"")
            ):
                # A MAC-only uplink (port 0) or an explicitly empty payload holds nothing for a
                # driver; it still proves the device is alive, which the connectivity state
                # records. A missing frame is left to the driver: not every LoRaWAN source
                # carries one (a platform that delivers decoded JSON).
                records = DecodedRecords(decoder_version="none")
                records.notes.append(
                    "no application payload" + (" (port 0)" if f_port == 0 else "")
                )
            elif event.event_type in driver.decodable_event_types:
                records = driver.decode(
                    SourceEventData(
                        id=event.id,
                        event_type=event.event_type,
                        payload=payload,
                        provider_metadata=event.provider_metadata,
                        network_received_at=event.network_received_at,
                        ingested_at=event.ingested_at,
                        device_attributes=device.attributes,
                        device_type_settings=device_type.default_settings,
                        frame=frame,
                        f_port=f_port,
                        acquisition_channel=event.acquisition_channel,
                        firmware_version=device.firmware_version,
                    )
                )
            else:
                records = network_event_records(event, payload)
                step.metadata["network_event"] = event.event_type
                signals = await apply_provider_signal(session, event, payload)
                outcome.messages += signals
                commands_moved = bool(signals)
            step.metadata.update(
                positions=len(records.positions),
                measurements=len(records.measurements),
                states=len(records.states),
                events=len(records.events),
                decoder_version=records.decoder_version,
            )
            # a record the device stored before it knew the time is left out, and named: at
            # 1970 it stretched every chart and drew a new device's assignments back to that
            # year (decision D481; Tim's first ThinkNode M5 file, 2026-12-13)
            without_time = records.drop_before(EARLIEST_RECORD_TIME)
            if without_time:
                step.metadata["records_without_time"] = without_time
                records.notes.append(
                    f"{without_time} records the device stored without a time were left out"
                )
            _note_estimate_disagreement(event, records)
            _add_network_position(event, records)
            _summarize(outcome, records)
            if event.acquisition_channel == AcquisitionChannel.LP0:
                _note_station_clock(event, records, step)
            if records.notes:
                step.metadata["notes"] = list(records.notes)
            if records.empty:
                step.skip("; ".join(records.notes) or "payload holds no records")

        async with tracer.step("decoder", "canonical rows written") as step:
            # every record time of the frame in two queries (resolve_attributions); a time
            # that turns up later (a derived record, a corrected clock) is resolved on its own
            attributions: dict[datetime, Attribution] = await resolve_attributions(
                session,
                device.id,
                {
                    r.time
                    for group in (
                        records.positions,
                        records.measurements,
                        records.states,
                        records.events,
                    )
                    for r in group
                },
            )

            async def attribution_at(time: datetime) -> Attribution:
                if time not in attributions:
                    attributions[time] = await resolve_attribution(session, device.id, time)
                return attributions[time]

            # the deliveries this event already has, read once (a re-decode links no row twice)
            delivered = await _existing_deliveries(session, event)

            before = await session.get(DeviceCurrentState, device.id)
            # movement from the accelerometer sample of a status message: the change against
            # the sample before it in time, read from the table rather than from the current
            # state, so a card's files decoded out of order still give every sample its own
            # activity (shared/domain/movement.py, decision D364)
            movement = await _movement_context(session, device.id, records.measurements)
            records.measurements += derive_activity(records.measurements, movement.predecessor)
            # the speed and course a fix carries, as measurements too (shared/domain/speed.py)
            records.measurements += speed_measurements(records.positions)
            # a reboot from an uptime lower than the one before it (shared/domain/reboot.py)
            wrap = getattr(driver, "uptime_wrap_seconds", None)
            records.events += detect_reboots(
                records.measurements,
                records.states,
                previous_uptime(before.latest_measurements if before else None),
                wrap(device.firmware_version) if callable(wrap) else None,
            )
            # a switch on a trap says whether the door is shut (shared/domain/trap.py)
            if any(m.metric_key == "switch_active" for m in records.measurements):
                trap = await _trap_entity(
                    session, await attribution_at(records.measurements[0].time)
                )
                if trap is not None:
                    derive_trap(
                        records,
                        entity_name=trap,
                        wiring_closed_when_active=closed_when_active(device.attributes),
                        was_closed=previous_closed(before.latest_measurements if before else None),
                    )
            await _write_positions(
                session, event, device, records, outcome, attribution_at, delivered
            )
            await _write_measurements(
                session, event, device, records, outcome, attribution_at, delivered
            )
            # the sample after the frame's last, when one was decoded before this frame, was
            # judged against an older sample or none: its activity is derived anew (D364)
            await _settle_successor(session, device, records, movement)
            await _write_states(session, event, device, records, outcome, attribution_at)
            await _write_events(session, event, device, records, outcome, attribution_at)
            await _write_contacts(session, event, device, records, outcome, attribution_at)
            # a fence reading changes what a stretch of fence line says (shared/domain/fence.py)
            fence_records = [
                r for r in records.measurements + records.states if r.record_type == "fence"
            ]
            if fence_records:
                await _update_fence(session, event, device, fence_records[0].time, outcome)
            total = sum(outcome.created.values())
            step.metadata.update(created=total, duplicates=outcome.duplicates)
            if outcome.settings_changed:
                step.metadata["settings_changed"] = outcome.settings_changed
            if outcome.outliers:
                step.metadata["outliers"] = outcome.outliers
                step.metadata["outlier_note"] = (
                    f"{outcome.outliers} fixes flagged as outliers (an impossible speed from the "
                    "last valid fix), kept invalid until approved under Curation"
                )
            if outcome.confirmed_jumps:
                step.metadata["confirmed_jumps"] = outcome.confirmed_jumps
                step.metadata["jump_note"] = (
                    f"{outcome.confirmed_jumps} flagged fixes confirmed by the fix after them: "
                    "the device moved, the fixes are valid"
                )
            if outcome.clock_ahead:
                step.metadata["clock_ahead_records"] = outcome.clock_ahead
                step.metadata["clock_ahead_days"] = round(outcome.clock_ahead_seconds / 86400, 2)
                step.metadata["note"] = (
                    f"device clock {outcome.clock_ahead_seconds / 86400:.1f} days ahead of the "
                    f"delivery: {outcome.clock_ahead} records kept invalid until curated"
                )
            if total == 0 and outcome.duplicates > 0:
                step.duplicate(of="existing canonical rows")
            unassigned = [t for t, a in attributions.items() if not a.assigned]
            if unassigned:
                step.metadata["unassigned_times"] = [t.isoformat() for t in unassigned]

        await _update_current_state(
            session, event, device, records, attributions, outcome, movement
        )
        if outcome.clock_ahead_times and delivers_live(event.acquisition_channel):
            await _correct_known_clock(session, tracer, event, device, outcome)
        answered = await interpret_device_records(session, device, driver, event, records)
        outcome.messages += answered
        satellite = SatelliteSession.from_dict(
            (event.provider_metadata or {}).get("satellite_session")
        )
        handed_over: list[tuple[str, dict[str, Any]]] = []
        if satellite is not None:
            handed_over = await apply_satellite_delivery(
                session, device, event, satellite.mt_sequence
            )
            outcome.messages += handed_over
        if commands_moved or answered or handed_over:
            # a command left the device's queue or ended: the next items of a batch of
            # setting changes may go (decision D457)
            outcome.messages += await feed_setting_batch(session, device.id)
    except ApplicationError as error:
        event.processing_status = ProcessingStatus.FAILED
        event.error_code = error.code
        outcome.status = ProcessingStatus.FAILED
        raise
    if sum(outcome.created.values()) == 0 and outcome.duplicates > 0:
        event.processing_status = ProcessingStatus.DUPLICATE
        outcome.status = ProcessingStatus.DUPLICATE
        await tracer.finish(TraceStatus.DUPLICATE)
    else:
        event.processing_status = ProcessingStatus.PROCESSED
        await tracer.finish()
    event.error_code = None
    return outcome


async def _unwrap_lp0(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    payload: dict[str, Any],
    step: Any,
) -> tuple[bytes | None, int | None]:
    """A frame an offload station stored (decisions D320 and D321): verified and decrypted
    once with the device's own LP0 keys, the result kept in the provider metadata so a walk
    after a link and a re-decode read it back; the stored line is never changed. A device
    without keys fails plainly, and "Decode again" takes the frame up once they are set.
    LP0 v5 (decision D327): the station names the tracker EUI it learnt in discovery; when
    it contradicts the EUI of the device the address belongs to, the frame is refused rather
    than decoded onto a device the registry may have wrong, and the metadata version is
    read only when Protect knows it."""
    meta = dict(event.provider_metadata or {})
    if "frame_hex" in meta:
        return lorawan_frame(payload, meta)
    from shared.domain.lp0 import device_eui
    from shared.station_decode import FrameRefused, frame_metadata, unwrap_station_frame

    rxpk = payload.get("rxpk") if isinstance(payload, dict) else None
    data = rxpk.get("data") if isinstance(rxpk, dict) else None
    try:
        phy = base64.b64decode(str(data or ""), validate=True)
    except (ValueError, TypeError):
        raise ApplicationError(
            code=ErrorCode.PAYLOAD_DECODE_FAILED,
            message="the stored line carries no frame",
            component="decoder",
        ) from None
    credentials = await credentials_for(session, device.id)
    claimed = meta.get("source_eui")
    version = meta.get("lp0_version")
    try:
        # the checks and the opening are shared with Protect Field (phase 43 P6)
        frame = unwrap_station_frame(
            phy,
            credentials,
            device_name=device.name,
            device_eui=await device_eui(session, device) if claimed else None,
            source_eui=str(claimed) if claimed else None,
            lp0_version=int(version) if version is not None else None,
            last_f_cnt=await last_counter(session, device.id),
        )
    except FrameRefused as exc:
        raise ApplicationError(
            code=exc.code,
            message=exc.message,
            component="decoder",
            retryable=False,
            user_actionable=exc.user_actionable,
        ) from None
    await remember_counter(session, device.id, frame.f_cnt, event.network_received_at)
    meta.update(frame_metadata(frame))
    event.provider_metadata = meta
    step.metadata.update(unwrapped=True, f_cnt=frame.f_cnt, f_port=frame.f_port)
    return frame.payload, frame.f_port


def _summarize(outcome: Outcome, records: DecodedRecords) -> None:
    """Period and versions of the decoded records, for the log file counters."""
    times = [
        r.time
        for group in (records.positions, records.measurements, records.states, records.events)
        for r in group
    ]
    if times:
        outcome.earliest, outcome.latest = min(times), max(times)
    outcome.decoder_version = records.decoder_version
    for state in records.states:
        version = state.state.get("firmware_version") if isinstance(state.state, dict) else None
        if version:
            outcome.firmware_version = str(version)


def _delivery_row(
    event: SourceEvent,
    canonical_type: str,
    canonical_id: int,
    canonical_time: datetime,
    first: bool,
) -> dict[str, Any]:
    """A delivery as the one INSERT per frame takes it (`_insert_deliveries`)."""
    return {
        "canonical_type": canonical_type,
        "canonical_id": canonical_id,
        "canonical_time": canonical_time,
        "source_event_id": event.id,
        "source_event_ingested_at": event.ingested_at,
        "acquisition_channel": event.acquisition_channel,
        "first": first,
    }


async def _insert_deliveries(session: AsyncSession, rows: list[dict[str, Any]]) -> None:
    if rows:
        await session.execute(insert(SourceDelivery), rows)


async def _link_delivery(
    session: AsyncSession,
    event: SourceEvent,
    canonical_type: str,
    canonical_id: int,
    canonical_time: datetime,
    first: bool,
) -> None:
    await _insert_deliveries(
        session, [_delivery_row(event, canonical_type, canonical_id, canonical_time, first)]
    )


async def _existing_deliveries(session: AsyncSession, event: SourceEvent) -> set[tuple[str, int]]:
    """The canonical rows this event already delivered, as (type, id), in one query."""
    rows = (
        await session.execute(
            select(SourceDelivery.canonical_type, SourceDelivery.canonical_id).where(
                SourceDelivery.source_event_id == event.id
            )
        )
    ).all()
    return {(str(kind), int(identifier)) for kind, identifier in rows}


async def _write_positions(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    records: DecodedRecords,
    outcome: Outcome,
    attribution_at: AttributionAt,
    delivered: set[tuple[str, int]],
) -> None:
    """The frame's positions in a batch (2026-10-16): the rows that exist are read in one
    query by their canonical keys, the new ones are inserted in one statement and their
    deliveries in another; a frame's records were written one by one before, two round trips
    each, which made a card of a month decode for an hour. The outlier check judges a fix
    against the last valid one before it, in the frame when the frame has one, else in the
    table (a fix flushed earlier in this transaction counts there too)."""
    if not records.positions:
        return
    keyed = [
        (record, canonical_key(device.id, record.time, record.record_type, record.fingerprint))
        for record in records.positions
    ]
    existing = {
        (key, time): (identifier, time)
        for identifier, time, key in (
            await session.execute(
                select(Position.id, Position.time, Position.canonical_key).where(
                    Position.canonical_key.in_([key for _, key in keyed]),
                    Position.time.in_([record.time for record, _ in keyed]),
                )
            )
        ).all()
    }
    previous_in_frame: tuple[float, float, datetime] | None = None
    # the frame's own flagged fix that the next fix may confirm (decision D360)
    flagged_in_frame: _Flagged | None = None
    new: list[tuple[dict[str, Any], Any, Any]] = []  # the row, its record, its attribution
    deliveries: list[dict[str, Any]] = []
    seen: set[tuple[str, datetime]] = set()
    for record, key in sorted(keyed, key=lambda item: item[0].time):
        found = existing.get((key, record.time))
        if found is not None or (key, record.time) in seen:
            outcome.duplicates += 1
            if found is not None and ("position", found[0]) not in delivered:
                deliveries.append(_delivery_row(event, "position", found[0], found[1], False))
                delivered.add(("position", found[0]))
            continue
        seen.add((key, record.time))
        attribution = await attribution_at(record.time)
        ahead = _ahead_of_delivery(event, record.time)
        if ahead:
            outcome.clock_ahead += 1
            outcome.clock_ahead_seconds = max(outcome.clock_ahead_seconds, ahead)
            outcome.clock_ahead_times.add(record.time)
        attributes = dict(record.attributes)
        outlier = None
        confirmed: _Flagged | None = None
        if not ahead and record.record_type not in ESTIMATE_RECORD_TYPES:
            previous = (
                previous_in_frame
                if previous_in_frame is not None and previous_in_frame[2] < record.time
                else await _previous_fix(session, device.id, record.time)
            )
            if previous is not None:
                settings = get_settings()
                bounds = {
                    "max_speed_mps": settings.outlier_max_speed_mps,
                    "min_jump_m": settings.outlier_min_jump_m,
                }
                point = (record.latitude, record.longitude, record.time)
                outlier = outlier_of(previous, point, **bounds)
                if outlier is not None:
                    # the fix before this one, when it is a flagged outlier newer than the
                    # last valid fix: this fix confirms it when the two agree (decision D360)
                    flagged = (
                        flagged_in_frame
                        if flagged_in_frame is not None
                        and previous[2] < flagged_in_frame.point[2] < record.time
                        else await _flagged_fix(
                            session, device.id, after=previous[2], before=record.time
                        )
                    )
                    if flagged is not None and agrees(flagged.point, point, **bounds):
                        confirmed = flagged
                        outlier = None
                # a valid fix beyond the jitter bar from the valid fix before it is movement
                # (decision D363); a confirmed jump is one too, a flagged fix is not
                if outlier is None and fix_moved(
                    haversine_m(previous[0], previous[1], record.latitude, record.longitude),
                    record.accuracy_m,
                ):
                    outcome.fix_movement_times.add(record.time)
        if confirmed is not None:
            # the device moved: the flagged fix becomes valid, one jump event stands for the
            # run (in this frame it replaces the outlier event; a fix flagged by an earlier
            # delivery keeps its event and gets the confirmation beside it)
            jump = _jump_event(confirmed, record)
            if confirmed.index is not None and confirmed.event_index is not None:
                row = new[confirmed.index][0]
                row["valid"] = True
                row["attributes"] = {
                    **row["attributes"],
                    OUTLIER_ATTRIBUTE: {
                        **row["attributes"][OUTLIER_ATTRIBUTE],
                        "confirmed_at": record.time.isoformat(),
                    },
                }
                records.events[confirmed.event_index] = jump
                outcome.outliers -= 1
                outcome.outlier_times.discard(confirmed.point[2])
            elif confirmed.row is not None:
                stored = confirmed.row
                stored.valid = True
                stored.attributes = {
                    **(stored.attributes or {}),
                    OUTLIER_ATTRIBUTE: {
                        **((stored.attributes or {}).get(OUTLIER_ATTRIBUTE) or {}),
                        "confirmed_at": record.time.isoformat(),
                    },
                }
                records.events.append(jump)
                outcome.messages.append(
                    (
                        Topic.POSITION_CREATED,
                        {
                            "position_id": stored.id,
                            "time": stored.time.isoformat(),
                            "record_type": stored.record_type,
                            "device_id": str(device.id),
                            "project_id": str(stored.project_id) if stored.project_id else None,
                            "entity_id": str(stored.entity_id) if stored.entity_id else None,
                            "latitude": confirmed.point[0],
                            "longitude": confirmed.point[1],
                            "source_event_id": stored.source_event_id,
                            "age_seconds": event_age(stored.time, event.ingested_at),
                        },
                    )
                )
            outcome.confirmed_jumps += 1
            flagged_in_frame = None
        if outlier is not None:
            # flagged and kept invalid until a person approves it (decision D221); the event
            # lets rules and the lists say so
            settings = get_settings()
            attributes[OUTLIER_ATTRIBUTE] = outlier.attribute(
                max_speed_mps=settings.outlier_max_speed_mps,
                min_jump_m=settings.outlier_min_jump_m,
            )
            outcome.outliers += 1
            outcome.outlier_times.add(record.time)
            records.events.append(
                DecodedEvent(
                    time=record.time,
                    event_type=OUTLIER_EVENT_TYPE,
                    title=outlier.title(),
                    severity=Severity.INFO,
                    context={**attributes[OUTLIER_ATTRIBUTE], "record_type": record.record_type},
                    latitude=record.latitude,
                    longitude=record.longitude,
                )
            )
        valid = not ahead and outlier is None
        if valid and record.record_type not in ESTIMATE_RECORD_TYPES:
            previous_in_frame = (record.latitude, record.longitude, record.time)
        if outlier is not None:
            flagged_in_frame = _Flagged(
                point=(record.latitude, record.longitude, record.time),
                outlier=outlier,
                index=len(new),
                event_index=len(records.events) - 1,
            )
        new.append(
            (
                {
                    "time": record.time,
                    "device_id": device.id,
                    "project_id": attribution.project_id,
                    "entity_id": attribution.entity_id,
                    "data_source_id": event.data_source_id,
                    "source_event_id": event.id,
                    "source_event_ingested_at": event.ingested_at,
                    "record_type": record.record_type,
                    "canonical_key": key,
                    "valid": valid,
                    "geom": from_shape(Point(record.longitude, record.latitude), srid=4326),
                    "altitude_m": record.altitude_m,
                    "speed_mps": record.speed_mps,
                    "heading_deg": record.heading_deg,
                    "accuracy_m": record.accuracy_m,
                    "satellites": record.satellites,
                    "attributes": attributes,
                    "trace_id": event.trace_id,
                    "curated_fields": [],
                },
                record,
                attribution,
            )
        )
    if not new:
        await _insert_deliveries(session, deliveries)
        return
    # one INSERT for the frame's new fixes; the ids come back by canonical key, since a
    # hypertable's composite key (id, time) keeps the ORM from batching objects
    returned = await session.execute(
        insert(Position).returning(Position.id, Position.canonical_key), [row for row, _, _ in new]
    )
    ids = {key: identifier for identifier, key in returned.all()}
    for row, record, attribution in new:
        position_id = ids[row["canonical_key"]]
        deliveries.append(_delivery_row(event, "position", position_id, record.time, True))
        outcome.created["positions"] += 1
        if not row["valid"]:
            # an invalid fix (a clock ahead, an outlier) moves no map, fires no rule and
            # reaches no integration; it waits for a curation
            continue
        outcome.messages.append(
            (
                Topic.POSITION_CREATED,
                {
                    "position_id": position_id,
                    "time": record.time.isoformat(),
                    "record_type": record.record_type,
                    "device_id": str(device.id),
                    "project_id": str(attribution.project_id) if attribution.project_id else None,
                    "entity_id": str(attribution.entity_id) if attribution.entity_id else None,
                    "latitude": record.latitude,
                    "longitude": record.longitude,
                    "source_event_id": event.id,
                    "age_seconds": event_age(record.time, event.ingested_at),
                },
            )
        )
    await _insert_deliveries(session, deliveries)


@dataclass(slots=True)
class _Movement:
    """What the activity derivation of one frame needs around it (decision D364): the newest
    complete accelerometer sample before the frame's first and the activity that sample already
    had, and, once the frame is written, the sample after the frame's last with its activity
    derived anew against the frame."""

    predecessor: Sample | None = None
    predecessor_activity: float | None = None
    successor: tuple[datetime, float] | None = None


#: Measurements the decoder derives from the ones around them, whose stored value is written
#: anew when a frame decoded again derives another (decision D364).
REDERIVED = frozenset({"activity"})
#: How many of the device's newest activity rows decide the last movement when the sample that
#: set it turns out to have been derived against the wrong neighbour.
LAST_MOVEMENT_ROWS = 200


async def _sample_beside(
    session: AsyncSession, device_id: uuid.UUID, at: datetime, *, before: bool
) -> Sample | None:
    """The device's complete accelerometer sample nearest to `at` on one side of it, from the
    valid measurement rows (a clock-ahead sample is invalid and does not count).

    One query per axis, so each walks the `(device_id, metric_key, time)` index in time order.
    One over the three axes together cannot be ordered by that index; the planner walked every
    uncompressed chunk's time index instead and filtered by device, which found nothing for a
    device without measurements near `at` until it had read them all: 14 to 60 s per frame of
    a device just made from Needs attention on dev, 0.4 s per axis (Tim, 2026-11-11)."""
    rows: list[tuple[datetime, str, Any]] = []
    for axis in AXES:
        statement = select(Measurement.time, Measurement.metric_key, Measurement.value_num).where(
            Measurement.device_id == device_id,
            Measurement.metric_key == axis,
            Measurement.valid.is_(True),
            Measurement.value_num.is_not(None),
        )
        if before:
            statement = statement.where(Measurement.time < at).order_by(Measurement.time.desc())
        else:
            statement = statement.where(Measurement.time > at).order_by(Measurement.time.asc())
        rows.extend((await session.execute(statement.limit(5))).tuples().all())
    samples = complete_samples(rows)
    if not samples:
        return None
    return samples[-1] if before else samples[0]


async def _activity_at(session: AsyncSession, device_id: uuid.UUID, at: datetime) -> float | None:
    value = await session.scalar(
        select(Measurement.value_num).where(
            Measurement.device_id == device_id,
            Measurement.time == at,
            Measurement.metric_key == "activity",
            Measurement.valid.is_(True),
        )
    )
    return float(value) if value is not None else None


async def _movement_context(
    session: AsyncSession, device_id: uuid.UUID, measurements: list[DecodedMeasurement]
) -> _Movement:
    samples = complete_samples((m.time, m.metric_key, m.value) for m in measurements)
    if not samples:
        return _Movement()
    predecessor = await _sample_beside(session, device_id, samples[0][1], before=True)
    if predecessor is None:
        return _Movement()
    return _Movement(predecessor, await _activity_at(session, device_id, predecessor[1]))


async def _settle_successor(
    session: AsyncSession, device: Device, records: DecodedRecords, movement: _Movement
) -> None:
    """The activity of the sample after the frame's last, derived against the frame's last
    sample: a card's file decoded before the file of the hours before it compared its first
    sample with whatever the device had then, twelve hours earlier on SP051307 (an activity
    of 13.9 while the car stood), or with nothing. The row is written anew when its value
    differs, made when it is missing, and the current state's last movement is judged with it."""
    samples = complete_samples((m.time, m.metric_key, m.value) for m in records.measurements)
    if not samples:
        return
    last = samples[-1]
    successor = await _sample_beside(session, device.id, last[1], before=False)
    if successor is None:
        return
    value = activity_between(last[0], successor[0])
    await _write_activity_at(session, device, successor[1], value)
    movement.successor = (successor[1], value)


async def _write_activity_at(
    session: AsyncSession, device: Device, at: datetime, value: float
) -> None:
    row = await session.scalar(
        select(Measurement).where(
            Measurement.device_id == device.id,
            Measurement.time == at,
            Measurement.metric_key == "activity",
        )
    )
    if row is not None:
        if row.value_num != value:
            row.value_num = value
            await session.flush()
        return
    axis = await session.scalar(
        select(Measurement).where(
            Measurement.device_id == device.id,
            Measurement.time == at,
            Measurement.metric_key == AXES[0],
        )
    )
    if axis is None:
        return
    # the key carries the record type the sample was filed under; the time holds colons, so
    # the type is read from the right
    record_type = axis.canonical_key.rsplit(":", 2)[1]
    await _ensure_metric(session, "activity", ValueType.NUMERIC)
    session.add(
        Measurement(
            time=at,
            device_id=device.id,
            project_id=axis.project_id,
            entity_id=axis.entity_id,
            data_source_id=axis.data_source_id,
            source_event_id=axis.source_event_id,
            source_event_ingested_at=axis.source_event_ingested_at,
            metric_key="activity",
            canonical_key=canonical_key(device.id, at, record_type, "activity"),
            value_num=value,
            valid=axis.valid,
            trace_id=axis.trace_id,
            curated_fields=[],
        )
    )
    await session.flush()


async def _last_movement_in_table(session: AsyncSession, device_id: uuid.UUID) -> datetime | None:
    """The newest movement the device's stored activity rows show, under the same rule."""
    rows = (
        await session.execute(
            select(Measurement.time, Measurement.value_num)
            .where(
                Measurement.device_id == device_id,
                Measurement.metric_key == "activity",
                Measurement.valid.is_(True),
                Measurement.value_num.is_not(None),
            )
            .order_by(Measurement.time.desc())
            .limit(LAST_MOVEMENT_ROWS)
        )
    ).all()
    moved = movement_times([(t, float(v)) for t, v in reversed(rows)], None)
    return max(moved) if moved else None


def _value_columns(value: Any) -> tuple[dict[str, Any], ValueType]:
    if isinstance(value, bool):
        return {"value_bool": value}, ValueType.BOOLEAN
    if isinstance(value, int | float):
        return {"value_num": float(value)}, ValueType.NUMERIC
    if isinstance(value, str):
        return {"value_text": value}, ValueType.TEXT
    return {"value_json": value}, ValueType.JSON


async def _ensure_metric(session: AsyncSession, key: str, value_type: ValueType) -> None:
    if await session.get(Metric, key) is None:
        session.add(
            Metric(
                key=key,
                label=key.replace("_", " "),
                value_type=value_type,
                category="uncategorized",
            )
        )
        await session.flush()
        log.warning("metric registered automatically, set its unit and category", metric_key=key)


async def _write_contacts(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    records: DecodedRecords,
    outcome: Outcome,
    attribution_at: AttributionAt,
) -> None:
    """A sighting becomes a contact (decision D252), resolved once here and never re-guessed.

    The resolver belongs to the project the row is attributed to, and is read once per project
    rather than once per sighting: a scan carries up to twenty of them and they all look at the
    same fleet. Once per project and not once per delivery, because the time a row is attributed
    at is not always the time the device claimed: a clock far behind its delivery is corrected
    first (decision D259), and a reader 45 hours behind claimed times from before it had joined
    the project at all, which left every one of its sightings unresolved against an empty fleet
    while the row itself was attributed correctly."""
    if not records.contacts:
        return
    # what the device was looking for decides what a sighting can mean (decision D260): under
    # the phone filter nothing is resolved, because a phone's address is random and a match
    # would be a coincidence, and nothing is moved by it
    scanning = await scanning_of(session, device.id)
    people = watches_for_people(scanning)
    resolvers: dict[uuid.UUID | None, Resolver] = {}

    async def resolver_of(project_id: uuid.UUID | None) -> Resolver:
        if people:
            return Resolver(by_suffix={})
        if project_id not in resolvers:
            resolvers[project_id] = await resolver_for(session, project_id)
        return resolvers[project_id]

    heard: dict[uuid.UUID, datetime] = {}
    # what the device it heard was carrying at that moment, attributed like every other record
    # (decision D103). Cached per counterpart: one scan's sightings share a time, so a herd of
    # twenty neighbours costs twenty lookups and not twenty per sighting.
    worn_by: dict[uuid.UUID, uuid.UUID | None] = {}
    # per scan window, the addresses heard and the strongest signal of each: one window is one
    # presence, however many addresses it carried, since one person carries several
    presence: dict[datetime, dict[str, int | None]] = {}
    for record in records.contacts:
        address = normalise_address(record.address)
        # a device clock is believed unless the delivery says it cannot be right (decision
        # D259): only on a path that arrives as it happens, since a log file carries the past
        # on purpose. The device's own claim stays on the row, so nothing is lost.
        claimed = record.time
        when, behind = _believed_time(event, record.time, records.stored)
        ahead = _ahead_of_delivery(event, record.time)
        if ahead:
            when = event.ingested_at
            outcome.clock_ahead += 1
            outcome.clock_ahead_seconds = max(outcome.clock_ahead_seconds, ahead)
        # the address is part of the key, so one scan's several sightings are several contacts
        # and the same scan redelivered is one each, as a position redelivered is one position
        key = canonical_key(device.id, when, f"contact:{address}")
        existing = await session.scalar(
            select(DeviceContact.id).where(
                DeviceContact.canonical_key == key, DeviceContact.time == when
            )
        )
        if existing is not None:
            outcome.duplicates += 1
            continue
        attribution = await attribution_at(when)
        found = (await resolver_of(attribution.project_id)).resolve(address, device.id)
        if found.resolution == ContactResolution.AMBIGUOUS:
            outcome.ambiguous_contacts += 1
        counterpart_entity: uuid.UUID | None = None
        if found.device_id is not None:
            if found.device_id not in worn_by:
                seen_at = await resolve_attribution(session, found.device_id, when)
                worn_by[found.device_id] = seen_at.entity_id
            counterpart_entity = worn_by[found.device_id]
        session.add(
            DeviceContact(
                time=when,
                device_time=claimed if when != claimed else None,
                clock_offset_s=round(behind or -ahead) if (behind or ahead) else None,
                device_id=device.id,
                project_id=attribution.project_id,
                entity_id=attribution.entity_id,
                address=address,
                rssi_dbm=record.rssi_dbm,
                sightings=record.sightings,
                scan_kind=record.scan_kind,
                contact_device_id=found.device_id,
                contact_entity_id=counterpart_entity,
                resolution=found.resolution,
                candidates=[str(c) for c in found.candidates] or None,
                canonical_key=key,
                data_source_id=event.data_source_id,
                source_event_id=event.id,
                source_event_ingested_at=event.ingested_at,
            )
        )
        outcome.created["contacts"] += 1
        outcome.earliest = min(outcome.earliest or when, when)
        outcome.latest = max(outcome.latest or when, when)
        if people:
            window = presence.setdefault(when, {})
            best = window.get(address)
            if best is None or (record.rssi_dbm is not None and record.rssi_dbm > best):
                window[address] = record.rssi_dbm
        if found.device_id is not None:
            heard.setdefault(found.device_id, when)
            heard[found.device_id] = max(heard[found.device_id], when)
    # a tag says nothing of itself, so being heard is the only sign it is alive and in range
    # of anything; the same is true of a collar whose own uplinks have stopped (decision D257)
    for seen_id, when in heard.items():
        state = await session.get(DeviceCurrentState, seen_id)
        if state is None:
            state = DeviceCurrentState(device_id=seen_id, latest_state={})
            session.add(state)
        if state.last_seen_at is None or when > state.last_seen_at:
            state.last_seen_at = when
    # and where it was, when the device that heard it has a place of its own (decision D258).
    # Only a device whose place a person set: a collar's own last fix says where the collar was,
    # not where the thing it heard was.
    if device.static_geom is not None and heard:
        await _place_heard_devices(session, event, device, heard, outcome)
    if presence:
        await _write_human_presence(session, event, device, presence, outcome, attribution_at)


async def _write_human_presence(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    presence: dict[datetime, dict[str, int | None]],
    outcome: Outcome,
    attribution_at: AttributionAt,
) -> None:
    """One event and one measurement per scan window that heard a phone (decision D260).

    Per window and not per sighting, because one person carries a phone, a watch and a pair of
    earbuds and each of those advertises separately; and never a count of people, because the
    addresses rotate every few minutes, so the same phone an hour apart is two addresses and two
    phones in one window may be one person. What the platform states is that something human-worn
    was within Bluetooth range of this device at this time, which is the operational reason to
    scan for phones in a reserve at all.

    The measurement exists because the rules engine triggers on measurements and its event
    triggers are still reserved (`shared/rules/schema.py`): a rule that says "tell me when
    somebody is at the north gate" needs a number to threshold, and the number is 1.
    """
    for when, window in sorted(presence.items()):
        attribution = await attribution_at(when)
        if attribution.project_id is None:
            log.warning(
                "human presence without project skipped",
                device_id=str(device.id),
                time=when.isoformat(),
            )
            continue
        dedup = fingerprint([str(device.id), when.isoformat(), HUMAN_PRESENCE_EVENT])
        exists = await session.scalar(
            select(Event.id).where(Event.context["dedup"].astext == dedup)
        )
        if exists is not None:
            outcome.duplicates += 1
            continue
        strongest = max((r for r in window.values() if r is not None), default=None)
        row = Event(
            time=when,
            project_id=attribution.project_id,
            entity_id=attribution.entity_id,
            device_id=device.id,
            event_type=HUMAN_PRESENCE_EVENT,
            severity=Severity.INFO,
            title=HUMAN_PRESENCE_TITLE,
            description=human_presence_description(device.name, len(window)),
            # at the reader when a person placed it, so the event lands on the map where the
            # hardware is; a device that reports its own position has no place to claim here
            geom=device.static_geom,
            context={
                "addresses": len(window),
                "strongest_rssi_dbm": strongest,
                "note": HUMAN_PRESENCE_NOTE,
                "dedup": dedup,
            },
            source_event_id=event.id,
            source_event_ingested_at=event.ingested_at,
            trace_id=event.trace_id,
        )
        session.add(row)
        await session.flush()
        outcome.created["events"] += 1
        outcome.messages.append(
            (
                Topic.EVENT_CREATED,
                {
                    "event_id": str(row.id),
                    "project_id": str(attribution.project_id),
                    "event_type": HUMAN_PRESENCE_EVENT,
                    "time": when.isoformat(),
                },
            )
        )
        key = canonical_key(device.id, when, HUMAN_PRESENCE_METRIC)
        already = await session.scalar(
            select(Measurement.id).where(Measurement.canonical_key == key, Measurement.time == when)
        )
        if already is not None:
            continue
        await _ensure_metric(session, HUMAN_PRESENCE_METRIC, ValueType.NUMERIC)
        measurement = Measurement(
            time=when,
            device_id=device.id,
            project_id=attribution.project_id,
            entity_id=attribution.entity_id,
            data_source_id=event.data_source_id,
            source_event_id=event.id,
            source_event_ingested_at=event.ingested_at,
            metric_key=HUMAN_PRESENCE_METRIC,
            canonical_key=key,
            value_num=1.0,
            trace_id=event.trace_id,
        )
        session.add(measurement)
        await session.flush()
        outcome.created["measurements"] += 1
        outcome.messages.append(
            (
                Topic.MEASUREMENT_CREATED,
                {
                    "measurement_ids": [measurement.id],
                    "device_id": str(device.id),
                    "source_event_id": event.id,
                },
            )
        )


async def _place_heard_devices(
    session: AsyncSession,
    event: SourceEvent,
    reader: Device,
    heard: dict[uuid.UUID, datetime],
    outcome: Outcome,
) -> None:
    """A position for every device this reader heard, at the reader (decision D258).

    The writing itself lives in `shared.domain.static_place`, because the same positions have to
    be written when a place or an address arrives after the sightings did, which happens in the
    API and not here."""
    outcome.created["positions"] += await place_sightings(
        session,
        reader,
        [
            Sighting(
                seen_id=seen_id,
                when=when,
                data_source_id=event.data_source_id,
                source_event_id=event.id,
                source_event_ingested_at=event.ingested_at,
            )
            for seen_id, when in heard.items()
        ],
    )


async def _write_measurements(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    records: DecodedRecords,
    outcome: Outcome,
    attribution_at: AttributionAt,
    delivered: set[tuple[str, int]],
) -> None:
    """The frame's measurements in a batch, as the positions: one lookup, one insert, the
    deliveries after it. A key that appears twice in one frame is written once."""
    if not records.measurements:
        return
    keyed = []
    for record in records.measurements:
        extra = record.metric_key + (f":{record.fingerprint}" if record.fingerprint else "")
        filed = (
            _believed_time(event, record.time, records.stored)[0]
            if record.device_clock
            else record.time
        )
        keyed.append((record, canonical_key(device.id, filed, record.record_type, extra), filed))
    existing = {
        (key, time): (identifier, time, value)
        for identifier, time, key, value in (
            await session.execute(
                select(
                    Measurement.id,
                    Measurement.time,
                    Measurement.canonical_key,
                    Measurement.value_num,
                ).where(
                    Measurement.canonical_key.in_([key for _, key, _ in keyed]),
                    Measurement.time.in_(sorted({filed for _, _, filed in keyed})),
                )
            )
        ).all()
    }
    new: list[dict[str, Any]] = []
    deliveries: list[dict[str, Any]] = []
    seen: set[tuple[str, datetime]] = set()
    for record, key, filed in keyed:
        found = existing.get((key, filed))
        if found is not None or (key, filed) in seen:
            outcome.duplicates += 1
            if found is not None and ("measurement", found[0]) not in delivered:
                deliveries.append(_delivery_row(event, "measurement", found[0], found[1], False))
                delivered.add(("measurement", found[0]))
            if (
                found is not None
                and record.metric_key in REDERIVED
                and isinstance(record.value, int | float)
                and found[2] != float(record.value)
            ):
                # a derived value whose neighbour arrived since it was written: a frame decoded
                # again carries the right one now (decision D364)
                await session.execute(
                    update(Measurement)
                    .where(Measurement.id == found[0], Measurement.time == found[1])
                    .values(value_num=float(record.value))
                )
            continue
        seen.add((key, filed))
        columns, value_type = _value_columns(record.value)
        await _ensure_metric(session, record.metric_key, value_type)
        # a reading of a scan follows that scan's sightings (D259); everything else keeps the
        # time it was given, because a backfill carries the past on purpose
        attribution = await attribution_at(filed)
        ahead = _ahead_of_delivery(event, record.time)
        if ahead:
            outcome.clock_ahead += 1
            outcome.clock_ahead_seconds = max(outcome.clock_ahead_seconds, ahead)
            outcome.clock_ahead_times.add(filed)
        new.append(
            {
                "time": filed,
                "device_id": device.id,
                "project_id": attribution.project_id,
                "entity_id": attribution.entity_id,
                "data_source_id": event.data_source_id,
                "source_event_id": event.id,
                "source_event_ingested_at": event.ingested_at,
                "metric_key": record.metric_key,
                "canonical_key": key,
                "valid": not ahead,
                "trace_id": event.trace_id,
                "curated_fields": [],
                **columns,  # the one value column the reading has; an explicit None in the
                # JSONB column would be a JSON null, which the one-value check refuses
            }
        )
    if not new:
        await _insert_deliveries(session, deliveries)
        return
    # one INSERT per set of columns (the value column differs by type), each with RETURNING;
    # the ids come back by canonical key
    ids: dict[str, int] = {}
    for columns_present in {tuple(sorted(row)) for row in new}:
        group = [row for row in new if tuple(sorted(row)) == columns_present]
        returned = await session.execute(
            insert(Measurement).returning(Measurement.id, Measurement.canonical_key), group
        )
        ids.update({key: identifier for identifier, key in returned.all()})
    for row in new:
        deliveries.append(
            _delivery_row(event, "measurement", ids[row["canonical_key"]], row["time"], True)
        )
    await _insert_deliveries(session, deliveries)
    outcome.created["measurements"] += len(new)
    times = [row["time"] for row in new]
    outcome.messages.append(
        (
            Topic.MEASUREMENT_CREATED,
            {
                "measurement_ids": [ids[row["canonical_key"]] for row in new],
                "device_id": str(device.id),
                "source_event_id": event.id,
                # the consumers read the rows by id; the bounds let the hypertable skip every
                # chunk outside them (30 to 75 ms a frame on dev without, 2026-10-16)
                "time_from": min(times).isoformat(),
                "time_to": max(times).isoformat(),
            },
        )
    )


async def _write_states(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    records: DecodedRecords,
    outcome: Outcome,
    attribution_at: AttributionAt,
) -> None:
    if not records.states:
        return
    # the moments this device already has a state for, among the frame's, in one query
    believed = [
        (_believed_time(event, r.time, records.stored)[0] if r.device_clock else r.time)
        for r in records.states
    ]
    existing_states: set[datetime] = set(
        (
            await session.scalars(
                select(DeviceStateHistory.time).where(
                    DeviceStateHistory.device_id == device.id,
                    DeviceStateHistory.time.in_(sorted(set(believed))),
                )
            )
        ).all()
    )
    for record in records.states:
        # the same correction its sightings get, or one scan lands twice under two times (D259)
        when, behind = (
            _believed_time(event, record.time, records.stored)
            if record.device_clock
            else (record.time, 0.0)
        )
        state = (
            {
                **record.state,
                "device_time": record.time.isoformat(),
                "clock_offset_s": round(behind),
            }
            if behind
            else record.state
        )
        attribution = await attribution_at(when)
        if when in existing_states:
            outcome.duplicates += 1
            continue
        existing_states.add(when)  # the same moment twice in one frame is written once
        row = DeviceStateHistory(
            time=when,
            device_id=device.id,
            project_id=attribution.project_id,
            source_event_id=event.id,
            source_event_ingested_at=event.ingested_at,
            state=state,
        )
        session.add(row)
        await session.flush()
        await _link_delivery(session, event, "state", row.id, row.time, first=True)
        outcome.created["states"] += 1
        if "port_3_tlv" in record.state:
            # the settings the device reported become the values Protect knows (D229)
            device_type = await session.get(DeviceType, device.device_type_id)
            outcome.settings_changed += await record_settings_frame(
                session,
                device.id,
                device_type.driver_key if device_type else "",
                record.state,
                source="ble" if event.acquisition_channel == AcquisitionChannel.WEBBLE else "frame",
                observed_at=record.time,
                source_event_id=event.id,
                # the firmware this very delivery reported, else the device's known one: a
                # Bluetooth sync carries the status and the settings in one go
                firmware=outcome.firmware_version or device.firmware_version,
            )
        outcome.messages.append(
            (
                Topic.DEVICE_STATE_CHANGED,
                {
                    "device_id": str(device.id),
                    "time": record.time.isoformat(),
                    "state": record.state,
                    "source_event_id": event.id,
                },
            )
        )


async def _trap_entity(session: AsyncSession, attribution: Attribution) -> str | None:
    """The name of the Trap entity the device is on right now, or None when it is not on one."""
    if attribution.entity_id is None:
        return None
    from shared.models import EntityType

    name = await session.scalar(
        select(Entity.name)
        .join(EntityType, EntityType.id == Entity.entity_type_id)
        .where(Entity.id == attribution.entity_id, EntityType.key == TRAP_ENTITY_TYPE)
    )
    return str(name) if name is not None else None


async def _update_fence(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    when: datetime,
    outcome: Outcome,
) -> None:
    """Recompute the fence line the device's entity stands on, and raise a FENCE_STATUS event
    on the line when a section changed level (decision D265). The event is put on the map in
    the middle of the stretch that changed, since an event is a point; the entity is the
    monitor that reported and the feature is named in the context."""
    from shared.models import FenceMonitor

    attribution = await resolve_attribution(session, device.id, when)
    if attribution.entity_id is None or attribution.project_id is None:
        return
    feature_id = await session.scalar(
        select(FenceMonitor.feature_id).where(FenceMonitor.entity_id == attribution.entity_id)
    )
    if feature_id is None:
        return
    now = utc_now()
    reading = await recompute_fence(session, feature_id, now)
    if reading is None or not reading.changed:
        return
    dedup = fingerprint([str(feature_id), now.isoformat(), FENCE_STATUS_EVENT])
    row = Event(
        time=now,
        project_id=attribution.project_id,
        entity_id=attribution.entity_id,
        device_id=device.id,
        event_type=FENCE_STATUS_EVENT,
        severity=SEVERITY_OF[changed_level(reading.changed)],
        title=status_title(reading.name, reading.changed, reading.monitors),
        geom=from_shape(Point(*reading.where), srid=4326),
        context={
            "feature_id": str(feature_id),
            "feature_name": reading.name,
            "level": reading.level,
            "section_level": changed_level(reading.changed),
            "sections": [s.as_dict() for s in reading.changed],
            "dedup": dedup,
        },
        source_event_id=event.id,
        source_event_ingested_at=event.ingested_at,
        trace_id=event.trace_id,
    )
    session.add(row)
    await session.flush()
    outcome.created["events"] += 1
    outcome.messages.append(
        (
            Topic.EVENT_CREATED,
            {
                "event_id": str(row.id),
                "project_id": str(attribution.project_id),
                "event_type": FENCE_STATUS_EVENT,
                "time": now.isoformat(),
            },
        )
    )


async def _write_events(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    records: DecodedRecords,
    outcome: Outcome,
    attribution_at: AttributionAt,
) -> None:
    if not records.events:
        return
    fingerprints = {
        id(record): fingerprint([str(device.id), record.time.isoformat(), record.event_type])
        for record in records.events
    }
    existing_events: set[str] = set(
        (
            await session.scalars(
                select(Event.context["dedup"].astext).where(
                    Event.context["dedup"].astext.in_(sorted(set(fingerprints.values())))
                )
            )
        ).all()
    )
    for record in records.events:
        attribution = await attribution_at(record.time)
        if attribution.project_id is None:
            log.warning(
                "device event without project skipped",
                device_id=str(device.id),
                event_type=record.event_type,
            )
            continue
        dedup = fingerprints[id(record)]
        if dedup in existing_events:
            outcome.duplicates += 1
            continue
        existing_events.add(dedup)
        row = Event(
            time=record.time,
            project_id=attribution.project_id,
            entity_id=attribution.entity_id,
            device_id=device.id,
            event_type=record.event_type,
            severity=record.severity,
            title=record.title,
            description=record.description,
            geom=(
                from_shape(Point(record.longitude, record.latitude), srid=4326)
                if record.latitude is not None and record.longitude is not None
                else None
            ),
            context={**record.context, "dedup": dedup},
            source_event_id=event.id,
            source_event_ingested_at=event.ingested_at,
            trace_id=event.trace_id,
        )
        session.add(row)
        await session.flush()
        outcome.created["events"] += 1
        outcome.messages.append(
            (
                Topic.EVENT_CREATED,
                {
                    "event_id": str(row.id),
                    "project_id": str(attribution.project_id),
                    "event_type": record.event_type,
                    "time": record.time.isoformat(),
                },
            )
        )


async def _update_current_state(
    session: AsyncSession,
    event: SourceEvent,
    device: Device,
    records: DecodedRecords,
    attributions: dict[datetime, Attribution],
    outcome: Outcome,
    movement: _Movement,
) -> None:
    now = utc_now()
    # a record from the future (decision D119) must not become the newest position, state or
    # last seen: it would block every real update until the clock is curated
    timely_positions = [
        p
        for p in records.positions
        if not _ahead_of_delivery(event, p.time) and p.time not in outcome.outlier_times
    ]
    timely_states = [s for s in records.states if not _ahead_of_delivery(event, s.time)]
    timely_measurements = [m for m in records.measurements if not _ahead_of_delivery(event, m.time)]
    timely_events = [e for e in records.events if not _ahead_of_delivery(event, e.time)]
    # an estimate of any kind is not a fix (D163): a proximity position counted as one would
    # make the device that was heard look as though it had fixed itself at the reader
    fixes = [p for p in timely_positions if p.record_type not in ESTIMATE_RECORD_TYPES]
    network = [p for p in timely_positions if p.record_type in ESTIMATE_RECORD_TYPES]
    newest_fix: DecodedPosition | None = max(fixes, key=lambda p: p.time, default=None)
    newest_network: DecodedPosition | None = max(network, key=lambda p: p.time, default=None)
    latest_state = max(timely_states, key=lambda s: s.time, default=None)
    latest_measurements: dict[str, DecodedMeasurement] = {}
    for m in timely_measurements:
        if (
            m.metric_key not in latest_measurements
            or m.time > latest_measurements[m.metric_key].time
        ):
            latest_measurements[m.metric_key] = m
    seen_at = max(
        [r.time for r in timely_positions + timely_measurements + timely_states + timely_events],
        default=event.network_received_at or event.ingested_at,
    )

    current = await session.get(DeviceCurrentState, device.id)
    if current is None:
        current = DeviceCurrentState(device_id=device.id, latest_state={})
        session.add(current)
    if current.last_seen_at is None or seen_at > current.last_seen_at:
        current.last_seen_at = seen_at
    latest_position = _apply_position(
        current, newest_fix, newest_network, device.location_source, device.location_fallback_hours
    )
    if latest_state is not None:
        current.latest_state = {**(current.latest_state or {}), **latest_state.state}
        if current.latest_state_time is None or latest_state.time > current.latest_state_time:
            current.latest_state_time = latest_state.time
        firmware = latest_state.state.get("firmware_version")
        if firmware is not None and str(firmware) != (device.firmware_version or ""):
            device.firmware_version = str(firmware)
        # the hardware a device says it is, kept on the device as the firmware is
        for field in ("hardware_type", "hardware_version"):
            reported = latest_state.state.get(field)
            if reported is not None and str(reported) != (getattr(device, field) or ""):
                setattr(device, field, str(reported))
    # The address is read from any state that carries it, not only the newest: it arrives in its
    # own message (an answer to a command) which is rarely the newest thing in a delivery.
    for state in timely_states:
        mac = state.state.get("ble_mac") if isinstance(state.state, dict) else None
        if mac and str(mac) != (device.ble_mac or ""):
            device.ble_mac = str(mac).lower()
    # The newest value per metric, for the health card and the lists (decision D104).
    kept = dict(current.latest_measurements or {})
    for key, measurement in latest_measurements.items():
        previous = kept.get(key)
        previous_time = (
            datetime.fromisoformat(str(previous["time"]))
            if isinstance(previous, dict) and previous.get("time")
            else None
        )
        if previous_time is None or measurement.time > previous_time:
            kept[key] = {"value": measurement.value, "time": measurement.time.isoformat()}
    if kept != (current.latest_measurements or {}):
        current.latest_measurements = kept
    if "battery_voltage" in latest_measurements and isinstance(
        latest_measurements["battery_voltage"].value, int | float
    ):
        current.battery_voltage = float(latest_measurements["battery_voltage"].value)
    # a device moved when two activity samples in a row cross the threshold, not one: a device
    # on a post drifts past any single threshold as its temperature changes. The run is judged
    # in time order: the activity of the sample before the frame, the frame's own, and the one
    # after it derived anew (decision D364)
    activities = sorted(
        (m.time, float(m.value))
        for m in timely_measurements
        if m.metric_key == "activity" and isinstance(m.value, int | float)
    )
    if movement.successor is not None:
        activities.append(movement.successor)
    moved_at = movement_times(activities, movement.predecessor_activity)
    if (
        current.last_movement_at is not None
        and current.last_movement_at not in moved_at
        and any(t == current.last_movement_at for t, _ in activities)
    ):
        # the sample that set the last movement was derived anew and no longer qualifies: it
        # was judged against the wrong neighbour; the table's newest movement stands instead
        current.last_movement_at = await _last_movement_in_table(session, device.id)
    if moved_at and (current.last_movement_at is None or max(moved_at) > current.last_movement_at):
        current.last_movement_at = max(moved_at)
    # movement the fixes showed (decision D363): a valid fix beyond the jitter bar from the one
    # before it, whatever the accelerometer saw between two status messages
    if outcome.fix_movement_times:
        newest_moved = max(outcome.fix_movement_times)
        if current.last_fix_movement_at is None or newest_moved > current.last_fix_movement_at:
            current.last_fix_movement_at = newest_moved
    reboots = [e.time for e in timely_events if e.event_type == "device_reset"]
    if reboots and (current.last_reset_at is None or max(reboots) > current.last_reset_at):
        current.last_reset_at = max(reboots)
    current.updated_at = now

    connectivity = await session.get(ConnectivityState, (device.id, event.data_source_id))
    if connectivity is None:
        connectivity = ConnectivityState(device_id=device.id, data_source_id=event.data_source_id)
        session.add(connectivity)
    connectivity.status = ConnectivityStatus.ONLINE
    received = event.network_received_at or event.ingested_at
    # forward only: history brought in later (decision D484) and a late delivery are older than
    # what the device sent since
    if event.event_type == "join":
        connectivity.last_join_at = max(connectivity.last_join_at or received, received)
    elif event.event_type in ("downlink_ack", "downlink_transmitted"):
        connectivity.last_downlink_at = max(connectivity.last_downlink_at or received, received)
    else:
        connectivity.last_uplink_at = max(connectivity.last_uplink_at or received, received)
    meta = event.provider_metadata or {}
    if meta.get("best_rssi") is not None:
        connectivity.last_rssi = float(meta["best_rssi"])
    if meta.get("best_snr") is not None:
        connectivity.last_snr = float(meta["best_snr"])
    if isinstance(meta.get("satellite_session"), dict):
        # the last Iridium session per device and source (decision D159), read by the health
        connectivity.attributes = {
            **(connectivity.attributes or {}),
            "satellite": dict(meta["satellite_session"]),
        }
    connectivity.updated_at = now

    # the entity the device is on is seen whenever the device reports, not only when it fixes
    # (Tim, 2026-09-19: a fence monitor with a place set by hand reads "last seen never" on
    # the map while its readings arrive every hour); a position moves it, a reading marks it
    candidate = newest_fix or newest_network
    attribution = attributions.get(candidate.time if candidate is not None else seen_at)
    if attribution is None and candidate is None:
        attribution = await resolve_attribution(session, device.id, seen_at)
    if (
        attribution is not None
        and attribution.entity_id is not None
        and attribution.project_id is not None
    ):
        entity_state = await session.get(EntityCurrentState, attribution.entity_id)
        if entity_state is None:
            entity_state = EntityCurrentState(
                entity_id=attribution.entity_id, project_id=attribution.project_id
            )
            session.add(entity_state)
        if candidate is not None:
            entity = await session.get(Entity, attribution.entity_id)
            moved = _apply_position(
                entity_state,
                newest_fix,
                newest_network,
                entity.location_source if entity else "device",
                entity.location_fallback_hours if entity else 24,
            )
            if moved is not None:
                entity_state.device_id = device.id
        if entity_state.last_seen_at is None or seen_at > entity_state.last_seen_at:
            entity_state.last_seen_at = seen_at
        entity_state.updated_at = now
    del latest_position


def _apply_position(
    state: DeviceCurrentState | EntityCurrentState,
    newest_fix: DecodedPosition | None,
    newest_network: DecodedPosition | None,
    location_source: str,
    fallback_hours: int,
) -> DecodedPosition | None:
    """What becomes the current position (decision D164). A device fix newer than the newest
    fix known always wins: it moves the position whatever a network estimate showed. A network
    location counts only when the setting says `network` (newest wins) or
    `device_else_network` and no device fix arrived within the fallback period before it.
    Returns the position that became current, if any."""
    moved: DecodedPosition | None = None
    if newest_fix is not None:
        newer_fix = state.latest_fix_time is None or newest_fix.time > state.latest_fix_time
        if newer_fix:
            state.latest_fix_time = newest_fix.time
        if newer_fix and (
            state.latest_position_time is None
            or newest_fix.time > state.latest_position_time
            or state.latest_position_kind in ESTIMATE_RECORD_TYPES
        ):
            _set_position(state, newest_fix, "device")
            moved = newest_fix
    if newest_network is not None and location_source != LocationSource.DEVICE:
        newer = (
            state.latest_position_time is None or newest_network.time > state.latest_position_time
        )
        stale_fix = state.latest_fix_time is None or (
            newest_network.time - state.latest_fix_time
        ) > timedelta(hours=max(0, fallback_hours))
        if newer and (location_source == LocationSource.NETWORK or stale_fix):
            _set_position(state, newest_network, NETWORK_RECORD_TYPE)
            moved = newest_network
    return moved


def _set_position(
    state: DeviceCurrentState | EntityCurrentState, position: DecodedPosition, kind: str
) -> None:
    state.latest_position_time = position.time
    state.latest_position = from_shape(Point(position.longitude, position.latitude), srid=4326)
    state.latest_position_kind = kind
    state.latest_accuracy_m = position.accuracy_m


async def publish_outcome(bus: RedisStreamsBus, outcome: Outcome) -> None:
    for topic, payload in outcome.messages:
        await bus.publish(
            topic, payload, trace_id=str(outcome.trace_id) if outcome.trace_id else None
        )
