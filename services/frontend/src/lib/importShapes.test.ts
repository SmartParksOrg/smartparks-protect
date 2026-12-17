import { describe, expect, it } from "vitest";

import {
  guessNameColumn,
  nameColumns,
  nameFor,
  type ServerShapes,
  shapesOfFile,
  shapesOfGeoJson,
} from "@/lib/importShapes";

/** A server reader that must not be asked: the file is read in the browser. */
const NOT_ASKED = (): Promise<ServerShapes> => {
  throw new Error("The server was asked");
};

const SQUARE: GeoJSON.Polygon = {
  type: "Polygon",
  coordinates: [
    [
      [5.6, 51.2],
      [5.61, 51.2],
      [5.61, 51.21],
      [5.6, 51.2],
    ],
  ],
};

/** The attribute table of the Kempen-Broek shapefile of 2026-12-17, shortened: the names under
 * `Naam` and an `ID` in capitals, neither of which the import used to find. */
const KEMPEN_BROEK: ServerShapes = {
  crs: "Amersfoort / RD New",
  features: [
    {
      type: "Feature",
      geometry: SQUARE,
      properties: {
        fid: 7,
        Opp: 172.69,
        Naam: "Kettingdijk",
        ID: 9,
        Ras: "Tauros en Exmoor pony",
      },
    },
    {
      type: "Feature",
      geometry: SQUARE,
      properties: {
        fid: 8,
        Opp: 82.53,
        Naam: "Wijfelterbroek",
        ID: 10,
        Ras: "Schotse hooglander",
      },
    },
    {
      type: "Feature",
      geometry: SQUARE,
      properties: { fid: 9, Opp: 51.99, Naam: "", ID: 11, Ras: null },
    },
  ],
};

describe("shapesOfGeoJson", () => {
  it("reads a collection, names shapes from their properties and types them by geometry", () => {
    const shapes = shapesOfGeoJson({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { NAME: "North block" },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [4.6, 52.5],
                [4.61, 52.5],
                [4.61, 52.51],
                [4.6, 52.5],
              ],
            ],
          },
        },
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: [
              [4.6, 52.5, 12],
              [4.61, 52.51, 13],
            ],
          },
        },
        { type: "Feature", properties: null, geometry: null },
      ],
    });
    expect(shapes.map((s) => [s.name, s.featureType])).toEqual([
      ["North block", "zone"],
      ["Shape 2", "route"],
    ]);
    // the altitude is dropped
    expect((shapes[1].geometry as GeoJSON.LineString).coordinates[0]).toEqual([
      4.6, 52.5,
    ]);
  });

  it("splits a geometry collection into one shape per part", () => {
    const shapes = shapesOfGeoJson({
      type: "Feature",
      properties: { name: "Camp" },
      geometry: {
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [4.6, 52.5] },
          { type: "Point", coordinates: [4.7, 52.6] },
        ],
      },
    });
    expect(shapes.map((s) => s.name)).toEqual(["Camp (1)", "Camp (2)"]);
    expect(shapes.every((s) => s.featureType === "site")).toBe(true);
  });
});

describe("shapesOfFile", () => {
  it("reads a KML file with a placemark polygon", async () => {
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Waterhole</name>
<Polygon><outerBoundaryIs><LinearRing><coordinates>
4.60,52.50,0 4.61,52.50,0 4.61,52.51,0 4.60,52.50,0
</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
    const shapes = await shapesOfFile(new File([text], "areas.kml"), NOT_ASKED);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].name).toBe("Waterhole");
    expect(shapes[0].geometry.type).toBe("Polygon");
    expect((shapes[0].geometry as GeoJSON.Polygon).coordinates[0][0]).toEqual([
      4.6, 52.5,
    ]);
  });

  it("reads a GPX track as a route", async () => {
    const text = `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>Patrol</name><trkseg><trkpt lat="52.5" lon="4.6"/><trkpt lat="52.51" lon="4.61"/></trkseg></trk></gpx>`;
    const shapes = await shapesOfFile(
      new File([text], "patrol.gpx"),
      NOT_ASKED,
    );
    expect(shapes.map((s) => [s.name, s.featureType, s.geometry.type])).toEqual(
      [["Patrol", "route", "LineString"]],
    );
  });

  it("refuses a file type it does not know", async () => {
    await expect(
      shapesOfFile(new File(["x"], "areas.dxf"), NOT_ASKED),
    ).rejects.toThrow("Unknown file type");
  });

  it("sends a shapefile zip and GeoParquet to the server, and names from Naam (D486)", async () => {
    for (const name of ["SmartParksProtect_KB.zip", "areas.parquet"]) {
      const asked: string[] = [];
      const shapes = await shapesOfFile(new File(["x"], name), (f) => {
        asked.push(f.name);
        return Promise.resolve(KEMPEN_BROEK);
      });
      expect(asked).toEqual([name]);
      expect(shapes.map((s) => s.name)).toEqual([
        "Kettingdijk",
        "Wijfelterbroek",
        "Shape 3",
      ]);
    }
  });

  it("sends GeoJSON with a crs member to the server and reads plain GeoJSON itself", async () => {
    const plain = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", geometry: SQUARE, properties: { name: "Here" } },
      ],
    };
    const read = await shapesOfFile(
      new File([JSON.stringify(plain)], "a.geojson"),
      NOT_ASKED,
    );
    expect(read.map((s) => s.name)).toEqual(["Here"]);
    let asked = 0;
    const withCrs = {
      ...plain,
      crs: { type: "name", properties: { name: "EPSG:28992" } },
    };
    await shapesOfFile(new File([JSON.stringify(withCrs)], "a.geojson"), () => {
      asked += 1;
      return Promise.resolve(KEMPEN_BROEK);
    });
    expect(asked).toBe(1);
  });

  it("refuses a lone .shp, since its projection and names live beside it", async () => {
    await expect(
      shapesOfFile(new File(["x"], "areas.shp"), NOT_ASKED),
    ).rejects.toThrow("from a zip");
  });
});

describe("name columns", () => {
  const shapes = shapesOfGeoJson({
    type: "FeatureCollection",
    features: KEMPEN_BROEK.features,
  });

  it("lists the columns with text or a number, in the file's order", () => {
    expect(nameColumns(shapes)).toEqual(["fid", "Opp", "Naam", "ID", "Ras"]);
  });

  it("guesses a name column whatever its case, an id only when nothing better is there", () => {
    expect(guessNameColumn(shapes)).toBe("Naam");
    const noNames = shapes.map((s) => ({
      ...s,
      properties: { ID: s.properties.ID },
    }));
    expect(guessNameColumn(noNames)).toBe("ID");
    expect(
      guessNameColumn(shapes.map((s) => ({ ...s, properties: {} }))),
    ).toBeNull();
  });

  it("renames from another column, numbering where it is empty", () => {
    expect(shapes.map((s) => nameFor(s, "Ras"))).toEqual([
      "Tauros en Exmoor pony",
      "Schotse hooglander",
      "Shape 3",
    ]);
    expect(shapes.map((s) => nameFor(s, null))).toEqual([
      "Shape 1",
      "Shape 2",
      "Shape 3",
    ]);
  });
});
