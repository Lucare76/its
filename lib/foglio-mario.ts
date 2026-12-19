/**
 * Foglio di Mario — logica pura (testabile).
 *
 * La giornata come la lista Excel di Mario: una riga per servizio, arrivi e
 * partenze insieme, in ordine di orario, con l'autista scelto riga per riga.
 * I giri (trip_groups) li forma il gestionale: un servizio assegnato a un
 * autista entra nel suo giro della stessa "ondata" (stesso tipo, orario entro
 * FOGLIO_WAVE_MINUTES), altrimenti apre un giro nuovo con il mezzo che quell'autista
 * ha in Disponibilità a quell'ora.
 */

export type FoglioKind = "ARRIVO" | "PARTENZA" | "ALTRO";

export type FoglioRow = {
  service_id: string;
  /** HH:MM operativo (pickup per le partenze, sbarco/arrivo per gli arrivi). */
  time: string | null;
  kind: FoglioKind;
  pax: number;
  /** Colonna "cliente" di Mario: agenzia / tour operator. */
  client: string;
  /** Colonna "nominativo - note" di Mario: nome del passeggero o del gruppo, più le note utili. */
  customer: string;
  from: string;
  to: string;
  /** Nave/volo/treno e orario, come la colonna "flight" di Mario. */
  connection: string;
  notes: string;
  group_id: string | null;
  driver_id: string | null;
  driver_name: string | null;
  vehicle_label: string | null;
};

export type FoglioVehicleSlot = {
  vehicle_id: string;
  vehicle_label: string;
  capacity: number;
  /** Minuti dalla mezzanotte. */
  from_min: number;
  to_min: number;
};

export type FoglioDriver = {
  id: string;
  user_id: string | null;
  name: string;
  slots: FoglioVehicleSlot[];
};

export const FOGLIO_WAVE_MINUTES = 20;

/** Le note d'importazione sono "Chiave: valore | …": ne legge le parti. */
export function parseImportNotes(notes: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of String(notes ?? "").split("|")) {
    const match = /^\s*([A-Za-zÀ-ú. ]{1,24}):\s*(.+?)\s*$/.exec(part);
    if (match) out.set(match[1].trim().toLowerCase(), match[2]);
  }
  return out;
}

/** Note leggibili: tolte le parti tecniche dell'importazione e il nome già mostrato. */
export function readableNotes(notes: string | null | undefined, customer: string): string {
  const skip = /^(\[|riga originale|imbarco|pickup|mezzo|da|a|flight|cliente|pax originali|serv\.|origine|destinazione|porto da confermare)/i;
  const name = customer.trim().toLowerCase();
  const text = String(notes ?? "").split("|").map((part) => part.trim())
    // Il nome è già nella colonna: se la nota lo ripete in testa, lo si toglie.
    .map((part) => (name && part.toLowerCase().startsWith(name) ? part.slice(name.length).replace(/^[\s·,:-]+/, "") : part))
    .filter((part) => part && !skip.test(part))
    .join(" · ");
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

export function hhmm(value: string | null | undefined): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Ordine del foglio: orario, poi tipo (arrivi prima), poi cliente. Senza orario in fondo. */
export function sortFoglioRows(rows: FoglioRow[]): FoglioRow[] {
  const kindOrder: Record<FoglioKind, number> = { ARRIVO: 0, PARTENZA: 1, ALTRO: 2 };
  return [...rows].sort((a, b) => {
    const ta = hhmm(a.time) ?? 24 * 60 + 1;
    const tb = hhmm(b.time) ?? 24 * 60 + 1;
    return ta - tb || kindOrder[a.kind] - kindOrder[b.kind] || a.customer.localeCompare(b.customer);
  });
}

/** Il mezzo che l'autista ha in Disponibilità a quell'ora (o il primo, se l'ora manca). */
export function vehicleAt(driver: FoglioDriver, time: string | null): FoglioVehicleSlot | null {
  if (!driver.slots.length) return null;
  const t = hhmm(time);
  if (t === null) return driver.slots[0];
  return driver.slots.find((slot) => t >= slot.from_min && t < slot.to_min)
    ?? driver.slots.reduce((best, slot) => {
      const dist = (s: FoglioVehicleSlot) => (t < s.from_min ? s.from_min - t : t - s.to_min);
      return dist(slot) < dist(best) ? slot : best;
    });
}

/**
 * Il giro dell'autista in cui far entrare la riga: stesso autista, stesso tipo,
 * orario entro FOGLIO_WAVE_MINUTES da un servizio già nel giro.
 */
export function findWaveGroup(rows: FoglioRow[], driverId: string, row: FoglioRow): string | null {
  const t = hhmm(row.time);
  if (t === null) return null;
  let best: { group: string; diff: number } | null = null;
  for (const other of rows) {
    if (other.service_id === row.service_id || other.driver_id !== driverId || !other.group_id) continue;
    if (other.kind !== row.kind) continue;
    const ot = hhmm(other.time);
    if (ot === null) continue;
    const diff = Math.abs(ot - t);
    if (diff <= FOGLIO_WAVE_MINUTES && (!best || diff < best.diff)) best = { group: other.group_id, diff };
  }
  return best?.group ?? null;
}

export type FoglioAction =
  | { action: "noop" }
  | { action: "create_trip"; service_ids: string[]; driver: FoglioDriver; vehicle: FoglioVehicleSlot | null }
  | { action: "update_trip"; group_id: string; service_ids: string[] }
  | { action: "move_services"; service_ids: string[]; group_id: string; target_group_id: string | null; driver: FoglioDriver; vehicle: FoglioVehicleSlot | null }
  | { action: "delete_trip"; group_id: string };

/** Cosa chiedere all'API dei giri quando Mario sceglie un autista (o lo toglie) su una riga. */
export function planAssignment(rows: FoglioRow[], row: FoglioRow, driver: FoglioDriver | null): FoglioAction {
  if (!driver) {
    if (!row.group_id) return { action: "noop" };
    const remaining = rows.filter((other) => other.group_id === row.group_id && other.service_id !== row.service_id).map((other) => other.service_id);
    return remaining.length
      ? { action: "update_trip", group_id: row.group_id, service_ids: remaining }
      : { action: "delete_trip", group_id: row.group_id };
  }
  if (row.driver_id === driver.id && row.group_id) return { action: "noop" };
  const target = findWaveGroup(rows, driver.id, row);
  const vehicle = vehicleAt(driver, row.time);
  if (row.group_id) {
    return { action: "move_services", service_ids: [row.service_id], group_id: row.group_id, target_group_id: target, driver, vehicle };
  }
  if (target) {
    const members = rows.filter((other) => other.group_id === target).map((other) => other.service_id);
    return { action: "update_trip", group_id: target, service_ids: [...members, row.service_id] };
  }
  return { action: "create_trip", service_ids: [row.service_id], driver, vehicle };
}

export type FoglioDriverSummary = { driver_id: string; name: string; services: number; pax: number; first: string | null; last: string | null };

/** Per ogni autista: quanti servizi, quanti passeggeri, primo e ultimo orario. */
export function summarizeDrivers(rows: FoglioRow[]): FoglioDriverSummary[] {
  const map = new Map<string, FoglioDriverSummary>();
  for (const row of rows) {
    if (!row.driver_id) continue;
    const entry = map.get(row.driver_id) ?? { driver_id: row.driver_id, name: row.driver_name ?? "?", services: 0, pax: 0, first: null, last: null };
    entry.services += 1;
    entry.pax += row.pax;
    if (row.time && (!entry.first || row.time < entry.first)) entry.first = row.time;
    if (row.time && (!entry.last || row.time > entry.last)) entry.last = row.time;
    map.set(row.driver_id, entry);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Passeggeri per giro, per segnalare in rosso i mezzi troppo pieni. */
export function overbookedGroups(rows: FoglioRow[], capacityByGroup: Map<string, number>): Set<string> {
  const pax = new Map<string, number>();
  for (const row of rows) if (row.group_id) pax.set(row.group_id, (pax.get(row.group_id) ?? 0) + row.pax);
  const out = new Set<string>();
  for (const [group, total] of pax) {
    const capacity = capacityByGroup.get(group);
    if (capacity && total > capacity) out.add(group);
  }
  return out;
}
