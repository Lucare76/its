import { describe, expect, it } from "vitest";
import {
  findWaveGroup,
  parseImportNotes,
  readableNotes,
  overbookedGroups,
  planAssignment,
  sortFoglioRows,
  summarizeDrivers,
  vehicleAt,
  type FoglioDriver,
  type FoglioRow,
} from "@/lib/foglio-mario";

const row = (over: Partial<FoglioRow>): FoglioRow => ({
  service_id: "s", time: "07:15", kind: "PARTENZA", pax: 2, client: "AGENZIA", customer: "ROSSI", from: "Hotel A", to: "Porto",
  connection: "MEDMAR 08:10", notes: "", group_id: null, driver_id: null, driver_name: null, vehicle_label: null, ...over,
});

const leo: FoglioDriver = {
  id: "leo", user_id: "u-leo", name: "LEO",
  slots: [
    { vehicle_id: "v1", vehicle_label: "VITO", capacity: 8, from_min: 5 * 60, to_min: 13 * 60 },
    { vehicle_id: "v2", vehicle_label: "26 IVECO", capacity: 26, from_min: 13 * 60, to_min: 20 * 60 },
  ],
};

describe("ordine del foglio", () => {
  it("orario, poi arrivi prima delle partenze, poi cliente; senza orario in fondo", () => {
    const sorted = sortFoglioRows([
      row({ service_id: "c", time: null }),
      row({ service_id: "b", time: "07:15", kind: "PARTENZA", customer: "B" }),
      row({ service_id: "a", time: "07:15", kind: "ARRIVO", customer: "Z" }),
      row({ service_id: "d", time: "05:00" }),
    ]);
    expect(sorted.map((r) => r.service_id)).toEqual(["d", "a", "b", "c"]);
  });
});

describe("mezzo dalla Disponibilità", () => {
  it("il mezzo della fascia giusta, o il più vicino", () => {
    expect(vehicleAt(leo, "07:15")?.vehicle_label).toBe("VITO");
    expect(vehicleAt(leo, "15:40")?.vehicle_label).toBe("26 IVECO");
    expect(vehicleAt(leo, "21:00")?.vehicle_label).toBe("26 IVECO");
    expect(vehicleAt({ ...leo, slots: [] }, "07:15")).toBeNull();
  });
});

describe("giro della stessa ondata", () => {
  const rows = [
    row({ service_id: "g1", time: "07:15", group_id: "G1", driver_id: "leo" }),
    row({ service_id: "g2", time: "09:00", group_id: "G2", driver_id: "leo" }),
    row({ service_id: "arr", time: "07:20", kind: "ARRIVO", group_id: "G3", driver_id: "leo" }),
  ];
  it("stesso autista, stesso tipo, entro 20 minuti", () => {
    expect(findWaveGroup(rows, "leo", row({ service_id: "new", time: "07:30" }))).toBe("G1");
    expect(findWaveGroup(rows, "leo", row({ service_id: "new", time: "07:40" }))).toBeNull();
    expect(findWaveGroup(rows, "leo", row({ service_id: "new", time: "07:20", kind: "ARRIVO" }))).toBe("G3");
    expect(findWaveGroup(rows, "altro", row({ service_id: "new", time: "07:15" }))).toBeNull();
  });
});

describe("cosa fare quando Mario sceglie l'autista", () => {
  const rows = [
    row({ service_id: "in-giro", time: "07:15", group_id: "G1", driver_id: "leo", driver_name: "LEO" }),
    row({ service_id: "solo", time: "12:00", group_id: "G9", driver_id: "ilaria" }),
    row({ service_id: "libero", time: "07:20" }),
    row({ service_id: "libero-tardi", time: "10:00" }),
  ];
  it("riga libera vicina a un giro dell'autista: entra in quel giro", () => {
    expect(planAssignment(rows, rows[2], leo)).toEqual({ action: "update_trip", group_id: "G1", service_ids: ["in-giro", "libero"] });
  });
  it("riga libera senza giri vicini: giro nuovo con il mezzo di quell'ora", () => {
    const action = planAssignment(rows, rows[3], leo);
    expect(action).toMatchObject({ action: "create_trip", service_ids: ["libero-tardi"] });
    expect(action.action === "create_trip" && action.vehicle?.vehicle_label).toBe("VITO");
  });
  it("riga già in un altro giro: si sposta", () => {
    expect(planAssignment(rows, rows[1], leo)).toMatchObject({ action: "move_services", group_id: "G9", target_group_id: null });
  });
  it("stesso autista già scelto: niente", () => {
    expect(planAssignment(rows, rows[0], leo)).toEqual({ action: "noop" });
  });
  it("togli autista: esce dal giro, o il giro si cancella se resta vuoto", () => {
    expect(planAssignment(rows, rows[1], null)).toEqual({ action: "delete_trip", group_id: "G9" });
    const two = [...rows, row({ service_id: "altro", time: "07:16", group_id: "G1", driver_id: "leo" })];
    expect(planAssignment(two, two[0], null)).toEqual({ action: "update_trip", group_id: "G1", service_ids: ["altro"] });
    expect(planAssignment(rows, rows[2], null)).toEqual({ action: "noop" });
  });
});

describe("riepilogo e avvisi", () => {
  const rows = [
    row({ service_id: "a", time: "07:15", pax: 6, group_id: "G1", driver_id: "leo", driver_name: "LEO" }),
    row({ service_id: "b", time: "07:20", pax: 4, group_id: "G1", driver_id: "leo", driver_name: "LEO" }),
    row({ service_id: "c", time: "15:40", pax: 20, group_id: "G2", driver_id: "leo", driver_name: "LEO" }),
  ];
  it("servizi, pax, primo e ultimo orario per autista", () => {
    expect(summarizeDrivers(rows)).toEqual([{ driver_id: "leo", name: "LEO", services: 3, pax: 30, first: "07:15", last: "15:40" }]);
  });
  it("giro troppo pieno", () => {
    expect([...overbookedGroups(rows, new Map([["G1", 8], ["G2", 26]]))]).toEqual(["G1"]);
  });
});

describe("colonne originali di Mario dalle note d'importazione", () => {
  const notes = "Imbarco: 06:25 | Pickup: 05:00 | Mezzo: MEDMAR | Riga originale 4 | Da: cristallo | A: GUSSAGO | Flight: medmar 06:25 | Cliente: sosandra | Pax originali: 5 | Serv.: 08:00:00 | GRUPPO TRAVEL SIA nastrino celeste | Porto da confermare sul viaggio originale. | Origine: HOTEL CRISTALLO";
  it("legge cliente, da, a e flight", () => {
    const parsed = parseImportNotes(notes);
    expect(parsed.get("cliente")).toBe("sosandra");
    expect(parsed.get("da")).toBe("cristallo");
    expect(parsed.get("a")).toBe("GUSSAGO");
    expect(parsed.get("flight")).toBe("medmar 06:25");
  });
  it("le note leggibili tolgono le parti tecniche e il nome già mostrato", () => {
    expect(readableNotes(notes, "GRUPPO TRAVEL SIA nastrino celeste")).toBe("");
    expect(readableNotes("ROSSI x2 | sedia a rotelle", "ROSSI x2")).toBe("sedia a rotelle");
    expect(readableNotes("GARBIN CLARA 3475140981 TRF TRAGHETTO", "GARBIN CLARA")).toBe("3475140981 TRF TRAGHETTO");
  });
});
