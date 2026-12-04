import { useTranslation } from "react-i18next";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { FieldEdit } from "@/lib/settingsPanels";
import { localTime } from "@/lib/settingsPanels";
import { durationWords, splitDuration } from "@/lib/settingStates";
import type { DraftValue } from "@/stores/settingDraft";

/**
 * The input of one setting in a topic (phase 53): a switch, the app's list of choices, a
 * duration as an amount and a unit, a UTC hour with the time here beside it, or a number
 * with the range of the device's firmware. The value it reports is the setting's own.
 */
export function SettingValueControl({
  id,
  edit,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  edit: FieldEdit;
  value: DraftValue | null;
  min?: number | null;
  max?: number | null;
  onChange: (value: DraftValue | null) => void;
}) {
  const { t } = useTranslation();
  const number = typeof value === "number" ? value : null;
  const range =
    typeof min === "number" && typeof max === "number"
      ? t("{{min}} to {{max}}", { min, max })
      : null;
  if (edit.control === "toggle")
    return (
      <label className="flex items-center gap-2 text-sm">
        <Switch
          id={id}
          checked={Boolean(value)}
          onCheckedChange={(on) =>
            onChange(typeof value === "number" ? Number(on) : on)
          }
        />
        {value ? t("On") : t("Off")}
      </label>
    );
  if (edit.control === "select")
    return (
      <Select
        value={number === null ? "" : String(number)}
        onValueChange={(v) => onChange(Number(v))}
      >
        <SelectTrigger id={id} className="h-8 w-full sm:w-64">
          <SelectValue placeholder={t("Choose")} />
        </SelectTrigger>
        <SelectContent>
          {edit.options.map((option) => (
            <SelectItem key={option.value} value={String(option.value)}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  if (edit.control === "utc-hour")
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Select
          value={number === null ? "" : String(number)}
          onValueChange={(v) => onChange(Number(v))}
        >
          <SelectTrigger id={id} className="h-8 w-28">
            <SelectValue placeholder={t("Choose")} />
          </SelectTrigger>
          <SelectContent>
            {Array.from({ length: 24 }, (_, hour) => (
              <SelectItem key={hour} value={String(hour)}>
                {t("{{hour}}:00 UTC", { hour: String(hour).padStart(2, "0") })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {number !== null && (
          <span className="text-muted-foreground">
            {t("{{time}} here", { time: localTime(number) })}
          </span>
        )}
      </div>
    );
  if (edit.control === "duration" && edit.unit !== "h") {
    const parts = number === null ? null : splitDuration(number);
    const unit = parts?.unit ?? 60;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          type="number"
          min={0}
          step={1}
          className="h-8 w-24"
          value={parts === null ? "" : String(parts.amount)}
          onChange={(e) =>
            onChange(
              e.target.value === ""
                ? null
                : Math.round(Number(e.target.value) * unit),
            )
          }
        />
        <Select
          value={String(unit)}
          onValueChange={(v) =>
            onChange(parts === null ? null : parts.amount * Number(v))
          }
        >
          <SelectTrigger
            className="h-8 w-28"
            aria-label={t("Unit of the duration")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="1">{t("seconds")}</SelectItem>
            <SelectItem value="60">{t("minutes")}</SelectItem>
            <SelectItem value="3600">{t("hours")}</SelectItem>
          </SelectContent>
        </Select>
        {typeof max === "number" && (
          <span className="text-xs text-muted-foreground">
            {t("at most {{amount}} {{unit}}", {
              amount: durationWords(max).amount,
              unit: t(durationWords(max).unit),
            })}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        id={id}
        type="number"
        step="any"
        min={min ?? undefined}
        max={max ?? undefined}
        className="h-8 w-28"
        value={number === null ? "" : String(number)}
        onChange={(e) =>
          onChange(e.target.value === "" ? null : Number(e.target.value))
        }
      />
      {edit.unit && <span className="text-sm">{edit.unit}</span>}
      {range && <span className="text-xs text-muted-foreground">{range}</span>}
    </div>
  );
}
