import { describe, expect, it } from "vitest";

import {
  entityInFocus,
  focusLayers,
  toggledFocus,
} from "@/components/map/focus";
import {
  DEFAULT_LAYERS,
  isDeviceShown,
  isGatewayVisible,
} from "@/components/map/layerChoices";

describe("focus on the live map", () => {
  const choices = {
    ...DEFAULT_LAYERS,
    shown_devices: ["d1", "d2"],
    hidden_gateways: ["g2"],
  };

  it("leaves the choices alone without a focus", () => {
    expect(focusLayers(choices, null, ["g1", "g2"])).toBe(choices);
    expect(entityInFocus(null, "e1")).toBe(true);
  });

  it("shows one entity and no device or gateway", () => {
    const focus = { kind: "entity" as const, id: "e1" };
    const shown = focusLayers(choices, focus, ["g1", "g2"]);
    expect(entityInFocus(focus, "e1")).toBe(true);
    expect(entityInFocus(focus, "e2")).toBe(false);
    expect(isDeviceShown("d1", shown)).toBe(false);
    expect(isGatewayVisible("g1", shown)).toBe(false);
  });

  it("shows one device, also one the choices had off", () => {
    const focus = { kind: "device" as const, id: "d3" };
    const shown = focusLayers(choices, focus, []);
    expect(isDeviceShown("d3", shown)).toBe(true);
    expect(isDeviceShown("d1", shown)).toBe(false);
    expect(entityInFocus(focus, "e1")).toBe(false);
  });

  it("shows one gateway, also a hidden one of a layer that is off", () => {
    const focus = { kind: "gateway" as const, id: "g2" };
    const shown = focusLayers(
      { ...choices, gateways: false, offline_gateways: false },
      focus,
      ["g1", "g2"],
    );
    expect(isGatewayVisible("g2", shown, "offline")).toBe(true);
    expect(isGatewayVisible("g1", shown)).toBe(false);
  });

  it("changes nothing in the choices themselves", () => {
    focusLayers(choices, { kind: "device", id: "d3" }, ["g1"]);
    expect(choices.shown_devices).toEqual(["d1", "d2"]);
    expect(choices.hidden_gateways).toEqual(["g2"]);
  });

  it("toggles on for another object and off for the same", () => {
    const focus = toggledFocus(null, "entity", "e1");
    expect(focus).toEqual({ kind: "entity", id: "e1" });
    expect(toggledFocus(focus, "entity", "e1")).toBeNull();
    expect(toggledFocus(focus, "device", "d1")).toEqual({
      kind: "device",
      id: "d1",
    });
  });
});
