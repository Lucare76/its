import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ops/confronto-mario/route";

const { authorize, buildPlan } = vi.hoisted(() => ({ authorize: vi.fn(), buildPlan: vi.fn() }));
vi.mock("@/lib/server/pricing-auth", () => ({ authorizePricingRequest: authorize }));
vi.mock("@/lib/server/assignment-engine/vroom-plan", () => ({ buildVroomPlan: buildPlan }));
vi.mock("@/lib/server/assignment-engine/vroom-solver-client", () => ({ makeVroomSolver: vi.fn() }));
vi.mock("@/lib/server/driver-registry", () => ({ listDriverRegistry: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("POST /api/ops/confronto-mario con VROOM", () => {
  it("espone la copertura parziale senza classificarla come assegnazione completa", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-only");
    const coverage = { requested: 55, covered: 25 };
    const service = { id: "gruppo", time: "07:00:00", pax: 55, customer_name: "Gruppo di prova", hotel_id: null, direction: "departure", notes: null };
    const serviceQuery = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [service], error: null }),
    };
    const from = vi.fn((table: string) => {
      if (table === "services") return serviceQuery;
      if (table === "hotels") return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
      throw new Error(`Lettura non prevista: ${table}`);
    });
    authorize.mockResolvedValue({ membership: { tenant_id: "prova" }, admin: { from } });
    buildPlan.mockResolvedValue({
      assignments: [{ service_id: "gruppo", driver_name: "Uno", vehicle_label: "Bus Uno", parts: null, coverage }],
      unassigned: [], blocked: [], skipped: [], services_count: 1, vehicles_count: 1, matrix_source: "estimated", duration_ms: 20,
    });
    const response = await POST(new NextRequest("https://its.example/api/ops/confronto-mario", {
      method: "POST",
      body: JSON.stringify({
        date: "2026-10-18", engine: "vroom",
        rows: [{
          rowNumber: 1, driverRaw: "Uno", drivers: ["Uno"], time: "07:00", servTime: null,
          pax: 55, cliente: "", da: "", a: "", imbarco: "", serv: "", nominativo: "Gruppo di prova", tutti: false,
        }],
      }),
    }));
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.plan_status).toEqual({ copertura_parziale: 1 });
    expect(json.result).toMatchObject({
      comparable: 1, sameDriver: 0, sameGiro: 0,
      lines: [{ serviceId: "gruppo", planDriver: "Uno", partialCoverage: coverage }],
    });
    expect(json.partial_services).toMatchObject([{ id: "gruppo", coverage }]);
    expect(from.mock.calls).toEqual([["services"], ["hotels"]]);
  });
});
