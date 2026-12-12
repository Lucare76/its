import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GiornataPerAutista } from "@/app/(app)/confronto-mario/giornata-per-autista";
import { compareWithMario, formatPassengerCoverage, type MarioRow } from "@/lib/mario-comparison";
import { buildVroomProblem, mapVroomSolution, type VroomSolution } from "@/lib/vroom-input";

const origin = { lat: 40.7483, lng: 13.9043 };
const destination = { lat: 40.7437, lng: 13.9447 };
const { meta } = buildVroomProblem({
  services: [
    { service_id: "gruppo", kind: "departure", time: "07:00", ship_time: "08:10", pax: 55, origin, destination },
    { service_id: "solo", kind: "departure", time: "09:00", ship_time: "10:10", pax: 1, origin, destination },
  ],
  vehicles: ["Uno", "Due", "Tre"].map((name, i) => ({
    driver_id: `d${i}`, driver_name: name, vehicle_id: `v${i}`, vehicle_label: `Bus ${name}`, capacity: 25,
    from_min: 360, to_min: 840,
  })),
});
const groupIds = meta.partsByService.get("gruppo")!;
const soloId = meta.partsByService.get("solo")![0];
function scenario(routedParts: number) {
  const routed = groupIds.slice(0, routedParts);
  const routes: VroomSolution["routes"] = ["Uno", "Due", "Tre"].map((_, i) => ({
    vehicle_id: i + 1,
    steps: [...(i === 0 ? [soloId] : []), ...(routed[i] === undefined ? [] : [routed[i]])].flatMap((id) => [
      { type: "pickup", id, arrival: 0 }, { type: "delivery", id, arrival: 0 },
    ]),
  }));
  const mapped = mapVroomSolution(meta, { routes, unassigned: groupIds.slice(routedParts) });
  const row: MarioRow = {
    rowNumber: 1, driverRaw: "Uno", drivers: ["Uno"], time: "07:00", servTime: "08:10", pax: 55,
    cliente: "", da: "Hotel", a: "Porto", imbarco: "", serv: "", nominativo: "Gruppo di prova", tutti: false,
  };
  const comparison = compareWithMario(
    [row, { ...row, rowNumber: 2, pax: 1, time: "09:00", nominativo: "Singolo" }],
    new Map([[1, "gruppo"], [2, "solo"]]),
    mapped.assignments.map((a) => ({
      serviceId: a.service_id, driver: a.driver_name, drivers: a.parts?.map((part) => part.driver_name), coverage: a.coverage,
    })),
  );
  return { mapped, comparison };
}

describe("copertura passeggeri VROOM nel Confronto con Mario", () => {
  it.each([[1, 25], [2, 50]])("mantiene la proposta di %i parti senza dare credito al servizio incompleto (%i pax)", (parts, covered) => {
    const { mapped, comparison } = scenario(parts);
    expect(mapped.assignments.find((a) => a.service_id === "gruppo")?.coverage).toEqual({ requested: 55, covered });
    expect(mapped.unassigned).not.toContain("gruppo");
    expect(comparison.lines[0]).toMatchObject({
      partialCoverage: { requested: 55, covered }, sameDriver: false, sameGiro: false,
      planDriver: parts === 1 ? "Uno" : "Uno + Due",
    });
    expect(comparison).toMatchObject({ comparable: 2, sameDriver: 1, sameGiro: 1, pairsMario: 1, pairsFound: 0 });
  });

  it("mantiene separati i casi zero posti e copertura completa", () => {
    const zero = scenario(0);
    expect(zero.mapped.unassigned).toEqual(["gruppo"]);
    expect(zero.comparison.lines[0]).toMatchObject({ planDriver: null, sameDriver: false, sameGiro: false });
    expect(zero.comparison.lines[0].partialCoverage).toBeUndefined();

    const full = scenario(3);
    expect(full.mapped.assignments.find((a) => a.service_id === "gruppo")?.coverage).toEqual({ requested: 55, covered: 55 });
    expect(full.comparison.lines[0].partialCoverage).toBeUndefined();
    expect(full.comparison).toMatchObject({ sameDriver: 2, sameGiro: 2, pairsFound: 1 });
  });

  it("mostra l'avviso nella Giornata per autista senza contare il gruppo come servizio in comune", () => {
    const { comparison } = scenario(1);
    const html = renderToStaticMarkup(createElement(GiornataPerAutista, {
      lines: comparison.lines.map((line) => ({ ...line, service: null })),
      extraPlan: [],
      giroMap: comparison.giroMap,
    }));
    expect(formatPassengerCoverage({ requested: 55, covered: 25 })).toBe("25/55 coperti · 30 da assegnare");
    expect(html).toContain("25/55 coperti · 30 da assegnare");
    expect(html).toContain("Completi: 1 · Parziali: 1 · 1 in comune");
  });
});
