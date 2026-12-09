/**
 * Smistamento dei TUTTI: chi carica quali hotel e quanti passeggeri.
 * Come lavora Mario: il carico dipende dai posti dei mezzi (es. President 45 =
 * minibus 25 + minibus 14 + ...); i nomi li controlla l'assistente al porto.
 */

export type DispatchLoad = { id: string; label: string; pax: number; zone?: string | null };
export type DispatchDriver = { id: string; name: string; capacity: number | null };
export type DispatchSplit = { driverId: string; loadId: string; loadLabel: string; pax: number };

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
export function proposeDispatch(loads: DispatchLoad[], drivers: DispatchDriver[]): { splits: DispatchSplit[]; unassigned: DispatchLoad[] } {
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
  for (const load of sorted) {
    let remaining = load.pax;
    while (remaining > 0) {
      const candidates = drivers.filter((driver) => (free.get(driver.id) ?? 0) > 0);
      if (candidates.length === 0) break;
      const bestFit = (list: DispatchDriver[]) => [...list].sort((a, b) => (free.get(a.id) ?? 0) - (free.get(b.id) ?? 0))[0];
      const fitting = candidates.filter((driver) => (free.get(driver.id) ?? 0) >= remaining);
      const zone = zoneKey(load);
      const sameZone = zone ? fitting.filter((driver) => zonesByDriver.get(driver.id)?.has(zone)) : [];
      const empty = fitting.filter((driver) => !used.has(driver.id));
      const zoneDemand = zone ? pendingByZone.get(zone) ?? remaining : remaining;
      const emptyForZone = empty.filter((driver) => (free.get(driver.id) ?? 0) >= zoneDemand);
      const chosen = bestFit(sameZone) ?? bestFit(emptyForZone) ?? bestFit(empty) ?? bestFit(fitting)
        ?? [...candidates].sort((a, b) => (free.get(b.id) ?? 0) - (free.get(a.id) ?? 0))[0];
      const take = Math.min(remaining, free.get(chosen.id) ?? 0);
      const existing = splits.find((split) => split.driverId === chosen.id && split.loadId === load.id);
      if (existing) existing.pax += take;
      else splits.push({ driverId: chosen.id, loadId: load.id, loadLabel: load.label, pax: take });
      free.set(chosen.id, (free.get(chosen.id) ?? 0) - take);
      used.add(chosen.id);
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

/** Testo da incollare su WhatsApp, come la griglia di Mario. */
export function dispatchMessage(title: string, drivers: DispatchDriver[], splits: DispatchSplit[]): string {
  const lines = [`*${title}*`];
  for (const driver of drivers) {
    const mine = splits.filter((split) => split.driverId === driver.id && split.pax > 0);
    if (mine.length === 0) continue;
    const total = mine.reduce((sum, split) => sum + split.pax, 0);
    lines.push("", `*${driver.name.toUpperCase()}* (${total} pax)`);
    for (const split of mine) lines.push(`- ${split.loadLabel.toUpperCase()} ${split.pax}`);
  }
  return lines.join("\n");
}

export type BookedLoad = DispatchLoad;
export type BoardedEntry = { loadId: string; label: string; zone?: string | null; boarded: number };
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
    result.push({ id: entry.loadId, label: entry.label, zone: entry.zone ?? null, pax: entry.boarded, booked: 0, manual: true });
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
