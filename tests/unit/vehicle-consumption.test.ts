import { describe, expect, it } from "vitest";
import { estimateConsumption } from "@/lib/server/vehicle-consumption";

describe("stima dei consumi per mezzo", () => {
  it("segnala il superamento della soglia del mezzo e ignora i km non progressivi", () => {
    const result = estimateConsumption([
      { id: "second", fuel_date: "2026-11-02", km_at_fuel: 10200, liters: 30, cost: 60, gross_cost: null, driver_name: "Mario" },
      { id: "first", fuel_date: "2026-11-01", km_at_fuel: 10000, liters: 25, cost: 50, gross_cost: null, driver_name: "Luigi" },
      { id: "mistake", fuel_date: "2026-11-03", km_at_fuel: 10200, liters: 40, cost: 80, gross_cost: null, driver_name: null },
    ], 5, 12);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "second", liters_per_100km: 15, anomaly: true,
      previous_km_at_fuel: 10000, km_at_fuel: 10200, liters: 30, cost: 60, unit_cost: 2, driver_name: "Mario",
    });
  });

  it("mostra il costo lordo quando disponibile, utile per il prezzo effettivo al litro", () => {
    const result = estimateConsumption([
      { id: "first", fuel_date: "2026-11-01", km_at_fuel: 10000, liters: 20, cost: 30, gross_cost: null, driver_name: null },
      { id: "second", fuel_date: "2026-11-02", km_at_fuel: 10200, liters: 25, cost: 35, gross_cost: 42.5, driver_name: null },
    ], null, null);

    expect(result[0]).toMatchObject({ cost: 42.5, unit_cost: 1.7, liters_per_100km: 12.5 });
  });
});
