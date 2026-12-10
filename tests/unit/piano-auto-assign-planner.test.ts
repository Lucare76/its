import { describe, expect, it } from "vitest";
import { planAutoAssignPreview, estimateTravelBuffer, type PlannerDriver, type PlannerVehicle } from "@/lib/piano-auto-assign-planner";
import { vehicleResourceKey, vehicleIntervalsOverlap } from "@/lib/piano-vehicle-timeline";
import type { AutoAssignPreviewServiceRow } from "@/lib/piano-assignable-preview";

const drivers: PlannerDriver[] = [
  { id: "driver-1", name: "Mario" },
  { id: "driver-2", name: "Luigi" },
];

const vehicles: PlannerVehicle[] = [
  { id: "vito", label: "Vito", capacity: 8 },
  { id: "ducato", label: "Ducato", capacity: 14 },
  { id: "bus25", label: "Bus 25", capacity: 25 },
];

function row(overrides: Partial<AutoAssignPreviewServiceRow>): AutoAssignPreviewServiceRow {
  return {
    service_id: "svc-1",
    customer_name: "Cliente",
    macro_category: "PARTENZA",
    assignable: true,
    needs_review: false,
    review_reasons: [],
    is_locked: false,
    already_assigned: false,
    already_assigned_unlocked: false,
    confidence_score: 100,
    operational_time: "09:00",
    pickup_label: "Hotel Test",
    pickup_type: "hotel",
    pickup_zone: "Forio",
    destination_label: "Casamicciola",
    destination_type: "porto",
    destination_zone: "Casamicciola",
    pax: 2,
    capacity_required: 2,
    booking_service_kind: null,
    service_type_code: null,
    connection_label: null,
    ferry_company: null,
    ferry_departure_time: null,
    ferry_arrival_time: null,
    port_departure: null,
    port_arrival: null,
    soft_preferences: [],
    hard_constraints: [],
    ...overrides,
  };
}

describe("planAutoAssignPreview", () => {
  it("respects scheduled vehicles and vehicle change windows", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      vehicles,
      drivers: [
        { id: "a", name: "Alberto", available_from: "05:00", available_to: "11:00", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
        { id: "l", name: "Leo", vehicle_slots: [
          { vehicleId: "bus25", from: null, to: "12:00" },
          { vehicleId: "vito", from: "12:00", to: null },
        ] },
      ],
      services: [
        row({ service_id: "morning", operational_time: "07:15", pax: 22 }),
        row({ service_id: "afternoon", operational_time: "13:00", pax: 2 }),
      ],
    });
    expect(result.proposed_groups.find((group) => group.services[0]?.service_id === "morning")?.vehicle_id).toBe("bus25");
    expect(result.proposed_groups.find((group) => group.services[0]?.service_id === "afternoon")?.vehicle_id).toBe("vito");
  });

  it("plans a 22-passenger hotel pickup before smaller pickups on the same sailing", () => {
    const sailing = { ferry_company: "Medmar", ferry_departure_time: "08:10", port_departure: "Ischia Porto", destination_label: "Ischia Porto" };
    const hotelRows = [2, 2, 2, 2, 2, 4, 2, 6].map((pax, index) => row({
      ...sailing, service_id: `cristallo-${index}`, operational_time: "07:15", pickup_label: "Cristallo", pax,
    }));
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ ...sailing, service_id: "carlo-magno", operational_time: "07:00", pickup_label: "Carlo Magno" }),
        ...hotelRows,
      ],
    });

    const group = result.proposed_groups.find((item) => item.services.some((service) => service.service_id === "cristallo-0"));
    expect(group?.services.map((service) => service.service_id)).toEqual(hotelRows.map((service) => service.service_id));
    expect(group?.vehicle_id).toBe("bus25");
    expect(group?.total_pax).toBe(22);
    expect(result.summary.planned_services_count).toBe(9);
  });

  it("groups two departures from the same hotel and same time window", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ service_id: "a", operational_time: "09:00", pickup_label: "Hotel La Villa", pickup_zone: "Forio", destination_label: "Casamicciola", destination_zone: "Casamicciola" }),
        row({ service_id: "b", operational_time: "09:10", pickup_label: "Hotel La Villa", pickup_zone: "Forio", destination_label: "Casamicciola", destination_zone: "Casamicciola" }),
      ],
    });

    expect(result.summary.planned_services_count).toBe(2);
    expect(result.proposed_groups).toHaveLength(1);
    expect(result.proposed_groups[0]?.explanation).toContain("Servizi nello stesso punto/hotel");
  });

  it("groups departures in the same zone when buffer is sufficient", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ service_id: "a", operational_time: "09:00", pickup_label: "Hotel A", pickup_zone: "Forio" }),
        row({ service_id: "b", operational_time: "09:35", pickup_label: "Hotel B", pickup_zone: "Forio" }),
      ],
    });

    expect(result.summary.planned_services_count).toBe(2);
    expect(result.proposed_groups).toHaveLength(1);
  });

  it("does not group Forio and Ischia Porto at the same time", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ service_id: "forio", operational_time: "09:00", pickup_label: "Hotel Forio", pickup_zone: "Forio", destination_label: "Forio", destination_zone: "Forio" }),
        row({ service_id: "ischia", operational_time: "09:05", pickup_label: "Hotel Ischia", pickup_zone: "Ischia Porto", destination_label: "Ischia Porto", destination_zone: "Ischia Porto" }),
      ],
    });

    expect(result.summary.planned_services_count).toBe(2);
    expect(result.proposed_groups).toHaveLength(2);
  });

  it("groups arrivals from the same port window", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ service_id: "a", macro_category: "ARRIVO", operational_time: "10:10", pickup_label: "Ischia Porto", pickup_zone: "Ischia Porto", destination_label: "Hotel A", destination_zone: "Ischia Porto" }),
        row({ service_id: "b", macro_category: "ARRIVO", operational_time: "10:20", pickup_label: "Ischia Porto", pickup_zone: "Ischia Porto", destination_label: "Hotel B", destination_zone: "Ischia Porto" }),
      ],
    });

    expect(result.proposed_groups).toHaveLength(1);
    expect(result.proposed_groups[0]?.macro_categories).toEqual(["ARRIVO"]);
  });

  it("keeps a 21 pax excursion as a dedicated warned group", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ service_id: "gpr", macro_category: "ESCURSIONE", pax: 21, capacity_required: 21, pickup_label: "Parco Aurora", pickup_zone: "Ischia Porto", destination_label: "Mortella", destination_zone: "Forio" }),
      ],
    });

    expect(result.proposed_groups).toHaveLength(1);
    expect(result.proposed_groups[0]?.vehicle_label).toBe("Bus 25");
    expect(result.proposed_groups[0]?.warnings).toContain("Escursione pax alto: giro dedicato consigliato");
  });

  it("does not plan services that resolver marked as needs_review", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles,
      services: [
        row({ service_id: "cazzanti", assignable: false, needs_review: true, review_reasons: ["Porto imbarco non determinato"] }),
        row({ service_id: "fest", assignable: false, needs_review: true, review_reasons: ["Arrivo isola non determinato"] }),
        row({ service_id: "president", assignable: false, needs_review: true, review_reasons: ["Pickup navetta non abbastanza specifico"] }),
      ],
    });

    expect(result.summary.candidate_services).toBe(0);
    expect(result.proposed_groups).toHaveLength(0);
  });

  it("protects locked assignments and uses availability confirmation as a hard gate", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: false,
      drivers,
      vehicles,
      services: [
        row({ service_id: "locked", is_locked: true, assignable: false }),
        row({ service_id: "candidate" }),
      ],
      locked_assignments: [{ service_id: "locked", driver_id: "driver-1", driver_name: "Mario", vehicle_label: "Vito" }],
    });

    expect(result.protected_locked).toHaveLength(1);
    expect(result.summary.candidate_services).toBe(1);
    expect(result.summary.planned_services_count).toBe(0);
    expect(result.unplanned[0]?.reason).toBe("Disponibilita del giorno non confermata");
  });

  it("uses conservative buffers for unknown zones", () => {
    const buffer = estimateTravelBuffer(
      row({ destination_label: "Luogo A", destination_zone: null }),
      row({ pickup_label: "Luogo B", pickup_zone: null })
    );

    expect(buffer.minutes).toBe(60);
    expect(buffer.warning).toContain("Zona sconosciuta");
  });

  it("uses five different vehicles for five overlapping compatible trips", () => {
    const manyDrivers: PlannerDriver[] = Array.from({ length: 5 }, (_, index) => ({
      id: `driver-${index + 1}`,
      name: `Driver ${index + 1}`,
    }));
    const manyVehicles: PlannerVehicle[] = Array.from({ length: 5 }, (_, index) => ({
      id: `vehicle-${index + 1}`,
      label: `Mezzo ${index + 1}`,
      capacity: 8,
    }));

    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers: manyDrivers,
      vehicles: manyVehicles,
      services: Array.from({ length: 5 }, (_, index) => row({
        service_id: `svc-${index + 1}`,
        operational_time: "09:00",
        pickup_label: `Hotel ${index + 1}`,
        pickup_zone: index % 2 === 0 ? "Forio" : "Ischia Porto",
        destination_label: `Porto ${index + 1}`,
        destination_zone: index % 2 === 0 ? "Casamicciola" : "Ischia Porto",
      })),
    });

    expect(result.proposed_groups).toHaveLength(5);
    expect(new Set(result.proposed_groups.map((group) => group.vehicle_id)).size).toBe(5);
  });

  it("blocks reusing the same vehicle on overlapping trips", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles: [{ id: "vito", label: "Vito", capacity: 8 }],
      services: [
        row({ service_id: "locked", is_locked: true, assignable: false, already_assigned: true, operational_time: "09:00" }),
        row({ service_id: "candidate", operational_time: "09:10" }),
      ],
      locked_assignments: [{
        service_id: "locked",
        driver_id: "driver-1",
        driver_name: "Mario",
        vehicle_id: "vito",
        vehicle_label: "Vito",
      }],
    });

    expect(result.proposed_groups).toHaveLength(0);
    expect(result.conflicts[0]?.reason).toBe("Nessun mezzo disponibile con capienza sufficiente");
  });

  it("allows the same vehicle on non-overlapping trips with sufficient buffer", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles: [{ id: "vito", label: "Vito", capacity: 8 }],
      services: [
        row({ service_id: "locked", is_locked: true, assignable: false, already_assigned: true, operational_time: "09:00" }),
        row({ service_id: "candidate", operational_time: "10:30" }),
      ],
      locked_assignments: [{
        service_id: "locked",
        driver_id: "driver-1",
        driver_name: "Mario",
        vehicle_id: "vito",
        vehicle_label: "Vito",
      }],
    });

    expect(result.proposed_groups).toHaveLength(1);
    expect(result.proposed_groups[0]?.vehicle_id).toBe("vito");
  });

  it("allows a large vehicle to be shared by different drivers on non-overlapping large trips", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles: [{ id: "bus25", label: "Bus 25", capacity: 25 }],
      services: [
        row({ service_id: "first", macro_category: "ESCURSIONE", operational_time: "09:00", pax: 21, capacity_required: 21 }),
        row({ service_id: "second", macro_category: "ESCURSIONE", operational_time: "11:00", pax: 21, capacity_required: 21, pickup_label: "Mortella" }),
      ],
    });

    expect(result.proposed_groups).toHaveLength(2);
    expect(new Set(result.proposed_groups.map((group) => group.vehicle_id))).toEqual(new Set(["bus25"]));
  });

  it("does not select vehicles with insufficient capacity", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles: [{ id: "small", label: "Small", capacity: 3 }],
      services: [row({ service_id: "big", pax: 4, capacity_required: 4 })],
    });

    expect(result.proposed_groups).toHaveLength(0);
    expect(result.conflicts[0]?.conflict_type).toBe("capacity");
  });

  it("uses an unused vehicle before duplicating another vehicle", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles: [
        { id: "vito", label: "Vito", capacity: 8 },
        { id: "ducato", label: "Ducato", capacity: 14 },
      ],
      services: [
        row({ service_id: "first", operational_time: "09:00", pickup_label: "Hotel A" }),
        row({ service_id: "second", macro_category: "ESCURSIONE", operational_time: "10:30", pickup_label: "Hotel B", destination_label: "Mortella", destination_zone: "Forio" }),
      ],
    });

    expect(result.proposed_groups).toHaveLength(2);
    expect(new Set(result.proposed_groups.map((group) => group.vehicle_id))).toEqual(new Set(["vito", "ducato"]));
  });

  it("uses vehicle_id as the primary timeline key when labels are duplicated", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      drivers,
      vehicles: [
        { id: "vito-a", label: "VITO EXTRA LONG", capacity: 8 },
        { id: "vito-b", label: "VITO EXTRA LONG", capacity: 8 },
      ],
      services: [
        row({ service_id: "a", operational_time: "09:00", pickup_label: "Hotel A" }),
        row({ service_id: "b", operational_time: "09:00", pickup_label: "Hotel B" }),
      ],
    });

    expect(result.proposed_groups).toHaveLength(2);
    expect(new Set(result.proposed_groups.map((group) => group.vehicle_id))).toEqual(new Set(["vito-a", "vito-b"]));
  });

  it("falls back to vehicle_label with a warning when vehicle_id is missing", () => {
    expect(vehicleResourceKey({ id: null, label: "VITO EXTRA LONG" })).toEqual({
      key: "label:vito extra long",
      warning: "Mezzo \"VITO EXTRA LONG\" senza vehicle_id: validazione esclusivita basata su vehicle_label.",
    });
    expect(vehicleIntervalsOverlap({ start_min: 540, end_min: 570 }, { start_min: 560, end_min: 590 }, 20)).toBe(true);
  });
});

describe("ritiri stradali della stessa partenza", () => {
  const sailing = {
    ferry_company: "Medmar", ferry_departure_time: "08:10", port_departure: "Ischia Porto",
    destination_label: "Ischia Porto", operational_time: "07:20", pickup_zone: "Ischia",
  };
  const felix = row({ ...sailing, service_id: "felix", pickup_label: "Felix" });
  const ferdinando = row({ ...sailing, service_id: "ferdinando", pickup_label: "Re Ferdinando", pax: 4 });
  const run = (services: AutoAssignPreviewServiceRow[], betweenSeconds: number, toPortSeconds: number) => planAutoAssignPreview({
    availability_confirmed: true,
    drivers: [{ id: "driver", name: "Autista", available_from: "06:00", available_to: "09:00" }],
    vehicles: [vehicles[0]],
    services,
    ferryRoadRouting: () => ({ betweenSeconds, toPortSeconds }),
  });

  it("propone Re Ferdinando alle 07:26 e lascia il giro da verificare", () => {
    const plan = run([felix, ferdinando], 65.5, 467.5);
    expect(plan.proposed_groups[0].services.map((service) => service.operational_time)).toEqual(["07:20", "07:26"]);
    expect(plan.proposed_groups[0].warnings).toContain("Giro con più hotel da verificare");
  });

  it("mantiene Augusto alle 07:10 se il percorso rientra nella finestra", () => {
    const carlo = row({ ...sailing, service_id: "carlo", pickup_label: "Carlo Magno", operational_time: "07:00", pax: 4 });
    const augusto = row({ ...sailing, service_id: "augusto", pickup_label: "Augusto", operational_time: "07:10", pax: 3 });
    const plan = run([carlo, augusto], 244.3, 718.7);
    expect(plan.proposed_groups[0].services.map((service) => service.operational_time)).toEqual(["07:00", "07:10"]);
    expect(plan.proposed_groups[0].total_pax).toBe(7);
  });

  it("raggruppa Isola Verde, Felix e Re Ferdinando in un solo giro da 15 posti", () => {
    const plan = planAutoAssignPreview({
      availability_confirmed: true,
      drivers: [{ id: "ilaria", name: "Ilaria", available_from: "07:20", available_to: "18:00" }],
      vehicles: [vehicles[2]],
      services: [
        row({ ...sailing, service_id: "isola-1", pickup_label: "Isola Verde", pax: 5 }),
        ferdinando,
        row({ ...sailing, service_id: "isola-2", pickup_label: "Isola Verde", pax: 4 }),
        felix,
      ],
      ferryRoadRouting: (from, to) => {
        if (from === "isola-1") return { betweenSeconds: to === "felix" ? 120 : 180, toPortSeconds: 480 };
        return from === "felix" && to === "ferdinando" ? { betweenSeconds: 65.5, toPortSeconds: 467.5 } : null;
      },
    });
    expect(plan.proposed_groups).toHaveLength(1);
    const group = plan.proposed_groups[0];
    expect(group.total_pax).toBe(15);
    expect(group.services.map(({ operational_time }) => operational_time)).toEqual(["07:20", "07:20", "07:27", "07:33"]);
    expect(group.explanation.filter((line) => line.startsWith("Ritiri proposti:"))).toEqual([
      "Ritiri proposti: 07:20 Isola Verde, 07:27 Felix, 07:33 Re Ferdinando. Arrivo stimato al porto 07:45",
    ]);
    expect(group.warnings).toContain("Giro con più hotel da verificare");
  });

  it("sposta orari uguali in zone diverse solo nello stesso comune e se il ritiro è flessibile", () => {
    const plan = (sameMunicipality: boolean, nextPickupFixed: boolean) => planAutoAssignPreview({
      availability_confirmed: true,
      drivers: [{ id: "driver", name: "Autista", available_from: "06:00", available_to: "09:00" }],
      vehicles: [vehicles[0]],
      services: [felix, { ...ferdinando, pickup_zone: "Ischia Porto" }],
      ferryRoadRouting: () => ({ betweenSeconds: 65.5, toPortSeconds: 467.5, sameMunicipality, nextPickupFixed }),
    });
    expect(plan(true, false).proposed_groups[0].services.map((service) => service.operational_time)).toEqual(["07:20", "07:26"]);
    expect(plan(false, false).proposed_groups.every((group) => group.services.length === 1)).toBe(true);
    expect(plan(true, true).proposed_groups.every((group) => group.services.length === 1)).toBe(true);
  });

  it("non unisce i ritiri se manca il margine di imbarco", () => {
    const plan = run([felix, ferdinando], 65.5, 1_800);
    expect(plan.proposed_groups.every((group) => group.services.length === 1)).toBe(true);
  });
});

describe("scelta autista con mezzo impegnato", () => {
  it("se il mezzo del primo autista è occupato prova l'autista successivo", () => {
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      vehicles,
      drivers: [
        { id: "alfa", name: "Alfa", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
        { id: "beta", name: "Beta", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
      ],
      locked_assignments: [{ service_id: "locked", driver_id: null, driver_name: null, vehicle_id: "vito", vehicle_label: "Vito" }],
      services: [
        row({ service_id: "locked", operational_time: "09:00", is_locked: true, assignable: false }),
        row({ service_id: "nuovo", operational_time: "09:20", pickup_label: "Altro Hotel", pickup_zone: "Ischia Porto", pax: 2 }),
      ],
    });
    const group = result.proposed_groups.find((entry) => entry.services.some((service) => service.service_id === "nuovo"));
    expect(group?.driver_id).toBe("beta");
  });
});

describe("catena partenza -> arrivo dallo stesso porto", () => {
  const twoDrivers: PlannerDriver[] = [
    { id: "alfa", name: "Alfa", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
    { id: "beta", name: "Beta", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
  ];
  const departure = row({ service_id: "partenza", operational_time: "13:00", pickup_label: "Isola Verde", pickup_zone: "Forio", destination_label: "Casamicciola", destination_zone: "Casamicciola" });
  const arrival = (overrides: Partial<AutoAssignPreviewServiceRow>) => row({
    service_id: "arrivo", macro_category: "ARRIVO", operational_time: "13:30",
    pickup_label: "Casamicciola", pickup_type: "porto", pickup_zone: "Casamicciola",
    destination_label: "Felix", destination_type: "hotel", destination_zone: "Ischia Porto", ...overrides,
  });
  const driverOf = (result: ReturnType<typeof planAutoAssignPreview>, id: string) =>
    result.proposed_groups.find((group) => group.services.some((service) => service.service_id === id))?.driver_id;

  it("l'autista che ha lasciato la partenza al porto prende l'arrivo, anche se un altro ha meno servizi", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [departure, arrival({})] });
    expect(driverOf(result, "partenza")).toBe("alfa");
    expect(driverOf(result, "arrivo")).toBe("alfa");
  });

  it("arrivo da un altro porto: nessuna catena", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [
      departure, arrival({ pickup_label: "Ischia Porto", pickup_zone: "Ischia Porto" }),
    ] });
    expect(driverOf(result, "arrivo")).toBe("beta");
  });

  it("con un solo autista l'arrivo 30 minuti dopo non resta scoperto", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: [twoDrivers[0]], services: [departure, arrival({})] });
    expect(driverOf(result, "arrivo")).toBe("alfa");
    expect(result.unplanned).toHaveLength(0);
  });
});

describe("stesso aliscafo e capienza a bordo", () => {
  const oneDriver: PlannerDriver[] = [{ id: "alfa", name: "Alfa", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] }];
  const arrival = (id: string, time: string, pax = 2) => row({
    service_id: id, macro_category: "ARRIVO", operational_time: time, pax,
    pickup_label: "Casamicciola", pickup_type: "porto", pickup_zone: "Casamicciola",
    destination_label: "Colella", destination_type: "hotel", destination_zone: "Forio",
  });

  it("due arrivi dallo stesso porto alla stessa ora vanno insieme", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: oneDriver, services: [arrival("a1", "13:30"), arrival("a2", "13:30")] });
    expect(result.unplanned).toHaveLength(0);
    expect(result.proposed_groups).toHaveLength(1);
    expect(result.proposed_groups[0].services.map((service) => service.service_id).sort()).toEqual(["a1", "a2"]);
  });

  it("la capienza conta solo chi è ancora a bordo, non i clienti di ore prima", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: oneDriver, services: [
      arrival("mattina", "09:00", 6), arrival("pomeriggio", "13:30", 6),
    ] });
    expect(result.unplanned).toHaveLength(0);
  });

  it("insieme alla stessa ora oltre la capienza: il secondo non sale", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: oneDriver, services: [arrival("a1", "13:30", 6), arrival("a2", "13:30", 4)] });
    const together = result.proposed_groups.some((group) => group.services.length === 2);
    expect(together).toBe(false);
  });
});

describe("ondate di Mario: stesso aliscafo diviso per lato dell'isola", () => {
  const twoDrivers: PlannerDriver[] = [
    { id: "alfa", name: "Alfa", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
    { id: "beta", name: "Beta", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
  ];
  const snav = (id: string, hotel: string, zone: string, time = "13:30") => row({
    service_id: id, macro_category: "ARRIVO", operational_time: time, pax: 2,
    pickup_label: "Casamicciola", pickup_type: "porto", pickup_zone: "Casamicciola",
    destination_label: hotel, destination_type: "hotel", destination_zone: zone,
  });
  const driverOf = (result: ReturnType<typeof planAutoAssignPreview>, id: string) =>
    result.proposed_groups.find((group) => group.services.some((service) => service.service_id === id))?.driver_id;

  it("Forio e Ischia dello stesso aliscafo vanno a due autisti", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [
      snav("colella", "Colella", "Forio"), snav("cristallo", "Cristallo", "Ischia Porto"),
    ] });
    expect(driverOf(result, "colella")).not.toBe(driverOf(result, "cristallo"));
    expect(result.unplanned).toHaveLength(0);
  });

  it("due hotel di Forio dello stesso aliscafo vanno insieme", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [
      snav("colella", "Colella", "Forio"), snav("villa", "La Villa", "Forio", "13:35"),
    ] });
    expect(driverOf(result, "colella")).toBe(driverOf(result, "villa"));
  });

  it("un hotel di Casamicciola può stare con Forio", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [
      snav("colella", "Colella", "Forio"), snav("casa", "Hotel Casamicciola", "Casamicciola"),
    ] });
    expect(driverOf(result, "colella")).toBe(driverOf(result, "casa"));
  });
});

describe("pausa lunga e continuità di zona", () => {
  const twoDrivers: PlannerDriver[] = [
    { id: "alfa", name: "Alfa", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
    { id: "beta", name: "Beta", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
  ];
  const departure = (id: string, time: string, hotel: string, zone: string, port = "Ischia Porto") => row({
    service_id: id, operational_time: time, pickup_label: hotel, pickup_zone: zone,
    destination_label: port, destination_zone: port,
  });
  const driverOf = (result: ReturnType<typeof planAutoAssignPreview>, id: string) =>
    result.proposed_groups.find((group) => group.services.some((service) => service.service_id === id))?.driver_id;

  it("dopo più di un'ora di pausa, sull'altro lato dell'isola, il servizio va a un autista libero", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [
      departure("mattina", "07:00", "Cristallo", "Ischia Porto"),
      departure("dopo", "09:30", "Colella", "Forio"),
    ] });
    expect(driverOf(result, "mattina")).not.toBe(driverOf(result, "dopo"));
  });

  it("nuovo giro allo stesso lato dell'isola: lo prende chi ci ha appena lavorato", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: twoDrivers, services: [
      departure("ischia", "07:00", "Cristallo", "Ischia Porto"),
      departure("forio", "07:00", "Colella", "Forio", "Casamicciola"),
      departure("forio2", "08:30", "La Villa", "Forio", "Casamicciola"),
    ] });
    expect(driverOf(result, "forio2")).toBe(driverOf(result, "forio"));
  });
});

describe("regola 4: precedenza coincidenze col continente", () => {
  const drivers3: PlannerDriver[] = [
    { id: "alfa", name: "Alfa", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
    { id: "zeta", name: "Zeta", continent_priority: true, vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
  ];
  const arrival = (id: string, time: string, continent: boolean) => row({
    service_id: id, macro_category: "ARRIVO", operational_time: time, continent_leg: continent,
    pickup_label: "Ischia Porto", pickup_type: "porto", pickup_zone: "Ischia Porto",
    destination_label: "Felix", destination_type: "hotel", destination_zone: "Ischia Porto",
  });
  const driverOf = (result: ReturnType<typeof planAutoAssignPreview>, id: string) =>
    result.proposed_groups.find((group) => group.services.some((service) => service.service_id === id))?.driver_id;

  it("l'arrivo dalla stazione va all'autista con precedenza, anche se un altro è già al porto", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: drivers3, services: [
      arrival("normale", "13:40", false), arrival("stazione", "13:40", true),
    ] });
    expect(driverOf(result, "stazione")).toBe("zeta");
  });

  it("i servizi normali non vanno per forza a lui", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: drivers3, services: [arrival("normale", "13:40", false)] });
    expect(driverOf(result, "normale")).toBe("alfa");
  });

  it("se l'autista con precedenza non è in turno, la coincidenza va agli altri", () => {
    const offDuty = [drivers3[0], { ...drivers3[1], available_from: "15:00", available_to: "21:00" }];
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: offDuty, services: [arrival("stazione", "13:40", true)] });
    expect(driverOf(result, "stazione")).toBe("alfa");
  });
});

describe("ondata di partenze con più hotel", () => {
  it("più clienti dello stesso hotel contano come un solo ritiro (4 Isola Verde + Felix)", () => {
    const sailing = { ferry_company: "Medmar", ferry_departure_time: "08:10", port_departure: "Ischia Porto", destination_label: "Ischia Porto", destination_zone: "Ischia Porto", operational_time: "07:20", pickup_zone: "Ischia Porto" };
    const plan = planAutoAssignPreview({
      availability_confirmed: true,
      drivers: [{ id: "ilaria", name: "Ilaria", available_from: "07:20", available_to: "18:00" }],
      vehicles: [vehicles[2]],
      services: [
        row({ ...sailing, service_id: "iv-1", pickup_label: "Isola Verde", pax: 2 }),
        row({ ...sailing, service_id: "iv-2", pickup_label: "Isola Verde", pax: 4 }),
        row({ ...sailing, service_id: "iv-3", pickup_label: "Isola Verde", pax: 1 }),
        row({ ...sailing, service_id: "felix", pickup_label: "Felix", pax: 2 }),
      ],
      ferryRoadRouting: (from, to) => (from.startsWith("iv") && to === "felix" ? { betweenSeconds: 120, toPortSeconds: 480 } : null),
    });
    expect(plan.proposed_groups).toHaveLength(1);
    expect(plan.proposed_groups[0].total_pax).toBe(9);
  });
});

describe("regola 5: gruppi grandi divisi su più mezzi (proposta)", () => {
  const threeDrivers: PlannerDriver[] = [
    { id: "a", name: "Andy", vehicle_slots: [{ vehicleId: "ducato", from: null, to: null }] },
    { id: "b", name: "Bruno", vehicle_slots: [{ vehicleId: "bus25", from: null, to: null }] },
    { id: "c", name: "Carla", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
  ];
  const group = (pax: number) => row({ service_id: "gruppo", macro_category: "ARRIVO", operational_time: "12:30", pax, capacity_required: pax,
    pickup_label: "Ischia Porto", pickup_type: "porto", pickup_zone: "Ischia Porto", destination_label: "Cristallo", destination_type: "hotel", destination_zone: "Ischia Porto" });

  it("44 persone: proposta su più mezzi, dal più grande, senza autista unico", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: threeDrivers, services: [group(44)] });
    const entry = result.unplanned.find((item) => item.service_id === "gruppo");
    expect(entry?.split?.map((part) => [part.driver_name, part.pax])).toEqual([["Bruno", 25], ["Andy", 14], ["Carla", 5]]);
    expect(result.proposed_groups).toHaveLength(0);
  });

  it("i mezzi del gruppo diviso non prendono altri servizi alla stessa ora", () => {
    const other = row({ service_id: "altro", macro_category: "ARRIVO", operational_time: "12:40", pax: 2,
      pickup_label: "Casamicciola", pickup_type: "porto", pickup_zone: "Casamicciola", destination_label: "Colella", destination_type: "hotel", destination_zone: "Forio" });
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: threeDrivers, services: [group(44), other] });
    expect(result.proposed_groups.some((g) => g.services.some((s) => s.service_id === "altro"))).toBe(false);
  });

  it("se i mezzi liberi non bastano non propone divisioni", () => {
    const result = planAutoAssignPreview({ availability_confirmed: true, vehicles, drivers: threeDrivers, services: [group(60)] });
    expect(result.unplanned.find((item) => item.service_id === "gruppo")?.split).toBeUndefined();
  });
});

describe("regola 5: divisione come Mario", () => {
  const fleet: PlannerVehicle[] = [
    { id: "v404", label: "MERCEDES 0404", capacity: 40 },
    { id: "iveco", label: "26 IVECO", capacity: 26 },
    { id: "navarra", label: "25 NAVARRA", capacity: 25 },
    { id: "maxi", label: "DUCATO MAXI", capacity: 14 },
    { id: "vito", label: "VITO LONG", capacity: 8 },
  ];
  const crew: PlannerDriver[] = fleet.map((vehicle, index) => ({ id: `d${index}`, name: vehicle.label, vehicle_slots: [{ vehicleId: vehicle.id, from: null, to: null }] }));
  const split = (pax: number) => planAutoAssignPreview({ availability_confirmed: true, vehicles: fleet, drivers: crew, services: [row({
    service_id: "g", macro_category: "ARRIVO", operational_time: "10:00", pax, capacity_required: pax,
    pickup_label: "Ischia Porto", pickup_type: "porto", pickup_zone: "Ischia Porto", destination_label: "Villa Svizzera", destination_type: "hotel", destination_zone: "Lacco Ameno",
  })] }).unplanned[0]?.split?.map((part) => [part.vehicle_label, part.pax]);

  it("44 persone: 25 + 14 + 8, senza il 404", () => {
    expect(split(44)).toEqual([["25 NAVARRA", 25], ["DUCATO MAXI", 14], ["VITO LONG", 5]]);
  });
  it("48 persone: 26 + 14 + 8", () => {
    expect(split(48)).toEqual([["26 IVECO", 26], ["DUCATO MAXI", 14], ["VITO LONG", 8]]);
  });
  it("27 persone senza il 404 libero: due mezzi", () => {
    const noBig = planAutoAssignPreview({ availability_confirmed: true, vehicles: fleet.slice(1), drivers: crew.slice(1), services: [row({
      service_id: "g", macro_category: "ARRIVO", operational_time: "12:00", pax: 27, capacity_required: 27,
      pickup_label: "Ischia Porto", pickup_type: "porto", pickup_zone: "Ischia Porto", destination_label: "San Lorenzo", destination_type: "hotel", destination_zone: "Ischia Porto",
    })] }).unplanned[0]?.split;
    expect(noBig?.length).toBe(2);
  });
  it("il 404 solo se senza non basta", () => {
    expect(split(80)?.map(([label]) => label)).toContain("MERCEDES 0404");
  });
});

describe("stessa nave: prima i gruppi grandi", () => {
  it("Villa Svizzera 32 alle 05:15 prende il 404 anche se Regina alle 05:30 è più piccola", () => {
    const sailing = { ferry_company: "Medmar", ferry_departure_time: "06:25", port_departure: "Ischia Porto", destination_label: "Ischia Porto", destination_zone: "Ischia Porto" };
    const result = planAutoAssignPreview({
      availability_confirmed: true,
      vehicles: [{ id: "v404", label: "MERCEDES 0404", capacity: 40 }, { id: "vito", label: "VITO", capacity: 8 }],
      drivers: [
        { id: "giuseppe", name: "Giuseppe", vehicle_slots: [{ vehicleId: "v404", from: null, to: null }] },
        { id: "zabatta", name: "Zabatta", vehicle_slots: [{ vehicleId: "vito", from: null, to: null }] },
      ],
      services: [
        row({ ...sailing, service_id: "svizzera", operational_time: "05:15", pickup_label: "Villa Svizzera", pickup_zone: "Lacco Ameno", pax: 32 }),
        row({ ...sailing, service_id: "regina", operational_time: "05:30", pickup_label: "Regina Palace", pickup_zone: "Ischia Porto", pax: 4 }),
        row({ ...sailing, service_id: "regina-2", operational_time: "05:30", pickup_label: "Regina Palace", pickup_zone: "Ischia Porto", pax: 2 }),
      ],
    });
    const driverOf = (id: string) => result.proposed_groups.find((g) => g.services.some((s) => s.service_id === id))?.driver_id;
    expect(driverOf("svizzera")).toBe("giuseppe");
    expect(driverOf("regina")).toBe("zabatta");
  });
});
