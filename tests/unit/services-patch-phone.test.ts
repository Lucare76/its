import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * PATCH /api/ops/services/[id] con solo { phone }:
 *  - aggiorna il telefono e azzera phone_e164 (va ricalcolato dal nuovo numero);
 *  - copia il numero sulle gambe collegate (andata/ritorno) senza telefono o con
 *    lo stesso numero di prima; non tocca una gamba con un numero diverso.
 */

const mocks = vi.hoisted(() => ({ authorizePricingRequest: vi.fn() }));
vi.mock("@/lib/server/pricing-auth", () => ({ authorizePricingRequest: mocks.authorizePricingRequest }));
vi.mock("@/lib/server/ops-audit", () => ({ auditLog: vi.fn(), auditLogAwaited: vi.fn() }));

import { PATCH } from "@/app/api/ops/services/[id]/route";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ARR = "11111111-1111-4111-8111-111111111111";
const DEP = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;

function makeDb(rows: Row[]) {
  const table = new Map(rows.map((r) => [r.id as string, { ...r }]));
  const updates: Array<{ id: string; patch: Row }> = [];
  function builder(name: string) {
    const filters: Array<[string, unknown]> = [];
    let patch: Row | null = null;
    const match = () => (name === "services" ? Array.from(table.values()) : []).filter((r) => filters.every(([k, v]) => r[k] === v));
    const b: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "in", "neq", "or", "ilike", "gte", "lte"]) b[m] = () => b;
    b.eq = (k: string, v: unknown) => { filters.push([k, v]); return b; };
    b.update = (p: Row) => { patch = p; return b; };
    b.insert = () => b;
    b.maybeSingle = async () => ({ data: match()[0] ?? null, error: null });
    b.single = async () => ({ data: match()[0] ?? null, error: null });
    b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      if (patch) {
        for (const r of match()) { Object.assign(r, patch); updates.push({ id: r.id as string, patch }); }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      }
      return Promise.resolve({ data: match(), error: null }).then(resolve, reject);
    };
    return b;
  }
  return { admin: { from: (name: string) => builder(name) }, table, updates };
}

function service(id: string, extra: Row): Row {
  return { id, tenant_id: TENANT, date: "2026-12-10", direction: "arrival", booking_service_kind: "transfer_port_hotel", customer_name: "Rossi", ...extra };
}

async function patchPhone(db: ReturnType<typeof makeDb>, phone: string) {
  mocks.authorizePricingRequest.mockResolvedValue({ admin: db.admin, user: { id: "u1", email: "a@b.it" }, membership: { tenant_id: TENANT, role: "admin" } });
  return PATCH(
    new NextRequest(`http://localhost/api/ops/services/${ARR}`, { method: "PATCH", body: JSON.stringify({ phone }) }),
    { params: Promise.resolve({ id: ARR }) }
  );
}

describe("PATCH servizio: telefono", () => {
  beforeEach(() => mocks.authorizePricingRequest.mockReset());

  it("salva il numero, azzera phone_e164 e lo copia sul ritorno senza telefono", async () => {
    const db = makeDb([
      service(ARR, { phone: null, phone_e164: "+390000", linked_service_id: DEP }),
      service(DEP, { direction: "departure", phone: null, phone_e164: null }),
    ]);
    const res = await patchPhone(db, "333 1234567");
    expect(res.status).toBe(200);
    expect(db.table.get(ARR)).toMatchObject({ phone: "333 1234567", phone_e164: null });
    expect(db.table.get(DEP)).toMatchObject({ phone: "333 1234567" });
  });

  it("trova anche la gamba che punta a questa (collegamento al contrario)", async () => {
    const db = makeDb([
      service(ARR, { phone: "", linked_service_id: null }),
      service(DEP, { direction: "departure", phone: "", linked_service_id: ARR }),
    ]);
    await patchPhone(db, "3339999999");
    expect(db.table.get(DEP)?.phone).toBe("3339999999");
  });

  it("non sovrascrive un numero diverso già presente sull'altra gamba", async () => {
    const db = makeDb([
      service(ARR, { phone: null, linked_service_id: DEP }),
      service(DEP, { direction: "departure", phone: "3471111111" }),
    ]);
    await patchPhone(db, "3332222222");
    expect(db.table.get(DEP)?.phone).toBe("3471111111");
  });
});
