import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  type PanelWork,
  SettingsPanels,
} from "@/components/devices/SettingsPanels";
import type { PanelView } from "@/lib/settingsPanels";
import { splitDuration } from "@/lib/settingStates";

const views: PanelView[] = [
  {
    id: "positioning",
    title: "Positioning",
    description: "When the device takes a fix.",
    beta: false,
    summary: "A fix every 1 hour.",
    known: 2,
    total: 3,
    rows: [
      {
        kind: "field",
        id: "positioning.0",
        label: "Fix interval",
        help: "",
        value: "1 hour",
        keys: ["ublox_send_interval"],
        inactive: false,
        reason: "",
        warnings: [],
        advanced: false,
        edit: {
          key: "ublox_send_interval",
          control: "duration",
          unit: "s",
          options: [],
        },
      },
      {
        kind: "field",
        id: "positioning.1",
        label: "Minimum satellites",
        help: "",
        value: null,
        keys: ["ublox_min_satellites"],
        inactive: false,
        reason: "",
        warnings: [],
        advanced: false,
      },
    ],
  },
];

function work(over: Partial<PanelWork> = {}): PanelWork {
  return {
    before: new Map([["positioning.0", "1 hour"]]),
    draft: {},
    origin: (key) =>
      key === "ublox_send_interval" ? "the device reported it · 2 d ago" : null,
    fact: () => ({ value: 3600, min: 0, max: 86_400 }),
    onItsWay: () => null,
    canAsk: () => true,
    canChange: () => true,
    onDraft: vi.fn(),
    onAsk: vi.fn(),
    asking: false,
    ...over,
  };
}

function openTopic() {
  fireEvent.click(screen.getByRole("button", { name: /Positioning/ }));
}

describe("the topics as the place to work", () => {
  it("stay read only without the work", () => {
    render(<SettingsPanels views={views} />);
    openTopic();
    expect(screen.queryByLabelText("Change Fix interval")).toBeNull();
    expect(screen.queryByText(/Ask the device/)).toBeNull();
  });

  it("show where a value came from and ask the device for one setting", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    expect(
      screen.getByText("the device reported it · 2 d ago"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Ask the device for Fix interval"));
    expect(w.onAsk).toHaveBeenCalledWith(["ublox_send_interval"]);
  });

  it("change a duration in place and add it to the draft in the setting's unit", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    fireEvent.click(screen.getByLabelText("Change Fix interval"));
    const amount = screen.getByRole("spinbutton");
    expect(amount).toHaveValue(1); // 3600 s as 1 hour
    fireEvent.change(amount, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to the changes" }));
    expect(w.onDraft).toHaveBeenCalledWith("ublox_send_interval", 7200);
  });

  it("mark a drafted row with what it was and undo it", () => {
    const w = work({ draft: { ublox_send_interval: 900 } });
    const drafted = structuredClone(views);
    (drafted[0].rows[0] as { value: string }).value = "15 minutes";
    render(<SettingsPanels views={drafted} work={w} />);
    openTopic();
    expect(screen.getByText("1 hour")).toHaveClass("line-through");
    expect(screen.getByText("draft")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Undo the change of Fix interval"));
    expect(w.onDraft).toHaveBeenCalledWith("ublox_send_interval", undefined);
  });

  it("ask for what a topic does not know yet, and say what it costs", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    fireEvent.click(
      screen.getByRole("button", { name: /what is not known \(1\)/ }),
    );
    expect(w.onAsk).toHaveBeenCalledWith(["ublox_min_satellites"]);
    expect(screen.getByText(/about 1 of its messages/)).toBeInTheDocument();
    // a row without an input of its own points at the full list
    expect(
      screen.getByText("Changed under All settings, below."),
    ).toBeInTheDocument();
  });

  it("say how a setting on its way stands instead of where it came from", () => {
    render(
      <SettingsPanels
        views={views}
        work={work({
          onItsWay: (key) =>
            key === "ublox_send_interval" ? "waits its turn" : null,
        })}
      />,
    );
    openTopic();
    expect(screen.getByText("waits its turn")).toBeInTheDocument();
  });
});

describe("a duration", () => {
  it("is shown in the largest unit that divides it", () => {
    expect(splitDuration(3600)).toEqual({ amount: 1, unit: 3600 });
    expect(splitDuration(900)).toEqual({ amount: 15, unit: 60 });
    expect(splitDuration(45)).toEqual({ amount: 45, unit: 1 });
    expect(splitDuration(0)).toEqual({ amount: 0, unit: 1 });
  });
});
