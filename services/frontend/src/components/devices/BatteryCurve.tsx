import { useTranslation } from "react-i18next";

const W = 280;
const H = 130;
const PAD = { left: 36, right: 8, top: 10, bottom: 20 };

/**
 * How a battery of one chemistry runs down, as a small picture (Tim, 2026-12-04): the
 * voltage from full to empty over its life, the band where Protect warns in amber and the
 * band it calls nearly empty in red, and a dot where this device's last reading stands. The
 * curve is the one the share of charge is read from, so the picture is the rule itself.
 */
export function BatteryCurve({
  curve,
  warnV,
  criticalV,
  voltage,
  percent,
}: {
  /** From empty to full as (volts, share of charge left). */
  curve: Array<[number, number]>;
  warnV: number;
  criticalV: number;
  voltage: number | null;
  percent: number | null;
}) {
  const { t } = useTranslation();
  if (curve.length < 2) return null;
  const volts = curve.map(([v]) => v);
  const low = Math.min(...volts);
  const high = Math.max(...volts);
  const x = (share: number) =>
    PAD.left + ((100 - share) / 100) * (W - PAD.left - PAD.right);
  const y = (v: number) =>
    PAD.top +
    (1 - (Math.min(high, Math.max(low, v)) - low) / (high - low)) *
      (H - PAD.top - PAD.bottom);
  const path = [...curve]
    .sort((a, b) => b[1] - a[1])
    .map(([v, share], index) => `${index ? "L" : "M"}${x(share)},${y(v)}`)
    .join(" ");
  const right = W - PAD.right;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={t(
        "The battery's voltage from full to empty, with the amber and the red band",
      )}
      className="w-full"
    >
      <rect
        x={PAD.left}
        y={y(warnV)}
        width={right - PAD.left}
        height={y(criticalV) - y(warnV)}
        className="fill-amber-500/15"
      />
      <rect
        x={PAD.left}
        y={y(criticalV)}
        width={right - PAD.left}
        height={y(low) - y(criticalV)}
        className="fill-red-500/15"
      />
      {[
        [high, ""],
        [warnV, "fill-amber-700"],
        [criticalV, "fill-red-700"],
      ].map(([v, tone]) => (
        <text
          key={String(v)}
          x={PAD.left - 4}
          y={y(v as number) + 3}
          textAnchor="end"
          className={`text-[9px] ${tone || "fill-muted-foreground"}`}
        >
          {(v as number).toFixed(2)}
        </text>
      ))}
      <line
        x1={PAD.left}
        y1={PAD.top}
        x2={PAD.left}
        y2={H - PAD.bottom}
        className="stroke-border"
      />
      <line
        x1={PAD.left}
        y1={H - PAD.bottom}
        x2={right}
        y2={H - PAD.bottom}
        className="stroke-border"
      />
      <path
        d={path}
        fill="none"
        strokeWidth={2}
        className="stroke-foreground"
      />
      {voltage !== null && percent !== null && (
        <circle
          cx={x(percent)}
          cy={y(voltage)}
          r={4}
          className="fill-primary stroke-background"
          strokeWidth={1.5}
        />
      )}
      <text x={PAD.left} y={H - 6} className="fill-muted-foreground text-[9px]">
        {t("full")}
      </text>
      <text
        x={right}
        y={H - 6}
        textAnchor="end"
        className="fill-muted-foreground text-[9px]"
      >
        {t("empty")}
      </text>
      <text
        x={(PAD.left + right) / 2}
        y={H - 6}
        textAnchor="middle"
        className="fill-muted-foreground text-[9px]"
      >
        {t("time in use")}
      </text>
    </svg>
  );
}
