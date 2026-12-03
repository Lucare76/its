import { describe, expect, it } from "vitest";
import { aggregateLearningHistory, computeLearnedAdjustments, type LearnedPatternRow } from "@/lib/learned-pattern-score";
import { buildPatternKey, extractFeatures } from "@/lib/server/assignment-history";

const P = "navetta_arrivo:Ischia Porto:mattina:*";

describe("computeLearnedAdjustments", () => {
  it("dà un bonus proporzionale alla quota dell'autista nel pattern", () => {
    const rows: LearnedPatternRow[] = [
      { pattern_key: P, driver_profile_id: "mario", total_count: 50, correction_count: 0 },
      { pattern_key: P, driver_profile_id: "ilaria", total_count: 14, correction_count: 0 },
    ];
    const map = computeLearnedAdjustments(rows).get(P)!;
    expect(map.get("mario")).toBe(-39);
    expect(map.get("ilaria")).toBe(-11);
    expect(map.get("mario")!).toBeLessThan(map.get("ilaria")!);
  });

  it("penalizza chi viene scartato spesso", () => {
    const rows: LearnedPatternRow[] = [
      { pattern_key: P, driver_profile_id: "a", total_count: 20, correction_count: 0 },
      { pattern_key: P, driver_profile_id: "b", total_count: 10, correction_count: 10 },
    ];
    const map = computeLearnedAdjustments(rows).get(P)!;
    expect(map.get("a")).toBe(-50);
    expect(map.get("b")).toBe(50);
  });

  it("rispetta le soglie: autista sotto 5 osservazioni senza punteggio ma contato nella quota", () => {
    const rows: LearnedPatternRow[] = [
      { pattern_key: P, driver_profile_id: "a", total_count: 16, correction_count: 0 },
      { pattern_key: P, driver_profile_id: "b", total_count: 4, correction_count: 0 },
    ];
    const map = computeLearnedAdjustments(rows).get(P)!;
    expect(map.has("b")).toBe(false);
    expect(map.get("a")).toBe(-40);
  });

  it("non applica nulla se il tenant ha meno di 20 osservazioni", () => {
    expect(computeLearnedAdjustments([{ pattern_key: P, driver_profile_id: "a", total_count: 10, correction_count: 0 }]).size).toBe(0);
  });
});

describe("aggregateLearningHistory", () => {
  const features = (extra: Record<string, unknown> = {}) => ({ pattern_key: P, ...extra });

  it("conta la conferma del piano come scelta dell'autista proposto", () => {
    const rows = aggregateLearningHistory([{ change_type: "driver_swap", features: features({ source: "assignment_engine_confirm_all" }), from_driver_profile_id: null, to_driver_profile_id: "mario" }]);
    expect(rows).toEqual([{ pattern_key: P, driver_profile_id: "mario", total_count: 1, correction_count: 0 }]);
  });

  it("riassegnazione manuale: scelto il nuovo, scartato quello proposto dal piano", () => {
    const rows = aggregateLearningHistory([{
      change_type: "driver_swap",
      features: features({ source: "assignment_engine_manual_reassign", candidates: [{ driver_profile_id: "proposto", score: 1, rank: 1, hard_ok: true }] }),
      from_driver_profile_id: null,
      to_driver_profile_id: "scelto",
    }]);
    expect(rows).toContainEqual({ pattern_key: P, driver_profile_id: "scelto", total_count: 1, correction_count: 0 });
    expect(rows).toContainEqual({ pattern_key: P, driver_profile_id: "proposto", total_count: 1, correction_count: 1 });
  });

  it("cambio autista: corregge chi viene sostituito senza contarlo due volte", () => {
    const rows = aggregateLearningHistory([
      { change_type: "auto_assign_accepted", features: features(), from_driver_profile_id: null, to_driver_profile_id: "a" },
      { change_type: "driver_swap", features: features({ source: "assignment_engine_manual_reassign", candidates: [{ driver_profile_id: "a", score: 1, rank: 1, hard_ok: true }] }), from_driver_profile_id: "a", to_driver_profile_id: "b" },
    ]);
    expect(rows).toContainEqual({ pattern_key: P, driver_profile_id: "a", total_count: 2, correction_count: 1 });
    expect(rows).toContainEqual({ pattern_key: P, driver_profile_id: "b", total_count: 1, correction_count: 0 });
  });

  it("ignora cambi solo mezzo e righe senza pattern", () => {
    expect(aggregateLearningHistory([
      { change_type: "vehicle_binding", features: features(), from_driver_profile_id: null, to_driver_profile_id: "a" },
      { change_type: "driver_swap", features: {}, from_driver_profile_id: null, to_driver_profile_id: "a" },
    ])).toEqual([]);
  });
});

describe("buildPatternKey", () => {
  it("usa lo stesso formato di Auto assegna e lascia la nave a *", () => {
    expect(buildPatternKey({ direction: "arrival", isNavetta: true, zone: "Ischia Porto", time: "08:10" })).toBe(P);
    expect(extractFeatures({ serviceDate: "2026-10-18", changeType: "driver_swap", direction: "arrival", isNavetta: true, zone: "Ischia Porto", time: "08:10", vessel: "MEDMAR" }).pattern_key).toBe(P);
  });
});
