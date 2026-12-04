import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { ParameterFields } from "@/components/control/DeviceControl";

beforeAll(() => {
  // cmdk measures and scrolls its list; jsdom has neither
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
});

const schema = {
  properties: {
    setting: {
      type: "string",
      title: "Setting",
      oneOf: [
        {
          const: "accel_g_scale",
          title: "accel_g_scale",
          "x-group": "Accelerometer",
          description: "(uint8, 2 to 16)",
        },
        {
          const: "ublox_send_interval",
          title: "ublox_send_interval",
          "x-group": "GNSS",
          description: "Seconds between positions.",
        },
      ],
    },
    note: { type: "string", title: "Note" },
  },
};

describe("ParameterFields", () => {
  it("offers the names of the device's firmware as a list, never a field to type in", () => {
    const onChange = vi.fn();
    render(<ParameterFields schema={schema} values={{}} onChange={onChange} />);
    const picker = screen.getByRole("combobox", { name: "Setting" });
    expect(picker.tagName).toBe("BUTTON");
    expect(picker).toHaveTextContent("Choose from the device's list");
    fireEvent.click(picker);
    expect(screen.getByText("Accelerometer")).toBeInTheDocument();
    fireEvent.click(screen.getByText("ublox_send_interval"));
    expect(onChange).toHaveBeenCalledWith({ setting: "ublox_send_interval" });
  });

  it("shows the chosen name with what the catalogue says about it", () => {
    render(
      <ParameterFields
        schema={schema}
        values={{ setting: "accel_g_scale" }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole("combobox", { name: "Setting" })).toHaveTextContent(
      "accel_g_scale",
    );
    expect(screen.getByText("(uint8, 2 to 16)")).toBeInTheDocument();
  });

  it("keeps a plain field for a parameter without a list", () => {
    render(<ParameterFields schema={schema} values={{}} onChange={() => {}} />);
    expect(screen.getByLabelText("Note")).toHaveAttribute("type", "text");
  });
});
