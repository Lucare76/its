import { describe, expect, it } from "vitest";
import { buildDeparturePortLookup, type FerryScheduleRow } from "@/lib/ferry-schedule-port";

const row = (company: string, port: string, time: string, extra: Partial<FerryScheduleRow> = {}): FerryScheduleRow => ({
  company, departure_port: port, departure_time: `${time}:00`, direction: "ischia_to_mainland",
  days_of_week: null, valid_from: null, valid_to: null, ...extra,
});

describe("porto d'imbarco dagli orari ufficiali", () => {
  const rows = [
    row("medmar", "ischia_porto", "10:35"),
    row("medmar", "casamicciola", "10:10"),
    row("snav", "casamicciola", "09:45"),
    row("caremar", "ischia_porto", "14:00"),
    row("caremar", "casamicciola", "14:00"),
    row("snav", "casamicciola", "12:50", { days_of_week: [5, 6, 0], valid_from: "2026-06-01", valid_to: "2026-09-28" }),
    row("medmar", "napoli_beverello", "08:40", { direction: "mainland_to_ischia" }),
  ];
  const lookup = buildDeparturePortLookup(rows, "2026-10-18");

  it("corsa unica: porto certo", () => {
    expect(lookup("Medmar", "10:35")).toBe("Ischia Porto");
    expect(lookup("Medmar", "10:10")).toBe("Casamicciola");
    expect(lookup("SNAV", "09:45")).toBe("Casamicciola");
  });
  it("stessa ora da due porti: non decide", () => {
    expect(lookup("Caremar", "14:00")).toBeNull();
  });
  it("corsa fuori periodo o inesistente: non decide", () => {
    expect(lookup("SNAV", "12:50")).toBeNull();
    expect(lookup("Medmar", "11:11")).toBeNull();
    expect(lookup("Medmar", "08:40")).toBeNull();
  });
});
