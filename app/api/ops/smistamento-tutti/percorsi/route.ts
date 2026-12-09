/**
 * Tempi su strada per lo smistamento di un arrivo (OSRM, gratuito).
 * POST { port, points: [{ id, lat, lng }] } -> { fromPort, between } in minuti.
 * Se OSRM non risponde: 502, e la pagina usa le zone.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { MAX_POINTS, fetchRoadTimes } from "@/lib/server/osrm-road-times";

export const runtime = "nodejs";

const schema = z.object({
  port: z.string().max(120),
  points: z.array(z.object({ id: z.string().min(1).max(200), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })).min(1).max(MAX_POINTS),
});

export async function POST(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator", "supervisor"]);
  if (auth instanceof NextResponse) return auth;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Punti non validi." }, { status: 400 });
  try {
    const times = await fetchRoadTimes(parsed.data.port, parsed.data.points);
    return NextResponse.json({ ok: true, ...times });
  } catch {
    return NextResponse.json({ error: "Percorsi stradali non disponibili: uso le zone." }, { status: 502 });
  }
}
