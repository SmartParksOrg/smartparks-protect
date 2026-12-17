import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { Dices, Upload } from "lucide-react";
import type { GeoJSONSource } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { Feature } from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { ColorChoice } from "@/components/common/ColorChoice";
import {
  basemapsFor,
  basemapStyle,
  loadBasemap,
} from "@/components/map/basemap";
import { geometryBounds } from "@/components/map/fit";
import { useMap } from "@/components/map/useMap";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTheme } from "@/hooks/useTheme";
import {
  FEATURE_FILL,
  FEATURE_LINE,
  randomFeatureColor,
} from "@/lib/featureColors";
import {
  ACCEPTED_EXTENSIONS,
  guessNameColumn,
  MAX_SHAPES,
  nameColumns,
  nameFor,
  shapesOfFile,
  type ImportedShape,
  type ServerShapes,
} from "@/lib/importShapes";

/**
 * Areas, routes and sites from a file (phase 33, decisions D268 and D269): every shape of a
 * shapefile zip, KML, KMZ, GPX, GeoJSON or GeoParquet file is shown on a map with a checkbox,
 * a name and a type, and the kept ones are saved as features of the project one request each.
 * A file that can name its own projection is read by the server (decision D486); the names
 * come from a column the person can change ("Name from").
 */

const NUMBERED = "__numbered__";

type FeatureType = "site" | "zone" | "geofence" | "route" | "fence";

interface Row extends ImportedShape {
  keep: boolean;
  type: FeatureType;
  /** Its own colour (decision D487); null keeps the usual green. */
  color: string | null;
}

const TYPES_BY_GEOMETRY: Record<ImportedShape["featureType"], FeatureType[]> = {
  site: ["site"],
  route: ["route", "fence"],
  zone: ["zone", "geofence"],
};

function ShapesMap({ rows }: { rows: Row[] }) {
  const container = useRef<HTMLDivElement | null>(null);
  const { resolved } = useTheme();
  const { mapRef, ready } = useMap(
    container,
    basemapStyle(loadBasemap(), basemapsFor(null), resolved === "dark"),
    [31.5, -24.9],
    4,
  );
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: rows.map((r) => ({
        type: "Feature",
        geometry: r.geometry,
        properties: { keep: r.keep, color: r.color },
      })),
    };
    const source = map.getSource("import") as GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
      return;
    }
    map.addSource("import", { type: "geojson", data });
    map.addLayer({
      id: "import-fill",
      type: "fill",
      source: "import",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: {
        "fill-color": ["coalesce", ["get", "color"], FEATURE_FILL],
        "fill-opacity": ["case", ["get", "keep"], 0.35, 0.08],
      },
    });
    map.addLayer({
      id: "import-line",
      type: "line",
      source: "import",
      paint: {
        "line-color": ["coalesce", ["get", "color"], FEATURE_LINE],
        "line-width": 2,
        "line-opacity": ["case", ["get", "keep"], 1, 0.3],
      },
    });
    map.addLayer({
      id: "import-point",
      type: "circle",
      source: "import",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-radius": 5,
        "circle-color": ["coalesce", ["get", "color"], FEATURE_LINE],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 2,
        "circle-opacity": ["case", ["get", "keep"], 1, 0.3],
      },
    });
    const bounds = geometryBounds(
      rows as unknown as {
        geometry: { type: string; coordinates: unknown } | null;
      }[],
    );
    if (bounds)
      map.fitBounds(bounds, { padding: 30, duration: 0, maxZoom: 15 });
  }, [mapRef, ready, rows]);
  return <div ref={container} className="z-0 h-56 w-full rounded-md border" />;
}

export function ImportFeaturesDialog({
  projectId,
  open,
  onOpenChange,
}: {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<Row[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [nameColumn, setNameColumn] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  // the file as chosen, saved with the features (decision D488), and the projection the
  // server read it in, when the server read it
  const [original, setOriginal] = useState<File | null>(null);
  const [crs, setCrs] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(
    null,
  );
  // a road network from a GIS file is many lines that are one thing to the people who drive
  // it (Tim, 2026-09-27): the kept lines may be saved as one route
  const [asOne, setAsOne] = useState(false);
  const [oneName, setOneName] = useState("");
  const reset = useCallback(() => {
    setRows([]);
    setColumns([]);
    setNameColumn(null);
    setFileName(null);
    setOriginal(null);
    setCrs(null);
    setError(null);
    setSaving(null);
    setAsOne(false);
    setOneName("");
  }, []);
  const read = async (file: File) => {
    setError(null);
    try {
      let readIn: string | null = null;
      const shapes = await shapesOfFile(file, async (f) => {
        const body = new FormData();
        body.append("file", f);
        const read = await api.post<ServerShapes>(
          `/api/v1/projects/${projectId}/features/read-file`,
          { body },
        );
        readIn = read.crs;
        return read;
      });
      if (shapes.length === 0) {
        setError(t("The file holds no shapes"));
        return;
      }
      setFileName(file.name);
      setOriginal(file);
      setCrs(readIn);
      setColumns(nameColumns(shapes));
      setNameColumn(guessNameColumn(shapes));
      setRows(
        shapes.map((s) => ({
          ...s,
          keep: true,
          type: s.featureType,
          color: null,
        })),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const kept = rows.filter((r) => r.keep);
  const allLines =
    kept.length > 1 &&
    kept.every(
      (r) =>
        r.geometry.type === "LineString" ||
        r.geometry.type === "MultiLineString",
    );
  // the kept features and the file itself in one request (decision D488): the file is stored
  // only when something is saved from it, and every feature remembers what the file gave it
  const save = async () => {
    if (!original) return;
    const features =
      asOne && allLines
        ? [
            {
              name: oneName.trim() || fileName || t("Roads"),
              feature_type: "route",
              geometry: {
                type: "MultiLineString",
                coordinates: kept.flatMap((r) =>
                  r.geometry.type === "LineString"
                    ? [r.geometry.coordinates]
                    : (r.geometry as GeoJSON.MultiLineString).coordinates,
                ),
              },
              attributes: { parts: kept.length },
              source: {},
            },
          ]
        : kept.map((row, index) => ({
            name: row.name.trim() || `Shape ${index + 1}`,
            feature_type: row.type,
            geometry: row.geometry,
            color: row.color,
            source: {
              index: row.index,
              part: row.parts > 1 ? row.part : null,
              properties: row.properties,
            },
          }));
    setSaving({ done: 0, total: features.length });
    const body = new FormData();
    body.append("file", original, original.name);
    body.append("features", JSON.stringify(features));
    if (crs) body.append("crs", crs);
    try {
      const made = await api.post<Feature[]>(
        `/api/v1/projects/${projectId}/features/import`,
        { body },
      );
      await queryClient.invalidateQueries({
        queryKey: queryKeys.features(projectId),
      });
      toast.success(
        asOne && allLines
          ? t("One route saved from {{count}} lines", { count: kept.length })
          : t("{{count}} features imported", { count: made.length }),
      );
      reset();
      onOpenChange(false);
    } catch (e) {
      setSaving(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const update = (id: string, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("Import features")}</DialogTitle>
          <DialogDescription>
            {t(
              "A shapefile (as a zip), KML, KMZ, GPX, GeoJSON or GeoParquet file. Every shape is shown first; keep the ones you want, name them and choose their type. At most {{count}} shapes per file.",
              { count: MAX_SHAPES },
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label
            className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground hover:bg-muted"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = e.dataTransfer.files?.[0];
              if (file) void read(file);
            }}
          >
            <Upload className="size-4" />
            {fileName ?? t("Drop a file here or click to choose one")}
            <input
              type="file"
              className="sr-only"
              accept={ACCEPTED_EXTENSIONS.join(",")}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void read(file);
                e.target.value = "";
              }}
            />
          </label>
          {error && (
            <Callout kind="error">
              <span className="whitespace-pre-line">{error}</span>
            </Callout>
          )}
          {rows.length > 0 && (
            <>
              <ShapesMap rows={rows} />
              {columns.length > 0 && (
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-muted-foreground">
                    {t("Name from")}
                  </span>
                  <Select
                    value={nameColumn ?? NUMBERED}
                    onValueChange={(v) => {
                      const column = v === NUMBERED ? null : v;
                      setNameColumn(column);
                      setRows((rs) =>
                        rs.map((r) => ({ ...r, name: nameFor(r, column) })),
                      );
                    }}
                  >
                    <SelectTrigger
                      className="h-8 w-48"
                      aria-label={t("Name from")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {columns.map((column) => (
                        <SelectItem key={column} value={column}>
                          {column}
                        </SelectItem>
                      ))}
                      <SelectItem value={NUMBERED}>{t("Numbered")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="max-h-64 overflow-y-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-card text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="w-8 px-2 py-1">
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          aria-label={t("Keep every shape")}
                          checked={kept.length === rows.length}
                          onChange={(e) =>
                            setRows((rs) =>
                              rs.map((r) => ({ ...r, keep: e.target.checked })),
                            )
                          }
                        />
                      </th>
                      <th className="w-10 px-1 py-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          aria-label={t("A random colour for each")}
                          title={t("A random colour for each")}
                          onClick={() =>
                            setRows((rs) =>
                              rs.map((r) => ({
                                ...r,
                                color: randomFeatureColor(),
                              })),
                            )
                          }
                        >
                          <Dices className="size-4" />
                        </Button>
                      </th>
                      <th className="px-2 py-1">{t("Name")}</th>
                      <th className="px-2 py-1">{t("Type")}</th>
                      <th className="hidden px-2 py-1 sm:table-cell">
                        {t("Geometry")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id} className="border-t">
                        <td className="px-2 py-1">
                          <input
                            type="checkbox"
                            className="size-4 accent-primary"
                            aria-label={t("Keep {{name}}", { name: row.name })}
                            checked={row.keep}
                            onChange={(e) =>
                              update(row.id, { keep: e.target.checked })
                            }
                          />
                        </td>
                        <td className="px-1 py-1">
                          <ColorChoice
                            value={row.color}
                            onChange={(color) => update(row.id, { color })}
                          />
                        </td>
                        <td className="px-2 py-1">
                          <Input
                            className="h-8 min-w-32"
                            value={row.name}
                            onChange={(e) =>
                              update(row.id, { name: e.target.value })
                            }
                            aria-label={t("Name")}
                          />
                        </td>
                        <td className="px-2 py-1">
                          <Select
                            value={row.type}
                            onValueChange={(v) =>
                              update(row.id, { type: v as FeatureType })
                            }
                          >
                            <SelectTrigger
                              className="h-8 w-24 sm:w-32"
                              aria-label={t("Type")}
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {TYPES_BY_GEOMETRY[row.featureType].map(
                                (type) => (
                                  <SelectItem key={type} value={type}>
                                    {type}
                                  </SelectItem>
                                ),
                              )}
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="hidden px-2 py-1 text-xs text-muted-foreground sm:table-cell">
                          {row.geometry.type}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
        {allLines && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <Switch
                checked={asOne}
                onCheckedChange={setAsOne}
                aria-label={t("Save the kept lines as one route")}
              />
              {t("Save the kept lines as one route")}
            </label>
            {asOne && (
              <Input
                className="h-8 w-56"
                value={oneName}
                placeholder={t("Name of the route")}
                aria-label={t("Name of the route")}
                onChange={(e) => setOneName(e.target.value)}
              />
            )}
          </div>
        )}
        <DialogFooter>
          {saving && (
            <span className="mr-auto self-center text-xs text-muted-foreground">
              {t("Saving {{done}} of {{total}}…", saving)}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            {t("Cancel")}
          </Button>
          <Button
            type="button"
            disabled={kept.length === 0 || saving !== null}
            onClick={() => void save()}
          >
            {asOne && allLines
              ? t("Save as one route")
              : t("Import {{count}} features", { count: kept.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
