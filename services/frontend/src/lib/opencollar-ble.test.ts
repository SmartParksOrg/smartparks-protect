import { describe, expect, it } from "vitest";

import {
  ADDRESS_REQUESTS_MAX,
  answersAddress,
  CMD,
  commandFrame,
  connectedName,
  defaultNameFromAddress,
  formatBleAddress,
  sameDevice,
  showBleAddress,
  decodeSettingValue,
  decodeStatus,
  encodeSettingValue,
  fromHex,
  hex,
  isConfirmation,
  OpenCollarSession,
  parseFrame,
  parseTlv,
  PORT,
  readIdentity,
  settingAddress,
  settingFrame,
  toBase64,
  usesFamilies,
  type Catalog,
  type Transport,
} from "@/lib/opencollar-ble";

/** A device that answers from a script: frames to emit per written command id. */
function fakeTransport(script: (frame: Uint8Array, emit: (raw: Uint8Array) => void) => void): Transport & { written: Uint8Array[] } {
  const listeners = new Set<(raw: Uint8Array) => void>();
  const written: Uint8Array[] = [];
  return {
    name: "SP05-test",
    written,
    async write(frame) {
      written.push(frame);
      queueMicrotask(() => script(frame, (raw) => { for (const l of listeners) l(raw); }));
    },
    onFrame(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async disconnect() { /* nothing to close */ },
  };
}

describe("OpenCollar BLE framing", () => {
  it("builds command and setting frames with the port in front (research 4.1, 4.2, 4.5)", () => {
    expect(hex(commandFrame(CMD.sendStatus))).toBe("20a400");
    expect(hex(commandFrame(CMD.flashGetAll, new Uint8Array([0])))).toBe("20bb0100");
    // the wiki example: set ublox_send_interval to 3600 s is `02 04 10 0E 00 00`, over BLE with port 3 first
    expect(hex(settingFrame(0x02, encodeSettingValue("uint32", 4, 3600)))).toBe("030204100e0000");
    expect(hex(settingFrame(0x3f, encodeSettingValue("bool", 1, true)))).toBe("033f0101");
  });

  it("addresses a setting of the firmware 8 catalogue by family and id (decision D346)", () => {
    // ublox_send_interval is family 6, id 0 there; the same 3600 s becomes `06 00 04 10 0E 00 00`
    const interval = { id: 0x0600, family: 6, wire_id: 0 };
    expect(settingAddress(interval)).toEqual([6, 0]);
    expect(hex(settingFrame(interval, encodeSettingValue("uint32", 4, 3600)))).toBe("030600" + "04100e0000");
    expect(settingAddress({ id: 0x3f })).toEqual([0x3f]);
    expect(usesFamilies("7.3")).toBe(false);
    expect(usesFamilies("6.15")).toBe(false);
    expect(usesFamilies("7.4")).toBe(true);
    expect(usesFamilies("8.1")).toBe(true);
    expect(usesFamilies(null)).toBe(true); // unknown is the newest, as the server reads it
  });

  it("encodes and decodes every setting type little-endian", () => {
    expect(hex(encodeSettingValue("int32", 4, -1))).toBe("ffffffff");
    expect(decodeSettingValue("int32", fromHex("ffffffff"))).toBe(-1);
    expect(decodeSettingValue("uint16", fromHex("0e10"))).toBe(4110);
    expect(hex(encodeSettingValue("uint16", 2, 4110))).toBe("0e10");
    expect(decodeSettingValue("byte_array", encodeSettingValue("byte_array", 4, "260bf6ef"))).toBe("260bf6ef");
    expect(decodeSettingValue("string", encodeSettingValue("string", 8, "SP05"))).toBe("SP05");
    expect(decodeSettingValue("bool", encodeSettingValue("bool", 1, false))).toBe(false);
    expect(() => encodeSettingValue("byte_array", 4, "26")).toThrow();
    expect(() => encodeSettingValue("uint8", 1, "x")).toThrow();
  });

  it("decodes the wiki status example (research 3.4)", () => {
    const status = decodeStatus(fromHex("0400a00095007f7f721444550000"));
    expect(status.batteryMv).toBe(4100);
    expect(status.chargingMv).toBe(0);
    expect(status.temperatureC).toBeCloseTo(16.86, 1);
    expect(status.acceleration.z).toBeCloseTo(-10.59, 1);
    expect(status.firmwareVersion).toBe("4.4");
    expect(status.hardwareVersion).toBe("1.4");
    expect(status.hardwareType).toBe(5);
    expect(status.firmwareType).toBe(5);
    expect(status.resetReason.software).toBe(true);
    expect(Object.values(status.errors).some(Boolean)).toBe(false);
  });

  it("parses TLV lists and confirmation frames", () => {
    expect(parseTlv(fromHex("020410 0e0000 3f0101".replace(/ /g, "")))).toEqual([
      { id: 2, value: fromHex("100e0000") },
      { id: 0x3f, value: fromHex("01") },
    ]);
    // firmware 8: a family byte in front, the id reported as the address family << 8 | id
    expect(parseTlv(fromHex("060004 100e0000 02030101".replace(/ /g, "")), true)).toEqual([
      { id: 0x0600, value: fromHex("100e0000") },
      { id: 0x0203, value: fromHex("01") },
    ]);
    const confirm = parseFrame(fromHex("1ff302bb01"));
    expect(confirm.port).toBe(PORT.messages);
    expect(isConfirmation(confirm, CMD.flashGetAll)).toBe(true);
    expect(isConfirmation(confirm, CMD.flashClear)).toBe(false);
    expect(toBase64(fromHex("1d0d930e"))).toBe("HQ2TDg==");
  });
});

describe("OpenCollar BLE session", () => {
  it("answers a status request and keeps every received frame for the sync", async () => {
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex("04f40e0400a00095007f7f721444550000"));
    });
    const session = new OpenCollarSession(transport);
    const status = await session.requestStatus();
    expect(status.firmwareVersion).toBe("4.4");
    const frames = session.takeReceived();
    expect(frames).toHaveLength(1);
    expect(hex(frames[0].raw)).toBe("04f40e0400a00095007f7f721444550000");
    expect(session.takeReceived()).toHaveLength(0);
  });

  it("collects flash log frames until the confirmation", async () => {
    const record = "0d930e3c636865fca10d1f7d160e030c0043636865";
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.flashGetAll) {
        emit(fromHex("1d" + record));
        emit(fromHex("1d" + record));
        emit(fromHex("1ff302bb01"));
      }
    });
    const session = new OpenCollarSession(transport);
    const progress: number[] = [];
    const download = await session.downloadLogs(0, (n) => progress.push(n));
    expect(download.confirmed).toBe(true);
    expect(download.status).toBe(1);
    expect(download.frames).toHaveLength(2);
    expect(progress).toEqual([1, 2]);
    expect(hex(transport.written[0])).toBe("20bb0100");
  });

  it("ends a download on an idle link without confirmation", async () => {
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.flashGetAll) emit(fromHex("1d0d930e3c636865fca10d1f7d160e030c0043636865"));
    });
    const session = new OpenCollarSession(transport);
    const download = await session.downloadLogs(0, undefined, 30);
    expect(download.confirmed).toBe(false);
    expect(download.frames).toHaveLength(1);
  });

  it("reads all settings from several port 3 frames closed by a confirmation", async () => {
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendAllSettings) {
        emit(fromHex("03" + "0204100e0000"));
        emit(fromHex("03" + "3f0101" + "000105"));
        emit(fromHex("1ff302a701"));
      }
    });
    const session = new OpenCollarSession(transport);
    session.families = false; // a firmware 7 device, as its status would have said
    const settings = await session.requestSettings();
    expect(settings.size).toBe(3);
    expect(decodeSettingValue("uint32", settings.get(2)!)).toBe(3600);
    expect(decodeSettingValue("uint8", settings.get(0)!)).toBe(5);
  });

  it("reads a firmware 8 device's settings by family and id once its status named the firmware", async () => {
    const transport = fakeTransport((frame, emit) => {
      // the wiki status example with the firmware byte at 8.1 and the type byte RangerEdge
      if (frame[1] === CMD.sendStatus) emit(fromHex("04f40e" + "00 00 88 00 80 05 80 80 ff 12 81 05 00 00".replace(/ /g, "")));
      if (frame[1] === CMD.sendAllSettings) {
        emit(fromHex("03" + "0600" + "04" + "100e0000"));
        emit(fromHex("03" + "0505" + "08" + "0016c001f0abcdef" + "0206" + "08" + "5350303531380000"));
        emit(fromHex("1ff302a701"));
      }
    });
    const session = new OpenCollarSession(transport);
    expect(session.families).toBe(true);
    const status = await session.requestStatus();
    expect(status.firmwareVersion).toBe("8.1");
    expect(session.families).toBe(true);
    const settings = await session.requestSettings();
    expect(settings.size).toBe(3);
    expect(decodeSettingValue("uint32", settings.get(0x0600)!)).toBe(3600);
    expect(hex(settings.get(0x0505)!)).toBe("0016c001f0abcdef");
    expect(decodeSettingValue("string", settings.get(0x0206)!)).toBe("SP0518");
  });

  it("drops back to the one-byte ids when the status names firmware 7", async () => {
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex("04f40e" + "0400a00095007f7f721444550000"));
      if (frame[1] === CMD.sendAllSettings) {
        emit(fromHex("03" + "0204100e0000"));
        emit(fromHex("1ff302a701"));
      }
    });
    const session = new OpenCollarSession(transport);
    const status = await session.requestStatus();
    expect(status.firmwareVersion).toBe("4.4");
    expect(session.families).toBe(false);
    const settings = await session.requestSettings();
    expect(decodeSettingValue("uint32", settings.get(2)!)).toBe(3600);
  });

  it("treats a silent setting write as accepted without confirmation", async () => {
    const transport = fakeTransport(() => undefined);
    const session = new OpenCollarSession(transport);
    const result = await session.writeSetting({ id: 2, name: "ublox_send_interval", length: 4, type: "uint32", default: 0, min: 0, max: 172800 }, 60);
    expect(result).toBeNull();
    expect(hex(transport.written[0])).toBe("0302043c000000");
  });
});

describe("a device's identity read over Bluetooth (phase 42)", () => {
  // the firmware 8 catalogue's addresses (decision D346): family << 8 | id
  const catalog: Catalog = {
    firmware: "8.1.0",
    families: true,
    settings: [
      { id: 0x0505, family: 5, wire_id: 5, name: "device_eui", length: 8, type: "byte_array", default: "0000000000000000", min: null, max: null },
      { id: 0x0206, family: 2, wire_id: 6, name: "device_name", length: 8, type: "string", default: "", min: null, max: null },
      { id: 0x050e, family: 5, wire_id: 14, name: "lp0_app_key", length: 16, type: "byte_array", default: "", min: null, max: null },
      { id: 0x050f, family: 5, wire_id: 15, name: "lp0_network_key", length: 16, type: "byte_array", default: "", min: null, max: null },
      { id: 0x0510, family: 5, wire_id: 16, name: "lp0_dev_addr", length: 4, type: "byte_array", default: "", min: null, max: null },
    ],
    commands: [],
  };
  // the wiki status example (research 3.4) with the type byte set to RangerEdge hardware
  const status = decodeStatus(fromHex("00 00 88 00 80 05 80 80 ff 12 81 05 00 00".replace(/ /g, "")));

  it("takes the EUI, the name, the hardware and the LP0 credentials from the settings and the status", () => {
    const values = new Map<number, Uint8Array>([
      [0x0505, fromHex("0016c001f0abcdef")],
      [0x0206, new TextEncoder().encode("SP0518\0\0")],
      [0x050e, fromHex("2b7e151628aed2a6abf7158809cf4f3c")],
      [0x050f, fromHex("000102030405060708090a0b0c0d0e0f")],
      [0x0510, fromHex("26010203")],
    ]);
    const identity = readIdentity(catalog, values, status, "SP05-adv");
    expect(identity.name).toBe("SP0518");
    expect(identity.eui).toBe("0016C001F0ABCDEF");
    expect(identity.hardwareType).toBe(5);
    expect(identity.hardwareKey).toBe("rangeredge");
    expect(identity.firmwareVersion).toBe("8.1");
    expect(identity.lp0).toEqual({ devAddr: "26010203", appSKey: "2B7E151628AED2A6ABF7158809CF4F3C", nwkSKey: "000102030405060708090A0B0C0D0E0F" });
  });

  it("counts an all-zero EUI or key as not set and falls back to the advertised name", () => {
    const values = new Map<number, Uint8Array>([
      [0x0505, fromHex("0000000000000000")],
      [0x050e, fromHex("2b7e151628aed2a6abf7158809cf4f3c")],
      [0x050f, fromHex("00000000000000000000000000000000")],
      [0x0510, fromHex("26010203")],
    ]);
    const identity = readIdentity(catalog, values, null, "SP05-adv");
    expect(identity.name).toBe("SP05-adv");
    expect(identity.eui).toBeNull();
    expect(identity.lp0).toBeNull();
    expect(identity.hardwareKey).toBeNull();
  });
});

describe("a connected device's own Bluetooth address (decisions D494 and D495)", () => {
  // msg_mac_id on port 31: 1f fd 06 and the six bytes, least significant first
  const REPLY = "1ffd063910052a3be5";
  // the wiki status example (research 3.4), firmware 4.4
  const STATUS = "04f40e0400a00095007f7f721444550000";
  // the same with the firmware byte at 5.0, the driver-update firmware
  const STATUS_V5 = "04f40e0400a00095007f7f721450550000";
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const asked = (written: Uint8Array[]) => written.filter((f) => f[1] === CMD.getMac);

  it("writes the address the other way round from how the device sends it", () => {
    expect(formatBleAddress(fromHex("3910052a3be5"))).toBe("E5:3B:2A:05:10:39");
    expect(showBleAddress("e5:3b:2a:05:10:39")).toBe("E5:3B:2A:05:10:39");
    expect(() => formatBleAddress(fromHex("3910052a3b"))).toThrow();
  });

  it("makes the default name from the last three bytes as written, in lower case", () => {
    expect(defaultNameFromAddress(fromHex("3910052a3be5"))).toBe("SP051039");
    expect(defaultNameFromAddress(fromHex("ab0cfe2a3be5"))).toBe("SPfe0cab");
  });

  it("names a device by its own setting, else by its address when the setting is empty, else as the browser does", () => {
    const bytes = fromHex("3910052a3be5");
    expect(connectedName("Bull 7", bytes, "Zephyr")).toBe("Bull 7");
    expect(connectedName("", bytes, "Zephyr")).toBe("SP051039");
    // the settings were not read: the device may have a name of its own, so the browser's stands
    expect(connectedName(null, bytes, "Zephyr")).toBe("Zephyr");
    expect(connectedName("", null, "Zephyr")).toBe("Zephyr");
  });

  it("asks once, with the first status message, and keeps the answer", async () => {
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex(STATUS));
      if (frame[1] === CMD.getMac) emit(fromHex(REPLY));
    });
    const session = new OpenCollarSession(transport);
    const heard: Array<string | null> = [];
    session.onAddress((bytes) => heard.push(bytes ? formatBleAddress(bytes) : null));
    await session.requestStatus();
    expect(await session.whenAddress(100)).not.toBeNull();
    expect(session.address).toBe("E5:3B:2A:05:10:39");
    expect(hex(asked(transport.written)[0])).toBe("20b700");
    await session.requestStatus();
    await tick();
    expect(asked(transport.written)).toHaveLength(1);
    expect(heard).toEqual(["E5:3B:2A:05:10:39"]);
    // the answer is a frame like any other: the sync takes it to the server
    expect(session.takeReceived().map((f) => hex(f.raw))).toContain(REPLY);
  });

  it("asks again with a later status while no answer came, three times at most", async () => {
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex(STATUS));
    });
    const session = new OpenCollarSession(transport);
    for (let i = 0; i < ADDRESS_REQUESTS_MAX + 2; i++) await session.requestStatus();
    await tick();
    expect(asked(transport.written)).toHaveLength(ADDRESS_REQUESTS_MAX);
    expect(session.address).toBeNull();
    expect(await session.whenAddress(10)).toBeNull();
  });

  it("does not ask the driver-update firmware", async () => {
    expect(answersAddress("5.0")).toBe(false);
    expect(answersAddress("4.4")).toBe(true);
    expect(answersAddress("8.2")).toBe(true);
    expect(answersAddress(null)).toBe(true);
    const transport = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex(STATUS_V5));
    });
    const session = new OpenCollarSession(transport);
    expect((await session.requestStatus()).firmwareVersion).toBe("5.0");
    await tick();
    expect(asked(transport.written)).toHaveLength(0);
  });

  it("forgets the address on disconnect and when the link drops", async () => {
    let drop: () => void = () => undefined;
    const base = fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex(STATUS));
      if (frame[1] === CMD.getMac) emit(fromHex(REPLY));
    });
    const transport = Object.assign(base, {
      onDisconnect(listener: () => void) { drop = listener; return () => undefined; },
    });
    const session = new OpenCollarSession(transport);
    const heard: Array<Uint8Array | null> = [];
    session.onAddress((bytes) => heard.push(bytes));
    await session.requestStatus();
    await session.whenAddress(100);
    drop();
    expect(session.address).toBeNull();
    expect(heard.at(-1)).toBeNull();

    const second = new OpenCollarSession(fakeTransport((frame, emit) => {
      if (frame[1] === CMD.sendStatus) emit(fromHex(STATUS));
      if (frame[1] === CMD.getMac) emit(fromHex(REPLY));
    }));
    await second.requestStatus();
    await second.whenAddress(100);
    await second.disconnect();
    expect(second.address).toBeNull();
  });

  it("uses the address for the name of a device read for Add device", () => {
    const catalog: Catalog = {
      settings: [{ id: 0x0206, family: 2, wire_id: 6, name: "device_name", length: 8, type: "string", default: "", min: null, max: null }],
      commands: [],
    };
    const empty = new Map<number, Uint8Array>([[0x0206, new Uint8Array(8)]]);
    expect(readIdentity(catalog, empty, null, "Zephyr", fromHex("3910052a3be5")).name).toBe("SP051039");
    expect(readIdentity(catalog, empty, null, "Zephyr").name).toBe("Zephyr");
  });

  it("tells the page's device from another one by the DevEUI, else by the address", () => {
    const page = { euis: ["0016c001f0000555"], address: "e5:3b:2a:05:10:39" };
    expect(sameDevice(page, { eui: "0016C001F0000555", address: null })).toBe(true);
    expect(sameDevice(page, { eui: "0016C001F0000561", address: "E5:3B:2A:05:10:39" })).toBe(false);
    expect(sameDevice(page, { eui: null, address: "E5:3B:2A:05:10:39" })).toBe(true);
    expect(sameDevice(page, { eui: null, address: "E5:3B:2A:05:10:40" })).toBe(false);
    // nothing to compare: not to be told, and the connection goes on as before
    expect(sameDevice(page, { eui: null, address: null })).toBeNull();
    expect(sameDevice({ euis: [], address: null }, { eui: "0016C001F0000561", address: "E5:3B:2A:05:10:39" })).toBeNull();
  });
});
