/**
 * Avvisi email per i documenti aziendali (20 giorni, 7 giorni, giorno stesso).
 * Chiamato dal cron giornaliero vehicle-expiry-check. Se la migrazione 0313
 * non è ancora applicata non fa nulla e non blocca gli avvisi dei mezzi.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendEmail } from "@/lib/server/send-email";
import { emailButton, emailDataTable, emailHighlightBox, emailHtml, fmtDate } from "@/lib/server/email-layout";
import {
  COMPANY_DOC_LABEL, companyAlertKey, companyAlertSubject, planCompanyDocumentAlerts,
  type CompanyDocCandidate, type CompanyDocType, type PlannedCompanyAlert,
} from "@/lib/company-documents";

const APP_URL = "https://ischia-transfer.vercel.app";
const MAX_PER_RUN = 20;

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildHtml(alert: PlannedCompanyAlert): string {
  const kind = COMPANY_DOC_LABEL[alert.docType];
  const status = alert.daysLeft > 0
    ? `scade tra <strong>${alert.daysLeft} ${alert.daysLeft === 1 ? "giorno" : "giorni"}</strong>`
    : alert.daysLeft === 0 ? "<strong>scade oggi</strong>" : `<strong>è scaduto da ${-alert.daysLeft} giorni</strong>`;
  return emailHtml(`
    <p>Documento aziendale <strong>${esc(alert.title)}</strong>: ${status}.</p>
    ${emailDataTable([
      ["Documento", esc(alert.title)],
      ["Tipo", esc(kind)],
      ["Scadenza", fmtDate(alert.expiryDate)],
    ])}
    ${alert.stage === "d0" ? emailHighlightBox("Se è già stato rinnovato, carica il nuovo documento e aggiorna la scadenza nel gestionale.", "#fff7ed", "#fed7aa") : ""}
    ${emailButton("Apri i documenti aziendali", `${APP_URL}/settings/documenti-aziendali`)}
  `, { title: companyAlertSubject(alert), preheader: `${kind} · ${fmtDate(alert.expiryDate)}` });
}

export type CompanyAlertsResult = {
  ok: boolean;
  skipped?: string;
  alerts: number;
  sent: number;
  failures: string[];
  preview: Array<{ subject: string; stage: string; expiryDate: string }>;
};

export async function runCompanyDocumentAlerts(
  admin: SupabaseClient, today: string, dryRun: boolean, recipients: string[],
): Promise<CompanyAlertsResult> {
  const empty: CompanyAlertsResult = { ok: true, alerts: 0, sent: 0, failures: [], preview: [] };
  const loadDocs = (fields: string) => admin.from("company_documents").select(fields)
    .is("archived_at", null).not("expiry_date", "is", null);
  let [docsRes, sentRes] = await Promise.all([
    loadDocs("id, tenant_id, doc_type, title, expiry_date, alert_days"),
    admin.from("company_document_alerts_sent").select("document_id, due_date, stage"),
  ]);
  // Migrazione 0315 non ancora applicata: avvisi standard per tutti.
  if (docsRes.error?.code === "42703") docsRes = await loadDocs("id, tenant_id, doc_type, title, expiry_date");
  const error = docsRes.error ?? sentRes.error;
  if (error) {
    // Tabella non ancora creata: si salta senza errore.
    if (error.code === "42P01" || error.code === "PGRST205") return { ...empty, skipped: "migrazione 0313 non applicata" };
    return { ...empty, ok: false, failures: [error.message] };
  }

  const docs: CompanyDocCandidate[] = ((docsRes.data ?? []) as unknown as Array<{ id: string; tenant_id: string; doc_type: CompanyDocType; title: string; expiry_date: string | null; alert_days?: number[] | null }>)
    .map((row) => ({ id: row.id, tenantId: row.tenant_id, docType: row.doc_type, title: row.title, expiryDate: row.expiry_date, alertDays: row.alert_days ?? null }));
  const already = new Set(((sentRes.data ?? []) as Array<{ document_id: string; due_date: string; stage: string }>)
    .map((row) => companyAlertKey(row.document_id, row.due_date, row.stage)));
  const batch = planCompanyDocumentAlerts(docs, today, already).slice(0, MAX_PER_RUN);
  const preview = batch.map((a) => ({ subject: companyAlertSubject(a), stage: a.stage, expiryDate: a.expiryDate }));
  if (dryRun || batch.length === 0) return { ...empty, alerts: batch.length, preview };

  let sent = 0;
  const failures: string[] = [];
  for (const alert of batch) {
    const result = await sendEmail({ to: recipients, subject: companyAlertSubject(alert), html: buildHtml(alert) });
    if (!result.ok) { failures.push(`${companyAlertSubject(alert)}: ${result.error ?? "errore invio"}`); continue; }
    if (result.skipped) continue;
    const { error: insertError } = await admin.from("company_document_alerts_sent").insert({
      tenant_id: alert.tenantId, document_id: alert.id, due_date: alert.expiryDate, stage: alert.stage,
    });
    if (insertError && insertError.code !== "23505") failures.push(`${companyAlertSubject(alert)}: inviata ma non registrata (${insertError.message})`);
    sent += 1;
  }
  return { ok: failures.length === 0, alerts: batch.length, sent, failures, preview };
}
