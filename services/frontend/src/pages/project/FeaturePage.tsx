import { useTranslation } from "react-i18next";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Download,
  MapPinned,
  PenLine,
  RotateCcw,
  Trash2,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";

import { api, downloadFile } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { Feature, FeatureFile, Page as PageType, Rule } from "@/api/types";
import { ColorChoice } from "@/components/common/ColorChoice";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Page, PageHeader } from "@/components/common/PageHeader";
import { FeatureMap, type Ring } from "@/components/features/FeatureMap";
import { FeatureRulesCard } from "@/components/features/FeatureRulesCard";
import { DrawMap } from "@/components/map/DrawMap";
import { circlePolygon } from "@/components/map/networkLocations";
import { drawKindFor } from "@/components/map/featureTools";
import { heldByEditor } from "@/components/map/propose";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMutationToast } from "@/hooks/useMutationToast";
import { usePermissions } from "@/hooks/useProjects";
import { formatArea, formatLength, measure } from "@/lib/geodesy";
import { circlesOf } from "@/lib/featureRules";
import { formatTime } from "@/lib/format";

/** The types a shape can be: an area a zone or a geofence, a line a route or a fence line. */
function typesFor(geometry: GeoJSON.Geometry): string[] {
  if (geometry.type === "Point" || geometry.type === "MultiPoint")
    return ["site"];
  if (geometry.type === "LineString" || geometry.type === "MultiLineString")
    return ["route", "fence"];
  return ["zone", "geofence"];
}

/** Whether the drawing editor can hold the shape: one polygon without holes, one line, one
 * point. A shape in several parts is shown, and restored from its file, but not redrawn. */
function editable(geometry: GeoJSON.Geometry): boolean {
  if (geometry.type === "Point" || geometry.type === "LineString") return true;
  return heldByEditor(geometry);
}

/**
 * A feature's own page (Tim, 2026-12-17): the shape on a map in its colour, its name, type,
 * colour and measures, the shape corrected in the drawing editor, and, for a feature imported
 * from a stored file (decision D488), the file to download, what the file says of it, and
 * "Restore from file" for its name and shape.
 */
export function FeaturePage() {
  const { t } = useTranslation();
  const { projectId = "", featureId = "" } = useParams();
  const { can } = usePermissions(projectId);
  const canWrite = can("features:write");
  const navigate = useNavigate();
  const feature = useQuery({
    queryKey: [...queryKeys.features(projectId), featureId],
    queryFn: () =>
      api.get<Feature>(`/api/v1/projects/${projectId}/features/${featureId}`),
  });
  const fileId = feature.data?.import_file_id ?? null;
  const file = useQuery({
    queryKey: [...queryKeys.features(projectId), "files", fileId],
    queryFn: () =>
      api.get<FeatureFile>(
        `/api/v1/projects/${projectId}/feature-files/${fileId}`,
      ),
    enabled: fileId !== null,
  });
  const invalidate = [queryKeys.features(projectId)];
  const url = `/api/v1/projects/${projectId}/features/${featureId}`;
  const change = useMutationToast({
    mutationFn: (
      body: Partial<Pick<Feature, "name" | "feature_type" | "color">> & {
        geometry?: GeoJSON.Geometry;
      },
    ) => api.patch<Feature>(url, { body }),
    invalidate,
  });
  const restore = useMutationToast({
    mutationFn: () => api.post<Feature>(`${url}/restore`),
    invalidate,
    success: t("Restored from the file"),
    onSuccess: () => setRestoring(false),
  });
  const remove = useMutationToast({
    mutationFn: () => api.delete(url),
    invalidate,
    success: t("Feature deleted"),
    onSuccess: () => navigate(`/projects/${projectId}/admin/features`),
  });
  const [name, setName] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [drawn, setDrawn] = useState<GeoJSON.Geometry | null>(null);
  const [restoring, setRestoring] = useState(false);
  // the circles of a point (Tim, 2026-12-17): its rules' distances, and the one being set
  const [draft, setDraft] = useState<number | null>(null);
  const rules = useQuery({
    queryKey: queryKeys.rules(projectId),
    queryFn: () =>
      api.get<PageType<Rule>>(`/api/v1/projects/${projectId}/rules`, {
        query: { limit: 500 },
      }),
  });
  // the distances to draw: the one being set first, then the rules' (at most ten)
  const distances = useMemo(
    () =>
      [
        ...(draft ? [{ meters: draft, draft: true, enabled: true }] : []),
        ...circlesOf(rules.data?.items ?? [], featureId).map((c) => ({
          ...c,
          draft: false,
        })),
      ].slice(0, 10),
    [rules.data, featureId, draft],
  );
  const shape = (feature.data?.geometry ?? null) as GeoJSON.Geometry | null;
  const isPointShape = shape?.type === "Point";
  // a zone's or a line's areas come from the server, measured on the ground; the last answer
  // stays drawn while the next distance is on its way
  const buffers = useQuery({
    queryKey: [
      ...queryKeys.features(projectId),
      featureId,
      "buffers",
      distances.map((d) => d.meters),
    ],
    queryFn: ({ signal }) =>
      api.get<GeoJSON.Geometry[]>(
        `/api/v1/projects/${projectId}/features/${featureId}/buffers`,
        { query: { m: distances.map((d) => String(d.meters)) }, signal },
      ),
    enabled: shape !== null && !isPointShape && distances.length > 0,
    placeholderData: keepPreviousData,
  });
  const rings = useMemo((): Ring[] => {
    if (!shape || distances.length === 0) return [];
    if (shape.type === "Point") {
      const [lon, lat] = shape.coordinates;
      return distances.map((d) => ({
        geometry: circlePolygon(lat, lon, d.meters),
        draft: d.draft,
        enabled: d.enabled,
      }));
    }
    const answered = buffers.data ?? [];
    return distances.flatMap((d, i) =>
      answered[i]
        ? [{ geometry: answered[i], draft: d.draft, enabled: d.enabled }]
        : [],
    );
  }, [shape, distances, buffers.data]);
  const [removing, setRemoving] = useState(false);

  const f = feature.data;
  const geometry = (f?.geometry ?? null) as GeoJSON.Geometry | null;
  const m = measure(geometry);
  const source = f?.import_source ?? null;
  const properties = Object.entries(
    (source?.properties ?? {}) as Record<string, unknown>,
  );
  const shownName = name ?? f?.name ?? "";
  return (
    <>
      <PageHeader
        title={f?.name ?? t("Feature")}
        description={f ? f.feature_type : undefined}
        leading={
          <Button asChild variant="ghost" size="icon" aria-label={t("Back")}>
            <Link to={`/projects/${projectId}/admin/features`}>
              <ArrowLeft className="size-4" />
            </Link>
          </Button>
        }
        actions={
          <>
            <Button asChild size="sm" variant="outline">
              <Link to={`/projects/${projectId}/map?feature=${featureId}`}>
                <MapPinned className="size-4" /> {t("Show on the live map")}
              </Link>
            </Button>
            {canWrite && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={t("Delete feature")}
                title={t("Delete feature")}
                onClick={() => setRemoving(true)}
              >
                <Trash2 className="size-4" />
              </Button>
            )}
          </>
        }
      />
      <Page>
        {feature.isError && (
          <p className="text-sm text-destructive">{feature.error.message}</p>
        )}
        {f && geometry && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="space-y-4">
              <Card>
                <CardContent className="space-y-3">
                  <FeatureMap
                    geometry={geometry}
                    color={f.color ?? null}
                    rings={rings}
                  />
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    {m.area_m2 != null && (
                      <span>
                        <span className="text-muted-foreground">
                          {t("Area")}
                        </span>{" "}
                        {formatArea(m.area_m2)}
                      </span>
                    )}
                    {m.length_m != null && (
                      <span>
                        <span className="text-muted-foreground">
                          {m.area_m2 != null ? t("Perimeter") : t("Length")}
                        </span>{" "}
                        {formatLength(m.length_m)}
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      {geometry.type}
                    </span>
                    {canWrite && editable(geometry) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="ml-auto"
                        onClick={() => {
                          setDrawn(null);
                          setDrawing(true);
                        }}
                      >
                        <PenLine className="size-4" /> {t("Edit the shape")}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
              <FeatureRulesCard
                projectId={projectId}
                feature={f}
                canWrite={can("rules:write")}
                onDraft={setDraft}
              />
            </div>
            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">{t("Details")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                  <form
                    className="space-y-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const next = shownName.trim();
                      if (next && next !== f.name)
                        change.mutate(
                          { name: next },
                          { onSuccess: () => setName(null) },
                        );
                    }}
                  >
                    <Label htmlFor="feature-name">{t("Name")}</Label>
                    <div className="flex gap-2">
                      <Input
                        id="feature-name"
                        value={shownName}
                        maxLength={200}
                        disabled={!canWrite}
                        onChange={(e) => setName(e.target.value)}
                      />
                      {canWrite && (
                        <Button
                          type="submit"
                          variant="outline"
                          disabled={
                            !shownName.trim() ||
                            shownName.trim() === f.name ||
                            change.isPending
                          }
                        >
                          {t("Save")}
                        </Button>
                      )}
                    </div>
                  </form>
                  <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-3">
                    <Label>{t("Type")}</Label>
                    <Select
                      value={f.feature_type}
                      disabled={!canWrite || f.feature_type === "fence"}
                      onValueChange={(v) => change.mutate({ feature_type: v })}
                    >
                      <SelectTrigger className="w-40" aria-label={t("Type")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {typesFor(geometry).map((type) => (
                          <SelectItem key={type} value={type}>
                            {type}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Label>{t("Colour")}</Label>
                    <div>
                      <ColorChoice
                        value={f.color ?? null}
                        disabled={change.isPending}
                        onChange={
                          canWrite
                            ? (color) => change.mutate({ color })
                            : undefined
                        }
                      />
                    </div>
                    <span className="text-muted-foreground">{t("Added")}</span>
                    <span>{formatTime(f.created_at)}</span>
                    <span className="text-muted-foreground">
                      {t("Changed")}
                    </span>
                    <span>{formatTime(f.updated_at)}</span>
                  </div>
                  {f.feature_type === "fence" && (
                    <Button asChild size="sm" variant="outline">
                      <Link
                        to={`/projects/${projectId}/features/${f.id}/fence`}
                      >
                        <Zap className="size-4" /> {t("Fence line")}
                      </Link>
                    </Button>
                  )}
                </CardContent>
              </Card>
              {source && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">
                      {t("From the file")}
                    </CardTitle>
                    <CardDescription className="break-all">
                      {file.data
                        ? `${file.data.filename} · ${(file.data.size_bytes / 1024).toFixed(0)} kB${
                            file.data.crs ? ` · ${file.data.crs}` : ""
                          }`
                        : String(f.attributes?.imported_from ?? "")}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <div className="flex flex-wrap gap-2">
                      {file.data && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            downloadFile(
                              `/api/v1/projects/${projectId}/feature-files/${file.data.id}/download`,
                              file.data.filename,
                            ).catch((e: Error) => toast.error(e.message))
                          }
                        >
                          <Download className="size-4" /> {t("Download")}
                        </Button>
                      )}
                      {canWrite && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!source.differs || restore.isPending}
                          title={
                            source.differs
                              ? undefined
                              : t("The feature is as the file gave it")
                          }
                          onClick={() => setRestoring(true)}
                        >
                          <RotateCcw className="size-4" />{" "}
                          {t("Restore from file")}
                        </Button>
                      )}
                    </div>
                    {properties.length > 0 && (
                      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                        {properties.map(([key, value]) => (
                          <div key={key} className="contents">
                            <dt className="text-muted-foreground">{key}</dt>
                            <dd className="break-words">
                              {value === null || value === ""
                                ? "–"
                                : String(value)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        )}
      </Page>
      <Dialog open={drawing} onOpenChange={setDrawing}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("Edit the shape")}</DialogTitle>
            <DialogDescription>
              {t("Drag the vertices; a midpoint adds one, Delete removes one.")}
            </DialogDescription>
          </DialogHeader>
          {drawing && f && geometry && (
            <DrawMap
              kind={drawKindFor(f.feature_type)}
              initial={geometry}
              onChange={setDrawn}
            />
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDrawing(false)}
            >
              {t("Cancel")}
            </Button>
            <Button
              type="button"
              disabled={!drawn || change.isPending}
              onClick={() =>
                drawn &&
                change.mutate(
                  { geometry: drawn },
                  { onSuccess: () => setDrawing(false) },
                )
              }
            >
              {t("Save the shape")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={restoring}
        onOpenChange={setRestoring}
        title={t("Restore from file")}
        description={t(
          "The name and the shape become what the file gave this feature: {{name}}. The type and the colour stay.",
          { name: source?.name ?? "" },
        )}
        confirmLabel={t("Restore")}
        onConfirm={() => restore.mutate(undefined)}
        pending={restore.isPending}
      />
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t("Delete feature")}
        description={t("{{name}} is removed from the map.", {
          name: f?.name ?? "",
        })}
        confirmLabel={t("Delete")}
        onConfirm={() => remove.mutate(undefined)}
        pending={remove.isPending}
      />
    </>
  );
}
