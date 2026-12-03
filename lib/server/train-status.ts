/**
 * Stato in tempo reale di un treno in arrivo a Napoli.
 *
 * Fonti NON ufficiali (le stesse dei siti pubblici), verificate il 3/12/2026:
 *  - Trenitalia: ViaggiaTreno (solo http, https reindirizza su http)
 *      /cercaNumeroTrenoTrenoAutocomplete/<numero>  → "9613 - MILANO CENTRALE - 03/12/26|9613-S01700-<ms>"
 *      /andamentoTreno/<codStazOrigine>/<numero>/<ms> → JSON con fermate[].{stazione,id,arrivo_teorico,ritardo}
 *  - Italo: italoinviaggio.italotreno.com
 *      /api/RicercaTrenoService?&TrainNumber=<numero> → { IsEmpty, TrainSchedule: { Distruption.DelayAmount, ... } }
 *        IsEmpty=true quando il treno non è ancora in viaggio.
 * Possono cambiare senza avviso: ogni errore diventa state "error", mai un ritardo inventato.
 */
import { addMinutes, type TrainOperator } from "@/lib/train-reference";

export type TrainStatus =
  | { state: "ok"; delayMin: number; cancelled: boolean; station: string; scheduledArrival: string | null; expectedArrival: string | null }
  | { state: "not_running" | "not_found" | "error"; detail?: string };

const VIAGGIATRENO = "http://www.viaggiatreno.it/infomobilita/resteasy/viaggiatreno";
const ITALO = "https://italoinviaggio.italotreno.com/api";
const TIMEOUT_MS = 8000;
const NAPOLI_CODES_TRENITALIA = ["S09218", "S09988", "S09220"]; // Centrale, Afragola, Garibaldi
const NAPOLI_CODES_ITALO = ["NAC", "NAF"]; // Napoli Centrale, Napoli Afragola

async function get(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: "application/json, text/plain" }, cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function romeTime(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  return new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
}

// ── Trenitalia ────────────────────────────────────────────────────────────

export function parseTrenitaliaAutocomplete(text: string): Array<{ number: string; originCode: string; dateMs: string }> {
  return text
    .split("\n")
    .map((line) => line.split("|")[1]?.trim() ?? "")
    .map((key) => key.split("-"))
    .filter((parts) => parts.length === 3 && /^\d+$/.test(parts[0]!) && /^S\d+$/.test(parts[1]!) && /^\d+$/.test(parts[2]!))
    .map(([number, originCode, dateMs]) => ({ number: number!, originCode: originCode!, dateMs: dateMs! }));
}

type TrenitaliaStop = { stazione?: string; id?: string; arrivo_teorico?: number | null; ritardo?: number | null; ritardoArrivo?: number | null; actualFermataType?: number };
type TrenitaliaAndamento = { ritardo?: number | null; provvedimento?: number | null; fermate?: TrenitaliaStop[]; fermateSoppresse?: unknown };

export function trenitaliaNapoliStatus(json: TrenitaliaAndamento): TrainStatus {
  const stops = Array.isArray(json.fermate) ? json.fermate : [];
  const napoli =
    NAPOLI_CODES_TRENITALIA.map((code) => stops.find((stop) => stop.id === code)).find(Boolean) ??
    stops.find((stop) => /NAPOLI/i.test(stop.stazione ?? ""));
  if (!napoli) return { state: "not_found", detail: "il treno non ferma a Napoli" };
  const delayMin = Math.max(0, Math.round(Number(napoli.ritardoArrivo ?? napoli.ritardo ?? json.ritardo ?? 0) || 0));
  // provvedimento 1 = treno soppresso; actualFermataType 3 = fermata soppressa
  const cancelled = json.provvedimento === 1 || napoli.actualFermataType === 3;
  const scheduledArrival = romeTime(napoli.arrivo_teorico ?? null);
  return {
    state: "ok",
    delayMin,
    cancelled,
    station: napoli.stazione ?? "NAPOLI",
    scheduledArrival,
    expectedArrival: scheduledArrival ? addMinutes(scheduledArrival, delayMin) : null,
  };
}

export async function fetchTrenitaliaStatus(number: string): Promise<TrainStatus> {
  try {
    const candidates = parseTrenitaliaAutocomplete(await get(`${VIAGGIATRENO}/cercaNumeroTrenoTrenoAutocomplete/${encodeURIComponent(number)}`));
    if (candidates.length === 0) return { state: "not_found" };
    let last: TrainStatus = { state: "not_found" };
    for (const candidate of candidates.slice(0, 3)) {
      const json = JSON.parse(await get(`${VIAGGIATRENO}/andamentoTreno/${candidate.originCode}/${candidate.number}/${candidate.dateMs}`)) as TrenitaliaAndamento;
      last = trenitaliaNapoliStatus(json);
      if (last.state === "ok") return last;
    }
    return last;
  } catch (err) {
    return { state: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

// ── Italo ─────────────────────────────────────────────────────────────────

type ItaloStop = { LocationCode?: string; LocationDescription?: string; EstimatedArrivalTime?: string | null };
type ItaloTrain = {
  IsEmpty?: boolean;
  TrainSchedule?: {
    ArrivalStation?: string;
    ArrivalStationDescription?: string;
    ArrivalDate?: string | null;
    Distruption?: { DelayAmount?: number | null } | null;
    StazioniFerme?: ItaloStop[];
  } | null;
};

export function italoNapoliStatus(json: ItaloTrain): TrainStatus {
  const schedule = json.TrainSchedule;
  if (json.IsEmpty || !schedule) return { state: "not_running" };
  const delayMin = Math.max(0, Math.round(Number(schedule.Distruption?.DelayAmount ?? 0) || 0));
  let station: string | null = null;
  let scheduledArrival: string | null = null;
  if (schedule.ArrivalStation && NAPOLI_CODES_ITALO.includes(schedule.ArrivalStation)) {
    station = schedule.ArrivalStationDescription ?? "Napoli";
    scheduledArrival = schedule.ArrivalDate ?? null;
  } else {
    const stop = (schedule.StazioniFerme ?? []).find((s) => s.LocationCode && NAPOLI_CODES_ITALO.includes(s.LocationCode));
    if (stop) {
      station = stop.LocationDescription ?? "Napoli";
      scheduledArrival = stop.EstimatedArrivalTime ?? null;
    }
  }
  if (!station) return { state: "not_found", detail: "il treno non ferma a Napoli" };
  const valid = scheduledArrival && /^\d{1,2}:\d{2}$/.test(scheduledArrival) ? scheduledArrival : null;
  return {
    state: "ok",
    delayMin,
    cancelled: false, // la fonte Italo non espone in modo affidabile le soppressioni
    station,
    scheduledArrival: valid,
    expectedArrival: valid ? addMinutes(valid, delayMin) : null,
  };
}

export async function fetchItaloStatus(number: string): Promise<TrainStatus> {
  try {
    return italoNapoliStatus(JSON.parse(await get(`${ITALO}/RicercaTrenoService?&TrainNumber=${encodeURIComponent(number)}`)) as ItaloTrain);
  } catch (err) {
    return { state: "error", detail: err instanceof Error ? err.message : String(err) };
  }
}

export function fetchTrainStatus(operator: TrainOperator, number: string): Promise<TrainStatus> {
  return operator === "italo" ? fetchItaloStatus(number) : fetchTrenitaliaStatus(number);
}
