import { describe, expect, it } from "vitest";
import {
  dailyRotationSeed,
  freshnessScore,
  matchCompletenessScore,
  proximityScore,
  rank,
  rotationHash,
  WEIGHTS,
  type RankInput,
} from "./index.js";

function input(over: {
  id: string;
  facets?: string[];
  requested?: string[];
  distance?: number | null;
  availability?: RankInput["integrity"]["availability"];
  days?: number;
  band?: RankInput["integrity"]["responseBand"];
  seed?: string;
  includeUnavailable?: boolean;
}): RankInput {
  return {
    profile: {
      providerId: over.id,
      facets: new Set(over.facets ?? []),
      distanceMiles: over.distance === undefined ? 5 : over.distance,
    },
    integrity: {
      availability: over.availability ?? "open",
      daysSinceConfirmed: over.days ?? 1,
      responseBand: over.band ?? "under_1d",
    },
    query: {
      requestedFacets: new Set(over.requested ?? []),
      includeUnavailable: over.includeUnavailable,
    },
    rotationSeed: over.seed ?? "2026-06-12:test",
  };
}

describe("weights are a published, complete spec", () => {
  it("sum to 1", () => {
    expect(WEIGHTS.matchCompleteness + WEIGHTS.integrity + WEIGHTS.proximity).toBeCloseTo(1);
  });
});

describe("availability gate (PRD S3)", () => {
  it("excludes full/paused and stale (>14d) profiles by default", () => {
    const res = rank([
      input({ id: "full", availability: "full" }),
      input({ id: "paused", availability: "paused_auto" }),
      input({ id: "stale", days: 20 }),
      input({ id: "ok" }),
    ]);
    expect(res.map((r) => r.providerId)).toEqual(["ok"]);
  });

  it("includeUnavailable surfaces gated profiles (explicit user toggle)", () => {
    const res = rank([input({ id: "full", availability: "full", includeUnavailable: true })]);
    expect(res).toHaveLength(1);
  });

  it("waitlist is honest and allowed, scoring below open", () => {
    const res = rank([
      input({ id: "wait", availability: "waitlist" }),
      input({ id: "open" }),
    ]);
    expect(res.map((r) => r.providerId)).toEqual(["open", "wait"]);
  });
});

describe("match completeness", () => {
  it("is the satisfied fraction of requested facets", () => {
    const p = { providerId: "x", facets: new Set(["specialty:anxiety", "insurance:aetna"]), distanceMiles: 1 };
    expect(matchCompletenessScore(p, { requestedFacets: new Set(["specialty:anxiety", "insurance:aetna", "therapy:emdr"]) })).toBeCloseTo(2 / 3);
    expect(matchCompletenessScore(p, { requestedFacets: new Set() })).toBe(1);
  });

  it("ranks a fuller match above a partial one, all else equal", () => {
    const res = rank([
      input({ id: "partial", facets: ["specialty:anxiety"], requested: ["specialty:anxiety", "insurance:aetna"] }),
      input({ id: "fullmatch", facets: ["specialty:anxiety", "insurance:aetna"], requested: ["specialty:anxiety", "insurance:aetna"] }),
    ]);
    expect(res.map((r) => r.providerId)).toEqual(["fullmatch", "partial"]);
  });
});

describe("freshness & proximity curves", () => {
  it("freshness bands", () => {
    expect(freshnessScore(0)).toBe(1);
    expect(freshnessScore(5)).toBe(0.85);
    expect(freshnessScore(14)).toBe(0.7);
    expect(freshnessScore(15)).toBe(0);
  });
  it("proximity decays linearly, telehealth is neutral", () => {
    expect(proximityScore(1)).toBe(1);
    expect(proximityScore(60)).toBe(0);
    expect(proximityScore(31)).toBeCloseTo(0.5);
    expect(proximityScore(null)).toBe(0.75);
  });
  it("closer providers outrank farther ones, all else equal", () => {
    const res = rank([input({ id: "far", distance: 40 }), input({ id: "near", distance: 2 })]);
    expect(res.map((r) => r.providerId)).toEqual(["near", "far"]);
  });
});

describe("seeded rotation (the fairness mechanism)", () => {
  const equalTriple = (seed: string) => [
    input({ id: "alice", seed }),
    input({ id: "bob", seed }),
    input({ id: "carol", seed }),
  ];

  it("is deterministic for a fixed seed", () => {
    expect(rank(equalTriple("2026-06-12:denver"))).toEqual(rank(equalTriple("2026-06-12:denver")));
  });

  it("reorders equals across days (rotation actually rotates)", () => {
    const seeds = Array.from({ length: 10 }, (_, i) => `2026-06-${String(i + 1).padStart(2, "0")}:denver`);
    const orders = new Set(seeds.map((s) => rank(equalTriple(s)).map((r) => r.providerId).join(",")));
    expect(orders.size).toBeGreaterThan(1);
  });

  it("every equal candidate can reach the top slot across seeds (no permanent loser)", () => {
    const winners = new Set<string>();
    for (let i = 0; i < 40; i++) {
      winners.add(rank(equalTriple(`seed-${i}`))[0]!.providerId);
    }
    expect(winners).toEqual(new Set(["alice", "bob", "carol"]));
  });

  it("rotation never overrides a real score difference", () => {
    for (let i = 0; i < 20; i++) {
      const res = rank([
        input({ id: "better", band: "under_4h", seed: `s${i}` }),
        input({ id: "worse", band: "slow", seed: `s${i}` }),
      ]);
      expect(res[0]!.providerId).toBe("better");
    }
  });

  it("rotationHash and dailyRotationSeed are stable, published primitives", () => {
    expect(dailyRotationSeed(new Date("2026-06-12T08:30:00Z"), "denver")).toBe("2026-06-12:denver");
    expect(rotationHash("2026-06-12:denver", "alice")).toBe(rotationHash("2026-06-12:denver", "alice"));
    expect(rotationHash("2026-06-12:denver", "alice")).not.toBe(rotationHash("2026-06-13:denver", "alice"));
  });
});

describe("semantic relevance (S6 — describe-what-you-want re-ranking)", () => {
  it("no relevance supplied ⇒ classic ranking, no relevance component", () => {
    const [r] = rank([input({ id: "a" })]);
    expect(r!.components.relevance).toBeUndefined();
  });

  it("relevance reorders otherwise-identical candidates and is exposed as a component", () => {
    const a = { ...input({ id: "a", seed: "s" }), relevance: 0.95 };
    const b = { ...input({ id: "b", seed: "s" }), relevance: 0.05 };
    const ranked = rank([b, a]);
    expect(ranked[0]!.providerId).toBe("a");
    expect(ranked[0]!.components.relevance).toBeCloseTo(0.95, 5);
  });

  it("relevance is clamped into [0,1]", () => {
    const [r] = rank([{ ...input({ id: "a", seed: "s" }), relevance: 5 }]);
    expect(r!.components.relevance).toBe(1);
  });
});
