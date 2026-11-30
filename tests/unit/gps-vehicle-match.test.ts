import { describe, expect, it } from "vitest";
import { buildGpsVehicleMatcher, findPositionForVehicle, normalizePlate } from "@/lib/server/gps-vehicle-match";
import type { GpsVehiclePosition } from "@/lib/types";

const pos = (radius_vehicle_id: string, plate: string | null): GpsVehiclePosition => ({
  radius_vehicle_id, plate, label: "X", lat: 40.7, lng: 13.9, speed_kmh: 0, heading: 0, timestamp: "", driver_name: null, line_name: null, online: false,
});

describe("abbinamento GPS ↔ mezzo", () => {
  const vehicles = [
    { id: "navarra", plate: "GF241BA", radius_vehicle_id: "868373079651727", active: true },
    { id: "vecchio", plate: "CC626JZ", radius_vehicle_id: null, active: false },
    { id: "transporter", plate: "cc 626 jz", radius_vehicle_id: null, active: true },
    { id: "manuale", plate: "AA000AA", radius_vehicle_id: "1013005", active: true },
  ];
  const match = buildGpsVehicleMatcher(vehicles);

  it("normalizza la targa", () => expect(normalizePlate(" gf-241 ba ")).toBe("GF241BA"));
  it("l'IMEI salvato non impedisce l'abbinamento per targa", () => expect(match(pos("1013099", "GF241BA"))?.id).toBe("navarra"));
  it("con targa doppia vince il mezzo attivo", () => expect(match(pos("1168633", "CC626JZ"))?.id).toBe("transporter"));
  it("l'id Radius inserito a mano ha la precedenza", () => expect(match(pos("1013005", "ZZ999ZZ"))?.id).toBe("manuale"));
  it("nessun abbinamento se targa e id sono sconosciuti", () => expect(match(pos("1", null))).toBeNull());
  it("trova la posizione di un mezzo per targa", () => {
    expect(findPositionForVehicle([pos("1", "XX111XX"), pos("2", "GF241BA")], vehicles[0])?.radius_vehicle_id).toBe("2");
  });
});
