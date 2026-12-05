import { Check, Clock, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { type StepState, stepsOf } from "@/lib/commandStage";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const DOT: Record<StepState, string> = {
  done: "border-emerald-600 bg-emerald-600 text-white",
  current: "border-sky-500 text-sky-600",
  todo: "border-border text-muted-foreground",
  failed: "border-destructive bg-destructive text-white",
  expired: "border-amber-500 text-amber-600",
};

/**
 * A command's way as one connected bar of four steps (Tim, 2026-12-05): made, at the
 * network, sent to the device, confirmed by it. Green is passed, the breathing dot is where
 * it waits, and under the bar stands until when Protect waits for the device's answer.
 */
export function CommandSteps({
  reached,
  status,
  waitsUntil,
}: {
  reached: string[];
  status: string;
  waitsUntil: string | null;
}) {
  const { t } = useTranslation();
  const steps = stepsOf(reached, status);
  const open = steps.some((s) => s.state === "current");
  return (
    <div>
      <ol className="flex items-start">
        {steps.map((step, i) => (
          <li
            key={step.key}
            aria-current={step.state === "current" ? "step" : undefined}
            className="relative flex flex-1 flex-col items-center gap-1 text-center"
          >
            {i > 0 && (
              <span
                aria-hidden
                className={cn(
                  "absolute top-3 right-1/2 -left-1/2 h-0.5 -translate-y-1/2",
                  step.state === "done" ? "bg-emerald-600" : "bg-border",
                )}
              />
            )}
            <span
              className={cn(
                "relative z-10 inline-flex size-6 items-center justify-center rounded-full border-2 bg-background",
                DOT[step.state],
              )}
            >
              {step.state === "current" && (
                <span
                  aria-hidden
                  className="absolute inset-0.5 animate-pulse rounded-full bg-sky-500"
                />
              )}
              {step.state === "done" && <Check className="size-3.5" />}
              {step.state === "failed" && <X className="size-3.5" />}
              {step.state === "expired" && <Clock className="size-3.5" />}
            </span>
            <span
              className={cn(
                "text-xs leading-tight",
                step.state === "todo" && "text-muted-foreground",
              )}
            >
              {t(step.label)}
            </span>
          </li>
        ))}
      </ol>
      {open && waitsUntil && (
        <p className="mt-2 text-center text-xs text-muted-foreground">
          {t("Waits for the device until {{time}}", {
            time: formatTime(waitsUntil),
          })}
        </p>
      )}
    </div>
  );
}
