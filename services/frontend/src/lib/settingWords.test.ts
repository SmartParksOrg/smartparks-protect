import { describe, expect, it } from "vitest";

import type { DeviceSettings } from "@/api/types";
import { settingInWords, valueFromHex } from "@/lib/settingWords";

describe("a device's bytes as a value", () => {
  it("reads whole numbers least significant byte first", () => {
    expect(valueFromHex("uint32", "2c010000")).toBe(300);
    expect(valueFromHex("uint16", "1027")).toBe(10000);
    expect(valueFromHex("uint8", "ff")).toBe(255);
    expect(valueFromHex("int8", "ff")).toBe(-1);
  });

  it("reads a switch", () => {
    expect(valueFromHex("bool", "01")).toBe(true);
    expect(valueFromHex("bool", "00")).toBe(false);
  });

  it("leaves what it cannot read", () => {
    expect(valueFromHex("uint32", "2c01")).toBeNull();
    expect(valueFromHex("byte_array", "0102")).toBeNull();
    expect(valueFromHex("uint8", "zz")).toBeNull();
  });
});

describe("a setting in words", () => {
  const generic = {
    driver_key: "generic_json",
    items: [{ key: "report_interval", type: "uint32", unit: "s" }],
  } as unknown as DeviceSettings;

  it("gives the value its unit for a device without topics", () => {
    expect(settingInWords(generic, "report_interval", 7200)).toEqual({
      label: "report_interval",
      value: "2 h",
    });
    expect(settingInWords(generic, "report_interval", 90).value).toBe("90 s");
  });

  it("says nothing for a value that is not known", () => {
    expect(settingInWords(generic, "report_interval", null).value).toBeNull();
    expect(settingInWords(undefined, "x", undefined)).toEqual({
      label: "x",
      value: null,
    });
  });

  it("uses the settings app's name for an OpenCollar setting", () => {
    const opencollar = {
      driver_key: "opencollar",
      device_firmware: "8.2.0",
      families: true,
      ports: {},
      items: [],
    } as unknown as DeviceSettings;
    const words = settingInWords(opencollar, "ublox_send_interval", 300);
    expect(words.label).not.toBe("ublox_send_interval");
    expect(words.value).toBeTruthy();
  });
});
