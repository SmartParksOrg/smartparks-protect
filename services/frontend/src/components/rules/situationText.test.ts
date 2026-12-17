import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { ruleSentence, whoText } from "@/components/rules/situationText";
import { SITUATION_BY_KEY } from "@/lib/situations";

/** The English words with their placeholders filled, as i18next does. */
const t = ((key: string, options?: Record<string, unknown>) =>
  key.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? ""),
  )) as unknown as TFunction;

const params = {
  featureId: "f",
  featureType: null,
  value: 500,
  outsideOnly: true,
};

describe("a rule as a sentence", () => {
  it("reads who, what, where and how much", () => {
    const who = whoText(t, SITUATION_BY_KEY.exit, {
      everyone: false,
      kinds: ["Cow"],
      names: [],
    });
    expect(
      ruleSentence(
        t,
        SITUATION_BY_KEY.exit,
        params,
        who,
        "Kettingdijk",
        "warn",
      ),
    ).toBe("Warn when a Cow leaves Kettingdijk");
    expect(
      ruleSentence(
        t,
        SITUATION_BY_KEY.near,
        params,
        "anyone",
        "Kettingdijk",
        "note",
      ),
    ).toBe("Note when anyone comes within 500 m of Kettingdijk");
  });

  it("names the thing for everyone where 'anyone' reads wrong", () => {
    const everyone = { everyone: true, kinds: [], names: [] };
    expect(whoText(t, SITUATION_BY_KEY.fence_down, everyone)).toBe(
      "a fence monitor",
    );
    expect(whoText(t, SITUATION_BY_KEY.battery_low, everyone)).toBe("a device");
    expect(whoText(t, SITUATION_BY_KEY.speeding, everyone)).toBe("anyone");
    expect(
      ruleSentence(
        t,
        SITUATION_BY_KEY.fence_down,
        { ...params, value: 2000 },
        whoText(t, SITUATION_BY_KEY.fence_down, everyone),
        "",
        "alarm",
      ),
    ).toBe("Alarm when a fence monitor reads below 2 kV");
  });
});
