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
