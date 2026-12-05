import { t } from "@/lib/i18nMark";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  ListOrdered,
  Send,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type {
  ActionAvailability,
  CommandDetail,
  CommandItem,
  DownlinkGate,
  QueueState,
  RouteOption,
} from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { CommandOutcome } from "@/components/control/CommandOutcome";
import { CommandSteps } from "@/components/control/CommandSteps";
import {
  DownlinkPreview,
  ProfileText,
} from "@/components/control/DownlinkPreview";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Field } from "@/components/common/FormField";
import { JsonView } from "@/components/common/JsonView";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem as CommandOption,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useCommandPreview } from "@/hooks/useCommandPreview";
import { useMutationToast } from "@/hooks/useMutationToast";
import { useWebBle } from "@/hooks/useWebBle";
import { type CommandStage, commandName, stageOf } from "@/lib/commandStage";
import { channelLabel, formatAgo, formatTime } from "@/lib/format";
import { fromHex, hex } from "@/lib/opencollar-ble";
import { cn } from "@/lib/utils";
import { isServerAdmin, useAuthStore } from "@/stores/auth";

const STAGE_BADGE: Record<CommandStage, string> = {
  waiting: "bg-amber-500/15 text-amber-700",
  sent: "bg-sky-500/15 text-sky-700",
  done: "bg-emerald-600/15 text-emerald-700",
  failed: "bg-destructive/15 text-destructive",
};

const ROUTE_LABELS: Record<string, string> = {
  lorawan: "LoRaWAN",
  webble: "this browser (WebBLE)",
  iridium: t("Iridium satellite"),
  cellular: "cellular",
  api: "API",
  other: "other",
};

type SchemaProperty = {
  type?: string;
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  /** The names the device's own firmware knows, filled by the server per device. */
  oneOf?: Choice[];
};

type Choice = {
  const: string;
  title?: string;
  description?: string;
  "x-group"?: string;
};

/** A name picked from the list of the device's own firmware, searchable by name and by what
 * the catalogue says about it, so nobody types a name the device does not have (Tim,
 * 2026-12-04). */
function ChoiceSelect({
  id,
  label,
  choices,
  value,
  onChange,
}: {
  id: string;
  label: string;
  choices: Choice[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const byGroup = new Map<string, Choice[]>();
    for (const choice of choices) {
      const group = choice["x-group"] ?? "";
      byGroup.set(group, [...(byGroup.get(group) ?? []), choice]);
    }
    return [...byGroup.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [choices]);
  const picked = choices.find((c) => c.const === value);
  return (
    <div className="space-y-1">
      <Popover open={open} onOpenChange={setOpen} modal>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={label}
            className="w-full justify-between font-normal"
          >
            <span className={cn("truncate", picked && "font-mono")}>
              {picked ? picked.const : t("Choose from the device's list")}
            </span>
            <ChevronsUpDown
              className="ml-2 size-4 shrink-0 opacity-50"
              aria-hidden
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-[var(--radix-popover-trigger-width)] min-w-72 p-0"
          align="start"
        >
          <Command>
            <CommandInput placeholder={t("Search by name or description…")} />
            <CommandList>
              <CommandEmpty>{t("Nothing matches.")}</CommandEmpty>
              {groups.map(([group, items]) => (
                <CommandGroup key={group} heading={group || undefined}>
                  {items.map((choice) => (
                    <CommandOption
                      key={choice.const}
                      value={choice.const}
                      keywords={[group, choice.description ?? ""]}
                      onSelect={() => {
                        onChange(choice.const);
                        setOpen(false);
                      }}
                    >
                      <Check
                        className={cn(
                          "mr-2 size-4 shrink-0",
                          choice.const === value ? "opacity-100" : "opacity-0",
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-sm">
                          {choice.const}
                        </span>
                        {choice.description && (
                          <span className="block text-xs text-muted-foreground">
                            {choice.description}
                          </span>
                        )}
                      </span>
                    </CommandOption>
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {picked?.description && (
        <p className="text-xs text-muted-foreground">{picked.description}</p>
      )}
    </div>
  );
}

/** A small form generated from the action's parameter JSON schema: numbers, booleans, strings. */
export function ParameterFields({
  schema,
  values,
  onChange,
}: {
  schema: Record<string, unknown>;
  values: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const properties = (schema.properties ?? {}) as Record<
    string,
    SchemaProperty
  >;
  const entries = Object.entries(properties);
  if (entries.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        {t("This action takes no parameters.")}
      </p>
    );
  return (
    <div className="space-y-3">
      {entries.map(([key, prop]) => {
        const id = `param-${key}`;
        const hint = [
          prop.description,
          prop.minimum !== undefined ? `min ${prop.minimum}` : null,
          prop.maximum !== undefined ? `max ${prop.maximum}` : null,
        ]
          .filter(Boolean)
          .join(", ");
        if (prop.type === "boolean")
          return (
            <div key={key} className="flex items-center gap-2">
              <Switch
                id={id}
                checked={Boolean(values[key])}
                onCheckedChange={(v) => onChange({ ...values, [key]: v })}
              />
              <label htmlFor={id} className="text-sm">
                {prop.title ?? key}
              </label>
            </div>
          );
        if (prop.oneOf && prop.oneOf.length > 0)
          return (
            <Field
              key={key}
              label={prop.title ?? key}
              htmlFor={id}
              hint={prop.description}
            >
              <ChoiceSelect
                id={id}
                label={prop.title ?? key}
                choices={prop.oneOf}
                value={String(values[key] ?? "")}
                onChange={(v) => onChange({ ...values, [key]: v })}
              />
            </Field>
          );
        const numeric = prop.type === "integer" || prop.type === "number";
        return (
          <Field
            key={key}
            label={prop.title ?? key}
            htmlFor={id}
            hint={hint || undefined}
          >
            <Input
              id={id}
              type={numeric ? "number" : "text"}
              step={prop.type === "integer" ? 1 : "any"}
              value={String(values[key] ?? "")}
              onChange={(e) =>
                onChange({
                  ...values,
                  [key]: numeric
                    ? e.target.value === ""
                      ? ""
                      : Number(e.target.value)
                    : e.target.value,
                })
              }
            />
          </Field>
        );
      })}
    </div>
  );
}

/** The lifecycle of one command: every stage the platform reported, nothing invented (architecture 17.4). */
export function CommandDetailDialog({
  commandId,
  projectId,
  onClose,
}: {
  commandId: string | null;
  projectId?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const detail = useQuery({
    queryKey: queryKeys.command(commandId ?? ""),
    queryFn: () => api.get<CommandDetail>(`/api/v1/commands/${commandId}`),
    enabled: Boolean(commandId),
    refetchInterval: (q) =>
      ["failed", "expired", "confirmed_by_device"].includes(
        q.state.data?.command.status ?? "",
      )
        ? false
        : 5_000,
  });
  const d = detail.data;
  // the action's own name, as the device's driver gives it
  const actions = useQuery({
    queryKey: queryKeys.deviceActions(d?.command.device_id ?? ""),
    queryFn: () =>
      api.get<ActionAvailability[]>(
        `/api/v1/devices/${d?.command.device_id}/actions`,
      ),
    enabled: Boolean(d),
  });
  const action = actions.data?.find((a) => a.key === d?.command.action_key);
  const name = !d
    ? t("Command")
    : action && !d.command.action_key.endsWith("_SETTING")
      ? t(
          (action.quick as { label?: string } | null | undefined)?.label ??
            action.label,
        )
      : t(commandName(d.command.action_key));
  const stage = d ? stageOf(d.command.status) : null;
  const stageWords = {
    waiting: t("waiting"),
    sent: t("sent"),
    done: t("confirmed"),
    failed: d?.command.status === "expired" ? t("no answer") : t("failed"),
  };
  const by =
    d?.command.actor.kind === "user"
      ? t("by a person")
      : d?.command.actor.kind === "automation"
        ? t("by an automation")
        : d
          ? t("by {{who}}", { who: String(d.command.actor.kind) })
          : "";
  return (
    <Dialog open={commandId !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {name}
            {stage && (
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs font-medium",
                  STAGE_BADGE[stage],
                )}
              >
                {stageWords[stage]}
              </span>
            )}
          </DialogTitle>
          <DialogDescription>
            {d
              ? `${formatTime(d.command.created_at)} · ${by}${d.command.route ? ` · ${channelLabel(d.command.route)}` : ""}`
              : t("Loading…")}
          </DialogDescription>
        </DialogHeader>
        {detail.error && <Callout kind="error">{detail.error.message}</Callout>}
        {d && (
          <div className="space-y-4 text-sm">
            {d.command.error_message && (
              <Callout
                kind={d.command.status === "expired" ? "warning" : "error"}
              >
                {d.command.error_message}
              </Callout>
            )}
            <CommandSteps
              reached={d.executions.map((e) => e.status)}
              status={d.command.status}
              waitsUntil={d.command.expires_at}
            />
            <CommandOutcome command={d.command} />
            {/* the bytes, the references and every stage, for who wants them (decision
                D475: the dialog opens on the outcome in words) */}
            <details className="rounded-md border px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium">
                {t("Technical details")}
              </summary>
              <div className="space-y-4 pt-3">
                <div className="grid grid-cols-2 gap-2">
                  <div className="col-span-2">
                    <span className="text-muted-foreground">{t("Action")}</span>
                    <div className="font-mono text-xs">
                      {d.command.action_key} · {d.command.status}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">
                      {t("Payload")}
                    </span>
                    <div className="font-mono text-xs">
                      {t("port")} {d.command.f_port ?? "?"}:{" "}
                      {d.command.payload_hex ?? "not encoded"}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted-foreground">
                      {t("Platform reference")}
                    </span>
                    <div className="font-mono text-xs">
                      {d.command.provider_ref ?? "none"}
                    </div>
                  </div>
                  {d.command.trace_id && projectId && (
                    <div>
                      <span className="text-muted-foreground">
                        {t("Trace")}
                      </span>
                      <div>
                        <Link
                          className="underline"
                          to={`/projects/${projectId}/network/traces?trace=${d.command.trace_id}`}
                        >
                          {t("view processing trace")}
                        </Link>
                      </div>
                    </div>
                  )}
                  {Object.keys(d.command.parameters).length > 0 && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">
                        {t("Parameters")}
                      </span>
                      <JsonView value={d.command.parameters} />
                    </div>
                  )}
                  {Object.keys(d.command.result).length > 0 && (
                    <div className="col-span-2">
                      <span className="text-muted-foreground">
                        {t("Device response")}
                      </span>
                      <JsonView value={d.command.result} />
                    </div>
                  )}
                </div>
                <div>
                  <div className="mb-1 font-medium">{t("Timeline")}</div>
                  <ul className="divide-y">
                    {d.executions.map((e) => (
                      <li
                        key={e.id}
                        className="flex flex-wrap items-center gap-2 py-1"
                      >
                        <span className="w-40 whitespace-nowrap text-xs text-muted-foreground">
                          {formatTime(e.time)}
                        </span>
                        <StatusBadge value={e.status} />
                        <span className="text-xs">{e.source}</span>
                        {Object.keys(e.detail).length > 0 && (
                          <span className="text-xs text-muted-foreground">
                            {JSON.stringify(e.detail)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </details>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Actions menu built from the device's capabilities with disabled reasons, the command dialog, history and the platform queue. */
export function DeviceControl({
  deviceId,
  projectId,
  canFlush,
  downlinkTest = false,
}: {
  deviceId: string;
  projectId?: string;
  canFlush: boolean;
  /** A server admin marked the device for testing setting and command downlinks (D447). */
  downlinkTest?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const serverAdmin = isServerAdmin(useAuthStore((s) => s.user));
  const gate = useQuery({
    queryKey: queryKeys.downlinkGate,
    queryFn: () => api.get<DownlinkGate>("/api/v1/admin/downlink-gate"),
    enabled: serverAdmin,
  });
  const [opening, setOpening] = useState(false);
  const mark = useMutationToast({
    mutationFn: (on: boolean) =>
      api.patch(`/api/v1/devices/${deviceId}`, {
        body: { downlink_test: on },
      }),
    invalidate: [
      queryKeys.device(deviceId),
      queryKeys.deviceActions(deviceId),
      queryKeys.downlinkGate,
    ],
  });
  const setMode = useMutationToast({
    mutationFn: (mode: string) =>
      api.put<DownlinkGate>("/api/v1/admin/downlink-gate", { body: { mode } }),
    invalidate: [queryKeys.downlinkGate, queryKeys.deviceActions(deviceId)],
    onSuccess: () => setOpening(false),
  });
  const actions = useQuery({
    queryKey: queryKeys.deviceActions(deviceId),
    queryFn: () =>
      api.get<ActionAvailability[]>(`/api/v1/devices/${deviceId}/actions`),
  });
  const commands = useQuery({
    queryKey: queryKeys.deviceCommands(deviceId),
    queryFn: () =>
      api.get<CommandItem[]>(`/api/v1/devices/${deviceId}/commands`, {
        query: { limit: 20 },
      }),
    refetchInterval: 15_000,
  });
  const queue = useQuery({
    queryKey: queryKeys.downlinkQueue(deviceId),
    queryFn: () =>
      api.get<QueueState>(`/api/v1/devices/${deviceId}/downlink-queue`),
    refetchInterval: 30_000,
  });
  const routes = useQuery({
    queryKey: queryKeys.deviceRoutes(deviceId),
    queryFn: () => api.get<RouteOption[]>(`/api/v1/devices/${deviceId}/routes`),
  });
  const ble = useWebBle(deviceId);
  const [chosen, setChosen] = useState<ActionAvailability | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [route, setRoute] = useState<string>("");
  const [typedName, setTypedName] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [flushing, setFlushing] = useState(false);
  // Routes the dialog offers (decision D79): every usable route; the browser route only while
  // this browser is connected to the device.
  const usable = (list: RouteOption[] | undefined) =>
    (list ?? []).filter(
      (r) =>
        r.available &&
        (!r.requires_client || (r.adapter_key === "webble" && ble.connection)),
    );
  const routeOptions = usable(routes.data);
  async function openAction(a: ActionAvailability) {
    const defaults: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(
      (a.parameters_schema.properties ?? {}) as Record<string, SchemaProperty>,
    ))
      if (p.default !== undefined) defaults[k] = p.default;
    setValues(defaults);
    setConfirmed(false);
    setTypedName("");
    // The list is read again as the dialog opens: a device that joined another network since
    // the page loaded would otherwise keep the old network preselected (Tim, 2026-12-04,
    // SP051307 moved to another network with the page open).
    const fresh = usable((await routes.refetch()).data);
    const preferred = ble.connection
      ? fresh.find((r) => r.adapter_key === "webble")
      : undefined;
    setRoute(
      (preferred ?? fresh.find((r) => r.default) ?? fresh[0])?.data_source_id ??
        "",
    );
    setChosen(a);
  }
  /** A WebBLE command is written by this browser; the device's answer reaches the backend as a synced frame. */
  async function executeInBrowser(c: CommandItem) {
    const session = ble.session;
    if (!session || c.payload_hex == null || c.f_port == null) {
      await api
        .post(`/api/v1/commands/${c.id}/browser-result`, {
          body: {
            status: "failed",
            error_message: "the browser is not connected to the device",
          },
        })
        .catch(() => undefined);
      return;
    }
    try {
      const frame = new Uint8Array([c.f_port, ...fromHex(c.payload_hex)]);
      const answer = await session.writeEncoded(frame);
      await api.post(`/api/v1/commands/${c.id}/browser-result`, {
        body: {
          status: "transmitted",
          detail: {
            frame_hex: hex(frame),
            confirmation_hex: answer ? hex(answer.raw) : null,
            executed: answer ? answer.data[1] === 1 : null,
          },
        },
      });
      await ble.sync("command", session);
    } catch (error) {
      await api
        .post(`/api/v1/commands/${c.id}/browser-result`, {
          body: {
            status: "failed",
            error_message:
              error instanceof Error ? error.message : String(error),
          },
        })
        .catch(() => undefined);
    }
    await client.invalidateQueries({
      queryKey: queryKeys.deviceCommands(deviceId),
    });
  }
  const send = useMutationToast({
    mutationFn: (a: ActionAvailability) =>
      api.post<CommandItem>(`/api/v1/devices/${deviceId}/commands`, {
        body: {
          action_key: a.key,
          parameters: values,
          confirmed,
          route_data_source_id: route || null,
          typed_name: typedName || null,
        },
      }),
    invalidate: [
      queryKeys.deviceCommands(deviceId),
      queryKeys.downlinkQueue(deviceId),
      queryKeys.deviceSettings(deviceId),
    ],
    onSuccess: (c) => {
      setChosen(null);
      if (c.status === "failed")
        toast.error(`Command failed: ${c.error_message ?? c.error_code}`);
      else
        toast.success(
          `${c.action_key} ${c.status.replaceAll("_", " ")}${c.route ? ` over ${ROUTE_LABELS[c.route] ?? c.route}` : ""}`,
        );
      setSelected(c.id);
      if (c.route === "webble" && c.status !== "failed")
        void executeInBrowser(c);
    },
  });
  const flush = useMutationToast({
    mutationFn: () =>
      api.delete<void>(`/api/v1/devices/${deviceId}/downlink-queue`),
    invalidate: [queryKeys.downlinkQueue(deviceId)],
    success: t("Downlink queue flushed"),
    onSuccess: () => setFlushing(false),
  });
  const available = actions.data ?? [];
  const needsConfirmation = chosen ? chosen.confirmation !== "none" : false;
  // everyday commands first, the rest after them, the expert one last
  const groups: [string, ActionAvailability[]][] = [
    [t("Everyday"), available.filter((a) => a.curated)],
    [t("More"), available.filter((a) => !a.curated && !a.expert)],
    [t("Expert"), available.filter((a) => a.expert)],
  ];
  const preview = useCommandPreview(
    deviceId,
    chosen
      ? {
          action_key: chosen.key,
          parameters: values,
          route_data_source_id: route || null,
          typed_name: typedName || null,
        }
      : null,
  );
  const chosenRoute = routeOptions.find((r) => r.data_source_id === route);

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="flex items-center gap-2">
            <Send className="size-4" /> {t("Control")}
          </CardTitle>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" disabled={available.length === 0}>
                {t("Actions")} <ChevronDown className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="max-h-(--radix-dropdown-menu-content-available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto"
            >
              {groups
                .filter(([, items]) => items.length > 0)
                .map(([label, items], index) => (
                  <div key={label}>
                    {index > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuLabel className="text-xs text-muted-foreground">
                      {label}
                    </DropdownMenuLabel>
                    {items.map((a) => (
                      <DropdownMenuItem
                        key={a.key}
                        disabled={!a.available || !a.permitted}
                        onSelect={() => openAction(a)}
                        title={
                          !a.available
                            ? (a.reason ?? undefined)
                            : !a.permitted
                              ? `Needs ${a.permission}`
                              : a.description
                        }
                      >
                        <div>
                          <div>{a.label}</div>
                          {(!a.available || !a.permitted) && (
                            <div className="text-xs text-muted-foreground">
                              {!a.permitted
                                ? `needs ${a.permission}`
                                : a.reason}
                            </div>
                          )}
                        </div>
                      </DropdownMenuItem>
                    ))}
                  </div>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {actions.isSuccess && available.length === 0 && (
            <div className="text-muted-foreground">
              {t("This device type declares no control actions.")}
            </div>
          )}
          {commands.data && commands.data.length === 0 && (
            <div className="text-muted-foreground">{t("No commands yet.")}</div>
          )}
          <ul className="divide-y">
            {commands.data?.map((c) => (
              <li
                key={c.id}
                className="flex cursor-pointer flex-wrap items-center gap-2 py-1.5 hover:bg-accent/40"
                onClick={() => setSelected(c.id)}
              >
                <span className="font-medium">
                  {t(commandName(c.action_key))}
                </span>
                <StatusBadge value={c.status} />
                <span className="text-xs text-muted-foreground">
                  {t("{{ago}} by {{actor}}", {
                    ago: formatAgo(c.created_at),
                    actor: c.actor.kind as string,
                  })}
                </span>
                {c.follows_command_id && (
                  <span className="text-xs text-muted-foreground">
                    {t("asked by Protect after the change before it")}
                  </span>
                )}
                {c.error_message && (
                  <span className="text-xs text-destructive">
                    {c.error_message}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {serverAdmin && gate.data && (
            <div className="space-y-2 border-t pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <Switch
                  id="downlink-test-device"
                  checked={downlinkTest}
                  disabled={mark.isPending}
                  onCheckedChange={(on) => mark.mutate(on)}
                />
                <label htmlFor="downlink-test-device">
                  {t("Downlink test device")}
                </label>
                <span className="text-xs text-muted-foreground">
                  {gate.data.mode === "test"
                    ? t(
                        "Settings and the new commands go only to test devices, from server admins, on this server.",
                      )
                    : gate.data.mode === "off"
                      ? t(
                          "Setting and command downlinks are switched off on this server.",
                        )
                      : t(
                          "Setting and command downlinks are open on this server; the mark changes nothing now.",
                        )}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="downlink-gate-mode"
                  className="text-xs text-muted-foreground"
                >
                  {t("For every device on this server ({{count}} marked)", {
                    count: gate.data.test_devices,
                  })}
                </label>
                <Select
                  value={gate.data.mode}
                  onValueChange={(mode) =>
                    mode === "everyone"
                      ? setOpening(true)
                      : setMode.mutate(mode)
                  }
                >
                  <SelectTrigger id="downlink-gate-mode" className="h-8 w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">{t("Switched off")}</SelectItem>
                    <SelectItem value="test">
                      {t("Test devices only")}
                    </SelectItem>
                    <SelectItem value="everyone">
                      {t("Open to everyone")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}
          {queue.data?.error && (
            <p className="border-t pt-2 text-xs text-muted-foreground">
              {t("The platform's queue could not be read: {{reason}}", {
                reason: queue.data.error,
              })}
            </p>
          )}
          {queue.data?.supported && !queue.data.error && (
            <div className="flex flex-wrap items-center gap-2 border-t pt-2">
              <ListOrdered className="size-4 text-muted-foreground" />
              <span>
                {queue.data.items.length} {t("queued on the platform for")}{" "}
                {queue.data.external_id}
              </span>
              {queue.data.items.map((q) => (
                <span key={q.id ?? q.data_hex} className="font-mono text-xs">
                  {t("port")} {q.f_port}: {q.data_hex}
                  {q.is_pending ? " (pending)" : ""}
                </span>
              ))}
              {canFlush && queue.data.items.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  onClick={() => setFlushing(true)}
                >
                  <Trash2 className="size-4" /> {t("Flush")}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
      <Dialog
        open={chosen !== null}
        onOpenChange={(o) => !o && setChosen(null)}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{chosen?.label}</DialogTitle>
            <DialogDescription>{chosen?.description}</DialogDescription>
          </DialogHeader>
          {chosen && (
            <div className="space-y-3">
              <ParameterFields
                schema={chosen.parameters_schema}
                values={values}
                onChange={setValues}
              />
              {routeOptions.length > 0 && (
                <Field
                  label={t("Route")}
                  htmlFor="command-route"
                  hint={
                    routeOptions.length === 1
                      ? t("The only route that can reach the device now")
                      : t(
                          "How the command reaches the device; the most recently seen route is preselected",
                        )
                  }
                >
                  <Select value={route} onValueChange={setRoute}>
                    <SelectTrigger id="command-route">
                      <SelectValue placeholder={t("Choose a route")} />
                    </SelectTrigger>
                    <SelectContent>
                      {routeOptions.map((r) => (
                        <SelectItem
                          key={r.data_source_id}
                          value={r.data_source_id}
                        >
                          {ROUTE_LABELS[r.channel] ?? r.channel}: {r.name}
                          {r.last_seen_at
                            ? ` (seen ${formatAgo(r.last_seen_at)})`
                            : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              <ProfileText profile={chosenRoute?.profile} />
              <DownlinkPreview
                preview={preview.data}
                typedName={typedName}
                onTypedName={setTypedName}
              />
              {needsConfirmation && (
                <div className="flex items-start gap-2 rounded-md border border-brand-sand bg-brand-sand/20 p-2 text-sm">
                  <Switch
                    id="confirm-command"
                    checked={confirmed}
                    onCheckedChange={setConfirmed}
                  />
                  <label htmlFor="confirm-command">
                    {chosen.confirmation === "privileged"
                      ? "I understand this is a high-impact action on the device and want to send it."
                      : t("Send this command to the device.")}
                  </label>
                </div>
              )}
              {!chosen.confirms && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    "The device sends no answer for this action; the lifecycle ends at the last stage the network reports.",
                  )}
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setChosen(null)}>
              {t("Cancel")}
            </Button>
            <Button
              disabled={
                send.isPending ||
                (needsConfirmation && !confirmed) ||
                preview.data?.allowed === false
              }
              onClick={() => chosen && send.mutate(chosen)}
            >
              {send.isPending ? t("Sending…") : t("Send")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={flushing}
        onOpenChange={setFlushing}
        title={t("Flush the platform's downlink queue?")}
        description={t(
          "Every queued downlink is dropped; pending commands will expire.",
        )}
        confirmLabel={t("Flush")}
        pending={flush.isPending}
        onConfirm={() => flush.mutate()}
      />
      <ConfirmDialog
        open={opening}
        onOpenChange={setOpening}
        title={t("Open setting and command downlinks to everyone?")}
        description={t(
          "Everyone who may control a device can then change its settings over the air, on every device of this server. Do this only after the tests on real devices are done.",
        )}
        confirmLabel={t("Open to everyone")}
        pending={setMode.isPending}
        onConfirm={() => setMode.mutate("everyone")}
      />
      <CommandDetailDialog
        commandId={selected}
        projectId={projectId}
        onClose={() => setSelected(null)}
      />
    </>
  );
}
