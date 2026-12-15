"""Decoder service: consumes `source_event.received`, writes canonical rows, publishes domain
events after the commit. Also the file processing worker of architecture 25.6: it turns an
uploaded log file or a browser sync into frames and decodes them through the same pipeline."""

import asyncio
import contextlib
import uuid
from collections.abc import Sequence
from datetime import datetime

import httpx
from sqlalchemy import tuple_

from protect_decoder.logfiles import handle_log_file, refresh_summary
from protect_decoder.pipeline import Outcome, process_source_event, publish_outcome
from shared import reprocessing
from shared.bus import Message, Topic
from shared.connectivity import history
from shared.database import session_scope
from shared.domain.attribution import extend_first_assignments, publish_job
from shared.ingest import (
    ReceptionRef,
    link_event_receptions,
    retained_events,
    unlinked_receptions,
)
from shared.logger import get_logger
from shared.models import DataSource, DeviceLogFile, ExternalIdentity, SourceEvent
from shared.timeutil import utc_now
from shared.trace import ApplicationError
from shared.worker import Worker

log = get_logger("decoder")

# Retained events of one identity are walked in pages of this many, oldest first.
WALK_PAGE = 200


def build_worker() -> Worker:
    worker = Worker("decoder")

    async def decode(
        source_event_id: int,
        ingested_at: datetime,
        *,
        reprocess: bool,
        device_id: uuid.UUID | None = None,
        receptions: Sequence[ReceptionRef] = (),
    ) -> Outcome:
        async with session_scope() as session:
            try:
                if device_id is not None and receptions:
                    await link_event_receptions(session, device_id, receptions)
                outcome = await process_source_event(
                    session, source_event_id, ingested_at, reprocess=reprocess, device_id=device_id
                )
            except Exception:
                await (
                    session.commit()
                )  # keep the failed status and the trace, then let the bus decide
                raise
            await session.commit()
        await publish_outcome(worker.bus, outcome)
        log.info(
            "source event processed",
            source_event_id=outcome.source_event_id,
            status=outcome.status,
            created=outcome.created,
            duplicates=outcome.duplicates,
        )
        return outcome

    async def handle(message: Message) -> None:
        payload = message.payload
        try:
            await decode(
                int(payload["source_event_id"]),
                datetime.fromisoformat(payload["ingested_at"]),
                reprocess=bool(payload.get("reprocess", False)),
            )
        except ApplicationError as error:
            if error.retryable:
                raise
            # a refusal that no retry can change (a frame that does not decode, no keys, a
            # contradicting EUI) is recorded on the event and its trace, which Needs attention
            # lists under Failed source events with "Decode again"; a dead letter would say
            # the same thing a second time and raise a system alert over a garbage frame
            # (decision D349, Tim, 2026-10-21). The message is done.
            log.warning(
                "source event refused",
                source_event_id=payload.get("source_event_id"),
                error_code=error.code,
                error=str(error),
            )

    async def on_identity_reprocess(message: Message) -> None:
        """Walk the retained events of an identity that got a device (decision D121): marked
        begun, then oldest first, in pages, each given the device and decoded and committed on
        its own with the progress moved after it, the receptions of the page linked as it
        goes, so a redelivery of the message carries on
        with what is left and a failing event (marked failed by the pipeline) does not stop
        the rest. Nothing is marked up front: a statement over an identity's whole history
        decompresses every compressed batch of its source, and TimescaleDB stops a
        transaction at 100,000 tuples (the 500 of 2026-09-24). The keyset moves past a
        failed event, so one that fails again is not walked twice."""
        identity_id = uuid.UUID(message.payload["external_identity_id"])
        async with session_scope() as session:
            identity = await session.get(ExternalIdentity, identity_id)
            if identity is None or identity.device_id is None:
                log.warning(
                    "identity to reprocess has no device", external_identity_id=str(identity_id)
                )
                await reprocessing.end_walk(worker.bus.redis, identity_id)
                return
            device_id = identity.device_id
            session.expunge(identity)
        await reprocessing.begin_walk(worker.bus.redis, identity_id)
        after: tuple[datetime, int] | None = None
        processed = failed = 0
        earliest: datetime | None = None  # the oldest record the walk decoded (D395)
        touched_files: set[uuid.UUID] = set()  # the card files whose frames were walked (D342)
        while True:
            async with session_scope() as session:
                statement = retained_events(identity).limit(WALK_PAGE)
                if after is not None:
                    statement = statement.where(
                        tuple_(SourceEvent.ingested_at, SourceEvent.id) > after
                    )
                rows = (
                    await session.execute(
                        statement.add_columns(
                            SourceEvent.network_received_at,
                            SourceEvent.provider_metadata["log_file_id"].astext,
                        )
                    )
                ).all()
                page = [(int(event_id), ingested_at) for event_id, ingested_at, _, _ in rows]
                received = [r for _, _, r, _ in rows if r is not None]
                for _, _, _, file_id in rows:
                    if file_id:
                        with contextlib.suppress(ValueError):
                            touched_files.add(uuid.UUID(str(file_id)))
                receptions = await unlinked_receptions(
                    session, page, earliest=min(received) if received else None
                )
            if not page:
                break
            for event_id, ingested_at in page:
                try:
                    outcome = await decode(
                        event_id,
                        ingested_at,
                        reprocess=True,
                        device_id=device_id,
                        receptions=receptions.get((event_id, ingested_at), ()),
                    )
                    processed += 1
                    if outcome.earliest is not None:
                        earliest = min(earliest or outcome.earliest, outcome.earliest)
                except Exception:
                    failed += 1
                    log.exception("retained event failed", source_event_id=event_id)
                after = (ingested_at, event_id)
                # after every event, not every page: a device with 26 events stood at "0 of
                # 26" for its whole walk and a person reloads a page that seems stuck (Tim,
                # 2026-11-11); one small Redis write beside an event's own transaction
                await reprocessing.advance_walk(worker.bus.redis, identity_id, processed + failed)
        # the SD card files the walk touched say what their frames became now (decision D342:
        # a tracker added after the card was read, its files processed without a second upload)
        for file_id in touched_files:
            async with session_scope() as session:
                row = await session.get(DeviceLogFile, file_id)
                if row is not None:
                    await refresh_summary(session, row)
                    await session.commit()
        # a device made to start at its first sighting gets the records its retained uplinks
        # carried from before they arrived (decision D395, Tim, 2026-11-17: a record's device
        # time is always earlier than its arrival, so the first one of every new device, and
        # everything a device had buffered, stayed without a project). The rule and its guards
        # are the log file's (decision D330): one project assignment ever, or nothing moves.
        moved = 0
        if message.payload.get("history") and earliest is not None:
            async with session_scope() as session:
                extended, jobs = await extend_first_assignments(
                    session, device_id, earliest, reason="identity.history"
                )
                await session.commit()
            for job in jobs:
                await publish_job(worker.bus, job)
            moved = len(extended)
        await reprocessing.end_walk(worker.bus.redis, identity_id)
        log.info(
            "identity reprocessed",
            external_identity_id=str(identity_id),
            processed=processed,
            failed=failed,
            files_refreshed=len(touched_files),
            assignments_moved=moved,
        )

    async def on_history_import(message: Message) -> None:
        """A platform's kept history brought in for one data source (decision D484), as a run
        the pages can follow (phase 54): the counts after every device and every 200 samples,
        the result left in Redis when it ends, whatever way it ends."""
        source_id = uuid.UUID(message.payload["data_source_id"])
        redis = worker.bus.redis
        counts = history.HistoryImport()

        async def progress(so_far: history.HistoryImport) -> None:
            nonlocal counts
            counts = so_far
            await history.update_run(redis, source_id, so_far)

        error: str | None = None
        try:
            async with session_scope() as session:
                source = await session.get(DataSource, source_id)
                if source is None:
                    error = "the data source is gone"
                else:
                    counts = await history.import_history(
                        session, worker.bus, source, progress=progress
                    )
        except ApplicationError as exc:
            error = str(exc)
        except httpx.HTTPError as exc:
            error = f"platform unreachable: {exc}"
        await history.update_run(redis, source_id, counts, finished_at=utc_now(), error=error)
        log.info(
            "history import finished",
            data_source_id=str(source_id),
            imported=counts.imported,
            known=counts.known,
            unreadable=counts.unreadable,
            error=error,
        )

    async def on_log_file(message: Message) -> None:
        await handle_log_file(worker.bus, message.payload)

    worker.subscribe(Topic.SOURCE_EVENT_RECEIVED, handle)
    worker.subscribe(Topic.LOG_FILE_UPLOADED, on_log_file)
    worker.subscribe(Topic.IDENTITY_REPROCESS_REQUESTED, on_identity_reprocess)
    worker.subscribe(Topic.HISTORY_IMPORT_REQUESTED, on_history_import)
    return worker


def main() -> None:
    asyncio.run(build_worker().run())


if __name__ == "__main__":
    main()
