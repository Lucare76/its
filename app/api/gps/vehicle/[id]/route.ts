/**
 * GET /api/gps/vehicle/:id
 *
 * Posizione live di un singolo veicolo Radius, con dati PMS se mappato.
 * :id = radius_vehicle_id
 *
 * Protetto: solo admin / operator.
 */

import { NextRequest, NextResponse } from "next/server";
import { buildGpsVehicleMatcher } from "@/lib/server/gps-vehicle-match";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { fetchRadiusVehiclePosition } from "@/lib/server/radius-adapter";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authorizePricingRequest(request, ["admin", "operator", "supervisor"]);
  if (auth instanceof NextResponse) return auth;
  const tenantId = auth.membership.tenant_id;

  if (!process.env.RADIUS_REFRESH_TOKEN) {
    return NextResponse.json(
      { ok: false, error: "GPS Radius non configurato (RADIUS_REFRESH_TOKEN mancante)." },
      { status: 503 }
    );
  }

  const { id: vehicleId } = await params;
  if (!vehicleId) {
    return NextResponse.json({ ok: false, error: "ID veicolo mancante." }, { status: 400 });
  }

  try {
    const position = await fetchRadiusVehiclePosition(vehicleId);
    if (!position) {
      return NextResponse.json({ ok: false, error: "Veicolo non trovato su Radius." }, { status: 404 });
    }
    // Mezzo del gestionale: per id Radius o per targa
    const { data: tenantVehicles } = await auth.admin
      .from("vehicles")
      .select("id, label, plate, active, radius_vehicle_id")
      .eq("tenant_id", tenantId);
    type Row = { id: string; label: string; plate: string | null; active: boolean | null; radius_vehicle_id: string | null };
    const pmsVehicle = buildGpsVehicleMatcher((tenantVehicles ?? []) as Row[])(position);
    return NextResponse.json({
      ok: true,
      position,
      pms_vehicle_id: pmsVehicle?.id ?? null,
      pms_label: pmsVehicle?.label ?? null
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Errore Radius API." },
      { status: 502 }
    );
  }
}
