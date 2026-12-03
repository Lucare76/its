import { inferZoneFromText } from "@/lib/hotel-geocoding";

/**
 * Zona operativa di un servizio, condivisa tra Auto assegna e lo storico delle
 * assegnazioni: la stessa funzione deve produrre la chiave del pattern appreso
 * sia quando lo si registra sia quando lo si legge, altrimenti i dati non si
 * incontrano.
 */
export type OperationalZoneHotel = {
  name?: string | null;
  address?: string | null;
  zone?: string | null;
};

export function normalizedPlace(value: string | null | undefined) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function operationalZoneFromText(value: string | null | undefined): string | null {
  const text = normalizedPlace(value);
  if (!text) return null;
  if (text.includes("san nicola") || text.includes("parroco d abundo") || text.includes("panza")) return "Forio";
  if (text.includes("mortella") || text === "la villa" || text.includes("hotel la villa")) return "Forio";
  if (text.includes("nitrodi")) return "Barano";
  if (text.includes("sant angelo")) return "Serrara Fontana";
  if (text.includes("casamicciola")) return "Casamicciola";
  if (text.includes("lacco")) return "Lacco Ameno";
  if (text.includes("forio")) return "Forio";
  if (
    text.includes("ischia") ||
    text.includes("piazzale trieste") ||
    text.includes("caffe del direttore") ||
    text.includes("president") ||
    text.includes("parco aurora") ||
    text.includes("re ferdinando") ||
    text.includes("felix") ||
    text.includes("cristallo")
  ) return "Ischia Porto";
  return inferZoneFromText(value ?? "");
}

export function hotelOperationalZone(hotel: OperationalZoneHotel | null | undefined) {
  if (!hotel) return null;
  const knownOperationalZone = operationalZoneFromText([hotel.name, hotel.address].filter(Boolean).join(" "));
  return knownOperationalZone
    ?? inferZoneFromText(hotel.zone ?? "")
    ?? operationalZoneFromText(hotel.address)
    ?? operationalZoneFromText(hotel.name);
}

export function serviceOperationalZoneFrom(hotel: OperationalZoneHotel | null | undefined, meetingPoint: string | null | undefined) {
  return hotelOperationalZone(hotel) ?? operationalZoneFromText(meetingPoint);
}
