import { describe, expect, it } from "vitest";
import { inboxReviewPayload, needsInboxReview, type InboxReviewProjection } from "@/lib/inbox-review";

// Simula cosa restituisce PostgREST con "parsed_json->campo": il valore JSON
// tipizzato oppure null se il campo (o parsed_json stesso) manca.
function project(parsedJson: unknown): InboxReviewProjection {
  const obj = parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)
    ? (parsedJson as Record<string, unknown>)
    : {};
  const pdf = obj.pdf_import && typeof obj.pdf_import === "object" && !Array.isArray(obj.pdf_import)
    ? (obj.pdf_import as Record<string, unknown>)
    : {};
  return {
    id: "e1",
    review_status: obj.review_status ?? null,
    linked_service_id: obj.linked_service_id ?? null,
    draft_service_id: obj.draft_service_id ?? null,
    pdf_linked_service_id: pdf.linked_service_id ?? null,
  };
}

const cases: Array<[string, unknown]> = [
  ["null", null],
  ["stringa", "testo"],
  ["array", [1, 2]],
  ["oggetto vuoto", {}],
  ["confermata", { review_status: "confirmed" }],
  ["pronta operativa", { review_status: "ready_operational" }],
  ["stato numerico", { review_status: 5 }],
  ["collegata", { linked_service_id: "11111111-1111-1111-1111-111111111111" }],
  ["id collegato non stringa", { linked_service_id: 42 }],
  ["bozza", { draft_service_id: "22222222-2222-2222-2222-222222222222" }],
  ["pdf collegato", { pdf_import: { linked_service_id: "33333333-3333-3333-3333-333333333333" } }],
  ["pdf senza collegamento", { pdf_import: { status: "parsed" } }],
  ["pdf_import non oggetto", { pdf_import: "x" }],
  ["in revisione con altri campi", { review_status: "needs_review", subject: "Arrivi", body: "…" }],
];

describe("proiezione minima dell'inbox", () => {
  it.each(cases)("dà lo stesso esito del payload completo: %s", (_label, parsedJson) => {
    expect(needsInboxReview(inboxReviewPayload(project(parsedJson)))).toBe(needsInboxReview(parsedJson));
  });
});
