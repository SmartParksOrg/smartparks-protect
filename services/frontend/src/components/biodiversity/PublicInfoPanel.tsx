import { useTranslation } from "react-i18next";
import { ExternalLink, Flame, ShieldCheck } from "lucide-react";

import { MapPanel, PanelRow } from "@/components/map/MapObjectPanel";
import { formatAgo, formatTime } from "@/lib/format";
import { t } from "@/lib/i18nMark";
import type { FireProperties, ProtectedProperties } from "@/lib/publicData";

/** What a click on a public layer picked (phase 56, decision D493). */
export type PublicPick =
  | { kind: "fire"; fire: FireProperties }
  | { kind: "protected"; areas: ProtectedProperties[]; citation: string };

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
  const { areas, citation } = pick;
  const first = areas[0];
  const kind = (area: ProtectedProperties) =>
    area.conserved ? t("Conserved area") : t("Protected area");
  const link = (area: ProtectedProperties) => (
    <a
      href={area.url}
      target="_blank"
      rel="noreferrer"
      className="inline-flex shrink-0 items-center gap-1 underline"
      aria-label={t("Open on Protected Planet")}
      title={t("Open on Protected Planet")}
    >
      {t("Protected Planet")} <ExternalLink className="size-3.5" />
    </a>
  );
  const footer = (
    // the citation the source's terms ask to be visible with its data
    <p className="text-[11px] leading-snug text-muted-foreground">{citation}</p>
  );
  const picture = (
    <span className="flex size-9 items-center justify-center rounded-md bg-muted">
      <ShieldCheck className="size-5 text-teal-700" />
    </span>
  );
  if (areas.length > 1)
    // protected areas lie over one another: every one under the click, not the top one alone
    return (
      <MapPanel
        title={t("{{count}} protected areas", { count: areas.length })}
        subtitle={t("Protected Planet")}
        picture={picture}
        summary={first.name}
        onClose={onClose}
        footer={footer}
      >
        <ul className="col-span-2 max-h-72 divide-y overflow-y-auto text-sm">
          {areas.map((area) => (
            <li key={area.site_id} className="py-1.5">
              <span className="block font-medium">{area.name}</span>
              <span className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
                <span className="min-w-0">
                  {[area.designation, area.year].filter(Boolean).join(" · ")}
                </span>
                {link(area)}
              </span>
            </li>
          ))}
        </ul>
      </MapPanel>
    );
  return (
    <MapPanel
      title={first.name}
      subtitle={kind(first)}
      picture={picture}
      summary={first.designation ?? undefined}
      onClose={onClose}
      footer={footer}
    >
      {first.designation && (
        <PanelRow label={t("Designation")}>{first.designation}</PanelRow>
      )}
      {first.iucn_category && (
        <PanelRow label={t("IUCN category")}>{first.iucn_category}</PanelRow>
      )}
      {first.year != null && (
        <PanelRow label={t("Since")}>{first.year}</PanelRow>
      )}
      <PanelRow label={t("More")}>{link(first)}</PanelRow>
    </MapPanel>
  );
}
