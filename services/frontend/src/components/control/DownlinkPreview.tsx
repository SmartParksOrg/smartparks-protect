import { useTranslation } from "react-i18next";

import type { CommandPreview, RouteOption } from "@/api/types";
import { Callout } from "@/components/common/Callout";
import { Field } from "@/components/common/FormField";
import { Input } from "@/components/ui/input";

/** What the chosen network does with a downlink, in sentences (decision D444). */
export function ProfileText({
  profile,
}: {
  profile: RouteOption["profile"] | undefined;
}) {
  const { t } = useTranslation();
  if (!profile || typeof profile.delivered !== "string") return null;
  const reports = (profile.reports ?? []) as string[];
  const lines = [
    profile.delivered === "next_session"
      ? t("The device gets it at its next satellite session.")
      : profile.delivered === "now"
        ? t("Written at once, by this browser over Bluetooth.")
        : t(
            "The device hears it after its next uplink, so it can take as long as the device's send interval.",
          ),
    profile.flush === "yes"
      ? t("While it waits it can be cleared from the network's queue.")
      : profile.flush === "with_next"
        ? t("While it waits it can only be replaced by a new downlink.")
        : profile.delivered === "now"
          ? null
          : t("Once it is with the network it cannot be taken back."),
    profile.delivered === "now"
      ? null
      : reports.includes("acknowledged")
        ? t("The network reports when it was sent and when the device took it.")
        : reports.includes("transmitted")
          ? t("The network reports when it was sent, not whether it arrived.")
          : t("The network reports nothing after it accepted the downlink."),
    profile.paid ? t("Every message costs satellite credits.") : null,
  ].filter(Boolean);
  return (
    <ul className="space-y-0.5 text-xs text-muted-foreground">
      {lines.map((line) => (
        <li key={line as string}>{line}</li>
      ))}
    </ul>
  );
}

const RISK_KIND = {
  caution: "warning",
  cut_off: "error",
  destructive: "error",
} as const;

/** The risk, the gate's answer, the bytes and, where asked, the device's name to type. */
export function DownlinkPreview({
  preview,
  typedName,
  onTypedName,
}: {
  preview: CommandPreview | undefined;
  typedName: string;
  onTypedName: (value: string) => void;
}) {
  const { t } = useTranslation();
  if (!preview) return null;
  const kind = RISK_KIND[preview.risk as keyof typeof RISK_KIND];
  return (
    <div className="space-y-2">
      {/* a refusal for the risk says why itself; the risk is not told twice */}
      {kind &&
        preview.risk_why &&
        !preview.reason?.includes(preview.risk_why) && (
          <Callout kind={kind}>
            {preview.risk !== "caution" && (
              <span className="font-medium">
                {preview.risk === "destructive"
                  ? t("Erases data or settings on the device.")
                  : t("Can make the device unreachable.")}{" "}
              </span>
            )}
            {preview.risk_why}
          </Callout>
        )}
      {preview.waiting > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("{{count}} downlinks are waiting for this device already.", {
            count: preview.waiting,
          })}
        </p>
      )}
      {preview.typed_name && (
        <Field
          label={t("Type the device's name to send this")}
          htmlFor="downlink-typed-name"
        >
          <Input
            id="downlink-typed-name"
            autoComplete="off"
            value={typedName}
            onChange={(e) => onTypedName(e.target.value)}
          />
        </Field>
      )}
      {preview.reason && (
        <Callout kind={preview.typed_name ? "warning" : "error"}>
          {t("Cannot be sent: {{reason}}.", {
            reason: preview.reason.replace(/\.$/, ""),
          })}
        </Callout>
      )}
      {preview.payload_hex && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {t("Show the bytes")}
          </summary>
          <div className="mt-1 space-y-1">
            <div>
              <div className="text-muted-foreground">
                {t("LoRaWAN, port {{port}}", { port: preview.f_port })}
              </div>
              <div className="font-mono break-all">
                {preview.payload_hex.toUpperCase()}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground">
                {t("Iridium and Bluetooth, with the port in front")}
              </div>
              <div className="font-mono break-all">
                {(preview.frame_hex ?? "").toUpperCase()}
              </div>
            </div>
            <p className="text-muted-foreground">
              {preview.table_release
                ? t(
                    "From the settings table of firmware {{release}}; the device reports {{firmware}}. The HEX composer of the settings app gives the same bytes.",
                    {
                      release: preview.table_release,
                      firmware: preview.firmware_version ?? "?",
                    },
                  )
                : t("The device reports firmware {{firmware}}.", {
                    firmware: preview.firmware_version ?? "?",
                  })}
            </p>
          </div>
        </details>
      )}
    </div>
  );
}
