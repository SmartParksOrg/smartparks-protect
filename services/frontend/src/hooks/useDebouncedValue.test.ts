import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDebouncedValue } from "@/hooks/useDebouncedValue";

describe("useDebouncedValue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("gives the value once it stood still, skipping the steps in between", () => {
    const { result, rerender } = renderHook(
      ({ value }) => useDebouncedValue(value, 600),
      { initialProps: { value: 200 } },
    );
    expect(result.current).toBe(200);
    rerender({ value: 250 });
    act(() => vi.advanceTimersByTime(300));
    rerender({ value: 300 });
    act(() => vi.advanceTimersByTime(300));
    expect(result.current).toBe(200);
    act(() => vi.advanceTimersByTime(300));
    expect(result.current).toBe(300);
  });
});
