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

export const runtime = "nodejs";
const ROLES = ["admin", "operator", "supervisor"];
const MISSING_TABLE = new Set(["42P01", "PGRST205"]);

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const date = z.string().date().safeParse(request.nextUrl.searchParams.get("date"));
  if (!date.success) return NextResponse.json({ error: "Data non valida." }, { status: 400 });
  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;

  const [servicesRes, hotelsRes, configsRes, splitsRes, registry] = await Promise.all([
    db.from("services")
      .select("id, direction, status, time, pax, vessel, meeting_point, origin_place_type, origin_place_id, hotel_id, destination_place_id, orario_barca, ferry_details")
      .eq("tenant_id", tenantId).eq("date", date.data).eq("direction", "arrival").neq("status", "cancelled").neq("is_draft", true).limit(3000),
    db.from("hotels").select("id, name").eq("tenant_id", tenantId),
    db.from("collective_ferry_convocations").select("event_key, active, last_departure").eq("tenant_id", tenantId).eq("date", date.data),
    db.from("collective_dispatch_splits").select("event_key, driver_profile_id, driver_name, capacity, load_id, load_label, pax, position")
      .eq("tenant_id", tenantId).eq("date", date.data).order("position"),
    listDriverRegistry(auth.admin, tenantId),
  ]);
  const error = servicesRes.error ?? hotelsRes.error ?? configsRes.error;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (splitsRes.error && !MISSING_TABLE.has(splitsRes.error.code ?? "")) {
    return NextResponse.json({ error: splitsRes.error.message }, { status: 500 });
  }

  const hotels = new Map(((hotelsRes.data ?? []) as Array<{ id: string; name: string }>).map((hotel) => [hotel.id, { name: hotel.name }]));
  const activeTutti = new Set(((configsRes.data ?? []) as Array<{ event_key: string; active: boolean }>).filter((c) => c.active).map((c) => c.event_key));
  const events = buildArrivalConvocations((servicesRes.data ?? []) as ConvocationArrival[], hotels).map((event) => ({
    key: event.id, time: event.time, company: event.company, port: event.port, ferry_time: event.ferryTime, pax: event.pax,
    tutti: activeTutti.has(event.id),
    loads: event.loads.map((load) => ({ id: load.id, label: load.label, pax: load.pax })),
  }));
  const drivers = registry
    .filter((driver) => !driver.access_suspended)
    .map((driver) => ({ id: driver.id, name: driver.full_name, capacity: driver.max_vehicle_capacity ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name, "it"));

  return NextResponse.json({
    events, drivers,
    splits: splitsRes.error ? [] : splitsRes.data ?? [],
    migration_missing: Boolean(splitsRes.error),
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
const putSchema = z.object({
  date: z.string().date(),
  event_key: z.string().min(1).max(500),
  rows: z.array(rowSchema).max(300),
});

export async function PUT(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Smistamento non valido: controlla autisti e passeggeri." }, { status: 400 });
  const { date, event_key: eventKey, rows } = parsed.data;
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
  return NextResponse.json({ ok: true, saved: rows.length });
}
