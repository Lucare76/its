/**
 * Smistamento dei TUTTI: chi carica quali hotel e quanti passeggeri.
 * Come lavora Mario: il carico dipende dai posti dei mezzi (es. President 45 =
 * minibus 25 + minibus 14 + ...); i nomi li controlla l'assistente al porto.
 */

export type DispatchLoad = { id: string; label: string; pax: number };
export type DispatchDriver = { id: string; name: string; capacity: number | null };
export type DispatchSplit = { driverId: string; loadId: string; loadLabel: string; pax: number };

/** Posti usati quando un autista non ha la capienza indicata. */
export const DEFAULT_SEATS = 8;

export function seatsOf(driver: DispatchDriver): number {
  return driver.capacity && driver.capacity > 0 ? driver.capacity : DEFAULT_SEATS;
}

/**
 * Proposta automatica. Hotel dal più grande: prima si cerca un mezzo che lo
 * porti tutto intero (il più piccolo che basta, per non sprecare i grandi);
 * se nessuno basta si riempie il mezzo con più posti liberi e il resto passa
 * al successivo. Quello che non entra resta da assegnare.
 */
export function proposeDispatch(loads: DispatchLoad[], drivers: DispatchDriver[]): { splits: DispatchSplit[]; unassigned: DispatchLoad[] } {
  const free = new Map(drivers.map((driver) => [driver.id, seatsOf(driver)]));
  const splits: DispatchSplit[] = [];
  const unassigned: DispatchLoad[] = [];
  const sorted = [...loads].filter((load) => load.pax > 0).sort((a, b) => b.pax - a.pax || a.label.localeCompare(b.label));
  for (const load of sorted) {
    let remaining = load.pax;
    while (remaining > 0) {
      const candidates = drivers.filter((driver) => (free.get(driver.id) ?? 0) > 0);
      if (candidates.length === 0) break;
      const fitting = candidates.filter((driver) => (free.get(driver.id) ?? 0) >= remaining)
        .sort((a, b) => (free.get(a.id) ?? 0) - (free.get(b.id) ?? 0));
      const chosen = fitting[0] ?? [...candidates].sort((a, b) => (free.get(b.id) ?? 0) - (free.get(a.id) ?? 0))[0];
      const take = Math.min(remaining, free.get(chosen.id) ?? 0);
      const existing = splits.find((split) => split.driverId === chosen.id && split.loadId === load.id);
      if (existing) existing.pax += take;
      else splits.push({ driverId: chosen.id, loadId: load.id, loadLabel: load.label, pax: take });
      free.set(chosen.id, (free.get(chosen.id) ?? 0) - take);
      remaining -= take;
    }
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
