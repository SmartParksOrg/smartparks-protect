import { useSyncExternalStore } from "react";

/** Whether a CSS media query matches, kept current as the viewport changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Little height, a phone on its side: the `short:` variant of `index.css`. Wide enough for
 * the tablet layout, so what is tall (a map panel's rows) folds as it does on a phone. */
export function useIsShort(): boolean {
  return useMediaQuery("(max-height: 500px)");
}

/** Below Tailwind's `sm` breakpoint: a phone. */
export function useIsPhone(): boolean {
  return useMediaQuery("(max-width: 639px)");
}
