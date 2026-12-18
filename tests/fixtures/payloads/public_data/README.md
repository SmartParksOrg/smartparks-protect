# Answers of the public data sources (phase 56, decision D493)

Kept on 2026-12-18, without an account or a key.

- `protected_areas.geojson`: Protected Planet's feature service,
  `GET https://data-gis.unep-wcmc.org/server/rest/services/ProtectedPlanet/WDPCA/FeatureServer/1/query?geometry=5.60,51.205,5.62,51.215&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=site_id,site_type,name_eng,name,desig_eng,iucn_cat,status_yr,gov_type,iso3,rep_area&outSR=4326&geometryPrecision=4&maxAllowableOffset=0.002&resultRecordCount=3&f=geojson`:
  the area over Kettingdijk in Kempen-Broek (at most three were asked), its shape thinned hard to keep the file small.
  For the tests alone; the terms of protectedplanet.net forbid passing the data on, so this is
  a sample of the answer's form, not a dataset.
- `protected_service.json`: `GET .../WDPCA/FeatureServer?f=json`, reduced to the citation
  (`copyrightText`) and the layer list.
- `forest_tile.png`: Global Forest Watch's tile cache,
  `GET https://tiles.globalforestwatch.org/gfw_integrated_alerts/latest/dynamic/12/3208/2051.png?render_type=true_color&start_date=2026-10-01&end_date=2026-12-18`
  (Sumatra; `latest` redirected to `v20261218`). `GET https://data-api.globalforestwatch.org/dataset/gfw_integrated_alerts/latest`
  answered 307 with `location: /dataset/gfw_integrated_alerts/v20261218`.
- `firms_invalid_key.txt`: NASA FIRMS,
  `GET https://firms.modaps.eosdis.nasa.gov/api/area/csv/INVALIDKEY/VIIRS_SNPP_NRT/world/1`,
  which answered 400 with this text.
- `firms_area.csv`: **not a recorded answer**. No MAP_KEY existed when this was written, so the
  rows are typed over from the output NASA's own notebook prints
  (`https://firms.modaps.eosdis.nasa.gov/content/notebooks/firms_api_use.ipynb`, the cells for
  `/api/area/csv/<key>/VIIRS_NOAA20_NRT/world/1` and `.../54,5.5,102,40/3`), under the header
  the Area API documents. To be replaced by a real answer once Smart Parks has a key.
