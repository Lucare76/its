import { describe, expect, it } from "vitest";
import {
  addDuration, describeAlertDays, parseAlertDaysInput,
  companyAlertKey, companyAlertStage, companyAlertSubject, companyDocStatus, planCompanyDocumentAlerts,
  type CompanyDocCandidate,
} from "@/lib/company-documents";

const doc = (id: string, expiryDate: string | null): CompanyDocCandidate => ({
  id, tenantId: "t1", docType: "durc", title: "DURC", expiryDate,
});

describe("companyAlertStage", () => {
  it("rispetta 20, 7 e giorno stesso", () => {
    expect(companyAlertStage(21)).toBeNull();
    expect(companyAlertStage(20)).toBe("d20");
    expect(companyAlertStage(8)).toBe("d20");
    expect(companyAlertStage(7)).toBe("d7");
    expect(companyAlertStage(1)).toBe("d7");
    expect(companyAlertStage(0)).toBe("d0");
    expect(companyAlertStage(-7)).toBe("d0");
    expect(companyAlertStage(-8)).toBeNull();
  });
});

describe("planCompanyDocumentAlerts", () => {
  const today = "2026-12-04";

  it("manda ogni fase una sola volta", () => {
    const docs = [doc("a", "2026-12-24")];
    expect(planCompanyDocumentAlerts(docs, today, new Set()).map((a) => a.stage)).toEqual(["d20"]);
    const sent = new Set([companyAlertKey("a", "2026-12-24", "d20")]);
    expect(planCompanyDocumentAlerts(docs, today, sent)).toEqual([]);
    expect(planCompanyDocumentAlerts(docs, "2026-12-17", sent).map((a) => a.stage)).toEqual(["d7"]);
    expect(planCompanyDocumentAlerts(docs, "2026-12-24", sent).map((a) => a.stage)).toEqual(["d0"]);
  });

  it("documento inserito tardi: solo la fase corrente", () => {
    expect(planCompanyDocumentAlerts([doc("b", "2026-12-09")], today, new Set()).map((a) => a.stage)).toEqual(["d7"]);
  });

  it("rinnovo con nuova scadenza: gli avvisi ripartono", () => {
    const sent = new Set([companyAlertKey("a", "2026-12-24", "d20")]);
    expect(planCompanyDocumentAlerts([doc("a", "2026-12-20")], today, sent).map((a) => a.stage)).toEqual(["d20"]);
  });

  it("ignora senza scadenza o scaduti da tempo", () => {
    expect(planCompanyDocumentAlerts([doc("c", null), doc("d", "2026-11-01")], today, new Set())).toEqual([]);
  });

  it("oggetto email leggibile", () => {
    const [alert] = planCompanyDocumentAlerts([doc("e", "2026-12-04")], today, new Set());
    expect(companyAlertSubject(alert)).toBe("DURC: scade oggi");
  });

  it("identifica il mezzo nella scadenza della licenza", () => {
    const [alert] = planCompanyDocumentAlerts([{ ...doc("lic", "2026-12-24"), docType: "licenza", title: "Licenza NCC", vehicleId: "v1", vehicleLabel: "Ford Galaxy (CV412YR)" }], today, new Set());
    expect(companyAlertSubject(alert)).toBe("Licenza NCC · Ford Galaxy (CV412YR): scade tra 20 giorni");
  });
});

describe("companyDocStatus", () => {
  it("classifica", () => {
    expect(companyDocStatus(null, "2026-12-04")).toBe("none");
    expect(companyDocStatus("2026-12-03", "2026-12-04")).toBe("expired");
    expect(companyDocStatus("2026-12-10", "2026-12-04")).toBe("critical");
    expect(companyDocStatus("2026-12-20", "2026-12-04")).toBe("warning");
    expect(companyDocStatus("2027-02-01", "2026-12-04")).toBe("ok");
  });
});

describe("avvisi personalizzati", () => {
  it("soglie a scelta: parte la soglia corrente", () => {
    const days = [60, 30, 10];
    expect(companyAlertStage(61, days)).toBeNull();
    expect(companyAlertStage(45, days)).toBe("d60");
    expect(companyAlertStage(30, days)).toBe("d30");
    expect(companyAlertStage(3, days)).toBe("d10");
    expect(companyAlertStage(0, days)).toBe("d10");
    expect(companyAlertStage(-1, days)).toBeNull(); // niente giorno stesso se non scelto
  });
  it("con giorno stesso incluso avvisa anche dopo la scadenza", () => {
    expect(companyAlertStage(-3, [15, 0])).toBe("d0");
  });
  it("il piano usa le soglie del documento", () => {
    const planned = planCompanyDocumentAlerts(
      [{ id: "x", tenantId: "t1", docType: "ren", title: "REN", expiryDate: "2027-01-20", alertDays: [60, 30] }],
      "2026-12-04", new Set(),
    );
    expect(planned.map((a) => a.stage)).toEqual(["d60"]);
  });
  it("legge e descrive i giorni scritti dall'utente", () => {
    expect(parseAlertDaysInput("30, 60 10")).toEqual([60, 30, 10]);
    expect(parseAlertDaysInput("0")).toEqual([0]);
    expect(parseAlertDaysInput("abc")).toBeNull();
    expect(parseAlertDaysInput("400")).toBeNull();
    expect(parseAlertDaysInput("1,2,3,4,5,6,7")).toBeNull();
    expect(describeAlertDays(null)).toBe("20 gg, 7 gg, giorno stesso");
  });
});

describe("addDuration", () => {
  it("giorni, mesi e anni", () => {
    expect(addDuration("2026-12-04", 120, "days")).toBe("2027-04-03");
    expect(addDuration("2026-01-31", 1, "months")).toBe("2026-02-28");
    expect(addDuration("2026-08-31", 6, "months")).toBe("2027-02-28");
    expect(addDuration("2024-02-29", 1, "years")).toBe("2025-02-28");
    expect(addDuration("2026-12-04", 0, "days")).toBeNull();
    expect(addDuration("", 5, "days")).toBeNull();
  });
});
