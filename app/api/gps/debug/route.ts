/**
 * GET /api/gps/debug
 * Endpoint temporaneo di debug: restituisce il JSON grezzo di Kinesis
 * (primo elemento) per identificare i nomi dei campi reali.
 * Solo admin. Da rimuovere dopo il debug.
 */
import { NextRequest, NextResponse } from "next/server";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { fetchRadiusAllPositionsWithRaw } from "@/lib/server/radius-adapter";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const { normalized, raw_json } = await fetchRadiusAllPositionsWithRaw();
    // Kinesis mette i mezzi in "devices"; prima si prendeva il primo array
    // trovato (driver_groups, spesso vuoto) e il dettaglio risultava null.
    const record = (raw_json ?? {}) as Record<string, unknown>;
    const rawArray = Array.isArray(raw_json)
      ? raw_json
      : Array.isArray(record.devices)
        ? record.devices
        : Object.values(record).find((value) => Array.isArray(value) && value.length > 0) ?? [];
    const items = rawArray as Array<Record<string, unknown>>;
    const allKeys = [...new Set(items.flatMap((item) => (item && typeof item === "object" ? Object.keys(item) : [])))].sort();
    // Campi che potrebbero contenere i km (contachilometri / distanza), con un valore d'esempio.
    const kmLike = /odo|km|mile|dist|meter|metre|chilom/i;
    const kmFields = Object.fromEntries(
      allKeys.filter((key) => kmLike.test(key)).map((key) => [key, items.find((item) => item?.[key] != null)?.[key] ?? null]),
    );
    return NextResponse.json({
      ok: true,
      raw_first_item: items[0] ?? null,
      raw_item_keys: allKeys,
      km_like_fields: kmFields,
      raw_top_level_keys: Object.keys(record),
      normalized_first: normalized[0] ?? null,
      total: normalized.length
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Errore" },
      { status: 502 }
    );
  }
}
