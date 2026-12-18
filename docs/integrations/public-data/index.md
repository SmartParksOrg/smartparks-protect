# Public data on the live map

Fires, forest alerts and protected areas from public sources, as layers beside a project's own
data (phase 56, decision D493, ADR 0046). The public observations of GBIF are described on
[their own page](../gbif/index.md).

| Layer | Source | Needs | Covers | Kept |
| --- | --- | --- | --- | --- |
| Fires | NASA FIRMS, the VIIRS instruments of NOAA-20 and NOAA-21 | a free MAP_KEY on the server | the world, the last 1 to 5 days | half an hour |
| Forest alerts | Global Forest Watch, integrated deforestation alerts | nothing | 30 N to 30 S | a day |
| Protected areas | Protected Planet, the World Database on Protected and Conserved Areas | nothing | the world | a day |

## Switching a source on

Under **Project settings, Public data** a project admin first chooses the zones the map shows
public data for, then switches a source on. A source this server cannot read says "Not set up
on this server".

The layers are read for the box around those zones with ten kilometres on every side, since a
fire just outside a boundary matters as much as one inside. Outside that box nothing is asked
of the sources.

## On the live map

The layer panel's tab **Public** gets a row per source that is on:

- **Fires**, with the last 24 hours or 2, 3 or 5 days. A dot per detection, redder and larger
  with more confidence. A click says when the satellite saw it and how sure it was. A detection
  is a hot spot seen from space: it can be a fire, a flare or a hot roof, and it can lie several
  hundred metres off.
- **Forest alerts**, with the last month, 3 months or year, drawn in the source's pinks. The
  alerts are tree cover disturbance, not confirmed deforestation, and the source does not
  recommend them for trends or area estimates.
- **Protected areas**, as outlines, with a row per designation under it (a Natura 2000 site,
  a national park, a management plan), since they lie over one another: untick the ones not
  wanted. A click names every area under it, with its designation and a link to its page on
  Protected Planet.

## What the sources ask

- **NASA FIRMS**: name it as "NASA FIRMS". The key is requested with an email address at
  <https://firms.modaps.eosdis.nasa.gov/api/map_key>; it allows 5000 transactions per ten
  minutes.
- **Global Forest Watch**: CC BY 4.0, shown as "Integrated Deforestation Alerts, UMD/GLAD and
  WUR, Global Forest Watch".
- **Protected Planet**: non-commercial use; the citation with the month of the version is shown
  with the data, with a link to protectedplanet.net. The data may not be passed on, so Protect
  shows the areas and does not import or export them, and they cannot be used in rules.

## For the server's administrator

`FIRMS_MAP_KEY` holds NASA's key (`firms_map_key` in the Ansible host variables); without it the
fires are off. `FIRMS_API_URL`, `GFW_TILES_URL`, `GFW_API_URL` and `PROTECTED_PLANET_URL` name
the sources; an empty one switches that source off on this server. The server must reach the
sources over HTTPS. Answers are kept in Redis; nothing is stored in the database.
