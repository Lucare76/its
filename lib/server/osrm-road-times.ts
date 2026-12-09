/**
 * Tempi su strada con OSRM pubblico (OpenStreetMap, gratuito, senza account).
 * Una sola richiesta "table" per arrivo: porto + hotel (pochi punti). Il
 * server demo ha un uso consentito leggero: niente ripetizioni a raffica, e se
 * non risponde lo smistamento usa le zone.
 */
import type { RoadTimes } from "@/lib/collective-dispatch";

export const OSRM_TABLE_URL = "https://router.project-osrm.org/table/v1/driving";
export const MAX_POINTS = 40;

/** Approdi (coordinate approssimate del molo, OSRM le aggancia alla strada). */
const PORTS: Array<{ match: RegExp; lat: number; lng: number }> = [
  { match: /casamicciola/i, lat: 40.7487, lng: 13.9066 },
  { match: /forio/i, lat: 40.7387, lng: 13.8588 },
  { match: /lacco/i, lat: 40.7529, lng: 13.8857 },
  { match: /.*/, lat: 40.7463, lng: 13.9436 }, // Ischia Porto
];

export function portCoordinates(port: string) {
  return PORTS.find((p) => p.match.test(port)) ?? PORTS[PORTS.length - 1];
}

export type RoadPoint = { id: string; lat: number; lng: number };

export async function fetchRoadTimes(port: string, points: RoadPoint[], fetcher: typeof fetch = fetch): Promise<RoadTimes> {
  const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) > 1 && Math.abs(p.lng) > 1).slice(0, MAX_POINTS);
  if (valid.length === 0) return { fromPort: {}, between: {} };
  const origin = portCoordinates(port);
  const coords = [origin, ...valid].map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetcher(`${OSRM_TABLE_URL}/${coords}?annotations=duration`, {
      signal: controller.signal, headers: { "User-Agent": "ischia-transfer-gestionale (smistamento)" },
    });
    if (!res.ok) throw new Error(`OSRM ${res.status}`);
    const json = await res.json() as { code?: string; durations?: Array<Array<number | null>> };
    if (json.code !== "Ok" || !Array.isArray(json.durations)) throw new Error(`OSRM ${json.code ?? "risposta non valida"}`);
    const minutes = (value: number | null | undefined) => (typeof value === "number" ? Math.round((value / 60) * 10) / 10 : null);
    const fromPort: RoadTimes["fromPort"] = {};
    const between: RoadTimes["between"] = {};
    valid.forEach((point, i) => {
      const t = minutes(json.durations![0]?.[i + 1]);
      if (t != null) fromPort[point.id] = t;
      between[point.id] = {};
      valid.forEach((other, j) => {
        if (i === j) return;
        const d = minutes(json.durations![i + 1]?.[j + 1]);
        if (d != null) between[point.id][other.id] = d;
      });
    });
    return { fromPort, between };
  } finally {
    clearTimeout(timer);
  }
}
