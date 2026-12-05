import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { fetchAllRows } from "@/lib/server/fetch-all-rows";
import { isPlausibleKmPerLiter } from "@/lib/fleet-fuel-consumption";

export const runtime = "nodejs";

function monthKey(date: string) {
  return date.slice(0, 7);
}

function yearKey(date: string) {
  return date.slice(0, 4);
}

type SummaryAccumulator = {
  vehicle_id: string;
  label: string;
  plate?: string | null;
  license_number?: string | null;
  km_snapshot?: number | null;
  maintenance_cost: number;
  fuel_cost: number;
  total_cost: number;
  logged_km: number;
  fuel_liters: number;
  fuel_interval_km: number;
  fuel_anomalies: number;
};

type TimelineAccumulator = {
  period: string;
  maintenance_cost: number;
  fuel_cost: number;
  logged_km: number;
  fuel_liters: number;
  fuel_interval_km: number;
};

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator", "supervisor"]);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(request.url);
  const period = searchParams.get("period") === "yearly" ? "yearly" : "monthly";
  const selectedYear = searchParams.get("year") ?? new Date().toISOString().slice(0, 4);

  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;
  // Il database restituisce al massimo 1000 righe per lettura: senza
  // paginazione il report calcolava su dati troncati.
  const { data: vehicles, error: vehiclesError } = await fetchAllRows<{ id: string; label: string; plate: string | null; license_number: string | null; km: number | null }>(
    (from, to) => db.from("vehicles").select("id, label, plate, license_number, km").eq("tenant_id", tenantId).order("label").order("id").range(from, to),
  );
  if (vehiclesError) return NextResponse.json({ error: vehiclesError.message }, { status: 500 });
  const tenantVehicleIds = (vehicles ?? []).map((vehicle) => vehicle.id);
  const [{ data: maintenance, error: maintenanceError }, { data: fuel, error: fuelError }, { data: kmLogs, error: kmError }] = await Promise.all([
    fetchAllRows<{ vehicle_id: string; maintenance_date: string; cost: number | null }>(
      (from, to) => db.from("vehicle_maintenance").select("id, vehicle_id, maintenance_date, cost").eq("tenant_id", tenantId).order("id").range(from, to),
    ),
    fetchAllRows<{ vehicle_id: string; fuel_date: string; cost: number | null; liters: number | null; km_at_fuel: number | null; created_at: string | null }>(
      (from, to) => db.from("vehicle_fuel").select("id, vehicle_id, fuel_date, cost, liters, km_at_fuel, created_at").eq("tenant_id", tenantId).eq("approval_status", "approved").order("id").range(from, to),
    ),
    // vehicle_km_logs non ha tenant_id: si filtra sui mezzi dell'azienda.
    tenantVehicleIds.length === 0
      ? Promise.resolve({ data: [] as Array<{ vehicle_id: string; start_at: string; start_km: number | null; end_km: number | null }>, error: null })
      : fetchAllRows<{ vehicle_id: string; start_at: string; start_km: number | null; end_km: number | null }>(
          (from, to) => db.from("vehicle_km_logs").select("id, vehicle_id, start_at, start_km, end_km").in("vehicle_id", tenantVehicleIds).order("id").range(from, to),
        ),
  ]);

  const error = maintenanceError || fuelError || kmError;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const vehicleIds = new Set((vehicles ?? []).map((vehicle) => vehicle.id));
  const summary = (vehicles ?? []).map((vehicle) => ({
    vehicle_id: vehicle.id,
    label: vehicle.label,
    plate: vehicle.plate ?? null,
    license_number: vehicle.license_number ?? null,
    km_snapshot: vehicle.km ?? null,
    maintenance_cost: 0,
    fuel_cost: 0,
    total_cost: 0,
    logged_km: 0,
    fuel_liters: 0,
    fuel_interval_km: 0,
    fuel_anomalies: 0,
  })) satisfies SummaryAccumulator[];
  const summaryMap = new Map<string, SummaryAccumulator>(summary.map((row) => [row.vehicle_id, row]));
  const timelineMap = new Map<string, TimelineAccumulator>();

  const ensureTimeline = (vehicleId: string, key: string) => {
    const timelineKey = `${vehicleId}:${key}`;
    const existing = timelineMap.get(timelineKey);
    if (existing) return existing;
    const created: TimelineAccumulator = {
      period: key,
      maintenance_cost: 0,
      fuel_cost: 0,
      logged_km: 0,
      fuel_liters: 0,
      fuel_interval_km: 0,
    };
    timelineMap.set(timelineKey, created);
    return created;
  };

  for (const row of maintenance ?? []) {
    if (!vehicleIds.has(row.vehicle_id)) continue;
    if (!row.maintenance_date.startsWith(selectedYear)) continue;
    const bucket = period === "yearly" ? yearKey(row.maintenance_date) : monthKey(row.maintenance_date);
    const amount = Number(row.cost ?? 0);
    const summaryRow = summaryMap.get(row.vehicle_id);
    if (summaryRow) {
      summaryRow.maintenance_cost += amount;
      summaryRow.total_cost += amount;
    }
    ensureTimeline(row.vehicle_id, bucket).maintenance_cost += amount;
  }

  for (const row of fuel ?? []) {
    if (!vehicleIds.has(row.vehicle_id)) continue;
    if (!row.fuel_date.startsWith(selectedYear)) continue;
    const bucket = period === "yearly" ? yearKey(row.fuel_date) : monthKey(row.fuel_date);
    const amount = Number(row.cost ?? 0);
    const summaryRow = summaryMap.get(row.vehicle_id);
    if (summaryRow) {
      summaryRow.fuel_cost += amount;
      summaryRow.total_cost += amount;
    }
    ensureTimeline(row.vehicle_id, bucket).fuel_cost += amount;
  }

  const fuelByVehicle = new Map<string, Array<{
    vehicle_id: string;
    fuel_date: string;
    liters: number | null;
    km_at_fuel: number | null;
    created_at?: string | null;
  }>>();

  for (const row of fuel ?? []) {
    if (!vehicleIds.has(row.vehicle_id)) continue;
    const list = fuelByVehicle.get(row.vehicle_id) ?? [];
    list.push({
      vehicle_id: row.vehicle_id,
      fuel_date: row.fuel_date,
      liters: typeof row.liters === "number" ? row.liters : row.liters != null ? Number(row.liters) : null,
      km_at_fuel: typeof row.km_at_fuel === "number" ? row.km_at_fuel : row.km_at_fuel != null ? Number(row.km_at_fuel) : null,
      created_at: row.created_at ?? null,
    });
    fuelByVehicle.set(row.vehicle_id, list);
  }

  for (const [vehicleId, entries] of fuelByVehicle.entries()) {
    entries.sort((left, right) => {
      const byDate = left.fuel_date.localeCompare(right.fuel_date);
      if (byDate !== 0) return byDate;
      const leftKm = left.km_at_fuel ?? -1;
      const rightKm = right.km_at_fuel ?? -1;
      if (leftKm !== rightKm) return leftKm - rightKm;
      return (left.created_at ?? "").localeCompare(right.created_at ?? "");
    });

    for (let index = 1; index < entries.length; index += 1) {
      const previous = entries[index - 1];
      const current = entries[index];
      if (!current.fuel_date.startsWith(selectedYear)) continue;
      if (typeof previous.km_at_fuel !== "number" || typeof current.km_at_fuel !== "number") continue;
      if (typeof current.liters !== "number" || current.liters <= 0) continue;

      const intervalKm = current.km_at_fuel - previous.km_at_fuel;
      const summaryRow = summaryMap.get(vehicleId);
      // km che scendono o consumo impossibile: quasi sempre un km scritto male
      // in uno dei due rifornimenti. Si esclude dalla media e si segnala.
      if (intervalKm <= 0 || !isPlausibleKmPerLiter(intervalKm, current.liters)) {
        if (summaryRow) summaryRow.fuel_anomalies += 1;
        continue;
      }

      const bucket = period === "yearly" ? yearKey(current.fuel_date) : monthKey(current.fuel_date);
      if (summaryRow) {
        summaryRow.fuel_liters += current.liters;
        summaryRow.fuel_interval_km += intervalKm;
      }
      const timelineRow = ensureTimeline(vehicleId, bucket);
      timelineRow.fuel_liters += current.liters;
      timelineRow.fuel_interval_km += intervalKm;
    }
  }

  for (const row of kmLogs ?? []) {
    if (!vehicleIds.has(row.vehicle_id)) continue;
    if (!row.start_at.startsWith(selectedYear)) continue;
    const endKm = typeof row.end_km === "number" ? row.end_km : null;
    const km = endKm !== null ? Math.max(0, endKm - Number(row.start_km ?? 0)) : 0;
    const bucket = period === "yearly" ? yearKey(row.start_at) : monthKey(row.start_at);
    const summaryRow = summaryMap.get(row.vehicle_id);
    if (summaryRow) summaryRow.logged_km += km;
    ensureTimeline(row.vehicle_id, bucket).logged_km += km;
  }

  const timeline = Array.from(timelineMap.entries()).map(([key, value]) => {
    const [vehicle_id] = key.split(":");
    const vehicle = summaryMap.get(vehicle_id);
    return {
      vehicle_id,
      label: vehicle?.label ?? "Veicolo",
      plate: vehicle?.plate ?? null,
      ...value,
      total_cost: value.maintenance_cost + value.fuel_cost,
    };
  }).sort((left, right) => left.period.localeCompare(right.period) || left.label.localeCompare(right.label));

  const totals = summary.reduce((acc, row) => {
    acc.maintenance_cost += row.maintenance_cost;
    acc.fuel_cost += row.fuel_cost;
    acc.total_cost += row.total_cost;
    acc.logged_km += row.logged_km;
    acc.fuel_liters += row.fuel_liters;
    acc.fuel_interval_km += row.fuel_interval_km;
    acc.fuel_anomalies += row.fuel_anomalies;
    return acc;
  }, { maintenance_cost: 0, fuel_cost: 0, total_cost: 0, logged_km: 0, fuel_liters: 0, fuel_interval_km: 0, fuel_anomalies: 0 });

  return NextResponse.json({
    ok: true,
    period,
    year: selectedYear,
    summary: summary.sort((left, right) => right.total_cost - left.total_cost || left.label.localeCompare(right.label)),
    timeline,
    totals,
  });
}
