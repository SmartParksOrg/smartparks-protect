import { useTranslation } from "react-i18next";
import { CalendarDays } from "lucide-react";
import { useState } from "react";
import type { DateRange } from "react-day-picker";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useIsPhone } from "@/hooks/useMediaQuery";

/** The text of a `datetime-local` input for a day's start or end, in the browser's zone. */
function dayText(date: Date, end: boolean): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${end ? "23:59" : "00:00"}`;
}

function lastMonth(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() - 1, 1);
}

function dayOf(value: string | null): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * One From to To control for a custom period (Tim, 2026-09-27: two separate inputs read as
 * two questions): a button naming the range and a two month calendar under it, where the first
 * click after opening is the start and the second the end. On a phone it is one month, since
 * two under each other are taller than the screen and the top with its arrows fell off it
 * (Tim, 2026-12-01), and the calendar never grows past the room the screen leaves. The period
 * covers whole days, from the start of the first to the end of the last, in the browser's
 * zone, which is what the two inputs carried as well.
 */
export function DateRangeField({
  from,
  to,
  onChange,
}: {
  from: string | null;
  to: string | null;
  onChange: (range: { from: string | null; to: string | null }) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // the day tapped first since the calendar opened
  const [start, setStart] = useState<Date | null>(null);
  const phone = useIsPhone();
  const range: DateRange | undefined = dayOf(from)
    ? { from: dayOf(from), to: dayOf(to) }
    : undefined;
  const fmt = (d: Date) =>
    d.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  const text = range?.from
    ? range.to
      ? `${fmt(range.from)} – ${fmt(range.to)}`
      : `${fmt(range.from)} – …`
    : t("Choose the days");
  return (
    <div className="space-y-1">
      <Label className="text-xs">{t("From – To")}</Label>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setStart(null);
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="h-8 justify-start font-normal"
            aria-label={t("From – To")}
          >
            <CalendarDays className="size-4" />
            {text}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="max-h-(--radix-popover-content-available-height) w-auto max-w-(--radix-popover-content-available-width) overflow-auto p-0"
          align="start"
          collisionPadding={8}
        >
          <Calendar
            mode="range"
            numberOfMonths={phone ? 1 : 2}
            selected={range}
            // an analysis looks back: the month before this one and this one open first, or
            // this month alone on a phone
            defaultMonth={range?.from ?? (phone ? new Date() : lastMonth())}
            weekStartsOn={1}
            disabled={{ after: new Date() }}
            onSelect={(_next, day) => {
              // the first tap after opening starts a new range and the second ends it,
              // whatever was chosen before: the picker's own rule moves one end of a
              // complete range, which closed the calendar after a single tap
              if (!start) {
                setStart(day);
                onChange({ from: dayText(day, false), to: null });
                return;
              }
              const [first, last] = day < start ? [day, start] : [start, day];
              onChange({
                from: dayText(first, false),
                to: dayText(last, true),
              });
              setOpen(false);
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}
