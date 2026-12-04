import { describe, expect, it } from "vitest";

import { stageOf } from "@/lib/commandStage";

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
