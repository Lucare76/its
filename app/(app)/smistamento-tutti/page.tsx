"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateInput, PageHeader, SectionCard } from "@/components/ui";
import { getToken } from "@/lib/supabase/client";
import {
  DEFAULT_SEATS, checkDispatch, dispatchMessage, proposeDispatch, seatsOf,
  type DispatchDriver, type DispatchLoad, type DispatchSplit,
} from "@/lib/collective-dispatch";

type EventRow = { key: string; time: string; company: string; port: string; ferry_time: string; pax: number; tutti: boolean; loads: DispatchLoad[] };
type DriverRow = { id: string; name: string; capacity: number | null; capacity_source?: string | null };
type SavedSplit = { event_key: string; driver_profile_id: string; driver_name: string; capacity: number | null; load_id: string; load_label: string; pax: number };

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const eventTitle = (event: EventRow) => `Smistamento ${event.time} ${event.port}`;

export default function SmistamentoPage() {
  const [date, setDate] = useState(todayIso());
  const [events, setEvents] = useState<EventRow[]>([]);
  const [allDrivers, setAllDrivers] = useState<DriverRow[]>([]);
  const [saved, setSaved] = useState<SavedSplit[]>([]);
  const [eventKey, setEventKey] = useState("");
  // Autisti che partecipano allo smistamento, con i posti del mezzo di oggi.
  const [team, setTeam] = useState<DispatchDriver[]>([]);
  const [splits, setSplits] = useState<DispatchSplit[]>([]);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);

  const load = useCallback(async (day: string) => {
    setLoading(true);
    const token = await getToken();
    if (!token) return;
    const res = await fetch(`/api/ops/smistamento-tutti?date=${day}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    setLoading(false);
    if (!res.ok) { setMessage({ text: json.error ?? "Caricamento non riuscito.", ok: false }); return; }
    const list = (json.events ?? []) as EventRow[];
    setEvents(list);
    setAllDrivers(json.drivers ?? []);
    setSaved(json.splits ?? []);
    setMigrationMissing(Boolean(json.migration_missing));
    // Di default il primo arrivo con TUTTI attivo, altrimenti il più numeroso.
    const preferred = list.find((e) => e.tutti) ?? [...list].sort((a, b) => b.pax - a.pax)[0];
    setEventKey(preferred?.key ?? "");
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- caricamento dati al cambio data
  useEffect(() => { void load(date); }, [load, date]);

  const event = useMemo(() => events.find((e) => e.key === eventKey) ?? null, [events, eventKey]);

  // Al cambio arrivo si riparte dallo smistamento salvato.
  useEffect(() => {
    const rows = saved.filter((row) => row.event_key === eventKey);
    const members = new Map<string, DispatchDriver>();
    for (const row of rows) {
      if (!members.has(row.driver_profile_id)) members.set(row.driver_profile_id, { id: row.driver_profile_id, name: row.driver_name, capacity: row.capacity });
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- ripristino stato salvato per l'arrivo scelto
    setTeam([...members.values()]);
    setSplits(rows.map((row) => ({ driverId: row.driver_profile_id, loadId: row.load_id, loadLabel: row.load_label, pax: row.pax })));
    setDirty(false);
  }, [eventKey, saved]);

  const loads = useMemo(() => event?.loads ?? [], [event]);
  const check = useMemo(() => checkDispatch(loads, team, splits), [loads, team, splits]);
  const teamSeats = team.reduce((sum, driver) => sum + seatsOf(driver), 0);
  // Differenze tra smistamento e prenotazioni nel gestionale: vanno corrette
  // anche lì, altrimenti la prossima proposta riparte da numeri sbagliati.
  const differences = useMemo(() => {
    const lines: string[] = [];
    for (const l of loads) {
      const left = check.remainingByLoad.get(l.id) ?? l.pax;
      if (left < 0) lines.push(`${l.label}: smistati ${l.pax - left}, nel gestionale ${l.pax}`);
    }
    const manual = new Map<string, number>();
    for (const sp of splits) if (sp.loadId.startsWith("manual:") && sp.pax > 0) manual.set(sp.loadLabel, (manual.get(sp.loadLabel) ?? 0) + sp.pax);
    for (const [label, pax] of manual) lines.push(`${label}: ${pax} pax non presenti tra gli arrivi di questa nave`);
    if (splits.length > 0) for (const l of loads) {
      const left = check.remainingByLoad.get(l.id) ?? l.pax;
      if (left === l.pax) lines.push(`${l.label}: ${l.pax} pax nel gestionale, nessuno smistato`);
    }
    return lines;
  }, [loads, splits, check]);

  function change(next: DispatchSplit[]) { setSplits(next); setDirty(true); setMessage(null); }

  function toggleDriver(driver: DriverRow) {
    setDirty(true);
    if (team.some((d) => d.id === driver.id)) {
      setTeam((current) => current.filter((d) => d.id !== driver.id));
      setSplits((current) => current.filter((s) => s.driverId !== driver.id));
    } else {
      setTeam((current) => [...current, { id: driver.id, name: driver.name, capacity: driver.capacity }]);
    }
  }

  function setSeats(driverId: string, value: string) {
    const n = Number(value);
    setTeam((current) => current.map((d) => (d.id === driverId ? { ...d, capacity: Number.isInteger(n) && n > 0 ? Math.min(n, 120) : null } : d)));
    setDirty(true);
  }

  function propose() {
    if (team.length === 0) { setMessage({ text: "Scegli prima gli autisti che vanno al porto.", ok: false }); return; }
    if (splits.length > 0 && !window.confirm("Sostituire lo smistamento attuale con una nuova proposta?")) return;
    const result = proposeDispatch(loads, team);
    change(result.splits);
    const left = result.unassigned.reduce((sum, l) => sum + l.pax, 0);
    setMessage(left > 0
      ? { text: `Proposta pronta, ma ${left} passeggeri non entrano: aggiungi un autista o aumenta i posti.`, ok: false }
      : { text: "Proposta pronta: controlla e correggi, poi Salva.", ok: true });
  }

  function updateSplit(index: number, patch: Partial<DispatchSplit>) {
    change(splits.map((split, i) => (i === index ? { ...split, ...patch } : split)));
  }

  function addRow(driverId: string) {
    const firstOpen = loads.find((l) => (check.remainingByLoad.get(l.id) ?? 0) > 0) ?? loads[0];
    if (!firstOpen) return;
    const free = Math.max(1, Math.min(check.remainingByLoad.get(firstOpen.id) ?? 1, seatsOf(team.find((d) => d.id === driverId)!) - (check.loadByDriver.get(driverId) ?? 0)));
    change([...splits, { driverId, loadId: firstOpen.id, loadLabel: firstOpen.label, pax: free }]);
  }

  async function save() {
    if (!event) return;
    setBusy(true);
    const token = await getToken();
    const rows = splits.filter((s) => s.pax > 0).map((s) => {
      const driver = team.find((d) => d.id === s.driverId)!;
      return { driver_profile_id: driver.id, driver_name: driver.name, capacity: driver.capacity, load_id: s.loadId, load_label: s.loadLabel, pax: Math.trunc(s.pax) };
    });
    const res = await fetch("/api/ops/smistamento-tutti", {
      method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ date, event_key: event.key, rows }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMessage({ text: json.error ?? "Salvataggio non riuscito.", ok: false }); return; }
    setSaved((current) => [...current.filter((r) => r.event_key !== event.key),
      ...rows.map((r) => ({ ...r, event_key: event.key }))]);
    setMessage({ text: "Smistamento salvato.", ok: true });
  }

  async function copyWhatsApp() {
    if (!event) return;
    const text = dispatchMessage(eventTitle(event), team, splits);
    try { await navigator.clipboard.writeText(text); setMessage({ text: "Testo copiato: incollalo nel gruppo WhatsApp degli autisti.", ok: true }); }
    catch { setMessage({ text: "Copia non riuscita: seleziona il testo dall'anteprima di stampa.", ok: false }); }
  }

  const btn = "inline-flex min-h-9 items-center justify-center rounded-lg px-3 text-sm font-semibold disabled:opacity-50";

  return (
    <section className="page-section">
      <PageHeader
        title="Smistamento TUTTI"
        subtitle="Arrivi collettivi: quali hotel e quanti passeggeri carica ogni autista al porto. I nomi li controlla l'assistente."
        breadcrumbs={[{ label: "Operativo", href: "/piano-giorno" }, { label: "Smistamento" }]}
      />

      {migrationMissing ? <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Per salvare va applicata la migrazione 0318.</p> : null}
      {message ? <p className={`mb-3 rounded-lg px-3 py-2 text-sm ${message.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{message.text}</p> : null}

      <SectionCard title="Arrivo" className="mb-4 print:hidden">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold text-slate-500">Data
            <DateInput className="input-saas mt-1 block" value={date} onChange={(iso) => { if (iso) setDate(iso); }} />
          </label>
          <label className="min-w-[280px] flex-1 text-xs font-semibold text-slate-500">Arrivo (nave e porto)
            <select className="input-saas mt-1 block w-full" value={eventKey} onChange={(e) => {
              if (dirty && !window.confirm("Ci sono modifiche non salvate. Cambiare arrivo?")) return;
              setEventKey(e.target.value);
            }}>
              {events.length === 0 ? <option value="">Nessun arrivo dal porto in questa data</option> : null}
              {events.map((e) => <option key={e.key} value={e.key}>{e.time} · {e.company} · {e.port} — {e.pax} pax{e.tutti ? " · TUTTI" : ""}</option>)}
            </select>
          </label>
        </div>
      </SectionCard>

      {loading ? <p className="text-sm text-slate-500">Caricamento…</p> : !event ? null : (
        <>
          <div className="mb-4 grid gap-4 lg:grid-cols-2 print:hidden">
            <SectionCard title={`Hotel (${event.pax} pax)`}>
              <ul className="divide-y divide-slate-100 text-sm">
                {loads.map((l) => {
                  const left = check.remainingByLoad.get(l.id) ?? l.pax;
                  return (
                    <li key={l.id} className="flex items-center justify-between py-1.5">
                      <span><span className="font-semibold text-slate-800">{l.label}</span>{l.zone ? <span className="ml-2 text-xs text-slate-500">{l.zone}</span> : null}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-slate-500">{l.pax} pax</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${left === 0 ? "bg-emerald-100 text-emerald-800" : left > 0 ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800"}`}>
                          {left === 0 ? "assegnato" : left > 0 ? `${left} da assegnare` : `${-left} in più`}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </SectionCard>
            <SectionCard title={`Autisti al porto (${team.length} · ${teamSeats} posti)`}>
              <p className="mb-2 text-xs text-slate-500">Scegli chi va al porto e correggi i posti del mezzo di oggi. I posti proposti vengono dall&apos;ultimo smistamento, dalla scheda autista o dal mezzo guidato più spesso; altrimenti {DEFAULT_SEATS}.</p>
              <div className="flex flex-wrap gap-2">
                {allDrivers.map((d) => {
                  const member = team.find((t) => t.id === d.id);
                  return (
                    <span key={d.id} className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs ${member ? "border-blue-300 bg-blue-50" : "border-slate-200"}`}>
                      <label className="flex cursor-pointer items-center gap-1 font-semibold">
                        <input type="checkbox" checked={Boolean(member)} onChange={() => toggleDriver(d)} />{d.name}
                      </label>
                      {member ? (
                        <input type="number" min="1" max="120" aria-label={`Posti ${d.name}`} className="w-12 rounded border border-slate-200 px-1 text-right"
                          title={d.capacity_source ? `Posti da: ${d.capacity_source}` : `Posti non indicati: si usano ${DEFAULT_SEATS}`}
                          value={member.capacity ?? ""} placeholder={String(DEFAULT_SEATS)} onChange={(e) => setSeats(d.id, e.target.value)} />
                      ) : null}
                    </span>
                  );
                })}
              </div>
              {teamSeats < event.pax && team.length > 0 ? (
                <p className="mt-2 text-xs font-semibold text-red-700">Posti insufficienti: {teamSeats} posti per {event.pax} passeggeri.</p>
              ) : null}
            </SectionCard>
          </div>

          <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
            <button type="button" className={`${btn} bg-violet-600 text-white hover:bg-violet-700`} disabled={team.length === 0} onClick={propose}>Proponi smistamento</button>
            <button type="button" className={`${btn} bg-blue-600 text-white hover:bg-blue-700`} disabled={busy || migrationMissing || !dirty} onClick={() => void save()}>Salva</button>
            <button type="button" className={`${btn} border border-slate-200 text-slate-700 hover:bg-slate-50`} disabled={splits.length === 0} onClick={() => void copyWhatsApp()}>Copia per WhatsApp</button>
            <button type="button" className={`${btn} border border-slate-200 text-slate-700 hover:bg-slate-50`} disabled={splits.length === 0} onClick={() => window.print()}>Stampa</button>
            <span className="text-sm text-slate-500">
              {check.unassignedPax > 0 ? `${check.unassignedPax} pax da assegnare` : splits.length ? "Tutti i passeggeri assegnati" : ""}
              {dirty ? " · modifiche non salvate" : ""}
            </span>
          </div>

          {differences.length > 0 ? (
            <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 print:hidden">
              <p className="font-semibold">Smistamento diverso dalle prenotazioni: aggiorna i servizi nel gestionale.</p>
              <ul className="mt-1 list-disc pl-5">{differences.map((line) => <li key={line}>{line}</li>)}</ul>
            </div>
          ) : null}
          <h2 className="mb-3 hidden text-xl font-bold print:block">{eventTitle(event)} · {date.split("-").reverse().join("/")}</h2>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4">
            {team.map((driver) => {
              const total = check.loadByDriver.get(driver.id) ?? 0;
              const over = check.overCapacity.includes(driver.id);
              return (
                <div key={driver.id} className={`rounded-xl border bg-white ${over ? "border-red-300" : "border-slate-200"}`}>
                  <div className="flex items-center justify-between rounded-t-xl bg-yellow-300 px-3 py-1.5">
                    <strong className="uppercase text-slate-900">{driver.name}</strong>
                    <span className={`text-xs font-bold ${over ? "text-red-700" : "text-slate-800"}`}>{total}/{seatsOf(driver)}</span>
                  </div>
                  <ul className="divide-y divide-slate-100">
                    {splits.map((split, index) => split.driverId !== driver.id ? null : (
                      <li key={index} className="flex items-center gap-2 px-2 py-1.5">
                        <select className="min-w-0 flex-1 rounded border border-slate-200 px-1 py-1 text-sm font-semibold uppercase print:border-0 print:appearance-none" value={split.loadId}
                          onChange={(e) => {
                            if (e.target.value === "__other__") {
                              const name = window.prompt("Nome dell'hotel non presente tra gli arrivi:")?.trim();
                              if (name) updateSplit(index, { loadId: `manual:${name.toLowerCase()}`, loadLabel: name });
                              return;
                            }
                            const l = loads.find((x) => x.id === e.target.value); if (l) updateSplit(index, { loadId: l.id, loadLabel: l.label });
                          }}>
                          {loads.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                          {split.loadId.startsWith("manual:") ? <option value={split.loadId}>{split.loadLabel} (a mano)</option> : null}
                          <option value="__other__">Altro hotel…</option>
                        </select>
                        <input type="number" min="1" max="500" className="w-14 rounded border border-slate-200 px-1 py-1 text-right text-sm font-bold print:border-0" value={split.pax}
                          onChange={(e) => updateSplit(index, { pax: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} />
                        <button type="button" aria-label="Togli" className="text-slate-400 hover:text-red-600 print:hidden" onClick={() => change(splits.filter((_, i) => i !== index))}>✕</button>
                      </li>
                    ))}
                  </ul>
                  <button type="button" className="w-full px-3 py-1.5 text-left text-xs font-semibold text-blue-700 hover:bg-blue-50 print:hidden" onClick={() => addRow(driver.id)}>+ hotel</button>
                </div>
              );
            })}
          </div>
          {team.length === 0 ? <p className="text-sm text-slate-500">Scegli gli autisti al porto, poi premi &quot;Proponi smistamento&quot; o aggiungi gli hotel a mano.</p> : null}
        </>
      )}
    </section>
  );
}
