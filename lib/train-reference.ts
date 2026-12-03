/**
 * Riconosce il treno di un servizio di arrivo in stazione.
 *
 * Fonti, in ordine:
 *  1. train_arrival_number (email agenzie): "ITA 9998", "FR 9613", "REGIONALE 5578"
 *  2. note dell'import Excel di Mario quando il servizio parte dalla stazione:
 *     "... | Da: stz | Flight: fr 9613 | ..."
 *
 * "ITA" nei servizi di stazione è sempre Italo (codice usato dalle agenzie).
 * Testi senza numero ("italo da torino", "treno", "FLIXBUS") restano senza monitoraggio.
 */
export type TrainOperator = "italo" | "trenitalia";

export type TrainReference = {
  operator: TrainOperator;
  number: string;
  label: string;
};

const ITALO = /\b(?:ITALO|ITA|NTV)\s*\.?\s*(\d{4})\b/;
const TRENITALIA =
  /\b(?:FR|FS|FA|FB|FRECCIA[A-Z]*|IC|ICN|INTERCITY|REG|REGIONALE|RV|TRENITALIA|EC|EN)\s*\.?\s*(\d{3,5})\b/;

export function parseTrainReference(text: string | null | undefined): TrainReference | null {
  const value = String(text ?? "").toUpperCase().replace(/\s+/g, " ").trim();
  if (!value) return null;
  const italo = value.match(ITALO);
  if (italo?.[1]) return { operator: "italo", number: italo[1], label: `Italo ${italo[1]}` };
  const trenitalia = value.match(TRENITALIA);
  if (trenitalia?.[1]) return { operator: "trenitalia", number: trenitalia[1], label: `Trenitalia ${trenitalia[1]}` };
  return null;
}

export function notesField(notes: string | null | undefined, key: string): string {
  const match = String(notes ?? "").match(new RegExp(`(?:^|\\|)\\s*${key}:\\s*([^|]*)`, "i"));
  return match?.[1]?.trim() ?? "";
}

const STATION = /\bstz\b|stazion|centrale|garibaldi|afragola/i;

export type TrainServiceInput = {
  direction?: string | null;
  time?: string | null;
  train_arrival_number?: string | null;
  train_arrival_time?: string | null;
  transport_code?: string | null;
  notes?: string | null;
};

/** Treno e orario previsto di arrivo in stazione per un servizio di arrivo, se riconoscibili. */
export function serviceTrainArrival(service: TrainServiceInput): (TrainReference & { scheduledTime: string | null }) | null {
  if (service.direction !== "arrival") return null;
  const fromField = parseTrainReference(service.train_arrival_number);
  if (fromField) return { ...fromField, scheduledTime: hhmm(service.train_arrival_time) ?? hhmm(service.time) };

  const from = `${notesField(service.notes, "Da")} ${notesField(service.notes, "Origine")}`;
  if (!STATION.test(from)) return null;
  const fromNotes = parseTrainReference(`${notesField(service.notes, "Flight")} ${service.transport_code ?? ""}`);
  return fromNotes ? { ...fromNotes, scheduledTime: hhmm(service.time) } : null;
}

export function hhmm(value: string | null | undefined): string | null {
  const match = String(value ?? "").match(/^(\d{1,2}):(\d{2})/);
  return match ? `${match[1]!.padStart(2, "0")}:${match[2]}` : null;
}

export function minutesOf(value: string | null | undefined): number | null {
  const time = hhmm(value);
  if (!time) return null;
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

export function addMinutes(time: string, minutes: number): string {
  const total = (((minutesOf(time) ?? 0) + minutes) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * Quando mandare la mail:
 * - primo avviso quando il ritardo raggiunge la soglia (15 min);
 * - nuovo avviso solo se peggiora di almeno 20 minuti rispetto all'ultimo avviso;
 * - sempre per una soppressione non ancora segnalata.
 */
export const TRAIN_DELAY_THRESHOLD_MIN = 15;
export const TRAIN_DELAY_STEP_MIN = 20;

export function shouldNotifyTrainDelay(
  previous: { lastDelayMin: number | null; cancelledNotified: boolean } | null,
  current: { delayMin: number; cancelled: boolean }
): boolean {
  if (current.cancelled) return !previous?.cancelledNotified;
  if (current.delayMin < TRAIN_DELAY_THRESHOLD_MIN) return false;
  if (!previous || previous.lastDelayMin === null) return true;
  return current.delayMin >= previous.lastDelayMin + TRAIN_DELAY_STEP_MIN;
}
