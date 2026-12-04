import { describe, expect, it } from "vitest";
import {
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
