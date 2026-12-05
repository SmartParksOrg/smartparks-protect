import { useEffect, useRef, useState } from "react";

/** How long something is held before it counts as a yes. */
export const HOLD_MS = 1000;

/**
 * Press and hold as a confirmation (decision D463): `progress` runs from 0 to 1 while the
 * button is held and `onDone` is called when it is full; letting go before that does
 * nothing. Works with a pointer and with Enter or the space bar.
 */
export function useHold(onDone: () => void, disabled: boolean) {
  const [progress, setProgress] = useState(0);
  const frame = useRef<ReturnType<typeof setInterval> | null>(null);
  const started = useRef(0);
  const stop = () => {
    if (frame.current !== null) clearInterval(frame.current);
    frame.current = null;
    setProgress(0);
  };
  const start = () => {
    if (disabled || frame.current !== null) return;
    started.current = performance.now();
    frame.current = setInterval(() => {
      const done = Math.min(1, (performance.now() - started.current) / HOLD_MS);
      if (done >= 1) {
        stop();
        onDone();
      } else setProgress(done);
    }, 30);
  };
  useEffect(
    () => () => {
      if (frame.current !== null) clearInterval(frame.current);
    },
    [],
  );
  return {
    progress,
    handlers: {
      onPointerDown: start,
      onPointerUp: stop,
      onPointerLeave: stop,
      onPointerCancel: stop,
      onKeyDown: (e: React.KeyboardEvent) => {
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) start();
      },
      onKeyUp: stop,
      onBlur: stop,
      // a long press on a phone must not open the page's own menu
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    },
  };
}
