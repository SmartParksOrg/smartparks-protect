# Features: sites, zones, geofences, routes and fence lines

A feature is a shape a project keeps on its map: a site (a point), a zone or a geofence (an
area), a route (a line) or a fence line (a line with a status, see [fences and
traps](../devices/fences-and-traps.md)). Rules use them: a geofence starts an exit rule, a site
or a zone a proximity rule, and the grazing analysis reads zones and geofences as its areas.
Project admins manage them under Project admin, Features, and on the live map with the draw
tool. There are three ways to make one.

## Draw

"New feature" on the Features page opens a map over what the project already has; the draw
tool on the live map does the same in place. A site is one click, a route or a fence line a
sequence of clicks, an area a closed sequence, and a circle is dragged from its centre. A
finished shape stays editable until it is saved: drag a vertex to move it, drag a midpoint to
add one, Delete removes one. The bar shows the length, area or radius while you draw.

## Import a file

"Import" on the Features page reads a file people already have: a shapefile (the `.shp`,
`.shx`, `.dbf` and `.prj` files zipped together), KML, KMZ, GPX, GeoJSON or GeoParquet (a
`.parquet` file as QGIS, ArcGIS Pro, GeoPandas or Ecoscope write it, the geometry as WKB and
named in the file's `geo` metadata). Every shape it holds is shown on a map and listed with a
checkbox, a name and a type: a polygon becomes a zone (or a geofence), a line a route (or a
fence line), a point a site. Keep the shapes you want and import them; each becomes a feature
of the project with the file's name kept in its attributes. A file holds at most 200 shapes at
once; altitudes are dropped, and a shape made of several parts is imported as one feature per
part.

The names come from a column of the file. Protect picks the column that looks like one
(`name`, `naam`, `nom`, `nombre`, `title`, `label` and a few more, whatever their case, an `id`
last); "Name from" above the list takes any other column, or numbers the shapes. A name can
still be typed per row.

A file in another projection than WGS 84 lands where it belongs: a shapefile, a GeoParquet file
and a GeoJSON file with a `crs` member are read by the server, which brings them to WGS 84 with
the official transformation of their datum (RD New and Belgian Lambert 72 to within a metre).
The file is not stored. A shapefile without its `.prj` is read only when its coordinates are
longitude and latitude, and a projection whose datum has no known transformation is refused
with the reason; save such a file in WGS 84 (EPSG:4326) and import it again. KML, KMZ, GPX and
GeoJSON without `crs` are longitude and latitude by definition and are read in the browser.

## A feature's page

A feature's name on the Features page opens its own page: the shape on a small map in its
colour, its area and perimeter or length, and its name, type and colour, changed in place.
"Edit the shape" opens the drawing editor on it (drag a vertex, a midpoint adds one, Delete
removes one); a shape in several parts or with a hole is shown but not redrawn. The map pin on
a row, and on the page, opens the feature on the live map; the title of a feature's panel on
the live map leads back to its page.

A feature imported from a file shows what the file says of it: the file's name, size and
projection, "Download" for the file exactly as it was uploaded, and every attribute the file
gave the feature. "Restore from file" puts back the name and the shape the file gave it, after
a rename or a redraw; the type and the colour stay. The file is kept on the server from the
moment at least one feature is imported from it; a preview that is cancelled stores nothing.
Features imported before 2026-12-17 have no stored file. The attributes show in the file's own
column order.

"Import files" on the Features page lists the stored files, newest first, with how many
features come from each, to download or delete. Deleting a file removes only the file: the
features made from it stay, and each still knows what the file gave it, so "Restore from file"
keeps working; only the download is gone.

## Rules on a feature

A feature's page has a Rules card with a tile for each situation its shape lends itself to: an
area **Leaves an area**, **Enters an area**, **Comes near** and **Too fast in an area**, a site
**Comes near** and **Goes away**, a road **Off the road** and **Comes near**. A tile opens the
same three steps as the Rules page (see [Rules](../rules/index.md)), with this feature already
chosen and its distance drawn around it on the map. An area's **Comes near** fires when an
animal comes within the distance from outside, once; animals living in the area, or walking out
of it, do not set it off. The card lists the rules naming the feature with a switch each; a
click opens one in the steps, or in the technical editor when the steps cannot show it whole.
A line under them counts the rules that hold for every feature of its type, and the distances of
the feature's rules are drawn on its map, dashed. A fence line's page has the same card with the fence's own tiles: **Fence down** for the monitors standing on the line, starting at the voltage the line counts as down under, **Fence monitor silent** for the same monitors, and **Comes near** for animals approaching the line. The monitors are chosen ones in the steps, so one can be left out, and the sentence names them as "a monitor of" the line. The card lists the rules naming the line or its monitors, and counts the fence rules that hold for every monitor.

## Rename

The pencil on a feature's row of the Features page renames it. Names are unique within a
project; a name already in use is refused with the reason.

## Colours

Every feature is drawn in the map's usual green until it is given a colour of its own. The swatch
before a feature's name on the Features page opens three choices: the colour picker, a random
colour (the dice) and the usual colour again. The colour shows on the live map and in the data
explorer, as the fill and the outline of an area, a line, or a site's dot. A fence line keeps the
colour of its level. In the import, each shape has the same swatch, and the dice above the list
gives every shape a colour of its own at once.

## Roads

A road network is a **route** feature, and the **Off the roads** rule template measures from
every route of the project (phase 38, decision D300): a vehicle farther than 50 metres from all
of them for two minutes raises `OFF_ROAD`. A route's panel on the live map and the Features list
offer "Create rule" with that template. Roads reach the project in three ways, and none of them
asks a map service (Tim, 2026-09-27: organisations have their roads in GIS already):

- **Import** the file the organisation has: the lines of a shapefile, KML, KMZ, GPX, GeoJSON
  or GeoParquet become routes, one each, or with "Save the kept lines as one route" one road network under a
  name.
- **Draw** a route with New feature, type route.
- **Combine** existing line features: tick the routes on the Features page and "Combine N into
  one route" keeps them as one, the parts staying unless asked to go with it, so roads drawn or
  imported one by one become the road network the rule reads.

## Propose an area from the map

Most areas are already marked on the ground: a block between two roads and a river, a fenced
camp, a forest or a lake the map knows. Under "New feature" for a zone or a geofence, and in
the live map's draw tool, "Propose" turns a gesture into candidates instead of a vertex.

**A click** reads a box of 1.5 km around the point; **dragging** reads the box you draw. Either
way the box is on the map before it is read and its size is named in square kilometres, so
what is being asked for is never a guess. The server joins OpenStreetMap's roads, tracks,
rivers, fences and railways inside it into the faces they enclose, and answers the face that
contains the middle of the box together with every OpenStreetMap area that contains it (a
protected area, a forest, a lake, a landuse), smallest first, with its size. The ways people
walk on, footpaths, paths, steps, cycleways and bridleways, do not cut the face: a dune
reserve is threaded with them, and a block cut by every one of them is a fragment of a few
hectares rather than a zone.

The candidates show as faint outlines; "Use" puts one in the editor and brings it into view,
where it is adjusted like any drawn shape, named and saved; an area OpenStreetMap names fills
the name in.

A read takes seconds, so while one is running the bar shows a spinner with **Cancel**, and
another click or drag is ignored rather than starting a second read, a second read is what
makes the public server refuse the first. The map keeps panning and zooming throughout.

A box larger than **25 km²** is refused before anything is sent, and one over 9 km² says it may
take a while. Those are not arbitrary: a box of 9 km² over the Kennemer dunes answers in about
3 seconds with a megabyte, one of 100 km² takes 11 seconds and 14 megabytes, and the same box
over a Namibian reserve comes back as a refusal. For a whole reserve, find it by name instead, through a search
that reads only the named areas and stays fast whatever the size.

### Or find it by name

Under the same Propose, a box takes a name: type "Kraansvlak" and the OpenStreetMap areas whose
name holds that text, in the part of the map on screen, come back as the same candidates, best
match first. It is the way in when you know what the area is called and not exactly where its
edge runs, and it does not depend on clicking the right spot. Only areas answer, never a
street or a building of the same name. Move the map over the reserve first; if the view is
wider than about 150 km, its middle is searched and the list says so.

What to expect:

- Where OpenStreetMap has the tracks and streams of the reserve, the enclosed face is the
  block you meant. Where it has one road through the whole park, the face is large and marked
  "cut by the edge of the search box", which means the box and not the landscape closed it;
  draw that one, or start from a smaller area OpenStreetMap already holds.
- The data is OpenStreetMap's, under the ODbL, and the attribution is shown under the list. A
  feature made from it is yours to edit; nothing links back.
- The server asks public Overpass instances (`OVERPASS_URL`, several addresses separated by
  commas, tried in turn); a server that reads a lot can point that at its own instance. A
  public instance refuses a read now and then, and a refusal moves on to the next address
  rather than waiting on the same one. When every address refuses, the interface says so;
  click again, or drag a smaller box.
- Nothing is proposed from satellite imagery. Where OpenStreetMap has nothing, the shape is
  drawn by hand.

## Several areas as one zone

A zone a reserve works with is often several areas on the map: Zuid-Kennemerland, Duin en
Kruidberg, Midden-Herenduin and Heerenduinen are one dune area to the people who patrol them.
They are combined into one feature, which rules, the grazing analysis and the map then read as
a single zone.

- **While proposing.** Tick as many candidates as you want in the Propose list, after a name
  search or a click, and "Use N areas as one zone" puts their union in the editor, ready to be
  named and saved.
- **From the features you already have.** Tick the rows on the Features page and "Combine N
  into one zone" shows the union over its parts with its size, takes a name and a type, and
  saves it. The parts stay unless you ask for them to be removed with it.

Ground that two parts share is counted once, so the combined zone's hectares are the ground it
covers, not the sum of its parts. If you keep the parts as zones of their own **and** the
combined zone, the grazing analysis reports both, and the same ground appears in both rows.

A zone whose parts do not touch is kept as one feature in several pieces, and a zone with an
enclave inside it keeps its hole; both work everywhere, but the drawing editor holds one ring
at a time, so it cannot correct them vertex by vertex. The interface says so when it happens.
