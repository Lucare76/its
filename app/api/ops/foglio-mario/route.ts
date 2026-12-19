/**
 * GET /api/ops/foglio-mario?date=YYYY-MM-DD
 *
 * La giornata come la lista di Mario: tutte le righe (arrivi e partenze) in
 * ordine di orario, con autista e giro attuali, più gli autisti in turno e i
 * loro mezzi dalla Disponibilità. Sola lettura: le assegnazioni passano dalle
 * azioni già esistenti di /api/ops/piano-giorno/trips (stessi controlli).
 */
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { listDriverRegistry } from "@/lib/server/driver-registry";
import { buildAutoAssignPreview, type AutoAssignPreviewHotel, type AutoAssignPreviewService } from "@/lib/piano-assignable-preview";
import type { FerryScheduleRow } from "@/lib/ferry-schedule-port";
import { hhmm, parseImportNotes, readableNotes, sortFoglioRows, type FoglioDriver, type FoglioKind, type FoglioRow } from "@/lib/foglio-mario";

export const runtime = "nodejs";
const ROLES = ["admin", "operator", "supervisor"];

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const parsed = z.string().date().safeParse(request.nextUrl.searchParams.get("date"));
  if (!parsed.success) return NextResponse.json({ error: "Data non valida." }, { status: 400 });
  const date = parsed.data;
  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;

  const servicesRes = await db.from("services").select("*")
    .eq("tenant_id", tenantId).eq("date", date).neq("status", "cancelled").neq("is_draft", true).limit(3000);
  if (servicesRes.error) return NextResponse.json({ error: servicesRes.error.message }, { status: 500 });
  const services = (servicesRes.data ?? []) as Array<AutoAssignPreviewService & { notes?: string | null; agency_id?: string | null; billing_party_name?: string | null }>;

  const agencyIds = [...new Set(services.map((service) => service.agency_id).filter((id): id is string => Boolean(id)))];
  const agenciesRes = agencyIds.length
    ? await db.from("agencies").select("id, name").eq("tenant_id", tenantId).in("id", agencyIds)
    : { data: [] as Array<{ id: string; name: string }>, error: null };
  const agencyName = new Map(((agenciesRes.data ?? []) as Array<{ id: string; name: string }>).map((agency) => [agency.id, agency.name]));

  const [hotelsRes, groupsRes, ferryRes, registry, availabilityRes, vehiclesRes, vehicleOffRes, confirmRes] = await Promise.all([
    db.from("hotels").select("id, name, city, zone, lat, lng").eq("tenant_id", tenantId),
    db.from("trip_groups").select("id, driver_profile_id, driver_user_id, vehicle_label, vehicle_capacity, notes").eq("tenant_id", tenantId).eq("date", date),
    db.from("ferry_schedules").select("company, departure_port, departure_time, direction, days_of_week, valid_from, valid_to").eq("direction", "ischia_to_mainland").limit(2000),
    listDriverRegistry(db, tenantId, { activeOnly: true }),
    db.from("driver_daily_availability").select("driver_profile_id, available, available_from, available_to, vehicle_1_id, vehicle_1_from, vehicle_1_to, vehicle_2_id, vehicle_2_from, vehicle_2_to").eq("tenant_id", tenantId).eq("date", date),
    db.from("vehicles").select("id, label, capacity").eq("tenant_id", tenantId).eq("active", true),
    db.from("vehicle_daily_availability").select("vehicle_id, available").eq("tenant_id", tenantId).eq("date", date),
    db.from("daily_availability_confirmations").select("confirmed").eq("tenant_id", tenantId).eq("date", date).maybeSingle(),
  ]);
  for (const res of [hotelsRes, groupsRes, availabilityRes, vehiclesRes, vehicleOffRes]) {
    if (res.error) return NextResponse.json({ error: res.error.message }, { status: 500 });
  }

  const groups = (groupsRes.data ?? []) as Array<{ id: string; driver_profile_id: string | null; driver_user_id: string | null; vehicle_label: string | null; vehicle_capacity: number | null; notes: string | null }>;
  const groupIds = groups.map((group) => group.id);
  const assignmentsRes = groupIds.length
    ? await db.from("assignments").select("service_id, group_id").eq("tenant_id", tenantId).in("group_id", groupIds).limit(5000)
    : { data: [] as Array<{ service_id: string; group_id: string }>, error: null };
  if (assignmentsRes.error) return NextResponse.json({ error: assignmentsRes.error.message }, { status: 500 });
  const groupByService = new Map(((assignmentsRes.data ?? []) as Array<{ service_id: string; group_id: string }>).map((row) => [row.service_id, row.group_id]));
  const groupById = new Map(groups.map((group) => [group.id, group]));

  const driverById = new Map(registry.map((driver) => [driver.id, driver]));
  const driverIdByUser = new Map(registry.filter((driver) => driver.user_id).map((driver) => [driver.user_id as string, driver.id]));
  const groupDriverId = (group: (typeof groups)[number] | undefined) =>
    group ? group.driver_profile_id ?? (group.driver_user_id ? driverIdByUser.get(group.driver_user_id) ?? null : null) : null;

  const preview = buildAutoAssignPreview({
    date, mode: "all", services, hotels: (hotelsRes.data ?? []) as AutoAssignPreviewHotel[], assignments: [], tripGroups: [],
    ferrySchedules: ferryRes.error ? [] : (ferryRes.data ?? []) as FerryScheduleRow[],
  });
  const serviceById = new Map(services.map((service) => [service.id, service]));

  const rows: FoglioRow[] = preview.services.map((row) => {
    const groupId = groupByService.get(row.service_id) ?? null;
    const group = groupId ? groupById.get(groupId) : undefined;
    const driverId = groupDriverId(group);
    const kind: FoglioKind = row.macro_category === "ARRIVO" ? "ARRIVO" : row.macro_category === "PARTENZA" ? "PARTENZA" : "ALTRO";
    const ferryTime = row.ferry_departure_time ?? row.ferry_arrival_time;
    const service = serviceById.get(row.service_id);
    // Le pratiche importate dalla lista di Mario portano nelle note le sue colonne originali.
    const original = parseImportNotes(service?.notes);
    const customer = row.customer_name ?? "";
    return {
      service_id: row.service_id,
      time: row.operational_time,
      kind,
      pax: row.pax ?? 0,
      client: (service?.agency_id ? agencyName.get(service.agency_id) : null) ?? original.get("cliente") ?? service?.billing_party_name ?? "",
      customer,
      from: original.get("da") ?? row.pickup_label ?? "",
      to: original.get("a") ?? row.destination_label ?? "",
      connection: original.get("flight") ?? [row.ferry_company ?? row.connection_label, ferryTime].filter(Boolean).join(" "),
      notes: readableNotes(service?.notes, customer),
      group_id: groupId,
      driver_id: driverId,
      driver_name: driverId ? driverById.get(driverId)?.full_name ?? null : null,
      vehicle_label: group?.vehicle_label ?? null,
    };
  });

  const vehicleById = new Map(((vehiclesRes.data ?? []) as Array<{ id: string; label: string; capacity: number | null }>).map((v) => [v.id, v]));
  const vehicleOff = new Set(((vehicleOffRes.data ?? []) as Array<{ vehicle_id: string; available: boolean | null }>).filter((v) => v.available === false).map((v) => v.vehicle_id));
  const drivers: FoglioDriver[] = [];
  for (const row of (availabilityRes.data ?? []) as Array<Record<string, string | boolean | null>>) {
    const driver = driverById.get(row.driver_profile_id as string);
    if (!driver || row.available === false || driver.access_suspended) continue;
    const dayFrom = hhmm(row.available_from as string | null) ?? 0;
    const dayTo = hhmm(row.available_to as string | null) ?? 24 * 60;
    const slots = ([1, 2] as const).flatMap((slot) => {
      const vehicle = vehicleById.get(String(row[`vehicle_${slot}_id`] ?? ""));
      if (!vehicle || vehicleOff.has(vehicle.id)) return [];
      const from = Math.max(dayFrom, hhmm(row[`vehicle_${slot}_from`] as string | null) ?? 0);
      const to = Math.min(dayTo, hhmm(row[`vehicle_${slot}_to`] as string | null) ?? 24 * 60);
      return to > from ? [{ vehicle_id: vehicle.id, vehicle_label: vehicle.label, capacity: vehicle.capacity ?? 0, from_min: from, to_min: to }] : [];
    });
    drivers.push({ id: driver.id, user_id: driver.user_id ?? null, name: driver.full_name, slots });
  }
  drivers.sort((a, b) => a.name.localeCompare(b.name));

  return NextResponse.json({
    date,
    confirmed: Boolean((confirmRes.data as { confirmed?: boolean } | null)?.confirmed),
    rows: sortFoglioRows(rows),
    drivers,
    groups: groups.map((group) => ({
      id: group.id,
      driver_profile_id: groupDriverId(group),
      driver_user_id: group.driver_user_id,
      vehicle_label: group.vehicle_label,
      capacity: group.vehicle_capacity,
      notes: group.notes,
    })),
  });
}
