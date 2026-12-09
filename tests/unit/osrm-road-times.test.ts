import { describe, expect, it, vi } from "vitest";
import { fetchRoadTimes, portCoordinates } from "@/lib/server/osrm-road-times";

describe("fetchRoadTimes", () => {
  it("converte la tabella OSRM (secondi) in minuti, porto in posizione 0", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      code: "Ok",
      durations: [[0, 720, 960], [700, 0, 420], [950, 410, 0]],
    }), { status: 200 }));
    const times = await fetchRoadTimes("Porto Ischia", [
      { id: "svizzera", lat: 40.75, lng: 13.88 }, { id: "lavilla", lat: 40.74, lng: 13.86 },
    ], fetcher as unknown as typeof fetch);
    expect(times.fromPort).toEqual({ svizzera: 12, lavilla: 16 });
    expect(times.between.svizzera.lavilla).toBe(7);
    const url = (fetcher.mock.calls[0] as unknown as [string])[0];
    expect(url).toContain("router.project-osrm.org/table/v1/driving/13.943600,40.746300;13.880000,40.750000;13.860000,40.740000");
  });
  it("scarta coordinate assenti o nulle e segnala errori OSRM", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: "NoRoute" }), { status: 200 }));
    await expect(fetchRoadTimes("Ischia", [{ id: "x", lat: 40.7, lng: 13.9 }], fetcher as unknown as typeof fetch)).rejects.toThrow();
    expect(await fetchRoadTimes("Ischia", [{ id: "x", lat: 0, lng: 0 }], fetcher as unknown as typeof fetch)).toEqual({ fromPort: {}, between: {} });
  });
  it("approdo dal nome del porto", () => {
    expect(portCoordinates("Casamicciola Terme").lat).toBe(40.7487);
    expect(portCoordinates("Porto Ischia").lng).toBe(13.9436);
  });
});
