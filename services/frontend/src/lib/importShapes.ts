import { gpx, kml } from "@tmcw/togeojson";
import { unzipSync } from "fflate";

/**
 * Shapes read from a file people already have (phase 33, decisions D268 and D269): a
 * shapefile as a zip, KML, KMZ, GPX, GeoJSON or GeoParquet (decision D312), turned into the
 * shapes the Features page previews and saves as features.
 *
 * A file that can name its own projection is read by the server (decision D486): a shapefile
 * zip, a GeoParquet file, and GeoJSON with a `crs` member. The browser's proj4 lost the datum
 * shift of RD New and Belgian Lambert 72 (shapes 100 to 190 m off, Tim's Kempen-Broek zones on
 * 2026-12-17); PROJ on the server does not. KML, KMZ, GPX and plain GeoJSON are longitude and
 * latitude by definition and stay in the browser. Only the kept shapes are saved.
 */

export interface ImportedShape {
  id: string;
  /** From the name column (`guessNameColumn`, or the one the person picks), else numbered. */
  name: string;
  geometry: GeoJSON.Geometry;
  /** What the shape becomes unless the person says otherwise: a polygon a zone, a line a route,
   * a point a site. */
  featureType: "zone" | "route" | "site";
  /** The file's attributes of the shape, where its name may come from. */
  properties: Record<string, unknown>;
  /** Its feature's place in the file and, for a feature of several parts, which part. */
  index: number;
  part: number;
  parts: number;
}

/** The shapes of a file the server read, in WGS 84 (`POST /features/read-file`). */
export interface ServerShapes {
  crs: string | null;
  features: GeoJSON.Feature[];
}

export type ServerReader = (file: File) => Promise<ServerShapes>;

/** The most shapes one file may bring: a preview with more is no preview. */
export const MAX_SHAPES = 200;

export const ACCEPTED_EXTENSIONS = [
  ".zip",
  ".kml",
  ".kmz",
  ".gpx",
  ".geojson",
  ".json",
  ".parquet",
];

/** Columns that hold a shape's name, most likely first, matched whatever their case: English,
 * Dutch (`Naam`, the Kempen-Broek file), French, Spanish and German, then a title or label,
 * and an id as the last resort. */
const NAME_COLUMNS = [
  "name",
  "naam",
  "nom",
  "nombre",
  "bezeichnung",
  "title",
  "titel",
  "label",
  "id",
];

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot).toLowerCase();
}

/** Two dimensions only: KML and GPX carry an altitude the features API does not take. */
function flat(coordinates: unknown): unknown {
  if (!Array.isArray(coordinates)) return coordinates;
  if (coordinates.length > 0 && typeof coordinates[0] === "number")
    return coordinates.slice(0, 2);
  return coordinates.map(flat);
}

function flatGeometry(geometry: GeoJSON.Geometry): GeoJSON.Geometry[] {
  if (geometry.type === "GeometryCollection")
    return geometry.geometries.flatMap(flatGeometry);
  return [
    {
      type: geometry.type,
      coordinates: flat((geometry as { coordinates: unknown }).coordinates),
    } as GeoJSON.Geometry,
  ];
}

function typeFor(geometry: GeoJSON.Geometry): ImportedShape["featureType"] {
  if (geometry.type === "Point" || geometry.type === "MultiPoint")
    return "site";
  if (geometry.type === "LineString" || geometry.type === "MultiLineString")
    return "route";
  return "zone";
}

function textOf(value: unknown): string | null {
  if (typeof value === "string" && value.trim())
    return value.trim().slice(0, 200);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** The columns a name can come from: those with text or a number in some shape, in the
 * order the file has them. */
export function nameColumns(shapes: ImportedShape[]): string[] {
  const columns: string[] = [];
  for (const shape of shapes)
    for (const [key, value] of Object.entries(shape.properties))
      if (!columns.includes(key) && textOf(value) !== null) columns.push(key);
  return columns;
}

/** The column that most likely holds the names, or null when none looks like it. */
export function guessNameColumn(shapes: ImportedShape[]): string | null {
  const columns = nameColumns(shapes);
  for (const wanted of NAME_COLUMNS) {
    const found = columns.find((c) => c.toLowerCase() === wanted);
    if (found) return found;
  }
  return null;
}

/** A shape's name from a column, numbered when the column is empty for it; the parts of one
 * feature are told apart by a number after the name. */
export function nameFor(shape: ImportedShape, column: string | null): string {
  const name =
    (column !== null ? textOf(shape.properties[column]) : null) ??
    `Shape ${shape.index + 1}`;
  return shape.parts > 1 ? `${name} (${shape.part + 1})` : name;
}

/** The shapes of a GeoJSON document: a feature collection, one feature or a bare geometry;
 * a collection inside a geometry becomes one shape per part. Named from `guessNameColumn`. */
export function shapesOfGeoJson(document: unknown): ImportedShape[] {
  const features: GeoJSON.Feature[] = [];
  const doc = document as { type?: string } | null;
  if (!doc || typeof doc !== "object" || !doc.type) return [];
  if (doc.type === "FeatureCollection")
    features.push(...((doc as GeoJSON.FeatureCollection).features ?? []));
  else if (doc.type === "Feature") features.push(doc as GeoJSON.Feature);
  else
    features.push({
      type: "Feature",
      geometry: doc as GeoJSON.Geometry,
      properties: {},
    });
  const out: ImportedShape[] = [];
  features.forEach((feature, index) => {
    if (!feature.geometry) return;
    const parts = flatGeometry(feature.geometry).filter(
      (g) =>
        "coordinates" in g &&
        Array.isArray(g.coordinates) &&
        g.coordinates.length > 0,
    );
    parts.forEach((geometry, part) => {
      out.push({
        id: `${index}-${part}`,
        name: "",
        geometry,
        featureType: typeFor(geometry),
        properties: { ...(feature.properties ?? {}) },
        index,
        part,
        parts: parts.length,
      });
    });
  });
  const column = guessNameColumn(out);
  return out.map((s) => ({ ...s, name: nameFor(s, column) }));
}

function parseXml(text: string): Document {
  const parsed = new DOMParser().parseFromString(text, "application/xml");
  if (parsed.getElementsByTagName("parsererror").length > 0)
    throw new Error("The file is not well-formed XML");
  return parsed;
}

function kmlOfKmz(bytes: Uint8Array): string {
  const entries = unzipSync(bytes);
  const name =
    Object.keys(entries).find((n) => n.toLowerCase() === "doc.kml") ??
    Object.keys(entries).find((n) => n.toLowerCase().endsWith(".kml"));
  if (!name) throw new Error("The KMZ holds no KML document");
  return new TextDecoder().decode(entries[name]);
}

/** Every shape of a file, by its extension. A file that can name its own projection goes to
 * `readOnServer`. Throws with a plain reason when the file cannot be read; a file with more
 * than `MAX_SHAPES` shapes is refused rather than cut. */
export async function shapesOfFile(
  file: File,
  readOnServer: ServerReader,
): Promise<ImportedShape[]> {
  const extension = extensionOf(file.name);
  let shapes: ImportedShape[];
  if (extension === ".geojson" || extension === ".json") {
    const document = JSON.parse(await file.text()) as { crs?: unknown };
    shapes =
      document && typeof document === "object" && document.crs
        ? await fromServer(file, readOnServer)
        : shapesOfGeoJson(document);
  } else if (extension === ".zip" || extension === ".parquet")
    shapes = await fromServer(file, readOnServer);
  else if (extension === ".shp")
    throw new Error(
      "A shapefile is read from a zip with its .shp, .shx, .dbf and .prj files",
    );
  else if (extension === ".kml")
    shapes = shapesOfGeoJson(kml(parseXml(await file.text())));
  else if (extension === ".kmz")
    shapes = shapesOfGeoJson(
      kml(parseXml(kmlOfKmz(new Uint8Array(await file.arrayBuffer())))),
    );
  else if (extension === ".gpx")
    shapes = shapesOfGeoJson(gpx(parseXml(await file.text())));
  else throw new Error(`Unknown file type ${extension || "(none)"}`);
  if (shapes.length > MAX_SHAPES)
    throw new Error(
      `The file holds ${shapes.length} shapes; at most ${MAX_SHAPES} are imported at once`,
    );
  return shapes;
}

async function fromServer(
  file: File,
  readOnServer: ServerReader,
): Promise<ImportedShape[]> {
  const read = await readOnServer(file);
  return shapesOfGeoJson({
    type: "FeatureCollection",
    features: read.features,
  });
}
