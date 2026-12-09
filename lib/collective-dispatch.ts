/**
 * Smistamento dei TUTTI: chi carica quali hotel e quanti passeggeri.
 * Come lavora Mario: il carico dipende dai posti dei mezzi (es. President 45 =
 * minibus 25 + minibus 14 + ...); i nomi li controlla l'assistente al porto.
 */

export type DispatchLoad = { id: string; label: string; pax: number; zone?: string | null; lat?: number | null; lng?: number | null };
export type DispatchDriver = { id: string; name: string; capacity: number | null };
export type DispatchSplit = { driverId: string; loadId: string; loadLabel: string; pax: number };

/**
 * Strade dal porto (ricostruite dalla geografia dell'isola): chi va più avanti
 * su una strada passa dalle zone prima. Così un hotel piccolo di Casamicciola
 * può salire su chi porta un hotel di Forio (come fa Mario con il Cristallo).
 * Le zone del porto stesso non contano come "di passaggio".
 */
const ROUTES: string[][] = [
  ["ischia porto", "casamicciola", "lacco ameno", "forio", "serrara fontana"],
  ["ischia porto", "ischia ponte", "barano", "serrara fontana"],
];

function normZone(zone: string | null | undefined) {
  return zone?.trim().toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "") || null;
}

/** true se chi va verso `driverZone` passa da `loadZone` (stessa strada, più avanti). */
export function passesThrough(driverZone: string | null | undefined, loadZone: string | null | undefined): boolean {
  const from = normZone(loadZone);
  const to = normZone(driverZone);
  if (!from || !to || from === to) return false;
  return ROUTES.some((route) => {
    const a = route.indexOf(from);
    const b = route.indexOf(to);
    return a >= 1 && b > a;
  });
}

/** Nome hotel per confronti: minuscolo, senza accenti, "hotel"/"terme" e punteggiatura. */
export function hotelKey(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "")
    .replace(/\b(hotel|terme|grand|albergo)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
}

/** Coppia di "hotel vicini" indicata da Mario (chiavi da hotelKey). */
export type HotelPair = [string, string];

/** Posti usati quando un autista non ha la capienza indicata. */
export const DEFAULT_SEATS = 8;

export function seatsOf(driver: DispatchDriver): number {
  return driver.capacity && driver.capacity > 0 ? driver.capacity : DEFAULT_SEATS;
}

/**
 * Proposta automatica. Hotel dal più grande. Se un hotel entra intero in un
 * mezzo si sceglie, tra quelli che bastano (il più piccolo, per non sprecare
 * i grandi):
 *   1. un autista che porta già un hotel della stessa zona;
 *   2. un autista ancora vuoto;
 *   3. qualunque autista con posti.
 * Così gli hotel piccoli vicini finiscono insieme (es. La Villa + Carlo Magno)
 * invece di riempire i posti avanzati di chi va da un'altra parte.
 * Se nessun mezzo basta si riempie quello con più posti liberi e il resto
 * passa al successivo. Quello che non entra resta da assegnare.
 */
export function proposeDispatch(
  loads: DispatchLoad[],
  drivers: DispatchDriver[],
  options: { maxPortSeats?: number | null; pairs?: HotelPair[]; roadTimes?: RoadTimes | null } = {},
): { splits: DispatchSplit[]; unassigned: DispatchLoad[]; bigUsed: string[] } {
  // Regola di Mario: i mezzi grandi (404 da 40, bus da 50) si fermano lontano
  // dallo sbarco e si usano solo in casi estremi. Prima si smista con i mezzi
  // piccoli (i 25 posti, poi a scendere); solo quello che non entra va sui grandi.
  const max = options.maxPortSeats ?? null;
  if (max && max > 0) {
    const small = drivers.filter((driver) => seatsOf(driver) <= max);
    const big = drivers.filter((driver) => seatsOf(driver) > max);
    if (small.length > 0 && big.length > 0) {
      const active = loads.filter((load) => load.pax > 0);
      const totalPax = active.reduce((sum, load) => sum + load.pax, 0);
      const smallSeats = small.reduce((sum, driver) => sum + seatsOf(driver), 0);
      const need = totalPax - smallSeats;
      if (need <= 0) {
        const only = fillDispatch(active, small, options.pairs, options.roadTimes ?? null);
        if (only.unassigned.length === 0) return { ...only, bigUsed: [] };
      }
      // I piccoli non bastano: al mezzo grande va un hotel intero. Si provano
      // i candidati (ogni hotel che copre la differenza ed entra nei grandi;
      // in mancanza i più piccoli insieme) e si sceglie quello che lascia meno
      // hotel spezzati sui piccoli; a parità, meno passeggeri sul grande.
      const bigSeats = big.reduce((sum, driver) => sum + seatsOf(driver), 0);
      const ascending = [...active].sort((a, b) => a.pax - b.pax);
      const candidates: DispatchLoad[][] = ascending.filter((load) => load.pax >= need && load.pax <= bigSeats).map((load) => [load]);
      if (candidates.length === 0) {
        const group: DispatchLoad[] = [];
        let sum = 0;
        for (const load of ascending) {
          if (sum >= need) break;
          if (sum + load.pax > bigSeats) continue;
          group.push(load);
          sum += load.pax;
        }
        candidates.push(group);
      }
      const attempt = (chosen: DispatchLoad[]) => {
        const chosenIds = new Set(chosen.map((load) => load.id));
        const onBig = fillDispatch(chosen, big, options.pairs, options.roadTimes ?? null);
        const onSmall = fillDispatch(active.filter((load) => !chosenIds.has(load.id)), small, options.pairs, options.roadTimes ?? null);
        const used = new Map<string, number>();
        for (const split of onBig.splits) used.set(split.driverId, (used.get(split.driverId) ?? 0) + split.pax);
        const leftoverBig = big.map((driver) => ({ ...driver, capacity: seatsOf(driver) - (used.get(driver.id) ?? 0) })).filter((driver) => driver.capacity > 0);
        const rest = fillDispatch([...onSmall.unassigned, ...onBig.unassigned], leftoverBig, options.pairs, options.roadTimes ?? null);
        const all = [...onBig.splits, ...onSmall.splits, ...rest.splits];
        const pieces = all.length - new Set(all.map((split) => split.loadId)).size;
        const unassignedPax = rest.unassigned.reduce((sum, load) => sum + load.pax, 0);
        const bigPax = chosen.reduce((sum, load) => sum + load.pax, 0);
        return { onBig, onSmall, rest, score: [unassignedPax, pieces, bigPax] as const };
      };
      const results = candidates.map(attempt).sort((a, b) =>
        a.score[0] - b.score[0] || a.score[1] - b.score[1] || a.score[2] - b.score[2]);
      const { onBig, onSmall, rest } = results[0];
      const splits = [...onBig.splits, ...onSmall.splits, ...rest.splits];
      const bigIds = new Set(big.map((driver) => driver.id));
      return { splits, unassigned: rest.unassigned, bigUsed: [...new Set(splits.filter((split) => bigIds.has(split.driverId)).map((split) => split.driverId))] };
    }
  }
  return { ...fillDispatch(loads, drivers, options.pairs, options.roadTimes ?? null), bigUsed: [] };
}

function fillDispatch(loads: DispatchLoad[], drivers: DispatchDriver[], pairs: HotelPair[] = [], roadTimes: RoadTimes | null = null): { splits: DispatchSplit[]; unassigned: DispatchLoad[] } {
  const loadsByDriver = new Map<string, Set<string>>();
  const partners = new Map<string, Set<string>>();
  for (const [a, b] of pairs) {
    partners.set(a, (partners.get(a) ?? new Set<string>()).add(b));
    partners.set(b, (partners.get(b) ?? new Set<string>()).add(a));
  }
  const hotelsByDriver = new Map<string, Set<string>>();
  const free = new Map(drivers.map((driver) => [driver.id, seatsOf(driver)]));
  const zonesByDriver = new Map<string, Set<string>>();
  const used = new Set<string>();
  const splits: DispatchSplit[] = [];
  const unassigned: DispatchLoad[] = [];
  const sorted = [...loads].filter((load) => load.pax > 0).sort((a, b) => b.pax - a.pax || a.label.localeCompare(b.label));
  const zoneKey = (load: DispatchLoad) => load.zone?.trim().toLowerCase() || null;
  // Passeggeri ancora da sistemare per zona: un autista vuoto scelto per un
  // hotel deve, se possibile, avere posto anche per i vicini che seguono.
  const pendingByZone = new Map<string, number>();
  for (const load of sorted) {
    const key = zoneKey(load);
    if (key) pendingByZone.set(key, (pendingByZone.get(key) ?? 0) + load.pax);
  }
  for (const [index, load] of sorted.entries()) {
    const pendingLoads = sorted.slice(index + 1);
    let remaining = load.pax;
    while (remaining > 0) {
      const candidates = drivers.filter((driver) => (free.get(driver.id) ?? 0) > 0);
      if (candidates.length === 0) break;
      const bestFit = (list: DispatchDriver[]) => {
        // Prima chi ha esattamente i posti che servono (nessun posto sprecato).
        const exact = list.filter((driver) => (free.get(driver.id) ?? 0) === remaining);
        return [...(exact.length ? exact : list)].sort((a, b) => (free.get(a.id) ?? 0) - (free.get(b.id) ?? 0) || a.name.localeCompare(b.name))[0];
      };
      const fitting = candidates.filter((driver) => (free.get(driver.id) ?? 0) >= remaining);
      const zone = zoneKey(load);
      const sameZone = zone ? fitting.filter((driver) => zonesByDriver.get(driver.id)?.has(zone)) : [];
      const onRoute = zone ? fitting.filter((driver) => [...(zonesByDriver.get(driver.id) ?? [])].some((z) => passesThrough(z, zone))) : [];
      // Hotel vicini di Mario: prima di tutto chi porta già un hotel abbinato.
      const myPartners = partners.get(hotelKey(load.label));
      const paired = myPartners ? fitting.filter((driver) => [...(hotelsByDriver.get(driver.id) ?? [])].some((h) => myPartners.has(h))) : [];
      // Se un abbinato arriva dopo, il primo dei due va su un mezzo che ha posto per entrambi.
      const pendingPartnerPax = myPartners ? pendingLoads.filter((other) => other.id !== load.id && myPartners.has(hotelKey(other.label))).reduce((sum, other) => sum + other.pax, 0) : 0;
      const empty = fitting.filter((driver) => !used.has(driver.id));
      const zoneDemand = zone ? pendingByZone.get(zone) ?? remaining : remaining;
      const emptyForZone = empty.filter((driver) => (free.get(driver.id) ?? 0) >= zoneDemand);
      // Strade vere (OSRM): chi porta un hotel per cui questo è "sulla strada"
      // (deviazione entro pochi minuti), il più vicino per primo.
      // Gli hotel della zona del porto (o a pochi minuti dallo sbarco) non sono
      // "sulla strada" di nessun giro: ogni percorso parte da lì, ma Mario li fa
      // portare a parte o con altri hotel del porto (es. Re Ferdinando su Alberto).
      const nearPort = isPortArea(load, roadTimes);
      const roadCost = (driver: DispatchDriver) => roadTimes && !nearPort
        ? Math.min(...[...(loadsByDriver.get(driver.id) ?? [])].map((other) => roadJoinCost(roadTimes, load.id, other)), Infinity)
        : Infinity;
      const onRoad = roadTimes && !nearPort
        ? fitting.filter((driver) => roadCost(driver) <= ROAD_DETOUR_MINUTES).sort((a, b) => roadCost(a) - roadCost(b))
        : [];
      const nearestOnRoad = onRoad.length ? onRoad.filter((driver) => roadCost(driver) - roadCost(onRoad[0]) < 0.5) : [];
      const emptyForPair = pendingPartnerPax > 0 ? empty.filter((driver) => (free.get(driver.id) ?? 0) >= remaining + pendingPartnerPax) : [];
      const chosen = bestFit(paired) ?? bestFit(emptyForPair) ?? bestFit(nearestOnRoad) ?? bestFit(sameZone) ?? bestFit(onRoute) ?? bestFit(emptyForZone) ?? bestFit(empty) ?? bestFit(fitting)
        ?? [...candidates].sort((a, b) => (free.get(b.id) ?? 0) - (free.get(a.id) ?? 0))[0];
      const take = Math.min(remaining, free.get(chosen.id) ?? 0);
      const existing = splits.find((split) => split.driverId === chosen.id && split.loadId === load.id);
      if (existing) existing.pax += take;
      else splits.push({ driverId: chosen.id, loadId: load.id, loadLabel: load.label, pax: take });
      free.set(chosen.id, (free.get(chosen.id) ?? 0) - take);
      used.add(chosen.id);
      hotelsByDriver.set(chosen.id, (hotelsByDriver.get(chosen.id) ?? new Set<string>()).add(hotelKey(load.label)));
      loadsByDriver.set(chosen.id, (loadsByDriver.get(chosen.id) ?? new Set<string>()).add(load.id));
      if (zone) zonesByDriver.set(chosen.id, (zonesByDriver.get(chosen.id) ?? new Set<string>()).add(zone));
      remaining -= take;
    }
    const key = zoneKey(load);
    if (key) pendingByZone.set(key, Math.max(0, (pendingByZone.get(key) ?? 0) - load.pax));
    if (remaining > 0) unassigned.push({ ...load, pax: remaining });
  }
  return { splits, unassigned };
}

export type DispatchCheck = {
  /** Passeggeri ancora da assegnare per hotel (negativo = assegnati troppi). */
  remainingByLoad: Map<string, number>;
  loadByDriver: Map<string, number>;
  overCapacity: string[];
  overAssigned: string[];
  unassignedPax: number;
};

export function checkDispatch(loads: DispatchLoad[], drivers: DispatchDriver[], splits: DispatchSplit[]): DispatchCheck {
  const remainingByLoad = new Map(loads.map((load) => [load.id, load.pax]));
  const loadByDriver = new Map<string, number>();
  for (const split of splits) {
    if (!(split.pax > 0)) continue;
    remainingByLoad.set(split.loadId, (remainingByLoad.get(split.loadId) ?? 0) - split.pax);
    loadByDriver.set(split.driverId, (loadByDriver.get(split.driverId) ?? 0) + split.pax);
  }
  const overCapacity = drivers.filter((driver) => (loadByDriver.get(driver.id) ?? 0) > seatsOf(driver)).map((driver) => driver.id);
  const overAssigned = [...remainingByLoad.entries()].filter(([, value]) => value < 0).map(([id]) => id);
  const unassignedPax = [...remainingByLoad.values()].reduce((sum, value) => sum + Math.max(0, value), 0);
  return { remainingByLoad, loadByDriver, overCapacity, overAssigned, unassignedPax };
}

/** Nome corto come nel foglio di Mario: "Hotel Terme Colella" -> "Colella". */
export function shortHotelName(label: string): string {
  const short = label.replace(/^\s*(grand\s+)?(hotel|albergo)\s+((delle|della|del)\s+)?(terme\s+)?/i, "").trim();
  return short || label.trim();
}

/** Testo da incollare su WhatsApp, come la griglia di Mario. */
export function dispatchMessage(title: string, drivers: DispatchDriver[], splits: DispatchSplit[]): string {
  const lines = [`*${title}*`];
  for (const driver of drivers) {
    const mine = splits.filter((split) => split.driverId === driver.id && split.pax > 0);
    if (mine.length === 0) continue;
    const total = mine.reduce((sum, split) => sum + split.pax, 0);
    lines.push("", `*${driver.name.toUpperCase()}* (${total} pax)`);
    for (const split of mine) lines.push(`- ${shortHotelName(split.loadLabel).toUpperCase()} ${split.pax}`);
  }
  return lines.join("\n");
}

export type BookedLoad = DispatchLoad;
export type BoardedEntry = { loadId: string; label: string; zone?: string | null; boarded: number; lat?: number | null; lng?: number | null };
export type EffectiveLoad = DispatchLoad & { booked: number; manual: boolean };

/**
 * Carichi su cui si smista: i passeggeri davvero imbarcati (verificati dalle
 * assistenti di porto). Senza un numero inserito vale il prenotato. Gli hotel
 * aggiunti a mano (non prenotati su questa nave) hanno 0 prenotati.
 */
export function effectiveLoads(booked: BookedLoad[], boarded: BoardedEntry[]): EffectiveLoad[] {
  const byId = new Map(boarded.map((entry) => [entry.loadId, entry]));
  const result: EffectiveLoad[] = booked.map((load) => {
    const entry = byId.get(load.id);
    return { ...load, booked: load.pax, pax: entry ? entry.boarded : load.pax, manual: false };
  });
  const bookedIds = new Set(booked.map((load) => load.id));
  for (const entry of boarded) {
    if (bookedIds.has(entry.loadId)) continue;
    result.push({ id: entry.loadId, label: entry.label, zone: entry.zone ?? null, lat: entry.lat ?? null, lng: entry.lng ?? null, pax: entry.boarded, booked: 0, manual: true });
  }
  return result;
}

/** Righe "imbarcati diversi dai prenotati": solo informative. */
export function boardingDifferences(loads: EffectiveLoad[]): string[] {
  return loads
    .filter((load) => load.pax !== load.booked)
    .map((load) => load.manual
      ? `${load.label}: ${load.pax} imbarcati, non prenotati su questa nave`
      : `${load.label}: ${load.pax} imbarcati su ${load.booked} prenotati`);
}

export type DayVehicle = { label: string; capacity: number | null; from: string | null; to: string | null };

/**
 * Mezzo dell'autista all'orario dell'arrivo, dalla pagina Disponibilità:
 * quello la cui fascia oraria comprende l'orario; senza fasce il primo.
 */
export function vehicleAtTime(vehicles: DayVehicle[], time: string): DayVehicle | null {
  const hhmm = time.slice(0, 5);
  const inWindow = vehicles.find((v) => (!v.from || v.from <= hhmm) && (!v.to || hhmm <= v.to) && (v.from || v.to));
  return inWindow ?? vehicles.find((v) => !v.from && !v.to) ?? null;
}

/**
 * Tempi su strada (minuti) dal porto a ogni hotel e tra hotel, calcolati da
 * OSRM su OpenStreetMap. Servono a capire chi passa vicino a chi, anche dove le
 * zone ingannano (es. la strada che da Carlo Magno porta davanti a La Villa).
 */
export type RoadTimes = {
  fromPort: Record<string, number>;
  between: Record<string, Record<string, number>>;
};

/** Minuti in più per passare da `via` andando verso `to` (Infinity se non noto). */
export function roadDetour(times: RoadTimes, via: string, to: string): number {
  const portVia = times.fromPort[via];
  const portTo = times.fromPort[to];
  const viaTo = times.between[via]?.[to];
  if (portVia == null || portTo == null || viaTo == null) return Infinity;
  return portVia + viaTo - portTo;
}

/**
 * Quanto conviene mettere `load` su chi porta già `other`: deviazione minima
 * tra passarci andando (load prima, other dopo) o proseguire dopo (other poi
 * load). Infinity se i tempi non sono noti.
 */
export function roadJoinCost(times: RoadTimes, load: string, other: string): number {
  const before = roadDetour(times, load, other);
  const after = (times.fromPort[other] ?? Infinity) + (times.between[other]?.[load] ?? Infinity) - (times.fromPort[other] ?? Infinity);
  return Math.min(before, after);
}

/** Deviazione massima (minuti) per considerare un hotel "sulla strada". */
export const ROAD_DETOUR_MINUTES = 3;

/** Minuti dallo sbarco sotto i quali un hotel si considera "al porto". */
export const PORT_AREA_MINUTES = 4;

/** Hotel nella zona del porto: zona "Ischia Porto" o a pochi minuti dallo sbarco. */
export function isPortArea(load: DispatchLoad, roadTimes: RoadTimes | null): boolean {
  const zone = load.zone?.trim().toLowerCase() ?? "";
  if (zone === "ischia porto" || zone === "ischia") return true;
  const minutes = roadTimes?.fromPort[load.id];
  return typeof minutes === "number" && minutes <= PORT_AREA_MINUTES;
}
