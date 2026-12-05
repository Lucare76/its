import { describe, expect, it } from "vitest";
import { isPlausibleKmPerLiter } from "@/lib/fleet-fuel-consumption";
import { fetchAllRows } from "@/lib/server/fetch-all-rows";

describe("isPlausibleKmPerLiter", () => {
  it("accetta consumi reali di bus e furgoni", () => {
    expect(isPlausibleKmPerLiter(300, 100)).toBe(true); // bus 3 km/L
    expect(isPlausibleKmPerLiter(600, 50)).toBe(true); // furgone 12 km/L
  });
  it("scarta km sbagliati e valori non validi", () => {
    expect(isPlausibleKmPerLiter(10000, 60)).toBe(false); // 166 km/L: km battuti male
    expect(isPlausibleKmPerLiter(20, 80)).toBe(false); // 0,25 km/L
    expect(isPlausibleKmPerLiter(0, 50)).toBe(false);
    expect(isPlausibleKmPerLiter(300, 0)).toBe(false);
  });
});

describe("fetchAllRows", () => {
  it("legge oltre le 1000 righe", async () => {
    const rows = Array.from({ length: 2345 }, (_, i) => i);
    const result = await fetchAllRows<number>(async (from, to) => ({ data: rows.slice(from, to + 1), error: null }));
    expect(result.data).toHaveLength(2345);
  });
  it("si ferma al primo errore", async () => {
    const result = await fetchAllRows<number>(async () => ({ data: null, error: { message: "boom" } }));
    expect(result).toEqual({ data: null, error: { message: "boom" } });
  });
});

import { fuelIntervals, sortFuelReadings, summarizeFuelSelection } from "@/lib/fleet-fuel-consumption";

describe("fuelIntervals", () => {
  it("somma i litri dei rifornimenti senza km all'intervallo successivo", () => {
    const entries = sortFuelReadings([
      { fuel_date: "2026-01-01", liters: 60, km_at_fuel: 1000 },
      { fuel_date: "2026-01-05", liters: 40, km_at_fuel: null },
      { fuel_date: "2026-01-09", liters: 50, km_at_fuel: 2000 },
    ]);
    const [interval] = fuelIntervals(entries);
    expect(interval).toMatchObject({ intervalKm: 1000, liters: 90, fills: 2, plausible: true });
  });
  it("km in discesa: intervallo non plausibile", () => {
    const intervals = fuelIntervals([
      { fuel_date: "2026-01-01", liters: 60, km_at_fuel: 5000 },
      { fuel_date: "2026-01-05", liters: 40, km_at_fuel: 4000 },
    ]);
    expect(intervals[0].plausible).toBe(false);
  });
});

describe("summarizeFuelSelection", () => {
  it("media km/L sulla selezione, escluso il pieno della prima lettura", () => {
    const s = summarizeFuelSelection([
      { fuel_date: "2026-01-09", liters: 50, km_at_fuel: 2000, cost: 90 },
      { fuel_date: "2026-01-01", liters: 60, km_at_fuel: 1000, cost: 100 },
      { fuel_date: "2026-01-05", liters: 40, km_at_fuel: null, cost: 70 },
    ]);
    expect(s).toMatchObject({ count: 3, liters: 150, cost: 260, kmSpan: 1000, litersForAverage: 90, missingKm: 1 });
    expect(s.kmPerLiter).toBeCloseTo(11.11, 2);
  });
  it("senza due letture km non calcola la media", () => {
    expect(summarizeFuelSelection([{ fuel_date: "2026-01-01", liters: 60, km_at_fuel: null }]).kmPerLiter).toBeNull();
  });
});
