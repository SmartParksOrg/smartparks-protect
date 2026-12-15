import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/api/client";
import { HealthDot } from "@/components/layout/HealthDot";
import type { ActivityItem } from "@/lib/activity";

/** The dot with a server that is healthy and works on `items`. */
function shown(items: ActivityItem[]) {
  vi.spyOn(api, "get").mockImplementation(async (path: string) =>
    path.endsWith("/system/activity")
      ? { items, checked_at: "2026-12-15T16:00:00Z" }
      : { level: "ok", reasons: [], checked_at: "2026-12-15T16:00:00Z" },
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <HealthDot />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("HealthDot", () => {
  afterEach(() => vi.restoreAllMocks());

  it("stands still while the server works on nothing", async () => {
    shown([]);
    await screen.findByLabelText("System health: All systems working");
    expect(screen.queryByTestId("activity-ring")).not.toBeInTheDocument();
  });

  it("turns a ring while work is in progress and lists it on a click", async () => {
    shown([
      { kind: "decoding", count: 1537 },
      { kind: "history_import", count: 7000, done: 6, total: 10 },
    ]);
    const dot = await screen.findByLabelText(
      "System health: All systems working, work in progress",
    );
    expect(screen.getByTestId("activity-ring")).toBeInTheDocument();
    fireEvent.click(dot);
    expect(screen.getByText("Work in progress")).toBeInTheDocument();
    expect(screen.getByText("Decoding 1537 messages")).toBeInTheDocument();
    expect(
      screen.getByText("Bringing in history: 7000 messages, 6 of 10 devices"),
    ).toBeInTheDocument();
    // busy is not a fault: the health line stays green's
    expect(
      screen.getByText("Every worker reports and no system alert is open."),
    ).toBeInTheDocument();
  });
});
