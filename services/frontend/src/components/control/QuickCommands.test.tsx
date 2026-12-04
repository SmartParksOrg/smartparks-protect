import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/api/client";
import { QuickCommands } from "@/components/control/QuickCommands";

const action = (
  key: string,
  order: number,
  label: string,
  over: Record<string, unknown> = {},
) => ({
  key,
  label,
  description: `${label}.`,
  parameters_schema: {},
  permission: "devices:control",
  confirmation: "none",
  required_capability: "downlink",
  confirms: true,
  schema_version: 1,
  available: true,
  reason: null,
  permitted: true,
  gated: true,
  curated: true,
  expert: false,
  risk: null,
  risk_why: null,
  quick: { order, icon: "locate", label, tone: "safe" },
  ...over,
});

const ACTIONS = [
  action("REQUEST_POSITION", 1, "New fix"),
  action("REQUEST_NEW_LOGS", 3, "New logs", {
    available: false,
    reason: "firmware 7.2.0 does not have this command",
  }),
  action("CLEAR_FLASH", 6, "Clear flash", {
    confirmation: "privileged",
    quick: { order: 6, icon: "trash", label: "Clear flash", tone: "danger" },
  }),
  action("SET_SETTING", 0, "Change a setting", { quick: null }),
  action("RESET", 7, "Reset device", { permitted: false }),
];

function command(status: string, minutesAgo = 0) {
  return {
    id: "c1",
    project_id: "p1",
    action_key: "REQUEST_POSITION",
    status,
    error_message: null,
    updated_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
  };
}

let commands: unknown[] = [];
const post = vi.fn();

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <QuickCommands deviceId="d1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // jsdom has no media queries; the sheet asks whether this is a phone
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  commands = [];
  post.mockReset();
  post.mockResolvedValue(command("queued"));
  vi.spyOn(api, "get").mockImplementation(((url: string) =>
    Promise.resolve(url.endsWith("/actions") ? ACTIONS : commands)) as never);
  vi.spyOn(api, "post").mockImplementation(post as never);
});

afterEach(() => vi.restoreAllMocks());

describe("the commands of a device on the map", () => {
  it("offers the map's commands this person may send, in their order", async () => {
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Send a command" }),
    );
    const tiles = screen
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"))
      .filter((label) => label !== "Send a command");
    // no setting, and not the reset this person has no right to
    expect(tiles).toEqual([
      "New fix",
      "New logs",
      "Clear flash: press and hold to send",
    ]);
    // what this firmware does not have is there, and cannot be picked
    expect(screen.getByRole("button", { name: "New logs" })).toBeDisabled();
  });

  it("sends a safe command at a tap", async () => {
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Send a command" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "New fix" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1]).toEqual({
      body: { action_key: "REQUEST_POSITION", parameters: {}, confirmed: true },
    });
  });

  it("sends what cannot be undone only when the tile is held to the end", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "performance"],
    });
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Send a command" }),
    );
    const tile = screen.getByRole("button", {
      name: "Clear flash: press and hold to send",
    });
    // a tap, or letting go early, sends nothing
    fireEvent.click(tile);
    fireEvent.pointerDown(tile);
    act(() => void vi.advanceTimersByTime(400));
    fireEvent.pointerUp(tile);
    act(() => void vi.advanceTimersByTime(1500));
    expect(post).not.toHaveBeenCalled();
    fireEvent.pointerDown(tile);
    act(() => void vi.advanceTimersByTime(1200));
    vi.useRealTimers();
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][1].body.action_key).toBe("CLEAR_FLASH");
  });

  it("turns the button into the command's progress, with the way to its page", async () => {
    commands = [command("queued")];
    show();
    const button = await screen.findByRole("button", {
      name: "New fix: waiting",
    });
    expect(button.className).toContain("amber");
    fireEvent.click(button);
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/projects/p1/control/commands?command=c1",
    );
  });

  it("is green when the device confirmed, and plain again after a while", async () => {
    commands = [command("confirmed_by_device")];
    const first = show();
    const done = await screen.findByRole("button", {
      name: "New fix: confirmed",
    });
    expect(done.className).toContain("emerald");
    first.unmount();
    commands = [command("confirmed_by_device", 10)];
    show();
    expect(
      await screen.findByRole("button", { name: "Send a command" }),
    ).toBeInTheDocument();
  });
});
