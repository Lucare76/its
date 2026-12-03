import type { SupabaseClient } from "@supabase/supabase-js";
import {
  aggregateLearningHistory,
  type LearnedPatternRow,
  type LearningHistoryRow,
} from "@/lib/learned-pattern-score";

export type LearnedPattern = LearnedPatternRow;

const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

/**
 * Supabase restituisce al massimo 1000 righe per richiesta: senza paginare,
 * oltre quella soglia lo storico verrebbe troncato in silenzio.
 */
async function selectAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE_SIZE;
    const { data, error } = await fetchPage(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = (data as T[] | null) ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Tutti i pattern del tenant. Le soglie minime (per autista e per tenant) sono
 * applicate da computeLearnedAdjustments, che ha bisogno anche delle righe
 * sotto soglia per calcolare la quota di ogni autista nel pattern.
 */
export async function loadLearnedPatterns(
  admin: SupabaseClient,
  tenantId: string
): Promise<LearnedPattern[]> {
  try {
    return await selectAllPages<LearnedPattern>((from, to) =>
      admin
        .from("assignment_learned_patterns")
        .select("pattern_key, driver_profile_id, total_count, correction_count")
        .eq("tenant_id", tenantId)
        .order("id", { ascending: true })
        .range(from, to)
    );
  } catch {
    return [];
  }
}

export async function updateLearnedPatterns(
  admin: SupabaseClient,
  tenantId: string
): Promise<{ upserted: number }> {
  let history: LearningHistoryRow[];
  try {
    history = await selectAllPages<LearningHistoryRow>((from, to) =>
      admin
        .from("driver_assignment_history")
        .select("change_type, features, from_driver_profile_id, to_driver_profile_id")
        .eq("tenant_id", tenantId)
        .in("change_type", ["auto_assign_accepted", "driver_swap"])
        .order("id", { ascending: true })
        .range(from, to)
    );
  } catch (err) {
    throw new Error(`Errore caricamento history: ${err instanceof Error ? err.message : String(err)}`);
  }

  const aggregated = aggregateLearningHistory(history);
  if (aggregated.length === 0) return { upserted: 0 };

  const now = new Date().toISOString();
  const rows = aggregated.map((row) => ({ tenant_id: tenantId, ...row, last_updated_at: now }));

  const { error } = await admin
    .from("assignment_learned_patterns")
    .upsert(rows, { onConflict: "tenant_id,pattern_key,driver_profile_id" });

  if (error) throw new Error(`Errore upsert pattern: ${error.message}`);

  return { upserted: rows.length };
}
