/** Whether what a person entered for a row can be a change (phase 53), by the row's input:
 * a number within the firmware's range, a hex value of the setting's length, four digits for
 * a PIN, a text that fits. */
import type { FieldEdit } from "@/lib/settingsPanels";

export type Entered = boolean | number | string | null;

export function validEntry(
  edit: FieldEdit,
  entered: Entered,
  min: number | null,
  max: number | null,
): boolean {
  if (entered === null) return false;
  switch (edit.input) {
    case "toggle":
      return typeof entered === "boolean";
    case "choice":
      return edit.options.some((o) => o.value === entered);
    case "select":
      return edit.options.some((o) => o.value === entered);
    case "text":
      return (
        typeof entered === "string" &&
        entered.length > 0 &&
        (edit.bytes === 0 ||
          new TextEncoder().encode(entered).length <= edit.bytes)
      );
    case "hex":
      return (
        typeof entered === "string" &&
        /^([0-9a-fA-F]{2})+$/.test(entered) &&
        (edit.bytes === 0 || entered.length === edit.bytes * 2)
      );
    case "pin":
      return typeof entered === "string" && /^\d{4}$/.test(entered);
    case "coordinate":
      return (
        typeof entered === "number" &&
        Number.isFinite(entered) &&
        Math.abs(entered) <= 180
      );
    case "ports":
      return typeof entered === "number" && Number.isInteger(entered);
    default: {
      if (typeof entered !== "number" || !Number.isFinite(entered))
        return false;
      // a byte of a longer value has its own range, not the setting's
      if (edit.writes(entered)[0]?.value !== entered)
        return entered >= 0 && entered <= 255 && Number.isInteger(entered);
      return (
        (min === null || entered >= min) && (max === null || entered <= max)
      );
    }
  }
}
