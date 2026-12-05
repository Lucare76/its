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
