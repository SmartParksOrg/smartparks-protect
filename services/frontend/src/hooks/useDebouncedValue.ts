import { useEffect, useState } from "react";

/** The value once it has stood still for `ms`: a slider's distance for a request that takes
 * seconds, so the request runs when the hand stops rather than on every step. */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
