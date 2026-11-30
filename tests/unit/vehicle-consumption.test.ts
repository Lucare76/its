import { describe, expect, it } from "vitest";
import { estimateConsumption } from "@/lib/server/vehicle-consumption";

const fill = (id: string, fuel_date: string, km_at_fuel: number, liters: number, cost = 0) => ({
  id, fuel_date, km_at_fuel, liters, cost, gross_cost: null, driver_name: null,
});

describe("stima dei consumi per mezzo", () => {
  it("segnala il superamento della soglia e conserva i rifornimenti con km errati", () => {
    const result = estimateConsumption([
      { ...fill("second", "2026-11-02", 10200, 30, 60), driver_name: "Mario" },
      { ...fill("first", "2026-11-01", 10000, 25, 50), driver_name: "Luigi" },
      fill("mistake", "2026-11-03", 10200, 40, 80),
    ], 5, 12);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      id: "second", liters_per_100km: 15, calculation_available: true,
      anomaly: true, anomaly_reason: "sopra l'intervallo impostato",
      previous_km_at_fuel: 10000, km_at_fuel: 10200, liters: 30, cost: 60, unit_cost: 2, driver_name: "Mario",
    });
    expect(result[1]).toMatchObject({
      id: "mistake", calculation_available: false, liters_per_100km: null, anomaly: true,
      anomaly_reason: expect.stringContaining("chilometraggio inferiore"),
    });
  });

  it("mostra il costo lordo quando disponibile, utile per il prezzo effettivo al litro", () => {
    const result = estimateConsumption([
      fill("first", "2026-11-01", 10000, 20, 30),
      { ...fill("second", "2026-11-02", 10200, 25, 35), gross_cost: 42.5 },
    ], null, null);

    expect(result[0]).toMatchObject({ cost: 42.5, unit_cost: 1.7, liters_per_100km: 12.5 });
  });

  it("evidenzia automaticamente i singoli rifornimenti fuori andamento", () => {
    const result = estimateConsumption([
      fill("a", "2026-09-01", 10000, 36), fill("b", "2026-09-08", 10200, 36),
      fill("c", "2026-09-15", 10400, 70), fill("d", "2026-10-01", 10600, 37),
      fill("e", "2026-11-07", 10800, 5), fill("f", "2026-11-14", 11000, 36),
    ], null, null);

    expect(result.find(row => row.id === "c")).toMatchObject({ anomaly: true, anomaly_reason: expect.stringContaining("fuori andamento") });
    expect(result.find(row => row.id === "e")).toMatchObject({ anomaly: true, anomaly_reason: expect.stringContaining("fuori andamento") });
    expect(result.find(row => row.id === "d")).toMatchObject({ anomaly: false });
  });
});
