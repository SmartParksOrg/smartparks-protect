# GBIF answers for the public observations tests

Recorded from the public GBIF API (`https://api.gbif.org`) on 2026-12-18, without an account, for
phase 55 (decision D491). The area is a small box over Kettingdijk in Kempen-Broek
(5.60–5.62 E, 51.205–51.215 N); the taxa are mammals (`taxonKey=359`) and birds (`212`).

- `species_counts.json`: `GET /v1/occurrence/search?geometry=<box>&eventDate=2025-12-01,2026-12-01&limit=0&facet=speciesKey&facet=datasetKey&facetLimit=50&taxonKey=212&taxonKey=359`.
- `occurrences_near.json`: `GET /v1/occurrence/search?decimalLatitude=51.20,51.22&decimalLongitude=5.60,5.63&eventDate=2025-12-01,2026-12-01&taxonKey=359&limit=5`, with the observers' names (`recordedBy`, `identifiedBy` and their ids, `rightsHolder`) and the extensions removed: Protect never shows or keeps them.
- `species_search_vernacular.json`: `GET /v1/species/search?q=everzwijn&qField=VERNACULAR&datasetKey=<backbone>&limit=10`.
- `species_suggest.json`: `GET /v1/species/suggest?q=canis lu&datasetKey=<backbone>&limit=10`.
- `species_5219173.json`, `species_5219173_vernacular.json`, `species_5219173_iucn.json`: the wolf (`Canis lupus`), its vernacular names and its IUCN red-list category.
- `dataset_observation_org.json`: `GET /v1/dataset/8a863029-f435-446a-821e-275f4f641165`, reduced to the fields the attribution reads.
- `adhoc_tile.mvt`: `GET /v2/map/occurrence/adhoc/12/2111/1369.mvt?srs=EPSG:3857&taxonKey=4409131&taxonKey=5219858&mode=GEO_CENTROID` (layer `occurrence`, points with `total`).

The backbone is the GBIF Backbone Taxonomy, `datasetKey=d7dddbf4-2cf0-4f39-9b2a-bb099caae36c`.
