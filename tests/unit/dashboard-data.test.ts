import { describe, expect, it } from "vitest";
import { computeDashboardData } from "@/lib/server/dashboard-data";

/**
 * Sprint Performance 14B — KPI parity + date edge case tests for
 * lib/server/dashboard-data.ts, the server-side replacement for the
 * Dashboard's legacy useTenantOperationalData() full-history computation.
 *
 * Every formula reused here (buildOperationalInstances,
 * getServicePdfOperationalMeta, isInboxPdfReviewOpen/isInboxPdfTestNoise,
 * needsInboxReview, isUndeliveredReminder) is imported UNCHANGED from its
 * original module — these tests verify the bounded-query + aggregation
 * wiring around them, not the formulas themselves (those already have their
 * own dedicated test suites).
 */

type Row = Record<string, unknown>;

function splitTopLevel(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Legge un campo come PostgREST, incluse le path JSON: "a->b" (JSON) e "a->b->>c" (testo). */
function readField(row: Row, field: string): unknown {
  const parts = field.split(/(->>|->)/);
  let value: unknown = row[parts[0]!];
  for (let i = 1; i < parts.length; i += 2) {
    const op = parts[i];
    const key = parts[i + 1]!;
    value = value && typeof value === "object" && !Array.isArray(value) ? (value as Row)[key] : undefined;
    if (value === undefined || value === null) return null;
    if (op === "->>") value = typeof value === "object" ? JSON.stringify(value) : String(value);
  }
  return value ?? null;
}

function parseSimpleClause(clause: string): { field: string; op: string; value: string } | null {
  const match = clause.match(/^([a-zA-Z_][a-zA-Z0-9_>\-]*)\.(gte|lte|eq|is|in|not\.in)\.(.*)$/);
  if (!match) return null;
  const [, field, op, value] = match;
  return { field, op, value };
}

function evalSimpleClause(row: Row, clause: { field: string; op: string; value: string }): boolean {
  const rowValue = readField(row, clause.field);
  if (clause.op === "is" && clause.value === "null") return rowValue === null || rowValue === undefined;
  if (rowValue === null || rowValue === undefined) return false;
  const rv = String(rowValue);
  if (clause.op === "gte") return rv >= clause.value;
  if (clause.op === "lte") return rv <= clause.value;
  if (clause.op === "eq") return rv === clause.value;
  const list = clause.value.replace(/^\(|\)$/g, "").split(",");
  if (clause.op === "in") return list.includes(rv);
  if (clause.op === "not.in") return !list.includes(rv);
  return false;
}

function evalOrFilter(row: Row, filterStr: string): boolean {
  return splitTopLevel(filterStr).some((clause) => {
    const andMatch = clause.match(/^and\((.*)\)$/);
    if (andMatch) {
      return splitTopLevel(andMatch[1]).every((sub) => {
        const parsed = parseSimpleClause(sub);
        return parsed ? evalSimpleClause(row, parsed) : false;
      });
    }
    const parsed = parseSimpleClause(clause);
    return parsed ? evalSimpleClause(row, parsed) : false;
  });
}

function selectBuilder(rows: Row[], opts?: { count?: "exact"; head?: boolean }) {
  let filtered = [...rows];
  const orderCriteria: Array<{ field: string; ascending: boolean }> = [];
  let limitN: number | null = null;
  const applyOrder = () => {
    if (orderCriteria.length === 0) return;
    filtered = [...filtered].sort((a, b) => {
      for (const { field, ascending } of orderCriteria) {
        const left = String(a[field] ?? "");
        const right = String(b[field] ?? "");
        if (left === right) continue;
        const cmp = left < right ? -1 : 1;
        return ascending ? cmp : -cmp;
      }
      return 0;
    });
  };
  const builder = {
    eq(field: string, value: unknown) {
      filtered = filtered.filter((r) => String(r[field] ?? "") === String(value));
      return builder;
    },
    in(field: string, values: unknown[]) {
      const set = new Set(values.map(String));
      filtered = filtered.filter((r) => set.has(String(r[field])));
      return builder;
    },
    not(field: string, op: string, value: unknown) {
      if (op === "is" && value === null) filtered = filtered.filter((r) => readField(r, field) !== null);
      return builder;
    },
    is(field: string, value: unknown) {
      if (value === null) filtered = filtered.filter((r) => readField(r, field) === null);
      return builder;
    },
    lt(field: string, value: unknown) {
      filtered = filtered.filter((r) => r[field] !== null && r[field] !== undefined && String(r[field]) < String(value));
      return builder;
    },
    or(filterStr: string) {
      filtered = filtered.filter((r) => evalOrFilter(r, filterStr));
      return builder;
    },
    order(field: string, options?: { ascending?: boolean }) {
      orderCriteria.push({ field, ascending: options?.ascending !== false });
      applyOrder();
      return builder;
    },
    limit(n: number) {
      limitN = n;
      return builder;
    },
    then(resolve: (v: { data: Row[]; error: null; count?: number }) => unknown, reject?: (e: unknown) => unknown) {
      const count = filtered.length;
      const data = opts?.head ? [] : limitN !== null ? filtered.slice(0, limitN) : filtered;
      const result: { data: Row[]; error: null; count?: number } = { data, error: null };
      if (opts?.count === "exact") result.count = count;
      return Promise.resolve(result).then(resolve, reject);
    }
  };
  return builder;
}

function createFakeAdmin(seed: Partial<Record<string, Row[]>> = {}) {
  const tables: Record<string, Row[]> = { services: [], hotels: [], assignments: [], inbound_emails: [], ...seed };
  const admin = {
    from(table: string) {
      return { select: (_cols?: string, opts?: { count?: "exact"; head?: boolean }) => selectBuilder(tables[table] ?? [], opts) };
    }
  } as any;
  return { admin, tables };
}

const TENANT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function service(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenant_id: TENANT_A,
    date: "2026-08-16",
    time: "10:00",
    direction: "arrival",
    status: "new",
    is_draft: false,
    vessel: "Alilauro",
    pax: 2,
    customer_name: `Cliente ${id}`,
    notes: "",
    ...overrides
  };
}

describe("computeDashboardData — window bounding", () => {
  it("1. empty tenant: everything is zero/empty", async () => {
    const { admin } = createFakeAdmin();
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices).toEqual([]);
    expect(result.hotels).toEqual([]);
    expect(result.assignments).toEqual([]);
    expect(result.todayPdfNeedsAttentionCount).toBe(0);
    expect(result.inboxPdfNeedsReviewCount).toBe(0);
    expect(result.inboxToReviewCount).toBe(0);
    expect(result.undeliveredReminderCount).toBe(0);
    expect(result.undeliveredReminderSample).toEqual([]);
  });

  it("2. a service matching only via date is included; one entirely outside range is excluded (never fetchAllServices)", async () => {
    const { admin } = createFakeAdmin({
      services: [
        service("in-range", { date: "2026-08-17" }),
        service("historical", { date: "2020-01-01" })
      ]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices.map((s: any) => s.id)).toEqual(["in-range"]);
  });

  it("3. a service matching only via arrival_date (date itself outside range) is included — safe superset", async () => {
    const { admin } = createFakeAdmin({
      services: [service("arrival-match", { date: "2020-01-01", arrival_date: "2026-08-17" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices.map((s: any) => s.id)).toEqual(["arrival-match"]);
  });

  it("4. a service matching only via departure_date is included", async () => {
    const { admin } = createFakeAdmin({
      services: [service("departure-match", { date: "2020-01-01", departure_date: "2026-08-18" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices.map((s: any) => s.id)).toEqual(["departure-match"]);
  });

  it("5. cancelled and draft services stay in windowServices (buildOperationalInstances excludes them downstream, not this query)", async () => {
    const { admin } = createFakeAdmin({
      services: [
        service("cancelled", { date: "2026-08-16", status: "cancelled" }),
        service("draft", { date: "2026-08-16", is_draft: true })
      ]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices.map((s: any) => s.id).sort()).toEqual(["cancelled", "draft"]);
  });
});

describe("computeDashboardData — PDF review KPI (isPdf fix semantics)", () => {
  it("6. manual service (no PDF markers) today is NOT counted as needing PDF attention", async () => {
    const { admin } = createFakeAdmin({
      services: [service("manual-today", { date: "2026-08-16" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.todayPdfNeedsAttentionCount).toBe(0);
  });

  it("7. agency service (agency_id set, no PDF markers) today is NOT counted as needing PDF attention", async () => {
    const { admin } = createFakeAdmin({
      services: [service("agency-today", { date: "2026-08-16", agency_id: "agency-1" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.todayPdfNeedsAttentionCount).toBe(0);
  });

  it("8. a real PDF service today with low quality IS counted as needing PDF attention", async () => {
    const { admin } = createFakeAdmin({
      services: [service("pdf-today", { date: "2026-08-16", notes: "[source:pdf][parsing_quality:low]" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.todayPdfNeedsAttentionCount).toBe(1);
  });

  it("9. a PDF service OUTSIDE today (e.g. tomorrow within the window) is not counted for today's KPI", async () => {
    const { admin } = createFakeAdmin({
      services: [service("pdf-future", { date: "2026-08-17", notes: "[source:pdf][parsing_quality:low]" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices).toHaveLength(1);
    expect(result.todayPdfNeedsAttentionCount).toBe(0);
  });
});

describe("computeDashboardData — inbox review counts (minimal projection, not full email fetch)", () => {
  it("10. needsInboxReview / isInboxPdfReviewOpen counts match direct evaluation over the fixture", async () => {
    const { admin } = createFakeAdmin({
      inbound_emails: [
        { id: "e1", tenant_id: TENANT_A, subject: "Prenotazione", parsed_json: {} }, // needsInboxReview -> true (default), not pdf review-open
        { id: "e2", tenant_id: TENANT_A, subject: "Conferma", parsed_json: { review_status: "confirmed" } }, // not review
        {
          id: "e3",
          tenant_id: TENANT_A,
          subject: "PDF Import",
          parsed_json: { pdf_import: { import_state: "draft", missing_fields: ["pax"] }, review_status: "needs_review" }
        } // isInboxPdfReviewOpen -> true
      ]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.inboxToReviewCount).toBe(2); // e1 + e3 (e3 has no linked_service_id/draft_service_id -> needsInboxReview default true)
    expect(result.inboxPdfNeedsReviewCount).toBe(1); // only e3
  });

  it("10b. il conteggio fatto dal database coincide con needsInboxReview su tutti i casi", async () => {
    const { needsInboxReview } = await import("@/lib/inbox-review");
    const emails: Row[] = [
      { id: "a", tenant_id: TENANT_A, subject: "", parsed_json: null },
      { id: "b", tenant_id: TENANT_A, subject: "", parsed_json: {} },
      { id: "c", tenant_id: TENANT_A, subject: "", parsed_json: { review_status: "ready_operational" } },
      { id: "d", tenant_id: TENANT_A, subject: "", parsed_json: { review_status: "needs_review", linked_service_id: "svc-1" } },
      { id: "e", tenant_id: TENANT_A, subject: "", parsed_json: { pdf_import: { linked_service_id: "svc-2" } } },
      { id: "f", tenant_id: TENANT_A, subject: "", parsed_json: { draft_service_id: "svc-3" } },
      { id: "g", tenant_id: TENANT_A, subject: "", parsed_json: { review_status: "pending", pdf_import: { import_state: "draft" } } },
      { id: "h", tenant_id: "altro-tenant", subject: "", parsed_json: {} },
    ];
    const { admin } = createFakeAdmin({ inbound_emails: emails });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    const expected = emails.filter((e) => e.tenant_id === TENANT_A && needsInboxReview(e.parsed_json)).length;
    expect(expected).toBe(4); // a, b, f, g
    expect(result.inboxToReviewCount).toBe(expected);
  });

  it("11. e2e test-noise PDF emails are excluded from inbox_pdf_needs_review_count", async () => {
    const { admin } = createFakeAdmin({
      inbound_emails: [
        {
          id: "noise",
          tenant_id: TENANT_A,
          subject: "Draft PDF E2E test",
          parsed_json: { pdf_import: { import_state: "draft", missing_fields: ["pax"] }, review_status: "needs_review" }
        }
      ]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.inboxPdfNeedsReviewCount).toBe(0);
  });
});

describe("computeDashboardData — reminder KPI (disabled: services.reminder_status/sent_at do not exist in this DB)", () => {
  // Post-Sprint-14B bugfix: supabase/migrations/0001_schema.sql declares
  // services.reminder_status/sent_at, but the live services table in this
  // Supabase project genuinely has neither column (verified directly via
  // PostgREST: 42703 "column services.reminder_status does not exist"). The
  // legacy pre-14B client code silently got `undefined` for these fields via
  // a select("*") fetch, so this KPI was always empty in real usage. An
  // explicit-column query (unlike `*`) makes PostgREST reject unknown
  // columns, which broke the endpoint with a 500 — fixed by hardcoding the
  // same already-real empty result instead of querying nonexistent columns.
  it("12. always returns 0/[] regardless of reminder-shaped fixture data (columns don't exist — never queried)", async () => {
    const staleIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { admin } = createFakeAdmin({
      services: [
        service("stale-reminder", { reminder_status: "sent", sent_at: staleIso }),
        service("another-stale", { date: "2020-01-01", reminder_status: "sent", sent_at: staleIso })
      ]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.undeliveredReminderCount).toBe(0);
    expect(result.undeliveredReminderSample).toEqual([]);
  });

  it("13. does not issue any query against reminder_status/sent_at columns", async () => {
    const { admin, tables } = createFakeAdmin({ services: [service("s1")] });
    let sawExplicitReminderSelect = false;
    const originalFrom = admin.from.bind(admin);
    admin.from = (table: string) => {
      const builder = originalFrom(table);
      const originalSelect = builder.select.bind(builder);
      builder.select = (cols?: string, opts?: unknown) => {
        if (table === "services" && typeof cols === "string" && cols.includes("reminder_status")) {
          sawExplicitReminderSelect = true;
        }
        return originalSelect(cols, opts);
      };
      return builder;
    };
    await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(sawExplicitReminderSelect).toBe(false);
    expect(tables.services).toHaveLength(1); // sanity: fixture untouched
  });
});

describe("computeDashboardData — reference data + assignments scoping", () => {
  it("18. assignments are scoped to windowServices ids only, not the whole tenant", async () => {
    const { admin } = createFakeAdmin({
      services: [service("in-window", { date: "2026-08-16" })],
      assignments: [
        { id: "a1", tenant_id: TENANT_A, service_id: "in-window", driver_profile_id: "d1", vehicle_label: "VAN" },
        { id: "a2", tenant_id: TENANT_A, service_id: "not-in-window", driver_profile_id: "d2", vehicle_label: "CAR" }
      ]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.assignments.map((a) => a.service_id)).toEqual(["in-window"]);
  });

  it("19. hotels are returned with minimal columns for the whole tenant (reference data)", async () => {
    const { admin } = createFakeAdmin({
      hotels: [{ id: "h1", tenant_id: TENANT_A, name: "Hotel Test", zone: "Ischia Porto", address: "Via Roma 1", lat: null, lng: null }]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.hotels).toEqual([{ id: "h1", tenant_id: TENANT_A, name: "Hotel Test", zone: "Ischia Porto", address: "Via Roma 1", lat: null, lng: null }]);
  });
});

describe("computeDashboardData — date edge cases", () => {
  it("20. a service with date/arrival_date/departure_date all different still resolves via the OR-superset", async () => {
    const { admin } = createFakeAdmin({
      services: [service("split-dates", { date: "2020-01-01", arrival_date: "2026-08-16", departure_date: "2026-08-20" })]
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices.map((s: any) => s.id)).toEqual(["split-dates"]);
  });

  it("21. today===next48h (degenerate single-day window) still works without crashing", async () => {
    const { admin } = createFakeAdmin({ services: [service("same-day", { date: "2026-08-16" })] });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-16" });
    expect(result.windowServices.map((s: any) => s.id)).toEqual(["same-day"]);
  });

  it("22. ISO date strings are compared lexicographically without timezone conversion (no Europe/Rome regression)", async () => {
    const { admin } = createFakeAdmin({
      services: [service("boundary", { date: "2026-08-18" })] // exactly on next48h boundary
    });
    const result = await computeDashboardData({ admin, tenantId: TENANT_A, today: "2026-08-16", next48h: "2026-08-18" });
    expect(result.windowServices.map((s: any) => s.id)).toEqual(["boundary"]);
  });
});
