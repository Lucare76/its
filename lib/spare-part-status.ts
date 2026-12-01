export type SparePartStatus = "available" | "ordered" | "out_of_stock";

/**
 * Stato di un ricambio, calcolato dalle quantità (non più scelto a mano):
 * - almeno un pezzo in magazzino → Disponibile
 * - nessuno in magazzino ma pezzi in ordine → Ordinato
 * - nessuno in magazzino né in ordine → Esaurito
 */
export function deriveSparePartStatus(quantityOnHand: number, quantityOrdered: number): SparePartStatus {
  if (quantityOnHand > 0) return "available";
  if (quantityOrdered > 0) return "ordered";
  return "out_of_stock";
}

export const SPARE_PART_STATUS_LABEL: Record<SparePartStatus, string> = {
  available: "Disponibile",
  ordered: "Ordinato",
  out_of_stock: "Esaurito",
};
