/**
 * OpenCollar Edge over Web Bluetooth (architecture 25.4, decision D76).
 *
 * Our own implementation of the protocol the public Smart Parks BLE settings app speaks,
 * written from `docs/devices/opencollar-protocol-research.md`: the Nordic UART service, frames
 * `[port][msg_id][len][data]` in both directions (research 1.1, 4.5), commands on port 32,
 * settings on port 3 as `[id][len][value]`, and flash logs streamed on port 29 after
 * `cmd_flash_get_all` (0xBB) or `cmd_flash_get_from_head` (0xBC), closed by a command
 * confirmation `F3 02 <cmd> <status>` on port 31 (research 3.20, 3.22).
 *
 * Every frame the device sends is kept so the page can hand it to the backend as a delivery
 * (channel `webble`); the raw log export is the same one-base64-frame-per-line format the
 * public app writes. Nothing here touches the network: the transport is injected so the
 * protocol can be tested without a device.
 */

export const NUS_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
export const NUS_RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"; // write to the device
export const NUS_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"; // notifications from the device
export const MANUFACTURER_ID = 0x0a61;

export const PORT = { settings: 3, status: 4, flashStatus: 14, timestamp: 18, flashLog: 29, values: 30, messages: 31, commands: 32 } as const;
export const CMD = {
  reset: 0xa1,
  sendStatus: 0xa4,
  sendPosition: 0xa5,
  sendAllSettings: 0xa7,
  sendSingleSetting: 0xa8,
  getFlashStatus: 0xb3,
  getMac: 0xb7,
  getUbloxFix: 0xb8,
  flashClear: 0xba,
  flashGetAll: 0xbb,
  flashGetFromHead: 0xbc,
  checkPin: 0xc2,
  sendTimestamp: 0xce,
} as const;
export const MSG = { cmdConfirm: 0xf3, status: 0xf4, flashStatus: 0x94, timestamp: 0x97, macId: 0xfd, lastPosition: 0xfe } as const;

export type SettingType = "uint8" | "uint16" | "uint32" | "int8" | "int16" | "int32" | "bool" | "byte_array" | "string" | "float";

/** A setting of the driver's catalogue. From firmware 7.4 a setting is addressed by a family
 * byte and an id inside it (decision D346): `id` is then the whole address, family << 8 | id,
 * and `family` and `wire_id` are its two bytes; before 7.4 `id` is the one byte itself. */
export interface CatalogSetting { id: number; name: string; length: number; type: SettingType; default: unknown; min: number | boolean | null; max: number | boolean | null; family?: number | null; wire_id?: number | null }
export interface CatalogCommand { id: number; name: string; argument_length: number; description: string }
export interface Catalog { firmware?: string; applies_from?: string; families?: boolean; settings: CatalogSetting[]; commands: CatalogCommand[]; values?: unknown[] }

/** Where the family format of the settings starts: development build 7.4, shipped in 8.0.0. */
export const FAMILIES_SINCE: readonly [number, number] = [7, 4];

/** Whether a firmware addresses its settings by family and id, from the "major.minor" the
 * status message names; unknown means the newest, as the server reads it. */
export function usesFamilies(version: string | null | undefined): boolean {
  const match = /^v?(\d+)\.(\d+)/.exec((version ?? "").trim());
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > FAMILIES_SINCE[0] || (major === FAMILIES_SINCE[0] && minor >= FAMILIES_SINCE[1]);
}

export function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "");
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) throw new Error(`not hex: ${text}`);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** A device's own Bluetooth address as it is written (decision D494). `msg_mac_id` carries the
 * six bytes least significant first, as Zephyr keeps an address, so the written form runs the
 * other way: `39 10 05 2a 3b e5` is E5:3B:2A:05:10:39. The server's `format_ble_mac` reads
 * the same message the same way. */
export function formatBleAddress(bytes: Uint8Array): string {
  if (bytes.length !== 6) throw new Error(`a Bluetooth address needs 6 bytes, got ${bytes.length}`);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).reverse().join(":").toUpperCase();
}

/** An address the server stored (lower case) in the form the pages show. */
export function showBleAddress(address: string): string {
  return address.toUpperCase();
}

/** The name the firmware advertises while its `device_name` setting is empty: "SP" and the last
 * three bytes of the address as written, in lower-case hex. E5:3B:2A:05:10:39 is SP051039. */
export function defaultNameFromAddress(bytes: Uint8Array): string {
  if (bytes.length !== 6) throw new Error(`a Bluetooth address needs 6 bytes, got ${bytes.length}`);
  return `SP${hex(new Uint8Array([bytes[2], bytes[1], bytes[0]]))}`;
}

/** The name to show for a connected device. Its own `device_name` setting when it has one; when
 * the setting was read and is empty, the name the firmware advertises then, made from the
 * address; else what the browser calls it, which on a Mac or an iPhone can be "Zephyr" for
 * every device (the firmware leaves the GATT name at its default). `ownName` is null while
 * the settings were not read. */
export function connectedName(ownName: string | null, address: Uint8Array | null, browserName: string): string {
  if (ownName) return ownName;
  if (ownName === "" && address) return defaultNameFromAddress(address);
  return browserName;
}

/** Driver-update firmware (major version 5, the LR update) does not take `cmd_get_mac`. */
export function answersAddress(version: string | null | undefined): boolean {
  return !/^v?5\./.test((version ?? "").trim());
}

/** How often one connection asks for the address before it gives up. */
export const ADDRESS_REQUESTS_MAX = 3;

/** `[port 32][cmd][len][argument]` (research 4.2). */
export function commandFrame(cmdId: number, argument: Uint8Array = new Uint8Array(0)): Uint8Array {
  return new Uint8Array([PORT.commands, cmdId, argument.length, ...argument]);
}

/** The bytes that name a setting on the wire: its one id byte, or its family and id. */
export function settingAddress(setting: Pick<CatalogSetting, "id" | "family" | "wire_id">): number[] {
  return setting.family != null ? [setting.family, setting.wire_id ?? setting.id & 0xff] : [setting.id];
}

/** `[port 3][id][len][value]` (research 4.1), or `[port 3][family][id][len][value]` for a
 * setting of the firmware 8 catalogue. */
export function settingFrame(setting: number | Pick<CatalogSetting, "id" | "family" | "wire_id">, value: Uint8Array): Uint8Array {
  const target = typeof setting === "number" ? { id: setting } : setting;
  return new Uint8Array([PORT.settings, ...settingAddress(target), value.length, ...value]);
}

/** Little-endian encoding per the catalogue's `conversion` type (research 4.1). */
export function encodeSettingValue(type: SettingType, length: number, value: unknown): Uint8Array {
  const out = new Uint8Array(length);
  const view = new DataView(out.buffer);
  switch (type) {
    case "bool":
      out[0] = value === true || value === 1 || value === "true" || value === "1" ? 1 : 0;
      return out;
    case "uint8":
    case "uint16":
    case "uint32":
    case "int8":
    case "int16":
    case "int32": {
      const n = Number(value);
      if (!Number.isInteger(n)) throw new Error(`${type} needs an integer, got ${String(value)}`);
      const unsigned = type.startsWith("u");
      if (length === 1) {
        if (unsigned) view.setUint8(0, n);
        else view.setInt8(0, n);
      } else if (length === 2) {
        if (unsigned) view.setUint16(0, n, true);
        else view.setInt16(0, n, true);
      } else if (unsigned) view.setUint32(0, n >>> 0, true);
      else view.setInt32(0, n, true);
      return out;
    }
    case "float":
      view.setFloat32(0, Number(value), true);
      return out;
    case "byte_array": {
      const bytes = fromHex(String(value ?? ""));
      if (bytes.length !== length) throw new Error(`byte array needs ${length} bytes, got ${bytes.length}`);
      return bytes;
    }
    case "string": {
      const text = String(value ?? "");
      if (text.length > length) throw new Error(`string longer than ${length} characters`);
      for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
      return out;
    }
  }
}

export function decodeSettingValue(type: SettingType, bytes: Uint8Array): number | boolean | string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (type) {
    case "bool":
      return bytes[0] === 1;
    case "uint8":
      return view.getUint8(0);
    case "int8":
      return view.getInt8(0);
    case "uint16":
      return view.getUint16(0, true);
    case "int16":
      return view.getInt16(0, true);
    case "uint32":
      return view.getUint32(0, true);
    case "int32":
      return view.getInt32(0, true);
    case "float":
      return view.getFloat32(0, true);
    case "byte_array":
      return hex(bytes);
    case "string":
      return Array.from(bytes.filter((b) => b !== 0), (b) => String.fromCharCode(b)).join("");
  }
}

/** `[id][len][value]` repeated (ports 3 and 30), or with `families` `[family][id][len][value]`,
 * the id reported as the address family << 8 | id, which is the firmware 8 catalogue's `id`. */
export function parseTlv(bytes: Uint8Array, families = false): Array<{ id: number; value: Uint8Array }> {
  const items: Array<{ id: number; value: Uint8Array }> = [];
  const header = families ? 3 : 2;
  let i = 0;
  while (i + header <= bytes.length) {
    const id = families ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
    const length = bytes[i + header - 1];
    items.push({ id, value: bytes.slice(i + header, i + header + length) });
    i += header + length;
  }
  return items;
}

export interface StatusMessage {
  resetReason: { pin: boolean; watchdog: boolean; software: boolean; lockup: boolean };
  errors: Record<string, boolean>;
  batteryMv: number;
  chargingMv: number;
  temperatureC: number;
  uptimeDays: number;
  acceleration: { x: number; y: number; z: number };
  lrSatellites: number;
  unreadMessage: boolean;
  locked: boolean;
  joinError: boolean;
  hardwareVersion: string;
  firmwareVersion: string;
  hardwareType: number;
  firmwareType: number;
  satelliteEnabled: boolean;
  fenceEnabled: boolean;
  satelliteRetries: number;
}

const mapped = (byte: number) => (byte * 200) / 255 - 100;

/** The 14 data bytes of the status message (research 3.4). */
export function decodeStatus(data: Uint8Array): StatusMessage {
  if (data.length < 14) throw new Error(`status needs 14 bytes, got ${data.length}`);
  const [reset, err, bat, operation, temp, uptime, accX, accY, accZ, hwVer, fwVer, type, chg, features] = data;
  const errorNames = ["lr_module", "ble", "ublox", "accelerometer", "battery", "ublox_fix", "flash", "ublox_busy"];
  return {
    resetReason: { pin: Boolean(reset & 1), watchdog: Boolean(reset & 2), software: Boolean(reset & 4), lockup: Boolean(reset & 8) },
    errors: Object.fromEntries(errorNames.map((name, i) => [name, Boolean(err & (1 << i))])),
    batteryMv: bat * 10 + 2500,
    chargingMv: chg ? chg * 100 + 5000 : 0,
    temperatureC: Math.round(mapped(temp) * 100) / 100,
    uptimeDays: uptime,
    acceleration: { x: Math.round(mapped(accX) * 100) / 100, y: Math.round(mapped(accY) * 100) / 100, z: Math.round(mapped(accZ) * 100) / 100 },
    lrSatellites: operation >> 4,
    unreadMessage: Boolean(operation & 1),
    locked: Boolean(operation & 2),
    joinError: Boolean(operation & 4),
    hardwareVersion: `${hwVer >> 4}.${hwVer & 0x0f}`,
    firmwareVersion: `${fwVer >> 4}.${fwVer & 0x0f}`,
    hardwareType: type & 0x0f,
    firmwareType: type >> 4,
    satelliteEnabled: Boolean(features & 1),
    fenceEnabled: Boolean(features & 4),
    satelliteRetries: features >> 4,
  };
}

/** The hardware a status message names (research 3.4), as the driver names it. */
export const HARDWARE_TYPES: Record<number, string> = {
  1: "rhinoedge",
  2: "elephantedge",
  3: "wisentedge",
  4: "cattracker",
  5: "rangeredge",
  6: "rhinopuck",
  7: "rhinopuck35",
  8: "collaredge",
  9: "freeedge",
};

export interface DeviceIdentity {
  /** The device's own name setting, else the name its address gives, else the browser's. */
  name: string;
  /** The LoRaWAN DevEUI as 16 upper case hex digits, the serial of every OpenCollar. */
  eui: string | null;
  hardwareType: number | null;
  /** The driver's name for the hardware, `rangeredge` for an offload station. */
  hardwareKey: string | null;
  firmwareVersion: string | null;
  /** The LP0 address and session keys as provisioned on the device, when all three are set. */
  lp0: { devAddr: string; appSKey: string; nwkSKey: string } | null;
}

const ZERO = /^0+$/;

/** The device's own `device_name` setting from a settings read: empty when the device has none,
 * null when the read did not bring the setting. */
export function ownDeviceName(catalog: Pick<Catalog, "settings">, values: Map<number, Uint8Array>): string | null {
  const setting = catalog.settings.find((s) => s.name === "device_name");
  const bytes = setting ? values.get(setting.id) : undefined;
  return bytes ? String(decodeSettingValue("string", bytes)).replace(/\0+$/, "").trim() : null;
}

/** What a device tells about itself over Bluetooth (phase 42, the Offload page's "Add a
 * device"): its identity and LP0 credentials from the settings it reported, read by name
 * through the catalogue, and its hardware from the status message. A key or address of all
 * zeros is the firmware's default and counts as not set. */
export function readIdentity(catalog: Catalog, values: Map<number, Uint8Array>, status: StatusMessage | null, advertisedName: string, address: Uint8Array | null = null): DeviceIdentity {
  const byName = new Map(catalog.settings.map((s) => [s.name, s]));
  const raw = (name: string): Uint8Array | undefined => {
    const setting = byName.get(name);
    return setting ? values.get(setting.id) : undefined;
  };
  const hexOf = (name: string): string | null => {
    const bytes = raw(name);
    if (!bytes) return null;
    const text = hex(bytes).toUpperCase();
    return ZERO.test(text) ? null : text;
  };
  const devAddr = hexOf("lp0_dev_addr");
  const appSKey = hexOf("lp0_app_key");
  const nwkSKey = hexOf("lp0_network_key");
  return {
    name: connectedName(ownDeviceName(catalog, values), address, advertisedName),
    eui: hexOf("device_eui"),
    hardwareType: status?.hardwareType ?? null,
    hardwareKey: status ? (HARDWARE_TYPES[status.hardwareType] ?? null) : null,
    firmwareVersion: status?.firmwareVersion ?? null,
    lp0: devAddr && appSKey && nwkSKey ? { devAddr, appSKey, nwkSKey } : null,
  };
}

/** Whether the device on the link is the device a page stands for (decision D495): by the
 * DevEUI when both sides have one, else by the Bluetooth address when Protect knows one, else
 * null, not to be told. The picker of a Mac or an iPhone can call every device "Zephyr", so a
 * person can pick the neighbour; what is read from it must not land under this device. */
export function sameDevice(
  expected: { euis: readonly string[]; address: string | null },
  connected: { eui: string | null; address: string | null },
): boolean | null {
  const euis = expected.euis.map((e) => e.trim().toUpperCase()).filter((e) => e !== "");
  if (connected.eui && euis.length > 0) return euis.includes(connected.eui.toUpperCase());
  if (connected.address && expected.address) return connected.address.toUpperCase() === expected.address.toUpperCase();
  return null;
}

/** Flash status data (research 3.12): used percentage and stored message count. */
export function decodeFlashStatus(data: Uint8Array): { usedPercent: number; messages: number } {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { usedPercent: data[0], messages: view.getUint32(1, true) };
}

/** A frame as the device sent it: the port byte first. */
export interface Frame { port: number; msgId: number; length: number; data: Uint8Array; raw: Uint8Array; at: Date }

export function parseFrame(raw: Uint8Array, at = new Date()): Frame {
  return { port: raw[0], msgId: raw[1] ?? 0, length: raw[2] ?? 0, data: raw.slice(3, 3 + (raw[2] ?? 0)), raw, at };
}

export function isConfirmation(frame: Frame, cmdId: number): boolean {
  return frame.port === PORT.messages && frame.msgId === MSG.cmdConfirm && frame.data[0] === cmdId;
}

/** What the protocol needs from a link: write a frame, receive frames. */
export interface Transport {
  write(frame: Uint8Array): Promise<void>;
  onFrame(listener: (raw: Uint8Array) => void): () => void;
  onDisconnect?(listener: () => void): () => void;
  disconnect(): Promise<void>;
  name: string;
}

export class TimeoutError extends Error {}

export interface FlashDownload { frames: Uint8Array[]; confirmed: boolean; status: number | null }
/** A read of all settings: the bytes by catalogue id, whether the device confirmed the end of
 * the report, the firmware the session's status named, and when. */
export interface SettingsRead { values: Map<number, Uint8Array>; complete: boolean; firmware: string | null; at: Date }

/** The protocol on top of a transport: requests with matching answers, collectors for streams. */
export class OpenCollarSession {
  readonly received: Frame[] = [];
  /** Whether the device's settings come as `[family][id][len][value]`: set from the firmware
   * the status message names (`requestStatus`), the newest until one was read. */
  families = true;
  /** The firmware the last status of this session named; none until one was read. */
  firmwareVersion: string | null = null;
  /** The device's own Bluetooth address, the six bytes of `msg_mac_id` as they came; none
   * until the device answered, and none again once the link is gone (decision D494). */
  bleAddress: Uint8Array | null = null;
  private addressRequests = 0;
  private readonly addressListeners = new Set<(address: Uint8Array | null) => void>();
  private readonly listeners = new Set<(frame: Frame) => void>();
  private readonly unsubscribe: () => void;
  private readonly unsubscribeDisconnect: (() => void) | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly transport: Transport) {
    this.unsubscribe = transport.onFrame((raw) => {
      if (raw.length === 0) return;
      const frame = parseFrame(raw);
      this.received.push(frame);
      this.noteAddress(frame);
      for (const listener of this.listeners) listener(frame);
    });
    this.unsubscribeDisconnect = transport.onDisconnect?.(() => this.forgetAddress());
  }

  /** The address in the written form, or null. */
  get address(): string | null {
    return this.bleAddress ? formatBleAddress(this.bleAddress) : null;
  }

  /** Called with the address when the device answers and with null when the link ends. */
  onAddress(listener: (address: Uint8Array | null) => void): () => void {
    this.addressListeners.add(listener);
    return () => this.addressListeners.delete(listener);
  }

  /** The address once it is known, or null when it does not come within `timeoutMs`. */
  whenAddress(timeoutMs = 1500): Promise<Uint8Array | null> {
    if (this.bleAddress) return Promise.resolve(this.bleAddress);
    return new Promise((resolve) => {
      const stop = this.onAddress((address) => { clearTimeout(timer); stop(); resolve(address); });
      const timer = setTimeout(() => { stop(); resolve(null); }, timeoutMs);
    });
  }

  /** Web Bluetooth never gives a page the device's address, so the device is asked: every
   * status message without a known address sends `cmd_get_mac` (`20 b7 00`), at most
   * `ADDRESS_REQUESTS_MAX` times a connection, and the answer `msg_mac_id` (`1f fd 06` and six
   * bytes) is kept. A status only comes from a device that is not PIN locked. */
  private noteAddress(frame: Frame): void {
    if (frame.port === PORT.messages && frame.msgId === MSG.macId && frame.data.length === 6) {
      this.bleAddress = frame.data;
      for (const listener of this.addressListeners) listener(frame.data);
      return;
    }
    if (frame.port !== PORT.status || frame.msgId !== MSG.status || frame.data.length < 14) return;
    if (this.bleAddress || this.addressRequests >= ADDRESS_REQUESTS_MAX) return;
    if (!answersAddress(decodeStatus(frame.data).firmwareVersion)) return;
    this.addressRequests += 1;
    // a write that fails here is the link's failure, which the caller's own request reports
    this.write(commandFrame(CMD.getMac)).catch(() => undefined);
  }

  private forgetAddress(): void {
    const known = this.bleAddress !== null;
    this.bleAddress = null;
    this.addressRequests = 0;
    if (known) for (const listener of this.addressListeners) listener(null);
  }

  get name(): string {
    return this.transport.name;
  }

  /** Every frame received since the last call; the page syncs them to the backend. */
  takeReceived(): Frame[] {
    return this.received.splice(0, this.received.length);
  }

  subscribe(listener: (frame: Frame) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async write(frame: Uint8Array): Promise<void> {
    const next = this.queue.then(() => this.transport.write(frame));
    this.queue = next.catch(() => undefined);
    await next;
  }

  /** Write a frame and resolve with the first frame the matcher accepts, or reject on timeout. */
  async request(frame: Uint8Array, matcher: (frame: Frame) => boolean, timeoutMs = 8000): Promise<Frame> {
    return new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => { stop(); reject(new TimeoutError(`no answer within ${timeoutMs} ms`)); }, timeoutMs);
      const stop = this.subscribe((received) => {
        if (matcher(received)) { clearTimeout(timer); stop(); resolve(received); }
      });
      this.write(frame).catch((error: unknown) => { clearTimeout(timer); stop(); reject(error instanceof Error ? error : new Error(String(error))); });
    });
  }

  async requestStatus(): Promise<StatusMessage> {
    const frame = await this.request(commandFrame(CMD.sendStatus), (f) => f.port === PORT.status && f.msgId === MSG.status);
    const status = decodeStatus(frame.data);
    this.families = usesFamilies(status.firmwareVersion);
    this.firmwareVersion = status.firmwareVersion ?? null;
    return status;
  }

  async requestFlashStatus(): Promise<{ usedPercent: number; messages: number }> {
    const frame = await this.request(commandFrame(CMD.getFlashStatus), (f) => f.port === PORT.flashStatus && f.msgId === MSG.flashStatus);
    return decodeFlashStatus(frame.data);
  }

  async requestTimestamp(): Promise<Date> {
    const frame = await this.request(commandFrame(CMD.sendTimestamp), (f) => f.port === PORT.timestamp && f.msgId === MSG.timestamp);
    const seconds = new DataView(frame.data.buffer, frame.data.byteOffset).getUint32(0, true);
    return new Date(seconds * 1000);
  }

  /** All settings: the device answers with several port 3 frames and a confirmation (research
   * 3.3), read in the format of the firmware the status named (`families`); the keys are the
   * catalogue's ids of that generation. */
  async requestSettings(timeoutMs = 10000): Promise<Map<number, Uint8Array>> {
    return (await this.readSettings(timeoutMs)).values;
  }

  /** All settings with whether the device confirmed the end of its report: only a whole read
   * is kept as a snapshot of the device's settings (decision D428). */
  async readSettings(timeoutMs = 10000): Promise<SettingsRead> {
    const values = new Map<number, Uint8Array>();
    const confirmation = await this.collect(commandFrame(CMD.sendAllSettings), (f) => {
      if (f.port === PORT.settings) for (const item of parseTlv(f.raw.slice(1), this.families)) values.set(item.id, item.value);
      return isConfirmation(f, CMD.sendAllSettings);
    }, timeoutMs, 1500);
    return { values, complete: confirmation !== null, firmware: this.firmwareVersion, at: new Date() };
  }

  /** Write one setting; a confirmation is optional, so a quiet second counts as accepted. */
  async writeSetting(setting: CatalogSetting, value: unknown): Promise<boolean | null> {
    const frame = settingFrame(setting, encodeSettingValue(setting.type, setting.length, value));
    try {
      const confirm = await this.request(frame, (f) => f.port === PORT.messages && f.msgId === MSG.cmdConfirm, 1000);
      return confirm.data[1] === 1;
    } catch (error) {
      if (error instanceof TimeoutError) return null;
      throw error;
    }
  }

  async sendCommand(cmdId: number, argument = new Uint8Array(0), timeoutMs = 5000): Promise<{ confirmed: boolean | null; status: number | null }> {
    try {
      const confirm = await this.request(commandFrame(cmdId, argument), (f) => isConfirmation(f, cmdId), timeoutMs);
      return { confirmed: confirm.data[1] === 1, status: confirm.data[1] };
    } catch (error) {
      if (error instanceof TimeoutError) return { confirmed: null, status: null };
      throw error;
    }
  }

  /** Stream the flash log (`cmd_flash_get_all`, port 0 = every port) until the confirmation;
   * an idle gap longer than `idleMs` ends the download without confirmation. */
  async downloadLogs(port = 0, onProgress?: (frames: number, bytes: number) => void, idleMs = 15000): Promise<FlashDownload> {
    const frames: Uint8Array[] = [];
    let bytes = 0;
    const result = await this.collect(commandFrame(CMD.flashGetAll, new Uint8Array([port])), (f) => {
      if (f.port === PORT.flashLog) { frames.push(f.raw); bytes += f.raw.length; onProgress?.(frames.length, bytes); return false; }
      return isConfirmation(f, CMD.flashGetAll);
    }, 24 * 3600 * 1000, idleMs);
    return { frames, confirmed: result !== null, status: result?.data[1] ?? null };
  }

  async eraseLogs(): Promise<boolean> {
    const confirm = await this.request(commandFrame(CMD.flashClear), (f) => isConfirmation(f, CMD.flashClear), 20000);
    return confirm.data[1] === 1;
  }

  /** Write any frame the backend encoded (a command over the WebBLE route, decision D79) and
   * wait briefly for a confirmation on port 31. */
  async writeEncoded(frame: Uint8Array, timeoutMs = 3000): Promise<Frame | null> {
    const cmdId = frame[0] === PORT.commands ? frame[1] : null;
    try {
      return await this.request(frame, (f) => (cmdId === null ? f.port === PORT.messages && f.msgId === MSG.cmdConfirm : isConfirmation(f, cmdId)), timeoutMs);
    } catch (error) {
      if (error instanceof TimeoutError) return null;
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.unsubscribe();
    this.unsubscribeDisconnect?.();
    this.forgetAddress();
    await this.transport.disconnect();
  }

  /** Write, then feed every frame to `step` until it returns true (done) or the link stays idle. */
  private collect(frame: Uint8Array, step: (frame: Frame) => boolean, timeoutMs: number, idleMs: number): Promise<Frame | null> {
    return new Promise<Frame | null>((resolve, reject) => {
      let idle: ReturnType<typeof setTimeout> | null = null;
      const total = setTimeout(() => finish(null), timeoutMs);
      const armIdle = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => finish(null), idleMs); };
      const stop = this.subscribe((received) => {
        armIdle();
        if (step(received)) finish(received);
      });
      const finish = (value: Frame | null) => { clearTimeout(total); if (idle) clearTimeout(idle); stop(); resolve(value); };
      armIdle();
      this.write(frame).catch((error: unknown) => { finish(null); reject(error instanceof Error ? error : new Error(String(error))); });
    });
  }
}

// Web Bluetooth. The DOM lib does not type it; the subset used here is declared structurally.

interface GattCharacteristicLike {
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValue(value: BufferSource): Promise<void>;
  startNotifications(): Promise<unknown>;
  addEventListener(type: "characteristicvaluechanged", listener: (event: { target: { value?: DataView } }) => void): void;
}
interface GattServiceLike { getCharacteristic(uuid: string): Promise<GattCharacteristicLike> }
interface GattServerLike { connect(): Promise<GattServerLike>; disconnect(): void; getPrimaryService(uuid: string): Promise<GattServiceLike>; connected: boolean }
interface BluetoothDeviceLike { name?: string; id: string; gatt?: GattServerLike; addEventListener(type: "gattserverdisconnected", listener: () => void): void }
interface BluetoothLike { requestDevice(options: unknown): Promise<BluetoothDeviceLike> }

export function webBluetoothAvailable(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator && window.isSecureContext;
}

/** Let the person pick a device (chooser filtered on the Smart Parks manufacturer id or the
 * UART service), connect and wire the characteristics. */
export async function connectWebBluetooth(namePrefix?: string): Promise<Transport> {
  const bluetooth = (navigator as unknown as { bluetooth?: BluetoothLike }).bluetooth;
  if (!bluetooth) throw new Error("Web Bluetooth is not available in this browser; use Chrome or Edge over HTTPS.");
  const filters: unknown[] = [{ manufacturerData: [{ companyIdentifier: MANUFACTURER_ID }] }, { services: [NUS_SERVICE] }];
  if (namePrefix) filters.push({ namePrefix });
  const device = await bluetooth.requestDevice({ filters, optionalServices: [NUS_SERVICE] });
  if (!device.gatt) throw new Error("The chosen device has no GATT server.");
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService(NUS_SERVICE);
  const tx = await service.getCharacteristic(NUS_TX);
  const rx = await service.getCharacteristic(NUS_RX);
  const frameListeners = new Set<(raw: Uint8Array) => void>();
  const disconnectListeners = new Set<() => void>();
  tx.addEventListener("characteristicvaluechanged", (event) => {
    const value = event.target.value;
    if (!value) return;
    const raw = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    for (const listener of frameListeners) listener(raw);
  });
  await tx.startNotifications();
  device.addEventListener("gattserverdisconnected", () => { for (const listener of disconnectListeners) listener(); });
  return {
    name: device.name ?? device.id,
    async write(frame) {
      const buffer = frame.slice().buffer as ArrayBuffer;
      if (rx.writeValueWithResponse) await rx.writeValueWithResponse(buffer);
      else if (rx.writeValueWithoutResponse) await rx.writeValueWithoutResponse(buffer);
      else await rx.writeValue(buffer);
    },
    onFrame(listener) { frameListeners.add(listener); return () => frameListeners.delete(listener); },
    onDisconnect(listener) { disconnectListeners.add(listener); return () => disconnectListeners.delete(listener); },
    async disconnect() { if (server.connected) server.disconnect(); },
  };
}
