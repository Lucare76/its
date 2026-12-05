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
