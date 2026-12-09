import { describe, expect, it } from "vitest";
import { checkDispatch, dispatchMessage, proposeDispatch, type DispatchDriver, type DispatchLoad } from "@/lib/collective-dispatch";

// Caso reale del 18/10, arrivo delle 15:40.
const loads: DispatchLoad[] = [
  { id: "president", label: "President", pax: 48 },
  { id: "colella", label: "Colella", pax: 46 },
  { id: "svizzera", label: "V. Svizzera", pax: 12 },
  { id: "lavilla", label: "La Villa", pax: 7 },
  { id: "cristallo", label: "Cristallo", pax: 4 },
  { id: "referd", label: "Re Ferdinando", pax: 4 },
  { id: "cmagno", label: "C. Magno", pax: 2 },
];
const drivers: DispatchDriver[] = [
  { id: "kmario", name: "Kmario", capacity: 25 },
  { id: "leo", name: "Leo", capacity: 25 },
  { id: "cristian", name: "Cristian", capacity: 25 },
  { id: "ilaria", name: "Ilaria", capacity: 25 },
  { id: "jamal", name: "Jamal", capacity: 16 },
  { id: "andy", name: "Andy", capacity: 9 },
  { id: "alberto", name: "Alberto", capacity: 8 },
];

describe("proposeDispatch", () => {
  it("assegna tutti i passeggeri senza superare i posti", () => {
    const { splits, unassigned } = proposeDispatch(loads, drivers);
    expect(unassigned).toEqual([]);
    const check = checkDispatch(loads, drivers, splits);
    expect(check.unassignedPax).toBe(0);
    expect(check.overCapacity).toEqual([]);
    expect(check.overAssigned).toEqual([]);
  });

  it("divide un hotel grande tra più mezzi", () => {
    const { splits } = proposeDispatch([{ id: "p", label: "President", pax: 45 }], [
      { id: "a", name: "A", capacity: 25 }, { id: "b", name: "B", capacity: 14 }, { id: "c", name: "C", capacity: 25 },
    ]);
    expect(splits.reduce((sum, s) => sum + s.pax, 0)).toBe(45);
    expect(splits.length).toBe(2);
  });

  it("un hotel piccolo va intero sul mezzo più piccolo che basta", () => {
    const { splits } = proposeDispatch([{ id: "x", label: "Cristallo", pax: 4 }], [
      { id: "big", name: "Big", capacity: 25 }, { id: "small", name: "Small", capacity: 8 },
    ]);
    expect(splits).toEqual([{ driverId: "small", loadId: "x", loadLabel: "Cristallo", pax: 4 }]);
  });

  it("quello che non entra resta da assegnare", () => {
    const { unassigned } = proposeDispatch([{ id: "x", label: "Hotel", pax: 30 }], [{ id: "a", name: "A", capacity: 20 }]);
    expect(unassigned).toEqual([{ id: "x", label: "Hotel", pax: 10 }]);
  });
});

describe("checkDispatch e messaggio", () => {
  it("segnala mezzi pieni oltre i posti e hotel assegnati troppo", () => {
    const check = checkDispatch([{ id: "x", label: "H", pax: 10 }], [{ id: "a", name: "A", capacity: 8 }],
      [{ driverId: "a", loadId: "x", loadLabel: "H", pax: 12 }]);
    expect(check.overCapacity).toEqual(["a"]);
    expect(check.overAssigned).toEqual(["x"]);
  });
  it("testo WhatsApp per autista", () => {
    const text = dispatchMessage("Smistamento 15:40 Ischia", [{ id: "a", name: "Ilaria", capacity: 25 }], [
      { driverId: "a", loadId: "c", loadLabel: "Colella", pax: 21 }, { driverId: "a", loadId: "x", loadLabel: "Cristallo", pax: 4 },
    ]);
    expect(text).toBe("*Smistamento 15:40 Ischia*\n\n*ILARIA* (25 pax)\n- COLELLA 21\n- CRISTALLO 4");
  });

  it("hotel piccoli della stessa zona sullo stesso autista; zona diversa su un autista vuoto", () => {
    const { splits } = proposeDispatch([
      { id: "colella", label: "Colella", pax: 21, zone: "Ischia" },
      { id: "lavilla", label: "La Villa", pax: 7, zone: "Forio" },
      { id: "cristallo", label: "Cristallo", pax: 4, zone: "Ischia" },
      { id: "referd", label: "Re Ferdinando", pax: 4, zone: "Ischia Porto" },
      { id: "cmagno", label: "C. Magno", pax: 2, zone: "Forio" },
    ], [
      { id: "ilaria", name: "Ilaria", capacity: 25 }, { id: "andy", name: "Andy", capacity: 9 }, { id: "alberto", name: "Alberto", capacity: 8 },
    ]);
    const who = (load: string) => splits.filter((s) => s.loadId === load).map((s) => s.driverId);
    expect(who("cristallo")).toEqual(["ilaria"]); // stessa zona del Colella
    expect(who("cmagno")).toEqual(who("lavilla")); // Forio insieme
    expect(who("referd")).not.toEqual(who("lavilla"));
  });
});

import { boardingDifferences, effectiveLoads } from "@/lib/collective-dispatch";

describe("imbarcati", () => {
  // 18/10: prenotati President 40 e Felix 17; imbarcati President 48, Felix 0, Re Ferdinando 4 non prenotato.
  const booked = [{ id: "president", label: "President", pax: 40 }, { id: "felix", label: "Felix", pax: 17 }, { id: "colella", label: "Colella", pax: 46 }];
  const boarded = [
    { loadId: "president", label: "President", boarded: 48 },
    { loadId: "felix", label: "Felix", boarded: 0 },
    { loadId: "manual:re ferdinando", label: "Re Ferdinando", zone: "Ischia Porto", boarded: 4 },
  ];
  it("usa gli imbarcati, il prenotato dove non c'è numero, e gli hotel aggiunti a mano", () => {
    const loads = effectiveLoads(booked, boarded);
    expect(loads.map((l) => [l.id, l.pax, l.booked, l.manual])).toEqual([
      ["president", 48, 40, false], ["felix", 0, 17, false], ["colella", 46, 46, false], ["manual:re ferdinando", 4, 0, true],
    ]);
  });
  it("differenze solo informative", () => {
    expect(boardingDifferences(effectiveLoads(booked, boarded))).toEqual([
      "President: 48 imbarcati su 40 prenotati",
      "Felix: 0 imbarcati su 17 prenotati",
      "Re Ferdinando: 4 imbarcati, non prenotati su questa nave",
    ]);
  });
  it("la proposta ignora gli hotel con 0 imbarcati", () => {
    const { splits } = proposeDispatch(effectiveLoads(booked, boarded), [{ id: "a", name: "A", capacity: 60 }, { id: "b", name: "B", capacity: 60 }]);
    expect(splits.some((s) => s.loadId === "felix")).toBe(false);
  });
});

import { vehicleAtTime } from "@/lib/collective-dispatch";

describe("vehicleAtTime", () => {
  const morning = { label: "Minibus 14", capacity: 14, from: "06:00", to: "13:00" };
  const afternoon = { label: "Bus 25", capacity: 25, from: "13:00", to: "22:00" };
  it("sceglie il mezzo della fascia oraria dell'arrivo", () => {
    expect(vehicleAtTime([morning, afternoon], "15:40")?.label).toBe("Bus 25");
    expect(vehicleAtTime([morning, afternoon], "08:00")?.label).toBe("Minibus 14");
  });
  it("senza fasce usa il mezzo della giornata; fuori fascia nessuno", () => {
    expect(vehicleAtTime([{ label: "Van", capacity: 8, from: null, to: null }], "15:40")?.label).toBe("Van");
    expect(vehicleAtTime([morning], "15:40")).toBeNull();
  });
});

describe("mezzi grandi solo in casi estremi", () => {
  const drivers = [
    { id: "mario", name: "Mario", capacity: 40 }, { id: "leo", name: "Leo", capacity: 26 },
    { id: "cristian", name: "Cristian", capacity: 25 }, { id: "ilaria", name: "Ilaria", capacity: 25 },
  ];
  it("con abbastanza posti nei piccoli il 404 non si usa", () => {
    const r = proposeDispatch([{ id: "p", label: "President", pax: 48 }], drivers, { maxPortSeats: 26 });
    expect(r.bigUsed).toEqual([]);
    expect(r.splits.some((s) => s.driverId === "mario")).toBe(false);
    expect(r.splits.reduce((sum, s) => sum + s.pax, 0)).toBe(48);
  });
  it("se i piccoli non bastano, il resto va sul grande e viene segnalato", () => {
    const r = proposeDispatch([{ id: "p", label: "President", pax: 90 }], drivers, { maxPortSeats: 26 });
    expect(r.bigUsed).toEqual(["mario"]);
    expect(r.splits.find((s) => s.driverId === "mario")?.pax).toBe(14);
    expect(r.unassigned).toEqual([]);
  });
});

describe("18/10 con i mezzi della Disponibilità (404 incluso)", () => {
  it("il 404 prende un hotel intero e gli hotel piccoli non vengono spezzati", () => {
    const drivers = [["mario", 40], ["leo", 26], ["cristian", 25], ["ilaria", 25], ["jamal", 14], ["andy", 14], ["alberto", 16]]
      .map(([id, c]) => ({ id: id as string, name: id as string, capacity: c as number }));
    const loads = [
      { id: "colella", label: "Colella", pax: 46, zone: "Forio" }, { id: "president", label: "President", pax: 48, zone: "Ischia Porto" },
      { id: "svizzera", label: "V. Svizzera", pax: 12, zone: "Lacco Ameno" }, { id: "lavilla", label: "La Villa", pax: 7, zone: "Forio" },
      { id: "cristallo", label: "Cristallo", pax: 4, zone: "Casamicciola" }, { id: "cmagno", label: "C. Magno", pax: 2, zone: "Lacco Ameno" },
      { id: "rf", label: "Re Ferdinando", pax: 4, zone: null },
    ];
    const r = proposeDispatch(loads, drivers, { maxPortSeats: 26 });
    expect(r.unassigned).toEqual([]);
    expect(r.bigUsed).toEqual(["mario"]);
    const mario = r.splits.filter((s) => s.driverId === "mario");
    expect(mario).toHaveLength(1); // un hotel intero sul 404
    for (const small of ["svizzera", "lavilla", "cristallo", "cmagno", "rf"]) {
      expect(r.splits.filter((s) => s.loadId === small)).toHaveLength(1);
    }
  });
});

import { passesThrough } from "@/lib/collective-dispatch";

describe("percorso", () => {
  it("chi va a Forio passa da Casamicciola e Lacco, non dal porto", () => {
    expect(passesThrough("Forio", "Casamicciola")).toBe(true);
    expect(passesThrough("Forio", "Lacco Ameno")).toBe(true);
    expect(passesThrough("Lacco Ameno", "Forio")).toBe(false);
    expect(passesThrough("Forio", "Ischia Porto")).toBe(false);
    expect(passesThrough("Barano", "Casamicciola")).toBe(false);
  });
  it("18/10 con Mario su un 25 posti: Cristallo con il Colella di Ilaria, Re Ferdinando su un mezzo a parte", () => {
    const loads = [
      { id: "colella", label: "Colella", pax: 46, zone: "Forio" }, { id: "president", label: "President", pax: 48, zone: "Ischia Porto" },
      { id: "svizzera", label: "V. Svizzera", pax: 12, zone: "Lacco Ameno" }, { id: "lavilla", label: "La Villa", pax: 7, zone: "Forio" },
      { id: "cristallo", label: "Hotel Cristallo", pax: 4, zone: "Casamicciola" }, { id: "cmagno", label: "C. Magno", pax: 2, zone: "Lacco Ameno" },
      { id: "rf", label: "Re Ferdinando", pax: 4, zone: "Ischia Porto" },
    ];
    const drivers = [["mario", 25], ["leo", 26], ["cristian", 25], ["ilaria", 25], ["jamal", 14], ["andy", 14], ["alberto", 16]]
      .map(([id, c]) => ({ id: id as string, name: id as string, capacity: c as number }));
    const r = proposeDispatch(loads, drivers, { maxPortSeats: 26 });
    const driverOf = (load: string) => r.splits.filter((s) => s.loadId === load).map((s) => s.driverId);
    const colellaDrivers = driverOf("colella");
    expect(colellaDrivers).toContain(driverOf("cristallo")[0]);
    expect(r.splits.filter((s) => s.driverId === driverOf("rf")[0]).map((s) => s.loadId)).toEqual(["rf"]);
    expect(r.unassigned).toEqual([]);
  });
});

import { hotelKey } from "@/lib/collective-dispatch";

describe("hotel vicini (abbinamenti di Mario)", () => {
  const loads = [
    { id: "svizzera", label: "Hotel Villa Svizzera", pax: 12, zone: "Lacco Ameno" },
    { id: "lavilla", label: "La Villa", pax: 7, zone: "Forio" },
    { id: "cmagno", label: "Hotel Carlo Magno", pax: 2, zone: "Lacco Ameno" },
  ];
  const drivers = [{ id: "jamal", name: "Jamal", capacity: 14 }, { id: "andy", name: "Andy", capacity: 14 }];
  it("hotelKey ignora 'hotel', 'terme', accenti e maiuscole", () => {
    expect(hotelKey("HOTEL TERME Carlo Magno")).toBe("carlo magno");
    expect(hotelKey("La Villa")).toBe("la villa");
  });
  it("senza abbinamento Carlo Magno va con la Svizzera (stessa zona)", () => {
    const r = proposeDispatch(loads, drivers);
    const who = (id: string) => r.splits.find((s) => s.loadId === id)?.driverId;
    expect(who("cmagno")).toBe(who("svizzera"));
  });
  it("con l'abbinamento Carlo Magno ↔ La Villa vanno insieme", () => {
    const r = proposeDispatch(loads, drivers, { pairs: [[hotelKey("Carlo Magno"), hotelKey("La Villa")]] });
    const who = (id: string) => r.splits.find((s) => s.loadId === id)?.driverId;
    expect(who("cmagno")).toBe(who("lavilla"));
    expect(who("svizzera")).not.toBe(who("lavilla"));
  });
});

import { roadDetour, type RoadTimes } from "@/lib/collective-dispatch";

describe("strade vere (OSRM)", () => {
  // Tempi inventati per il test: Carlo Magno è a 1 minuto dalla strada che porta a La Villa,
  // mentre per la Svizzera bisogna tornare indietro.
  const times: RoadTimes = {
    fromPort: { svizzera: 12, lavilla: 16, cmagno: 15 },
    between: {
      cmagno: { lavilla: 2, svizzera: 6 },
      lavilla: { cmagno: 2, svizzera: 7 },
      svizzera: { cmagno: 6, lavilla: 7 },
    },
  };
  it("deviazione: passare da Carlo Magno andando a La Villa costa 1 minuto", () => {
    expect(roadDetour(times, "cmagno", "lavilla")).toBe(1);
    expect(roadDetour(times, "cmagno", "svizzera")).toBe(9);
  });
  it("con i tempi su strada Carlo Magno va con La Villa senza abbinamento manuale", () => {
    const loads = [
      { id: "svizzera", label: "Villa Svizzera", pax: 12, zone: "Lacco Ameno" },
      { id: "lavilla", label: "La Villa", pax: 7, zone: "Forio" },
      { id: "cmagno", label: "Carlo Magno", pax: 2, zone: "Lacco Ameno" },
    ];
    const drivers = [{ id: "jamal", name: "Jamal", capacity: 14 }, { id: "andy", name: "Andy", capacity: 14 }];
    const r = proposeDispatch(loads, drivers, { roadTimes: times });
    const who = (id: string) => r.splits.find((s) => s.loadId === id)?.driverId;
    expect(who("cmagno")).toBe(who("lavilla"));
  });
  it("senza tempi su strada restano le zone", () => {
    const loads = [
      { id: "svizzera", label: "Villa Svizzera", pax: 12, zone: "Lacco Ameno" },
      { id: "lavilla", label: "La Villa", pax: 7, zone: "Forio" },
      { id: "cmagno", label: "Carlo Magno", pax: 2, zone: "Lacco Ameno" },
    ];
    const r = proposeDispatch(loads, [{ id: "jamal", name: "Jamal", capacity: 14 }, { id: "andy", name: "Andy", capacity: 14 }], { roadTimes: null });
    const who = (id: string) => r.splits.find((s) => s.loadId === id)?.driverId;
    expect(who("cmagno")).toBe(who("svizzera"));
  });
});

describe("hotel al porto (Re Ferdinando)", () => {
  it("un hotel del porto non sale sul giro per Forio anche se la deviazione è piccola", () => {
    const loads = [
      { id: "colella", label: "Colella", pax: 21, zone: "Forio" },
      { id: "cristallo", label: "Hotel Cristallo", pax: 4, zone: "Casamicciola" },
      { id: "rf", label: "Grand Hotel delle Terme Re Ferdinando", pax: 4, zone: "Ischia Porto" },
    ];
    const times: RoadTimes = {
      fromPort: { colella: 20, cristallo: 8, rf: 2 },
      between: {
        rf: { colella: 19, cristallo: 7 }, cristallo: { colella: 13, rf: 7 }, colella: { cristallo: 13, rf: 19 },
      },
    };
    const drivers = [{ id: "ilaria", name: "Ilaria", capacity: 25 }, { id: "alberto", name: "Alberto", capacity: 16 }];
    const r = proposeDispatch(loads, drivers, { roadTimes: times });
    const who = (id: string) => r.splits.find((s) => s.loadId === id)?.driverId;
    expect(who("cristallo")).toBe("ilaria");
    expect(who("rf")).toBe("alberto");
  });
});

import { shortHotelName } from "@/lib/collective-dispatch";

describe("shortHotelName", () => {
  it("toglie Hotel / Terme / Grand come nel foglio di Mario", () => {
    expect(shortHotelName("HOTEL TERME COLELLA")).toBe("COLELLA");
    expect(shortHotelName("Grand Hotel delle Terme Re Ferdinando")).toBe("Re Ferdinando");
    expect(shortHotelName("HOTEL VILLA SVIZZERA")).toBe("VILLA SVIZZERA");
    expect(shortHotelName("LA VILLA")).toBe("LA VILLA");
    expect(shortHotelName("Hotel")).toBe("Hotel");
  });
});
