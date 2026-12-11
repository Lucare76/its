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
import { vroomAccessKey, type VroomProblem, type VroomSolution } from "@/lib/vroom-input";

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

  const solverUrl = process.env.VROOM_SOLVER_URL || `${request.nextUrl.origin}/api/vroom_solve`;
  const key = await vroomAccessKey(secret);
  const solve = async (problem: VroomProblem): Promise<VroomSolution> => {
    const headers: Record<string, string> = { "Content-Type": "application/json", "x-vroom-key": key };
    // Anteprime protette da Vercel: passa avanti il cookie dell'utente o il bypass, se c'è.
    const cookie = request.headers.get("cookie");
    if (cookie) headers.cookie = cookie;
    if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers["x-vercel-protection-bypass"] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    let response: Response;
    try {
      response = await fetch(solverUrl, { method: "POST", headers, body: JSON.stringify(problem), cache: "no-store", signal: AbortSignal.timeout(50_000) });
    } catch (error) {
      throw new Error(`Motore VROOM non raggiungibile (${error instanceof Error ? error.message : "errore"}).`);
    }
    const text = await response.text();
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* risposta non JSON */ }
    if (!response.ok || !body || typeof body !== "object" || !("routes" in body)) {
      const message = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : `HTTP ${response.status}`;
      throw new Error(response.status === 404
        ? "Motore VROOM non trovato: gira solo sul deploy Vercel (anteprima o produzione)."
        : `Motore VROOM: ${message}`);
    }
    return body as VroomSolution;
  };

  try {
    const result = await buildVroomPlan(auth.admin as unknown as SupabaseClient, { tenantId: auth.membership.tenant_id, date: date.data, solve });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Errore motore VROOM." }, { status: 502 });
  }
}
