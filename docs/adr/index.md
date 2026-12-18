# Architecture decision records

Significant technical decisions are recorded as short ADRs: what was chosen, why, which alternatives were considered and what follows from it. Records are never edited after acceptance; a later ADR supersedes an earlier one.

Copy `template.md` for a new record. Number sequentially. Link the ADR from `PROJECT_PLAN.md` when the related decision in the decisions table is made.

| Number | Title | Status |
| --- | --- | --- |
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | accepted |
| [0002](0002-start-from-scratch.md) | Start from scratch, reuse AddaxAI Connect patterns | accepted |
| [0003](0003-postgresql-timescaledb-postgis.md) | PostgreSQL 17 with TimescaleDB and PostGIS from migration 1 | accepted, confirmed at the phase 4 gate on 2026-09-03 |
| [0004](0004-redis-streams-event-bus.md) | Redis Streams as the event bus | accepted |
| [0005](0005-backend-and-frontend-stack.md) | Backend and frontend stack | accepted |
| [0006](0006-schema-versioning.md) | Schema versioning for bus messages, webhooks and API responses | accepted |
| [0007](0007-canonical-domain-model.md) | Canonical domain model | accepted |
| [0008](0008-device-timestamp-deduplication.md) | Device timestamp deduplication | accepted |
| [0009](0009-processing-trace-model.md) | Processing trace model | accepted |
| [0010](0010-assignment-attribution.md) | Assignment attribution stored on canonical rows | accepted |
| [0011](0011-connectivity-adapter-boundary.md) | Connectivity adapter boundary | accepted |
- [0012 rule representation](0012-rule-representation.md)
- [0013 control action schema](0013-control-action-schema.md)
- [0014 integration deliveries are keyed on the object and retried from a table](0014-integration-deliveries.md)
- [0015 MCP security boundary](0015-mcp-security-boundary.md)
- [0016 backups and observability](0016-backup-and-observability.md)
- [0017 frames as deliveries, built-in channel sources, the browser as a route](0017-multi-path-acquisition.md)
- [0018 immutable source data and layered interpretation](0018-immutable-source-layered-interpretation.md)
- [0019 AI clients write through one policy-gated endpoint](0019-ai-writes-through-one-policy.md)
- [0020 Entity groups as nested folders](0020-entity-groups.md)
- [0021 Firmware-aware device driver layouts](0021-firmware-aware-driver.md)
- [0022 The all-projects scope](0022-all-projects-scope.md)
- [0023 The satellite session behind an Iridium delivery](0023-satellite-session-metadata.md)
- [0024 Network health apart from device health, and the locations a network provides](0024-network-locations.md)
- [0025 Entity types with sub-types and a standard catalogue](0025-entity-type-catalogue.md)
- [0026 One drawing engine for draw and measure, and a circle as a polygon that remembers its centre and radius](0026-draw-and-measure-one-engine.md)
- [0027 The Gateways page shows a project's whole network, and the gateway list is synced daily](0027-gateways-page-scope-and-daily-sync.md)
- [0028 The live map's feed, unread as a seen-up-to time per person, and a health dot slow to worry](0028-live-map-feed-and-health-dot.md)
- [0029 One top bar on every screen, and a night mode that reaches the map](0029-one-top-bar-and-night-mode.md)
- [0030 Roles as named permission sets, custom roles per project, and a member's scope enforced on every read](0030-roles-and-member-scope.md)
- [0031 Analysis as an isolated, optional subsystem](0031-analysis-as-an-isolated-optional-subsystem.md)
- [0032 Attribution repair as a background job with progress](0032-attribution-as-a-background-job.md)
- [0033 PDF reports of analyses made on the server](0033-pdf-reports-made-on-the-server.md)
- [0034 Devices as analysis subjects, with levels](0034-devices-as-analysis-subjects-with-levels.md)
- [0035 Device settings known per device, from the type's catalogue](0035-device-settings-known-per-device.md)
- [0036 Contacts as a canonical record type, and a place a device does not report](0036-contacts-as-a-canonical-record-type.md)
- [0037 Cardiac readings on the scanning device, with only what is published derived](0037-cardiac-readings-on-the-scanning-device.md)
- [0038 Moves take the history along, and assignment changes never wait for a job](0038-moves-take-history-and-jobs-never-block.md)
- [0039 Habitat selection through hrHSA, in an image of the analysis worker's own](0039-habitat-selection-through-hrhsa-in-a-worker-image.md)
- [0040 An offload station's card is read by Protect, frame by frame, with keys held per device](0040-offload-station-cards-as-deliveries-keyed-per-device.md)
- [0041 An assignment boundary moves after the fact, with its neighbour, under audit](0041-assignment-boundaries-moved-after-the-fact.md)
- [0042 Motion that explains, never decorates](0042-motion-that-explains.md)
- [0043 An entity's fields are defined by its type, as an ordered list](0043-entity-fields-by-type.md)
- [0044 Motion is read from accelerometer snapshots, through a source, under honest names](0044-motion-from-snapshots-through-a-source.md)
- [0045 Public species observations are read live from GBIF and kept a day](0045-public-observations-read-live-from-gbif.md)
- [0046 Fires, forest alerts and protected areas are shown from their sources, not kept](0046-public-data-layers-shown-not-kept.md)
