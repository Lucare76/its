/**
 * Documenti aziendali (DURC, REN, visura...) e piano degli avvisi email:
 * 20 giorni prima, 7 giorni prima e il giorno della scadenza.
 */

export const COMPANY_DOC_TYPES = [
  "durc", "ren", "visura", "licenza", "albo_autotrasporto", "assicurazione", "antimafia",
  "carta_credito", "carta_carburante", "contratto", "altro",
] as const;
export type CompanyDocType = (typeof COMPANY_DOC_TYPES)[number];

export const COMPANY_DOC_LABEL: Record<CompanyDocType, string> = {
  durc: "DURC",
  ren: "REN (Registro Elettronico Nazionale)",
  visura: "Visura camerale",
  licenza: "Licenza / autorizzazione NCC",
  albo_autotrasporto: "Iscrizione Albo Autotrasporto",
  assicurazione: "Polizza aziendale",
  antimafia: "Certificazione antimafia",
  carta_credito: "Carta di credito",
  carta_carburante: "Carta carburante",
  contratto: "Contratto",
  altro: "Altro documento",
};

/** Fase dell'avviso: "d" + giorni prima della scadenza (es. "d20", "d0"). */
/** Tipi per cui si registra chi ha in possesso il documento e in quale periodo. */
export const HOLDER_DOC_TYPES: ReadonlySet<CompanyDocType> = new Set(["carta_credito", "carta_carburante"]);

export type CompanyAlertStage = `d${number}`;

/** Avvisi standard: 20 giorni prima, 7 giorni prima e il giorno stesso. */
export const DEFAULT_ALERT_DAYS = [20, 7, 0] as const;
export const MAX_ALERT_DAYS = 365;
export const MAX_ALERT_COUNT = 6;

/** Dopo la scadenza l'ultimo avviso parte ancora per qualche giorno (cron saltato). */
const LATE_DAYS = 7;

export function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

/** Giorni di avviso validi, unici, dal più lontano al giorno stesso. */
export function normalizeAlertDays(days: readonly number[] | null | undefined): number[] {
  const source = days && days.length > 0 ? days : DEFAULT_ALERT_DAYS;
  const clean = [...new Set(source.map((d) => Math.trunc(Number(d))).filter((d) => Number.isFinite(d) && d >= 0 && d <= MAX_ALERT_DAYS))];
  const sorted = clean.sort((a, b) => b - a).slice(0, MAX_ALERT_COUNT);
  return sorted.length > 0 ? sorted : [...DEFAULT_ALERT_DAYS];
}

/** Legge "60, 30, 10" scritto dall'utente; null se non valido. */
export function parseAlertDaysInput(text: string): number[] | null {
  const parts = text.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_ALERT_COUNT) return null;
  const values = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (values.some((v) => !Number.isFinite(v) || v > MAX_ALERT_DAYS)) return null;
  return [...new Set(values)].sort((a, b) => b - a);
}

export function describeAlertDays(days: readonly number[] | null | undefined): string {
  return normalizeAlertDays(days).map((d) => (d === 0 ? "giorno stesso" : `${d} gg`)).join(", ");
}

/**
 * Fase dovuta oggi: la soglia più vicina già raggiunta. Con soglie [20,7,0]:
 * a 12 giorni "d20", a 5 giorni "d7", a 0 o dopo (fino a 7 giorni) "d0".
 * Se manca la soglia 0, dopo l'ultima soglia non parte altro.
 */
export function companyAlertStage(daysLeft: number, alertDays?: readonly number[] | null): CompanyAlertStage | null {
  const thresholds = normalizeAlertDays(alertDays);
  if (daysLeft < -LATE_DAYS) return null;
  const smallest = thresholds[thresholds.length - 1];
  if (daysLeft < 0) return smallest === 0 ? "d0" : null;
  const reached = thresholds.filter((t) => daysLeft <= t);
  if (reached.length === 0) return null;
  return `d${reached[reached.length - 1]}`;
}

export type CompanyDocCandidate = {
  id: string;
  tenantId: string;
  docType: CompanyDocType;
  vehicleId?: string | null;
  vehicleLabel?: string | null;
  title: string;
  expiryDate: string | null;
  alertDays?: number[] | null;
};

export type PlannedCompanyAlert = CompanyDocCandidate & {
  expiryDate: string;
  stage: CompanyAlertStage;
  daysLeft: number;
};

export function companyAlertKey(documentId: string, dueDate: string, stage: CompanyAlertStage | string): string {
  return `${documentId}|${dueDate}|${stage}`;
}

/**
 * Solo la fase corrente: un documento inserito a 5 giorni dalla scadenza
 * riceve l'avviso dei 7 giorni, non anche quello (ormai superato) dei 20.
 */
export function planCompanyDocumentAlerts(
  docs: CompanyDocCandidate[],
  today: string,
  alreadySent: Set<string>,
): PlannedCompanyAlert[] {
  const planned: PlannedCompanyAlert[] = [];
  for (const doc of docs) {
    if (!doc.expiryDate) continue;
    const daysLeft = daysBetween(today, doc.expiryDate);
    const stage = companyAlertStage(daysLeft, doc.alertDays);
    if (!stage) continue;
    if (alreadySent.has(companyAlertKey(doc.id, doc.expiryDate, stage))) continue;
    planned.push({ ...doc, expiryDate: doc.expiryDate, stage, daysLeft });
  }
  return planned.sort((a, b) => a.daysLeft - b.daysLeft);
}

export function companyAlertSubject(alert: PlannedCompanyAlert): string {
  const name = `${alert.title || COMPANY_DOC_LABEL[alert.docType]}${alert.vehicleLabel ? ` · ${alert.vehicleLabel}` : ""}`;
  if (alert.daysLeft > 0) return `${name}: scade tra ${alert.daysLeft} ${alert.daysLeft === 1 ? "giorno" : "giorni"}`;
  if (alert.daysLeft === 0) return `${name}: scade oggi`;
  return `${name}: scaduto da ${-alert.daysLeft} ${alert.daysLeft === -1 ? "giorno" : "giorni"}`;
}

export type CompanyDocStatus = "expired" | "critical" | "warning" | "ok" | "none";

export function companyDocStatus(expiryDate: string | null, today: string): CompanyDocStatus {
  if (!expiryDate) return "none";
  const left = daysBetween(today, expiryDate);
  if (left < 0) return "expired";
  if (left <= 7) return "critical";
  if (left <= 20) return "warning";
  return "ok";
}

export type DurationUnit = "days" | "months" | "years";
export const DURATION_UNIT_LABEL: Record<DurationUnit, string> = { days: "giorni", months: "mesi", years: "anni" };

/** Durata tipica proposta quando si sceglie "Durata" (modificabile). */
export const DEFAULT_DURATION: Partial<Record<CompanyDocType, { amount: number; unit: DurationUnit }>> = {
  durc: { amount: 120, unit: "days" },
  visura: { amount: 6, unit: "months" },
  assicurazione: { amount: 1, unit: "years" },
  antimafia: { amount: 1, unit: "years" },
};

/**
 * Scadenza = rilascio + durata. Mesi e anni rispettano la fine del mese
 * (31/01 + 1 mese = 28 o 29/02), come si fa per i documenti.
 */
export function addDuration(issuedIso: string, amount: number, unit: DurationUnit): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedIso) || !Number.isInteger(amount) || amount <= 0 || amount > 3650) return null;
  const [y, m, d] = issuedIso.split("-").map(Number);
  if (unit === "days") {
    const date = new Date(Date.UTC(y, m - 1, d + amount));
    return date.toISOString().slice(0, 10);
  }
  const months = unit === "years" ? amount * 12 : amount;
  const targetMonthIndex = m - 1 + months;
  const ty = y + Math.floor(targetMonthIndex / 12);
  const tm = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(d, lastDay))).toISOString().slice(0, 10);
}
