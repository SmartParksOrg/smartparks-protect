# GBIF: public observations

Protect can show what the public has recorded of the species a project follows: sightings from
[GBIF](https://www.gbif.org), the Global Biodiversity Information Facility, which gathers the
records of Observation.org (Waarneming.nl), Waarnemingen.be, iNaturalist, eBird and many
monitoring schemes. No account is needed (decision D491, ADR 0045).

## The species a project follows

Under **Project settings, Public data** each public source has a row with a switch; GBIF is the
one there is. Switched off, the project keeps its list and its zones and shows no observations.
The zones the map shows public data for are chosen at the top of the card and are shared with
the [other public sources](../public-data/index.md). Unfold the row and a project admin keeps
the list: search a species
or a group by its Dutch, English or scientific name and add it, or pick from "Seen most around
this project", the species GBIF holds most records of around the project's features in the last
two years. A group is a genus, family, order or class under its scientific name (`Accipitridae`
for the hawks and eagles). At most 50; an empty list leaves the layer and the cards off.

Under the list the admin chooses the areas the map shows the observations in: the project's
zones and geofences, at most 20. Outside them Protect asks GBIF nothing, so the map stays
readable and no data is fetched for ground the project does not work on. With no area chosen
the layer stays off.

## On the live map

The layer panel gets a tab **Public** with the row **GBIF** and under it the followed species in their groups
(birds, mammals, reptiles, amphibians, fish, insects, plants, fungi, other), each group and each
species with a tick of its own. A group unfolds to its species. The GBIF row is off until switched on, with
a period: the last month, year or five years. Only records inside the chosen areas show. Each
circle is a cell with records in it, larger
with more. A click lists the records near it: the species, the date, the dataset and its
licence, a red-list badge when the species is near threatened or worse, and a link to the record
on GBIF. A place the source blurred (a sensitive species, often to a kilometre) is said in the
row, so the dot is not read as exact.

## Per area

A zone's or geofence's page has **Observed species**: the followed species seen inside it over
the last month, year or five years, with a count each and the red-list badge. Under the list
stand the datasets the records come from with their licences, and a link to the same search on
gbif.org.

## Licences and attribution

Most records are CC BY-NC 4.0 (non-commercial, with attribution); some are CC BY 4.0 or CC0.
Protect names the datasets and licences wherever it shows the records and names GBIF on the map
while the layer is on. It never shows who made an observation. To cite the data in a report,
make a download on gbif.org from the linked search: GBIF gives every download a DOI.

## What it does not have

- **The newest days of Observation.org.** They reach GBIF when Observation.org republishes its
  dataset.
- **The NDFF's secured data**, and anything a source has not published to GBIF.
- **History in Protect.** Nothing is stored: the server asks GBIF when a page asks and keeps the
  answer a day, so a figure can differ from yesterday's when GBIF's data changed.

## For the operator

`GBIF_API_URL` (default `https://api.gbif.org`); empty switches the observations off. The server
must reach GBIF over HTTPS. Answers are kept in Redis for 24 hours under `protect:gbif:*`. When
GBIF does not answer, the map layer is empty and a card says why; nothing else is affected.
