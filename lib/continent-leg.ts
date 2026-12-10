/**
 * Servizio con un capo sul continente che Mario affida di preferenza all'autista
 * "coincidenze": partenze verso aeroporto, Napoli porto, Pompei, Beverello (non la
 * stazione: quelle sono le ondate formula del mattino) e arrivi da stazione o aeroporto.
 * Guarda sia i campi origine/destinazione originali sia il "Da: … | A: …" delle note di
 * import: i campi spesso contengono solo il porto dell'isola, il capo sul continente
 * è nelle note.
 */
export type ContinentLegInput = {
  direction?: string | null;
  notes?: string | null;
  origin_label_raw?: string | null;
  destination_label_raw?: string | null;
  train_arrival_time?: string | null;
};

const DEPARTURE_TARGET = /\b(apt|aeroporto|capodichino|napoli porto|porto napoli|porto di napoli|beverello|pompei)\b/;
const ARRIVAL_SOURCE = /\b(stz|stazione|napoli centrale|apt|aeroporto|capodichino)\b/;

function noteField(notes: string | null | undefined, field: "Da" | "A") {
  const match = String(notes ?? "").match(new RegExp(`(?:^|\\|)\\s*${field}:\\s*([^|]+)`, "i"));
  return match?.[1]?.trim() ?? null;
}

const norm = (value: string | null | undefined) =>
  String(value ?? "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/\s+/g, " ").trim();

export function isContinentLeg(service: ContinentLegInput) {
  const direction = norm(service.direction);
  if (direction === "departure") {
    return DEPARTURE_TARGET.test(norm(service.destination_label_raw)) || DEPARTURE_TARGET.test(norm(noteField(service.notes, "A")));
  }
  if (direction === "arrival") {
    if (service.train_arrival_time) return true;
    return ARRIVAL_SOURCE.test(norm(service.origin_label_raw)) || ARRIVAL_SOURCE.test(norm(noteField(service.notes, "Da")));
  }
  return false;
}
