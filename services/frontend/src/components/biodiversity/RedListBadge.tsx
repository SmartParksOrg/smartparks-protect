import { useTranslation } from "react-i18next";

/** The IUCN categories that ask for attention, with their colour; the rest show no badge. */
const THREATENED: Record<string, string> = {
  NT: "bg-yellow-100 text-yellow-900",
  VU: "bg-amber-100 text-amber-900",
  EN: "bg-orange-100 text-orange-900",
  CR: "bg-red-100 text-red-900",
};

/** A species' IUCN red-list category as a small badge, when it is near threatened or worse. */
export function RedListBadge({ code }: { code: string | null }) {
  const { t } = useTranslation();
  if (!code || !THREATENED[code]) return null;
  const words: Record<string, string> = {
    NT: t("Near threatened"),
    VU: t("Vulnerable"),
    EN: t("Endangered"),
    CR: t("Critically endangered"),
  };
  return (
    <span
      className={`shrink-0 rounded px-1 text-[10px] font-semibold ${THREATENED[code]}`}
      title={t("IUCN red list: {{category}}", { category: words[code] })}
    >
      {code}
    </span>
  );
}
