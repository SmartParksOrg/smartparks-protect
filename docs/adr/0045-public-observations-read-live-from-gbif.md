# 0045. Public species observations are read live from GBIF and kept a day

Date: 2026-12-18

Status: accepted

## Context

Tim asked whether public biodiversity data could stand beside Protect's own on the maps and in
the analyses, as the vegetation of Copernicus does (decision D245), and named GBIF,
Observation.org and the NDFF. What each offers a program, read on 2026-12-18:

- **GBIF** has a public API without an account: a search with facets (counts per species or
  dataset without the records), species by name, and map tiles for a list of taxa. Records carry
  CC0, CC BY or CC BY-NC.
- **Observation.org** publishes to GBIF: one dataset of 140 million records under CC BY-NC,
  republished days before this was written, with sensitive species generalised by them. Around
  Kempen-Broek it is 87% of what GBIF holds. Its own API asks for an approved application, and
  its documentation could not be read.
- **The NDFF** is open since 2025 through a website for people; no public read API was found,
  and the secured data asks for a subscription or a contract.

So one source covers nearly all of what the other two hold in public, worldwide, and needs no
account. The question left was how Protect holds it. The Copernicus layer stores weekly numbers
per area, because a batch job costs minutes and credits. GBIF answers in a third of a second,
its data moves by the day, and a copy would have to be refreshed, pruned and kept honest about
licences record by record.

## Decision

**GBIF is the source of public observations** (D491). Observation.org's own API and the NDFF are
left for when there is a reason and an account; the phase names them as follow-ups.

**Nothing of GBIF's is stored.** A project admin keeps a list of taxa the project follows in the
project's settings (`gbif_taxa`, at most 50: species or higher groups). The API reads GBIF when a
page asks, and keeps each answer a day in Redis under a hash of the question
(`shared/biodiversity/cache.py`). Two things are shown: a layer on the live map (GBIF's map
tiles for the list, fetched by this server) and the followed species seen in an area.

**The server stands between the browser and GBIF.** The tiles are proxied, so GBIF does not see
which person looks at which part of a reserve, and the cache serves everyone.

**Attribution is part of every answer.** Most records are CC BY-NC: an area's list names the
datasets and their licences and links to the same search on gbif.org, the map names GBIF while
the layer is on, a record links to its page on GBIF. Observers' names are never read out.

**GBIF failing never fails a page.** A tile comes back empty; a read answers 424 with the reason.

## Consequences

- No account, no migration, no background job; a server without internet shows no layer.
- The newest days of Observation.org are missing until its next publication to GBIF.
- A rule or a report cannot use the observations yet, since there is nothing stored to judge or
  to cite at a moment in time; storing them is a later decision with its own cost.
- Non-commercial use is assumed, which is what Smart Parks' deployments are; a commercial
  deployment would have to filter on licence, which the client can do with one parameter.

## Amendment, 2026-12-18 (decision D492)

The map layer shows records inside the areas a project names alone (its zones and geofences,
`settings["gbif_areas"]`). A tile outside them is answered empty without asking GBIF, and a tile
over them carries the areas as GBIF's `geometry`. Tim saw the first version on the dev server: a
map full of everyone's records gave no overview and fetched data for ground the project does not
work on.
