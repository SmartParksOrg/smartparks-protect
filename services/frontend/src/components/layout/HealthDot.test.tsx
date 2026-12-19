import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "@/api/client";
import { HealthDot } from "@/components/layout/HealthDot";
import type { ActivityItem } from "@/lib/activity";
import { useAuthStore } from "@/stores/auth";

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

  it("names the open system alerts to a server admin, each a link to the System alerts page", async () => {
    const before = useAuthStore.getState().user;
    useAuthStore.setState({ user: { is_superuser: true } as never });
    try {
      const asked: string[] = [];
      vi.spyOn(api, "get").mockImplementation(async (path: string) => {
        asked.push(path);
        if (path.endsWith("/system/activity"))
          return { items: [], checked_at: "2026-12-19T11:00:00Z" };
        if (path.endsWith("/alerts"))
          return {
            items: [
              {
                id: "a1",
                event_id: "e1",
                title: "Object integrity check: Last success 26 hours ago",
                created_at: "2026-12-19T05:20:36Z",
              },
            ],
            next_cursor: null,
          };
        return {
          level: "degraded",
          reasons: ["1 system alert open for over 30 minutes"],
          checked_at: "2026-12-19T11:00:00Z",
        };
      });
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <HealthDot />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      fireEvent.click(
        await screen.findByLabelText("System health: Something needs a look"),
      );
      const alert = await screen.findByRole("link", {
        name: "Object integrity check: Last success 26 hours ago",
      });
      expect(alert).toHaveAttribute(
        "href",
        "/admin/alerts?status=open&event=e1",
      );
      expect(
        screen.getByRole("link", { name: "System alerts" }),
      ).toHaveAttribute("href", "/admin/alerts");
    } finally {
      useAuthStore.setState({ user: before });
    }
  });

  it("asks no one but a server admin for the system alerts", async () => {
    const get = shown([]);
    void get;
    await screen.findByLabelText("System health: All systems working");
    expect(
      vi
        .mocked(api.get)
        .mock.calls.some(([path]) => String(path).endsWith("/alerts")),
    ).toBe(false);
  });
});
