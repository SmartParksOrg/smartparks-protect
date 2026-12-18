import { useTranslation } from "react-i18next";
import { ExternalLink, Flame, ShieldCheck } from "lucide-react";

import { MapPanel, PanelRow } from "@/components/map/MapObjectPanel";
import { formatAgo, formatTime } from "@/lib/format";
import { t } from "@/lib/i18nMark";
import type { FireProperties, ProtectedProperties } from "@/lib/publicData";

/** What a click on a public layer picked (phase 56, decision D493). */
export type PublicPick =
  | { kind: "fire"; fire: FireProperties }
  | { kind: "protected"; area: ProtectedProperties; citation: string };

const CONFIDENCE: Record<string, string> = {
  low: t("Low"),
  nominal: t("Nominal"),
  high: t("High"),
};

/**
 * A fire a satellite saw, or a protected area, picked on the map: what the source says of it,
 * with the source named. A protected area carries the citation its terms ask for and a link
 * to its page; its data is shown here and never handed on.
 */
export function PublicInfoPanel({
  pick,
  onClose,
}: {
  pick: PublicPick;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  if (pick.kind === "fire") {
    const { fire } = pick;
    return (
      <MapPanel
        title={t("Fire")}
        subtitle={t("NASA FIRMS")}
        picture={
          <span className="flex size-9 items-center justify-center rounded-md bg-muted">
            <Flame className="size-5 text-orange-600" />
          </span>
        }
        summary={formatAgo(fire.time)}
        onClose={onClose}
      >
        <PanelRow label={t("Seen")}>
          {formatTime(fire.time)} · {formatAgo(fire.time)}
        </PanelRow>
        <PanelRow label={t("Satellite")}>
          {fire.satellite} · {fire.day ? t("by day") : t("by night")}
        </PanelRow>
        <PanelRow label={t("Confidence")}>
          {t(CONFIDENCE[fire.confidence] ?? fire.confidence)}
        </PanelRow>
      </MapPanel>
    );
  }
  const { area, citation } = pick;
  return (
    <MapPanel
      title={area.name}
      subtitle={area.conserved ? t("Conserved area") : t("Protected area")}
      picture={
        <span className="flex size-9 items-center justify-center rounded-md bg-muted">
          <ShieldCheck className="size-5 text-teal-700" />
        </span>
      }
      summary={area.designation ?? undefined}
      onClose={onClose}
      footer={
        // the citation the source's terms ask to be visible with its data
        <p className="text-[11px] leading-snug text-muted-foreground">
          {citation}
        </p>
      }
    >
      {area.designation && (
        <PanelRow label={t("Designation")}>{area.designation}</PanelRow>
      )}
      {area.iucn_category && (
        <PanelRow label={t("IUCN category")}>{area.iucn_category}</PanelRow>
      )}
      {area.year != null && <PanelRow label={t("Since")}>{area.year}</PanelRow>}
      <PanelRow label={t("More")}>
        <a
          href={area.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 underline"
        >
          {t("Protected Planet")} <ExternalLink className="size-3.5" />
        </a>
      </PanelRow>
    </MapPanel>
  );
}
