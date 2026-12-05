import type { ActionAvailability } from "@/api/types";

/** The names an action offers for its `setting` parameter on this device (decision D455),
 * none when the person may not use the action or the device cannot take it now. */
export function settingNames(
  action: ActionAvailability | undefined,
): Set<string> {
  if (!action || !action.permitted || !action.available) return new Set();
  const properties = (action.parameters_schema.properties ?? {}) as Record<
    string,
    { oneOf?: Array<{ const: string }> }
  >;
  return new Set((properties.setting?.oneOf ?? []).map((c) => c.const));
}

/** Whether the command sheet offers the setting steps for a device: the person may ask for
 * or change at least one setting by name. */
export function offersSettings(actions: ActionAvailability[]): boolean {
  const find = (key: string) => actions.find((a) => a.key === key);
  return (
    settingNames(find("SET_SETTING")).size > 0 ||
    settingNames(find("REQUEST_SETTING")).size > 0
  );
}
