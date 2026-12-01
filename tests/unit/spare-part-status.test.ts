import { describe, expect, it } from "vitest";
import { deriveSparePartStatus } from "@/lib/spare-part-status";

describe("stato ricambio dalle quantità", () => {
  it("ordinato ma non ancora in magazzino → Ordinato", () => expect(deriveSparePartStatus(0, 1)).toBe("ordered"));
  it("almeno un pezzo in magazzino → Disponibile", () => {
    expect(deriveSparePartStatus(2, 0)).toBe("available");
    expect(deriveSparePartStatus(1, 3)).toBe("available");
  });
  it("niente in magazzino né in ordine → Esaurito", () => expect(deriveSparePartStatus(0, 0)).toBe("out_of_stock"));
});
