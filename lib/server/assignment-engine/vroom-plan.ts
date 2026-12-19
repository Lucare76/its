/**
 * Motore VROOM accanto a quello attuale (sola lettura).
 *
 * Carica servizi, luoghi, autisti e mezzi del giorno, prepara il problema
 * (lib/vroom-input.ts), calcola i tempi stradali con OSRM (con stima di
 * riserva) e lo passa al solutore Python (api/vroom_solve.py).
 * NON scrive nulla: ne' assignment_plans ne' assignments.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildAutoAssignPreview, type AutoAssignPreviewHotel, type AutoAssignPreviewService } from "@/lib/piano-assignable-preview";
import type { FerryScheduleRow } from "@/lib/ferry-schedule-port";
import { listDriverRegistry } from "@/lib/server/driver-registry";
import { loadCollectiveReservations } from "@/lib/server/collective-convocations";
import { loadLearnedPatterns } from "@/lib/server/learned-patterns";
import { buildPatternKey } from "@/lib/server/assignment-history";
import { computeLearnedAdjustments } from "@/lib/learned-pattern-score";
import { timeMinutes } from "@/lib/piano-collective-convocations";
import {
  buildVroomProblem,
  estimateMatrix,
  hhmmToMinutes,
  mapVroomSolution,
  preferredDriverFromPatterns,
  relaxSoftSkills,
  type LatLng,
  type VroomAssignment,
  type VroomProblem,
  type VroomServiceInput,
  type VroomSolution,
  type VroomVehicleInput,
} from "@/lib/vroom-input";

export type VroomPlanResult = {
  date: string;
  services_count: number;
  solvable_count: number;
  skipped: string[];
  /** Servizi tenuti fuori da VROOM per un vincolo (TUTTI, bloccati), con il motivo. */
  blocked: Array<{ service_id: string; reason: string }>;
  vehicles_count: number;
  matrix_source: "osrm" | "stima";
  duration_ms: number;
  assignments: VroomAssignment[];
  unassigned: string[];
};

const OSRM_BLOCK = 50;

/** Matrice dei tempi da OSRM a blocchi (il server pubblico accetta ~100 punti per richiesta). */
async function osrmMatrix(locations: LatLng[]): Promise<number[][] | null> {
  const n = locations.length;
  const matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const blocks: number[][] = [];
  for (let start = 0; start < n; start += OSRM_BLOCK) {
    blocks.push(Array.from({ length: Math.min(OSRM_BLOCK, n - start) }, (_, k) => start + k));
  }
  try {
    await Promise.all(blocks.flatMap((sources) => blocks.map(async (destinations) => {
      const points = sources === destinations ? sources : [...sources, ...destinations];
      const coordinates = points.map((i) => `${locations[i].lng},${locations[i].lat}`).join(";");
      const srcIdx = sources.map((_, k) => k).join(";");
      const dstIdx = destinations.map((_, k) => (sources === destinations ? k : sources.length + k)).join(";");
      const response = await fetch(
        `https://routing.openstreetmap.de/routed-car/table/v1/driving/${coordinates}?sources=${srcIdx}&destinations=${dstIdx}`,
        { cache: "no-store", signal: AbortSignal.timeout(8000) },
      );
      if (!response.ok) throw new Error(`OSRM ${response.status}`);
      const body = await response.json() as { code?: string; durations?: Array<Array<number | null>> };
      if (body.code !== "Ok" || !Array.isArray(body.durations)) throw new Error("OSRM senza durate");
      sources.forEach((i, r) => destinations.forEach((j, c) => {
        const value = body.durations![r]?.[c];
        if (typeof value !== "number") throw new Error("OSRM durata mancante");
        matrix[i][j] = Math.round(value);
      }));
    })));
    return matrix;
  } catch {
    return null;
  }
}

function point(row?: { lat: number | null; lng: number | null } | null): LatLng | null {
  return row && typeof row.lat === "number" && typeof row.lng === "number" && Number.isFinite(row.lat) && Number.isFinite(row.lng)
    ? { lat: row.lat, lng: row.lng }
    : null;
}

export async function buildVroomPlan(
  admin: SupabaseClient,
  args: { tenantId: string; date: string; solve: (problem: VroomProblem) => Promise<VroomSolution> },
): Promise<VroomPlanResult> {
  const startedAt = Date.now();
  const { tenantId, date } = args;

  const servicesResult = await admin.from("services")
    .select("*")
    .eq("tenant_id", tenantId).eq("date", date).neq("status", "cancelled").neq("is_draft", true)
    .order("time").limit(3000);
  if (servicesResult.error) throw new Error(`services: ${servicesResult.error.message}`);
  const services = (servicesResult.data ?? []) as Array<AutoAssignPreviewService & {
    origin_place_id?: string | null; destination_place_id?: string | null; hotel_id?: string | null;
  }>;

  const serviceIds = services.map((service) => service.id);
  const [hotelsResult, ferryResult, registry, vehiclesResult, driverAvailabilityResult, vehicleAvailabilityResult, lockedResult, reservations] = await Promise.all([
    admin.from("hotels").select("id, name, city, zone, lat, lng").eq("tenant_id", tenantId),
    admin.from("ferry_schedules").select("company, departure_port, departure_time, direction, days_of_week, valid_from, valid_to").eq("direction", "ischia_to_mainland").limit(2000),
    listDriverRegistry(admin, tenantId, { activeOnly: true }),
    admin.from("vehicles").select("id, label, capacity, active").eq("tenant_id", tenantId).eq("active", true),
    admin.from("driver_daily_availability").select("driver_profile_id, available, available_from, available_to, vehicle_1_id, vehicle_1_from, vehicle_1_to, vehicle_2_id, vehicle_2_from, vehicle_2_to").eq("tenant_id", tenantId).eq("date", date),
    admin.from("vehicle_daily_availability").select("vehicle_id, available").eq("tenant_id", tenantId).eq("date", date),
    serviceIds.length
      ? admin.from("assignments").select("service_id, driver_profile_id, driver_user_id").eq("tenant_id", tenantId).eq("locked_by_operator", true).in("service_id", serviceIds).limit(5000)
      : Promise.resolve({ data: [] as Array<{ service_id: string; driver_profile_id: string | null; driver_user_id: string | null }>, error: null }),
    loadCollectiveReservations(admin, tenantId, date),
  ]);
  for (const [name, result] of [["hotels", hotelsResult], ["vehicles", vehiclesResult], ["driver_daily_availability", driverAvailabilityResult], ["vehicle_daily_availability", vehicleAvailabilityResult], ["assignments", lockedResult]] as const) {
    if (result.error) throw new Error(`${name}: ${result.error.message}`);
  }

  const hotels = (hotelsResult.data ?? []) as AutoAssignPreviewHotel[];
  const preview = buildAutoAssignPreview({
    date, mode: "all", services, hotels, assignments: [], tripGroups: [],
    ferrySchedules: ferryResult.error ? [] : (ferryResult.data ?? []) as FerryScheduleRow[],
  });

  const placeIds = [...new Set(services.flatMap((s) => [s.origin_place_id, s.destination_place_id]).filter((id): id is string => typeof id === "string"))];
  const placesResult = placeIds.length
    ? await admin.from("places").select("id, lat, lng").eq("tenant_id", tenantId).in("id", placeIds)
    : { data: [] as Array<{ id: string; lat: number | null; lng: number | null }>, error: null };
  if (placesResult.error) throw new Error(`places: ${placesResult.error.message}`);
  const places = new Map((placesResult.data ?? []).map((place) => [place.id as string, place as { lat: number | null; lng: number | null }]));
  const hotelById = new Map(hotels.map((hotel) => [hotel.id, hotel as unknown as { lat: number | null; lng: number | null }]));
  const serviceById = new Map(services.map((service) => [service.id, service]));

  // Vincoli: i servizi delle convocazioni TUTTI non si pianificano (li fanno tutti insieme)
  // e durante la convocazione nessun mezzo è libero; i bloccati restano al loro autista.
  const collectiveIds = new Set(reservations.flatMap((event) => event.serviceIds));
  const blackouts = reservations.map((event) => ({ from_min: timeMinutes(event.arrival) - 20, to_min: timeMinutes(event.last_departure) }));
  const driverIdByUserId = new Map(registry.filter((driver) => driver.user_id).map((driver) => [driver.user_id!, driver.id]));
  const lockedDriverByService = new Map(((lockedResult.data ?? []) as Array<{ service_id: string; driver_profile_id: string | null; driver_user_id: string | null }>)
    .map((row) => [row.service_id, row.driver_profile_id ?? (row.driver_user_id ? driverIdByUserId.get(row.driver_user_id) ?? null : null)]));
  const collectiveBlocked = preview.services.filter((row) => collectiveIds.has(row.service_id))
    .map((row) => ({ service_id: row.service_id, reason: "VROOM: convocazione TUTTI (non pianificato)" }));

  // Abitudini apprese dalle scelte di chi assegna (stesso storico del vecchio Auto assegna).
  // Se lo storico è vuoto o sotto soglia non cambia niente.
  const learned = computeLearnedAdjustments(await loadLearnedPatterns(admin, tenantId).catch(() => []));

  const vroomServices: VroomServiceInput[] = preview.services.filter((row) => !collectiveIds.has(row.service_id)).map((row) => {
    const service = serviceById.get(row.service_id);
    const departure = row.macro_category === "PARTENZA";
    const hotel = point(hotelById.get(service?.hotel_id ?? ""));
    const origin = point(places.get(service?.origin_place_id ?? "")) ?? (departure ? hotel : null);
    const destination = point(places.get(service?.destination_place_id ?? "")) ?? (departure ? null : hotel);
    return {
      service_id: row.service_id,
      kind: departure ? "departure" : "other",
      time: row.operational_time,
      ship_time: row.ferry_departure_time,
      pax: row.pax,
      origin,
      destination,
      locked_driver_id: lockedDriverByService.get(row.service_id) ?? null,
      continent_leg: Boolean(row.continent_leg),
      preferred_driver_id: learned.size ? preferredDriverFromPatterns(learned.get(buildPatternKey({
        direction: service?.direction ?? null,
        isNavetta: ["navetta", "shuttle_hotel", "bus_city_hotel"].includes(String((service as { booking_service_kind?: string | null } | undefined)?.booking_service_kind ?? "")),
        zone: (hotelById.get(service?.hotel_id ?? "") as { zone?: string | null } | undefined)?.zone ?? (service as { meeting_point?: string | null } | undefined)?.meeting_point ?? null,
        time: row.operational_time,
      }))) : null,
    };
  });

  // Regola 4: autisti "coincidenze" (migrazione 0321; se la colonna manca, nessuno).
  const continentResult = await admin.from("driver_profiles").select("id").eq("tenant_id", tenantId).eq("continent_priority", true);
  const continentIds = new Set(continentResult.error ? [] : ((continentResult.data ?? []) as Array<{ id: string }>).map((row) => row.id));

  // Mezzi: uno per autista e per fascia di mezzo nella Disponibilità del giorno.
  const vehicleById = new Map(((vehiclesResult.data ?? []) as Array<{ id: string; label: string; capacity: number | null }>).map((v) => [v.id, v]));
  const vehicleOff = new Set((vehicleAvailabilityResult.data ?? []).filter((row) => row.available === false).map((row) => row.vehicle_id as string));
  const driverById = new Map(registry.filter((driver) => !driver.access_suspended).map((driver) => [driver.id, driver]));
  const vroomVehicles: VroomVehicleInput[] = [];
  for (const row of driverAvailabilityResult.data ?? []) {
    const driver = driverById.get(row.driver_profile_id as string);
    if (!driver || row.available === false) continue;
    const dayFrom = hhmmToMinutes(row.available_from as string | null) ?? 0;
    const dayTo = hhmmToMinutes(row.available_to as string | null) ?? 24 * 60;
    for (const slot of [1, 2] as const) {
      const vehicleId = row[`vehicle_${slot}_id`] as string | null;
      const vehicle = vehicleId ? vehicleById.get(vehicleId) : undefined;
      if (!vehicle || !vehicle.capacity || vehicleOff.has(vehicle.id)) continue;
      const from = Math.max(dayFrom, hhmmToMinutes(row[`vehicle_${slot}_from`] as string | null) ?? 0);
      const to = Math.min(dayTo, hhmmToMinutes(row[`vehicle_${slot}_to`] as string | null) ?? 24 * 60);
      if (to <= from) continue;
      vroomVehicles.push({
        driver_id: driver.id, driver_name: driver.full_name,
        vehicle_id: vehicle.id, vehicle_label: vehicle.label, capacity: vehicle.capacity,
        from_min: from, to_min: to,
        continent_priority: continentIds.has(driver.id),
      });
    }
  }
  if (!vroomVehicles.length) throw new Error("Nessun autista con mezzo nella Disponibilità del giorno.");

  const { problem, locations, meta, skipped, blocked } = buildVroomProblem({ services: vroomServices, vehicles: vroomVehicles, blackouts });
  const osrm = await osrmMatrix(locations);
  problem.matrix = osrm ?? estimateMatrix(locations);

  let solution = await args.solve(problem);
  const relaxed = relaxSoftSkills(problem, meta, solution);
  if (relaxed) solution = await args.solve(relaxed);
  const { assignments, unassigned } = mapVroomSolution(meta, solution);
  return {
    date,
    services_count: preview.services.length,
    solvable_count: meta.partsByService.size,
    skipped,
    blocked: [...collectiveBlocked, ...blocked],
    vehicles_count: problem.vehicles.length,
    matrix_source: osrm ? "osrm" : "stima",
    duration_ms: Date.now() - startedAt,
    assignments,
    unassigned,
  };
}
