import { describe, expect, it } from "vitest";

import {
  FIRES,
  FOREST,
  forestTiles,
  PROTECTED,
  shownSources,
  sourcesOf,
  SOURCES_KEY,
  switchSource,
} from "@/lib/publicData";

describe("a project's public sources", () => {
  it("reads the list, none when absent", () => {
    expect(sourcesOf({ [SOURCES_KEY]: [FIRES] })).toEqual([FIRES]);
    expect(sourcesOf({})).toEqual([]);
    expect(sourcesOf(null)).toEqual([]);
  });
  it("switches one and keeps the listed order", () => {
    expect(switchSource([PROTECTED], FIRES, true)).toEqual([FIRES, PROTECTED]);
    expect(switchSource([FIRES, PROTECTED], FIRES, false)).toEqual([PROTECTED]);
    expect(switchSource([], FOREST, false)).toEqual([]);
  });
  it("shows what is on and readable, and nothing without ground", () => {
    const sources = [
      { id: FIRES, available: false, on: true },
      { id: FOREST, available: true, on: true },
      { id: PROTECTED, available: true, on: false },
    ];
    expect(shownSources({ sources, bounds: [1, 2, 3, 4] })).toEqual([FOREST]);
    expect(shownSources({ sources, bounds: null })).toEqual([]);
    expect(shownSources(undefined)).toEqual([]);
  });
  it("asks forest tiles in whole days", () => {
    expect(
      forestTiles(
        "https://x",
        "p",
        "quarter",
        new Date("2026-12-18T15:00:00Z"),
      ),
    ).toBe(
      "https://x/api/v1/projects/p/public/forest/tiles/{z}/{x}/{y}.png?from=2026-09-19&to=2026-12-18",
    );
  });
});
