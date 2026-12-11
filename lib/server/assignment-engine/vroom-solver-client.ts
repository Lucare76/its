/**
 * Chiamata al solutore Python (api/vroom_solve.py) sullo stesso deploy.
 * Nelle anteprime protette da Vercel passa avanti il cookie dell'utente
 * (o il bypass, se configurato). In locale serve VROOM_SOLVER_URL.
 */
import type { NextRequest } from "next/server";
import { vroomAccessKey, type VroomProblem, type VroomSolution } from "@/lib/vroom-input";

export function makeVroomSolver(request: NextRequest, secret: string) {
  const solverUrl = process.env.VROOM_SOLVER_URL || `${request.nextUrl.origin}/api/vroom_solve`;
  return async (problem: VroomProblem): Promise<VroomSolution> => {
    const headers: Record<string, string> = { "Content-Type": "application/json", "x-vroom-key": await vroomAccessKey(secret) };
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
}
