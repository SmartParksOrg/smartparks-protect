import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AttentionCell } from "@/components/common/AttentionCell";
import { BatteryCurve } from "@/components/devices/BatteryCurve";
import { saveEach } from "@/lib/saveEach";

const CURVE: Array<[number, number]> = [
  [3.0, 0],
  [3.3, 5],
  [3.65, 30],
  [4.2, 100],
];

describe("the picture of a battery running down", () => {
  it("draws the curve, the two thresholds and the last reading", () => {
    const { container } = render(
      <BatteryCurve
        curve={CURVE}
        warnV={3.65}
        criticalV={3.3}
        voltage={3.9}
        percent={62}
      />,
    );
    expect(screen.getByRole("img")).toBeInTheDocument();
    expect(screen.getByText("3.65")).toBeInTheDocument();
    expect(screen.getByText("3.30")).toBeInTheDocument();
    expect(container.querySelectorAll("rect")).toHaveLength(2);
    expect(container.querySelectorAll("circle")).toHaveLength(1);
  });
  it("leaves the dot out without a reading, and draws nothing without a curve", () => {
    const { container, rerender } = render(
      <BatteryCurve
        curve={CURVE}
        warnV={3.65}
        criticalV={3.3}
        voltage={null}
        percent={null}
      />,
    );
    expect(container.querySelectorAll("circle")).toHaveLength(0);
    rerender(
      <BatteryCurve
        curve={[]}
        warnV={3.65}
        criticalV={3.3}
        voltage={null}
        percent={null}
      />,
    );
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("what wants attention in a list", () => {
  it("is a sign with the count, and nothing for a row in order", () => {
    const { container, rerender } = render(<AttentionCell flags={[]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(
      <AttentionCell
        flags={[
          { code: "clock_ahead", text: "Its clock runs ahead." },
          { code: "no_entity", text: "It sends data and is on no entity." },
        ]}
      />,
    );
    expect(
      screen.getByRole("button", { name: "2 things need attention" }),
    ).toHaveAttribute("title", expect.stringContaining("no entity"));
  });
});

describe("a status for many rows", () => {
  it("saves each row and counts the refused ones", async () => {
    const seen: string[] = [];
    const refused = await saveEach(["a", "b", "c", "d", "e"], (id) => {
      seen.push(id);
      return id === "c" ? Promise.reject(new Error("no")) : Promise.resolve();
    });
    expect(refused).toBe(1);
    expect(seen.sort()).toEqual(["a", "b", "c", "d", "e"]);
  });
});
