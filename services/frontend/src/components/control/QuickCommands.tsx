import { useQuery } from "@tanstack/react-query";
import {
  Archive,
  ArrowUpRight,
  Check,
  Download,
  LocateFixed,
  type LucideIcon,
  MapPin,
  Power,
  Satellite,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { toast } from "sonner";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { ActionAvailability, CommandItem } from "@/api/types";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { QuickSetting } from "@/components/control/QuickSetting";
import { useHold } from "@/hooks/useHold";
import { useIsPhone, useIsShort } from "@/hooks/useMediaQuery";
import { useMutationToast } from "@/hooks/useMutationToast";
import { type CommandStage, stageOf } from "@/lib/commandStage";
import { offersSettings } from "@/lib/quickSetting";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  locate: LocateFixed,
  "map-pin": MapPin,
  download: Download,
  archive: Archive,
  satellite: Satellite,
  trash: Trash2,
  power: Power,
};

/** How long the button keeps the outcome of a command after it ended. */
const SHOWN_MS = 120_000;

const STAGE_TONE: Record<CommandStage, string> = {
  waiting: "border-amber-500 text-amber-600",
  sent: "border-sky-500 text-sky-600",
  done: "border-emerald-600 bg-emerald-600 text-white",
  failed: "border-destructive bg-destructive text-white",
};

/** The commands a setting from the sheet becomes: the button follows them too. */
const SETTING_KEYS = ["SET_SETTING", "REQUEST_SETTING"];

interface QuickAction extends ActionAvailability {
  quick: { order: number; icon: string; label: string; tone: string };
}

/**
 * The few commands of a device on the live map's panels (decision D463): one button that
 * opens icon tiles. A tap sends; what costs much or cannot be undone is sent by pressing and
 * holding until the ring is full. Afterwards the button itself is the progress: amber and
 * pulsing while the command waits for the device, blue when sent, green when the device
 * confirmed, red when it failed, and a tap leads to the command on its own page.
 */
export function QuickCommands({
  deviceId,
  projectId,
}: {
  deviceId: string;
  /** For the way to the device's Settings tab from the setting steps. */
  projectId?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // the sheet shows the commands or, after the Setting tile, the steps to one setting
  const [setting, setSetting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const phone = useIsPhone();
  // a phone on its side: no height above or below the panel, room beside it
  const short = useIsShort();
  // the sheet lines up with the panel the button stands in, edge to edge, like the other
  // cards on the map (Tim, 2026-12-04: hung on the button, it stuck out past the panel)
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<Element | null>(null);
  const [anchored, setAnchored] = useState(false);
  const toggle = (next: boolean) => {
    if (next) {
      panel.current = trigger.current?.closest("aside") ?? null;
      setAnchored(panel.current !== null);
      setSetting(false);
    }
    setOpen(next);
  };
  const actions = useQuery({
    queryKey: queryKeys.deviceActions(deviceId),
    queryFn: () =>
      api.get<ActionAvailability[]>(`/api/v1/devices/${deviceId}/actions`),
  });
  const quick = (actions.data ?? [])
    .filter((a): a is QuickAction => Boolean(a.quick) && a.permitted)
    .sort((a, b) => a.quick.order - b.quick.order);
  const settings = offersSettings(actions.data ?? []);
  const keys = new Set([
    ...quick.map((a) => a.key),
    ...(settings ? SETTING_KEYS : []),
  ]);
  const commands = useQuery({
    queryKey: queryKeys.deviceCommands(deviceId),
    queryFn: () =>
      api.get<CommandItem[]>(`/api/v1/devices/${deviceId}/commands`, {
        query: { limit: 20 },
      }),
    enabled: quick.length > 0 || settings,
    // the live stream brings the changes; this is the net under it
    refetchInterval: 20_000,
  });
  const last = (commands.data ?? []).find((c) => keys.has(c.action_key));
  const stage = last ? stageOf(last.status) : null;
  const ended = stage === "done" || stage === "failed";
  const fresh =
    last !== undefined &&
    (!ended || now - Date.parse(last.updated_at) < SHOWN_MS);
  // an outcome leaves the button by itself after a while
  useEffect(() => {
    if (!ended || !fresh) return;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [ended, fresh]);
  const send = useMutationToast({
    mutationFn: (action: QuickAction) =>
      api.post<CommandItem>(`/api/v1/devices/${deviceId}/commands`, {
        body: { action_key: action.key, parameters: {}, confirmed: true },
      }),
    invalidate: [queryKeys.deviceCommands(deviceId)],
    onSuccess: (command) => {
      setNow(Date.now());
      if (command.status === "failed")
        toast.error(command.error_message ?? t("Not sent"));
      setOpen(false);
    },
  });
  if (quick.length === 0 && !settings) return null;
  const shown = fresh && last && stage ? { command: last, stage } : null;
  const action = shown
    ? quick.find((a) => a.key === shown.command.action_key)
    : undefined;
  const shownLabel =
    action?.quick.label ??
    (shown && SETTING_KEYS.includes(shown.command.action_key)
      ? "Setting"
      : "Command");
  const idle = settings
    ? t("Send a command or a setting")
    : t("Send a command");
  const Icon = shown
    ? shown.stage === "done"
      ? Check
      : shown.stage === "failed"
        ? X
        : (ICONS[action?.quick.icon ?? ""] ??
          (action ? Send : SlidersHorizontal))
    : Send;
  const tile = (a: QuickAction) => (
    <Tile
      key={a.key}
      action={a}
      busy={send.isPending}
      onSend={() => send.mutate(a)}
    />
  );
  const stageText: Record<CommandStage, string> = {
    waiting: t("waiting"),
    sent: t("sent"),
    done: t("confirmed"),
    failed: t("failed"),
  };
  return (
    <Popover open={open} onOpenChange={toggle}>
      {anchored && (
        <PopoverAnchor
          virtualRef={
            panel as React.RefObject<{ getBoundingClientRect(): DOMRect }>
          }
        />
      )}
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          variant="outline"
          size="icon"
          aria-label={
            shown ? `${t(shownLabel)}: ${stageText[shown.stage]}` : idle
          }
          title={shown ? `${t(shownLabel)}: ${stageText[shown.stage]}` : idle}
          className={cn(
            "relative size-8",
            shown && "border-2",
            shown && STAGE_TONE[shown.stage],
          )}
        >
          {shown && !ended && (
            // a glow that breathes in place: one that grows past the button made the
            // panel show a scroll bar on a phone with every beat (Tim, 2026-12-04)
            <span
              aria-hidden
              className={cn(
                "absolute inset-0 animate-pulse rounded-md ring-2",
                shown.stage === "waiting" ? "ring-amber-400" : "ring-sky-400",
              )}
            />
          )}
          <Icon className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side={short && !phone ? "left" : phone ? "top" : "bottom"}
        align={anchored ? "start" : "end"}
        sideOffset={8}
        className={cn(
          "p-2",
          anchored && !(short && !phone)
            ? "w-[var(--radix-popover-trigger-width)]"
            : "w-72",
        )}
      >
        {setting ? (
          <QuickSetting
            deviceId={deviceId}
            projectId={projectId ?? last?.project_id ?? undefined}
            actions={actions.data ?? []}
            onBack={() => setSetting(false)}
            onDone={() => {
              setNow(Date.now());
              setOpen(false);
            }}
          />
        ) : (
          <>
            {shown && (
              <Link
                to={`/projects/${shown.command.project_id}/control/commands?command=${shown.command.id}`}
                className="mb-1 flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm hover:bg-muted/50"
              >
                <span
                  className={cn(
                    "inline-flex size-5 shrink-0 items-center justify-center rounded-full border-2",
                    STAGE_TONE[shown.stage],
                  )}
                >
                  {shown.stage === "done" ? (
                    <Check className="size-3" />
                  ) : shown.stage === "failed" ? (
                    <X className="size-3" />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {t(shownLabel)}
                  <span className="text-muted-foreground">
                    {" · "}
                    {stageText[shown.stage]}
                  </span>
                </span>
                <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            )}
            {/* one tight grid; what cannot be undone comes last, in red */}
            <div className="grid grid-cols-4">
              {quick
                .filter((a) => a.quick.tone !== "danger")
                .map((a) => tile(a))}
              {settings && (
                <button
                  type="button"
                  className="flex flex-col items-center gap-0.5 rounded-md px-0.5 py-1.5 text-center text-xs hover:bg-muted/60"
                  title={t("Ask the device for a setting or change one")}
                  onClick={() => setSetting(true)}
                >
                  <span className="inline-flex size-8 items-center justify-center">
                    <SlidersHorizontal className="size-4" />
                  </span>
                  <span className="leading-tight">{t("Setting")}</span>
                </button>
              )}
              {quick
                .filter((a) => a.quick.tone === "danger")
                .map((a) => tile(a))}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** One command as an icon and two words. A command that needs a yes is held, not tapped:
 * the ring around the icon fills, and letting go before it is full sends nothing. */
function Tile({
  action,
  busy,
  onSend,
}: {
  action: QuickAction;
  busy: boolean;
  onSend: () => void;
}) {
  const { t } = useTranslation();
  const hold = action.confirmation !== "none";
  const Icon = ICONS[action.quick.icon] ?? Send;
  const tone = action.quick.tone;
  const disabled = !action.available || busy;
  const { progress, handlers } = useHold(onSend, disabled);
  const held = hold ? handlers : { onClick: () => !disabled && onSend() };
  return (
    <button
      type="button"
      disabled={disabled}
      title={
        action.available
          ? action.description
          : (action.reason ?? action.description)
      }
      aria-label={
        hold
          ? t("{{name}}: press and hold to send", {
              name: t(action.quick.label),
            })
          : t(action.quick.label)
      }
      className={cn(
        "flex touch-none flex-col items-center gap-0.5 rounded-md px-0.5 py-1.5 text-center text-xs select-none hover:bg-muted/60 disabled:opacity-40 disabled:hover:bg-transparent",
        tone === "danger" && "text-destructive",
        tone === "costly" && "text-amber-700",
      )}
      {...held}
    >
      <span className="relative inline-flex size-8 items-center justify-center">
        {hold && (
          <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90">
            <circle
              cx="18"
              cy="18"
              r="16"
              fill="none"
              strokeWidth="2"
              className="stroke-current opacity-20"
            />
            {progress > 0 && (
              <circle
                cx="18"
                cy="18"
                r="16"
                fill="none"
                strokeWidth="2.5"
                strokeLinecap="round"
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - progress}
                className="stroke-current"
              />
            )}
          </svg>
        )}
        <Icon className="size-4" />
      </span>
      <span className="leading-tight">{t(action.quick.label)}</span>
      {hold && (
        <span className="text-[10px] leading-none opacity-70">{t("hold")}</span>
      )}
    </button>
  );
}
