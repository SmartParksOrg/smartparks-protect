import { describe, expect, it } from "vitest";

import { stageOf, stepsOf } from "@/lib/commandStage";

describe("the stage of a command on the map", () => {
  it("waits until the network heard it go out", () => {
    for (const status of [
      "created",
      "submitted",
      "accepted_by_network",
      "queued",
    ])
      expect(stageOf(status)).toBe("waiting");
  });
  it("is sent, then done only on the device's own word", () => {
    expect(stageOf("transmitted")).toBe("sent");
    expect(stageOf("acknowledged")).toBe("sent");
    expect(stageOf("confirmed_by_device")).toBe("done");
  });
  it("fails when it failed or nobody answered in time", () => {
    expect(stageOf("failed")).toBe("failed");
    expect(stageOf("expired")).toBe("failed");
  });
});

describe("the steps of a command", () => {
  const states = (reached: string[], status: string) =>
    stepsOf(reached, status).map((s) => s.state);
  it("waits at the step after the last one reached", () => {
    expect(
      states(
        ["created", "encoded", "submitted", "accepted_by_network"],
        "accepted_by_network",
      ),
    ).toEqual(["done", "done", "current", "todo"]);
  });
  it("counts a step a network did not report as passed", () => {
    expect(
      states(["created", "confirmed_by_device"], "confirmed_by_device"),
    ).toEqual(["done", "done", "done", "done"]);
  });
  it("ends where the answer did not come", () => {
    expect(states(["created", "submitted", "transmitted"], "expired")).toEqual([
      "done",
      "done",
      "done",
      "expired",
    ]);
    expect(states(["created", "encoded"], "failed")).toEqual([
      "done",
      "failed",
      "todo",
      "todo",
    ]);
  });
});
