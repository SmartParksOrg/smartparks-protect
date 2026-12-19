import { describe, expect, it, vi } from "vitest";

import { CMD, fromHex, OpenCollarSession, type Transport } from "@/lib/opencollar-ble";
import { handOverWebBle, HANDOVER_WAIT_MS, takeWebBleHandover, useWebBleStore, webBleSession, type WebBleLink } from "@/stores/webble";

/** A link whose device answers a status and the address request, and that can be dropped. */
function link(): { transport: Transport; drop: () => void } {
  const frames = new Set<(raw: Uint8Array) => void>();
  const drops = new Set<() => void>();
  const transport: Transport = {
    name: "Zephyr",
    async write(frame) {
      queueMicrotask(() => {
        const answer = frame[1] === CMD.sendStatus ? "04f40e0400a00095007f7f721444550000" : frame[1] === CMD.getMac ? "1ffd063910052a3be5" : null;
        if (answer) for (const listener of frames) listener(fromHex(answer));
      });
    },
    onFrame(listener) { frames.add(listener); return () => frames.delete(listener); },
    onDisconnect(listener) { drops.add(listener); return () => drops.delete(listener); },
    async disconnect() { /* nothing to close */ },
  };
  return { transport, drop: () => { for (const listener of drops) listener(); } };
}

describe("the Web Bluetooth connection of a device (decisions D494 and D495)", () => {
  it("is nobody's until it is adopted, then carries the address the device gave", async () => {
    const session = new OpenCollarSession(link().transport);
    await session.requestStatus();
    await session.whenAddress(100);
    expect(useWebBleStore.getState().connections.a).toBeUndefined();
    expect(webBleSession("a")).toBeUndefined();
    useWebBleStore.getState().adopt("a", session);
    expect(useWebBleStore.getState().connections.a.address).toBe("E5:3B:2A:05:10:39");
    expect(webBleSession("a")).toBe(session);
    await useWebBleStore.getState().disconnect("a");
  });

  it("takes an address that comes after the adoption", async () => {
    const session = new OpenCollarSession(link().transport);
    useWebBleStore.getState().adopt("b", session);
    expect(useWebBleStore.getState().connections.b.address).toBeNull();
    await session.requestStatus();
    await session.whenAddress(100);
    expect(useWebBleStore.getState().connections.b.address).toBe("E5:3B:2A:05:10:39");
    await useWebBleStore.getState().disconnect("b");
  });

  it("clears the address with the connection on disconnect and when the link drops", async () => {
    const first = new OpenCollarSession(link().transport);
    useWebBleStore.getState().adopt("c", first);
    await first.requestStatus();
    await first.whenAddress(100);
    await useWebBleStore.getState().disconnect("c");
    expect(useWebBleStore.getState().connections.c).toBeUndefined();
    expect(first.address).toBeNull();

    const dropped = link();
    const second = new OpenCollarSession(dropped.transport);
    useWebBleStore.getState().adopt("d", second);
    await second.requestStatus();
    await second.whenAddress(100);
    dropped.drop();
    expect(useWebBleStore.getState().connections.d).toBeUndefined();
    expect(webBleSession("d")).toBeUndefined();
    expect(second.address).toBeNull();
  });
});

describe("a link passed on to the page of the device it belongs to (decision D496)", () => {
  const linkOf = (session: OpenCollarSession): WebBleLink => ({ session, status: null, flash: null, read: null, locked: null, unread: null });

  it("is taken once by that device's page and by no other", () => {
    const passed = linkOf(new OpenCollarSession(link().transport));
    handOverWebBle("e", passed);
    expect(takeWebBleHandover("f")).toBeNull();
    expect(takeWebBleHandover("e")).toBe(passed);
    expect(takeWebBleHandover("e")).toBeNull();
  });

  it("is closed when no page takes it", async () => {
    vi.useFakeTimers();
    try {
      const { transport } = link();
      const closed = vi.spyOn(transport, "disconnect");
      handOverWebBle("g", linkOf(new OpenCollarSession(transport)));
      await vi.advanceTimersByTimeAsync(HANDOVER_WAIT_MS + 1);
      expect(closed).toHaveBeenCalledOnce();
      expect(takeWebBleHandover("g")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("is left open once a page took it", async () => {
    vi.useFakeTimers();
    try {
      const { transport } = link();
      const closed = vi.spyOn(transport, "disconnect");
      handOverWebBle("h", linkOf(new OpenCollarSession(transport)));
      expect(takeWebBleHandover("h")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(HANDOVER_WAIT_MS + 1);
      expect(closed).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
