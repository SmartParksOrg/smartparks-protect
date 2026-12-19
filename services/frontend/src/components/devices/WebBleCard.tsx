import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Bluetooth,
  BluetoothOff,
  Download,
  Eraser,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { toast } from "sonner";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { Device, DriverCatalog, Page } from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { BleAddressText } from "@/components/devices/BleAddressText";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useWebBle } from "@/hooks/useWebBle";
import {
  type Catalog,
  type CatalogSetting,
  connectedName,
  decodeSettingValue,
  ownDeviceName,
  readIdentity,
  sameDevice,
  webBluetoothAvailable,
} from "@/lib/opencollar-ble";
import {
  handOverWebBle,
  openWebBleSession,
  takeWebBleHandover,
  type WebBleLink,
} from "@/stores/webble";
import { formatAgo } from "@/lib/format";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The settings table of the connected device: current values read over BLE, editable per row
 * (research 4.4). Keys and binary blobs are shown as hex. */
function SettingsEditor({
  catalog,
  values,
  onWrite,
  canWrite,
}: {
  catalog: Catalog;
  values: Map<number, Uint8Array>;
  onWrite: (setting: CatalogSetting, value: unknown) => Promise<void>;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [filter, setFilter] = useState("");
  const rows = catalog.settings.filter(
    (s) => !filter || s.name.includes(filter.toLowerCase()),
  );
  return (
    <div className="space-y-2">
      <Input
        placeholder={t("Filter settings")}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        className="h-8 max-w-xs"
      />
      <div className="max-h-96 overflow-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted">
            <tr>
              <th className="p-1 text-left">{t("Setting")}</th>
              <th className="p-1 text-left">{t("Type")}</th>
              <th className="p-1 text-left">{t("Device")}</th>
              {canWrite && <th className="p-1 text-left">{t("New value")}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const raw = values.get(s.id);
              const current = raw ? decodeSettingValue(s.type, raw) : undefined;
              const draft = drafts[s.id];
              const secret = s.type === "byte_array" && /key|pin/.test(s.name);
              return (
                <tr key={s.id} className="border-t">
                  <td className="p-1 font-mono">
                    {s.name}{" "}
                    <span className="text-muted-foreground">{`0x${s.id.toString(16).padStart(2, "0")}`}</span>
                  </td>
                  <td className="p-1 text-muted-foreground">
                    {s.type}
                    {s.min != null && s.max != null && s.type !== "bool"
                      ? ` ${String(s.min)} to ${String(s.max)}`
                      : ""}
                  </td>
                  <td className="p-1 font-mono">
                    {raw === undefined ? (
                      <span className="text-muted-foreground">
                        {t("not reported")}
                      </span>
                    ) : secret ? (
                      "••••"
                    ) : (
                      String(current)
                    )}
                  </td>
                  {canWrite && (
                    <td className="p-1">
                      <span className="flex items-center gap-1">
                        {s.type === "bool" ? (
                          <Switch
                            checked={
                              draft === undefined
                                ? current === true
                                : draft === "true"
                            }
                            onCheckedChange={(v) =>
                              setDrafts({ ...drafts, [s.id]: String(v) })
                            }
                          />
                        ) : (
                          <Input
                            className="h-7 w-40 font-mono text-xs"
                            value={draft ?? ""}
                            placeholder={
                              raw === undefined ? String(s.default ?? "") : ""
                            }
                            onChange={(e) =>
                              setDrafts({ ...drafts, [s.id]: e.target.value })
                            }
                          />
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7"
                          disabled={draft === undefined}
                          onClick={async () => {
                            await onWrite(
                              s,
                              s.type === "bool" ? draft === "true" : draft,
                            );
                            setDrafts((d) => {
                              const next = { ...d };
                              delete next[s.id];
                              return next;
                            });
                          }}
                        >
                          {t("write")}
                        </Button>
                      </span>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Web Bluetooth to a nearby OpenCollar (architecture 25.4, decision D76): status, settings,
 * flash logs, all synced to the backend as deliveries. Commands go through Control with the
 * WebBLE route (decision D79).
 *
 * The browser's picker can call every device "Zephyr" on a Mac or an iPhone, so the person may
 * pick the neighbour. The card therefore reads the device before it keeps anything (decision
 * D495): when its DevEUI is not this device's (`euis`), or its address is not the one Protect
 * knows (`address`), the link is closed, nothing is stored and the card says which device it
 * was. */
export function WebBleCard({
  deviceId,
  deviceName,
  driverKey,
  canWrite,
  euis,
  address,
}: {
  deviceId: string;
  deviceName: string;
  driverKey: string | undefined;
  canWrite: boolean;
  /** The DevEUIs Protect knows this device by: its serial and its identity. */
  euis: readonly string[];
  /** The Bluetooth address Protect has stored for this device, if any. */
  address: string | null;
}) {
  const { t } = useTranslation();
  const { projectId } = useParams();
  const client = useQueryClient();
  const ble = useWebBle(deviceId);
  const navigate = useNavigate();
  // the device the person picked when it was not this one: named, and nothing of it kept.
  // Its link stays open (`held`) until the person chooses: its own page, or another device
  // (decision D496)
  const [other, setOther] = useState<{
    name: string;
    address: string | null;
    eui: string | null;
    held: boolean;
  } | null>(null);
  const pending = useRef<WebBleLink | null>(null);
  const otherDevice = useQuery({
    queryKey: ["devices", "by-eui", projectId, other?.eui],
    queryFn: () =>
      api.get<Page<Device>>("/api/v1/devices", {
        query: { project_id: projectId, q: other?.eui, limit: 5 },
      }),
    enabled: Boolean(other?.eui && projectId),
    select: (page) =>
      page.items.find(
        (item) =>
          item.id !== deviceId &&
          (item.serial_number ?? "").toUpperCase() === other?.eui,
      ) ?? null,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    frames: number;
    bytes: number;
  } | null>(null);
  const [settings, setSettings] = useState<Map<number, Uint8Array> | null>(
    null,
  );
  const [erasing, setErasing] = useState(false);
  // the catalogue of the firmware the connected device named in its status (decision D346):
  // a device flashed since the server last heard it still gets the right generation
  const firmware = ble.connection?.status?.firmwareVersion ?? null;
  const catalog = useQuery({
    queryKey: [...queryKeys.driverCatalog(deviceId), firmware],
    queryFn: () =>
      api.get<DriverCatalog>(
        `/api/v1/devices/${deviceId}/driver-catalog`,
        firmware ? { query: { firmware } } : undefined,
      ),
    enabled: Boolean(ble.connection),
  });
  // a link handed over by the page of another device, where the person picked this one
  const takeOver = useEffectEvent(() => {
    const link = takeWebBleHandover(deviceId);
    if (link) void run("Connect", () => keepLink(link));
  });
  useEffect(() => {
    takeOver();
  }, [deviceId]);
  // a link still waiting for the person's choice does not outlive the card
  useEffect(
    () => () => {
      void pending.current?.session.disconnect().catch(() => undefined);
      pending.current = null;
    },
    [],
  );
  if (driverKey !== "opencollar") return null;
  const available = webBluetoothAvailable();
  const connection = ble.connection;

  async function run<T>(
    label: string,
    task: () => Promise<T>,
  ): Promise<T | undefined> {
    setBusy(label);
    try {
      return await task();
    } catch (error) {
      toast.error(`${label} failed: ${describe(error)}`);
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function refreshStatus() {
    const session = ble.session;
    if (!session) return;
    await run("Status", async () => {
      ble.setStatus(deviceId, await session.requestStatus());
      ble.setFlash(deviceId, await session.requestFlashStatus());
    });
  }

  /** Read a freshly opened link before it is anybody's (decision D495): status, flash,
   * settings and, through the status, the address. */
  async function readLink(namePrefix?: string): Promise<WebBleLink> {
    const session = await openWebBleSession(namePrefix);
    const link: WebBleLink = {
      session,
      status: null,
      flash: null,
      read: null,
      locked: null,
      unread: null,
    };
    try {
      link.status = await session.requestStatus();
      link.flash = await session.requestFlashStatus();
    } catch (error) {
      link.locked = describe(error);
    }
    // every connect brings the device's settings to Protect (decision D427); a device
    // that does not answer (PIN locked) stays connected without them
    try {
      link.read = await session.readSettings();
    } catch (error) {
      link.unread = describe(error);
    }
    // the status asked the device for its address (decision D494); give the answer a moment
    if (link.status) await session.whenAddress();
    return link;
  }

  /** Make a checked link this device's connection and keep what was read on it. */
  async function keepLink(link: WebBleLink) {
    const { session, status, flash, read, locked, unread } = link;
    setOther(null);
    await ble.adopt(session);
    if (status) ble.setStatus(deviceId, status);
    if (flash) ble.setFlash(deviceId, flash);
    if (locked)
      toast.info(
        `Connected; no status yet (${locked}). The device may be PIN locked.`,
      );
    if (unread)
      toast.info(
        t("Connected; the settings could not be read ({{reason}}).", {
          reason: unread,
        }),
      );
    await ble.sync("connect", session);
    setSettings(read ? read.values : null);
    if (read) await ble.keepRead(session, read);
  }

  async function closePending() {
    const link = pending.current;
    pending.current = null;
    await link?.session.disconnect().catch(() => undefined);
  }

  async function connect() {
    await run("Connect", async () => {
      setOther(null);
      await closePending();
      // the link is nobody's until the device on it is known to be this one (decision D495):
      // no page sees the session and nothing it sends is stored before `adopt`
      const link = await readLink(
        deviceName.startsWith("SP") ? deviceName.slice(0, 4) : undefined,
      );
      const { session, status, read } = link;
      let kept = false;
      try {
        let ownName: string | null = null;
        let eui: string | null = null;
        if (read && read.values.size > 0) {
          const firmware = status?.firmwareVersion ?? null;
          const document = await client.fetchQuery({
            queryKey: [...queryKeys.driverCatalog(deviceId), firmware],
            queryFn: () =>
              api.get<DriverCatalog>(
                `/api/v1/devices/${deviceId}/driver-catalog`,
                firmware ? { query: { firmware } } : undefined,
              ),
          });
          const catalogue = document.catalog as unknown as Catalog;
          if (catalogue.settings) {
            ownName = ownDeviceName(catalogue, read.values);
            eui = readIdentity(
              catalogue,
              read.values,
              status,
              session.name,
            ).eui;
          }
        }
        if (
          sameDevice({ euis, address }, { eui, address: session.address }) ===
          false
        ) {
          // another device: warn, keep nothing, and hold the link until the person chooses
          // between its own page and another device (decision D496)
          pending.current = link;
          kept = true;
          session.transport.onDisconnect?.(() => {
            if (pending.current !== link) return;
            pending.current = null;
            setOther((shown) => (shown ? { ...shown, held: false } : shown));
          });
          setOther({
            name: connectedName(ownName, session.bleAddress, session.name),
            address: session.address,
            eui,
            held: true,
          });
          return;
        }
        await keepLink(link);
        kept = true;
      } finally {
        if (!kept) await session.disconnect().catch(() => undefined);
      }
    });
  }

  /** The other device's own page, with the link the person already made when it still stands:
   * the card there takes it over and nobody picks among the "Zephyr" entries again. */
  function openOther(id: string) {
    const link = pending.current;
    pending.current = null;
    if (link) handOverWebBle(id, link);
    setOther(null);
    void navigate(`/projects/${projectId}/devices/${id}?tab=data`);
  }

  async function dismissOther() {
    await run("Disconnect", async () => {
      await closePending();
      setOther(null);
    });
  }

  async function downloadLogs() {
    const session = ble.session;
    if (!session) return;
    await run(t("Log download"), async () => {
      setProgress({ frames: 0, bytes: 0 });
      const result = await session.downloadLogs(0, (frames, bytes) =>
        setProgress({ frames, bytes }),
      );
      setProgress(null);
      if (result.frames.length === 0)
        toast.info(
          result.confirmed
            ? t("The device holds no logs.")
            : t("No frames arrived; the device did not answer."),
        );
      else
        toast.success(
          `${result.frames.length} log frames read${result.confirmed ? "" : " (no confirmation, the link went quiet)"}`,
        );
      await ble.sync("flash-log", session);
      ble.setFlash(deviceId, await session.requestFlashStatus());
    });
  }

  async function readSettings() {
    const session = ble.session;
    if (!session) return;
    await run("Settings", async () => {
      const read = await ble.readSettings(session);
      if (read) setSettings(read.values);
    });
  }

  async function writeSetting(setting: CatalogSetting, value: unknown) {
    const session = ble.session;
    if (!session) return;
    await run(`Write ${setting.name}`, async () => {
      const confirmed = await session.writeSetting(setting, value);
      if (confirmed === false)
        toast.error(`The device rejected ${setting.name}`);
      else
        toast.success(
          `${setting.name} written${confirmed === null ? " (no confirmation from the device)" : ""}`,
        );
      const read = await ble.readSettings(session);
      if (read) setSettings(read.values);
    });
  }

  async function eraseLogs() {
    const session = ble.session;
    if (!session) return;
    setErasing(false);
    await run(t("Erase logs"), async () => {
      const ok = await session.eraseLogs();
      toast[ok ? "success" : "error"](
        ok ? t("Device flash erased") : t("The device reported a failure"),
      );
      ble.setFlash(deviceId, await session.requestFlashStatus());
      await ble.sync("erase", session);
    });
  }

  const status = connection?.status;
  const catalogue = catalog.data?.catalog as unknown as Catalog | undefined;
  // the name of the connected device: its own setting, else the one its address gives, never
  // the browser's "Zephyr" when the device can say better (decision D494)
  const shownName = connection
    ? connectedName(
        settings && catalogue?.settings
          ? ownDeviceName(catalogue, settings)
          : null,
        connection.addressBytes,
        connection.name,
      )
    : "";
  const errors = status
    ? Object.entries(status.errors)
        .filter(([, on]) => on)
        .map(([name]) => name)
    : [];
  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="flex items-center gap-2">
            <Bluetooth className="size-4" /> {t("Nearby over Bluetooth")}
          </CardTitle>
          {connection || other?.held ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={
                connection
                  ? () => run("Disconnect", ble.disconnect)
                  : dismissOther
              }
            >
              <BluetoothOff className="size-4" /> {t("Disconnect")}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={!available || busy !== null || !canWrite}
              onClick={connect}
            >
              <Bluetooth className="size-4" />{" "}
              {busy === "Connect" ? t("Connecting…") : t("Connect")}
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!available && (
            <Callout kind="info">
              {t(
                "Web Bluetooth needs Chrome or Edge over HTTPS (or localhost). Safari and Firefox do not offer it.",
              )}
            </Callout>
          )}
          {available && !connection && !other && (
            <p className="text-muted-foreground">
              {t(
                "Connect the device next to you to read its status and settings and to retrieve stored logs. Everything read is stored as a delivery on the WebBLE channel; commands are sent from Control with the WebBLE route.",
              )}
            </p>
          )}
          {available && !canWrite && (
            <p className="text-xs text-muted-foreground">
              {t(
                "Connecting needs the device control permission in this project.",
              )}
            </p>
          )}
          {other && !connection && (
            <Callout kind="error">
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="font-medium">
                  {t("This is {{other}}, not {{name}}.", {
                    other: other.name,
                    name: deviceName,
                  })}
                </span>
                {other.address && <BleAddressText address={other.address} />}
              </p>
              <p>{t("Nothing was kept.")}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {otherDevice.data && (
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => openOther(otherDevice.data!.id)}
                  >
                    <ArrowRight className="size-4" />{" "}
                    {t("Open {{name}}", { name: otherDevice.data.name })}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null || !canWrite}
                  onClick={connect}
                >
                  <Bluetooth className="size-4" /> {t("Choose another device")}
                </Button>
              </div>
            </Callout>
          )}
          {connection && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex min-w-0 max-w-full items-baseline gap-2">
                  <span className="shrink-0 font-medium">{shownName}</span>
                  {connection.address && (
                    <BleAddressText address={connection.address} />
                  )}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t("connected")} {formatAgo(connection.since)}
                </span>
                <span className="ml-auto flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={refreshStatus}
                  >
                    <RefreshCw className="size-4" /> {t("status")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={readSettings}
                  >
                    <Settings2 className="size-4" /> {t("settings")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={downloadLogs}
                  >
                    <Download className="size-4" /> {t("logs")}
                  </Button>
                  {canWrite && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy !== null}
                      onClick={() => setErasing(true)}
                    >
                      <Eraser className="size-4" /> {t("erase")}
                    </Button>
                  )}
                </span>
              </div>
              {status && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
                  <dt className="text-muted-foreground">{t("Battery")}</dt>
                  <dd>
                    {(status.batteryMv / 1000).toFixed(2)} V
                    {status.chargingMv
                      ? `, charging at ${(status.chargingMv / 1000).toFixed(1)} V`
                      : ""}
                  </dd>
                  <dt className="text-muted-foreground">{t("Temperature")}</dt>
                  <dd>{t("{{value}} °C", { value: status.temperatureC })}</dd>
                  <dt className="text-muted-foreground">{t("Firmware")}</dt>
                  <dd>
                    {status.firmwareVersion} {t("on hardware")}{" "}
                    {status.hardwareVersion} {t("(types")} {status.firmwareType}
                    /{status.hardwareType})
                  </dd>
                  <dt className="text-muted-foreground">{t("Uptime")}</dt>
                  <dd>
                    {status.uptimeDays} {t("days")}
                    {status.locked ? ", PIN locked" : ""}
                    {status.joinError ? ", LoRaWAN join error" : ""}
                  </dd>
                  <dt className="text-muted-foreground">{t("Flash")}</dt>
                  <dd>
                    {connection.flash
                      ? `${connection.flash.messages} stored messages, ${connection.flash.usedPercent}% used`
                      : "unknown"}
                  </dd>
                  <dt className="text-muted-foreground">{t("Errors")}</dt>
                  <dd className={errors.length ? "text-destructive" : ""}>
                    {errors.length ? errors.join(", ") : "none"}
                  </dd>
                </dl>
              )}
              {progress && (
                <div className="text-xs text-muted-foreground">
                  {t("Reading logs: {{frames}} frames, {{size}} kB…", {
                    frames: progress.frames,
                    size: Math.round(progress.bytes / 1024),
                  })}
                </div>
              )}
              {settings &&
                catalog.data &&
                (catalog.data.catalog as unknown as Catalog).settings && (
                  <SettingsEditor
                    catalog={catalog.data.catalog as unknown as Catalog}
                    values={settings}
                    onWrite={writeSetting}
                    canWrite={canWrite}
                  />
                )}
              {settings &&
                catalog.data &&
                !(catalog.data.catalog as unknown as Catalog).settings && (
                  <p className="text-xs text-muted-foreground">
                    {t("The driver publishes no settings catalogue;")}{" "}
                    {settings.size} {t("settings were read.")}
                  </p>
                )}
            </>
          )}
        </CardContent>
      </Card>
      <ConfirmDialog
        open={erasing}
        onOpenChange={setErasing}
        title={t("Erase the device's flash log?")}
        description={t(
          "Every stored record on the device is deleted. Sync the logs first; records already received are safe on the server.",
        )}
        confirmLabel={t("Erase")}
        pending={busy === t("Erase logs")}
        onConfirm={eraseLogs}
      />
    </>
  );
}
