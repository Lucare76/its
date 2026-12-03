/**
 * Punteggi appresi dalle scelte degli operatori (pura, senza DB).
 *
 * total_count      = volte in cui l'autista è stato scelto + volte in cui è stato scartato
 * correction_count = volte in cui è stato scartato (sostituito o proposta cambiata)
 *
 * Il punteggio è "più basso = migliore" come nel planner globale:
 * - bonus proporzionale alla quota di scelte dell'autista dentro il pattern
 *   (chi fa 50 servizi su 64 vale più di chi ne fa 14 su 64);
 * - penalità proporzionale alla quota di volte in cui è stato scartato.
 */
export type LearnedPatternRow = {
  pattern_key: string;
  driver_profile_id: string;
  total_count: number;
  correction_count: number;
};

export const LEARNED_MIN_OBSERVATIONS_PER_DRIVER = 5;
export const LEARNED_MIN_TENANT_OBSERVATIONS = 20;
export const LEARNED_MAX_ADJUSTMENT = 50;

function accepted(row: LearnedPatternRow) {
  return Math.max(0, row.total_count - row.correction_count);
}

export function computeLearnedAdjustments(
  rows: LearnedPatternRow[],
  options: { minPerDriver?: number; minTenant?: number; max?: number } = {}
): Map<string, Map<string, number>> {
  const minPerDriver = options.minPerDriver ?? LEARNED_MIN_OBSERVATIONS_PER_DRIVER;
  const minTenant = options.minTenant ?? LEARNED_MIN_TENANT_OBSERVATIONS;
  const max = options.max ?? LEARNED_MAX_ADJUSTMENT;
  const result = new Map<string, Map<string, number>>();

  const tenantTotal = rows.reduce((sum, row) => sum + Math.max(0, row.total_count), 0);
  if (tenantTotal < minTenant) return result;

  const acceptedByPattern = new Map<string, number>();
  for (const row of rows) {
    acceptedByPattern.set(row.pattern_key, (acceptedByPattern.get(row.pattern_key) ?? 0) + accepted(row));
  }

  for (const row of rows) {
    if (row.total_count < minPerDriver) continue;
    const patternAccepted = acceptedByPattern.get(row.pattern_key) ?? 0;
    const share = patternAccepted > 0 ? accepted(row) / patternAccepted : 0;
    const rejectRate = row.total_count > 0 ? Math.min(1, row.correction_count / row.total_count) : 0;
    const adjustment = Math.round(max * rejectRate) - Math.round(max * share);
    if (adjustment === 0) continue;
    const drivers = result.get(row.pattern_key) ?? new Map<string, number>();
    drivers.set(row.driver_profile_id, adjustment);
    result.set(row.pattern_key, drivers);
  }
  return result;
}

/** Riga di storico come letta da driver_assignment_history. */
export type LearningHistoryRow = {
  change_type: string;
  features: Record<string, unknown> | null;
  from_driver_profile_id: string | null;
  to_driver_profile_id: string | null;
};

const MANUAL_REASSIGN_SOURCE = "assignment_engine_manual_reassign";

function proposedDriver(features: Record<string, unknown> | null): string | null {
  if (!features || features.source !== MANUAL_REASSIGN_SOURCE) return null;
  const candidates = features.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = candidates[0] as { driver_profile_id?: unknown } | null;
  return typeof first?.driver_profile_id === "string" ? first.driver_profile_id : null;
}

/**
 * Aggrega lo storico in conteggi (pattern, autista).
 * - scelto: l'autista che riceve il servizio (Auto assegna applicato, conferma
 *   del piano, riassegnazione, cambio autista, import della lista con autisti);
 * - scartato: l'autista sostituito, e in Assegnazione Intelligente l'autista
 *   proposto dal piano quando l'operatore ne sceglie un altro.
 */
export function aggregateLearningHistory(rows: LearningHistoryRow[]): LearnedPatternRow[] {
  const chosen = new Map<string, number>();
  const rejected = new Map<string, number>();
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

  for (const row of rows) {
    if (row.change_type !== "auto_assign_accepted" && row.change_type !== "driver_swap") continue;
    const patternKey = typeof row.features?.pattern_key === "string" ? row.features.pattern_key : null;
    if (!patternKey) continue;
    const to = row.to_driver_profile_id;
    const from = row.change_type === "driver_swap" ? row.from_driver_profile_id : null;
    if (to) bump(chosen, `${patternKey}|||${to}`);
    if (from && from !== to) bump(rejected, `${patternKey}|||${from}`);
    const proposed = proposedDriver(row.features);
    if (proposed && proposed !== to && proposed !== from) bump(rejected, `${patternKey}|||${proposed}`);
  }

  const keys = new Set([...chosen.keys(), ...rejected.keys()]);
  return Array.from(keys).map((key) => {
    const [pattern_key, driver_profile_id] = key.split("|||") as [string, string];
    const corrections = rejected.get(key) ?? 0;
    return { pattern_key, driver_profile_id, total_count: (chosen.get(key) ?? 0) + corrections, correction_count: corrections };
  });
}
