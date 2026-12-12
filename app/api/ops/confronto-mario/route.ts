/**
 * Confronto con Mario: lista servizi di Mario (righe già lette dall'Excel nel
 * browser) contro il piano dell'Assegnazione Intelligente della stessa data.
 * Sola lettura: non crea né modifica assegnazioni.
 *
 * GET  ?date=YYYY-MM-DD -> autisti del gestionale e stato del piano.
 * POST { date, rows }   -> confronto.
 */
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { listDriverRegistry } from "@/lib/server/driver-registry";
import { compareWithMario, matchRows, type ComparableService, type MarioRow } from "@/lib/mario-comparison";
import { buildVroomPlan, type VroomPlanResult } from "@/lib/server/assignment-engine/vroom-plan";
import { makeVroomSolver } from "@/lib/server/assignment-engine/vroom-solver-client";

export const runtime = "nodejs";
export const maxDuration = 60;
const ROLES = ["admin", "operator", "supervisor"];

async function loadPlan(db: SupabaseClient, tenantId: string, date: string) {
  const { data: plan, error } = await db.from("assignment_plans")
    .select("id, generated_at, services_count, status").eq("tenant_id", tenantId).eq("plan_date", date).maybeSingle();
  if (error) throw new Error(error.message);
  return plan as { id: string; generated_at: string; services_count: number; status: string } | null;
}

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const date = z.string().date().safeParse(request.nextUrl.searchParams.get("date"));
  if (!date.success) return NextResponse.json({ error: "Data non valida." }, { status: 400 });
  const db = auth.admin as unknown as SupabaseClient;
  try {
    const [plan, registry] = await Promise.all([
      loadPlan(db, auth.membership.tenant_id, date.data),
      listDriverRegistry(auth.admin, auth.membership.tenant_id, { activeOnly: false }),
    ]);
    return NextResponse.json({
      plan,
      drivers: registry.map((driver) => driver.full_name).filter(Boolean).sort((a, b) => a.localeCompare(b, "it")),
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Errore." }, { status: 500 });
  }
}

const rowSchema = z.object({
  rowNumber: z.number().int(),
  driverRaw: z.string().max(200),
  drivers: z.array(z.string().max(120)).max(6),
  time: z.string().max(5).nullable(),
  servTime: z.string().max(5).nullable(),
  pax: z.number().int().nullable(),
  cliente: z.string().max(300),
  da: z.string().max(300),
  a: z.string().max(300),
  imbarco: z.string().max(300),
  serv: z.string().max(300),
  nominativo: z.string().max(500),
  tutti: z.boolean(),
});

export async function POST(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const parsed = z.object({ date: z.string().date(), rows: z.array(rowSchema).max(1000), engine: z.enum(["attuale", "vroom"]).default("attuale") })
    .safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "File non riconosciuto: serve la lista servizi con la colonna autista." }, { status: 400 });
  const { date, rows, engine } = parsed.data;
  const tenantId = auth.membership.tenant_id;
  const db = auth.admin as unknown as SupabaseClient;

  try {
    // Motore VROOM: piano calcolato al momento, solo in memoria (non sostituisce quello salvato).
    let vroom: VroomPlanResult | null = null;
    let plan: Awaited<ReturnType<typeof loadPlan>>;
    if (engine === "vroom") {
      const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!secret) return NextResponse.json({ error: "Configurazione server incompleta." }, { status: 500 });
      vroom = await buildVroomPlan(db, { tenantId, date, solve: makeVroomSolver(request, secret) });
      plan = { id: "vroom", generated_at: new Date().toISOString(), services_count: vroom.services_count, status: "vroom" };
    } else {
      plan = await loadPlan(db, tenantId, date);
      if (!plan) return NextResponse.json({ need_plan: true });
    }
    const [servicesRes, hotelsRes, itemsRes] = await Promise.all([
      db.from("services").select("id, time, pax, customer_name, hotel_id, direction, notes, status")
        .eq("tenant_id", tenantId).eq("date", date).neq("status", "cancelled").neq("is_draft", true).limit(3000),
      db.from("hotels").select("id, name").eq("tenant_id", tenantId),
      vroom
        ? Promise.resolve({ data: vroomItems(vroom), error: null })
        : db.from("assignment_plan_items").select("service_id, proposed_driver_name, proposed_vehicle_label, status, reason")
          .eq("tenant_id", tenantId).eq("plan_id", plan.id).limit(5000),
    ]);
    const error = servicesRes.error ?? hotelsRes.error ?? itemsRes.error;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const hotelName = new Map(((hotelsRes.data ?? []) as Array<{ id: string; name: string }>).map((h) => [h.id, h.name]));
    const services: ComparableService[] = ((servicesRes.data ?? []) as Array<{ id: string; time: string | null; pax: number | null; customer_name: string | null; hotel_id: string | null; direction: string | null; notes: string | null }>)
      .map((s) => ({ id: s.id, time: s.time?.slice(0, 5) ?? null, pax: s.pax, customer_name: s.customer_name, hotel_name: s.hotel_id ? hotelName.get(s.hotel_id) ?? null : null, direction: s.direction, notes: s.notes }));
    const items = (itemsRes.data ?? []) as Array<{ service_id: string; proposed_driver_name: string | null; proposed_vehicle_label: string | null; status: string; reason: { summary?: unknown } | null }>;

    const marioRows = rows as MarioRow[];
    const matches = matchRows(marioRows.filter((row) => !row.tutti), services);
    const splitDrivers = (item: (typeof items)[number]) => {
      const split = (item.reason as { details?: { split?: Array<{ driver_name?: string }> } } | null)?.details?.split;
      return Array.isArray(split) ? split.map((part) => part.driver_name).filter((name): name is string => Boolean(name)) : undefined;
    };
    const coverageByService = new Map(vroom?.assignments.map((item) => [item.service_id, item.coverage] as const));
    const partialByService = new Map([...coverageByService].filter(([, coverage]) => coverage.covered < coverage.requested));
    const result = compareWithMario(marioRows, matches, items.map((item) => ({
      serviceId: item.service_id, driver: item.proposed_driver_name, drivers: splitDrivers(item),
      coverage: coverageByService.get(item.service_id),
    })));
    const byId = new Map(services.map((s) => [s.id, s]));
    const matchedIds = new Set(matches.values());
    // Esito del piano per i servizi confrontati: spiega i "non assegnato".
    const itemById = new Map(items.map((item) => [item.service_id, item]));
    const planStatus: Record<string, number> = {};
    const reasons: Record<string, number> = {};
    for (const id of matchedIds) {
      const item = itemById.get(id);
      const key = partialByService.has(id) ? "copertura_parziale" : !item ? "assente" : splitDrivers(item)?.length ? "gruppo_diviso" : item.proposed_driver_name ? item.status : `${item.status}_senza_autista`;
      planStatus[key] = (planStatus[key] ?? 0) + 1;
      if (item && !item.proposed_driver_name && !splitDrivers(item)?.length) {
        const summary = Array.isArray(item.reason?.summary) ? String(item.reason?.summary[0] ?? "") : "";
        // Raggruppa i motivi togliendo orari e nomi dei TUTTI.
        const why = summary.replace(/TUTTI [^;.]*/i, "TUTTI").replace(/\d{1,2}:\d{2}/g, "hh:mm").trim() || "motivo non indicato";
        reasons[why] = (reasons[why] ?? 0) + 1;
      }
    }
    return NextResponse.json({
      plan,
      result: {
        ...result,
        lines: result.lines.map((line) => ({
          ...line,
          service: line.serviceId ? byId.get(line.serviceId) ?? null : null,
          planVehicle: line.serviceId ? itemById.get(line.serviceId)?.proposed_vehicle_label ?? null : null,
        })),
      },
      // Servizi del piano che non sono nella lista di Mario: servono per vedere la giornata completa di ogni autista.
      extra_plan: services
        .filter((service) => !matchedIds.has(service.id) && itemById.get(service.id)?.proposed_driver_name)
        .map((service) => ({
          ...service,
          driver: itemById.get(service.id)!.proposed_driver_name,
          vehicle: itemById.get(service.id)!.proposed_vehicle_label,
          partialCoverage: partialByService.get(service.id),
        })),
      partial_services: [...partialByService].map(([id, coverage]) => ({ id, service: byId.get(id) ?? null, coverage })),
      plan_status: planStatus,
      plan_reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 8),
      services_total: services.length,
      services_unmatched: services.filter((s) => !matchedIds.has(s.id)).length,
      engine,
      vroom: vroom ? { matrix_source: vroom.matrix_source, duration_ms: vroom.duration_ms, vehicles_count: vroom.vehicles_count } : null,
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Errore." }, { status: 500 });
  }
}

/** Piano VROOM nella stessa forma degli item salvati, per riusare il confronto. */
function vroomItems(vroom: VroomPlanResult) {
  const skipped = new Set(vroom.skipped);
  return [
    ...vroom.assignments.map((a) => ({
      service_id: a.service_id,
      proposed_driver_name: a.driver_name,
      proposed_vehicle_label: a.vehicle_label,
      status: "vroom",
      reason: { summary: ["VROOM"], details: a.parts ? { split: a.parts } : {} },
    })),
    ...vroom.unassigned.map((id) => ({
      service_id: id, proposed_driver_name: null, proposed_vehicle_label: null, status: "unresolved",
      reason: { summary: ["VROOM: nessun mezzo compatibile con orari e posti"] },
    })),
    ...[...skipped].map((id) => ({
      service_id: id, proposed_driver_name: null, proposed_vehicle_label: null, status: "unresolved",
      reason: { summary: ["VROOM: manca luogo con coordinate, orario o pax"] },
    })),
    ...vroom.blocked.map((entry) => ({
      service_id: entry.service_id, proposed_driver_name: null, proposed_vehicle_label: null,
      status: entry.reason.includes("TUTTI") ? "manual" : "unresolved",
      reason: { summary: [entry.reason] },
    })),
  ];
}
