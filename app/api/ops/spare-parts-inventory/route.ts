import { NextRequest, NextResponse } from "next/server";
import { deriveSparePartStatus } from "@/lib/spare-part-status";
import type { SupabaseClient } from "@supabase/supabase-js";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { inventorySparePartSchema, inventorySparePartUpdateSchema } from "@/lib/server/fleet-schemas";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator", "supervisor"]);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");

  let query = auth.admin
    .from("inventory_spare_parts")
    .select("id, vehicle_id, part_name, part_code, supplier, ordered_from, ordered_by_name, order_date, unit_cost, quantity_on_hand, quantity_ordered, status, notes, updated_at")
    .eq("tenant_id", auth.membership.tenant_id)
    .order("updated_at", { ascending: false })
    .limit(300);

  if (status && ["available", "ordered", "out_of_stock"].includes(status)) query = query.eq("status", status);

  const [{ data: records, error }, { data: vehicles, error: vehiclesError }] = await Promise.all([
    query,
    auth.admin.from("vehicles").select("id, label, plate").eq("tenant_id", auth.membership.tenant_id).order("label"),
  ]);

  if (error || vehiclesError) {
    return NextResponse.json({ error: error?.message ?? vehiclesError?.message ?? "Errore caricamento inventario ricambi." }, { status: 500 });
  }

  const vehicleMap = new Map((vehicles ?? []).map((vehicle) => [vehicle.id, vehicle]));
  const enriched = (records ?? []).map((record) => ({
    ...record,
    vehicle: record.vehicle_id ? vehicleMap.get(record.vehicle_id) ?? null : null,
  }));

  return NextResponse.json({ ok: true, records: enriched, vehicles: vehicles ?? [] });
}

async function vehicleOfTenant(admin: SupabaseClient, tenantId: string, vehicleId: string | null | undefined) {
  if (!vehicleId) return true;
  const { data } = await admin.from("vehicles").select("id").eq("tenant_id", tenantId).eq("id", vehicleId).maybeSingle();
  return Boolean(data);
}

export async function POST(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator", "supervisor"]);
  if (auth instanceof NextResponse) return auth;
  const tenantId = auth.membership.tenant_id;

  const body = await request.json().catch(() => null) as
    | { action: "create"; data: unknown }
    | { action: "update"; data: unknown }
    | { action: "receive"; id: string }
    | { action: "delete"; id: string }
    | null;

  if (!body?.action) return NextResponse.json({ error: "action richiesto." }, { status: 400 });

  if (body.action === "delete") {
    if (!body.id) return NextResponse.json({ error: "id richiesto." }, { status: 400 });
    const { error } = await auth.admin.from("inventory_spare_parts").delete().eq("tenant_id", tenantId).eq("id", body.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  // "Arrivato": i pezzi ordinati passano in magazzino.
  if (body.action === "receive") {
    if (!body.id) return NextResponse.json({ error: "id richiesto." }, { status: 400 });
    const { data: row } = await auth.admin.from("inventory_spare_parts")
      .select("id, quantity_on_hand, quantity_ordered").eq("tenant_id", tenantId).eq("id", body.id).maybeSingle();
    if (!row) return NextResponse.json({ error: "Ricambio non trovato." }, { status: 404 });
    if (row.quantity_ordered <= 0) return NextResponse.json({ error: "Nessun pezzo in ordine." }, { status: 409 });
    const onHand = row.quantity_on_hand + row.quantity_ordered;
    const { error } = await auth.admin.from("inventory_spare_parts")
      .update({ quantity_on_hand: onHand, quantity_ordered: 0, status: deriveSparePartStatus(onHand, 0), updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId).eq("id", row.id).eq("quantity_ordered", row.quantity_ordered);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "update") {
    const parsed = inventorySparePartUpdateSchema.safeParse(body.data);
    if (!parsed.success) return NextResponse.json({ error: "Dati non validi." }, { status: 400 });
    const { id, ...rest } = parsed.data;
    if (!(await vehicleOfTenant(auth.admin as unknown as SupabaseClient, tenantId, rest.vehicle_id))) return NextResponse.json({ error: "Mezzo non valido." }, { status: 400 });
    const { error } = await auth.admin
      .from("inventory_spare_parts")
      .update({ ...rest, status: deriveSparePartStatus(rest.quantity_on_hand, rest.quantity_ordered), updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId)
      .eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  const parsed = inventorySparePartSchema.safeParse(body.data);
  if (!parsed.success) return NextResponse.json({ error: "Dati non validi." }, { status: 400 });
  if (!(await vehicleOfTenant(auth.admin as unknown as SupabaseClient, tenantId, parsed.data.vehicle_id))) return NextResponse.json({ error: "Mezzo non valido." }, { status: 400 });
  const { error } = await auth.admin.from("inventory_spare_parts").insert({
    tenant_id: tenantId,
    ...parsed.data,
    // Lo stato non si sceglie: segue le quantità (vedi lib/spare-part-status.ts).
    status: deriveSparePartStatus(parsed.data.quantity_on_hand, parsed.data.quantity_ordered),
    created_by: auth.user.id,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
