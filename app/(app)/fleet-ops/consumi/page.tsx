"use client";

import { useCallback, useEffect, useState } from "react";
import { getToken } from "@/lib/supabase/client";

type Vehicle = { id: string; label: string; plate: string | null; consumption_min_l_per_100km: number | null; consumption_max_l_per_100km: number | null };
type Estimate = {
  id: string; fuel_date: string; distance_km: number; liters_per_100km: number; anomaly: boolean;
  previous_km_at_fuel: number; km_at_fuel: number; liters: number; cost: number | null; unit_cost: number | null; driver_name: string | null;
};
const decimal = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });

export default function ConsumptionPage() {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [selected, setSelected] = useState<Vehicle | null>(null);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [min, setMin] = useState(""); const [max, setMax] = useState("");
  const [message, setMessage] = useState("");
  const fetchData = useCallback(async (id?: string) => {
    const token = await getToken(); if (!token) return;
    const response = await fetch(`/api/ops/vehicle-consumption${id ? `?vehicle_id=${encodeURIComponent(id)}` : ""}`,
      { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return setMessage(data.error ?? "Dati non disponibili.");
    if (!id) setVehicles(data.vehicles);
    else {
      setSelected(data.vehicle); setEstimates(data.estimates);
      setMin(String(data.vehicle.consumption_min_l_per_100km ?? "")); setMax(String(data.vehicle.consumption_max_l_per_100km ?? ""));
    }
  }, []);
  useEffect(() => { void Promise.resolve().then(() => fetchData()); }, [fetchData]);
  useEffect(() => { if (selectedId) void Promise.resolve().then(() => fetchData(selectedId)); }, [fetchData, selectedId]);
  async function save() {
    const token = await getToken(); if (!token) return;
    const response = await fetch("/api/ops/vehicle-consumption", { method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ vehicle_id: selectedId, min: min ? Number(min.replace(",", ".")) : null,
        max: max ? Number(max.replace(",", ".")) : null }) });
    const data = await response.json(); setMessage(response.ok ? "Intervallo aggiornato." : data.error ?? "Salvataggio fallito.");
    if (response.ok) void fetchData(selectedId);
  }
  return <main className="mx-auto max-w-6xl space-y-5 p-5">
    <a href="/fleet-ops/fuel" className="text-sm text-blue-700 underline">← Rifornimenti</a>
    <h1 className="text-2xl font-bold">Intervalli di consumo per mezzo</h1>
    <p className="text-sm text-slate-600">Stima da due rifornimenti consecutivi con chilometraggio. È indicativa: un pieno parziale può alterarla.</p>
    <select className="input-saas w-full max-w-3xl" value={selectedId} onChange={e => setSelectedId(e.target.value)}><option value="">Seleziona mezzo</option>
      {vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.label} {vehicle.plate}</option>)}
    </select>
    {selected && <section className="rounded-xl border bg-white p-4 space-y-3">
      <h2 className="font-semibold">{selected.label} · {selected.plate}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label>Minimo L/100 km<input type="number" step="0.01" min="0" className="input-saas block" value={min} onChange={e => setMin(e.target.value)} /></label>
        <label>Massimo L/100 km<input type="number" step="0.01" min="0" className="input-saas block" value={max} onChange={e => setMax(e.target.value)} /></label>
        <button className="btn-primary" onClick={() => void save()}>Salva intervallo</button>
      </div>
    </section>}
    {message && <p role="status" className="text-sm text-amber-800">{message}</p>}
    {selected && <section className="rounded-xl border bg-white p-4">
      <h2 className="font-semibold">Stime dai rifornimenti</h2>
      <p className="mt-1 text-sm text-slate-600">Ogni riga usa i litri del rifornimento finale e i km percorsi dal rifornimento precedente.</p>
      {estimates.length > 0 && <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="border-b text-slate-600"><tr>
            <th className="pb-2 pr-3 font-medium">Data</th><th className="pb-2 pr-3 font-medium">Km da / a</th>
            <th className="pb-2 pr-3 font-medium">Percorso</th><th className="pb-2 pr-3 font-medium">Litri</th>
            <th className="pb-2 pr-3 font-medium">Consumo</th><th className="pb-2 pr-3 font-medium">Costo</th>
            <th className="pb-2 pr-3 font-medium">€/L</th><th className="pb-2 font-medium">Autista</th>
          </tr></thead>
          <tbody>{estimates.map(row => <tr key={row.id} className={`border-b last:border-0 ${row.anomaly ? "bg-rose-50 text-rose-800" : ""}`}>
            <td className="py-3 pr-3 whitespace-nowrap">{row.fuel_date}</td>
            <td className="py-3 pr-3 whitespace-nowrap">{row.previous_km_at_fuel.toLocaleString("it-IT")} → {row.km_at_fuel.toLocaleString("it-IT")}</td>
            <td className="py-3 pr-3 whitespace-nowrap">{row.distance_km.toLocaleString("it-IT")} km</td>
            <td className="py-3 pr-3 whitespace-nowrap">{decimal.format(row.liters)} L</td>
            <td className="py-3 pr-3 whitespace-nowrap font-medium">{decimal.format(row.liters_per_100km)} L/100 km {row.anomaly ? "· fuori intervallo" : ""}</td>
            <td className="py-3 pr-3 whitespace-nowrap">{row.cost == null ? "—" : money.format(row.cost)}</td>
            <td className="py-3 pr-3 whitespace-nowrap">{row.unit_cost == null ? "—" : money.format(row.unit_cost)}</td>
            <td className="py-3">{row.driver_name || "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {!estimates.length && <p className="mt-2 text-sm text-slate-500">Servono almeno due rifornimenti approvati con km e litri.</p>}
    </section>}
  </main>;
}
