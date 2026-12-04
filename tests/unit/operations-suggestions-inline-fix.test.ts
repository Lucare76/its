import { describe, expect, it } from "vitest";
import { generateSuggestions } from "@/lib/operations-suggestions";
import type { Hotel, Service } from "@/lib/types";

const NOW = new Date("2026-08-16T10:00:00.000Z");

function svc(id: string, overrides: Partial<Service> = {}): Service {
  return {
    id, tenant_id: "t", date: "2026-08-16", time: "10:00", direction: "arrival", vessel: "Alilauro", pax: 2,
    hotel_id: "h-ok", customer_name: `Cliente ${id}`, phone: "3331234567", notes: "", status: "new", is_draft: false,
    ...overrides,
  } as Service;
}

function hotel(id: string, overrides: Partial<Hotel> = {}): Hotel {
  return { id, tenant_id: "t", name: `Hotel ${id}`, address: "Via Roma 1", lat: 40.73, lng: 13.9, zone: "Ischia Porto", geo_status: "verified", ...overrides } as Hotel;
}

describe("suggerimenti correggibili dal cruscotto", () => {
  it("il telefono mancante è correggibile direttamente dalla guida", () => {
    const suggestions = generateSuggestions({ services: [svc("s1", { phone: "", phone_e164: null } as Partial<Service>)], assignments: [], hotels: [hotel("h-ok")], now: NOW });
    const phone = suggestions.find((s) => s.title === "Telefono cliente mancante");
    expect(phone?.action_payload).toMatchObject({ action: "open_service", service_id: "s1", inline_fix: "phone" });
  });

  it("descrive il problema dell'hotel invece di 'geocoding verified'", () => {
    const suggestions = generateSuggestions({ services: [svc("s1", { hotel_id: "h-miss" })], assignments: [], hotels: [hotel("h-miss", { geo_status: "missing", lat: null, lng: null } as Partial<Hotel>)], now: NOW });
    const geo = suggestions.find((s) => s.type === "geo_issue");
    expect(geo?.description).toContain("mancano le coordinate");
    expect(geo?.description).not.toContain("geocoding");
  });

  it("non segnala ogni giorno un hotel di Napoli con coordinate verificate", () => {
    const naples = hotel("h-na", { name: "Ramada by Wyndham Naples", address: "Via Galileo Ferraris, Napoli", zone: "Napoli", lat: 40.848, lng: 14.27 } as Partial<Hotel>);
    const suggestions = generateSuggestions({ services: [svc("s1", { hotel_id: "h-na" })], assignments: [], hotels: [naples], now: NOW });
    expect(suggestions.filter((s) => s.type === "geo_issue")).toHaveLength(0);
  });

  it("stessa regola della pagina Hotel: coordinate verificate a mano non danno avviso anche con zona incoerente", () => {
    const verified = hotel("h-v", {
      name: "HOTEL CASTIGLIONE VILLAGE", zone: "Forio", lat: 40.7425, lng: 13.9405,
      geo_status: "verified", geo_source: "manual", geo_accuracy: "rooftop", geo_verified_at: "2026-11-01T10:00:00Z",
    } as Partial<Hotel>);
    const suggestions = generateSuggestions({ services: [svc("s1", { hotel_id: "h-v" })], assignments: [], hotels: [verified], now: NOW });
    expect(suggestions.filter((s) => s.type === "geo_issue")).toHaveLength(0);
  });
});
