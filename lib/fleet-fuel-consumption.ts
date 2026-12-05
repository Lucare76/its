/**
 * Consumo tra due rifornimenti (km percorsi / litri messi al secondo).
 * Fuori da questo intervallo il dato è quasi sempre un km scritto male:
 * un bus pieno fa circa 2,5-4 km/L, un furgone 8-14 km/L. Le soglie sono
 * volutamente larghe per non scartare consumi reali.
 */
export const MIN_PLAUSIBLE_KM_PER_LITER = 1.5;
export const MAX_PLAUSIBLE_KM_PER_LITER = 25;

export function isPlausibleKmPerLiter(intervalKm: number, liters: number): boolean {
  if (!(intervalKm > 0) || !(liters > 0)) return false;
  const kmPerLiter = intervalKm / liters;
  return kmPerLiter >= MIN_PLAUSIBLE_KM_PER_LITER && kmPerLiter <= MAX_PLAUSIBLE_KM_PER_LITER;
}

export type FuelReading = { fuel_date: string; liters?: number | null; km_at_fuel?: number | null; created_at?: string | null };

/** Ordine cronologico dei rifornimenti di un mezzo (data, poi km, poi inserimento). */
export function sortFuelReadings<T extends FuelReading>(entries: T[]): T[] {
  return [...entries].sort((left, right) => {
    const byDate = left.fuel_date.localeCompare(right.fuel_date);
    if (byDate !== 0) return byDate;
    const leftKm = left.km_at_fuel ?? -1;
    const rightKm = right.km_at_fuel ?? -1;
    if (leftKm !== rightKm) return leftKm - rightKm;
    return (left.created_at ?? "").localeCompare(right.created_at ?? "");
  });
}

export type FuelInterval<T> = { entry: T; intervalKm: number; liters: number; fills: number; plausible: boolean };

/**
 * Intervalli tra due letture km. I rifornimenti senza km in mezzo non si
 * perdono: i loro litri si sommano all'intervallo successivo. Esempio: km
 * 1.000 → pieno senza km da 40 L → pieno da 50 L a km 2.000 = 1.000 km / 90 L.
 * Prima si divideva per i soli 50 L e uscivano consumi impossibili.
 */
export function fuelIntervals<T extends FuelReading>(sortedEntries: T[]): FuelInterval<T>[] {
  const intervals: FuelInterval<T>[] = [];
  let lastKm: number | null = null;
  let liters = 0;
  let fills = 0;
  for (const entry of sortedEntries) {
    const entryLiters = typeof entry.liters === "number" && entry.liters > 0 ? entry.liters : 0;
    const km = typeof entry.km_at_fuel === "number" ? entry.km_at_fuel : null;
    if (lastKm === null) {
      if (km !== null) lastKm = km;
      continue;
    }
    liters += entryLiters;
    fills += 1;
    if (km === null) continue;
    const intervalKm = km - lastKm;
    intervals.push({ entry, intervalKm, liters, fills, plausible: intervalKm > 0 && isPlausibleKmPerLiter(intervalKm, liters) });
    lastKm = km;
    liters = 0;
    fills = 0;
  }
  return intervals;
}

export type FuelSelectionSummary = {
  count: number;
  liters: number;
  cost: number;
  firstKm: number | null;
  lastKm: number | null;
  kmSpan: number | null;
  litersForAverage: number;
  kmPerLiter: number | null;
  missingKm: number;
};

/**
 * Consumo medio su un gruppo di rifornimenti dello stesso mezzo: km tra la
 * prima e l'ultima lettura / litri messi dopo la prima lettura (il pieno della
 * prima lettura serve a percorrere km precedenti, quindi non si conta).
 */
export function summarizeFuelSelection<T extends FuelReading & { cost?: number | null }>(entries: T[]): FuelSelectionSummary {
  const sorted = sortFuelReadings(entries);
  const liters = sorted.reduce((sum, e) => sum + (typeof e.liters === "number" ? e.liters : 0), 0);
  const cost = sorted.reduce((sum, e) => sum + (typeof e.cost === "number" ? e.cost : 0), 0);
  const withKm = sorted.filter((e) => typeof e.km_at_fuel === "number");
  const missingKm = sorted.length - withKm.length;
  if (withKm.length < 2) {
    return { count: sorted.length, liters, cost, firstKm: withKm[0]?.km_at_fuel ?? null, lastKm: withKm[0]?.km_at_fuel ?? null, kmSpan: null, litersForAverage: 0, kmPerLiter: null, missingKm };
  }
  const first = withKm[0];
  const last = withKm[withKm.length - 1];
  const firstIndex = sorted.indexOf(first);
  const lastIndex = sorted.indexOf(last);
  const litersForAverage = sorted.slice(firstIndex + 1, lastIndex + 1)
    .reduce((sum, e) => sum + (typeof e.liters === "number" ? e.liters : 0), 0);
  const kmSpan = (last.km_at_fuel as number) - (first.km_at_fuel as number);
  return {
    count: sorted.length, liters, cost, firstKm: first.km_at_fuel as number, lastKm: last.km_at_fuel as number,
    kmSpan, litersForAverage, kmPerLiter: kmSpan > 0 && litersForAverage > 0 ? kmSpan / litersForAverage : null, missingKm,
  };
}
