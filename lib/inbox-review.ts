import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Proiezione PostgREST minima per contare le email da revisionare senza
 * scaricare l'intero parsed_json. "->" (non "->>") mantiene il tipo JSON,
 * così needsInboxReview vede gli stessi valori del payload completo.
 */
export const INBOX_REVIEW_PROJECTION =
  "id, review_status:parsed_json->review_status, linked_service_id:parsed_json->linked_service_id, draft_service_id:parsed_json->draft_service_id, pdf_linked_service_id:parsed_json->pdf_import->linked_service_id";

export type InboxReviewProjection = {
  id: string;
  review_status: unknown;
  linked_service_id: unknown;
  draft_service_id: unknown;
  pdf_linked_service_id: unknown;
};

/** Ricostruisce dalla proiezione l'oggetto che needsInboxReview si aspetta. */
export function inboxReviewPayload(row: InboxReviewProjection): Record<string, unknown> {
  return {
    review_status: row.review_status,
    linked_service_id: row.linked_service_id,
    draft_service_id: row.draft_service_id,
    pdf_import: { linked_service_id: row.pdf_linked_service_id },
  };
}

export function needsInboxReview(parsedJson: unknown): boolean {
  if (!parsedJson || typeof parsedJson !== "object") return true;
  const payload = parsedJson as Record<string, unknown>;
  const reviewStatus = typeof payload.review_status === "string" ? payload.review_status : null;
  const linkedServiceId = typeof payload.linked_service_id === "string" ? payload.linked_service_id : null;
  const draftServiceId = typeof payload.draft_service_id === "string" ? payload.draft_service_id : null;

  if (reviewStatus === "confirmed" || reviewStatus === "ready_operational") return false;
  if (linkedServiceId) return false;
  const pdfImport = typeof payload.pdf_import === "object" && payload.pdf_import !== null ? payload.pdf_import as Record<string, unknown> : null;
  if (typeof pdfImport?.linked_service_id === "string") return false;
  if (draftServiceId) return true;
  return true;
}

/**
 * Conta le email da revisionare direttamente nel database, con gli stessi
 * criteri di needsInboxReview: stato non confermato e nessun servizio
 * collegato (né diretto né da import PDF). Non scarica righe e non viene
 * troncato a 1000 come una select normale.
 */
export async function countInboxToReview(client: SupabaseClient, tenantId: string): Promise<number> {
  const { count, error } = await client
    .from("inbound_emails")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .or("parsed_json->>review_status.is.null,parsed_json->>review_status.not.in.(confirmed,ready_operational)")
    .is("parsed_json->>linked_service_id", null)
    .is("parsed_json->pdf_import->>linked_service_id", null);
  if (error) throw error;
  return count ?? 0;
}
