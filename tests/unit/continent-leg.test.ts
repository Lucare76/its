import { describe, expect, it } from "vitest";
import { isContinentLeg } from "@/lib/continent-leg";

describe("coincidenze col continente", () => {
  const note = (da: string, a: string) => `Imbarco: 08:10 | Pickup: 07:10 | Riga originale 19 | Da: ${da} | A: ${a} | Flight: medmar 08:10`;
  it("partenze per aeroporto, Napoli porto, Pompei, Beverello", () => {
    expect(isContinentLeg({ direction: "departure", notes: note("villa svizzera", "apt 10:10") })).toBe(true);
    expect(isContinentLeg({ direction: "departure", notes: note("augusto", "napoli porto") })).toBe(true);
    expect(isContinentLeg({ direction: "departure", notes: note("augusto", "POMPEI") })).toBe(true);
    expect(isContinentLeg({ direction: "departure", notes: note("felix", "molo beverello") })).toBe(true);
  });
  it("partenze per la stazione (ondate formula) e per il porto: no", () => {
    expect(isContinentLeg({ direction: "departure", notes: note("carlo magno", "stz 13:20") })).toBe(false);
    expect(isContinentLeg({ direction: "departure", notes: note("augusto", "snav 14:00") })).toBe(false);
  });
  it("arrivi da stazione o aeroporto", () => {
    expect(isContinentLeg({ direction: "arrival", notes: "Imbarco: 12:55 | Da: stz | A: felix | Flight: fr 9403" })).toBe(true);
    expect(isContinentLeg({ direction: "arrival", notes: "Da: apt | A: cristallo" })).toBe(true);
    expect(isContinentLeg({ direction: "arrival", notes: "Da: snav 12:30 | A: colella" })).toBe(false);
  });
  it("campi originali e note: basta uno dei due", () => {
    expect(isContinentLeg({ direction: "arrival", origin_label_raw: "Napoli Centrale", notes: "Da: snav | A: x" })).toBe(true);
    expect(isContinentLeg({ direction: "arrival", train_arrival_time: "10:33" })).toBe(true);
    // Caso reale 18/10: il campo ha il porto dell'isola, il continente è nelle note.
    expect(isContinentLeg({ direction: "departure", destination_label_raw: "Porto Ischia", notes: "Riga originale 11 | Da: villa svizzera | A: apt 10:10 | Flight: medmar 06:20" })).toBe(true);
    expect(isContinentLeg({ direction: "departure", destination_label_raw: "Porto Ischia", notes: "Da: x | A: snav 09:45" })).toBe(false);
  });
});
