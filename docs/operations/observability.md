# Observability

Two layers (architecture 26.8). Application traces explain what happened in domain language and are always on: every message, command, delivery and export has a processing trace with steps and a structured error, searchable in the Trace explorer and reachable from the object it produced. Technical telemetry, spans and metrics from inside the services, is for developers and operators and is off until you point it at a collector.

## System health

When a system alert is open, System health names it at the top and the health dot names it in its popover, each a link that opens the alert on the System alerts page (Server admin, System alerts), where it is acknowledged or resolved.

Server admin, System health shows the pipeline per area (architecture 26.2): ingestion, decoding, rules and automation, integrations, device control, exports, backup and recovery. Each area has a status and indicators with a link to where you drill down: Needs attention for rejected messages and unknown devices, the Trace explorer of a project for failures by error code, the automation and integration pages for failed deliveries, Backup and recovery for the copies. Workers, stream lag, dead letters and data sources are below the areas; the analysis worker is one of them, and a silent one only stalls analyses. The rules service raises system alerts for stale workers, dead letters, consumer lag and backup problems; they reach you by email or Telegram through a server-level automation. Every signed-in account also carries a small health dot in the top right corner, fed by `GET /system/status`: it summarises the same state in one colour, slow to leave green, and links server admins here (decision D181, ADR 0028).

## Trace explorer

Network, Trace explorer in a project searches processing traces by device, DevEUI, data source, status, error code and time. A trace opens as a timeline: steps in order, each with its duration drawn against the whole, the component, the input and output references and the structured error where it stopped. Every position, measurement, event, alert, command and delivery links to its trace.

Traces are kept per class (architecture 26.9): routine telemetry `TRACE_RETENTION_ROUTINE_DAYS` (30), failed flows `TRACE_RETENTION_FAILED_DAYS` (180), commands `TRACE_RETENTION_COMMAND_DAYS` (365), audit-class traces `TRACE_RETENTION_AUDIT_DAYS` (730). The rules service applies the policy once a day in bounded batches.

## OpenTelemetry

Every Python service can export traces and metrics over OTLP/HTTP. Set `OTEL_EXPORTER_OTLP_ENDPOINT` and restart; nothing else changes. Instrumented: every API request (FastAPI), every database statement (SQLAlchemy), outbound HTTP (httpx), Redis, and one span per bus message per worker (`bus <topic>`) with the processing trace id as the attribute `protect.trace_id`, so a technical trace and an application trace can be joined by that id.

Metrics: `protect.bus.messages` (counter by topic, worker and outcome: ok, retry, crashed, dead_letter) and `protect.bus.handler.duration` (histogram in seconds by topic and worker), next to the request metrics of the FastAPI instrumentation. Stream lag and dead-letter counts are on the System health page and in the API.

### A collector on the server or a laptop

The compose profile `observability` starts `grafana/otel-lgtm`, one container with an OpenTelemetry collector, Prometheus, Tempo, Loki and Grafana:

```bash
# .env
OTEL_EXPORTER_OTLP_ENDPOINT=http://lgtm:4318
COMPOSE_PROFILES=observability
docker compose up -d
```

Grafana is on `http://localhost:3001` (admin / admin, change it). Traces are under Explore, Tempo; metrics under Explore, Prometheus. The container keeps its data in the `lgtm-data` volume. It is sized for a development machine or a small server; a production deployment points the endpoint at its own collector or a hosted service instead, which is a single variable change.

On a server the ports of the collector are bound to localhost only; reach Grafana through an SSH tunnel: `ssh -L 3001:127.0.0.1:3001 <server>`.

## Slow queries

The compose file preloads `pg_stat_statements` and migration 0054 creates the extension, so a
slow path can be named instead of guessed at (Tim, 2026-10-16: why is the decoder so slow). The
statements by total time:

```sql
select calls, round(total_exec_time::numeric / 1000, 1) as total_s,
       round(mean_exec_time::numeric, 2) as mean_ms, rows,
       left(regexp_replace(query, '\s+', ' ', 'g'), 120) as query
from pg_stat_statements
where dbid = (select oid from pg_database where datname = 'smartparks_protect')
order by total_exec_time desc limit 20;
```

`select pg_stat_statements_reset()` starts a fresh count before a measurement. A server that
started without the preload (an older compose file) has the extension but no counts; restart
the database container once with the current compose file.

## Logs

Every service writes one JSON line per event to stdout with `service`, `trace_id` and `request_id`; `docker compose logs -f <service>` follows them and Loki in the observability profile can collect them from Docker. The scheduled backup jobs log to `logs/` in the application directory.

## Traffic

Server admin, Traffic puts the three directions of the server side by side, each with its
own columns because the rows mean different things:

- **Inbound**: every source event across all data sources, newest first, linked to a device
  or not, with the raw payload and the trace per row; filters on data source, identity,
  event type and window. The per-source view under Data sources, Traffic is the focused
  version of the same list.
- **Outbound**: every integration delivery across all projects with its status, attempts,
  the object it carries, the target's answer and the retry and resend actions.
- **Commands**: every command across all devices with its stage, actor and route, opening the
  command's timeline.

A row of counts over the last hour heads the page: events received, failed and from unknown
devices, deliveries and commands per status. Every list is bounded by a window and a row
limit (architecture 13.10); the refresh is five to fifteen seconds.
