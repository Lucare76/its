import type { SupabaseClient } from "@supabase/supabase-js";
import { serviceOperationalZoneFrom } from "@/lib/operational-zone";

type PatternZoneService = { hotel_id?: unknown; meeting_point?: unknown };
type HotelZoneRow = { id: string; name: string | null; address: string | null; zone: string | null };

/**
 * Zone usate nella chiave del pattern appreso, calcolate come in Auto assegna
 * (zona dell'hotel, poi zona operativa dedotta da hotel o punto d'incontro).
 * Una sola query per tutti gli hotel. Best-effort: non lancia mai; senza
 * hotel ricade sulla zona dedotta dal punto d'incontro.
 */
export async function loadPatternZones(
  admin: SupabaseClient,
  tenantId: string,
  services: PatternZoneService[]
): Promise<Array<string | null>> {
  const hotelIds = Array.from(new Set(services
    .map((service) => (typeof service.hotel_id === "string" ? service.hotel_id : null))
    .filter((id): id is string => Boolean(id))));
  const hotels = new Map<string, HotelZoneRow>();
  if (hotelIds.length > 0) {
    try {
      const { data } = await admin
        .from("hotels")
        .select("id, name, address, zone")
        .eq("tenant_id", tenantId)
        .in("id", hotelIds);
      for (const hotel of ((data as HotelZoneRow[] | null) ?? [])) hotels.set(hotel.id, hotel);
    } catch {
      // nessun hotel: si usa il punto d'incontro
    }
  }
  return services.map((service) => {
    const meetingPoint = typeof service.meeting_point === "string" ? service.meeting_point : null;
    const hotel = typeof service.hotel_id === "string" ? hotels.get(service.hotel_id) ?? null : null;
    try {
      return hotel?.zone || serviceOperationalZoneFrom(hotel, meetingPoint);
    } catch {
      return meetingPoint;
    }
  });
}

export async function loadServicePatternZone(
  admin: SupabaseClient,
  tenantId: string,
  service: PatternZoneService
): Promise<string | null> {
  return (await loadPatternZones(admin, tenantId, [service]))[0] ?? null;
}
