"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateInput } from "@/components/ui";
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
  // Periodo mostrato in tabella (vuoto = tutto).
  const [dateFrom, setDateFrom] = useState(""); const [dateTo, setDateTo] = useState("");
  const shownEstimates = useMemo(() => estimates.filter((row) => {
    const day = row.fuel_date.slice(0, 10);
    return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
  }), [estimates, dateFrom, dateTo]);
  // Rifornimenti selezionati: uno mostra il dettaglio, più di uno la media.
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setCheckedIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const checked = useMemo(() => shownEstimates.filter((row) => checkedIds.has(row.id)), [shownEstimates, checkedIds]);
  const selectedFuel = checked.length === 1 ? checked[0] : null;
  const totals = useMemo(() => {
    const usable = checked.filter((row) => row.calculation_available && row.distance_km > 0);
    const km = usable.reduce((sum, row) => sum + row.distance_km, 0);
    const liters = usable.reduce((sum, row) => sum + row.liters, 0);
    const cost = checked.reduce((sum, row) => sum + (row.cost ?? 0), 0);
    return {
      km, liters, cost, allLiters: checked.reduce((sum, row) => sum + row.liters, 0),
      excluded: checked.length - usable.length, anomalies: checked.filter((row) => row.anomaly).length,
      litersPer100: km > 0 && liters > 0 ? (liters / km) * 100 : null,
    };
  }, [checked]);
  const [message, setMessage] = useState("");
  const fetchData = useCallback(async (id?: string) => {
    const token = await getToken(); if (!token) return;
    const url = id ? "/api/ops/vehicle-consumption?vehicle_id=" + encodeURIComponent(id) : "/api/ops/vehicle-consumption";
    const response = await fetch(url, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
    const data = await response.json();
    if (!response.ok) return setMessage(data.error ?? "Dati non disponibili.");
    if (!id) setVehicles(data.vehicles);
    else {
      setSelected(data.vehicle); setEstimates(data.estimates); setCheckedIds(new Set());
    }
  }, []);
  useEffect(() => { void Promise.resolve().then(() => fetchData()); }, [fetchData]);
  useEffect(() => { if (selectedId) void Promise.resolve().then(() => fetchData(selectedId)); }, [fetchData, selectedId]);
  return <main className="mx-auto max-w-6xl space-y-5 p-5">
    <a href="/fleet-ops/fuel" className="text-sm text-blue-700 underline">← Rifornimenti</a>
    <h1 className="text-2xl font-bold">Consumi per mezzo</h1>
    <p className="text-sm text-slate-600">Sono inclusi anche i rifornimenti con carta UTA in attesa di approvazione. Quelli con chilometraggio incoerente restano visibili e vengono segnalati.</p>
    <select className="input-saas w-full max-w-3xl" value={selectedId} onChange={e => setSelectedId(e.target.value)}><option value="">Seleziona mezzo</option>
      {vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.label} {vehicle.plate}</option>)}
    </select>
    {selected && <section className="rounded-xl border bg-white p-4 space-y-3">
      <h2 className="font-semibold">{selected.label} · {selected.plate}</h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">Dal<DateInput className="input-saas block" value={dateFrom} onChange={(iso) => { setDateFrom(iso); setCheckedIds(new Set()); }} /></label>
        <label className="text-sm">Al<DateInput className="input-saas block" value={dateTo} onChange={(iso) => { setDateTo(iso); setCheckedIds(new Set()); }} /></label>
        {(dateFrom || dateTo) && <button type="button" className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"
          onClick={() => { setDateFrom(""); setDateTo(""); setCheckedIds(new Set()); }}>Tutto il periodo</button>}
        <span className="pb-2 text-sm text-slate-500">{shownEstimates.length} di {estimates.length} rifornimenti</span>
      </div>
    </section>}
    {message && <p role="status" className="text-sm text-amber-800">{message}</p>}
    {selected && <section className="rounded-xl border bg-white p-4">
      <h2 className="font-semibold">Stime dai rifornimenti</h2>
      <p className="mt-1 text-sm text-slate-600">Clicca una riga per vederne il dettaglio; selezionane più di una per il consumo medio del tratto. I valori anomali sono evidenziati e spiegati.</p>
      {shownEstimates.length > 0 && <>
        <div className="mt-3 space-y-2 md:hidden">
          {shownEstimates.map(row => <button key={row.id} type="button" onClick={() => toggle(row.id)} aria-pressed={checkedIds.has(row.id)}
            className={`w-full rounded-lg p-3 text-left ${checkedIds.has(row.id) ? "border-2 border-blue-500 " : "border "}${row.anomaly ? "border-rose-200 bg-rose-50 text-rose-900" : checkedIds.has(row.id) ? "bg-blue-50" : "border-slate-200 bg-white"}`}>
            <div className="flex items-start justify-between gap-3">
              <span className="flex items-center gap-2 font-semibold"><span aria-hidden="true" className={`inline-flex h-4 w-4 items-center justify-center rounded border text-[10px] ${checkedIds.has(row.id) ? "border-blue-600 bg-blue-600 text-white" : "border-slate-400 bg-white"}`}>{checkedIds.has(row.id) ? "✓" : ""}</span>{formatDate(row.fuel_date)}</span>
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
          <table className="w-full min-w-[1100px] table-auto text-left text-sm">
            <thead className="border-b text-slate-600"><tr>
              <th className="w-8 pb-2 pr-2 font-medium">
                <input type="checkbox" aria-label="Seleziona tutti" className="h-4 w-4"
                  checked={shownEstimates.length > 0 && checked.length === shownEstimates.length}
                  onChange={(e) => setCheckedIds(e.target.checked ? new Set(shownEstimates.map((row) => row.id)) : new Set())} />
              </th>
              <th className="pb-2 pr-3 font-medium">Data</th><th className="pb-2 pr-3 font-medium">Km da / a</th>
              <th className="pb-2 pr-3 font-medium">Percorso</th><th className="pb-2 pr-3 font-medium">Litri</th>
              <th className="pb-2 pr-3 font-medium">Consumo</th><th className="pb-2 pr-3 font-medium">Resa</th><th className="pb-2 pr-3 font-medium">Costo</th>
              <th className="pb-2 pr-3 font-medium">€/L</th><th className="pb-2 pr-3 font-medium">Pagamento</th>
              <th className="pb-2 pr-3 font-medium">Autista</th><th className="pb-2 font-medium">Stato</th>
            </tr></thead>
            <tbody>{shownEstimates.map(row => <tr key={row.id} onClick={() => toggle(row.id)}
              className={`cursor-pointer border-b ${row.anomaly ? "bg-rose-50 text-rose-900" : checkedIds.has(row.id) ? "bg-blue-50" : "hover:bg-slate-50"}${checkedIds.has(row.id) ? " ring-2 ring-inset ring-blue-500" : ""}`}>
              <td className="py-3 pr-2"><input type="checkbox" aria-label={"Seleziona " + formatDate(row.fuel_date)} className="h-4 w-4" checked={checkedIds.has(row.id)}
                onClick={(e) => e.stopPropagation()} onChange={() => toggle(row.id)} /></td>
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
      {checked.length > 1 && <aside className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{checked.length} rifornimenti selezionati</h3>
          <button type="button" onClick={() => setCheckedIds(new Set())} className="rounded-lg border border-blue-200 bg-white px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100">Deseleziona</button>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
          <div><dt className="text-xs text-slate-500">Km percorsi</dt><dd className="font-semibold">{totals.km.toLocaleString("it-IT")} km</dd></div>
          <div><dt className="text-xs text-slate-500">Litri</dt><dd className="font-semibold">{decimal.format(totals.allLiters)} L</dd></div>
          <div><dt className="text-xs text-slate-500">Consumo medio</dt><dd className="font-semibold">{totals.litersPer100 == null ? "Non calcolabile" : decimal.format(totals.litersPer100) + " L/100 km"}</dd></div>
          <div><dt className="text-xs text-slate-500">Resa media</dt><dd className="font-semibold">{formatKmPerLiter(totals.litersPer100)}</dd></div>
          <div><dt className="text-xs text-slate-500">Costo</dt><dd className="font-semibold">{money.format(totals.cost)}</dd></div>
        </dl>
        <p className="mt-2 text-xs text-slate-600">
          Media = somma dei km percorsi ÷ somma dei litri dei rifornimenti selezionati.
          {totals.excluded > 0 ? " " + totals.excluded + " senza km calcolabili esclusi dalla media." : ""}
          {totals.anomalies > 0 ? " Nella selezione ci sono " + totals.anomalies + " anomalie: deselezionale per vedere la media dei soli rifornimenti regolari." : ""}
        </p>
      </aside>}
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
      {estimates.length > 0 && !shownEstimates.length && <p className="mt-2 text-sm text-slate-500">Nessun rifornimento nel periodo scelto.</p>}
      {!estimates.length && <p className="mt-2 text-sm text-slate-500">Servono almeno due rifornimenti con km e litri; sono esclusi solo quelli respinti.</p>}
    </section>}
  </main>;
}
