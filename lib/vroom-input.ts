/**
 * Motore VROOM — parte pura (testabile): trasforma servizi e mezzi del giorno
 * nel problema per il solutore Python (api/vroom_solve.py) e ne rilegge la
 * risposta. Stesse scelte del prototipo provato sul 18/10 e sull'11/10:
 * - ogni servizio e' un ritiro + consegna con finestre orarie;
 * - i gruppi oltre 25 pax si dividono in parti da 25 (come fa Mario);
 * - ogni mezzo parte da Ischia Porto (le case degli autisti non le conosciamo);
 * - ogni mezzo ha un tetto di servizi proporzionale alle ore di turno
 *   (SLACK 1.5), cosi' il lavoro si distribuisce come nelle liste di Mario.
 */

export type LatLng = { lat: number; lng: number };

export type VroomServiceInput = {
  service_id: string;
  /** "departure" = verso il porto/la nave; tutto il resto usa le finestre degli arrivi. */
  kind: "departure" | "other";
  /** Orario operativo HH:MM (ritiro). */
  time: string | null;
  /** Orario della nave per le partenze (HH:MM), se noto. */
  ship_time: string | null;
  pax: number | null;
  origin: LatLng | null;
  destination: LatLng | null;
};

export type VroomVehicleInput = {
  driver_id: string;
  driver_name: string;
  vehicle_id: string;
  vehicle_label: string;
  capacity: number;
  /** Minuti dalla mezzanotte. */
  from_min: number;
  to_min: number;
};

export type VroomProblem = {
  matrix: number[][];
  vehicles: Array<{ id: number; start: number; capacity: number; tw: [number, number]; fixed: number; per_hour: number; max_tasks?: number }>;
  shipments: Array<{
    id: number;
    amount: number;
    priority: number;
    pickup: { loc: number; tw: [number, number]; setup: number; service: number };
    delivery: { loc: number; tw: [number, number]; setup: number; service: number };
  }>;
  exploration_level: number;
  threads: number;
};

export type VroomSolution = {
  routes: Array<{ vehicle_id: number; steps: Array<{ type: "pickup" | "delivery"; id: number; arrival: number }> }>;
  unassigned: number[];
};

export type VroomMeta = {
  shipments: Map<number, { service_id: string; pax: number }>;
  vehicles: Map<number, VroomVehicleInput>;
  partsByService: Map<string, number[]>;
};

export type VroomAssignment = {
  service_id: string;
  driver_id: string;
  driver_name: string;
  vehicle_label: string;
  /** Un giro per mezzo usato: "vroom-<n>". */
  giro: string;
  /** Solo per i gruppi divisi su piu' mezzi. */
  parts: Array<{ driver_id: string; driver_name: string; vehicle_label: string; pax: number }> | null;
};

export const VROOM_DEPOT: LatLng = { lat: 40.7437, lng: 13.9447 }; // Ischia Porto
export const VROOM_SPLIT_MAX = 25;
export const VROOM_SLACK = 1.5;

export function hhmmToMinutes(value: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value ?? "");
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Tempo stimato in secondi quando OSRM non risponde: linea d'aria x1.35 a 28 km/h, minimo 2 minuti. */
export function estimateTravelSeconds(a: LatLng, b: LatLng): number {
  if (a.lat === b.lat && a.lng === b.lng) return 0;
  const dx = (b.lng - a.lng) * 111.32 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  const dy = (b.lat - a.lat) * 110.57;
  const km = Math.hypot(dx, dy) * 1.35;
  return Math.round(Math.max(120, (km / 28) * 3600));
}

export function estimateMatrix(locations: LatLng[]): number[][] {
  return locations.map((a) => locations.map((b) => estimateTravelSeconds(a, b)));
}

/** Prepara il problema (senza matrice: la calcola il chiamante su `locations`). */
export function buildVroomProblem(args: {
  services: VroomServiceInput[];
  vehicles: VroomVehicleInput[];
  depot?: LatLng;
  slack?: number;
}): { problem: VroomProblem; locations: LatLng[]; meta: VroomMeta; skipped: string[] } {
  const locations: LatLng[] = [];
  const indexByKey = new Map<string, number>();
  const loc = (point: LatLng) => {
    const key = `${point.lat.toFixed(4)},${point.lng.toFixed(4)}`;
    if (!indexByKey.has(key)) {
      indexByKey.set(key, locations.length);
      locations.push({ lat: Number(point.lat.toFixed(4)), lng: Number(point.lng.toFixed(4)) });
    }
    return indexByKey.get(key)!;
  };
  const depot = loc(args.depot ?? VROOM_DEPOT);

  const meta: VroomMeta = { shipments: new Map(), vehicles: new Map(), partsByService: new Map() };
  const shipments: VroomProblem["shipments"] = [];
  const skipped: string[] = [];
  let nextShipment = 0;
  for (const service of args.services) {
    const t = hhmmToMinutes(service.time);
    const pax = service.pax ?? 0;
    if (!service.origin || !service.destination || t === null || pax <= 0) {
      skipped.push(service.service_id);
      continue;
    }
    const o = loc(service.origin);
    const d = loc(service.destination);
    const t0 = t * 60;
    let pickupTw: [number, number];
    let deliveryTw: [number, number];
    if (service.kind === "departure") {
      const ship = hhmmToMinutes(service.ship_time);
      const deadline = ship !== null && ship * 60 > t0 ? (ship - 10) * 60 : t0 + 75 * 60;
      pickupTw = [Math.max(0, t0 - 10 * 60), t0 + 15 * 60];
      deliveryTw = [t0, Math.max(deadline, t0 + 10 * 60)];
    } else {
      pickupTw = [Math.max(0, t0 - 5 * 60), t0 + 20 * 60];
      deliveryTw = [t0, t0 + 100 * 60];
    }
    const chunks: number[] = [];
    for (let left = pax; left > 0; left -= VROOM_SPLIT_MAX) chunks.push(Math.min(VROOM_SPLIT_MAX, left));
    const ids: number[] = [];
    for (const amount of chunks) {
      nextShipment += 1;
      ids.push(nextShipment);
      meta.shipments.set(nextShipment, { service_id: service.service_id, pax: amount });
      shipments.push({
        id: nextShipment,
        amount,
        priority: 50,
        pickup: { loc: o, tw: pickupTw, setup: 150, service: 30 },
        delivery: { loc: d, tw: deliveryTw, setup: 90, service: 30 },
      });
    }
    meta.partsByService.set(service.service_id, ids);
  }

  const usable = args.vehicles.filter((vehicle) => vehicle.to_min > vehicle.from_min && vehicle.capacity > 0);
  const totalMinutes = usable.reduce((sum, vehicle) => sum + (vehicle.to_min - vehicle.from_min), 0);
  const slack = args.slack ?? VROOM_SLACK;
  const vehicles: VroomProblem["vehicles"] = usable.map((vehicle, index) => {
    const id = index + 1;
    meta.vehicles.set(id, vehicle);
    const quota = totalMinutes > 0
      ? Math.max(4, Math.ceil((shipments.length * (vehicle.to_min - vehicle.from_min) / totalMinutes) * slack))
      : 4;
    return {
      id,
      start: depot,
      capacity: vehicle.capacity,
      tw: [vehicle.from_min * 60, vehicle.to_min * 60 + 30 * 60],
      fixed: 0,
      per_hour: 3600,
      max_tasks: 2 * quota,
    };
  });

  return {
    problem: { matrix: [], vehicles, shipments, exploration_level: 5, threads: 2 },
    locations,
    meta,
    skipped,
  };
}

/** Rilegge la risposta del solutore: un autista "principale" per servizio (la parte piu' grande). */
export function mapVroomSolution(meta: VroomMeta, solution: VroomSolution): { assignments: VroomAssignment[]; unassigned: string[] } {
  const vehicleByShipment = new Map<number, number>();
  for (const route of solution.routes) {
    for (const step of route.steps) {
      if (step.type === "pickup") vehicleByShipment.set(step.id, route.vehicle_id);
    }
  }
  const assignments: VroomAssignment[] = [];
  const unassigned: string[] = [];
  for (const [serviceId, ids] of meta.partsByService) {
    const parts = ids.flatMap((id) => {
      const vehicleId = vehicleByShipment.get(id);
      const vehicle = vehicleId === undefined ? undefined : meta.vehicles.get(vehicleId);
      const shipment = meta.shipments.get(id);
      return vehicle && shipment && vehicleId !== undefined
        ? [{ vehicleId, driver_id: vehicle.driver_id, driver_name: vehicle.driver_name, vehicle_label: vehicle.vehicle_label, pax: shipment.pax }]
        : [];
    });
    if (!parts.length) {
      unassigned.push(serviceId);
      continue;
    }
    const main = parts.reduce((best, part) => (part.pax > best.pax ? part : best));
    assignments.push({
      service_id: serviceId,
      driver_id: main.driver_id,
      driver_name: main.driver_name,
      vehicle_label: main.vehicle_label,
      giro: `vroom-${main.vehicleId}`,
      parts: parts.length > 1 ? parts.map(({ driver_id, driver_name, vehicle_label, pax }) => ({ driver_id, driver_name, vehicle_label, pax })) : null,
    });
  }
  return { assignments, unassigned };
}

/** Chiave d'accesso al solutore: sha256("vroom:" + segreto), calcolata come in api/vroom_solve.py. */
export async function vroomAccessKey(secret: string): Promise<string> {
  const data = new TextEncoder().encode(`vroom:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
