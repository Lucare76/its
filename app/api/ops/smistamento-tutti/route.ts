/**
 * Smistamento dei TUTTI (arrivi collettivi): per data restituisce gli arrivi
 * raggruppati per nave e porto con i passeggeri per hotel, gli autisti con i
 * posti del mezzo e lo smistamento già salvato. PUT salva lo smistamento di un
 * arrivo sostituendo quello precedente.
 */
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { listDriverRegistry } from "@/lib/server/driver-registry";
import { buildArrivalConvocations, type ConvocationArrival } from "@/lib/piano-arrival-convocations";
import { operationalZoneFromText } from "@/lib/operational-zone";
import { hotelKey } from "@/lib/collective-dispatch";

export const runtime = "nodejs";
const ROLES = ["admin", "operator", "supervisor"];
const MISSING_TABLE = new Set(["42P01", "PGRST205"]);

/** Posti del mezzo guidato più spesso da ogni autista (per user_id). */
function usualVehicleSeats(rows: Array<{ driver_user_id: string; vehicle_label: string }>, capacityByVehicle: Map<string, number | null>) {
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!row.driver_user_id || !row.vehicle_label) continue;
    const perDriver = counts.get(row.driver_user_id) ?? new Map<string, number>();
    perDriver.set(row.vehicle_label, (perDriver.get(row.vehicle_label) ?? 0) + 1);
    counts.set(row.driver_user_id, perDriver);
  }
  const seats = new Map<string, number>();
  for (const [userId, perDriver] of counts) {
    const [label] = [...perDriver.entries()].sort((a, b) => b[1] - a[1])[0];
    const capacity = capacityByVehicle.get(label);
    if (capacity && capacity > 0) seats.set(userId, capacity);
  }
  return seats;
}

function pickSeats(options: Array<[string, number | null]>) {
  const found = options.find(([, value]) => typeof value === "number" && value > 0 && value <= 120);
  return found ? { source: found[0], value: found[1] as number } : null;
}

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const date = z.string().date().safeParse(request.nextUrl.searchParams.get("date"));
  if (!date.success) return NextResponse.json({ error: "Data non valida." }, { status: 400 });
  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;

  const since = new Date(Date.parse(`${date.data}T00:00:00Z`) - 30 * 86_400_000).toISOString();
  const [servicesRes, hotelsRes, configsRes, splitsRes, registry, lastSeatsRes, recentAssignmentsRes, vehiclesRes, boardedRes, availabilityRes, pairsRes] = await Promise.all([
    db.from("services")
      .select("id, direction, status, time, pax, vessel, meeting_point, origin_place_type, origin_place_id, hotel_id, destination_place_id, orario_barca, ferry_details")
      .eq("tenant_id", tenantId).eq("date", date.data).eq("direction", "arrival").neq("status", "cancelled").neq("is_draft", true).limit(3000),
    db.from("hotels").select("id, name, zone, lat, lng").eq("tenant_id", tenantId),
    db.from("collective_ferry_convocations").select("event_key, active, last_departure").eq("tenant_id", tenantId).eq("date", date.data),
    db.from("collective_dispatch_splits").select("event_key, driver_profile_id, driver_name, capacity, load_id, load_label, pax, position")
      .eq("tenant_id", tenantId).eq("date", date.data).order("position"),
    listDriverRegistry(auth.admin, tenantId),
    // Ultimi posti indicati da Mario per ogni autista (smistamenti precedenti).
    db.from("collective_dispatch_splits").select("driver_profile_id, capacity, date")
      .eq("tenant_id", tenantId).lt("date", date.data).not("capacity", "is", null).order("date", { ascending: false }).limit(500),
    // Mezzo guidato più spesso negli ultimi 30 giorni.
    db.from("assignments").select("driver_user_id, vehicle_label").eq("tenant_id", tenantId).gte("created_at", since).limit(5000),
    db.from("vehicles").select("id, label, capacity").eq("tenant_id", tenantId).eq("active", true),
    db.from("collective_dispatch_boarded").select("event_key, load_id, load_label, zone, boarded")
      .eq("tenant_id", tenantId).eq("date", date.data),
    // Disponibilità del giorno: chi c'è e con quale mezzo (e in che orari).
    db.from("driver_daily_availability")
      .select("driver_profile_id, available, vehicle_1_id, vehicle_1_from, vehicle_1_to, vehicle_2_id, vehicle_2_from, vehicle_2_to")
      .eq("tenant_id", tenantId).eq("date", date.data),
    db.from("collective_dispatch_hotel_pairs").select("id, hotel_a, hotel_b, label_a, label_b")
      .eq("tenant_id", tenantId).order("label_a"),
  ]);
  const error = servicesRes.error ?? hotelsRes.error ?? configsRes.error;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (splitsRes.error && !MISSING_TABLE.has(splitsRes.error.code ?? "")) {
    return NextResponse.json({ error: splitsRes.error.message }, { status: 500 });
  }

  const hotelRows = (hotelsRes.data ?? []) as Array<{ id: string; name: string; zone: string | null; lat: number | null; lng: number | null }>;
  const coordsByHotel = new Map(hotelRows.map((hotel) => [hotel.id, hotel.lat != null && hotel.lng != null ? { lat: hotel.lat, lng: hotel.lng } : null]));
  const hotels = new Map(hotelRows.map((hotel) => [hotel.id, { name: hotel.name }]));
  const zoneByHotel = new Map(hotelRows.map((hotel) => [hotel.id, hotel.zone?.trim() || null]));
  // Zona di ogni carico: stessa chiave usata da buildArrivalConvocations.
  const zoneByLoad = new Map<string, string | null>();
  const coordsByLoad = new Map<string, { lat: number; lng: number } | null>();
  for (const service of (servicesRes.data ?? []) as ConvocationArrival[]) {
    const loadId = service.destination_place_id ?? service.hotel_id ?? service.id;
    if (!zoneByLoad.get(loadId)) zoneByLoad.set(loadId, service.hotel_id ? zoneByHotel.get(service.hotel_id) ?? null : null);
    if (!coordsByLoad.get(loadId)) coordsByLoad.set(loadId, service.hotel_id ? coordsByHotel.get(service.hotel_id) ?? null : null);
  }
  const activeTutti = new Set(((configsRes.data ?? []) as Array<{ event_key: string; active: boolean }>).filter((c) => c.active).map((c) => c.event_key));
  const events = buildArrivalConvocations((servicesRes.data ?? []) as ConvocationArrival[], hotels).map((event) => ({
    key: event.id, time: event.time, company: event.company, port: event.port, ferry_time: event.ferryTime, pax: event.pax,
    tutti: activeTutti.has(event.id),
    loads: event.loads.map((load) => ({
      id: load.id, label: load.label, pax: load.pax, zone: zoneByLoad.get(load.id) ?? null,
      lat: coordsByLoad.get(load.id)?.lat ?? null, lng: coordsByLoad.get(load.id)?.lng ?? null,
    })),
  }));
  const lastSeats = new Map<string, number>();
  for (const row of (lastSeatsRes.error ? [] : lastSeatsRes.data ?? []) as Array<{ driver_profile_id: string; capacity: number | null }>) {
    if (row.capacity && !lastSeats.has(row.driver_profile_id)) lastSeats.set(row.driver_profile_id, row.capacity);
  }
  const vehicleRows = (vehiclesRes.data ?? []) as Array<{ id: string; label: string; capacity: number | null }>;
  const capacityByVehicle = new Map(vehicleRows.map((v) => [v.label, v.capacity]));
  const vehicleById = new Map(vehicleRows.map((v) => [v.id, v]));
  type AvailabilityRow = { driver_profile_id: string; available: boolean; vehicle_1_id: string | null; vehicle_1_from: string | null; vehicle_1_to: string | null; vehicle_2_id: string | null; vehicle_2_from: string | null; vehicle_2_to: string | null };
  const availabilityByDriver = new Map(((availabilityRes.error ? [] : availabilityRes.data ?? []) as AvailabilityRow[]).map((row) => [row.driver_profile_id, row]));
  const dayVehicles = (row: AvailabilityRow | undefined) => {
    if (!row) return [];
    return ([[row.vehicle_1_id, row.vehicle_1_from, row.vehicle_1_to], [row.vehicle_2_id, row.vehicle_2_from, row.vehicle_2_to]] as const)
      .filter(([id]) => id && vehicleById.has(id))
      .map(([id, from, to]) => {
        const vehicle = vehicleById.get(id as string)!;
        return { label: vehicle.label, capacity: vehicle.capacity, from: from?.slice(0, 5) ?? null, to: to?.slice(0, 5) ?? null };
      });
  };
  const usualSeats = usualVehicleSeats((recentAssignmentsRes.data ?? []) as Array<{ driver_user_id: string; vehicle_label: string }>, capacityByVehicle);
  const drivers = registry
    .filter((driver) => !driver.access_suspended)
    .map((driver) => {
      const seat = pickSeats([
        ["ultimo smistamento", lastSeats.get(driver.id) ?? null],
        ["scheda autista", driver.max_vehicle_capacity ?? null],
        ["mezzo abituale", driver.user_id ? usualSeats.get(driver.user_id) ?? null : null],
      ]);
      const availability = availabilityByDriver.get(driver.id);
      return {
        id: driver.id, name: driver.full_name, capacity: seat?.value ?? null, capacity_source: seat?.source ?? null,
        // null = disponibilità non compilata per quel giorno
        available: availability ? availability.available : null,
        day_vehicles: dayVehicles(availability),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "it"));

  const boardedMissing = Boolean(boardedRes.error && MISSING_TABLE.has(boardedRes.error.code ?? ""));
  if (boardedRes.error && !boardedMissing) return NextResponse.json({ error: boardedRes.error.message }, { status: 500 });
  return NextResponse.json({
    events, drivers,
    // Anagrafica hotel per aggiungere un hotel imbarcato non prenotato con la sua zona.
    hotels: hotelRows.map((hotel) => ({ id: hotel.id, name: hotel.name, zone: hotel.zone?.trim() || operationalZoneFromText(hotel.name), lat: hotel.lat, lng: hotel.lng }))
      .sort((a, b) => a.name.localeCompare(b.name, "it")),
    splits: splitsRes.error ? [] : splitsRes.data ?? [],
    boarded: boardedRes.error ? [] : boardedRes.data ?? [],
    pairs: pairsRes.error ? [] : pairsRes.data ?? [],
    pairs_missing: Boolean(pairsRes.error),
    migration_missing: Boolean(splitsRes.error) || boardedMissing,
  });
}

const rowSchema = z.object({
  driver_profile_id: z.string().uuid(),
  driver_name: z.string().trim().min(1).max(120),
  capacity: z.number().int().min(1).max(120).nullable(),
  load_id: z.string().min(1).max(200),
  load_label: z.string().trim().min(1).max(200),
  pax: z.number().int().min(1).max(500),
});
const boardedSchema = z.object({
  load_id: z.string().min(1).max(200),
  load_label: z.string().trim().min(1).max(200),
  zone: z.string().trim().max(120).nullable().optional().transform((v) => v || null),
  boarded: z.number().int().min(0).max(500),
});
const putSchema = z.object({
  date: z.string().date(),
  event_key: z.string().min(1).max(500),
  rows: z.array(rowSchema).max(300),
  // Imbarcati per hotel (solo quelli inseriti o diversi dal prenotato).
  boarded: z.array(boardedSchema).max(200).optional(),
});

export async function PUT(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Smistamento non valido: controlla autisti e passeggeri." }, { status: 400 });
  const { date, event_key: eventKey, rows, boarded } = parsed.data;
  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;

  // Gli autisti devono essere dell'azienda.
  const registry = await listDriverRegistry(auth.admin, tenantId, { activeOnly: false });
  const known = new Set(registry.map((driver) => driver.id));
  if (rows.some((row) => !known.has(row.driver_profile_id))) {
    return NextResponse.json({ error: "Uno degli autisti non è dell'azienda." }, { status: 400 });
  }

  const { error: deleteError } = await db.from("collective_dispatch_splits").delete()
    .eq("tenant_id", tenantId).eq("date", date).eq("event_key", eventKey);
  if (deleteError) {
    const missing = MISSING_TABLE.has(deleteError.code ?? "");
    return NextResponse.json({ error: missing ? "Va applicata la migrazione 0318." : deleteError.message }, { status: missing ? 503 : 500 });
  }
  if (rows.length > 0) {
    const { error: insertError } = await db.from("collective_dispatch_splits").insert(rows.map((row, position) => ({
      ...row, tenant_id: tenantId, date, event_key: eventKey, position, updated_by: auth.user.id,
    })));
    if (insertError) return NextResponse.json({ error: insertError.message }, { status: 500 });
  }
  if (boarded) {
    const { error: boardedDelete } = await db.from("collective_dispatch_boarded").delete()
      .eq("tenant_id", tenantId).eq("date", date).eq("event_key", eventKey);
    if (boardedDelete) {
      const missing = MISSING_TABLE.has(boardedDelete.code ?? "");
      return NextResponse.json({ error: missing ? "Smistamento salvato, ma per gli imbarcati va applicata la migrazione 0319." : boardedDelete.message }, { status: missing ? 503 : 500 });
    }
    if (boarded.length > 0) {
      const { error: boardedInsert } = await db.from("collective_dispatch_boarded").insert(boarded.map((entry) => ({
        ...entry, tenant_id: tenantId, date, event_key: eventKey, updated_by: auth.user.id,
      })));
      if (boardedInsert) return NextResponse.json({ error: boardedInsert.message }, { status: 500 });
    }
  }
  return NextResponse.json({ ok: true, saved: rows.length });
}

const pairSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pair_add"), a: z.string().trim().min(1).max(200), b: z.string().trim().min(1).max(200) }),
  z.object({ action: z.literal("pair_remove"), id: z.string().uuid() }),
]);

/** Hotel vicini di Mario: aggiungi o togli una coppia. */
export async function POST(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const parsed = pairSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Coppia di hotel non valida." }, { status: 400 });
  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;
  const missing = (error: { code?: string; message: string }) => NextResponse.json(
    { error: MISSING_TABLE.has(error.code ?? "") ? "Va applicata la migrazione 0320." : error.message },
    { status: MISSING_TABLE.has(error.code ?? "") ? 503 : 500 });

  if (parsed.data.action === "pair_remove") {
    const { error } = await db.from("collective_dispatch_hotel_pairs").delete().eq("tenant_id", tenantId).eq("id", parsed.data.id);
    if (error) return missing(error);
    return NextResponse.json({ ok: true });
  }
  const one = { key: hotelKey(parsed.data.a), label: parsed.data.a };
  const two = { key: hotelKey(parsed.data.b), label: parsed.data.b };
  if (!one.key || !two.key || one.key === two.key) return NextResponse.json({ error: "Scegli due hotel diversi." }, { status: 400 });
  const [first, second] = one.key < two.key ? [one, two] : [two, one];
  const { data, error } = await db.from("collective_dispatch_hotel_pairs").upsert({
    tenant_id: tenantId, hotel_a: first.key, hotel_b: second.key, label_a: first.label, label_b: second.label, created_by: auth.user.id,
  }, { onConflict: "tenant_id,hotel_a,hotel_b" }).select("id, hotel_a, hotel_b, label_a, label_b").maybeSingle();
  if (error) return missing(error);
  return NextResponse.json({ ok: true, pair: data });
}
