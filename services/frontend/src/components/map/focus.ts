import type { LayerChoices } from "@/components/map/layerChoices";

/**
 * Focus on the live map: one entity, device or gateway alone, the other entities, devices
 * and gateways off the map for as long as it is on. It lies over the layer choices and
 * changes none of them, so switching it off shows what was shown before; it is never stored.
 */
export interface MapFocus {
  kind: "entity" | "device" | "gateway";
  id: string;
}

export const sameFocus = (
  focus: MapFocus | null,
  kind: MapFocus["kind"],
  id: string,
): boolean => focus !== null && focus.kind === kind && focus.id === id;

/** The focus switched on for this object, or off when it was on for it. */
export const toggledFocus = (
  focus: MapFocus | null,
  kind: MapFocus["kind"],
  id: string,
): MapFocus | null => (sameFocus(focus, kind, id) ? null : { kind, id });

/** Whether an entity is on the map under a focus. */
export const entityInFocus = (
  focus: MapFocus | null,
  entityId: string,
): boolean => focus === null || sameFocus(focus, "entity", entityId);

/** The device and gateway layers as the map draws them under a focus: the one device or the
 * one gateway, whatever the choices hide, and nothing else of the two layers. */
export function focusLayers(
  choices: LayerChoices,
  focus: MapFocus | null,
  gatewayIds: string[],
): LayerChoices {
  if (focus === null) return choices;
  return {
    ...choices,
    shown_devices: focus.kind === "device" ? [focus.id] : [],
    gateways: focus.kind === "gateway",
    online_gateways: true,
    offline_gateways: true,
    hidden_gateways:
      focus.kind === "gateway"
        ? gatewayIds.filter((id) => id !== focus.id)
        : choices.hidden_gateways,
  };
}
