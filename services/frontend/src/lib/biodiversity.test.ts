import { describe, expect, it } from "vitest";

import {
  clickRadius,
  observationTiles,
  periodRange,
  taxaOf,
  groupedTaxa,
  switchTaxa,
  shownTaxa,
  areasOf,
  isArea,
  AREAS_KEY,
  TAXA_KEY,
} from "@/lib/biodiversity";

describe("public observations (phase 55)", () => {
  it("reads the followed taxa from a project's settings", () => {
    const wolf = {
      key: 5219173,
      name: "Wolf",
      scientific_name: "Canis lupus",
      rank: "SPECIES",
    };
    expect(taxaOf({ [TAXA_KEY]: [wolf] })).toEqual([wolf]);
    expect(taxaOf({})).toEqual([]);
    expect(taxaOf(null)).toEqual([]);
  });

  it("asks whole days, so a day's questions are the same", () => {
    const now = new Date("2026-12-18T15:42:00Z");
    expect(periodRange("month", now)).toEqual({
      from: "2026-11-18",
      to: "2026-12-18",
    });
    expect(periodRange("year", now)).toEqual({
      from: "2025-12-18",
      to: "2026-12-18",
    });
    expect(observationTiles("https://x", "p1", "year", now)).toBe(
      "https://x/api/v1/projects/p1/biodiversity/tiles/{z}/{x}/{y}.mvt?from=2025-12-18&to=2026-12-18",
    );
  });

  it("lists records around a click, wider when zoomed out", () => {
    expect(clickRadius(15)).toBe(100);
    expect(clickRadius(11)).toBe(1000);
    expect(clickRadius(6)).toBe(3000);
  });
});

describe("the areas a project shows observations in", () => {
  it("reads the ids, none when absent", () => {
    expect(areasOf({ [AREAS_KEY]: ["a", "b"] })).toEqual(["a", "b"]);
    expect(areasOf({})).toEqual([]);
    expect(areasOf(null)).toEqual([]);
  });
  it("takes shapes with ground inside alone", () => {
    expect(isArea({ geometry: { type: "Polygon" } })).toBe(true);
    expect(isArea({ geometry: { type: "MultiPolygon" } })).toBe(true);
    expect(isArea({ geometry: { type: "LineString" } })).toBe(false);
    expect(isArea({ geometry: null })).toBe(false);
  });
});

describe("the species shown on the map", () => {
  const taxa = [1, 2, 3].map((key) => ({
    key,
    name: `n${key}`,
    scientific_name: `s${key}`,
    rank: "SPECIES",
  }));
  it("is the whole list as null, so the address stays the same", () => {
    expect(shownTaxa(taxa)).toBeNull();
    expect(shownTaxa(taxa, [9])).toBeNull();
  });
  it("leaves out the ones switched off", () => {
    expect(shownTaxa(taxa, [2])).toEqual([1, 3]);
    expect(shownTaxa(taxa, [1, 2, 3])).toEqual([]);
    expect(
      observationTiles(
        "https://x",
        "p",
        "year",
        new Date("2026-12-18"),
        [1, 3],
      ),
    ).toContain("&taxa=1&taxa=3");
  });
});

describe("the species under their groups", () => {
  const row = (key: number, sort: string) => ({
    key,
    name: `n${key}`,
    scientific_name: `s${key}`,
    rank: "SPECIES",
    sort,
  });
  it("groups in the panel's order and leaves empty groups out", () => {
    const groups = groupedTaxa([
      row(1, "plants"),
      row(2, "birds"),
      row(3, "birds"),
      row(4, "new"),
    ]);
    expect(
      groups.map(([group, rows]) => [group, rows.map((r) => r.key)]),
    ).toEqual([
      ["birds", [2, 3]],
      ["plants", [1]],
      ["other", [4]],
    ]);
  });
  it("switches a group off and on, and the layer with the last one", () => {
    const all = [1, 2, 3];
    const on = { observations: true, observations_hidden: [] };
    expect(switchTaxa(all, on, [2, 3], false)).toEqual({
      observations: true,
      observations_hidden: [2, 3],
    });
    expect(
      switchTaxa(
        all,
        { observations: true, observations_hidden: [2, 3] },
        [1],
        false,
      ),
    ).toEqual({ observations: false, observations_hidden: [] });
    // from off, a group ticked shows that group alone
    expect(switchTaxa(all, { observations: false }, [1], true)).toEqual({
      observations: true,
      observations_hidden: [2, 3],
    });
  });
});
