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
  /** Assegnazione bloccata dall'operatore: solo i mezzi di questo autista. */
  locked_driver_id?: string | null;
  /** Coincidenza col continente (regola 4 di Mario): prima all'autista "coincidenze". */
  continent_leg?: boolean;
  /** Lato dell'isola dell'hotel (regola 2 di Mario). */
  side?: IslandSide | null;
};

/** Ovest = Forio, Lacco, Serrara; est = Ischia, Barano; Casamicciola va con tutti e due. */
export type IslandSide = "west" | "east" | "both";

/** Fascia in cui nessun mezzo è libero (convocazione TUTTI), in minuti dalla mezzanotte. */
export type VroomBlackout = { from_min: number; to_min: number };

export type VroomVehicleInput = {
  driver_id: string;
  driver_name: string;
  vehicle_id: string;
  vehicle_label: string;
  capacity: number;
  /** Minuti dalla mezzanotte. */
  from_min: number;
  to_min: number;
  /** Autista "coincidenze" (driver_profiles.continent_priority). */
  continent_priority?: boolean;
};

export type VroomProblem = {
  matrix: number[][];
  /** Costi (secondi + penalità di zona); se mancano, VROOM usa i tempi. */
  costs?: number[][];
  vehicles: Array<{ id: number; start: number; capacity: number; tw: [number, number]; fixed: number; per_hour: number; max_tasks?: number; skills: number[] }>;
  shipments: Array<{
    id: number;
    amount: number;
    priority: number;
    skills?: number[];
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
  /** Spedizioni con un'abilità "di preferenza": si tolgono se nessuno può farle. */
  softSkill: Map<number, number>;
};

export type VroomPassengerCoverage = { requested: number; covered: number };

export type VroomAssignment = {
  service_id: string;
  driver_id: string;
  driver_name: string;
  vehicle_label: string;
  /** Un giro per mezzo usato: "vroom-<n>". */
  giro: string;
  coverage: VroomPassengerCoverage;
  /** Solo per i gruppi divisi su piu' mezzi. */
  parts: Array<{ driver_id: string; driver_name: string; vehicle_label: string; pax: number }> | null;
};

export const VROOM_DEPOT: LatLng = { lat: 40.7437, lng: 13.9447 }; // Ischia Porto
export const VROOM_SPLIT_MAX = 25;
export const VROOM_SLACK = 1.5;
/** Penalità (in secondi di costo) per passare da un hotel dell'ovest a uno dell'est nello stesso giro. */
export const VROOM_SIDE_PENALTY = 1200;
/** Abilità dei mezzi dell'autista "coincidenze" (fuori dal campo degli id autista). */
export const VROOM_CONTINENT_SKILL = 100000;

export function islandSide(text: string | null | undefined): IslandSide | null {
  const value = String(text ?? "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
  if (!value.trim()) return null;
  if (/casamicciola/.test(value)) return "both";
  if (/(forio|lacco|serrara|sant.?angelo|fontana|panza|citara|cuotto)/.test(value)) return "west";
  if (/(ischia|barano|testaccio|fiaiano|cartaromana|campagnano)/.test(value)) return "east";
  return null;
}

/** Tempi + penalità quando un giro passa da un lato all'altro dell'isola (Casamicciola esclusa). */
export function buildCostMatrix(durations: number[][], locationSides: Array<IslandSide | null>, penalty = VROOM_SIDE_PENALTY): number[][] {
  return durations.map((row, i) => row.map((value, j) => {
    const a = locationSides[i];
    const b = locationSides[j];
    return value + ((a === "west" && b === "east") || (a === "east" && b === "west") ? penalty : 0);
  }));
}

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
  blackouts?: VroomBlackout[];
}): { problem: VroomProblem; locations: LatLng[]; locationSides: Array<IslandSide | null>; meta: VroomMeta; skipped: string[]; blocked: Array<{ service_id: string; reason: string }> } {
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

  const meta: VroomMeta = { shipments: new Map(), vehicles: new Map(), partsByService: new Map(), softSkill: new Map() };
  const continentDriverOnDuty = args.vehicles.some((vehicle) => vehicle.continent_priority && vehicle.capacity > 0);
  const shipments: VroomProblem["shipments"] = [];
  const skipped: string[] = [];
  const sideByLocation = new Map<number, IslandSide | null>();
  const blocked: Array<{ service_id: string; reason: string }> = [];
  // Una "abilità" per autista: i servizi bloccati la richiedono, così VROOM li dà solo ai suoi mezzi.
  const skillByDriver = new Map<string, number>();
  for (const vehicle of args.vehicles) if (!skillByDriver.has(vehicle.driver_id)) skillByDriver.set(vehicle.driver_id, skillByDriver.size + 1);
  let nextShipment = 0;
  for (const service of args.services) {
    const lockedSkill = service.locked_driver_id ? skillByDriver.get(service.locked_driver_id) : undefined;
    if (service.locked_driver_id && lockedSkill === undefined) {
      blocked.push({ service_id: service.service_id, reason: "VROOM: bloccato su un autista senza mezzo nella Disponibilità" });
      continue;
    }
    const t = hhmmToMinutes(service.time);
    const pax = service.pax ?? 0;
    if (!service.origin || !service.destination || t === null || pax <= 0) {
      skipped.push(service.service_id);
      continue;
    }
    const o = loc(service.origin);
    const d = loc(service.destination);
    if (service.side) {
      const hotel = service.kind === "departure" ? o : d;
      const known = sideByLocation.get(hotel);
      sideByLocation.set(hotel, known === undefined || known === service.side ? service.side : null);
    }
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
      const continentFirst = lockedSkill === undefined && service.continent_leg && continentDriverOnDuty;
      if (continentFirst) meta.softSkill.set(nextShipment, VROOM_CONTINENT_SKILL);
      shipments.push({
        id: nextShipment,
        amount,
        priority: 50,
        ...(lockedSkill !== undefined ? { skills: [lockedSkill] } : continentFirst ? { skills: [VROOM_CONTINENT_SKILL] } : {}),
        pickup: { loc: o, tw: pickupTw, setup: 150, service: 30 },
        delivery: { loc: d, tw: deliveryTw, setup: 90, service: 30 },
      });
    }
    meta.partsByService.set(service.service_id, ids);
  }

  // Le convocazioni TUTTI tolgono a ogni mezzo la loro fascia: il turno si divide in pezzi.
  const blackouts = [...(args.blackouts ?? [])].sort((a, b) => a.from_min - b.from_min);
  const pieces = args.vehicles.filter((vehicle) => vehicle.capacity > 0).flatMap((vehicle) => {
    const out: Array<VroomVehicleInput & { openEnd: boolean }> = [];
    let from = vehicle.from_min;
    for (const blackout of blackouts) {
      if (blackout.to_min <= from || blackout.from_min >= vehicle.to_min) continue;
      if (blackout.from_min > from) out.push({ ...vehicle, from_min: from, to_min: blackout.from_min, openEnd: false });
      from = Math.max(from, blackout.to_min);
    }
    if (vehicle.to_min > from) out.push({ ...vehicle, from_min: from, to_min: vehicle.to_min, openEnd: true });
    return out.filter((piece) => piece.to_min > piece.from_min);
  });
  const totalMinutes = pieces.reduce((sum, vehicle) => sum + (vehicle.to_min - vehicle.from_min), 0);
  const slack = args.slack ?? VROOM_SLACK;
  const vehicles: VroomProblem["vehicles"] = pieces.map(({ openEnd, ...vehicle }, index) => {
    const id = index + 1;
    meta.vehicles.set(id, vehicle);
    const quota = totalMinutes > 0
      ? Math.max(4, Math.ceil((shipments.length * (vehicle.to_min - vehicle.from_min) / totalMinutes) * slack))
      : 4;
    return {
      id,
      start: depot,
      capacity: vehicle.capacity,
      // Fine turno: 30 minuti per l'ultima consegna; prima di un TUTTI nessun margine.
      tw: [vehicle.from_min * 60, (vehicle.to_min + (openEnd ? 30 : 0)) * 60],
      fixed: 0,
      per_hour: 3600,
      max_tasks: 2 * quota,
      skills: vehicle.continent_priority ? [skillByDriver.get(vehicle.driver_id)!, VROOM_CONTINENT_SKILL] : [skillByDriver.get(vehicle.driver_id)!],
    };
  });

  return {
    problem: { matrix: [], vehicles, shipments, exploration_level: 5, threads: 2 },
    locations,
    locationSides: locations.map((_, index) => sideByLocation.get(index) ?? null),
    meta,
    skipped,
    blocked,
  };
}

/**
 * Regola 4 "di preferenza": se una coincidenza riservata all'autista coincidenze resta
 * scoperta (lui è già occupato), le si toglie la riserva e si ricalcola tutto.
 * Restituisce il problema da ricalcolare, o null se non serve.
 */
export function relaxSoftSkills(problem: VroomProblem, meta: VroomMeta, solution: VroomSolution): VroomProblem | null {
  const unassigned = new Set(solution.unassigned.filter((id) => meta.softSkill.has(id)));
  if (!unassigned.size) return null;
  for (const id of unassigned) meta.softSkill.delete(id);
  return {
    ...problem,
    shipments: problem.shipments.map((shipment) => {
      if (!unassigned.has(shipment.id)) return shipment;
      const { skills: _dropped, ...rest } = shipment;
      void _dropped;
      return rest;
    }),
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
  const reportedUnassigned = new Set(solution.unassigned);
  const assignments: VroomAssignment[] = [];
  const unassigned: string[] = [];
  for (const [serviceId, ids] of meta.partsByService) {
    const parts = ids.flatMap((id) => {
      if (reportedUnassigned.has(id)) return [];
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
      coverage: {
        requested: ids.reduce((sum, id) => sum + (meta.shipments.get(id)?.pax ?? 0), 0),
        covered: parts.reduce((sum, part) => sum + part.pax, 0),
      },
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
