import { vehiclePoolForDriver, type ScheduledVehicleSlot } from "@/lib/piano-scheduled-vehicles";
import type { AssignableMacroCategory } from "@/lib/piano-assignable-service";
import type { AutoAssignPreviewServiceRow } from "@/lib/piano-assignable-preview";
import {
  findVehicleTimelineConflict,
  vehicleResourceKey,
  vehicleUsageCount,
  type VehicleTimelineEntry,
} from "@/lib/piano-vehicle-timeline";
import { buildVehicleDailyBinding } from "@/lib/piano-vehicle-daily-binding";
import { canDriverUseVehicle } from "@/lib/piano-driver-vehicle-eligibility";
import { canDriverCoverInterval } from "@/lib/piano-driver-availability";

import { scheduleFerryPickup, type FerryRoadRouting } from "@/lib/piano-ferry-road-pickup";

import { collectiveImpact, timeMinutes, type CollectiveReservation } from "@/lib/piano-collective-convocations";

export type PlannerDriver = {
  id: string;
  name: string;
  available?: boolean | null;
  available_from?: string | null;
  available_to?: string | null;
  max_vehicle_capacity?: number | null;
  vehicle_slots?: ScheduledVehicleSlot[];
  /** Precedenza sulle coincidenze col continente (regola 4 di Mario). */
  continent_priority?: boolean;
};

export type PlannerVehicle = {
  id: string;
  label: string;
  capacity: number | null;
  available?: boolean | null;
};

export type PlannerLockedAssignment = {
  service_id: string;
  driver_id: string | null;
  driver_name?: string | null;
  vehicle_id?: string | null;
  vehicle_label: string | null;
};

export type PlannerProposedService = Pick<
  AutoAssignPreviewServiceRow,
  | "service_id"
  | "customer_name"
  | "macro_category"
  | "operational_time"
  | "pickup_label"
  | "pickup_zone"
  | "destination_label"
  | "destination_zone"
  | "pax"
>;

export type PlannerProposedGroup = {
  temp_group_id: string;
  driver_id: string;
  driver_name: string;
  vehicle_id: string;
  vehicle_label: string;
  services: PlannerProposedService[];
  start_time: string;
  end_time: string;
  total_pax: number;
  macro_categories: AssignableMacroCategory[];
  zones: string[];
  score: number;
  confidence: number;
  explanation: string[];
  warnings: string[];
};

/** Parte di un gruppo grande diviso su più mezzi (regola 5 di Mario): solo proposta. */
export type PlannerSplitPart = {
  driver_id: string;
  driver_name: string;
  vehicle_id: string;
  vehicle_label: string;
  pax: number;
};

export type PlannerResult = {
  proposed_groups: PlannerProposedGroup[];
  unplanned: Array<{ service_id: string; customer_name: string | null; reason: string; split?: PlannerSplitPart[] }>;
  conflicts: Array<{ service_id: string; conflict_type: string; reason: string }>;
  protected_locked: Array<{
    service_id: string;
    customer_name: string | null;
    driver_id: string | null;
    driver_name: string | null;
    vehicle_id: string | null;
    vehicle_label: string | null;
    operational_time: string | null;
  }>;
  summary: {
    candidate_services: number;
    proposed_groups_count: number;
    planned_services_count: number;
    unplanned_count: number;
    conflict_count: number;
    locked_count: number;
  };
};

type DriverEvent = {
  time: number;
  zone: string | null;
  driverId: string;
  missionId?: string;
};

type CandidateEvaluation = {
  ok: boolean;
  score: number;
  buffer: number;
  warnings: string[];
  explanation: string[];
  reason?: string;
};

function clean(value?: string | null) {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : null;
}

function normalize(value?: string | null) {
  return clean(value)
    ?.toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim() ?? "";
}

function minutes(value?: string | null) {
  const [h = "0", m = "0"] = String(value ?? "").slice(0, 5).split(":");
  const hour = Number.parseInt(h, 10);
  const minute = Number.parseInt(m, 10);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour * 60 + minute;
}

function formatMinutes(total: number) {
  const normalized = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function area(zone?: string | null): "north_west" | "east_south" | null {
  const text = normalize(zone);
  if (!text) return null;
  if (/(forio|lacco|casamicciola|sant angelo|serrara|fontana|panza|citara|cuotto)/.test(text)) return "north_west";
  if (/(ischia|barano|testaccio|fiaiano|cartaromana)/.test(text)) return "east_south";
  return null;
}

function sameText(left?: string | null, right?: string | null) {
  const a = normalize(left);
  const b = normalize(right);
  return Boolean(a && b && a === b);
}

function serviceStartZone(service: AutoAssignPreviewServiceRow) {
  return service.pickup_zone ?? service.pickup_label;
}

function serviceEndZone(service: AutoAssignPreviewServiceRow) {
  return service.destination_zone ?? service.destination_label;
}

export function estimateTravelBuffer(
  previous: Pick<AutoAssignPreviewServiceRow, "destination_label" | "destination_zone" | "macro_category" | "pax">,
  next: Pick<AutoAssignPreviewServiceRow, "pickup_label" | "pickup_zone" | "macro_category" | "pax">
): { minutes: number; warning: string | null } {
  let base: number;
  const fromLabel = previous.destination_label;
  const toLabel = next.pickup_label;
  const fromZone = serviceEndZone(previous as AutoAssignPreviewServiceRow);
  const toZone = serviceStartZone(next as AutoAssignPreviewServiceRow);
  const fromArea = area(fromZone);
  const toArea = area(toZone);

  if (sameText(fromLabel, toLabel)) base = 5;
  else if (sameText(fromZone, toZone)) base = 15;
  else if (fromArea && toArea && fromArea === toArea) base = 25;
  else if (fromArea && toArea) base = 50;
  else base = 60;

  if ((previous.pax ?? 0) >= 15 || (next.pax ?? 0) >= 15) base += 10;
  if (previous.macro_category === "ESCURSIONE" || next.macro_category === "ESCURSIONE") base = Math.max(base, 15);

  return {
    minutes: base,
    warning: !fromArea || !toArea ? "Zona sconosciuta: buffer prudente 60 minuti" : null,
  };
}

function macroCompatible(a: AssignableMacroCategory, b: AssignableMacroCategory) {
  if (a === b) return true;
  if ((a === "ARRIVO" && b === "NAVETTA") || (a === "NAVETTA" && b === "ARRIVO")) return true;
  if ((a === "PARTENZA" && b === "NAVETTA") || (a === "NAVETTA" && b === "PARTENZA")) return true;
  return false;
}

type WaveService = Pick<AutoAssignPreviewServiceRow,
  "macro_category" | "operational_time" | "pickup_label" | "pickup_zone" | "destination_label" | "destination_zone">;

/** Minuti entro cui due servizi dallo/allo stesso porto fanno parte della stessa ondata. */
const WAVE_WINDOW_MINUTES = 20;

/**
 * Lato dell'isola dell'hotel (regola di Mario): Forio/Lacco/Serrara da una parte,
 * Ischia/Barano dall'altra; Casamicciola sta con entrambi.
 */
function hotelSide(service: WaveService): "west" | "east" | "both" | null {
  const zone = normalize(service.macro_category === "ARRIVO" ? service.destination_zone ?? service.destination_label
    : service.macro_category === "PARTENZA" ? service.pickup_zone ?? service.pickup_label : null);
  if (!zone) return null;
  if (/casamicciola/.test(zone)) return "both";
  if (/(forio|lacco|sant angelo|serrara|fontana|panza|citara|cuotto)/.test(zone)) return "west";
  if (/(ischia|barano|testaccio|fiaiano|cartaromana|campagnano)/.test(zone)) return "east";
  return null;
}

/** Porto dell'ondata: imbarco per le partenze, sbarco per gli arrivi. */
function wavePort(service: WaveService) {
  if (service.macro_category === "PARTENZA") return service.destination_zone ?? service.destination_label;
  if (service.macro_category === "ARRIVO") return service.pickup_zone ?? service.pickup_label;
  return null;
}

function sameWave(a: WaveService, b: WaveService) {
  if (a.macro_category !== b.macro_category || !a.operational_time || !b.operational_time) return false;
  const port = wavePort(a);
  return Boolean(port && sameText(port, wavePort(b)) &&
    Math.abs(minutes(a.operational_time) - minutes(b.operational_time)) <= WAVE_WINDOW_MINUTES);
}

function sidesConflict(a: WaveService, b: WaveService) {
  const left = hotelSide(a);
  const right = hotelSide(b);
  return (left === "west" && right === "east") || (left === "east" && right === "west");
}

/** Servizi da almeno tanti passeggeri si sistemano per primi nella loro nave. */
const BIG_GROUP_FIRST_PAX = 15;

/** Gruppi divisi: mezzi "grandi" usati solo se indispensabili, massimo mezzi, costo per mezzo. */
const BIG_VEHICLE_SEATS = 26;
const GROUP_SPLIT_MAX_VEHICLES = 5;
const GROUP_SPLIT_VEHICLE_COST = 2.5;

/** Oltre questa pausa un servizio non si aggancia al giro precedente. */
const LONG_PAUSE_MINUTES = 60;
/** Entro questo tempo l'autista è ancora "in zona" per la continuità di Mario. */
const SAME_SIDE_MEMORY_MINUTES = 180;

/** Clienti ritirati da meno di questo tempo sono ancora a bordo (capienza). */
const ON_BOARD_WINDOW_MINUTES = 45;

function evaluateAppend(group: PlannerProposedGroup, service: AutoAssignPreviewServiceRow, vehicle: PlannerVehicle): CandidateEvaluation {
  const last = group.services[group.services.length - 1];
  if (!last?.operational_time || !service.operational_time) {
    return { ok: false, score: -200, buffer: 0, warnings: [], explanation: [], reason: "Orario operativo mancante" };
  }

  const available = minutes(service.operational_time) - minutes(last.operational_time);
  // Dopo una pausa lunga il servizio apre un giro nuovo: così il lavoro va a chi è
  // libero o già in zona, invece di allungare un giro iniziato ore prima.
  if (available > LONG_PAUSE_MINUTES && service.macro_category !== "ESCURSIONE") {
    return { ok: false, score: -120, buffer: 0, warnings: [], explanation: [], reason: `Pausa di ${available} minuti: nuovo giro` };
  }
  // Ondata di Mario: stesso porto e stessa ora; un autista per lato dell'isola.
  const waveMates = group.services.filter((item) => sameWave(item, service));
  if (waveMates.some((item) => sidesConflict(item, service))) {
    return { ok: false, score: -150, buffer: 0, warnings: [], explanation: [], reason: "Stessa ondata ma lato dell'isola diverso" };
  }
  const sameWaveSide = waveMates.length > 0;
  const samePickupBatch = last.macro_category === service.macro_category
    && sameText(last.pickup_label, service.pickup_label)
    && ["PARTENZA", "ARRIVO", "NAVETTA", "ESCURSIONE"].includes(service.macro_category);
  // Stesso punto di ritiro (es. arrivi dello stesso aliscafo): si caricano insieme, nessun margine.
  const buffer = samePickupBatch
    ? { minutes: 0, warning: null }
    : sameWaveSide && service.macro_category === "ARRIVO"
      ? { minutes: 0, warning: null } // stesso aliscafo: si caricano tutti al porto
      : estimateTravelBuffer(last, service);
  // A bordo ci sono solo i clienti dei ritiri recenti: quelli di ore prima sono già scesi.
  const serviceMin = minutes(service.operational_time);
  const onBoardPax = group.services
    // Le escursioni durano ore: i loro clienti restano a bordo.
    .filter((item) => item.macro_category === "ESCURSIONE" || service.macro_category === "ESCURSIONE" ||
      (item.operational_time && serviceMin - minutes(item.operational_time) < ON_BOARD_WINDOW_MINUTES))
    .reduce((sum, item) => sum + (item.pax ?? 0), 0);
  const totalPax = onBoardPax + (service.pax ?? 0);
  const warnings = buffer.warning ? [buffer.warning] : [];
  const explanation: string[] = [];
  let score = 0;

  if (totalPax > (vehicle.capacity ?? 0)) {
    return { ok: false, score: -100, buffer: buffer.minutes, warnings, explanation, reason: "Capienza mezzo insufficiente" };
  }
  if (available < buffer.minutes) {
    return {
      ok: false,
      score: -200,
      buffer: buffer.minutes,
      warnings,
      explanation,
      reason: `Buffer insufficiente: ${available} minuti disponibili, ${buffer.minutes} richiesti`,
    };
  }
  if (!macroCompatible(last.macro_category, service.macro_category)) {
    return { ok: false, score: -80, buffer: buffer.minutes, warnings, explanation, reason: "Macro-categorie non compatibili" };
  }

  if (sameText(last.destination_label, service.pickup_label)) {
    score += 70;
    explanation.push("Continuita percorso destinazione -> pickup");
  }
  if (sameWaveSide) {
    score += 150;
    explanation.push("Stessa ondata (porto e orario) e stesso lato dell'isola");
  }
  if (samePickupBatch) {
    score += 110;
    explanation.push("Servizi con stesso pickup operativo");
  }
  if (sameText(last.pickup_label, service.pickup_label) || sameText(last.destination_label, service.destination_label)) {
    score += 100;
    explanation.push("Servizi nello stesso punto/hotel");
  }
  if (sameText(serviceStartZone(last as AutoAssignPreviewServiceRow), serviceStartZone(service))) {
    score += 80;
    explanation.push(`Pickup nella stessa zona ${serviceStartZone(service)}`);
  }
  if (last.macro_category === service.macro_category) {
    score += 60;
    explanation.push(`Stesso macro-flusso ${service.macro_category}`);
  }
  if (available <= buffer.minutes + 30) {
    score += 50;
    explanation.push(`Buffer ${buffer.minutes} minuti rispettato`);
  }
  score += 40;
  explanation.push(`Capienza mezzo ${vehicle.capacity ?? "?"}, pax totale ${totalPax}`);

  if (warnings.length > 0) score -= 150;
  if (group.services.length >= 4) score -= 50;
  if (service.macro_category === "ESCURSIONE" && (service.pax ?? 0) >= 15) score -= 80;

  return { ok: score >= 50, score, buffer: buffer.minutes, warnings, explanation };
}

function driverAvailable(driver: PlannerDriver, time: string, endTime?: string | null) {
  return canDriverCoverInterval(
    {
      available: driver.available,
      available_from: driver.available_from,
      available_to: driver.available_to,
    },
    { start_time: time, end_time: endTime ?? formatMinutes(minutes(time) + 30) },
    { missingAvailability: "blocker", missingBounds: "warning" }
  ).allowed;
}

function vehicleAvailable(vehicle: PlannerVehicle) {
  return vehicle.available !== false && (vehicle.capacity ?? 0) > 0;
}

function driverCanUseVehicle(driver: PlannerDriver, vehicle: PlannerVehicle) {
  return canDriverUseVehicle(driver, vehicle).allowed;
}

/** Catena partenza -> arrivo: minuti dall'ultimo ritiro per essere al porto, e massimo di attesa. */
const PORT_CHAIN_MIN_MINUTES = 30;
const PORT_CHAIN_MAX_MINUTES = 120;

function smallestVehicleAvailableAt(
  vehicles: PlannerVehicle[],
  pax: number,
  vehicleTimeline: Map<string, VehicleTimelineEntry[]>,
  serviceTime: string,
  driver?: PlannerDriver | null,
  durationMin = 30,
  bufferMin = 20
) {
  const serviceMin = minutes(serviceTime);
  const interval = { start_min: serviceMin, end_min: serviceMin + durationMin };
  return [...vehicles]
    .filter((vehicle) => vehicleAvailable(vehicle) && (vehicle.capacity ?? 0) >= pax)
    .filter((vehicle) => !driver || driverCanUseVehicle(driver, vehicle))
    .filter((vehicle) => {
      const key = vehicleResourceKey({ id: vehicle.id, label: vehicle.label }).key;
      if (!key) return false;
      return !findVehicleTimelineConflict(vehicleTimeline.get(key) ?? [], interval, bufferMin);
    })
    .sort((a, b) =>
      vehicleUsageCount(vehicleTimeline, { id: a.id, label: a.label }) - vehicleUsageCount(vehicleTimeline, { id: b.id, label: b.label }) ||
      (a.capacity ?? 0) - (b.capacity ?? 0) ||
      a.label.localeCompare(b.label)
    )[0] ?? null;
}

function proposedService(service: AutoAssignPreviewServiceRow): PlannerProposedService {
  return {
    service_id: service.service_id,
    customer_name: service.customer_name,
    macro_category: service.macro_category,
    operational_time: service.operational_time,
    pickup_label: service.pickup_label,
    pickup_zone: service.pickup_zone,
    destination_label: service.destination_label,
    destination_zone: service.destination_zone,
    pax: service.pax,
  };
}

function groupZones(services: PlannerProposedService[]) {
  return Array.from(new Set(
    services.flatMap((service) => [service.pickup_zone ?? service.pickup_label, service.destination_zone ?? service.destination_label])
      .map(clean)
      .filter((value): value is string => Boolean(value))
  ));
}

function updateGroup(group: PlannerProposedGroup, service: AutoAssignPreviewServiceRow, evaluation: CandidateEvaluation) {
  group.services.push(proposedService(service));
  group.services.sort((a, b) => String(a.operational_time ?? "").localeCompare(String(b.operational_time ?? "")));
  group.start_time = group.services[0]?.operational_time ?? group.start_time;
  group.end_time = group.services[group.services.length - 1]?.operational_time ?? group.end_time;
  group.total_pax += service.pax ?? 0;
  group.macro_categories = Array.from(new Set(group.services.map((item) => item.macro_category)));
  group.zones = groupZones(group.services);
  group.score = Math.round((group.score + evaluation.score) / 2);
  group.confidence = Math.max(50, Math.min(100, group.confidence - evaluation.warnings.length * 10));
  group.explanation = Array.from(new Set([...group.explanation, ...evaluation.explanation]));
  group.warnings = Array.from(new Set([...group.warnings, ...evaluation.warnings]));
}

function createGroup(
  index: number,
  service: AutoAssignPreviewServiceRow,
  driver: PlannerDriver,
  vehicle: PlannerVehicle
): PlannerProposedGroup {
  const explanations = [
    `${service.macro_category} pianificato come giro ${service.macro_category === "ESCURSIONE" && (service.pax ?? 0) >= 15 ? "dedicato" : "compatibile"}`,
    `Capienza mezzo ${vehicle.capacity ?? "?"}, pax totale ${service.pax ?? 0}`,
  ];
  if (service.pickup_zone) explanations.push(`Pickup nella zona ${service.pickup_zone}`);
  if (service.port_arrival || service.port_departure) explanations.push(`Porto ${service.port_arrival ?? service.port_departure}`);

  return {
    temp_group_id: `preview-${String(index).padStart(4, "0")}`,
    driver_id: driver.id,
    driver_name: driver.name,
    vehicle_id: vehicle.id,
    vehicle_label: vehicle.label,
    services: [proposedService(service)],
    start_time: service.operational_time ?? "00:00",
    end_time: service.operational_time ?? "00:00",
    total_pax: service.pax ?? 0,
    macro_categories: [service.macro_category],
    zones: groupZones([proposedService(service)]),
    score: 90,
    confidence: service.confidence_score,
    explanation: explanations,
    warnings: [],
  };
}

function departureRunKey(service: AutoAssignPreviewServiceRow) {
  if (service.macro_category !== "PARTENZA") return null;
  const parts = [service.ferry_company, service.port_departure, service.ferry_departure_time].map(normalize);
  return parts.every(Boolean) ? JSON.stringify(parts) : null;
}

function buildDepartureBatches(candidates: AutoAssignPreviewServiceRow[], maxCapacity: number, routing?: FerryRoadRouting) {
  const pickups = new Map<string, AutoAssignPreviewServiceRow[]>();
  for (const service of candidates) {
    const run = departureRunKey(service);
    if (!run || !service.operational_time || !service.pickup_label || !service.destination_label || !service.pax) continue;
    const key = JSON.stringify([run, service.operational_time, normalize(service.pickup_label), normalize(service.destination_label)]);
    const pickup = pickups.get(key) ?? [];
    pickup.push(service);
    pickups.set(key, pickup);
  }

  const members = new Map<string, AutoAssignPreviewServiceRow[]>();
  const included = new Set<string>();
  for (const pickup of pickups.values()) {
    if (pickup.length < 2) continue;
    const pax = pickup.reduce((total, service) => total + (service.pax ?? 0), 0);
    if (pax > maxCapacity) continue;
    members.set(pickup[0].service_id, pickup);
    for (const service of pickup.slice(1)) included.add(service.service_id);
  }

  const work = candidates.filter((service) => !included.has(service.service_id)).map((service) => {
    const pickup = members.get(service.service_id);
    return pickup ? { ...service, pax: pickup.reduce((total, row) => total + (row.pax ?? 0), 0),
      confidence_score: Math.min(...pickup.map((row) => row.confidence_score)) } : service;
  });
  const runPositions = new Map<string, number[]>();
  work.forEach((service, index) => {
    const run = departureRunKey(service);
    if (!run) return;
    const positions = runPositions.get(run) ?? [];
    positions.push(index);
    runPositions.set(run, positions);
  });
  // Reserve the scarce larger vehicles before smaller pickups on the same sailing.
  // Prima i gruppi che occupano un mezzo grande (es. Villa Svizzera 32 sul 404), poi il resto:
  // altrimenti i piccoli ritiri della stessa nave prendono il mezzo grande e il gruppo resta a piedi.
  const bigFirst = (row: AutoAssignPreviewServiceRow) => ((row.pax ?? 0) >= BIG_GROUP_FIRST_PAX ? row.pax ?? 0 : 0);
  for (const positions of runPositions.values()) {
    if (!positions.some((index) => members.has(work[index].service_id) || bigFirst(work[index]) > 0)) continue;
    const ordered = positions.map((index) => work[index]).sort((a, b) =>
      bigFirst(b) - bigFirst(a) ||
      Number(members.has(b.service_id)) - Number(members.has(a.service_id)) ||
      (members.has(a.service_id) ? (b.pax ?? 0) - (a.pax ?? 0) : 0)
    );
    if (routing) {
      const anchors = new Map<string, AutoAssignPreviewServiceRow>();
      const ties = new Map<string, number[]>();
      ordered.forEach((row, index) => {
        const key = row.operational_time ?? "";
        if (members.has(row.service_id)) {
          if (!anchors.has(key)) anchors.set(key, row);
        } else {
          const indexes = ties.get(key) ?? [];
          indexes.push(index);
          ties.set(key, indexes);
        }
      });
      for (const [key, indexes] of ties) {
        const anchor = anchors.get(key);
        if (!anchor || indexes.length < 2) continue;
        const distance = (row: AutoAssignPreviewServiceRow) => {
          const leg = routing(anchor.service_id, row.service_id);
          return leg && !leg.nextPickupFixed && (leg.sameMunicipality ?? sameText(anchor.pickup_zone, row.pickup_zone))
            ? leg.betweenSeconds : Number.MAX_VALUE;
        };
        const stops = indexes.map((index) => ordered[index]).sort((a, b) => distance(a) - distance(b));
        indexes.forEach((index, offset) => { ordered[index] = stops[offset]; });
      }
    }
    positions.forEach((index, offset) => { work[index] = ordered[offset]; });
  }
  return { work, members };
}

/** Geographic buffers are estimates; the on-site split and last hotel are unknown. */
export function collectiveServiceImpact(reservations: CollectiveReservation[], service: AutoAssignPreviewServiceRow) {
  if (!service.operational_time) return { blocked: undefined, uncertain: undefined };
  const duration = Math.max(30, estimateTravelBuffer({
    destination_label: service.pickup_label, destination_zone: service.pickup_zone,
    macro_category: service.macro_category, pax: service.pax,
  }, { pickup_label: service.destination_label, pickup_zone: service.destination_zone,
    macro_category: service.macro_category, pax: service.pax }).minutes);
  const impacts = reservations.map((event) => collectiveImpact([event], minutes(service.operational_time),
    duration + estimateTravelBuffer(service, {
      pickup_label: event.port, pickup_zone: event.port, macro_category: "ARRIVO", pax: 0,
    }).minutes));
  return { blocked: impacts.find((impact) => impact.blocked)?.blocked,
    uncertain: impacts.find((impact) => impact.uncertain)?.uncertain };
}

export function planAutoAssignPreview(args: {
  services: AutoAssignPreviewServiceRow[];
  drivers: PlannerDriver[];
  vehicles: PlannerVehicle[];
  availability_confirmed: boolean;
  locked_assignments?: PlannerLockedAssignment[];
  ferryRoadRouting?: FerryRoadRouting;
  collectiveReservations?: CollectiveReservation[];
}): PlannerResult {
  const protectedLocked = args.services
    .filter((service) => service.is_locked)
    .map((service) => {
      const locked = args.locked_assignments?.find((assignment) => assignment.service_id === service.service_id);
      return {
        service_id: service.service_id,
        customer_name: service.customer_name,
        driver_id: locked?.driver_id ?? null,
        driver_name: locked?.driver_name ?? null,
        vehicle_id: locked?.vehicle_id ?? null,
        vehicle_label: locked?.vehicle_label ?? null,
        operational_time: service.operational_time,
      };
    });

  const collectiveIds = new Set(args.collectiveReservations?.flatMap((event) => event.serviceIds));
  const candidates = args.services
    .filter((service) =>
      !collectiveIds.has(service.service_id) &&
      service.assignable &&
      !service.needs_review &&
      !service.is_locked &&
      !service.already_assigned &&
      service.confidence_score >= 80
    )
    .sort((a, b) =>
      String(a.operational_time ?? "").localeCompare(String(b.operational_time ?? "")) ||
      a.macro_category.localeCompare(b.macro_category)
    );

  const unplanned: PlannerResult["unplanned"] = [];
  const conflicts: PlannerResult["conflicts"] = [];
  if (!args.availability_confirmed) {
    return {
      proposed_groups: [],
      unplanned: candidates.map((service) => ({
        service_id: service.service_id,
        customer_name: service.customer_name,
        reason: "Disponibilita del giorno non confermata",
      })),
      conflicts: [],
      protected_locked: protectedLocked,
      summary: {
        candidate_services: candidates.length,
        proposed_groups_count: 0,
        planned_services_count: 0,
        unplanned_count: candidates.length,
        conflict_count: 0,
        locked_count: protectedLocked.length,
      },
    };
  }

  const drivers = args.drivers.filter((driver) => driver.available !== false);
  const vehicles = args.vehicles.filter(vehicleAvailable);
  const fixedVehicleMode = vehicles.length >= drivers.length;
  const groups: PlannerProposedGroup[] = [];
  const driverEvents = new Map<string, DriverEvent[]>();
  for (const locked of protectedLocked) {
    if (!locked.driver_id || !locked.operational_time) continue;
    driverEvents.set(locked.driver_id, [
      ...(driverEvents.get(locked.driver_id) ?? []),
      { time: minutes(locked.operational_time), zone: null, driverId: locked.driver_id },
    ]);
  }
  const dailyBinding = buildVehicleDailyBinding({
    drivers: drivers.map((driver) => ({ driver_id: driver.id, driver_name: driver.name })),
    vehicles,
    assignments: protectedLocked.map((locked) => ({
      driver_id: locked.driver_id,
      driver_name: locked.driver_name,
      id: locked.vehicle_id,
      label: locked.vehicle_label,
    })),
    allowSharedVehicles: !fixedVehicleMode,
  });
  const driverVehicleBinding = new Map<string, PlannerVehicle>();
  const vehicleDriverBinding = new Map<string, string>();
  for (const [driverKey, vehicle] of dailyBinding.driver_to_vehicle.entries()) {
    const driverId = driverKey.replace(/^driver:/, "");
    const matched = vehicles.find((item) =>
      (vehicle.id && item.id === vehicle.id) || (!vehicle.id && vehicle.label && item.label === vehicle.label)
    );
    if (!matched) continue;
    driverVehicleBinding.set(driverId, matched);
    const vehicleKey = vehicleResourceKey({ id: matched.id, label: matched.label }).key;
    if (vehicleKey) vehicleDriverBinding.set(vehicleKey, driverId);
  }
  const vehicleTimeline = new Map<string, Array<VehicleTimelineEntry & { missionId?: string }>>();
  for (const locked of protectedLocked) {
    if (!locked.vehicle_label || !locked.operational_time) continue;
    const keyInfo = vehicleResourceKey({ id: locked.vehicle_id, label: locked.vehicle_label });
    if (!keyInfo.key) continue;
    const startMin = minutes(locked.operational_time);
    vehicleTimeline.set(keyInfo.key, [
      ...(vehicleTimeline.get(keyInfo.key) ?? []),
      {
        start_min: startMin,
        end_min: startMin + 30,
        driver_id: locked.driver_id,
        driver_name: locked.driver_name,
        vehicle_id: locked.vehicle_id ?? null,
        vehicle_label: locked.vehicle_label,
        warning: keyInfo.warning,
      },
    ]);
  }

  let nextGroupIndex = 1;

  const { work, members } = buildDepartureBatches(candidates, Math.max(0, ...vehicles.map((vehicle) => vehicle.capacity ?? 0)), args.ferryRoadRouting);
  const workById = new Map(work.map((service) => [service.service_id, service]));
  const roadMissions = new Set<string>();
  for (const service of work) {
    if (!service.operational_time || !service.pickup_label || !service.destination_label) {
      unplanned.push({ service_id: service.service_id, customer_name: service.customer_name, reason: "Servizio operativo incompleto" });
      continue;
    }

    const impact = collectiveServiceImpact(args.collectiveReservations ?? [], service);
    if (impact.blocked) {
      const reason = `Da confermare con Mario: convocazione TUTTI ${impact.blocked.label}; possibile liberazione anticipata solo sul posto`;
      unplanned.push({ service_id: service.service_id, customer_name: service.customer_name, reason });
      conflicts.push({ service_id: service.service_id, conflict_type: "collective_convocation", reason });
      continue;
    }
    const serviceTime = service.operational_time;
    const currentMin = minutes(serviceTime);
    const poolForDriver = (driver: PlannerDriver) => vehiclePoolForDriver(vehicles, driver, drivers, serviceTime);
    // Regola 4: una coincidenza col continente non si aggancia ai giri degli altri se
    // l'autista "coincidenze" è in turno; se non può prenderla, va agli altri come sempre.
    const continentDriverOnDuty = Boolean(service.continent_leg) &&
      drivers.some((item) => item.continent_priority && driverAvailable(item, serviceTime));
    const compatibleGroups = groups
      .filter((group) => !continentDriverOnDuty || drivers.find((item) => item.id === group.driver_id)?.continent_priority)
      .map((group) => {
        const vehicle = vehicles.find((item) => item.id === group.vehicle_id);
        const driver = drivers.find((item) => item.id === group.driver_id);
        if (!vehicle || !driver || !driverAvailable(driver, serviceTime) || !poolForDriver(driver).includes(vehicle)) return null;
        const roadMission = roadMissions.has(group.temp_group_id);
        const last = group.services.at(-1);
        const previous = last ? workById.get(last.service_id) : undefined;
        const run = departureRunKey(service);
        if (args.ferryRoadRouting && previous?.macro_category === "PARTENZA" && service.macro_category === "PARTENZA" &&
            !sameText(previous.pickup_label, service.pickup_label)) {
          // Conta gli hotel, non i servizi: più clienti dello stesso hotel sono un solo ritiro
          // (es. due servizi al Re Ferdinando + Isola Verde = 2 ritiri).
          const pickupStops = new Set(group.services.map((stop) => normalize(stop.pickup_label))).size;
          if (!run || departureRunKey(previous) !== run || (!roadMission && pickupStops !== 1) ||
              pickupStops >= 3 || !last?.operational_time || !service.ferry_departure_time ||
              !driverCanUseVehicle(driver, vehicle) || group.total_pax + (service.pax ?? 0) > (vehicle.capacity ?? 0)) return null;
          const leg = args.ferryRoadRouting(previous.service_id, service.service_id);
          if (!leg) return null;
          const schedule = scheduleFerryPickup({
            first: minutes(last.operational_time),
            nominal: currentMin,
            sailing: minutes(service.ferry_departure_time),
            mayShift: !leg.nextPickupFixed && currentMin === minutes(previous.operational_time) &&
              (leg.sameMunicipality ?? sameText(previous.pickup_zone, service.pickup_zone)),
            maxShift: roadMission ? 15 : 10,
            firstPax: last.pax ?? 0,
            secondPax: service.pax ?? 0,
            leg,
          });
          if (!schedule) return null;
          const pickup = formatMinutes(schedule.pickup);
          const arrival = formatMinutes(schedule.portArrival);
          const reserveEnd = Math.max(schedule.portArrival, schedule.pickup + 30);
          if (!driverAvailable(driver, group.start_time, arrival) ||
              !vehiclePoolForDriver(vehicles, driver, drivers, pickup).includes(vehicle) ||
              !vehiclePoolForDriver(vehicles, driver, drivers, arrival).includes(vehicle)) return null;
          if ((args.collectiveReservations ?? []).some((event) =>
            minutes(group.start_time) < timeMinutes(event.last_departure) &&
            reserveEnd > timeMinutes(event.arrival))) return null;
          const start = minutes(group.start_time);
          const key = vehicleResourceKey({ id: vehicle.id, label: vehicle.label }).key;
          const entries = key ? vehicleTimeline.get(key) ?? [] : [];
          if (entries.some((entry) =>
            entry.missionId !== group.temp_group_id &&
            entry.start_min < reserveEnd && entry.end_min > start
          )) return null;
          if ((driverEvents.get(driver.id) ?? []).some((event) => event.missionId !== group.temp_group_id &&
              event.time >= start - 30 && event.time < reserveEnd)) return null;

          const evaluation: CandidateEvaluation = {
            ok: true,
            score: roadMission ? 181 : 180,
            buffer: schedule.pickup - start,
            warnings: ["Giro con più hotel da verificare"],
            explanation: [
              `Ritiri proposti: ${group.services.map((stop) => `${stop.operational_time} ${stop.pickup_label}`).join(", ")}, ${pickup} ${service.pickup_label}. Arrivo stimato al porto ${arrival}`,
              ...(schedule.pickup !== currentMin ? [`Aggiornare il ritiro di ${service.pickup_label} dalle ${serviceTime} alle ${pickup} nella scheda servizio prima di assegnare`] : []),
            ],
          };
          return { group, evaluation, pickup, reserveEnd };
        }
        if (roadMission) return null;
        const evaluation = evaluateAppend(group, service, vehicle);
        return evaluation.ok ? { group, evaluation, pickup: serviceTime, reserveEnd: null } : null;
      })
      .filter((value): value is NonNullable<typeof value> => value !== null)
      .sort((a, b) => b.evaluation.score - a.evaluation.score);

    const bestGroup = compatibleGroups[0];
    if (bestGroup && bestGroup.evaluation.score >= 80) {
      if (bestGroup.reserveEnd !== null) {
        bestGroup.group.explanation = bestGroup.group.explanation.filter((line) => !line.startsWith("Ritiri proposti:") && !line.startsWith("Capienza mezzo "));
      }
      updateGroup(bestGroup.group, { ...service, operational_time: bestGroup.pickup }, bestGroup.evaluation);
      if (impact.uncertain) bestGroup.group.warnings.push("Da confermare con Mario: disponibilità e posizione dopo TUTTI stimate, smistamento svolto al porto");
      const pickupMin = minutes(bestGroup.pickup);
      if (bestGroup.reserveEnd !== null) {
        roadMissions.add(bestGroup.group.temp_group_id);
        bestGroup.group.explanation.push(`Capienza mezzo ${vehicles.find((vehicle) => vehicle.id === bestGroup.group.vehicle_id)?.capacity ?? "?"}, pax totale ${bestGroup.group.total_pax}`);
      }
      driverEvents.set(bestGroup.group.driver_id, [
        ...(driverEvents.get(bestGroup.group.driver_id) ?? []),
        { time: Math.max(pickupMin, (bestGroup.reserveEnd ?? pickupMin + 30) - 30), zone: serviceEndZone(service), driverId: bestGroup.group.driver_id, missionId: bestGroup.group.temp_group_id },
      ]);
      const keyInfo = vehicleResourceKey({ id: bestGroup.group.vehicle_id, label: bestGroup.group.vehicle_label });
      if (keyInfo.key) vehicleTimeline.set(keyInfo.key, [
        ...(vehicleTimeline.get(keyInfo.key) ?? []),
        {
          missionId: bestGroup.group.temp_group_id,
          start_min: pickupMin,
          end_min: bestGroup.reserveEnd ?? pickupMin + 30,
          driver_id: bestGroup.group.driver_id,
          driver_name: bestGroup.group.driver_name,
          vehicle_id: bestGroup.group.vehicle_id,
          vehicle_label: bestGroup.group.vehicle_label,
          warning: keyInfo.warning,
        },
      ]);
      continue;
    }

    const poolForNewGroup = (driver: PlannerDriver) => {
      const pool = poolForDriver(driver);
      if (driver.vehicle_slots?.length) return pool;
      const bound = driverVehicleBinding.get(driver.id);
      if (bound) return pool.filter((vehicle) => vehicle.id === bound.id);
      return pool.filter((vehicle) => {
        if (!fixedVehicleMode) return true;
        const key = vehicleResourceKey({ id: vehicle.id, label: vehicle.label }).key;
        return Boolean(key && !vehicleDriverBinding.has(key));
      });
    };
    // Catena di Mario "lascio chi parte, prendo chi arriva": un autista che ha appena
    // portato una partenza al porto può prendere gli arrivi dallo stesso porto senza
    // il margine di 20 minuti, e ha la precedenza sugli altri autisti.
    const chainAtPort = (item: PlannerDriver) => {
      if (service.macro_category !== "ARRIVO") return false;
      const port = serviceStartZone(service);
      const previous = (driverEvents.get(item.id) ?? [])
        .filter((event) => event.time <= currentMin)
        .sort((a, b) => b.time - a.time)[0];
      return Boolean(previous && sameText(previous.zone, port) &&
        currentMin >= previous.time + PORT_CHAIN_MIN_MINUTES && currentMin - previous.time <= PORT_CHAIN_MAX_MINUTES);
    };
    const vehicleBuffer = (item: PlannerDriver) => (chainAtPort(item) ? 0 : 20);
    const proposeGroupSplit = (candidates: PlannerDriver[]): PlannerSplitPart[] | null => {
      const free = candidates
        .filter((item) => !(driverEvents.get(item.id) ?? []).some((event) => Math.abs(event.time - currentMin) < 30))
        .map((item) => {
          const usable = poolForNewGroup(item)
            .filter((candidate) => driverCanUseVehicle(item, candidate) &&
              smallestVehicleAvailableAt([candidate], 1, vehicleTimeline, service.operational_time!, item, 30, vehicleBuffer(item)) !== null)
            .sort((a, b) => (b.capacity ?? 0) - (a.capacity ?? 0));
          return usable[0] ? { driver: item, vehicle: usable[0] } : null;
        })
        .filter((value): value is { driver: PlannerDriver; vehicle: PlannerVehicle } => value !== null)
        .sort((a, b) => (b.vehicle.capacity ?? 0) - (a.vehicle.capacity ?? 0));
      // Un mezzo per autista, niente doppioni. Come Mario: prima senza i mezzi grandi
      // (oltre 26 posti), poi la combinazione con meno posti vuoti e pochi mezzi
      // (costo = posti vuoti + 2,5 per mezzo; es. 44 pax -> 25 + 14 + 8, 48 -> 26 + 14 + 8).
      const seen = new Set<string>();
      const options = free.filter(({ vehicle: candidate }) => {
        if (seen.has(candidate.id) || !(candidate.capacity ?? 0)) return false;
        seen.add(candidate.id);
        return true;
      }).slice(0, 12);
      const pax = service.pax ?? 0;
      const best = (pool: typeof options) => {
        let chosen: typeof options | null = null;
        let chosenCost = Number.POSITIVE_INFINITY;
        const total = pool.length;
        for (let mask = 1; mask < 1 << total; mask += 1) {
          const picked = pool.filter((_, index) => mask & (1 << index));
          if (picked.length < 2 || picked.length > GROUP_SPLIT_MAX_VEHICLES) continue;
          const seats = picked.reduce((sum, option) => sum + (option.vehicle.capacity ?? 0), 0);
          if (seats < pax) continue;
          const cost = seats - pax + GROUP_SPLIT_VEHICLE_COST * picked.length;
          if (cost < chosenCost) { chosen = picked; chosenCost = cost; }
        }
        return chosen;
      };
      const picked = best(options.filter((option) => (option.vehicle.capacity ?? 0) <= BIG_VEHICLE_SEATS)) ?? best(options);
      if (!picked) return null;
      let remaining = pax;
      return [...picked]
        .sort((a, b) => (b.vehicle.capacity ?? 0) - (a.vehicle.capacity ?? 0))
        .map(({ driver: item, vehicle: candidate }) => {
          const share = Math.min(candidate.capacity ?? 0, remaining);
          remaining -= share;
          return { driver_id: item.id, driver_name: item.name, vehicle_id: candidate.id, vehicle_label: candidate.label, pax: share };
        });
    };
    const continentFirst = (item: PlannerDriver) => Boolean(service.continent_leg && item.continent_priority);
    // Regola 3 di Mario: chi ha appena lavorato sullo stesso lato dell'isola continua lì.
    const sameSideAsBefore = (item: PlannerDriver) => {
      const side = hotelSide(service);
      if (!side || side === "both") return false;
      const previous = groups
        .filter((group) => group.driver_id === item.id)
        .flatMap((group) => group.services)
        .filter((stop) => stop.operational_time && minutes(stop.operational_time) <= currentMin &&
          currentMin - minutes(stop.operational_time) <= SAME_SIDE_MEMORY_MINUTES)
        .sort((a, b) => minutes(b.operational_time) - minutes(a.operational_time))[0];
      const previousSide = previous ? hotelSide(previous) : null;
      return previousSide === side;
    };
    const driverCandidates = [...drivers]
      .filter((item) => driverAvailable(item, service.operational_time!))
      .filter((item) => {
        const pool = poolForNewGroup(item);
        if (!fixedVehicleMode && !item.vehicle_slots?.length) return true;
        return pool.some((vehicle) => (vehicle.capacity ?? 0) >= (service.pax ?? 0) && driverCanUseVehicle(item, vehicle));
      })
      .filter((item) => {
        const events = driverEvents.get(item.id) ?? [];
        return !events.some((event) => Math.abs(event.time - currentMin) < 30);
      })
      .sort((a, b) => Number(chainAtPort(b)) - Number(chainAtPort(a)) ||
        Number(continentFirst(b)) - Number(continentFirst(a)) ||
        Number(sameSideAsBefore(b)) - Number(sameSideAsBefore(a)) ||
        (driverEvents.get(a.id)?.length ?? 0) - (driverEvents.get(b.id)?.length ?? 0) || a.name.localeCompare(b.name));
    // Se il mezzo del primo autista è già impegnato a quell'ora, prova il successivo
    // invece di lasciare il servizio senza autista.
    const driver = driverCandidates.find((item) =>
      smallestVehicleAvailableAt(poolForNewGroup(item), service.pax ?? 0, vehicleTimeline, service.operational_time!, item, 30, vehicleBuffer(item)) !== null
    ) ?? driverCandidates[0];

    if (!driver) {
      const timeAvailableDrivers = drivers.filter((item) => driverAvailable(item, service.operational_time!));
      // Regola 5 di Mario: un gruppo che non entra in nessun mezzo si divide su più mezzi
      // liberi a quell'ora. È solo una proposta (un servizio ha un solo autista), ma i mezzi
      // vengono occupati così il piano non dà a quegli autisti altri servizi in conflitto.
      const split = (service.pax ?? 0) > 0 ? proposeGroupSplit(timeAvailableDrivers) : null;
      if (split) {
        const label = split.map((part) => `${part.driver_name} ${part.pax} (${part.vehicle_label})`).join(" + ");
        const reason = `Gruppo da dividere su ${split.length} mezzi: ${label}`;
        for (const part of split) {
          driverEvents.set(part.driver_id, [
            ...(driverEvents.get(part.driver_id) ?? []),
            { time: currentMin, zone: serviceEndZone(service), driverId: part.driver_id, missionId: `split-${service.service_id}` },
          ]);
          const keyInfo = vehicleResourceKey({ id: part.vehicle_id, label: part.vehicle_label });
          if (keyInfo.key) vehicleTimeline.set(keyInfo.key, [
            ...(vehicleTimeline.get(keyInfo.key) ?? []),
            {
              missionId: `split-${service.service_id}`, start_min: currentMin, end_min: currentMin + 30,
              driver_id: part.driver_id, driver_name: part.driver_name, vehicle_id: part.vehicle_id,
              vehicle_label: part.vehicle_label, warning: keyInfo.warning,
            },
          ]);
        }
        conflicts.push({ service_id: service.service_id, conflict_type: "group_split", reason });
        unplanned.push({ service_id: service.service_id, customer_name: service.customer_name, reason, split });
        continue;
      }
      const reason = timeAvailableDrivers.length > 0
        ? "Nessun mezzo disponibile compatibile con abilitazione autista e capienza"
        : "Nessun autista disponibile nella finestra operativa";
      conflicts.push({ service_id: service.service_id, conflict_type: timeAvailableDrivers.length > 0 ? "driver_vehicle_eligibility" : "driver_availability", reason });
      unplanned.push({ service_id: service.service_id, customer_name: service.customer_name, reason });
      continue;
    }

    const boundVehicle = driverVehicleBinding.get(driver.id) ?? null;
    const availableVehiclePool = poolForNewGroup(driver);
    const vehicle = smallestVehicleAvailableAt(availableVehiclePool, service.pax ?? 0, vehicleTimeline, service.operational_time, driver, 30, vehicleBuffer(driver));
    if (!vehicle) {
      const reason = boundVehicle
        ? "Mezzo fisso dell'autista non disponibile nella finestra operativa"
        : fixedVehicleMode
          ? "Nessun mezzo libero da associare all'autista per la giornata"
          : "Nessun mezzo disponibile con capienza sufficiente";
      conflicts.push({ service_id: service.service_id, conflict_type: "capacity", reason });
      unplanned.push({ service_id: service.service_id, customer_name: service.customer_name, reason });
      continue;
    }

    const vehicleKey = vehicleResourceKey({ id: vehicle.id, label: vehicle.label }).key;
    if (fixedVehicleMode && vehicleKey && !driver.vehicle_slots?.length) {
      const boundDriver = vehicleDriverBinding.get(vehicleKey);
      if (boundDriver && boundDriver !== driver.id) {
        conflicts.push({
          service_id: service.service_id,
          conflict_type: "same_vehicle_different_driver_same_day",
          reason: "Mezzo gia assegnato a un altro autista per questa giornata",
        });
        unplanned.push({
          service_id: service.service_id,
          customer_name: service.customer_name,
          reason: "Mezzo gia assegnato a un altro autista per questa giornata",
        });
        continue;
      }
      driverVehicleBinding.set(driver.id, vehicle);
      vehicleDriverBinding.set(vehicleKey, driver.id);
    }

    const group = createGroup(nextGroupIndex, service, driver, vehicle);
    if (chainAtPort(driver)) group.explanation.push(`Catena al porto: ${driver.name} lascia una partenza a ${serviceStartZone(service)} e prende questo arrivo`);
    if (impact.uncertain) group.warnings.push("Da confermare con Mario: disponibilità e posizione dopo TUTTI stimate, smistamento svolto al porto");
    nextGroupIndex += 1;
    if (service.macro_category === "ESCURSIONE" && (service.pax ?? 0) >= 15) {
      group.warnings.push("Escursione pax alto: giro dedicato consigliato");
      group.explanation.push("Escursione separata per pax alto");
    }
    groups.push(group);
    driverEvents.set(driver.id, [
      ...(driverEvents.get(driver.id) ?? []),
      { time: currentMin, zone: serviceEndZone(service), driverId: driver.id, missionId: group.temp_group_id },
    ]);
    const keyInfo = vehicleResourceKey({ id: vehicle.id, label: vehicle.label });
    if (keyInfo.key) vehicleTimeline.set(keyInfo.key, [
      ...(vehicleTimeline.get(keyInfo.key) ?? []),
      {
        missionId: group.temp_group_id,
        start_min: currentMin,
        end_min: currentMin + 30,
        driver_id: driver.id,
        driver_name: driver.name,
        vehicle_id: vehicle.id,
        vehicle_label: vehicle.label,
        warning: keyInfo.warning,
      },
    ]);
  }

  groups.sort((a, b) =>
    b.warnings.length - a.warnings.length ||
    a.start_time.localeCompare(b.start_time)
  );

  for (const group of groups) {
    group.services = group.services.flatMap((service) =>
      members.get(service.service_id)?.map((member) => ({
        ...proposedService(member),
        operational_time: service.operational_time,
      })) ?? [service]
    );
  }
  const expandedUnplanned = unplanned.flatMap((item) =>
    members.get(item.service_id)?.map((service) => ({ ...item, service_id: service.service_id, customer_name: service.customer_name })) ?? [item]
  );
  const expandedConflicts = conflicts.flatMap((item) =>
    members.get(item.service_id)?.map((service) => ({ ...item, service_id: service.service_id })) ?? [item]
  );
  const plannedServicesCount = groups.reduce((sum, group) => sum + group.services.length, 0);
  return {
    proposed_groups: groups,
    unplanned: expandedUnplanned,
    conflicts: expandedConflicts,
    protected_locked: protectedLocked,
    summary: {
      candidate_services: candidates.length,
      proposed_groups_count: groups.length,
      planned_services_count: plannedServicesCount,
      unplanned_count: expandedUnplanned.length,
      conflict_count: expandedConflicts.length,
      locked_count: protectedLocked.length,
    },
  };
}
