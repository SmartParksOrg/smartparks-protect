/** The statuses a device and an entity can have, in the order a person meets them, marked
 * for the catalogues (the extractor reads `t(` alone). */
import { t } from "@/lib/i18nMark";

export const DEVICE_STATUSES = [
  t("active"),
  t("inventory"),
  t("repair"),
  t("retired"),
];

export const ENTITY_STATUSES = [t("active"), t("inactive"), t("archived")];
