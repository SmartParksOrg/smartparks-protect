import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";

import { activityLine, isBusy } from "./activity";

// the catalogue's own behaviour is i18next's; here the key and its values are what matters
const t = ((key: string, values?: Record<string, unknown>) =>
  key.replace(/{{(\w+)}}/g, (_, name: string) =>
    String(values?.[name]),
  )) as unknown as TFunction;

describe("work in progress", () => {
  it("is busy only with something to show", () => {
    expect(isBusy(undefined)).toBe(false);
    expect(isBusy({ items: [], checked_at: "2026-12-15T12:00:00Z" })).toBe(
      false,
    );
    expect(
      isBusy({
        items: [{ kind: "exports", count: 1 }],
        checked_at: "2026-12-15T12:00:00Z",
      }),
    ).toBe(true);
  });

  it("says each kind in one line", () => {
    expect(activityLine(t, { kind: "decoding", count: 1537 })).toBe(
      "Decoding 1537 messages",
    );
    expect(
      activityLine(t, {
        kind: "history_import",
        count: 7000,
        done: 6,
        total: 10,
      }),
    ).toBe("Bringing in history: 7000 messages, 6 of 10 devices");
    expect(activityLine(t, { kind: "history_import", count: 0 })).toBe(
      "Bringing in history",
    );
    expect(
      activityLine(t, { kind: "reprocessing", count: 1, done: 3, total: 26 }),
    ).toBe("Reading earlier messages again: 3 of 26");
  });

  it("names a kind it does not know as the server does", () => {
    expect(activityLine(t, { kind: "something_new", count: 2 })).toBe(
      "something_new: 2",
    );
  });
});
