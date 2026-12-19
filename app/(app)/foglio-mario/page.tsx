"use client";

/**
 * Foglio di Mario: la giornata come la sua lista Excel. Una riga per servizio,
 * arrivi e partenze insieme, in ordine di orario; l'autista si sceglie riga
 * per riga (anche su più righe insieme) e i giri li forma il gestionale.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { DateInput, PageHeader } from "@/components/ui";
import { getToken } from "@/lib/supabase/client";
import {
  overbookedGroups,
  planAssignment,
  summarizeDrivers,
  type FoglioAction,
  type FoglioDriver,
  type FoglioRow,
} from "@/lib/foglio-mario";

type Payload = {
  date: string;
  confirmed: boolean;
  rows: FoglioRow[];
  drivers: FoglioDriver[];
  groups: FoglioGroup[];
};

type FoglioGroup = {
  id: string;
  driver_profile_id: string | null;
  driver_user_id: string | null;
  vehicle_label: string | null;
  capacity: number | null;
  notes: string | null;
};

const NO_DRIVER = "__none__";
const UNASSIGNED = "__unassigned__";

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function tripBody(action: FoglioAction, date: string, groups: FoglioGroup[]): Record<string, unknown> | null {
  const driverFields = (driver: FoglioDriver, vehicle: { vehicle_id: string; vehicle_label: string; capacity: number } | null) => ({
    driver_profile_id: driver.id,
    driver_user_id: driver.user_id,
    vehicle_label: vehicle?.vehicle_label ?? null,
    vehicle_id: vehicle?.vehicle_id ?? null,
    vehicle_capacity: vehicle?.capacity ?? null,
  });
  switch (action.action) {
    case "noop": return null;
    case "create_trip": return { action: "create_trip", date, service_ids: action.service_ids, ...driverFields(action.driver, action.vehicle) };
    case "update_trip": {
      // update_trip riscrive autista e mezzo del giro: vanno ripassati quelli attuali, altrimenti si azzerano.
      const group = groups.find((g) => g.id === action.group_id);
      if (!group) return null;
      return {
        action: "update_trip", group_id: action.group_id, service_ids: action.service_ids,
        driver_profile_id: group.driver_profile_id, driver_user_id: group.driver_user_id,
        vehicle_label: group.vehicle_label, vehicle_capacity: group.capacity, notes: group.notes,
      };
    }
    case "delete_trip": return { action: "delete_trip", group_id: action.group_id };
    case "move_services": return {
      action: "move_services", date, service_ids: action.service_ids, group_id: action.group_id, target_group_id: action.target_group_id,
      ...(action.target_group_id ? {} : driverFields(action.driver, action.vehicle)),
    };
  }
}

export default function FoglioMarioPage() {
  const [date, setDate] = useState(todayIso);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: "ok" | "err" } | null>(null);
  const [driverFilter, setDriverFilter] = useState<string>("");
  const [kindFilter, setKindFilter] = useState<"" | "ARRIVO" | "PARTENZA">("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDriver, setBulkDriver] = useState("");
  const [saving, setSaving] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState(false);

  const auth = useCallback(async () => ({ Authorization: `Bearer ${await getToken()}` }), []);

  const load = useCallback(async (day: string): Promise<Payload | null> => {
    const res = await fetch(`/api/ops/foglio-mario?date=${day}`, { headers: await auth(), cache: "no-store" });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) {
      setMessage({ text: json?.error ?? "Errore caricamento.", kind: "err" });
      return null;
    }
    setData(json as Payload);
    return json as Payload;
  }, [auth]);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      await Promise.resolve();
      if (!alive) return;
      setLoading(true);
      setSelected(new Set());
      await load(date);
      if (alive) setLoading(false);
    };
    void run();
    return () => { alive = false; };
  }, [date, load]);

  const driverById = useMemo(() => new Map((data?.drivers ?? []).map((driver) => [driver.id, driver])), [data]);

  /** Applica la scelta dell'autista su una riga, rileggendo i dati per la riga successiva. */
  const assign = useCallback(async (serviceId: string, driverId: string | null, current: Payload): Promise<Payload | null> => {
    const row = current.rows.find((r) => r.service_id === serviceId);
    if (!row) return current;
    const driver = driverId ? driverById.get(driverId) ?? null : null;
    const body = tripBody(planAssignment(current.rows, row, driver), current.date, current.groups);
    if (!body) return current;
    const res = await fetch("/api/ops/piano-giorno/trips", {
      method: "POST",
      headers: { ...(await auth()), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || json?.ok === false) {
      setMessage({ text: `${row.time ?? ""} ${row.customer}: ${json?.error ?? "assegnazione non riuscita."}`, kind: "err" });
      return load(current.date);
    }
    const warnings = Array.isArray(json?.warnings) && json.warnings.length ? ` (${json.warnings.join("; ")})` : "";
    setMessage({ text: `${row.time ?? ""} ${row.customer} → ${driver?.name ?? "senza autista"}${warnings}`, kind: "ok" });
    return load(current.date);
  }, [auth, driverById, load]);

  const onRowDriver = useCallback(async (serviceId: string, value: string) => {
    if (!data) return;
    setSaving((prev) => new Set(prev).add(serviceId));
    await assign(serviceId, value === NO_DRIVER ? null : value, data);
    setSaving((prev) => { const next = new Set(prev); next.delete(serviceId); return next; });
  }, [assign, data]);

  const onBulk = useCallback(async () => {
    if (!data || !bulkDriver || !selected.size) return;
    const ids = data.rows.filter((row) => selected.has(row.service_id)).map((row) => row.service_id);
    setSaving(new Set(ids));
    let current: Payload | null = data;
    for (const id of ids) {
      if (!current) break;
      current = await assign(id, bulkDriver === NO_DRIVER ? null : bulkDriver, current);
    }
    setSaving(new Set());
    setSelected(new Set());
  }, [assign, bulkDriver, data, selected]);

  const capacityByGroup = useMemo(() => new Map((data?.groups ?? []).filter((g) => g.capacity).map((g) => [g.id, g.capacity as number])), [data]);
  const overbooked = useMemo(() => overbookedGroups(data?.rows ?? [], capacityByGroup), [data, capacityByGroup]);
  const summary = useMemo(() => summarizeDrivers(data?.rows ?? []), [data]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.rows ?? []).filter((row) => {
      if (driverFilter === UNASSIGNED ? row.driver_id : driverFilter && row.driver_id !== driverFilter) return false;
      if (kindFilter && row.kind !== kindFilter) return false;
      if (needle && ![row.customer, row.client, row.from, row.to, row.connection].some((v) => v.toLowerCase().includes(needle))) return false;
      return true;
    });
  }, [data, driverFilter, kindFilter, search]);

  const unassigned = (data?.rows ?? []).filter((row) => !row.driver_id).length;
  const allVisibleSelected = visible.length > 0 && visible.every((row) => selected.has(row.service_id));
  const filterLabel = driverFilter === UNASSIGNED ? "Senza autista" : driverFilter ? driverById.get(driverFilter)?.name ?? "" : "Tutti gli autisti";

  useEffect(() => {
    if (!printing) return;
    const timer = window.setTimeout(() => { window.print(); setPrinting(false); }, 150);
    return () => window.clearTimeout(timer);
  }, [printing]);

  const driverOptions = (data?.drivers ?? []).map((driver) => (
    <option key={driver.id} value={driver.id}>{driver.name}{driver.slots.length ? "" : " (senza mezzo)"}</option>
  ));

  return (
    <div className="space-y-4">
      <PageHeader title="Foglio di Mario" subtitle="La giornata come la lista Excel: arrivi e partenze in ordine di orario, l'autista si sceglie riga per riga. I giri li forma il gestionale." />

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <label className="text-xs font-semibold text-slate-500">Data
          <DateInput className="input-saas mt-1 block" value={date} onChange={(iso) => { if (iso) setDate(iso); }} />
        </label>
        <label className="text-xs font-semibold text-slate-500">Autista
          <select className="input-saas mt-1 block" value={driverFilter} onChange={(e) => setDriverFilter(e.target.value)}>
            <option value="">Tutti</option>
            <option value={UNASSIGNED}>Senza autista ({unassigned})</option>
            {driverOptions}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-500">Tipo
          <select className="input-saas mt-1 block" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}>
            <option value="">Arrivi e partenze</option>
            <option value="ARRIVO">Solo arrivi</option>
            <option value="PARTENZA">Solo partenze</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-500">Cerca
          <input className="input-saas mt-1 block" placeholder="cliente, hotel, nave…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <button type="button" className="mt-4 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold hover:bg-slate-50" onClick={() => setPrinting(true)} disabled={!visible.length}>
          Stampa questa vista
        </button>
        <span className="mt-4 text-xs text-slate-500">{data ? `${data.rows.length} servizi · ${unassigned} senza autista` : ""}{loading ? " · carico…" : ""}</span>
      </div>

      {data && !data.confirmed ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          La Disponibilità di questo giorno non è confermata: puoi guardare, ma per assegnare va confermata prima. <Link className="font-semibold underline" href="/disponibilita">Vai a Disponibilità</Link>
        </div>
      ) : null}

      {summary.length ? (
        <div className="flex flex-wrap gap-2">
          {summary.map((s) => (
            <button key={s.driver_id} type="button" onClick={() => setDriverFilter(driverFilter === s.driver_id ? "" : s.driver_id)}
              className={`rounded-full border px-3 py-1 text-xs ${driverFilter === s.driver_id ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}>
              <b>{s.name}</b> · {s.services} serv · {s.pax} pax · {s.first}–{s.last}
            </button>
          ))}
        </div>
      ) : null}

      {selected.size ? (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-blue-300 bg-blue-50 p-3 text-sm">
          <b>{selected.size} righe selezionate</b>
          <select className="input-saas" value={bulkDriver} onChange={(e) => setBulkDriver(e.target.value)}>
            <option value="">— scegli autista —</option>
            {driverOptions}
            <option value={NO_DRIVER}>Togli autista</option>
          </select>
          <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40" disabled={!bulkDriver || saving.size > 0 || !data?.confirmed} onClick={() => void onBulk()}>
            Assegna alle righe selezionate
          </button>
          <button type="button" className="text-blue-700 underline" onClick={() => setSelected(new Set())}>Annulla selezione</button>
        </div>
      ) : null}

      {message ? (
        <div className={`rounded-lg px-3 py-2 text-sm ${message.kind === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{message.text}</div>
      ) : null}

      <p className="text-xs text-slate-500">
        Bordo <span className="font-semibold text-blue-700">blu</span> = arrivo, <span className="font-semibold text-amber-700">arancio</span> = partenza.
        Righe gialle = senza autista, rosse = mezzo troppo pieno. Nel menu autista basta scrivere le prime lettere.
      </p>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[1100px] table-fixed border-collapse text-[13px] leading-tight">
          <colgroup>
            <col className="w-8" />
            <col className="w-40" />
            <col className="w-14" />
            <col className="w-32" />
            <col className="w-11" />
            <col className="w-32" />
            <col className="w-40" />
            <col className="w-40" />
            <col className="w-28" />
            <col />
          </colgroup>
          <thead className="sticky top-0 z-[1] bg-slate-100 text-left text-[11px] uppercase text-slate-600">
            <tr>
              <th className="px-2 py-1.5"><input type="checkbox" aria-label="Seleziona tutte le righe visibili" checked={allVisibleSelected}
                onChange={() => setSelected(allVisibleSelected ? new Set() : new Set(visible.map((row) => row.service_id)))} /></th>
              <th className="px-1 py-1.5">Autista</th>
              <th className="px-1 py-1.5">Inizio</th>
              <th className="px-1 py-1.5">Flight</th>
              <th className="px-1 py-1.5 text-right">Pax</th>
              <th className="px-2 py-1.5">Cliente</th>
              <th className="px-1 py-1.5">Da</th>
              <th className="px-1 py-1.5">A</th>
              <th className="px-1 py-1.5">Mezzo</th>
              <th className="px-1 py-1.5">Nominativo – note</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const over = row.group_id ? overbooked.has(row.group_id) : false;
              const busy = saving.has(row.service_id);
              const nominativo = [row.customer, row.notes].filter(Boolean).join(" · ");
              return (
                <tr key={row.service_id} className={`border-t border-slate-100 ${over ? "bg-red-50" : !row.driver_id ? "bg-amber-50/70" : "hover:bg-slate-50"} ${busy ? "opacity-50" : ""}`}>
                  <td className="px-2 py-0.5"><input type="checkbox" aria-label={`Seleziona ${row.customer}`} checked={selected.has(row.service_id)}
                    onChange={() => setSelected((prev) => { const next = new Set(prev); if (next.has(row.service_id)) next.delete(row.service_id); else next.add(row.service_id); return next; })} /></td>
                  <td className="px-1 py-0.5">
                    <select className="block w-full truncate rounded border border-slate-300 bg-white px-1 py-0.5 text-[13px] font-semibold" value={row.driver_id ?? NO_DRIVER}
                      disabled={busy || !data?.confirmed} onChange={(e) => void onRowDriver(row.service_id, e.target.value)}
                      title="Scrivi le prime lettere del nome per sceglierlo">
                      <option value={NO_DRIVER}>—</option>
                      {driverOptions}
                    </select>
                  </td>
                  <td className={`border-l-4 px-1 py-0.5 font-mono font-semibold ${row.kind === "ARRIVO" ? "border-blue-500" : row.kind === "PARTENZA" ? "border-amber-500" : "border-slate-300"}`}
                    title={row.kind === "ARRIVO" ? "Arrivo" : row.kind === "PARTENZA" ? "Partenza" : "Altro servizio"}>{row.time ?? "—"}</td>
                  <td className="truncate px-1 py-0.5" title={row.connection}>{row.connection}</td>
                  <td className="px-1 py-0.5 text-right font-semibold">{row.pax}</td>
                  <td className="truncate px-2 py-0.5" title={row.client}>{row.client}</td>
                  <td className="truncate px-1 py-0.5" title={row.from}>{row.from}</td>
                  <td className="truncate px-1 py-0.5" title={row.to}>{row.to}</td>
                  <td className={`truncate px-1 py-0.5 ${over ? "font-bold text-red-700" : ""}`} title={over ? "Mezzo troppo pieno" : row.vehicle_label ?? ""}>{row.vehicle_label ?? ""}{over ? " !" : ""}</td>
                  <td className="truncate px-1 py-0.5" title={nominativo}>{nominativo}</td>
                </tr>
              );
            })}
            {!visible.length ? (
              <tr><td colSpan={10} className="p-6 text-center text-slate-500">{loading ? "Carico…" : "Nessun servizio con questi filtri."}</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {printing && typeof document !== "undefined" ? createPortal(
        <div id="foglio-mario-print" className="bg-white p-2 text-black">
          <style>{`@page { size: A4 landscape; margin: 8mm; }
            @media print { body > *:not(#foglio-mario-print) { display: none !important; } html, body { background: #fff !important; } }
            @media screen { #foglio-mario-print { display: none; } }`}</style>
          <div className="mb-3 flex items-center gap-4 border-b-2 border-slate-900 pb-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- logo in stampa, nessuna ottimizzazione */}
            <img src="/brand/logo-ischia-transfer-print.png" alt="Ischia Transfer Service" className="h-12 w-auto" />
            <h1 className="flex-1 text-xl font-black uppercase">Foglio servizio {date.split("-").reverse().join("/")}</h1>
            <span className="text-sm font-semibold">{filterLabel} · {visible.length} servizi · {visible.reduce((sum, row) => sum + row.pax, 0)} pax</span>
          </div>
          <table className="w-full border-collapse text-[11px]">
            <thead><tr>{["Autista", "Inizio", "Flight", "Pax", "Cliente", "Da", "A", "Mezzo", "Nominativo – note"].map((h) => <th key={h} className="border border-slate-700 p-1 text-left">{h}</th>)}</tr></thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.service_id}>
                  <td className="border border-slate-700 p-1 font-bold">{row.driver_name ?? ""}</td>
                  <td className="border border-slate-700 p-1 font-mono">{row.time ?? ""}</td>
                  <td className="border border-slate-700 p-1">{row.connection}</td>
                  <td className="border border-slate-700 p-1 text-right">{row.pax}</td>
                  <td className="border border-slate-700 p-1">{row.client}</td>
                  <td className="border border-slate-700 p-1">{row.from}</td>
                  <td className="border border-slate-700 p-1">{row.to}</td>
                  <td className="border border-slate-700 p-1">{row.vehicle_label ?? ""}</td>
                  <td className="border border-slate-700 p-1">{[row.customer, row.notes].filter(Boolean).join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}
