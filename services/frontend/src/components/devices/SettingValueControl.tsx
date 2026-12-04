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
import type { Entered } from "@/lib/settingEntry";
import type { FieldEdit } from "@/lib/settingsPanels";
import { localTime } from "@/lib/settingsPanels";
import { durationWords, splitDuration } from "@/lib/settingStates";

/**
 * The input of one row of a topic (phase 53): a switch, a list of choices with what each
 * means, a duration as an amount and a unit, a UTC hour with the time here beside it, a
 * number with the range of the device's firmware, a text, a hex value of the right length,
 * a PIN of four digits, a coordinate in degrees, or a tick per message type.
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
  value: Entered;
  min?: number | null;
  max?: number | null;
  onChange: (value: Entered) => void;
}) {
  const { t } = useTranslation();
  const number = typeof value === "number" ? value : null;
  const text = typeof value === "string" ? value : "";
  const range =
    typeof min === "number" && typeof max === "number"
      ? t("{{min}} to {{max}}", { min, max })
      : null;
  switch (edit.input) {
    case "toggle":
      return (
        <label className="flex items-center gap-2 text-sm">
          <Switch id={id} checked={value === true} onCheckedChange={onChange} />
          {value === true ? t("On") : t("Off")}
        </label>
      );
    case "choice":
      return (
        <div role="radiogroup" className="w-full space-y-1.5">
          {edit.options.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-2 rounded-md border bg-background px-3 py-2 text-sm has-[:checked]:border-primary"
            >
              <input
                type="radio"
                name={id}
                className="mt-1 accent-primary"
                checked={value === option.value}
                onChange={() => onChange(option.value)}
              />
              <span>
                {option.label}
                {option.help && (
                  <span className="block text-xs text-muted-foreground">
                    {option.help}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      );
    case "select":
      return (
        <Select
          value={value === null ? "" : String(value)}
          onValueChange={(v) =>
            onChange(
              edit.options.find((o) => String(o.value) === v)?.value ?? null,
            )
          }
        >
          <SelectTrigger id={id} className="h-8 w-full sm:w-72">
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
    case "utc-hour":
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
                  {t("{{hour}}:00 UTC", {
                    hour: String(hour).padStart(2, "0"),
                  })}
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
    case "duration": {
      if (edit.unit === "h") break;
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
    case "text":
      return (
        <Input
          id={id}
          className="h-8 w-full sm:w-64"
          maxLength={edit.bytes || undefined}
          value={text}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "hex":
      return (
        <div className="w-full space-y-1">
          <Input
            id={id}
            className="h-8 w-full font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
            placeholder={
              edit.secret
                ? t("The new value; the present one is not shown")
                : ""
            }
            value={text}
            onChange={(e) => onChange(e.target.value.replace(/[\s:]/g, ""))}
          />
          {edit.bytes > 0 && (
            <span className="text-xs text-muted-foreground">
              {t(
                "{{digits}} hex digits ({{bytes}} bytes); {{entered}} entered",
                {
                  digits: edit.bytes * 2,
                  bytes: edit.bytes,
                  entered: text.length,
                },
              )}
            </span>
          )}
        </div>
      );
    case "pin":
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={id}
            className="h-8 w-24 font-mono"
            inputMode="numeric"
            maxLength={4}
            autoComplete="off"
            value={text}
            onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
          />
          <span className="text-xs text-muted-foreground">
            {t("Four digits; 0000 is no PIN")}
          </span>
        </div>
      );
    case "ports": {
      const mask = (number ?? 0) >>> 0;
      return (
        <div className="grid w-full gap-x-4 gap-y-1 sm:grid-cols-2">
          {edit.ports.map((port) => {
            const bit = (1 << (port.number - 1)) >>> 0;
            return (
              <label
                key={port.number}
                className="flex items-center gap-2 text-sm"
              >
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={(mask & bit) !== 0}
                  onChange={(e) =>
                    onChange(
                      (e.target.checked ? mask | bit : mask & ~bit) >>> 0,
                    )
                  }
                />
                {port.label}
              </label>
            );
          })}
        </div>
      );
    }
    default:
      break;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        id={id}
        type="number"
        step="any"
        min={min ?? undefined}
        max={max ?? undefined}
        className="h-8 w-32"
        value={number === null ? "" : String(number)}
        onChange={(e) =>
          onChange(e.target.value === "" ? null : Number(e.target.value))
        }
      />
      {edit.unit && edit.input !== "coordinate" && (
        <span className="text-sm">{edit.unit}</span>
      )}
      {edit.input === "coordinate" && (
        <span className="text-xs text-muted-foreground">{t("degrees")}</span>
      )}
      {range && edit.input === "number" && (
        <span className="text-xs text-muted-foreground">{range}</span>
      )}
    </div>
  );
}
