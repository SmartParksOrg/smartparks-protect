# 0046. Fires, forest alerts and protected areas are shown from their sources, not kept

Date: 2026-12-18

Status: accepted

## Context

After the public observations of GBIF (ADR 0045) Tim asked which public sources matter for
wildlife conservation and chose three to add: fires, deforestation and the boundaries of
protected areas. What each source offers a program, read on 2026-12-18:

- **NASA FIRMS** gives active fires through an Area API: a table of detections in a box over
  the last one to five days. It asks for a free key (a MAP_KEY, for an email address) with 5000
  transactions per ten minutes. Outside North America a detection is there within about three
  hours of the overpass. S-NPP stopped on 2026-11-02 and Terra on 2026-12-01; NOAA-20 and
  NOAA-21 fly. NASA shares the data openly and asks to be named.
- **Global Forest Watch** serves its integrated deforestation alerts (10 m, 30 N to 30 S, by the
  day) as map tiles without a key, filtered by period at the source. Counting alerts in an area
  asks for a key of an account. The data is CC BY 4.0, and GFW itself says the alerts are tree
  cover disturbance, not confirmed deforestation.
- **Protected Planet** (the World Database on Protected and Conserved Areas of UNEP-WCMC and
  IUCN) has an API that needs an approved token and cannot search by place, and a feature
  service its download page links to, which can and needs no token. The terms let the data be
  shown with the citation, the month of the version and a link to the source; they forbid
  commercial use, passing the data on in any downloadable form, and using a superseded version
  (a new one comes each month).

## Decision

Each of the three is a layer on the live map, read live through this server and kept in Redis
for as long as its data lasts (fires half an hour, the others a day). Nothing is stored in
PostgreSQL.

- A project switches a source on in its settings (`public_sources`); each is off until then.
  The fires are off on a server without a key.
- Every read is for the ground around the project's public data areas alone: the zones chosen
  for the observations, with ten kilometres on every side. Outside it nothing is asked.
- Protected areas are shown and never imported. A feature of a project can be exported, which
  the terms forbid for this data, and an imported boundary would outlive its version. So they
  cannot be used in rules.
- Rules on fires or forest alerts are not part of this decision.

## Consequences

- A source that does not answer leaves its layer empty or says why; the rest of the map works.
- Smart Parks needs a MAP_KEY from NASA before the fires show. The fires code is written from
  NASA's documentation and the output its own notebook prints, not from a recorded answer.
- Forest alerts show nothing outside the tropics, which covers Namibia and not the Netherlands.
- Use of Protected Planet's data is non-commercial. Whether UNEP-WCMC is content with a
  platform reading its feature service is not written down anywhere; the service is public and
  linked from their download page. A question to them would settle it.
- Counts of forest alerts per area, and rules on fires, are later work with their own
  decisions.
