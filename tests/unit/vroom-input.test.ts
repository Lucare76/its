import { describe, expect, it } from "vitest";
import {
  VROOM_CONTINENT_SKILL,
  buildVroomProblem,
  relaxSoftSkills,
  preferredDriverFromPatterns,
  estimateTravelSeconds,
  mapVroomSolution,
  vroomAccessKey,
  type VroomServiceInput,
  type VroomVehicleInput,
} from "@/lib/vroom-input";

const HOTEL_A = { lat: 40.7483, lng: 13.9043 };
const HOTEL_B = { lat: 40.7354, lng: 13.8683 };
const PORTO = { lat: 40.7437, lng: 13.9447 };

const service = (over: Partial<VroomServiceInput>): VroomServiceInput => ({
  service_id: "s1", kind: "departure", time: "07:00", ship_time: "08:10", pax: 2,
  origin: HOTEL_A, destination: PORTO, ...over,
});
const vehicle = (over: Partial<VroomVehicleInput>): VroomVehicleInput => ({
  driver_id: "d1", driver_name: "AUTISTA UNO", vehicle_id: "v1", vehicle_label: "Van 8",
  capacity: 8, from_min: 6 * 60, to_min: 14 * 60, ...over,
});

describe("buildVroomProblem", () => {
  it("partenza: ritiro tra -10 e +15 minuti, consegna entro 10 minuti prima della nave", () => {
    const { problem } = buildVroomProblem({ services: [service({})], vehicles: [vehicle({})] });
    const [s] = problem.shipments;
    expect(s.pickup.tw).toEqual([(7 * 60 - 10) * 60, (7 * 60 + 15) * 60]);
    expect(s.delivery.tw).toEqual([7 * 3600, (8 * 60) * 60]);
  });

  it("arrivo: ritiro tra -5 e +20 minuti, consegna entro 100 minuti", () => {
    const { problem } = buildVroomProblem({
      services: [service({ kind: "other", time: "15:40", ship_time: null, origin: PORTO, destination: HOTEL_B })],
      vehicles: [vehicle({})],
    });
    const [s] = problem.shipments;
    expect(s.pickup.tw).toEqual([(15 * 60 + 35) * 60, (16 * 60) * 60]);
    expect(s.delivery.tw).toEqual([(15 * 60 + 40) * 60, (17 * 60 + 20) * 60]);
  });

  it("gruppo di 55 pax diviso in parti da 25", () => {
    const { problem, meta } = buildVroomProblem({ services: [service({ pax: 55 })], vehicles: [vehicle({})] });
    expect(problem.shipments.map((s) => s.amount)).toEqual([25, 25, 5]);
    expect(meta.partsByService.get("s1")).toHaveLength(3);
  });

  it("salta i servizi senza coordinate, orario o passeggeri", () => {
    const { problem, skipped } = buildVroomProblem({
      services: [service({ service_id: "a", origin: null }), service({ service_id: "b", time: null }), service({ service_id: "c", pax: 0 }), service({ service_id: "ok" })],
      vehicles: [vehicle({})],
    });
    expect(skipped).toEqual(["a", "b", "c"]);
    expect(problem.shipments).toHaveLength(1);
  });

  it("tutti i mezzi partono da Ischia Porto; luoghi uguali riusano lo stesso indice", () => {
    const { problem, locations } = buildVroomProblem({
      services: [service({ service_id: "a" }), service({ service_id: "b" })],
      vehicles: [vehicle({}), vehicle({ driver_id: "d2", vehicle_id: "v2" })],
    });
    expect(locations).toHaveLength(2); // porto + hotel A
    expect(problem.vehicles.every((v) => v.start === 0)).toBe(true);
  });

  it("tetto di servizi proporzionale alle ore di turno", () => {
    const services = Array.from({ length: 20 }, (_, i) => service({ service_id: `s${i}` }));
    const { problem } = buildVroomProblem({
      services,
      vehicles: [vehicle({ from_min: 6 * 60, to_min: 14 * 60 }), vehicle({ driver_id: "d2", vehicle_id: "v2", from_min: 6 * 60, to_min: 8 * 60 })],
    });
    // 20 servizi, 8h e 2h su 10h, SLACK 1.5: quote 24 e 6 -> max_tasks 48 e 12
    expect(problem.vehicles.map((v) => v.max_tasks)).toEqual([48, 12]);
  });

  it("scarta mezzi senza posti o con fascia vuota", () => {
    const { problem } = buildVroomProblem({
      services: [service({})],
      vehicles: [vehicle({ capacity: 0 }), vehicle({ vehicle_id: "v2", from_min: 600, to_min: 600 }), vehicle({ vehicle_id: "v3" })],
    });
    expect(problem.vehicles).toHaveLength(1);
  });
});

describe("vincoli", () => {
  it("convocazione TUTTI: ogni mezzo perde la fascia, il turno si divide in due pezzi", () => {
    const { problem, meta } = buildVroomProblem({
      services: [service({})],
      vehicles: [vehicle({ from_min: 6 * 60, to_min: 20 * 60 })],
      blackouts: [{ from_min: 15 * 60 + 20, to_min: 16 * 60 + 20 }],
    });
    expect(problem.vehicles.map((v) => v.tw)).toEqual([
      [6 * 3600, (15 * 60 + 20) * 60], // prima del TUTTI: nessun margine
      [(16 * 60 + 20) * 60, (20 * 60 + 30) * 60],
    ]);
    expect([...meta.vehicles.values()].every((v) => v.driver_name === "AUTISTA UNO")).toBe(true);
  });

  it("un turno tutto dentro la convocazione sparisce", () => {
    const { problem } = buildVroomProblem({
      services: [service({})],
      vehicles: [vehicle({ from_min: 15 * 60 + 30, to_min: 16 * 60 })],
      blackouts: [{ from_min: 15 * 60, to_min: 16 * 60 + 20 }],
    });
    expect(problem.vehicles).toHaveLength(0);
  });

  it("servizio bloccato: solo i mezzi del suo autista (abilità)", () => {
    const { problem } = buildVroomProblem({
      services: [service({ service_id: "libero" }), service({ service_id: "bloccato", locked_driver_id: "d2" })],
      vehicles: [vehicle({}), vehicle({ driver_id: "d2", vehicle_id: "v2" }), vehicle({ driver_id: "d2", vehicle_id: "v3" })],
    });
    expect(problem.vehicles.map((v) => v.skills)).toEqual([[1], [2], [2]]);
    expect(problem.shipments[0].skills).toBeUndefined();
    expect(problem.shipments[1].skills).toEqual([2]);
  });

  it("bloccato su un autista senza mezzo: fuori da VROOM con il motivo", () => {
    const { problem, blocked } = buildVroomProblem({
      services: [service({ locked_driver_id: "assente" })],
      vehicles: [vehicle({})],
    });
    expect(problem.shipments).toHaveLength(0);
    expect(blocked).toEqual([{ service_id: "s1", reason: "VROOM: bloccato su un autista senza mezzo nella Disponibilità" }]);
  });
});

describe("regola 4: coincidenze col continente", () => {
  const vehicles = [vehicle({}), vehicle({ driver_id: "zab", driver_name: "MARIO ZABATTA", vehicle_id: "vz", continent_priority: true })];

  it("riserva le coincidenze ai mezzi dell'autista coincidenze", () => {
    const { problem, meta } = buildVroomProblem({
      services: [service({ service_id: "cont", continent_leg: true }), service({ service_id: "isola" })],
      vehicles,
    });
    expect(problem.vehicles[1].skills).toContain(VROOM_CONTINENT_SKILL);
    expect(problem.vehicles[0].skills).not.toContain(VROOM_CONTINENT_SKILL);
    expect(problem.shipments[0].skills).toEqual([VROOM_CONTINENT_SKILL]);
    expect(problem.shipments[1].skills).toBeUndefined();
    expect(meta.softSkill.size).toBe(1);
  });

  it("senza autista coincidenze in turno nessuna riserva", () => {
    const { problem } = buildVroomProblem({ services: [service({ continent_leg: true })], vehicles: [vehicle({})] });
    expect(problem.shipments[0].skills).toBeUndefined();
  });

  it("se lui non può, la riserva si toglie e si ricalcola", () => {
    const { problem, meta } = buildVroomProblem({
      services: [service({ service_id: "a", continent_leg: true }), service({ service_id: "b", continent_leg: true })],
      vehicles,
    });
    expect(relaxSoftSkills(problem, meta, { routes: [], unassigned: [] })).toBeNull();
    const relaxed = relaxSoftSkills(problem, meta, { routes: [], unassigned: [2] })!;
    expect(relaxed.shipments[0].skills).toEqual([VROOM_CONTINENT_SKILL]);
    expect(relaxed.shipments[1].skills).toBeUndefined();
    expect(meta.softSkill.has(2)).toBe(false);
  });

  it("un servizio bloccato resta al suo autista anche se è una coincidenza", () => {
    const { problem } = buildVroomProblem({
      services: [service({ continent_leg: true, locked_driver_id: "d1" })],
      vehicles,
    });
    expect(problem.shipments[0].skills).toEqual([1]);
  });
});

describe("abitudini apprese", () => {
  const vehicles = [vehicle({}), vehicle({ driver_id: "d2", vehicle_id: "v2" })];

  it("autista abituale solo se l'abitudine è netta", () => {
    expect(preferredDriverFromPatterns(undefined)).toBeNull();
    expect(preferredDriverFromPatterns(new Map([["d1", -10], ["d2", -20]]))).toBeNull();
    expect(preferredDriverFromPatterns(new Map([["d1", -10], ["d2", -40]]))).toBe("d2");
  });

  it("riserva di preferenza ai mezzi dell'autista abituale", () => {
    const { problem, meta } = buildVroomProblem({ services: [service({ preferred_driver_id: "d2" })], vehicles });
    expect(problem.shipments[0].skills).toEqual([2]);
    expect(meta.softSkill.get(1)).toBe(2);
  });

  it("autista abituale non in turno: nessuna riserva", () => {
    const { problem, meta } = buildVroomProblem({ services: [service({ preferred_driver_id: "assente" })], vehicles });
    expect(problem.shipments[0].skills).toBeUndefined();
    expect(meta.softSkill.size).toBe(0);
  });

  it("le coincidenze di ZABATTA e i bloccati vengono prima dell'abitudine", () => {
    const withZab = [...vehicles, vehicle({ driver_id: "zab", vehicle_id: "vz", continent_priority: true })];
    const { problem } = buildVroomProblem({
      services: [
        service({ service_id: "cont", continent_leg: true, preferred_driver_id: "d2" }),
        service({ service_id: "lock", locked_driver_id: "d1", preferred_driver_id: "d2" }),
      ],
      vehicles: withZab,
    });
    expect(problem.shipments[0].skills).toEqual([VROOM_CONTINENT_SKILL]);
    expect(problem.shipments[1].skills).toEqual([1]);
  });
});

describe("mapVroomSolution", () => {
  it("autista principale = parte più grande; parti elencate per i gruppi divisi", () => {
    const { meta } = buildVroomProblem({
      services: [service({ service_id: "gruppo", pax: 30 }), service({ service_id: "solo", pax: 2 }), service({ service_id: "scoperto", pax: 3 })],
      vehicles: [vehicle({}), vehicle({ driver_id: "d2", driver_name: "AUTISTA DUE", vehicle_id: "v2", vehicle_label: "Bus 26", capacity: 26 })],
    });
    const { assignments, unassigned } = mapVroomSolution(meta, {
      routes: [
        { vehicle_id: 1, steps: [{ type: "pickup", id: 2, arrival: 0 }, { type: "pickup", id: 3, arrival: 0 }] },
        { vehicle_id: 2, steps: [{ type: "pickup", id: 1, arrival: 0 }] },
      ],
      unassigned: [4],
    });
    const gruppo = assignments.find((a) => a.service_id === "gruppo")!;
    expect(gruppo.driver_name).toBe("AUTISTA DUE");
    expect(gruppo.giro).toBe("vroom-2");
    expect(gruppo.parts).toEqual([
      { driver_id: "d2", driver_name: "AUTISTA DUE", vehicle_label: "Bus 26", pax: 25 },
      { driver_id: "d1", driver_name: "AUTISTA UNO", vehicle_label: "Van 8", pax: 5 },
    ]);
    expect(assignments.find((a) => a.service_id === "solo")).toMatchObject({ driver_name: "AUTISTA UNO", parts: null });
    expect(unassigned).toEqual(["scoperto"]);
  });
});

describe("utilità", () => {
  it("stima dei tempi: minimo 2 minuti, zero sullo stesso punto", () => {
    expect(estimateTravelSeconds(PORTO, PORTO)).toBe(0);
    expect(estimateTravelSeconds(PORTO, { lat: 40.7438, lng: 13.9447 })).toBe(120);
    expect(estimateTravelSeconds(PORTO, HOTEL_B)).toBeGreaterThan(600);
  });

  it("chiave d'accesso uguale a quella della funzione Python", async () => {
    // sha256("vroom:segreto") calcolato con hashlib
    expect(await vroomAccessKey("segreto")).toBe("9f4451b2ae62c12d21f7eaff6d535319a7e7d91c59c13ca524afbc79fac45a61");
  });
});
