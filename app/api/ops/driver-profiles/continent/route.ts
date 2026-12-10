/**
 * Precedenza "coincidenze col continente" per autista (colonna driver_profiles.continent_priority,
 * migrazione 0321). GET: id degli autisti con la casella attiva. PATCH: { driver_id, value }.
 * Se la migrazione non è applicata: GET risponde migration_missing, PATCH 409.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";

export const runtime = "nodejs";

const isMissingColumn = (message: string) => /continent_priority/i.test(message) && /(column|schema)/i.test(message);

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator", "supervisor"]);
  if (auth instanceof NextResponse) return auth;
  const { data, error } = await auth.admin
    .from("driver_profiles")
    .select("id")
    .eq("tenant_id", auth.membership.tenant_id)
    .eq("continent_priority", true);
  if (error) {
    if (isMissingColumn(error.message)) return NextResponse.json({ ids: [], migration_missing: true });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ids: (data ?? []).map((row: { id: string }) => row.id) });
}

export async function PATCH(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator"]);
  if (auth instanceof NextResponse) return auth;
  const parsed = z.object({ driver_id: z.string().uuid(), value: z.boolean() }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Dati non validi." }, { status: 400 });
  const { error } = await auth.admin
    .from("driver_profiles")
    .update({ continent_priority: parsed.data.value } as never)
    .eq("tenant_id", auth.membership.tenant_id)
    .eq("id", parsed.data.driver_id);
  if (error) {
    if (isMissingColumn(error.message)) return NextResponse.json({ error: "Applica prima la migrazione 0321." }, { status: 409 });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
