/**
 * Motore VROOM (prova accanto al motore attuale). Sola lettura.
 *
 * GET ?date=YYYY-MM-DD -> giri proposti da VROOM per quella giornata.
 * Il calcolo vero lo fa la funzione Python /api/vroom_solve sullo stesso
 * deploy: funziona su Vercel (anteprima e produzione), non con `pnpm dev`
 * a meno di impostare VROOM_SOLVER_URL.
 */
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { buildVroomPlan } from "@/lib/server/assignment-engine/vroom-plan";
import { makeVroomSolver } from "@/lib/server/assignment-engine/vroom-solver-client";

export const runtime = "nodejs";
export const maxDuration = 60;
const ROLES = ["admin", "operator", "supervisor"];

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const date = z.string().date().safeParse(request.nextUrl.searchParams.get("date"));
  if (!date.success) return NextResponse.json({ error: "Data non valida." }, { status: 400 });
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return NextResponse.json({ error: "Configurazione server incompleta." }, { status: 500 });
  try {
    const result = await buildVroomPlan(auth.admin as unknown as SupabaseClient, {
      tenantId: auth.membership.tenant_id, date: date.data, solve: makeVroomSolver(request, secret),
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Errore motore VROOM." }, { status: 502 });
  }
}
