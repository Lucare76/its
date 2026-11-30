"use client";

import { useCallback, useState } from "react";
import type { GpsControlRoomEntry } from "@/lib/types";
import { MapLibreControlRoomMap } from "@/components/maplibre-control-room-map";

export function ControlRoomMapShell({ entries, selectedId, onSelect }: {
  entries: GpsControlRoomEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const onFailure = useCallback(() => setFailed(true), []);
  if (failed) {
    return (
      <div className="flex h-[clamp(520px,64vh,700px)] w-full flex-col items-center justify-center gap-3 bg-slate-50 text-center">
        <p className="text-sm font-semibold text-slate-700">La mappa non si è caricata.</p>
        <p className="max-w-sm text-xs text-slate-500">Controlla la connessione. I mezzi restano visibili nell&apos;elenco.</p>
        <button type="button" className="btn-secondary px-4 py-2 text-sm" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>
          Riprova
        </button>
      </div>
    );
  }
  return <MapLibreControlRoomMap key={attempt} entries={entries} selectedId={selectedId} onSelect={onSelect} onFailure={onFailure} />;
}
