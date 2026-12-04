import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  type PanelWork,
  SettingsPanels,
} from "@/components/devices/SettingsPanels";
import { validEntry } from "@/lib/settingEntry";
import type { FieldEdit, FieldRow, PanelView } from "@/lib/settingsPanels";
import { splitDuration } from "@/lib/settingStates";

function edit(over: Partial<FieldEdit>): FieldEdit {
  const key = over.key ?? "ublox_send_interval";
  return {
    input: "number",
    key,
    unit: "",
    options: [],
    current: null,
    bytes: 0,
    secret: false,
    ports: [],
    writes: (entered) => [{ key, value: entered }],
    ...over,
  };
}

function row(
  over: Partial<FieldRow> & { id: string; label: string },
): FieldRow {
  return {
    kind: "field",
    help: "",
    value: null,
    keys: [],
    inactive: false,
    reason: "",
    warnings: [],
    advanced: false,
    ...over,
  };
}

const views: PanelView[] = [
  {
    id: "positioning",
    title: "Positioning",
    description: "When the device takes a fix.",
    beta: false,
    summary: "A fix every 1 hour.",
    known: 3,
    total: 5,
    rows: [
      row({
        id: "p.0",
        label: "Scheduled fixes",
        value: "On",
        keys: ["ublox_send_interval", "ublox_multiple_intervals"],
        edit: edit({
          input: "toggle",
          current: true,
          writes: (on) =>
            on
              ? []
              : [
                  { key: "ublox_send_interval", value: 0 },
                  { key: "ublox_multiple_intervals", value: false },
                ],
        }),
      }),
      row({
        id: "p.1",
        label: "Fix interval",
        value: "1 hour",
        keys: ["ublox_send_interval"],
        edit: edit({ input: "duration", unit: "s", current: 3600 }),
      }),
      row({
        id: "p.2",
        label: "Schedule type",
        value: "Fixed interval",
        keys: ["ublox_multiple_intervals"],
        edit: edit({
          input: "choice",
          key: "ublox_multiple_intervals",
          current: "fixed",
          options: [
            { value: "fixed", label: "Fixed interval", help: "One interval." },
            { value: "day-night", label: "Day and night", help: "Two." },
          ],
          writes: (id) => [
            { key: "ublox_multiple_intervals", value: id === "day-night" },
          ],
        }),
      }),
      row({
        id: "p.3",
        label: "Night interval",
        keys: ["ublox_send_interval_2"],
        inactive: true,
        reason: "Choose the day and night schedule first.",
        edit: edit({ input: "duration", key: "ublox_send_interval_2" }),
      }),
      {
        kind: "group",
        id: "p.4",
        title: "Motion-triggered fixes",
        help: "Use the accelerometer.",
        advanced: false,
        summary: "",
        rows: [
          row({
            id: "p.4.0",
            label: "Minimum satellites",
            keys: ["ublox_min_satellites"],
            edit: edit({ key: "ublox_min_satellites" }),
          }),
        ],
      },
    ],
  },
];

function work(over: Partial<PanelWork> = {}): PanelWork {
  return {
    before: new Map([
      ["p.0", "On"],
      ["p.1", "1 hour"],
    ]),
    draft: {},
    origin: (key) =>
      key === "ublox_send_interval" ? "the device reported it · 2 d ago" : null,
    fact: () => ({ min: 0, max: 86_400 }),
    onItsWay: () => null,
    canAsk: () => true,
    canChange: () => true,
    onDraft: vi.fn(),
    onUndo: vi.fn(),
    onAsk: vi.fn(),
    asking: false,
    ...over,
  };
}

function openTopic() {
  fireEvent.click(screen.getByRole("button", { name: /Positioning/ }));
}

describe("a topic as a form", () => {
  it("stays read only without the work", () => {
    render(<SettingsPanels views={views} />);
    openTopic();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/Ask the device/)).toBeNull();
    expect(screen.getByText("3 of 5 settings known")).toBeInTheDocument();
  });

  it("flips a main switch where it stands, with the settings behind it", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    fireEvent.click(screen.getByRole("switch", { name: "Scheduled fixes" }));
    expect(w.onDraft).toHaveBeenCalledWith([
      { key: "ublox_send_interval", value: 0 },
      { key: "ublox_multiple_intervals", value: false },
    ]);
  });

  it("opens a row on a click and adds a duration in the setting's own unit", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    expect(
      screen.getByText("the device reported it · 2 d ago"),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Change Fix interval" }),
    );
    const amount = screen.getByRole("spinbutton");
    expect(amount).toHaveValue(1); // 3600 s as 1 hour
    fireEvent.change(amount, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to the changes" }));
    expect(w.onDraft).toHaveBeenCalledWith([
      { key: "ublox_send_interval", value: 7200 },
    ]);
  });

  it("offers a choice between modes with what each means", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    fireEvent.click(
      screen.getByRole("button", { name: "Change Schedule type" }),
    );
    expect(screen.getByText("Two.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Day and night/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add to the changes" }));
    expect(w.onDraft).toHaveBeenCalledWith([
      { key: "ublox_multiple_intervals", value: true },
    ]);
  });

  it("asks the device for one value from the open row", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    fireEvent.click(
      screen.getByRole("button", { name: "Change Fix interval" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Ask the device for its value" }),
    );
    expect(w.onAsk).toHaveBeenCalledWith(["ublox_send_interval"]);
  });

  it("marks a drafted row with what it was and undoes it", () => {
    const w = work({ draft: { ublox_send_interval: 900 } });
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    expect(screen.getByText("was 1 hour")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Undo the change of Fix interval"));
    expect(w.onUndo).toHaveBeenCalledWith(["ublox_send_interval"]);
  });

  it("folds what is not in use now under one line with the reason", () => {
    render(<SettingsPanels views={views} work={work()} />);
    openTopic();
    expect(screen.getByText("1 setting not in use now")).toBeInTheDocument();
    expect(
      screen.getByText("Choose the day and night schedule first."),
    ).toBeInTheDocument();
    // such a row has no input until it applies
    expect(
      screen.queryByRole("button", { name: "Change Night interval" }),
    ).toBeNull();
  });

  it("keeps a part of a topic folded until it is opened", () => {
    render(<SettingsPanels views={views} work={work()} />);
    openTopic();
    expect(screen.queryByText("Minimum satellites")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Motion-triggered fixes/ }),
    );
    expect(screen.getByText("Minimum satellites")).toBeInTheDocument();
  });

  it("has one button that asks for what the topic does not know", () => {
    const w = work();
    render(<SettingsPanels views={views} work={w} />);
    openTopic();
    fireEvent.click(
      screen.getByRole("button", { name: /Ask the device for the rest \(3\)/ }),
    );
    expect(w.onAsk).toHaveBeenCalledWith([
      "ublox_multiple_intervals",
      "ublox_send_interval_2",
      "ublox_min_satellites",
    ]);
  });
});

describe("what a person entered", () => {
  it("is a change only when it fits the row", () => {
    const hex = edit({ input: "hex", bytes: 2 });
    expect(validEntry(hex, "0a1b", null, null)).toBe(true);
    expect(validEntry(hex, "0a1", null, null)).toBe(false);
    expect(validEntry(hex, "0a1b2c", null, null)).toBe(false);
    const pin = edit({ input: "pin" });
    expect(validEntry(pin, "1234", null, null)).toBe(true);
    expect(validEntry(pin, "123", null, null)).toBe(false);
    const number = edit({ input: "number" });
    expect(validEntry(number, 5, 0, 10)).toBe(true);
    expect(validEntry(number, 11, 0, 10)).toBe(false);
    expect(validEntry(number, null, 0, 10)).toBe(false);
    const choice = edit({
      input: "choice",
      options: [{ value: "a", label: "A" }],
    });
    expect(validEntry(choice, "a", null, null)).toBe(true);
    expect(validEntry(choice, "b", null, null)).toBe(false);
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
