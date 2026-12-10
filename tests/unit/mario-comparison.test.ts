import { describe, expect, it } from "vitest";
import {
  applyDriverAliases, autoDriverAliases, compareWithMario, matchRows, parseMarioSheet, splitDriverCell,
  type ComparableService,
} from "@/lib/mario-comparison";

const sheet: unknown[][] = [
  [null, "VOUCHER", null, "FOGLIO SERVIZIO DEL"],
  ["autista ", "inizio", "flight", "pax", "cliente", "da", "a", "imbarco", "serv.", "km inizio", "km fine ", "t.o", "nominativo- note"],
  ["LEO", 5 / 24, null, 5, "agenzia uno", "cristallo", "gussago", null, 8 / 24, null, null, null, "GRUPPO ROSSI"],
  ["TUTTI", 5 / 24, null, 16, "vari", "hotel", "nord", null, 8 / 24, null, null, null, "LINEA BUS"],
  ["KMARIO", "09:30", null, 2, "agenzia due", "colella", "napoli", null, "11:05", null, null, null, "BIANCHI"],
  ["LEO", "10:00", null, 3, "agenzia uno", "president", "porto", null, "11:05", null, null, null, "VERDI"],
  ["JAMAL ANDY", "15:40", null, 30, "agenzia tre", "porto", "la villa", null, null, null, null, null, "GRUPPO NERI"],
  ["ALBERTO SEBON", "18:00", null, 2, "agenzia due", "porto", "re ferdinando", null, null, null, null, null, "GIALLI"],
];

describe("parseMarioSheet", () => {
  const rows = parseMarioSheet(sheet, ["ALBERTO SEBON", "MARIO", "LEO", "JAMAL", "ANDY"]);
  it("trova l'intestazione, gli orari (anche in frazione di giorno) e i TUTTI", () => {
    expect(rows).toHaveLength(6);
    expect(rows[0]).toMatchObject({ drivers: ["LEO"], time: "05:00", servTime: "08:00", pax: 5 });
    expect(rows[1].tutti).toBe(true);
    expect(rows[4].drivers).toEqual(["JAMAL", "ANDY"]);
    expect(rows[5].drivers).toEqual(["ALBERTO SEBON"]);
  });
  it("splitDriverCell riconosce i nomi composti noti", () => {
    expect(splitDriverCell("ANDY ZMARIO LEO", ["LEO", "ANDY"]).sort()).toEqual(["ANDY", "LEO", "ZMARIO"]);
  });
});

describe("alias autisti", () => {
  it("automatici per nome e nome di battesimo unico, salvati prima di tutto", () => {
    const aliases = autoDriverAliases(["LEO", "KMARIO", "ALBERTO", "ZMARIO"], ["LEO", "MARIO", "MARIO ZABATTA", "ALBERTO SEBON", "ALBERTO D'ABUNDO"], { kmario: "MARIO" });
    expect(aliases).toEqual({ leo: "LEO", kmario: "MARIO", alberto: null, zmario: null });
  });
});

describe("compareWithMario", () => {
  const services: ComparableService[] = [
    { id: "s1", time: "05:00", pax: 5, customer_name: "Gruppo Rossi", hotel_name: "Hotel Cristallo", direction: "departure" },
    { id: "s2", time: "11:05", pax: 2, customer_name: "Bianchi Mario", hotel_name: "Hotel Terme Colella", direction: "departure" },
    { id: "s3", time: "10:00", pax: 3, customer_name: "Verdi", hotel_name: "Hotel President", direction: "departure" },
    { id: "s4", time: "15:40", pax: 30, customer_name: "Gruppo Neri", hotel_name: "La Villa", direction: "arrival" },
  ];
  const rows = applyDriverAliases(parseMarioSheet(sheet, ["ALBERTO SEBON", "MARIO", "LEO", "JAMAL", "ANDY"]), { kmario: "MARIO" });
  const matches = matchRows(rows, services);

  it("abbina le righe ai servizi (anche con l'orario nave) e lascia fuori quelle senza servizio", () => {
    expect([...matches.values()].sort()).toEqual(["s1", "s2", "s3", "s4"]);
  });

  it("stesso giro anche se il piano usa un altro autista per lo stesso gruppo di servizi", () => {
    // Il piano dà a PEPPE i due servizi che Mario dà a LEO: stesso giro, autista diverso.
    const plan = [
      { serviceId: "s1", driver: "PEPPE" }, { serviceId: "s3", driver: "PEPPE" },
      { serviceId: "s2", driver: "MARIO" }, { serviceId: "s4", driver: "ANDY" },
    ];
    const result = compareWithMario(rows, matches, plan);
    expect(result.excludedTutti).toBe(1);
    expect(result.unmatchedRows.map((r) => r.drivers[0])).toEqual(["ALBERTO SEBON"]);
    expect(result.pairsMario).toBe(1);
    expect(result.pairsFound).toBe(1);
    expect(result.sameDriver).toBe(2); // KMARIO->MARIO e JAMAL ANDY->ANDY
    expect(result.giroMap).toContainEqual({ mario: "LEO", plan: "PEPPE", shared: 2 });
    expect(result.lines.find((l) => l.serviceId === "s1")?.sameGiro).toBe(true);
  });
});

describe("gruppi divisi nel confronto", () => {
  it("riga di Mario su più autisti e gruppo diviso nel piano: stesso autista e stesso giro", () => {
    const rows = [
      { rowNumber: 1, driverRaw: "ANDY LEO", drivers: ["ANDY", "LEO"], time: "12:30", servTime: null, pax: 44, cliente: "", da: "porto", a: "cristallo", imbarco: "", serv: "", nominativo: "GRUPPO", tutti: false },
      { rowNumber: 2, driverRaw: "ANDY", drivers: ["ANDY"], time: "09:00", servTime: null, pax: 2, cliente: "", da: "a", a: "b", imbarco: "", serv: "", nominativo: "X", tutti: false },
      { rowNumber: 3, driverRaw: "LEO", drivers: ["LEO"], time: "10:00", servTime: null, pax: 2, cliente: "", da: "a", a: "b", imbarco: "", serv: "", nominativo: "Y", tutti: false },
    ];
    const matches = new Map([[1, "g"], [2, "x"], [3, "y"]]);
    const result = compareWithMario(rows, matches, [
      { serviceId: "g", driver: null, drivers: ["ANDY", "LEO"] },
      { serviceId: "x", driver: "ANDY" },
      { serviceId: "y", driver: "LEO" },
    ]);
    const line = result.lines.find((item) => item.row.rowNumber === 1)!;
    expect(line.sameDriver).toBe(true);
    expect(line.sameGiro).toBe(true);
    expect(line.planDriver).toBe("ANDY + LEO");
  });
});

describe("ditte esterne", () => {
  it("le righe date solo a ditte esterne escono dal confronto", async () => {
    const { applyDriverAliases, countExternalRows, EXTERNAL_COMPANY } = await import("@/lib/mario-comparison");
    const base = { servTime: null, pax: 2, cliente: "", da: "", a: "", imbarco: "", serv: "", nominativo: "", tutti: false, time: "10:00" };
    const rows = [
      { ...base, rowNumber: 1, driverRaw: "TAXIMAX", drivers: ["TAXIMAX"] },
      { ...base, rowNumber: 2, driverRaw: "LEO TAXIMAX", drivers: ["LEO", "TAXIMAX"] },
      { ...base, rowNumber: 3, driverRaw: "LEO", drivers: ["LEO"] },
    ];
    const aliases = { taximax: EXTERNAL_COMPANY, leo: "LEO" };
    expect(countExternalRows(rows, aliases)).toBe(1);
    expect(applyDriverAliases(rows, aliases).map((row) => row.drivers)).toEqual([[], ["LEO"], ["LEO"]]);
    const result = compareWithMario(applyDriverAliases(rows, aliases), new Map([[1, "a"], [2, "b"], [3, "c"]]), [
      { serviceId: "a", driver: "LEO" }, { serviceId: "b", driver: "LEO" }, { serviceId: "c", driver: "LEO" },
    ]);
    expect(result.comparable).toBe(2);
  });
});
