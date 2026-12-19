import { useTranslation } from "react-i18next";
import { ArrowRightLeft, Gauge, MapPin, Plus } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

import { api } from "@/api/client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useAnalysisModules,
  usePermissions,
  useProjects,
} from "@/hooks/useProjects";
import { isAllProjects, projectFor } from "@/lib/scope";
import { DEVICE_STATUSES } from "@/lib/statuses";
import { queryKeys } from "@/api/queryKeys";
import type { Device, DeviceType, Page as PageType } from "@/api/types";
import { AttentionCell } from "@/components/common/AttentionCell";
import { BulkStatus } from "@/components/common/BulkStatus";
import { saveEach } from "@/lib/saveEach";
import { Page, PageHeader } from "@/components/common/PageHeader";
import { StatusBadge } from "@/components/common/StatusBadge";
import { DataTable } from "@/components/data/DataTable";
import { LoadMore } from "@/components/data/LoadMore";
import { GroupSelect } from "@/components/entities/GroupSelect";
import { AddDeviceForm } from "@/components/devices/AddDeviceForm";
import { UploadLogButton } from "@/components/devices/UploadLogButton";
import { supportsRawLogs } from "@/lib/capabilities";
import { BulkAssignDialog } from "@/components/devices/BulkAssignDialog";
import { CreateEntitiesDialog } from "@/components/devices/CreateEntitiesDialog";
import { MoveToProjectDialog } from "@/components/devices/MoveToProjectDialog";
import { HealthLine } from "@/components/devices/HealthCard";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Icon } from "@/components/icons/Icon";
import { ObjectPicture } from "@/components/common/ObjectPicture";
import { usePages } from "@/hooks/usePages";
import { UNGROUPED, useGroups } from "@/hooks/useGroups";
import { Ago } from "@/components/common/Ago";

export function DevicesPage() {
  const { t } = useTranslation();
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assigning, setAssigning] = useState<Device[]>([]);
  const [creating, setCreating] = useState<Device[]>([]);
  const [moving, setMoving] = useState<Device[]>([]);
  const allProjects = isAllProjects(projectId);
  const projectList = useProjects();
  const { can } = usePermissions(allProjects ? undefined : projectId);
  const modules = useAnalysisModules(allProjects ? undefined : projectId);
  // in a project, a selection leads to the device performance analysis (decision D219)
  const analysable =
    !allProjects &&
    modules.includes("device_performance") &&
    can("analysis:run");
  // a project admin organises a selection: entities for it, or a move to another project (D294)
  const organisable = !allProjects && can("devices:write");
  // a project admin adds hardware to the project here (decision D337): the form the station
  // dialog has, with every device type
  const [adding, setAdding] = useState(false);
  const selectable = allProjects || analysable || organisable;
  const projectName = (id: string | null | undefined) =>
    projectList.data?.items.find((p) => p.id === id)?.name ?? "";
  const devicePages = usePages<Device>({
    queryKey: queryKeys.devices({ projectId, q, group, projectFilter }),
    fetchPage: (cursor) =>
      api.get<PageType<Device>>("/api/v1/devices", {
        query: {
          project_id: allProjects
            ? projectFilter && projectFilter !== "none"
              ? projectFilter
              : undefined
            : projectId,
          in_no_project:
            allProjects && projectFilter === "none" ? true : undefined,
          q: q || undefined,
          group_id: group && group !== UNGROUPED ? group : undefined,
          limit: 500,
          cursor,
        },
      }),
    keepPrevious: true,
  });
  const deviceItems = useMemo(
    () =>
      group === UNGROUPED
        ? devicePages.items.filter((d) => !d.group_id)
        : devicePages.items,
    [devicePages.items, group],
  );
  const devices = { ...devicePages, items: deviceItems };
  const groups = useGroups(projectId);
  const groupName = (id: string | null | undefined) =>
    groups.data?.find((g) => g.id === id)?.name ?? "";
  const types = useQuery({
    queryKey: queryKeys.deviceTypes,
    queryFn: () =>
      api.get<PageType<DeviceType>>("/api/v1/device-types", {
        query: { limit: 500 },
      }),
  });
  const typeById = new Map(types.data?.items.map((t) => [t.id, t]));
  const columns: ColumnDef<Device, unknown>[] = [
    ...(allProjects
      ? [
          {
            id: "project",
            header: t("Project"),
            accessorFn: (d: Device) => projectName(d.project_id) || t("none"),
          } as ColumnDef<Device, unknown>,
        ]
      : []),
    {
      header: t("Name"),
      accessorKey: "name",
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          <ObjectPicture
            path={`/api/v1/devices/${row.original.id}/picture`}
            updatedAt={row.original.picture_updated_at}
            name={row.original.name}
            size="xs"
            fallback={
              <Icon
                iconKey={typeById.get(row.original.device_type_id)?.icon_key}
              />
            }
          />
          {row.original.name}
        </span>
      ),
    },
    {
      id: "type",
      header: t("Type"),
      accessorFn: (d) => typeById.get(d.device_type_id)?.label ?? "",
    },
    {
      id: "driver",
      header: t("Driver"),
      accessorFn: (d) => typeById.get(d.device_type_id)?.driver_key ?? "",
    },
    {
      header: t("Status"),
      accessorKey: "status",
      cell: ({ getValue }) => <StatusBadge value={getValue<string>()} />,
    },
    { header: t("Serial"), accessorKey: "serial_number" },
    {
      header: t("Entity"),
      accessorKey: "entity_name",
      cell: ({ row }) =>
        row.original.entity_id ? (
          <Link
            className="underline"
            to={`/projects/${projectId}/entities/${row.original.entity_id}`}
            onClick={(ev) => ev.stopPropagation()}
          >
            {row.original.entity_name}
          </Link>
        ) : (
          <span className="text-muted-foreground">{t("none")}</span>
        ),
    },
    ...(groups.data && groups.data.length > 0
      ? [
          {
            header: t("Group"),
            accessorFn: (d: Device) => groupName(d.group_id),
          } as ColumnDef<Device, unknown>,
        ]
      : []),
    {
      header: t("Last seen"),
      meta: { filter: false },
      accessorKey: "last_seen_at",
      cell: ({ getValue }) => <Ago value={getValue<string | null>()} />,
    },
    {
      header: t("Health"),
      id: "health",
      accessorFn: (d) => d.health?.level ?? "",
      cell: ({ row }) => <HealthLine health={row.original.health} />,
    },
    {
      id: "attention",
      header: t("Attention"),
      accessorFn: (d) => d.attention?.map((f) => f.text).join(" ") ?? "",
      sortingFn: (a, b) =>
        (a.original.attention?.length ?? 0) -
        (b.original.attention?.length ?? 0),
      cell: ({ row }) => <AttentionCell flags={row.original.attention} />,
    },
    // what a device is and carries, there to switch on (Tim, 2026-12-04)
    {
      id: "firmware",
      header: t("Firmware"),
      accessorFn: (d) => d.firmware_version ?? "",
    },
    {
      id: "hardware_type",
      header: t("Hardware"),
      accessorFn: (d) => d.hardware_type ?? "",
    },
    {
      id: "hardware_version",
      header: t("Hardware version"),
      accessorFn: (d) => d.hardware_version ?? "",
    },
    {
      id: "ble_mac",
      header: t("Bluetooth address"),
      accessorFn: (d) => (d.ble_mac ?? "").toUpperCase(),
      cell: ({ getValue }) => (
        <span className="font-mono text-xs">{getValue<string>()}</span>
      ),
    },
    {
      id: "battery_type",
      header: t("Battery type"),
      accessorFn: (d) => {
        const entry = (d.attributes as Record<string, unknown>).battery_type;
        const key =
          entry && typeof entry === "object"
            ? (entry as { key?: string }).key
            : entry;
        return typeof key === "string" ? key.replaceAll("_", " ") : "";
      },
    },
    {
      id: "data_sources",
      header: t("Data sources"),
      accessorFn: (d) => (d.data_source_names ?? []).join(", "),
    },
    {
      id: "data_received",
      header: t("Data received"),
      meta: { filter: false },
      accessorKey: "data_received_at",
      cell: ({ getValue }) => <Ago value={getValue<string | null>()} />,
    },
    {
      id: "created",
      header: t("Added"),
      meta: { filter: false },
      accessorKey: "created_at",
      cell: ({ getValue }) => <Ago value={getValue<string | null>()} />,
    },
    { id: "notes", header: t("Notes"), accessorFn: (d) => d.notes ?? "" },
    {
      id: "map",
      header: "",
      cell: ({ row }) =>
        row.original.last_seen_at ? (
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="size-7"
            title={t("Show on the map")}
          >
            <Link
              aria-label={t("Show on the map")}
              to={`/projects/${projectFor(projectId, row.original.project_id)}/map?device=${row.original.id}`}
              onClick={(ev) => ev.stopPropagation()}
            >
              <MapPin className="size-4" />
            </Link>
          </Button>
        ) : null,
    },
    // a raw log uploaded from the list (decision D367), for whoever may control devices
    ...(can("devices:control")
      ? [
          {
            id: "upload",
            header: "",
            cell: ({ row }) =>
              supportsRawLogs(typeById.get(row.original.device_type_id)) ? (
                <UploadLogButton
                  deviceId={row.original.id}
                  size="icon"
                  iconOnly
                  className="size-7"
                />
              ) : null,
          } satisfies ColumnDef<Device, unknown>,
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title={t("Devices")}
        description={
          allProjects
            ? t(
                "Every device on the server with the project it is assigned to today",
              )
            : t("Hardware currently assigned to this project")
        }
        actions={
          <>
            {allProjects && (
              <Select
                value={projectFilter || "all"}
                onValueChange={(v) => setProjectFilter(v === "all" ? "" : v)}
              >
                <SelectTrigger className="h-9 w-52" aria-label={t("Project")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("All projects")}</SelectItem>
                  <SelectItem value="none">{t("Not in a project")}</SelectItem>
                  {(projectList.data?.items ?? []).map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <GroupSelect
              projectId={projectId}
              mode="filter"
              value={group}
              onChange={setGroup}
              className="h-9 w-44"
            />
            {organisable && (
              <Button type="button" size="sm" onClick={() => setAdding(true)}>
                <Plus className="size-4" /> {t("Add device")}
              </Button>
            )}
          </>
        }
      />
      {organisable && (
        <Dialog open={adding} onOpenChange={setAdding}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>{t("Add device")}</DialogTitle>
              <DialogDescription>
                {t(
                  "Hardware of this project: read over Bluetooth where the browser allows it, or typed in. The device belongs to the project from now.",
                )}
              </DialogDescription>
            </DialogHeader>
            {adding && (
              <AddDeviceForm
                projectId={projectId}
                allTypes
                onCreated={(device) => {
                  setAdding(false);
                  void navigate(`/projects/${projectId}/devices/${device.id}`);
                }}
              />
            )}
          </DialogContent>
        </Dialog>
      )}
      <Page>
        {selectable && selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <span>{t("{{count}} selected", { count: selected.size })}</span>
            {allProjects && (
              <Button
                size="sm"
                onClick={() =>
                  setAssigning(devices.items.filter((d) => selected.has(d.id)))
                }
              >
                {t("Assign to project")}
              </Button>
            )}
            {organisable && can("entities:write") && (
              <Button
                size="sm"
                onClick={() =>
                  setCreating(devices.items.filter((d) => selected.has(d.id)))
                }
              >
                <Plus className="size-4" /> {t("Create entities…")}
              </Button>
            )}
            {(allProjects || organisable) && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setMoving(devices.items.filter((d) => selected.has(d.id)))
                }
              >
                <ArrowRightLeft className="size-4" /> {t("Move to project…")}
              </Button>
            )}
            {(organisable || (allProjects && can("devices:write"))) && (
              <BulkStatus
                statuses={DEVICE_STATUSES}
                count={selected.size}
                save={(status) =>
                  saveEach([...selected], (id) =>
                    api.patch(`/api/v1/devices/${id}`, { body: { status } }),
                  )
                }
                invalidate={[["devices"]]}
                onDone={() => setSelected(new Set())}
              />
            )}
            {analysable && (
              <Button asChild size="sm" variant="outline">
                <Link
                  to={`/projects/${projectId}/analyze/device-performance?${[
                    ...selected,
                  ]
                    .slice(0, 100)
                    .map((id) => `device=${id}`)
                    .join("&")}`}
                >
                  <Gauge className="size-4" /> {t("Analyse performance")}
                </Link>
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSelected(new Set())}
            >
              {t("Clear selection")}
            </Button>
          </div>
        )}
        <DataTable
          columns={columns}
          data={devices.items}
          searchable
          columnFilters={allProjects}
          selection={
            selectable
              ? { selected, onChange: setSelected, rowId: (d) => d.id }
              : undefined
          }
          onSearchChange={setQ}
          footer={
            <LoadMore
              count={devices.items.length}
              hasMore={devices.hasMore}
              isLoading={devices.isLoadingMore}
              onLoadMore={devices.loadMore}
            />
          }
          isLoading={devices.isPending}
          emptyMessage={
            allProjects
              ? t("No device matches the filter.")
              : t(
                  "No devices are assigned to this project. A server admin assigns them under Server admin, Devices, or creates them from Needs attention.",
                )
          }
          columnsKey="devices"
          defaultHidden={[
            "driver",
            "firmware",
            "hardware_type",
            "hardware_version",
            "ble_mac",
            "battery_type",
            "data_sources",
            "data_received",
            "created",
            "notes",
          ]}
          defaultHiddenSmall={["type", "driver", "serial_number", "status"]}
          onRowClick={(d) =>
            navigate(
              `/projects/${projectFor(projectId, d.project_id)}/devices/${d.id}`,
            )
          }
        />
        {allProjects && (
          <BulkAssignDialog
            devices={assigning}
            onClose={() => setAssigning([])}
            onDone={() => setSelected(new Set())}
          />
        )}
        {!allProjects && (
          <CreateEntitiesDialog
            projectId={projectId}
            devices={creating}
            onClose={() => setCreating([])}
            onDone={() => setSelected(new Set())}
          />
        )}
        <MoveToProjectDialog
          subject={{
            kind: "devices",
            items: moving.map((d) => ({ id: d.id, name: d.name })),
            currentProjectId: allProjects ? null : projectId,
          }}
          open={moving.length > 0}
          onOpenChange={(o) => !o && setMoving([])}
          onMoved={() => setSelected(new Set())}
        />
      </Page>
    </>
  );
}
