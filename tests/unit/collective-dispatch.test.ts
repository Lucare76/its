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
