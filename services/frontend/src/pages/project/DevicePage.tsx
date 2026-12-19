import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  Clock,
  Loader2,
  ExternalLink,
  Footprints,
  Gauge,
  MapPin,
  Pencil,
  RefreshCw,
  Table2,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  DeviceAssignments,
  DataSourceBrief,
  DeviceDataSpan,
  DeviceDetail,
  DeviceType,
  EntityAssignmentExtended,
  ExternalIdentity,
  Page as PageType,
  Position,
  ProjectAssignmentExtended,
  ReattributeResult,
} from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { LoadingLines } from "@/components/common/LoadingLines";
import { Page, PageHeader } from "@/components/common/PageHeader";
import { StatusBadge } from "@/components/common/StatusBadge";
import { DeviceControl } from "@/components/control/DeviceControl";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ProgressBar } from "@/components/common/ProgressBar";
import { ClockRepairDialog } from "@/components/curation/ClockRepairDialog";
import {
  CuratedBadge,
  CurateDialog,
  RecordHistoryDialog,
} from "@/components/curation/CurationDialogs";
import { HealthCard } from "@/components/devices/HealthCard";
import { DeviceIntegrationsCard } from "@/components/integrations/DeviceIntegrationsCard";
import { ContactsCard } from "@/components/devices/ContactsCard";
import { LogFilesCard } from "@/components/devices/LogFilesCard";
import { UploadLogButton } from "@/components/devices/UploadLogButton";
import { hasCapability, supportsRawLogs } from "@/lib/capabilities";
import { DeviceTraffic } from "@/components/devices/DeviceTraffic";
import {
  RecordDeliveriesDialog,
  SourceEventDialog,
} from "@/components/devices/ProvenancePanel";
import { WebBleCard } from "@/components/devices/WebBleCard";
import { Icon } from "@/components/icons/Icon";
import { PictureEditor } from "@/components/common/PictureEditor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { recordsHref } from "@/lib/records";
import { MiniMap } from "@/components/map/MiniMap";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AssignEntityDialog } from "@/components/devices/AssignEntityDialog";
import { MoveToProjectDialog } from "@/components/devices/MoveToProjectDialog";
import { AttributionProgress } from "@/components/devices/AttributionProgress";
import { AssignmentsTab } from "@/components/devices/AssignmentsTab";
import {
  BoundaryDialog,
  type BoundaryTarget,
} from "@/components/devices/BoundaryDialog";
import { ConnectivityCards } from "@/components/devices/ConnectivityCard";
import { LocationSourceCard } from "@/components/devices/LocationSourceCard";
import { MeasurementsCard } from "@/components/data/MeasurementsCard";
import { BatteryCard } from "@/components/devices/BatteryCard";
import { TrapCard } from "@/components/devices/TrapCard";
import { BleAddress } from "@/components/devices/BleAddress";
import { ReportingCard } from "@/components/devices/ReportingCard";
import { StaticPositionCard } from "@/components/devices/StaticPositionCard";
import { DeleteDeviceDialog } from "@/components/devices/DeleteDeviceDialog";
import { DeviceNameDialog } from "@/components/devices/DeviceNameDialog";
import { Lp0CredentialsCard } from "@/components/devices/Lp0CredentialsCard";
import { OffloadStationCard } from "@/components/devices/OffloadStationCard";
import { DeviceSettingsTab } from "@/components/devices/DeviceSettingsTab";
import { useAttributionJob } from "@/hooks/useAttributionJob";
import { useDecoding } from "@/hooks/useDecoding";
import { DecodingNotice } from "@/components/devices/DecodingNotice";
import { lastPositionsWindow } from "@/lib/positionsWindow";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useNow } from "@/hooks/useNow";
import { useAt } from "@/hooks/useAt";
import { useTab } from "@/hooks/useTab";
import {
  useAnalysisModules,
  usePermissions,
  useProject,
} from "@/hooks/useProjects";
import { type CurationTarget, clockRepairLink } from "@/lib/curation";
import { formatAgo, formatDuration, formatTime } from "@/lib/format";
import { courseText, speedText } from "@/lib/speed";
import { useAuthStore } from "@/stores/auth";

const TABS = [
  "overview",
  "assignments",
  "data",
  "connectivity",
  "traffic",
  "settings",
] as const;

export function DevicePage() {
  const { t } = useTranslation();
  const { projectId, deviceId = "" } = useParams();
  const user = useAuthStore((s) => s.user);
  const { can } = usePermissions(projectId);
  // the device is its project admins' to manage (decision D337); a server admin manages every one
  const canManage = Boolean(user?.is_superuser) || can("devices:write");
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const modules = useAnalysisModules(projectId);
  const [event, setEvent] = useState<{ id: number; ingestedAt: string } | null>(
    null,
  );
  const [record, setRecord] = useState<number | null>(null);
  const [curating, setCurating] = useState<CurationTarget | null>(null);
  const [history, setHistory] = useState<CurationTarget | null>(null);
  const [assigning, setAssigning] = useState<"entity" | "project" | null>(null);
  const [moving, setMoving] = useState(false);
  const [boundary, setBoundary] = useState<BoundaryTarget | null>(null);
  // the clock repair (decision D450): its dialog; the notice follows a running repair by
  // what the server says of it
  const [clockRepair, setClockRepair] = useState(false);
  const [forgetClock, setForgetClock] = useState(false);
  const navigate = useNavigate();
  const device = useQuery({
    queryKey: queryKeys.device(deviceId),
    queryFn: () => api.get<DeviceDetail>(`/api/v1/devices/${deviceId}`),
  });
  const types = useQuery({
    queryKey: queryKeys.deviceTypes,
    queryFn: () =>
      api.get<PageType<DeviceType>>("/api/v1/device-types", {
        query: { limit: 500 },
      }),
  });
  const around = useAt();
  // the network's locations count here when the device's location source lets them stand in
  const sources =
    device.data && device.data.location_source !== "device" ? "all" : undefined;
  // the 30 days up to the device's last record rather than up to now (Tim, 2026-09-15), so a
  // device silent for a year still shows its last month here; the health card keeps the age
  const recentWindow = lastPositionsWindow(device.data?.last_seen_at);
  const positions = useQuery({
    queryKey: queryKeys.positions(projectId ?? "", {
      deviceId,
      recent: true,
      at: around.at,
      sources,
      to: recentWindow.to,
    }),
    queryFn: () =>
      api.get<Position[]>(`/api/v1/projects/${projectId}/positions`, {
        query: around.at
          ? {
              device_id: deviceId,
              limit: 50,
              from: around.from,
              to: around.to,
              sources,
            }
          : {
              device_id: deviceId,
              limit: 10,
              from: recentWindow.from,
              to: recentWindow.to,
              sources,
            },
      }),
    enabled: Boolean(projectId) && !device.isPending,
  });
  const timeline = useQuery({
    queryKey: queryKeys.deviceAssignments(deviceId),
    queryFn: () =>
      api.get<DeviceAssignments>(`/api/v1/devices/${deviceId}/assignments`),
  });
  const span = useQuery({
    queryKey: queryKeys.deviceSpan(deviceId),
    queryFn: () =>
      api.get<DeviceDataSpan>(`/api/v1/devices/${deviceId}/data-span`),
    // a clock repair runs in a worker for minutes: its progress is read every two seconds
    // for as long as the server says it runs (a fixed three minutes ended before a repair
    // of 4,916 records did, and the page looked stuck; Tim, 2026-12-03)
    refetchInterval: (q) =>
      q.state.data?.clock_repair?.status === "applying" ? 2_000 : false,
  });
  const now = useNow();
  const [tab, setTab] = useTab(TABS, { network: "traffic" });
  const [connectivityHours, setConnectivityHours] = useState(168);
  const repairInvalidate = [
    queryKeys.device(deviceId),
    queryKeys.deviceAssignments(deviceId),
    queryKeys.deviceSpan(deviceId),
    queryKeys.attributionJobs(deviceId),
    queryKeys.positions(projectId ?? "", { deviceId, recent: true }),
  ];
  // the records in between get their project or entity through a job (decision D206)
  const extendProject = useMutationToast({
    mutationFn: (s: DeviceDataSpan) =>
      api.post<ProjectAssignmentExtended>(
        `/api/v1/devices/${deviceId}/project-assignments/${s.earliest_project_assignment_id}/extend-start`,
        { body: { valid_from: s.first_data_at } },
      ),
    invalidate: repairInvalidate,
    success: (r) =>
      r.attribution_job
        ? t(
            "Assignment extended; {{count}} earlier records are being given the project in the background",
            { count: r.attribution_job.records_total },
          )
        : t("Assignment extended"),
  });
  // the entity assignment can reach back to the device's first data, or to the start of its
  // project assignment when that came later: the records in between are the project's
  // already, and those before it are the project notice's business (decision D351)
  const entityStart = (s: DeviceDataSpan): string | null =>
    s.first_data_at && s.earliest_project_from
      ? new Date(s.earliest_project_from) > new Date(s.first_data_at)
        ? s.earliest_project_from
        : s.first_data_at
      : (s.first_data_at ?? s.earliest_project_from ?? null);
  const extendEntity = useMutationToast({
    mutationFn: (s: DeviceDataSpan) =>
      api.post<EntityAssignmentExtended>(
        `/api/v1/projects/${projectId}/entity-assignments/${s.earliest_entity_assignment_id}/extend-start`,
        { body: { valid_from: entityStart(s) } },
      ),
    invalidate: repairInvalidate,
    success: (r) =>
      r.attribution_job
        ? t(
            "Assignment extended; {{count}} earlier records are being given the entity in the background",
            { count: r.attribution_job.records_total },
          )
        : t("Assignment extended"),
  });
  const recompute = useMutationToast({
    mutationFn: () =>
      api.post<ReattributeResult>(`/api/v1/devices/${deviceId}/reattribute`, {
        body: {},
      }),
    invalidate: [...repairInvalidate, ["projects", projectId ?? "", "records"]],
    success: (r) =>
      r.attribution_job
        ? t(
            "Recomputing the attribution of {{count}} records in the background",
            { count: r.attribution_job.records_total },
          )
        : t("Nothing to recompute: the device has no records in that window"),
  });
  const d = device.data;
  // the overview names the DevEUI where the serial does not say it already (decision D482)
  const devEui = d?.external_identities.find(
    (i) => i.identity_type === "dev_eui",
  )?.external_id;
  const decoding = useDecoding(deviceId ? [{ id: deviceId }] : []);
  const type = types.data?.items.find((t) => t.id === d?.device_type_id);
  const sp = span.data;
  const beforeProject = sp
    ? sp.before_project.positions + sp.before_project.measurements
    : 0;
  const beforeEntity = sp
    ? sp.before_entity.positions + sp.before_entity.measurements
    : 0;
  const mayRepair = can("data:curate");
  const firstData = sp?.first_data_at ?? null;
  const currentEntityId =
    d?.entity_assignments.find((a) => !a.valid_to)?.entity_id ?? null;
  const currentEntityAssignment =
    d?.entity_assignments.find((a) => !a.valid_to) ?? null;
  // the device's project today: the route's, or on the admin route the current assignment's
  const deviceProjectId =
    projectId ??
    d?.project_assignments.find((a) => !a.valid_to)?.project_id ??
    null;
  const forgetKnownClock = useMutationToast({
    mutationFn: () =>
      api.delete<void>(
        `/api/v1/projects/${deviceProjectId}/curation/clock-repair/known/${deviceId}`,
      ),
    invalidate: [queryKeys.deviceSpan(deviceId)],
    success: t("New records are no longer corrected on arrival"),
    onSuccess: () => setForgetClock(false),
  });
  const attribution = useAttributionJob(deviceId, [
    ...repairInvalidate,
    ...(deviceProjectId
      ? [
          queryKeys.currentState(deviceProjectId),
          queryKeys.entityAssignments(deviceProjectId),
        ]
      : []),
  ]);
  const { project: deviceProject } = useProject(deviceProjectId ?? undefined);
  // in a project, the project's own permission; without one, a server admin picks the project in the dialog (D192)
  const mayAssign = deviceProjectId
    ? can("devices:write")
    : Boolean(user?.is_superuser);
  // the project an entity assignment belongs to: the project assignment covering its start
  const projectOfAssignment = (validFrom: string): string | null =>
    d?.project_assignments.find(
      (p) =>
        new Date(p.valid_from) <= new Date(validFrom) &&
        (!p.valid_to || new Date(p.valid_to) > new Date(validFrom)),
    )?.project_id ?? deviceProjectId;
  const entityLink = (a: {
    entity_id: string;
    valid_from: string;
  }): string | null => {
    const p = projectOfAssignment(a.valid_from);
    return p ? `/projects/${p}/entities/${a.entity_id}` : null;
  };
  const currentEntityLink = currentEntityAssignment
    ? entityLink(currentEntityAssignment)
    : null;
  const currentEntityName = currentEntityAssignment
    ? (currentEntityAssignment.entity_name ??
      currentEntityAssignment.entity_id.slice(0, 8))
    : null;
  const release = useMutationToast({
    mutationFn: (assignmentId: string) =>
      api.patch(
        `/api/v1/projects/${deviceProjectId}/entity-assignments/${assignmentId}`,
        {
          body: { valid_to: new Date().toISOString() },
        },
      ),
    invalidate: [
      queryKeys.device(deviceId),
      queryKeys.deviceAssignments(deviceId),
      ...(deviceProjectId
        ? [
            queryKeys.entityAssignments(deviceProjectId),
            queryKeys.devices({ projectId: deviceProjectId, unassigned: true }),
            queryKeys.currentState(deviceProjectId),
          ]
        : []),
    ],
    success: t("Device released; it tracks nothing from now"),
  });
  if (device.isError)
    return (
      <Page>
        <div className="text-destructive">{device.error.message}</div>
      </Page>
    );
  if (!d)
    return (
      <Page>
        <LoadingLines lines={4} />
      </Page>
    );

  return (
    <>
      <PageHeader
        title={d.name}
        description={type ? `${type.label} (${type.driver_key})` : undefined}
        leading={
          <PictureEditor
            path={`/api/v1/devices/${d.id}/picture`}
            updatedAt={d.picture_updated_at}
            name={d.name}
            editable={canManage}
            invalidate={[queryKeys.device(d.id), ["devices"]]}
            fallback={<Icon iconKey={type?.icon_key} className="size-6" />}
          />
        }
        actions={
          <>
            <StatusBadge value={d.status} />
            {(d.links ?? []).map((link) => (
              // two sources may both offer OPEN_DEVICE, so the key takes the address too
              <Button
                key={`${link.key}:${link.url}`}
                asChild
                variant="outline"
                size="sm"
              >
                <a href={link.url} target="_blank" rel="noreferrer">
                  <ExternalLink className="size-4" /> {link.label}
                </a>
              </Button>
            ))}
            {currentEntityLink && (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={currentEntityLink}
                  title={t("Open the entity this device tracks")}
                >
                  <Footprints className="size-4" />{" "}
                  {t("Tracks {{name}}", { name: currentEntityName })}
                </Link>
              </Button>
            )}
            {deviceProjectId && (
              <Button asChild variant="outline" size="sm">
                <Link
                  to={
                    currentEntityId
                      ? `/projects/${deviceProjectId}/map?entity=${currentEntityId}`
                      : `/projects/${deviceProjectId}/map?device=${d.id}`
                  }
                >
                  <MapPin className="size-4" /> {t("Show on map")}
                </Link>
              </Button>
            )}
            {can("devices:control") && supportsRawLogs(type) && (
              <UploadLogButton deviceId={d.id} />
            )}
            {deviceProjectId &&
              modules.includes("device_performance") &&
              can("analysis:run") && (
                <Button asChild variant="outline" size="sm">
                  <Link
                    to={`/projects/${deviceProjectId}/analyze/device-performance?device=${d.id}`}
                  >
                    <Gauge className="size-4" /> {t("Analyse performance")}
                  </Link>
                </Button>
              )}
            {canManage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() => setDeleting(true)}
              >
                <Trash2 className="size-4" /> {t("Delete")}
              </Button>
            )}
            {canManage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRenaming(true)}
              >
                <Pencil className="size-4" /> {t("Edit")}
              </Button>
            )}
            {user?.is_superuser && (
              <Button asChild variant="outline" size="sm">
                <Link to={`/admin/devices?device=${d.id}`}>{t("Manage")}</Link>
              </Button>
            )}
          </>
        }
      />
      <Page>
        <AttributionProgress
          active={attribution.active}
          failed={attribution.failed}
        />
        <DecodingNotice
          decoding={decoding}
          onOpen={tab === "data" ? undefined : () => setTab("data")}
        />
        {sp &&
          (sp.clock_ahead?.positions ?? 0) +
            (sp.clock_ahead?.measurements ?? 0) >
            0 && (
            <Callout kind="warning">
              {t(
                "{{count}} records carry a device time ahead of the clock, up to {{until}}. They are kept but invalid until corrected, and the device's last seen does not move.",
                {
                  count:
                    (sp.clock_ahead?.positions ?? 0) +
                    (sp.clock_ahead?.measurements ?? 0),
                  until: formatTime(sp.clock_ahead_until),
                },
              )}{" "}
              {sp.clock_repair?.status === "applying" && (
                <span className="mt-2 block">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                    <Loader2 className="size-4 shrink-0 animate-spin" />
                    {t(
                      "Correcting the times: {{done}} of {{total}} records done, {{percent}}%.",
                      {
                        done: sp.clock_repair.applied,
                        total: sp.clock_repair.affected,
                        percent: Math.floor(
                          (sp.clock_repair.applied /
                            Math.max(1, sp.clock_repair.affected)) *
                            100,
                        ),
                      },
                    )}
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {t(
                      "This runs in the background, about twenty records a second. You can leave the page; the notice goes when it is done.",
                    )}
                  </span>
                  <ProgressBar
                    className="mt-2 max-w-md"
                    percent={
                      (sp.clock_repair.applied /
                        Math.max(1, sp.clock_repair.affected)) *
                      100
                    }
                  />
                </span>
              )}
              {sp.clock_repair?.status === "pending" && (
                <span className="mt-2 block font-medium">
                  {t(
                    "A repair of {{count}} records waits for another person's approval.",
                    { count: sp.clock_repair.affected },
                  )}
                </span>
              )}
              {deviceProjectId && sp.clock_repair?.status !== "applying" && (
                <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                  {can("data:curate_bulk") && !sp.clock_repair && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setClockRepair(true)}
                    >
                      <Clock className="size-4" /> {t("Correct the times")}
                    </Button>
                  )}
                  <Link
                    className="underline"
                    to={clockRepairLink(deviceProjectId, deviceId)}
                  >
                    {t("Open in Curation")}
                  </Link>
                </span>
              )}
            </Callout>
          )}
        {sp?.known_clock_error && (
          <Callout kind="info">
            {sp.known_clock_error.status === "pending"
              ? t(
                  "A clock error of {{error}} was measured for this device. New records are corrected as they arrive once the repair is approved.",
                  {
                    error: formatDuration(sp.known_clock_error.offset_seconds),
                  },
                )
              : t(
                  "This device's clock runs {{error}} ahead. A record that arrives live with that error is corrected at once; {{count}} so far.",
                  {
                    error: formatDuration(sp.known_clock_error.offset_seconds),
                    count: sp.known_clock_error.corrected_count,
                  },
                )}
            {sp.known_clock_error.last_corrected_at &&
              ` ${t("Last one {{ago}}.", {
                ago: formatAgo(sp.known_clock_error.last_corrected_at, now),
              })}`}
            {deviceProjectId && can("data:curate_bulk") && (
              <>
                {" "}
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0 underline"
                  onClick={() => setForgetClock(true)}
                >
                  {t("Stop correcting")}
                </Button>
              </>
            )}
          </Callout>
        )}
        {sp && (sp.outliers_waiting ?? 0) > 0 && projectId && (
          <Callout kind="info">
            {t(
              "{{count}} fixes were flagged as GNSS outliers and wait for review; they stay off the map until approved.",
              { count: sp.outliers_waiting },
            )}{" "}
            <Link
              className="underline"
              to={`/projects/${projectId}/analyze/curation?tab=outliers`}
            >
              {t("Review them under Curation")}
            </Link>
          </Callout>
        )}
        {sp && beforeProject > 0 && sp.earliest_project_assignment_id && (
          <Callout kind="warning">
            {t(
              "{{count}} records from before {{date}} belong to no project and stay invisible here.",
              {
                count: beforeProject,
                date: formatTime(sp.earliest_project_from),
              },
            )}{" "}
            {mayRepair && firstData && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2 h-auto max-w-full whitespace-normal text-left sm:ml-2 sm:mt-0"
                disabled={extendProject.isPending}
                onClick={() => extendProject.mutate(sp)}
              >
                {t("Extend the assignment back to {{date}}", {
                  date: formatTime(firstData),
                })}
              </Button>
            )}
          </Callout>
        )}
        {sp &&
          beforeProject === 0 &&
          beforeEntity > 0 &&
          sp.earliest_entity_assignment_id &&
          projectId && (
            <Callout kind="info">
              {t(
                "{{count}} records from before {{date}} belong to no entity.",
                {
                  count: beforeEntity,
                  date: formatTime(sp.earliest_entity_from),
                },
              )}{" "}
              {mayRepair && entityStart(sp) && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-2 h-auto max-w-full whitespace-normal text-left sm:ml-2 sm:mt-0"
                  disabled={extendEntity.isPending}
                  onClick={() => extendEntity.mutate(sp)}
                >
                  {t("Extend the entity assignment back to {{date}}", {
                    date: formatTime(entityStart(sp)),
                  })}
                </Button>
              )}
            </Callout>
          )}
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as (typeof TABS)[number])}
        >
          <TabsList className="max-w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none] sm:overflow-visible">
            <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
            <TabsTrigger value="assignments">{t("Assignments")}</TabsTrigger>
            <TabsTrigger value="data">{t("Data")}</TabsTrigger>
            <TabsTrigger value="connectivity">{t("Connectivity")}</TabsTrigger>
            <TabsTrigger value="traffic">{t("Traffic")}</TabsTrigger>
            <TabsTrigger value="settings">{t("Settings")}</TabsTrigger>
          </TabsList>
          <TabsContent value="overview">
            <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Icon iconKey={type?.icon_key} /> {t("Device")}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    <dt className="text-muted-foreground">{t("Project")}</dt>
                    <dd>
                      {deviceProjectId ? (
                        <Link
                          className="underline"
                          to={`/projects/${deviceProjectId}/devices/${d.id}`}
                        >
                          {d.project_assignments.find((a) => !a.valid_to)
                            ?.project_name ?? t("a project")}
                        </Link>
                      ) : (
                        t("none")
                      )}
                    </dd>
                    <dt className="text-muted-foreground">{t("Tracks")}</dt>
                    <dd>
                      {currentEntityLink ? (
                        <Link className="underline" to={currentEntityLink}>
                          {currentEntityName}
                        </Link>
                      ) : (
                        t("nothing")
                      )}
                    </dd>
                    <dt className="text-muted-foreground">
                      {t("Last position")}
                    </dt>
                    <dd>
                      {/* the newest fix of the recent list, with the speed and course it
                          carried (phase 37) */}
                      {positions.data?.[0] ? (
                        <>
                          {formatTime(positions.data[0].time)}
                          {positions.data[0].speed_mps != null && (
                            <span className="text-muted-foreground">
                              {" "}
                              · {speedText(positions.data[0].speed_mps)}
                              {courseText(
                                positions.data[0].heading_deg,
                                positions.data[0].speed_mps,
                              ) &&
                                ` · ${courseText(positions.data[0].heading_deg, positions.data[0].speed_mps)}`}
                            </span>
                          )}
                        </>
                      ) : (
                        t("none")
                      )}
                    </dd>
                    {(d.serial_number || !devEui) && (
                      <>
                        <dt className="text-muted-foreground">{t("Serial")}</dt>
                        <dd>{d.serial_number || t("none")}</dd>
                      </>
                    )}
                    {devEui &&
                      devEui.toUpperCase() !==
                        (d.serial_number ?? "").toUpperCase() && (
                        <>
                          <dt className="text-muted-foreground">
                            {t("DevEUI")}
                          </dt>
                          <dd className="font-mono">{devEui}</dd>
                        </>
                      )}
                    <dt className="text-muted-foreground">{t("Firmware")}</dt>
                    <dd>{d.firmware_version ?? "unknown"}</dd>
                    <dt className="text-muted-foreground">{t("Hardware")}</dt>
                    <dd>
                      {d.hardware_type || d.hardware_version
                        ? [
                            d.hardware_type,
                            d.hardware_version &&
                              t("version {{version}}", {
                                version: d.hardware_version,
                              }),
                          ]
                            .filter(Boolean)
                            .join(", ")
                        : t("unknown")}
                    </dd>
                    <dt className="text-muted-foreground">{t("Bluetooth")}</dt>
                    <dd>
                      <BleAddress
                        deviceId={d.id}
                        address={d.ble_mac ?? null}
                        canEdit={
                          Boolean(user?.is_superuser) || can("project:write")
                        }
                      />
                    </dd>
                    <dt className="text-muted-foreground">{t("Created")}</dt>
                    <dd>{formatTime(d.created_at)}</dd>
                    <dt className="text-muted-foreground">{t("Notes")}</dt>
                    <dd>{d.notes ?? ""}</dd>
                  </dl>
                </CardContent>
              </Card>
              {/* what matters first (Tim, 2026-09-27): the health beside the device, the map
                  and the location source under them, the settings cards below */}
              <HealthCard
                health={d.health}
                projectId={deviceProjectId}
                deviceId={d.id}
              />
              {projectId && (
                <MiniMap
                  positions={positions.data ?? []}
                  to={
                    currentEntityId
                      ? `/projects/${projectId}/map?entity=${currentEntityId}`
                      : `/projects/${projectId}/map?device=${d.id}`
                  }
                />
              )}
              <LocationSourceCard
                key={`${d.location_source ?? "device"}-${d.location_fallback_hours ?? 24}`}
                path={`/api/v1/devices/${d.id}`}
                value={d.location_source ?? "device"}
                fallbackHours={d.location_fallback_hours ?? 24}
                invalidate={[queryKeys.device(d.id), ["devices"]]}
                canEdit={canManage}
              />
              <BatteryCard
                deviceId={d.id}
                canEdit={Boolean(user?.is_superuser) || can("project:write")}
              />
              <StaticPositionCard
                device={d}
                canEdit={Boolean(user?.is_superuser) || can("project:write")}
              />
              {type?.driver_key === "opencollar" && (
                <Lp0CredentialsCard
                  deviceId={d.id}
                  canEdit={
                    Boolean(user?.is_superuser) || can("devices:control")
                  }
                />
              )}
              <OffloadStationCard
                deviceId={d.id}
                projectId={projectId}
                canEdit={Boolean(user?.is_superuser) || can("devices:write")}
              />
              {projectId && currentEntityId && (
                <TrapCard
                  deviceId={d.id}
                  projectId={projectId}
                  entityId={currentEntityId}
                  canEdit={Boolean(user?.is_superuser) || can("project:write")}
                />
              )}
              <ReportingCard
                deviceId={d.id}
                canEdit={Boolean(user?.is_superuser) || can("project:write")}
              />
              {projectId && (
                <DeviceIntegrationsCard
                  projectId={projectId}
                  deviceId={d.id}
                  canWrite={can("integrations:write")}
                />
              )}
            </div>
          </TabsContent>
          <TabsContent value="assignments">
            <AssignmentsTab
              timeline={timeline.data}
              now={new Date(now)}
              deviceId={d.id}
              deviceProjectId={deviceProjectId}
              entityLink={entityLink}
              onEdit={setBoundary}
              projectActions={
                <>
                  {!deviceProjectId && user?.is_superuser && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setAssigning("project")}
                    >
                      {t("Assign to project")}
                    </Button>
                  )}
                  {deviceProjectId &&
                    (user?.is_superuser || can("project:write")) && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setMoving(true)}
                      >
                        <ArrowRightLeft className="size-4" />{" "}
                        {t("Move to project…")}
                      </Button>
                    )}
                </>
              }
              entityActions={
                <>
                  {mayAssign &&
                    (currentEntityAssignment ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={release.isPending}
                        onClick={() =>
                          release.mutate(currentEntityAssignment.id)
                        }
                      >
                        {t("Release")}
                      </Button>
                    ) : (
                      <Button size="sm" onClick={() => setAssigning("entity")}>
                        {t("Assign to entity")}
                      </Button>
                    ))}
                </>
              }
            />
          </TabsContent>
          <TabsContent value="settings">
            <DeviceSettingsTab
              deviceId={d.id}
              canControl={can("devices:control")}
              canRecord={Boolean(user?.is_superuser) || can("project:write")}
              settingsFiles={hasCapability(type, "settings_files")}
            />
          </TabsContent>
          <TabsContent value="connectivity">
            <ConnectivityCards
              deviceId={d.id}
              projectId={projectId}
              hours={connectivityHours}
              onHoursChange={setConnectivityHours}
            />
          </TabsContent>
          <TabsContent value="traffic">
            <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
              <div className="lg:col-span-2">
                <DeviceControl
                  deviceId={d.id}
                  projectId={projectId}
                  canFlush={can("devices:control")}
                  downlinkTest={d.downlink_test}
                />
              </div>
              <Card>
                <CardHeader>
                  <CardTitle>{t("External identities")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {d.external_identities.length === 0 && (
                    <div className="text-muted-foreground">
                      {t(
                        "No identity yet. Data for this device cannot be received until a DevEUI or provider id is linked.",
                      )}
                    </div>
                  )}
                  {d.external_identities.map((i) => (
                    <div
                      key={i.id}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <span className="font-mono">{i.external_id}</span>
                      <Badge variant="outline">{i.identity_type}</Badge>
                      <span className="text-muted-foreground">
                        {i.event_count} {t("events, last")}{" "}
                        {formatAgo(i.last_seen_at, now)}
                      </span>
                    </div>
                  ))}
                  {canManage && projectId && (
                    <AddIdentityForm deviceId={d.id} projectId={projectId} />
                  )}
                </CardContent>
              </Card>
              {projectId && (
                <Card className="lg:col-span-2">
                  <CardHeader className="flex flex-row items-center justify-between">
                    <CardTitle>{t("Traffic")}</CardTitle>
                    <Button
                      asChild
                      variant="link"
                      size="sm"
                      className="h-auto p-0"
                    >
                      <Link
                        to={`/projects/${projectId}/network/traffic?device=${d.id}`}
                      >
                        {t("With the project's traffic")}
                      </Link>
                    </Button>
                  </CardHeader>
                  <CardContent>
                    <DeviceTraffic
                      projectId={projectId}
                      deviceId={d.id}
                      onSelect={(r) =>
                        setEvent({
                          id: r.source_event_id,
                          ingestedAt: r.ingested_at,
                        })
                      }
                    />
                  </CardContent>
                </Card>
              )}
            </div>
          </TabsContent>
          <TabsContent value="data">
            {projectId && (
              <div className="mb-3 flex flex-wrap justify-end gap-2">
                {mayRepair && (
                  <Button
                    variant="ghost"
                    size="sm"
                    title={t(
                      "Give every record its project and entity again from the assignments as they stand, for records decoded before an assignment existed",
                    )}
                    onClick={() => recompute.mutate()}
                    disabled={recompute.isPending}
                  >
                    <RefreshCw className="size-4" />{" "}
                    {t("Recompute attribution")}
                  </Button>
                )}
                <Button asChild variant="outline" size="sm">
                  <Link
                    to={recordsHref(projectId, {
                      devices: [d.id],
                      at: around.at,
                    })}
                  >
                    <Table2 className="size-4" /> {t("All records")}
                  </Link>
                </Button>
              </div>
            )}
            <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
              <WebBleCard
                deviceId={d.id}
                deviceName={d.name}
                driverKey={type?.driver_key}
                canWrite={can("devices:control")}
                euis={[d.serial_number ?? "", devEui ?? ""].filter((e) =>
                  /^[0-9a-f]{16}$/i.test(e),
                )}
                address={d.ble_mac ?? null}
              />
              {supportsRawLogs(type) && (
                <LogFilesCard
                  deviceId={d.id}
                  canWrite={can("devices:control")}
                />
              )}
              {(type?.driver_key === "opencollar" ||
                type?.driver_key === "ble_tag") && (
                <ContactsCard
                  deviceId={d.id}
                  canScan={type?.driver_key !== "ble_tag"}
                />
              )}
              {projectId && (
                <MeasurementsCard
                  className="lg:col-span-2"
                  projectId={projectId}
                  deviceId={d.id}
                  trendDeviceId={d.id}
                  recordsTo={recordsHref(projectId, {
                    devices: [d.id],
                    at: around.at,
                  })}
                />
              )}
              {projectId && (
                <Card className="lg:col-span-2">
                  <CardHeader>
                    <CardTitle>{t("Recent positions")}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    {around.at && (
                      <div className="mb-2 text-sm text-muted-foreground">
                        {t("Around {{time}}.", { time: formatTime(around.at) })}{" "}
                        <button
                          type="button"
                          className="underline"
                          onClick={around.clear}
                        >
                          {t("Show the latest instead")}
                        </button>
                      </div>
                    )}
                    {!around.at && (
                      <div className="mb-2 text-xs text-muted-foreground">
                        {t("The 30 days up to {{date}}, the newest first.", {
                          date: formatTime(recentWindow.to),
                        })}
                      </div>
                    )}
                    {positions.data?.length === 0 && (
                      <div className="text-sm text-muted-foreground">
                        {around.at
                          ? t("No positions within 12 hours of that time.")
                          : t("No positions in those 30 days.")}
                      </div>
                    )}
                    <ul className="divide-y text-sm">
                      {positions.data?.map((p) => (
                        <li
                          key={p.id}
                          className={`flex flex-wrap items-center gap-3 py-1.5 ${around.isAt(p.time) ? "rounded bg-muted px-1 font-medium" : ""}`}
                        >
                          <span>{formatTime(p.time)}</span>
                          <span className="font-mono text-xs">
                            {(
                              p.geometry?.coordinates as number[]
                            )?.[1]?.toFixed(5)}
                            ,{" "}
                            {(
                              p.geometry?.coordinates as number[]
                            )?.[0]?.toFixed(5)}
                          </span>
                          {p.accuracy_m != null && (
                            <span className="text-muted-foreground">
                              {t("±{{value}} m", { value: p.accuracy_m })}
                            </span>
                          )}
                          {p.speed_mps != null && (
                            <span className="text-muted-foreground">
                              {speedText(p.speed_mps)}
                              {courseText(p.heading_deg, p.speed_mps) &&
                                ` · ${courseText(p.heading_deg, p.speed_mps)}`}
                            </span>
                          )}
                          <CuratedBadge
                            curatedFields={p.curated_fields ?? []}
                            valid={p.valid ?? true}
                            onClick={() =>
                              setHistory({
                                target_type: "position",
                                target_id: p.id,
                                target_time: p.original_time,
                              })
                            }
                          />
                          <span className="ml-auto flex gap-3">
                            {projectId && can("devices:write") && (
                              <Button
                                variant="link"
                                size="sm"
                                className="h-auto p-0"
                                onClick={() =>
                                  setCurating({
                                    target_type: "position",
                                    target_id: p.id,
                                    target_time: p.original_time,
                                  })
                                }
                              >
                                {t("curate")}
                              </Button>
                            )}
                            <Button
                              variant="link"
                              size="sm"
                              className="h-auto p-0"
                              onClick={() => setRecord(p.id)}
                            >
                              {t("deliveries")}
                            </Button>
                            {p.source_event_id != null && (
                              <Button
                                variant="link"
                                size="sm"
                                className="h-auto p-0"
                                onClick={() =>
                                  setEvent({
                                    id: p.source_event_id!,
                                    ingestedAt: p.ingested_at,
                                  })
                                }
                              >
                                {t("provenance")}
                              </Button>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
            </div>
          </TabsContent>
        </Tabs>
      </Page>
      <AssignEntityDialog
        projectId={deviceProjectId}
        device={d}
        entity={assigning !== "project"}
        open={assigning !== null}
        onOpenChange={(open) => !open && setAssigning(null)}
      />
      <BoundaryDialog
        deviceId={d.id}
        target={boundary}
        timeZone={deviceProject?.timezone ?? "UTC"}
        open={boundary !== null}
        onOpenChange={(open) => !open && setBoundary(null)}
        invalidate={[
          ...repairInvalidate,
          ...(deviceProjectId
            ? [
                queryKeys.currentState(deviceProjectId),
                queryKeys.entityAssignments(deviceProjectId),
              ]
            : []),
        ]}
      />
      <MoveToProjectDialog
        subject={{
          kind: "devices",
          items: [{ id: d.id, name: d.name }],
          currentProjectId: deviceProjectId,
        }}
        open={moving}
        onOpenChange={setMoving}
        onMoved={(r) => {
          const outcome = r.devices[0];
          if (outcome && !outcome.skipped)
            void navigate(`/projects/${r.project_id}/devices/${d.id}`);
        }}
      />
      <DeleteDeviceDialog
        device={d}
        open={deleting}
        serverAdmin={Boolean(user?.is_superuser)}
        onOpenChange={setDeleting}
        onDeleted={() =>
          void navigate(
            projectId ? `/projects/${projectId}/devices` : "/admin/devices",
          )
        }
      />
      {canManage && (
        <DeviceNameDialog
          key={d.name}
          device={d}
          open={renaming}
          onOpenChange={setRenaming}
        />
      )}
      <SourceEventDialog
        id={event?.id ?? null}
        ingestedAt={event?.ingestedAt ?? null}
        onClose={() => setEvent(null)}
      />
      <RecordDeliveriesDialog
        canonicalType="position"
        canonicalId={record}
        onClose={() => setRecord(null)}
        onOpenEvent={(id, ingestedAt) => {
          setRecord(null);
          setEvent({ id, ingestedAt });
        }}
      />
      {projectId && (
        <CurateDialog
          projectId={projectId}
          target={curating}
          onClose={() => {
            setCurating(null);
            void positions.refetch();
          }}
        />
      )}
      {projectId && (
        <RecordHistoryDialog
          projectId={projectId}
          target={history}
          onClose={() => setHistory(null)}
        />
      )}
      {deviceProjectId && (
        <ClockRepairDialog
          projectId={deviceProjectId}
          deviceId={deviceId}
          deviceName={d?.name}
          open={clockRepair}
          onOpenChange={setClockRepair}
          onStarted={() => void span.refetch()}
        />
      )}
      <ConfirmDialog
        open={forgetClock}
        onOpenChange={setForgetClock}
        title={t("Stop correcting this device's clock?")}
        description={t(
          "What was corrected stays corrected. Records that arrive from now on with a clock ahead are held invalid again until someone repairs them.",
        )}
        confirmLabel={t("Stop correcting")}
        onConfirm={() => forgetKnownClock.mutate()}
        pending={forgetKnownClock.isPending}
      />
    </>
  );
}

/** Link an identity to a device of the project (decision D337): the data source by name, the
 * DevEUI or provider id as the network knows it. The sources' settings stay with the server
 * admin; a member sees only their names. */
function AddIdentityForm({
  deviceId,
  projectId,
}: {
  deviceId: string;
  projectId: string;
}) {
  const { t } = useTranslation();
  const [sourceId, setSourceId] = useState("");
  const [externalId, setExternalId] = useState("");
  const sources = useQuery({
    queryKey: queryKeys.projectDataSources(projectId),
    queryFn: () =>
      api.get<DataSourceBrief[]>(`/api/v1/projects/${projectId}/data-sources`),
  });
  const link = useMutationToast({
    mutationFn: () =>
      api.post<ExternalIdentity>(`/api/v1/devices/${deviceId}/identities`, {
        body: { data_source_id: sourceId, external_id: externalId.trim() },
      }),
    invalidate: [queryKeys.device(deviceId), ["devices"]],
    success: t("Identity linked"),
    onSuccess: () => setExternalId(""),
  });
  return (
    <form
      className="grid gap-2 border-t pt-3 sm:grid-cols-[1fr_1fr_auto]"
      onSubmit={(e) => {
        e.preventDefault();
        if (sourceId && externalId.trim()) link.mutate();
      }}
    >
      <Select value={sourceId} onValueChange={setSourceId}>
        <SelectTrigger aria-label={t("Data source")}>
          <SelectValue placeholder={t("Data source")} />
        </SelectTrigger>
        <SelectContent>
          {(sources.data ?? []).map((source) => (
            <SelectItem key={source.id} value={source.id}>
              {source.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        aria-label={t("DevEUI or external id")}
        placeholder={t("DevEUI or external id")}
        className="font-mono"
        value={externalId}
        onChange={(e) => setExternalId(e.target.value.toUpperCase())}
        autoComplete="off"
        spellCheck={false}
      />
      <Button
        type="submit"
        size="sm"
        disabled={!sourceId || !externalId.trim() || link.isPending}
      >
        {t("Link identity")}
      </Button>
    </form>
  );
}
