/**
 * Web Bluetooth sessions per device (architecture 25.4). The protocol session object is not
 * serialisable, so it lives in a module map; the store only carries what components render
 * (connected, name, last status). One session per device, in this tab.
 *
 * A link is opened first and adopted after (decision D495): `openWebBleSession` gives a session
 * no page can see yet, the card checks that the device on it is the page's device, and only
 * `adopt` makes it the device's connection. A session that is not adopted is closed by whoever
 * opened it.
 */
import { create } from "zustand";

import { connectWebBluetooth, formatBleAddress, OpenCollarSession, type SettingsRead, type StatusMessage } from "@/lib/opencollar-ble";

const sessions = new Map<string, OpenCollarSession>();

export interface WebBleConnection {
  name: string;
  /** The device's own Bluetooth address as written, once it answered (decision D494). */
  address: string | null;
  /** The six bytes of it as the device sent them, for the name they give. */
  addressBytes: Uint8Array | null;
  since: string;
  status: StatusMessage | null;
  flash: { usedPercent: number; messages: number } | null;
}

interface WebBleState {
  connections: Record<string, WebBleConnection>;
  adopt: (deviceId: string, session: OpenCollarSession) => void;
  disconnect: (deviceId: string) => Promise<void>;
  setStatus: (deviceId: string, status: StatusMessage | null) => void;
  setFlash: (deviceId: string, flash: WebBleConnection["flash"]) => void;
}

export const useWebBleStore = create<WebBleState>()((set, get) => ({
  connections: {},
  adopt(deviceId, session) {
    const transport = session.transport;
    sessions.set(deviceId, session);
    transport.onDisconnect?.(() => {
      sessions.delete(deviceId);
      set((state) => { const next = { ...state.connections }; delete next[deviceId]; return { connections: next }; });
    });
    set((state) => ({ connections: { ...state.connections, [deviceId]: { name: transport.name, address: session.address, addressBytes: session.bleAddress, since: new Date().toISOString(), status: null, flash: null } } }));
    session.onAddress((bytes) => {
      const current = get().connections[deviceId];
      if (current) set((state) => ({ connections: { ...state.connections, [deviceId]: { ...current, address: bytes ? formatBleAddress(bytes) : null, addressBytes: bytes } } }));
    });
  },
  async disconnect(deviceId) {
    const session = sessions.get(deviceId);
    sessions.delete(deviceId);
    set((state) => { const next = { ...state.connections }; delete next[deviceId]; return { connections: next }; });
    await session?.disconnect();
  },
  setStatus(deviceId, status) {
    const current = get().connections[deviceId];
    if (current) set((state) => ({ connections: { ...state.connections, [deviceId]: { ...current, status } } }));
  },
  setFlash(deviceId, flash) {
    const current = get().connections[deviceId];
    if (current) set((state) => ({ connections: { ...state.connections, [deviceId]: { ...current, flash } } }));
  },
}));

/** The browser's picker and a link to the chosen device, not yet any device's connection. */
export async function openWebBleSession(namePrefix?: string): Promise<OpenCollarSession> {
  return new OpenCollarSession(await connectWebBluetooth(namePrefix));
}

/** An open link with what was read on it before it was anybody's connection. */
export interface WebBleLink {
  session: OpenCollarSession;
  status: StatusMessage | null;
  flash: WebBleConnection["flash"];
  read: SettingsRead | null;
  /** Why no status came, and why no settings came, in the device's or the browser's words. */
  locked: string | null;
  unread: string | null;
}

const handovers = new Map<string, WebBleLink>();
/** How long a link waits for the page of its device before it is closed. */
export const HANDOVER_WAIT_MS = 15000;

/** A link that turned out to be another device of the project, passed on to that device's page
 * (decision D496): the person picked it once and does not pick again among the "Zephyr"
 * entries. The card of that device takes it on mount; a link nobody takes is closed. */
export function handOverWebBle(deviceId: string, link: WebBleLink): void {
  handovers.set(deviceId, link);
  setTimeout(() => {
    if (handovers.get(deviceId) !== link) return;
    handovers.delete(deviceId);
    void link.session.disconnect().catch(() => undefined);
  }, HANDOVER_WAIT_MS);
}

export function takeWebBleHandover(deviceId: string): WebBleLink | null {
  const link = handovers.get(deviceId) ?? null;
  handovers.delete(deviceId);
  return link;
}

export function webBleSession(deviceId: string): OpenCollarSession | undefined {
  return sessions.get(deviceId);
}
