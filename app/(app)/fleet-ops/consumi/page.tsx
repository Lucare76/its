"use client";

import { useCallback, useEffect, useState } from "react";
import { getToken } from "@/lib/supabase/client";

type Vehicle = { id: string; label: string; plate: string | null; consumption_min_l_per_100km: number | null; consumption_max_l_per_100km: number | null };
type Estimate = {
  id: string; fuel_date: string; distance_km: number; liters_per_100km: number | null; calculation_available: boolean; calculation_error: string | null; anomaly: boolean; anomaly_reason: string | null;
  previous_km_at_fuel: number; km_at_fuel: number; liters: number; cost: number | null; unit_cost: number | null; driver_name: string | null;
  approval_status: "pending" | "approved" | "rejected"; invoice_supplier: string | null;
};
const decimal = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
function kmPerLiter(litersPer100Km: number | null) {
  return litersPer100Km != null && litersPer100Km > 0 ? 100 / litersPer100Km : null;
}
function formatKmPerLiter(litersPer100Km: number | null) {
  const value = kmPerLiter(litersPer100Km);
  return value == null ? "—" : decimal.format(value) + " km/L";
}
function formatDate(value: string) {
  const parts = value.slice(0, 10).split("-");
  return parts.length === 3 ? parts[2] + "/" + parts[1] + "/" + parts[0] : value;
}

export default function ConsumptionPage() {
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [selected, setSelected] = useState<Vehicle | null>(null);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [selectedFuel, setSelectedFuel] = useState<Estimate | null>(null);
  const [min, setMin] = useState(""); const [max, setMax] = useState("");
  const [message, setMessage] = useState("");
  const fetchData = useCallback(async (id?: string) => {
    const token = await getToken(); if (!token) return;
    const url = id ? "/api/ops/vehicle-consumption?vehicle_id=" + encodeURIComponent(id) : "/api/ops/vehicle-consumption";
    const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return setMessage(data.error ?? "Dati non disponibili.");
    if (!id) setVehicles(data.vehicles);
    else {
      setSelected(data.vehicle); setEstimates(data.estimates); setSelectedFuel(null);
      setMin(String(data.vehicle.consumption_min_l_per_100km ?? "")); setMax(String(data.vehicle.consumption_max_l_per_100km ?? ""));
    }
  }, []);
  useEffect(() => { void Promise.resolve().then(() => fetchData()); }, [fetchData]);
  useEffect(() => { if (selectedId) void Promise.resolve().then(() => fetchData(selectedId)); }, [fetchData, selectedId]);
  async function save() {
    const token = await getToken(); if (!token) return;
    const response = await fetch("/api/ops/vehicle-consumption", { method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ vehicle_id: selectedId, min: min ? Number(min.replace(",", ".")) : null,
        max: max ? Number(max.replace(",", ".")) : null }) });
    const data = await response.json(); setMessage(response.ok ? "Intervallo aggiornato." : data.error ?? "Salvataggio fallito.");
    if (response.ok) void fetchData(selectedId);
  }
  return <main className="mx-auto max-w-6xl space-y-5 p-5">
    <a href="/fleet-ops/fuel" className="text-sm text-blue-700 underline">← Rifornimenti</a>
    <h1 className="text-2xl font-bold">Intervalli di consumo per mezzo</h1>
    <p className="text-sm text-slate-600">Sono inclusi anche i rifornimenti con carta UTA in attesa di approvazione. Quelli con chilometraggio incoerente restano visibili e vengono segnalati.</p>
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
      <p className="mt-1 text-sm text-slate-600">Clicca una riga per selezionare il singolo rifornimento. I valori anomali sono evidenziati e spiegati.</p>
      {estimates.length > 0 && <>
        <div className="mt-3 space-y-2 md:hidden">
          {estimates.map(row => <button key={row.id} type="button" onClick={() => setSelectedFuel(row)}
            className={row.anomaly ? "w-full rounded-lg border border-rose-200 bg-rose-50 p-3 text-left text-rose-900" : selectedFuel?.id === row.id ? "w-full rounded-lg border-2 border-blue-500 bg-blue-50 p-3 text-left" : "w-full rounded-lg border border-slate-200 bg-white p-3 text-left"}>
            <div className="flex items-start justify-between gap-3">
              <span className="font-semibold">{formatDate(row.fuel_date)}</span>
              {row.anomaly
                ? <span className="shrink-0 rounded-full bg-rose-100 px-2 py-1 text-xs font-semibold text-rose-800">Anomalia</span>
                : row.approval_status === "pending"
                  ? <span className="shrink-0 rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">Da approvare</span>
                  : <span className="text-xs text-slate-500">Regolare</span>}
            </div>
            <p className="mt-2 text-sm">Km: {row.previous_km_at_fuel.toLocaleString("it-IT")} → {row.km_at_fuel.toLocaleString("it-IT")}</p>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              <div><dt className="text-xs text-slate-500">Litri</dt><dd className="font-medium">{decimal.format(row.liters)} L</dd></div>
              <div><dt className="text-xs text-slate-500">Percorso</dt><dd className="font-medium">{row.calculation_available ? row.distance_km.toLocaleString("it-IT") + " km" : "Non calcolabile"}</dd></div>
              <div><dt className="text-xs text-slate-500">Consumo</dt><dd className="font-medium">{row.liters_per_100km == null ? "Non calcolabile" : decimal.format(row.liters_per_100km) + " L/100 km"}</dd></div>
              <div><dt className="text-xs text-slate-500">Resa</dt><dd className="font-medium">{formatKmPerLiter(row.liters_per_100km)}</dd></div>
              <div><dt className="text-xs text-slate-500">Costo</dt><dd className="font-medium">{row.cost == null ? "—" : money.format(row.cost)}</dd></div>
              <div><dt className="text-xs text-slate-500">Pagamento</dt><dd className="font-medium">{row.invoice_supplier || "—"}</dd></div>
            </dl>
            {row.driver_name && <p className="mt-3 text-xs text-slate-500">Autista: {row.driver_name}</p>}
          </button>)}
        </div>
        <div className="mt-3 hidden overflow-x-auto md:block">
          <table className="w-full min-w-[1050px] text-left text-sm">
            <thead className="border-b text-slate-600"><tr>
              <th className="pb-2 pr-3 font-medium">Data</th><th className="pb-2 pr-3 font-medium">Km da / a</th>
              <th className="pb-2 pr-3 font-medium">Percorso</th><th className="pb-2 pr-3 font-medium">Litri</th>
              <th className="pb-2 pr-3 font-medium">Consumo</th><th className="pb-2 pr-3 font-medium">Resa</th><th className="pb-2 pr-3 font-medium">Costo</th>
              <th className="pb-2 pr-3 font-medium">€/L</th><th className="pb-2 pr-3 font-medium">Pagamento</th>
              <th className="pb-2 pr-3 font-medium">Autista</th><th className="pb-2 font-medium">Stato</th>
            </tr></thead>
            <tbody>{estimates.map(row => <tr key={row.id} onClick={() => setSelectedFuel(row)}
              className={row.anomaly ? "cursor-pointer border-b bg-rose-50 text-rose-900" : selectedFuel?.id === row.id ? "cursor-pointer border-b bg-blue-50 ring-2 ring-inset ring-blue-500" : "cursor-pointer border-b hover:bg-slate-50"}>
              <td className="py-3 pr-3 whitespace-nowrap font-medium">{formatDate(row.fuel_date)}</td>
              <td className="py-3 pr-3 whitespace-nowrap">{row.previous_km_at_fuel.toLocaleString("it-IT")} → {row.km_at_fuel.toLocaleString("it-IT")}</td>
              <td className="py-3 pr-3 whitespace-nowrap">{row.calculation_available ? row.distance_km.toLocaleString("it-IT") + " km" : "—"}</td>
              <td className="py-3 pr-3 whitespace-nowrap">{decimal.format(row.liters)} L</td>
              <td className="py-3 pr-3 whitespace-nowrap font-medium">{row.liters_per_100km == null ? "Non calcolabile" : decimal.format(row.liters_per_100km) + " L/100 km"}</td>
              <td className="py-3 pr-3 whitespace-nowrap font-medium">{formatKmPerLiter(row.liters_per_100km)}</td>
              <td className="py-3 pr-3 whitespace-nowrap">{row.cost == null ? "—" : money.format(row.cost)}</td>
              <td className="py-3 pr-3 whitespace-nowrap">{row.unit_cost == null ? "—" : money.format(row.unit_cost)}</td>
              <td className="py-3 pr-3 whitespace-nowrap">{row.invoice_supplier || "—"}</td>
              <td className="py-3 pr-3">{row.driver_name || "—"}</td>
              <td className="py-3 whitespace-nowrap">{row.anomaly
                ? <span className="rounded-full bg-rose-100 px-2 py-1 text-xs font-semibold text-rose-800">Anomalia</span>
                : row.approval_status === "pending"
                  ? <span className="rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800">Da approvare</span>
                  : <span className="text-slate-500">Regolare</span>}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
      {selectedFuel && <aside className={selectedFuel.anomaly ? "mt-4 rounded-lg border border-rose-200 bg-rose-50 p-4" : "mt-4 rounded-lg border bg-slate-50 p-4"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Rifornimento selezionato · {formatDate(selectedFuel.fuel_date)}</h3>
          {selectedFuel.anomaly && <span className="rounded-full bg-rose-600 px-2 py-1 text-xs font-semibold text-white">Da verificare</span>}
        </div>
        <p className="mt-2 text-sm">Da {selectedFuel.previous_km_at_fuel.toLocaleString("it-IT")} a {selectedFuel.km_at_fuel.toLocaleString("it-IT")} km: {decimal.format(selectedFuel.liters)} L riforniti{selectedFuel.calculation_available ? ", " + selectedFuel.distance_km.toLocaleString("it-IT") + " km percorsi, consumo di " + decimal.format(selectedFuel.liters_per_100km!) + " L/100 km e resa di " + formatKmPerLiter(selectedFuel.liters_per_100km) + "." : "."}</p>
        {selectedFuel.anomaly && <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm font-medium text-rose-800">Motivo: {selectedFuel.anomaly_reason}.</p>
          <a href={"/fleet-ops/fuel?edit=" + encodeURIComponent(selectedFuel.id)} className="rounded-lg bg-rose-700 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-800">
            Correggi questo rifornimento
          </a>
        </div>}
        {selectedFuel.approval_status === "pending" && <p className="mt-2 text-sm text-amber-800">Questo rifornimento è incluso nel calcolo ma deve ancora essere approvato nella sezione Rifornimenti.</p>}
      </aside>}
      {!estimates.length && <p className="mt-2 text-sm text-slate-500">Servono almeno due rifornimenti con km e litri; sono esclusi solo quelli respinti.</p>}
    </section>}
  </main>;
}
