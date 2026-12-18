import { describe, expect, it } from "vitest";

import {
  areasUnder,
  designationsOf,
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

describe("protected areas over one another", () => {
  const area = (site_id: number, designation: string | null) => ({
    properties: { site_id, name: `a${site_id}`, designation },
  });
  it("counts the designations, most first, the nameless under the empty name", () => {
    expect(
      designationsOf([
        area(1, "Plan"),
        area(2, "Natura"),
        area(3, "Plan"),
        area(4, null),
      ]),
    ).toEqual([
      { name: "Plan", count: 2 },
      { name: "", count: 1 },
      { name: "Natura", count: 1 },
    ]);
  });
  it("names every area under a click once", () => {
    expect(
      areasUnder([area(1, "Plan"), area(2, "Natura"), area(1, "Plan")]).map(
        (a) => a.site_id,
      ),
    ).toEqual([1, 2]);
  });
});
