/**
 * Documenti aziendali (DURC, REN, visura...) e piano degli avvisi email:
 * 20 giorni prima, 7 giorni prima e il giorno della scadenza.
 */

export const COMPANY_DOC_TYPES = [
  "durc", "ren", "visura", "licenza", "albo_autotrasporto", "assicurazione", "antimafia", "altro",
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
  altro: "Altro documento",
};

export type CompanyAlertStage = "d20" | "d7" | "d0";

/** Dopo la scadenza l'ultimo avviso parte ancora per qualche giorno (cron saltato). */
const LATE_DAYS = 7;

export function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

/** Fase dovuta oggi, o null se non è il momento di avvisare. */
export function companyAlertStage(daysLeft: number): CompanyAlertStage | null {
  if (daysLeft < -LATE_DAYS) return null;
  if (daysLeft <= 0) return "d0";
  if (daysLeft <= 7) return "d7";
  if (daysLeft <= 20) return "d20";
  return null;
}

export type CompanyDocCandidate = {
  id: string;
  tenantId: string;
  docType: CompanyDocType;
  title: string;
  expiryDate: string | null;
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
    const stage = companyAlertStage(daysLeft);
    if (!stage) continue;
    if (alreadySent.has(companyAlertKey(doc.id, doc.expiryDate, stage))) continue;
    planned.push({ ...doc, expiryDate: doc.expiryDate, stage, daysLeft });
  }
  return planned.sort((a, b) => a.daysLeft - b.daysLeft);
}

export function companyAlertSubject(alert: PlannedCompanyAlert): string {
  const name = alert.title || COMPANY_DOC_LABEL[alert.docType];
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
