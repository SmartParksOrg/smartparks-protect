import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/api/client";
import { QuickCommands } from "@/components/control/QuickCommands";
import type { PanelView } from "@/lib/settingsPanels";

// the topics are the settings app's own; here one small topic stands in for them
vi.mock("@/lib/settingsPanels", async (original) => {
  const real = await original<typeof import("@/lib/settingsPanels")>();
  return {
    ...real,
    buildPanels: (context: {
      settings: Array<{ key: string; value?: unknown }>;
    }): PanelView[] => {
      const value = context.settings.find(
        (s) => s.key === "status_interval",
      )?.value;
      return [
        {
          id: "status",
          title: "Status messages",
          description: "",
          beta: false,
          summary: "",
          known: 1,
          total: 2,
          rows: [
            {
              kind: "field",
              id: "status.0",
              label: "Status interval",
              help: "",
              value: `${value} s`,
              keys: ["status_interval"],
              inactive: false,
              reason: "",
              warnings: [],
              advanced: false,
              edit: {
                input: "number",
                key: "status_interval",
                unit: "s",
                options: [],
                current: Number(value),
                bytes: 0,
                secret: false,
                ports: [],
                writes: (entered) => [
                  { key: "status_interval", value: entered },
                ],
              },
            },
            // nothing a person may ask or change: it does not show
            {
              kind: "field",
              id: "status.1",
              label: "Factory value",
              help: "",
              value: "1",
              keys: ["factory_value"],
              inactive: false,
              reason: "",
              warnings: [],
              advanced: false,
            },
          ],
        },
      ];
    },
  };
});

const named = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  label: key,
  description: "",
  parameters_schema: {
    properties: { setting: { oneOf: [{ const: "status_interval" }] } },
  },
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
  quick: null,
  ...over,
});

const SETTINGS = {
  driver_key: "opencollar",
  device_firmware: "8.2.0",
  families: true,
  ports: {},
  items: [
    {
      key: "status_interval",
      type: "uint32",
      value: 3600,
      min: 60,
      max: 86400,
    },
  ],
};

let actions: unknown[] = [];
let preview: Record<string, unknown> = {};
const post = vi.fn();

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <QuickCommands deviceId="d1" projectId="p1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function toTheSetting() {
  show();
  fireEvent.click(
    await screen.findByRole("button", { name: "Send a command or a setting" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Setting" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Status messages/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: /Status interval/ }));
}

beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  actions = [named("SET_SETTING"), named("REQUEST_SETTING")];
  preview = {
    allowed: true,
    reason: null,
    items: [{ setting: "status_interval", allowed: true, typed_name: false }],
    route_data_source_id: "r1",
    read_back: true,
    downlinks: 2,
    windows: 2,
    interval_seconds: 3600,
  };
  post.mockReset();
  post.mockImplementation((url: string) =>
    Promise.resolve(url.endsWith("/preview") ? preview : { id: "b1" }),
  );
  vi.spyOn(api, "get").mockImplementation(((url: string) =>
    Promise.resolve(
      url.endsWith("/actions")
        ? actions
        : url.endsWith("/settings")
          ? SETTINGS
          : [],
    )) as never);
  vi.spyOn(api, "post").mockImplementation(post as never);
});

afterEach(() => vi.restoreAllMocks());

describe("one setting from the command sheet", () => {
  it("walks topic, setting and then asks the device", async () => {
    await toTheSetting();
    // only the row this person can do something with was listed
    expect(screen.queryByText("Factory value")).toBeNull();
    expect(screen.getByText("3600 s")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ask the device" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0][0]).toBe("/api/v1/devices/d1/setting-batches");
    expect(post.mock.calls[0][1]).toEqual({
      body: { items: [{ kind: "read", setting: "status_interval" }] },
    });
  });

  it("sends a change only after the server's word and a full hold", async () => {
    await toTheSetting();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    const send = screen.getByRole("button", { name: "Press and hold to send" });
    // the value the device has is no change
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "7200" },
    });
    await waitFor(() => expect(send).toBeEnabled(), { timeout: 3000 });
    expect(post.mock.calls[0][0]).toMatch(/\/preview$/);
    // let go early: nothing leaves
    fireEvent.pointerDown(send);
    fireEvent.pointerUp(send);
    expect(post).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(send);
    const sent = () =>
      post.mock.calls.find((call) => !String(call[0]).endsWith("/preview"));
    await waitFor(() => expect(sent()).toBeDefined(), { timeout: 3000 });
    expect(sent()?.[0]).toBe("/api/v1/devices/d1/setting-batches");
    expect(sent()?.[1]).toEqual({
      body: {
        items: [{ kind: "write", setting: "status_interval", value: 7200 }],
        route_data_source_id: "r1",
        read_back: null,
        typed_name: null,
      },
    });
  });

  it("leaves a change that asks for the typed name to the Settings tab", async () => {
    preview = {
      ...preview,
      items: [{ setting: "status_interval", allowed: true, typed_name: true }],
    };
    await toTheSetting();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByRole("spinbutton"), {
      target: { value: "7200" },
    });
    expect(
      await screen.findByText(/Send it from the Settings tab/, undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Press and hold to send" }),
    ).toBeDisabled();
  });

  it("keeps the sheet to commands for a person who may not touch settings", async () => {
    actions = [
      named("SET_SETTING", { permitted: false }),
      named("REQUEST_POSITION", {
        parameters_schema: {},
        quick: { order: 1, icon: "locate", label: "New fix", tone: "safe" },
      }),
    ];
    show();
    fireEvent.click(
      await screen.findByRole("button", { name: "Send a command" }),
    );
    expect(screen.queryByRole("button", { name: "Setting" })).toBeNull();
  });
});
