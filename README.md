<p align="center">
  <img src="docs/assets/logo-landscape.webp" alt="Smart Parks" width="220">
</p>

<div align="center">

[![Project status: active. The project has reached a stable, usable state and is being actively developed.](https://www.repostatus.org/badges/latest/active.svg)](https://www.repostatus.org/#active)
![Licence](https://img.shields.io/github/license/SmartParksOrg/smartparks-protect)
![Last commit](https://img.shields.io/github/last-commit/SmartParksOrg/smartparks-protect)
![Latest release](https://img.shields.io/github/v/tag/SmartParksOrg/smartparks-protect?label=release)
[![CI and docs](https://github.com/SmartParksOrg/smartparks-protect/actions/workflows/ci.yml/badge.svg)](https://smartparksorg.github.io/smartparks-protect/)

Documentation: https://smartparksorg.github.io/smartparks-protect/

</div>

# Smart Parks Protect

Self-hosted operational data platform for [Smart Parks](https://www.smartparks.org) deployments. It connects field devices and IoT platforms to one Smart Parks domain and makes that data useful: a live map, analysis and export, a rules engine that turns observations into events and alerts, device control, and durable integrations with systems such as EarthRanger.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/hero-dark.webp">
  <img alt="Smart Parks Protect on a desktop, a tablet and a phone: the live map with an animal's track of the last seven days and its panel" src="docs/assets/screenshots/hero-light.webp">
</picture>

**Status: v2.9.0 released on 2026-09-19**, closing phase 29 with the movement methods: a home range corrected for the autocorrelation of the fixes (our own approximation, named as such) and the movement strategy read off the net squared displacement, on the movement analysis page and in its report. v2.8.0, the same day, brought contact tracing end to end: Bluetooth sightings as a canonical record type of their own, a device's place set by hand, and the analysis module that reads sightings beside position proximity with the warnings that keep the figures honest; with it the Sentinel-2 vegetation of each management area in the grazing analysis, a Dutch interface, the AWT tracker driver, a battery type per device and a gateway named by hand; see `CHANGELOG.md`. `v2.7.0` was skipped. Since then `main` carries fence lines and traps read from the FenceEdge and TrapEdge modes, areas imported from the files people already have or proposed from OpenStreetMap, cardiac monitoring from a LINQII tag with an analysis module that reads the whole record (heart rate, variability, activity and temperature by day, night and resting, before and after an event), the Entities page saying what the devices report, a project that can be archived and then deleted, the live map opening where you left it, a device or an entity moved to another project with its history, with bulk actions for a selection of devices or entities, the speed and course a device reports on the map, the pages and the metrics with a speeding rule, a vehicle use analysis with trips, a stop rule for GPS drift, a path coloured by speed and charts with the known speed limits, roads from an organisation's own files with an off-road rule, a data explorer that asks for its metrics first, dashboards that take any metric as a graph, a table or a number, GeoParquet in the exports and the features import, habitat selection fitted by hrHSA in an analysis image of its own, and offload stations: the SD cards of RangerEdge stations that trackers offload their flash logs to over LP0, read into Protect with each tracker's own keys; none of that is tagged yet. The documentation site is at https://smartparksorg.github.io/smartparks-protect/.

## Core concepts

- **Devices are hardware, entities are what you care about.** An animal, vehicle, gate or weather station is an entity. A tracker or sensor is a device. Time-bounded assignments link them, so hardware can be replaced without losing history.
- **Connectivity adapters** talk to external platforms (ChirpStack, KPN, LORIOT, Traccar, Cloudloop) and know nothing about devices.
- **Device drivers** decode device protocols and encode commands (OpenCollar first) and know nothing about networks.
- **Raw data is kept.** Every inbound message is stored as an immutable source event. Decoded and normalized data (positions, measurements, states, events) link back to it.
- **Canonical time is device time.** Records are attributed to the project and entity that owned the device when the record was generated, not when it arrived.
- **Every record has a trace.** A processing trace explains where a message, command, import or delivery went and where it stopped.
- **Queries are bounded.** Every map, chart, table and export endpoint has a viewport, time range, page or resolution limit.
- **Rules produce meaning.** Versioned, testable rules create events; automations act on them; alerts are events that need a person.
- **Control is bidirectional.** Commands go through one capability-driven path whether a person or an automation issues them.
- **Integrations are first class.** Outbound delivery is durable, retried and inspectable.
- **Devices on the map beside their entities.** A device layer, off by default, shows devices with or without an entity and a device's own track across the entities it tracked.
- **All projects at once for server admins.** The live map, the lists and the network pages over every project, read-only, with devices in no project visible until assigned.
- **Bulk onboarding, assignment and moves.** Unknown identities become devices in one go, a selection of devices joins a project from its first data with an entity each if wanted, a selection of devices in a project gets an entity each with a name per row, and a device or an entity moves to another project with its history from a chosen moment, after a preview of what comes along.
- **ChirpStack onboarding from the tenant.** One tenant API key connects every application of a ChirpStack to the platform's webhook, over native gRPC or grpc-web, application by application and undoable.
- **Simple first.** Every page shows the operational picture; the machinery sits one click deeper on the Data, Connectivity and Network tabs of an entity or device.
- **Entity types with sub-types.** Every server starts with the standard catalogue (wildlife, people, vehicles, infrastructure, environmental sensors, equipment and about 240 sub-types with their icons); a project hides what it does not need. The icons are the EarthRanger set, Apache 2.0, vendored with their licence.
- **The live map is a tool.** Draw a point, line, polygon or circle into a feature, measure with a running length or area, follow your own position, switch base maps and terrain, and see the network's gateways, coverage and locations as layers.
- **A feed on the map.** Alerts and events of the project under the Layers button, unread per person, a toast when an alert fires while the map is open.
- **Network health apart from device health.** Every device has a Connectivity tab per data source, the Gateways page lists a project's whole network with what hears and what is silent, and the gateway list is synced from the platforms daily.
- **A health dot on every page.** Green while every worker reports and no system alert is open, slow to turn amber, red only when the server stops answering.
- **Fence lines and traps.** An electric fence is a feature drawn on the map that reads its status per section from the FenceEdge devices standing on it, live, low, down or unknown, with an event on the stretch that changed; a TrapEdge on a Trap entity reads the door open or closed.
- **Areas without tracing them by hand.** Import the shapefiles, KML, KMZ, GPX or GeoJSON a reserve already has, or let a click on the map propose the block the landscape encloses, find an area by its name, and keep several of them as one zone.
- **Vehicle use.** What the vehicles did: trips with their distance, duration and speed and where they went, driving per day, speeding episodes against a limit, a map of the trips, and a stop rule that keeps a parked receiver's drift out of the distance. Roads are route features from an organisation's own files, drawn, or combined from other lines, and a rule says when a vehicle leaves them.
- **Offload stations.** A RangerEdge with an SD card that trackers offload their flash logs to where no gateway hears them; the card's files are uploaded on the station's page, every frame verified and decrypted with its tracker's own keys, the records decoded as a raw log is, the station an entity on the map and a gateway with its receptions.
- **Habitat selection.** Which habitat the animals selected against what was available to them: a resource selection function fitted by hrHSA (Kasko and Kühn) on satellite layers, distances to the park's features and uploaded GeoTIFFs, validated animal by animal, with the relative selection surface on the map. Runs in the analysis worker's own image.
- **Settings and commands over the air.** A device's settings are read and changed on its Settings tab, by topic and in plain words: changes collect in a draft, are reviewed and sent together, and Protect feeds them to the device within what its firmware takes per receive window, over LoRaWAN or satellite. The live map's panels send the most used commands with one button, a tap or a hold, and follow each command to the device's own confirmation. A server gate keeps this to marked test devices until it is opened.
- **Motion.** How active the animals were, at what hours and on which days, and how long they were still, from the accelerometer sample a device sends with every status message: coverage first, an activity grid by date and hour, day against night, before and after an event. Built to take the firmware's coming Motion Statistics report as a second source.
- **Dashboards.** A shared grid per project: the latest positions on a map, open alerts, recent events, and any metric the project measures as a line, bars, a table per entity or device, or the latest value as a number.
- **Cardiac monitoring.** A LINQII tag the animal wears is heard by its device and its heart rate, variability, activity and body temperature are stored as measurements; an analysis reads them by day, night and resting, as a rhythm, over the period and before and after an event, with what the device heard first.
- **Notifications by email and Telegram.** Automations send alerts to a mailbox or a chat; an SMTP server is optional configuration.

## Documentation

- [`Smart_Parks_Protect_Concept_Architecture.md`](Smart_Parks_Protect_Concept_Architecture.md): the original concept architecture (draft v16, August 2026) the work started from; the built system is described in `DEVELOPERS.md`, `PROJECT_PLAN.md` and the docs site.
- [`PROJECT_PLAN.md`](PROJECT_PLAN.md): phases, decisions, definition of done, session log.
- [`DEVELOPERS.md`](DEVELOPERS.md): how the code works today.
- [`CONVENTIONS.md`](CONVENTIONS.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md): how we work.
- `docs/`: the documentation site (`scripts/dev.sh docs` builds it).

## Quick start

Requirements: Docker with Compose v2. For development also [uv](https://docs.astral.sh/uv/) and Node 24.

```bash
git clone https://github.com/SmartParksOrg/smartparks-protect.git
cd smartparks-protect
cp .env.example .env                                  # set the secrets before any server use
docker compose --profile chirpstack up -d             # database, redis, minio, api, workers, frontend, local ChirpStack
scripts/dev.sh bootstrap-admin you@example.org        # prints the registration link for the first server admin
```

Open the link, create your account, sign in at <http://localhost:3000>. Then let the bootstrap set up the local ChirpStack (tenant, application, device profile, gateway, device) and the demo project in Protect (project, OpenCollar device type, device `SP05-sim` with its DevEUI, entity `Rhino 14`):

```bash
scripts/dev.sh chirpstack-bootstrap --demo --protect-email you@example.org --protect-password '...'
scripts/dev.sh simulate --application-id <id printed by the bootstrap> --count 20 --rate 2
```

The simulator publishes OpenCollar uplinks the way ChirpStack does: a GNSS position per uplink and a status message every fifth. Open the live map of Demo park and watch the rhino move. Traffic, traces and health are under Network and Server admin. Without `--demo` you create the project, types, device and entity yourself under Server admin, or accept the unknown DevEUI from Needs attention.

Endpoints: API docs <http://localhost:8000/api/docs>, health <http://localhost:8000/api/health>, ChirpStack <http://localhost:8080> (admin / admin), MinIO console <http://localhost:9001>.

## Branding a server

The sign-in, registration and password pages sit on one of four Smart Parks landscapes, served unhashed from `services/frontend/public/auth-background-1.webp` to `-4.webp`, so a server can put its own pictures there and restart the frontend without a rebuild. The logos live in `services/frontend/src/assets/brand/`.

## Relationship to AddaxAI Connect

[AddaxAI Connect](https://github.com/PetervanLunteren/AddaxAI-Connect) is the camera trap platform this project learns from. Smart Parks Protect is written from scratch and reuses patterns, not code; the [reuse audit](docs/architecture/addaxai-connect-reuse-audit.md) records what was taken. AddaxAI Connect detections will enter Smart Parks Protect as events through a standard inbound connector.

## Licence

MIT, see [`LICENSE`](LICENSE).
