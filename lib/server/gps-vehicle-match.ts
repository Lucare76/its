/**
 * Abbinamento mezzo GPS (Radius/Kinesis) ↔ mezzo del gestionale.
 *
 * Radius identifica i mezzi con un id numerico (es. 1013005) e manda la targa
 * in "vehicle_registration". Nel gestionale il campo radius_vehicle_id contiene
 * spesso l'IMEI dell'apparato (15 cifre), che Radius NON espone: quindi si
 * abbina prima per id Radius (se qualcuno l'ha inserito) e poi per targa.
 */
import type { GpsVehiclePosition } from "@/lib/types";

export type MatchableVehicle = { id: string; plate?: string | null; radius_vehicle_id?: string | null; active?: boolean | null };

export function normalizePlate(value: string | null | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function buildGpsVehicleMatcher<T extends MatchableVehicle>(vehicles: T[]) {
  const byRadiusId = new Map<string, T>();
  const byPlate = new Map<string, T>();
  for (const vehicle of vehicles) {
    const radiusId = vehicle.radius_vehicle_id?.trim();
    if (radiusId) byRadiusId.set(radiusId, vehicle);
    const plate = normalizePlate(vehicle.plate);
    if (!plate) continue;
    const existing = byPlate.get(plate);
    // Stessa targa su due schede (es. mezzo dismesso e reinserito): vince quella attiva.
    if (!existing || (existing.active === false && vehicle.active !== false)) byPlate.set(plate, vehicle);
  }
  return (position: Pick<GpsVehiclePosition, "radius_vehicle_id" | "plate">): T | null =>
    byRadiusId.get(position.radius_vehicle_id) ?? byPlate.get(normalizePlate(position.plate)) ?? null;
}

/** Posizione GPS di un mezzo del gestionale (per id Radius o targa). */
export function findPositionForVehicle(positions: GpsVehiclePosition[], vehicle: MatchableVehicle): GpsVehiclePosition | null {
  const radiusId = vehicle.radius_vehicle_id?.trim();
  const plate = normalizePlate(vehicle.plate);
  return positions.find((p) => (radiusId && p.radius_vehicle_id === radiusId) || (plate && normalizePlate(p.plate) === plate)) ?? null;
}
