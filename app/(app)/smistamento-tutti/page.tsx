"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { DateInput, PageHeader, SectionCard } from "@/components/ui";
import { getToken } from "@/lib/supabase/client";
import { operationalZoneFromText } from "@/lib/operational-zone";
import {
  DEFAULT_SEATS, boardingDifferences, hotelKey, shortHotelName, checkDispatch, dispatchMessage, effectiveLoads, proposeDispatch, seatsOf, vehicleAtTime,
  type BoardedEntry, type DayVehicle, type RoadTimes, type DispatchDriver, type DispatchLoad, type DispatchSplit,
} from "@/lib/collective-dispatch";

type EventRow = { key: string; time: string; company: string; port: string; ferry_time: string; pax: number; tutti: boolean; loads: DispatchLoad[] };
type DriverRow = {
  id: string; name: string; capacity: number | null; capacity_source?: string | null;
  available?: boolean | null; day_vehicles?: DayVehicle[];
};
type SavedBoarded = { event_key: string; load_id: string; load_label: string; zone: string | null; boarded: number };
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
  const [savedBoarded, setSavedBoarded] = useState<SavedBoarded[]>([]);
  // Imbarcati verificati dalle assistenti di porto, per hotel (vuoto = prenotati).
  const [boarded, setBoarded] = useState<BoardedEntry[]>([]);
  const [eventKey, setEventKey] = useState("");
  // Autisti che partecipano allo smistamento, con i posti del mezzo di oggi.
  const [team, setTeam] = useState<DispatchDriver[]>([]);
  const [splits, setSplits] = useState<DispatchSplit[]>([]);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [migrationMissing, setMigrationMissing] = useState(false);
  // Mezzi oltre questi posti (404 da 40, bus da 50) si fermano lontano dallo
  // sbarco: si usano solo se i piccoli non bastano.
  const [maxPortSeats, setMaxPortSeats] = useState(26);
  // Il foglio di stampa va direttamente nel body, fuori dal layout del gestionale.
  const [printRoot, setPrintRoot] = useState<HTMLElement | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- body disponibile solo nel browser
  useEffect(() => { setPrintRoot(document.body); }, []);
  const [hotelRegistry, setHotelRegistry] = useState<Array<{ id: string; name: string; zone: string | null; lat?: number | null; lng?: number | null }>>([]);
  // Tempi su strada (OSRM) per l'arrivo scelto; null = non ancora chiesti.
  const [roadTimes, setRoadTimes] = useState<{ key: string; times: RoadTimes | null; note: string } | null>(null);
  const [newHotel, setNewHotel] = useState({ name: "", pax: "" });
  // Hotel vicini indicati da Mario (es. Carlo Magno ↔ La Villa): stesso autista.
  const [pairs, setPairs] = useState<Array<{ id: string; hotel_a: string; hotel_b: string; label_a: string; label_b: string }>>([]);
  const [pairsMissing, setPairsMissing] = useState(false);
  const [newPair, setNewPair] = useState({ a: "", b: "" });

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
    setSavedBoarded(json.boarded ?? []);
    setHotelRegistry(json.hotels ?? []);
    setPairs(json.pairs ?? []);
    setPairsMissing(Boolean(json.pairs_missing));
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
    setBoarded(savedBoarded.filter((row) => row.event_key === eventKey)
      .map((row) => ({ loadId: row.load_id, label: row.load_label, zone: row.zone, boarded: row.boarded })));
    setDirty(false);
  }, [eventKey, saved, savedBoarded]);

  // Si smista sugli imbarcati; senza numero inserito valgono i prenotati.
  // Hotel senza zona in anagrafica (o aggiunti a mano prima): zona ricavata dal nome.
  const loads = useMemo(() => effectiveLoads(event?.loads ?? [], boarded)
    .map((load) => ({ ...load, zone: load.zone ?? operationalZoneFromText(load.label) })), [event, boarded]);
  const check = useMemo(() => checkDispatch(loads, team, splits), [loads, team, splits]);
  const teamSeats = team.reduce((sum, driver) => sum + seatsOf(driver), 0);
  const boardedTotal = loads.reduce((sum, l) => sum + l.pax, 0);
  // Imbarcati diversi dai prenotati: è normale (no-show, cambi all'ultimo),
  // si mostra solo per informazione, le prenotazioni non vanno toccate.
  const differences = useMemo(() => boardingDifferences(loads), [loads]);

  function setBoardedFor(load: { id: string; label: string; zone?: string | null; booked: number }, value: string) {
    const n = value.trim() === "" ? null : Math.max(0, Math.min(500, Math.trunc(Number(value) || 0)));
    setBoarded((current) => {
      const rest = current.filter((entry) => entry.loadId !== load.id);
      // Vuoto su un hotel prenotato = torna ai prenotati.
      if (n === null && load.booked > 0) return rest;
      return [...rest, { loadId: load.id, label: load.label, zone: load.zone ?? null, boarded: n ?? 0 }];
    });
    setDirty(true);
  }

  function addManualHotel() {
    const name = newHotel.name.trim();
    const pax = Number(newHotel.pax);
    if (!name) { setMessage({ text: "Scegli o scrivi il nome dell'hotel.", ok: false }); return; }
    if (!Number.isInteger(pax) || pax <= 0) { setMessage({ text: "Scrivi quanti passeggeri si sono imbarcati per quell'hotel.", ok: false }); return; }
    // Dall'anagrafica: stesso identificativo dei servizi e zona dell'hotel.
    const known = hotelRegistry.find((hotel) => hotel.name.trim().toLowerCase() === name.toLowerCase());
    const id = known ? known.id : `manual:${name.toLowerCase()}`;
    const zone = known?.zone ?? operationalZoneFromText(name);
    const coords = known && known.lat != null && known.lng != null ? { lat: known.lat, lng: known.lng } : {};
    if (loads.some((load) => load.id === id && !load.manual)) {
      setMessage({ text: `${known?.name ?? name} è già tra gli hotel prenotati: scrivi gli imbarcati nella sua riga.`, ok: false });
      return;
    }
    setBoarded((current) => [...current.filter((entry) => entry.loadId !== id), { loadId: id, label: known?.name ?? name, zone, boarded: pax, ...coords }]);
    setNewHotel({ name: "", pax: "" });
    setDirty(true);
  }

  function removeManualHotel(id: string) {
    setBoarded((current) => current.filter((entry) => entry.loadId !== id));
    setSplits((current) => current.filter((split) => split.loadId !== id));
    setDirty(true);
  }

  function change(next: DispatchSplit[]) { setSplits(next); setDirty(true); setMessage(null); }

  function toggleDriver(driver: DriverRow) {
    setDirty(true);
    if (team.some((d) => d.id === driver.id)) {
      setTeam((current) => current.filter((d) => d.id !== driver.id));
      setSplits((current) => current.filter((s) => s.driverId !== driver.id));
    } else {
      // Posti dal mezzo assegnato in Disponibilità all'orario dell'arrivo.
      const dayVehicle = event ? vehicleAtTime(driver.day_vehicles ?? [], event.time) : null;
      setTeam((current) => [...current, { id: driver.id, name: driver.name, capacity: dayVehicle?.capacity ?? driver.capacity }]);
    }
  }

  function setSeats(driverId: string, value: string) {
    const n = Number(value);
    setTeam((current) => current.map((d) => (d.id === driverId ? { ...d, capacity: Number.isInteger(n) && n > 0 ? Math.min(n, 120) : null } : d)));
    setDirty(true);
  }

  async function loadRoadTimes(): Promise<{ times: RoadTimes | null; note: string }> {
    if (!event) return { times: null, note: "" };
    const points = loads.filter((l) => l.pax > 0 && l.lat != null && l.lng != null).map((l) => ({ id: l.id, lat: l.lat as number, lng: l.lng as number }));
    const cacheKey = `${event.key}|${points.map((p) => p.id).sort().join(",")}`;
    if (roadTimes?.key === cacheKey) return roadTimes;
    if (points.length < 2) {
      const result = { key: cacheKey, times: null, note: "Percorsi stradali non usati: mancano le coordinate degli hotel (uso le zone)." };
      setRoadTimes(result);
      return result;
    }
    const token = await getToken();
    const res = await fetch("/api/ops/smistamento-tutti/percorsi", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ port: event.port, points }),
    }).catch(() => null);
    const json = res ? await res.json().catch(() => ({})) : {};
    const missing = loads.filter((l) => l.pax > 0 && (l.lat == null || l.lng == null)).map((l) => l.label);
    const result = res?.ok
      ? { key: cacheKey, times: { fromPort: json.fromPort ?? {}, between: json.between ?? {} } as RoadTimes,
          note: `Percorsi stradali calcolati (OpenStreetMap)${missing.length ? `; senza coordinate: ${missing.join(", ")}` : ""}.` }
      : { key: cacheKey, times: null, note: "Percorsi stradali non disponibili adesso: uso le zone." };
    setRoadTimes(result);
    return result;
  }

  async function propose() {
    if (team.length === 0) { setMessage({ text: "Scegli prima gli autisti che vanno al porto.", ok: false }); return; }
    if (splits.length > 0 && !window.confirm("Sostituire lo smistamento attuale con una nuova proposta?")) return;
    setBusy(true);
    const road = await loadRoadTimes();
    setBusy(false);
    const result = proposeDispatch(loads, team, { roadTimes: road.times, maxPortSeats, pairs: pairs.map((p) => [p.hotel_a, p.hotel_b] as [string, string]) });
    change(result.splits);
    const left = result.unassigned.reduce((sum, l) => sum + l.pax, 0);
    const bigNames = team.filter((d) => result.bigUsed.includes(d.id)).map((d) => d.name).join(", ");
    setMessage(left > 0
      ? { text: `Proposta pronta, ma ${left} passeggeri non entrano: aggiungi un autista o aumenta i posti.`, ok: false }
      : bigNames
        ? { text: `Proposta pronta. I mezzi piccoli non bastavano: usato il mezzo grande di ${bigNames} (si ferma lontano dallo sbarco). Se puoi, aggiungi un mezzo da 25.`, ok: false }
        : { text: `Proposta pronta: controlla e correggi, poi Salva. ${road.note}`, ok: true });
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
      body: JSON.stringify({
        date, event_key: event.key, rows,
        boarded: boarded.map((entry) => ({ load_id: entry.loadId, load_label: entry.label, zone: entry.zone ?? null, boarded: entry.boarded })),
      }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setMessage({ text: json.error ?? "Salvataggio non riuscito.", ok: false }); return; }
    setSaved((current) => [...current.filter((r) => r.event_key !== event.key),
      ...rows.map((r) => ({ ...r, event_key: event.key }))]);
    setSavedBoarded((current) => [...current.filter((r) => r.event_key !== event.key),
      ...boarded.map((entry) => ({ event_key: event.key, load_id: entry.loadId, load_label: entry.label, zone: entry.zone ?? null, boarded: entry.boarded }))]);
    setMessage({ text: "Smistamento salvato.", ok: true });
  }

  async function pairAction(body: Record<string, unknown>) {
    const token = await getToken();
    const res = await fetch("/api/ops/smistamento-tutti", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setMessage({ text: json.error ?? "Operazione non riuscita.", ok: false }); return null; }
    return json;
  }

  async function addPair() {
    if (!newPair.a.trim() || !newPair.b.trim()) { setMessage({ text: "Scegli i due hotel vicini.", ok: false }); return; }
    const json = await pairAction({ action: "pair_add", a: newPair.a.trim(), b: newPair.b.trim() });
    if (!json?.pair) return;
    setPairs((current) => [...current.filter((p) => p.id !== json.pair.id), json.pair]);
    setNewPair({ a: "", b: "" });
    setMessage({ text: `Abbinati: ${json.pair.label_a} ↔ ${json.pair.label_b}. Premi Proponi smistamento per applicarlo.`, ok: true });
  }

  async function removePair(id: string) {
    if (!(await pairAction({ action: "pair_remove", id }))) return;
    setPairs((current) => current.filter((p) => p.id !== id));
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
      <div className="print:hidden">
      <PageHeader
        title="Smistamento TUTTI"
        subtitle="Arrivi collettivi: quali hotel e quanti passeggeri carica ogni autista al porto. I nomi li controlla l'assistente."
        breadcrumbs={[{ label: "Operativo", href: "/piano-giorno" }, { label: "Smistamento" }]}
      />
      </div>

      {migrationMissing ? <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Per salvare va applicata la migrazione 0318.</p> : null}
      {message ? <p className={`mb-3 rounded-lg px-3 py-2 text-sm print:hidden ${message.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{message.text}</p> : null}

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
            <SectionCard title={`Hotel · ${boardedTotal} imbarcati su ${event.pax} prenotati`}>
              <p className="mb-2 text-xs text-slate-500">Scrivi gli imbarcati verificati dalle assistenti di porto. Vuoto = vale il prenotato. Le prenotazioni non cambiano.</p>
              <table className="w-full table-auto text-sm">
                <thead><tr className="text-left text-xs text-slate-500">
                  <th className="pb-1 font-medium">Hotel</th><th className="pb-1 text-right font-medium">Prenotati</th>
                  <th className="pb-1 text-right font-medium">Imbarcati</th><th className="pb-1 text-right font-medium">Stato</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {loads.map((l) => {
                    const left = check.remainingByLoad.get(l.id) ?? l.pax;
                    const typed = boarded.find((entry) => entry.loadId === l.id);
                    return (
                      <tr key={l.id}>
                        <td className="py-1.5 pr-2">
                          <span className="font-semibold text-slate-800">{l.label}</span>
                          {l.zone ? <span className="ml-2 text-xs text-slate-500">{l.zone}</span> : null}
                          {l.manual ? (
                            <button type="button" className="ml-2 text-xs text-slate-400 hover:text-red-600" aria-label={`Togli ${l.label}`} onClick={() => removeManualHotel(l.id)}>✕</button>
                          ) : null}
                        </td>
                        <td className="py-1.5 text-right text-slate-500">{l.manual ? "—" : l.booked}</td>
                        <td className="py-1.5 text-right">
                          <input type="number" min="0" max="500" aria-label={`Imbarcati ${l.label}`}
                            className={`w-16 rounded border px-1 py-0.5 text-right font-bold ${typed && typed.boarded !== l.booked ? "border-amber-400 bg-amber-50" : "border-slate-200"}`}
                            value={typed ? typed.boarded : ""} placeholder={String(l.booked)} onChange={(e) => setBoardedFor(l, e.target.value)} />
                        </td>
                        <td className="py-1.5 text-right">
                          {l.pax === 0 ? <span className="text-xs text-slate-400">nessuno</span> : (
                            <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${left === 0 ? "bg-emerald-100 text-emerald-800" : left > 0 ? "bg-amber-100 text-amber-800" : "bg-red-100 text-red-800"}`}>
                              {left === 0 ? "assegnato" : left > 0 ? `${left} da assegnare` : `${-left} in più`}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-2 text-xs">
                <label className="min-w-[200px] flex-1 font-semibold text-slate-500">Hotel imbarcato non prenotato
                  <input list="smistamento-hotel-list" className="input-saas mt-1 block w-full" placeholder="Cerca nell'anagrafica…"
                    value={newHotel.name} onChange={(e) => setNewHotel((h) => ({ ...h, name: e.target.value }))} />
                </label>
                <datalist id="smistamento-hotel-list">
                  {hotelRegistry.map((hotel) => <option key={hotel.id} value={hotel.name}>{hotel.zone ?? ""}</option>)}
                </datalist>
                <label className="font-semibold text-slate-500">Imbarcati
                  <input type="number" min="1" max="500" className="input-saas mt-1 block w-20 text-right"
                    value={newHotel.pax} onChange={(e) => setNewHotel((h) => ({ ...h, pax: e.target.value }))} />
                </label>
                <button type="button" className="rounded-lg border border-blue-200 px-3 py-2 font-semibold text-blue-700 hover:bg-blue-50" onClick={addManualHotel}>+ Aggiungi</button>
              </div>
            </SectionCard>
            <SectionCard title={`Autisti al porto (${team.length} · ${teamSeats} posti)`}>
              <p className="mb-2 text-xs text-slate-500">Scegli chi va al porto e correggi i posti del mezzo di oggi. I posti vengono dal mezzo assegnato in Disponibilità all&apos;orario dell&apos;arrivo; se manca, dall&apos;ultimo smistamento, dalla scheda autista o dal mezzo guidato più spesso; altrimenti {DEFAULT_SEATS}. In grigio chi non è disponibile.</p>
              <div className="flex flex-wrap gap-2">
                {[...allDrivers].sort((a, b) => (a.available === false ? 1 : 0) - (b.available === false ? 1 : 0) || a.name.localeCompare(b.name, "it")).map((d) => {
                  const member = team.find((t) => t.id === d.id);
                  const dayVehicle = vehicleAtTime(d.day_vehicles ?? [], event.time);
                  const off = d.available === false;
                  return (
                    <span key={d.id} className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs ${member ? "border-blue-300 bg-blue-50" : off ? "border-slate-100 bg-slate-50 text-slate-400" : "border-slate-200"}`}>
                      <label className="flex cursor-pointer items-center gap-1 font-semibold">
                        <input type="checkbox" checked={Boolean(member)} onChange={() => toggleDriver(d)} />{d.name}
                      </label>
                      {off ? <span className="text-[10px]">non disp.</span> : dayVehicle ? <span className="text-[10px] text-slate-500">{dayVehicle.label}</span> : null}
                      {member ? (
                        <input type="number" min="1" max="120" aria-label={`Posti ${d.name}`} className="w-12 rounded border border-slate-200 px-1 text-right"
                          title={dayVehicle ? `Posti da Disponibilità: ${dayVehicle.label}` : d.capacity_source ? `Posti da: ${d.capacity_source}` : `Posti non indicati: si usano ${DEFAULT_SEATS}`}
                          value={member.capacity ?? ""} placeholder={String(DEFAULT_SEATS)} onChange={(e) => setSeats(d.id, e.target.value)} />
                      ) : null}
                    </span>
                  );
                })}
              </div>
              <label className="mt-3 flex items-center gap-2 text-xs text-slate-600">
                Mezzi grandi (solo casi estremi) oltre
                <input type="number" min="1" max="120" className="w-14 rounded border border-slate-200 px-1 text-right"
                  value={maxPortSeats} onChange={(e) => setMaxPortSeats(Math.max(1, Math.min(120, Math.trunc(Number(e.target.value) || 26))))} />
                posti: si fermano lontano dallo sbarco e si riempiono per ultimi.
              </label>
              {teamSeats < boardedTotal && team.length > 0 ? (
                <p className="mt-2 text-xs font-semibold text-red-700">Posti insufficienti: {teamSeats} posti per {boardedTotal} imbarcati.</p>
              ) : null}
            </SectionCard>
          </div>

          <SectionCard title="Hotel vicini (stesso autista)" className="mb-4 print:hidden">
            <p className="mb-2 text-xs text-slate-500">Coppie di hotel collegati da una strada che conviene far portare allo stesso autista (es. Carlo Magno ↔ La Villa). Valgono per tutti gli smistamenti.</p>
            {pairsMissing ? <p className="mb-2 text-xs text-amber-800">Per salvare le coppie va applicata la migrazione 0320.</p> : null}
            <div className="mb-2 flex flex-wrap gap-2">
              {pairs.length === 0 ? <span className="text-xs text-slate-400">Nessuna coppia.</span> : pairs.map((p) => (
                <span key={p.id} className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs font-semibold ${loads.some((l) => hotelKey(l.label) === p.hotel_a) && loads.some((l) => hotelKey(l.label) === p.hotel_b) ? "border-violet-300 bg-violet-50 text-violet-800" : "border-slate-200 text-slate-600"}`}>
                  {p.label_a} ↔ {p.label_b}
                  <button type="button" aria-label="Togli coppia" className="text-slate-400 hover:text-red-600" onClick={() => void removePair(p.id)}>✕</button>
                </span>
              ))}
            </div>
            <div className="grid items-center gap-2 text-xs sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]">
              <input list="smistamento-hotel-list" className="input-saas" placeholder="Primo hotel" value={newPair.a} onChange={(e) => setNewPair((p) => ({ ...p, a: e.target.value }))} />
              <span className="text-center text-base">↔</span>
              <input list="smistamento-hotel-list" className="input-saas" placeholder="Secondo hotel" value={newPair.b} onChange={(e) => setNewPair((p) => ({ ...p, b: e.target.value }))} />
              <button type="button" className="rounded-lg border border-violet-200 px-3 py-2 font-semibold text-violet-700 hover:bg-violet-50" disabled={pairsMissing} onClick={() => void addPair()}>+ Abbina</button>
            </div>
          </SectionCard>

          <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
            <button type="button" className={`${btn} bg-violet-600 text-white hover:bg-violet-700`} disabled={team.length === 0 || busy} onClick={() => void propose()}>Proponi smistamento</button>
            <button type="button" className={`${btn} bg-blue-600 text-white hover:bg-blue-700`} disabled={busy || migrationMissing || !dirty} onClick={() => void save()}>Salva</button>
            <button type="button" className={`${btn} border border-slate-200 text-slate-700 hover:bg-slate-50`} disabled={splits.length === 0} onClick={() => void copyWhatsApp()}>Copia per WhatsApp</button>
            <button type="button" className={`${btn} border border-slate-200 text-slate-700 hover:bg-slate-50`} disabled={splits.length === 0} onClick={() => window.print()}>Stampa</button>
            <span className="text-sm text-slate-500">
              {check.unassignedPax > 0 ? `${check.unassignedPax} pax da assegnare` : splits.length ? "Tutti i passeggeri assegnati" : ""}
              {dirty ? " · modifiche non salvate" : ""}
            </span>
          </div>

          {differences.length > 0 ? (
            <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 print:hidden">
              <p className="font-semibold">Imbarcati diversi dai prenotati (solo informativo)</p>
              <ul className="mt-1 list-disc pl-5">{differences.map((line) => <li key={line}>{line}</li>)}</ul>
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 print:hidden">
            {team.map((driver) => {
              const total = check.loadByDriver.get(driver.id) ?? 0;
              const over = check.overCapacity.includes(driver.id);
              return (
                <div key={driver.id} className={`rounded-xl border bg-white ${over ? "border-red-300" : "border-slate-200"}`}>
                  <div className="flex items-center justify-between rounded-t-xl bg-yellow-300 px-3 py-1.5">
                    <strong className="uppercase text-slate-900">{driver.name}
                      {seatsOf(driver) > maxPortSeats ? <span className="ml-2 rounded bg-white/70 px-1 text-[10px] font-semibold normal-case text-amber-800">mezzo grande · lontano dallo sbarco</span> : null}
                    </strong>
                    <span className={`text-xs font-bold ${over ? "text-red-700" : "text-slate-800"}`}>{total}/{seatsOf(driver)}</span>
                  </div>
                  <ul className="divide-y divide-slate-100">
                    {splits.map((split, index) => split.driverId !== driver.id ? null : (
                      <li key={index} className="flex items-center gap-2 px-2 py-1.5">
                        <select className="min-w-0 flex-1 rounded border border-slate-200 px-1 py-1 text-sm font-semibold uppercase print:border-0 print:appearance-none" value={split.loadId}
                          onChange={(e) => { const l = loads.find((x) => x.id === e.target.value); if (l) updateSplit(index, { loadId: l.id, loadLabel: l.label }); }}>
                          {loads.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                          {loads.some((l) => l.id === split.loadId) ? null : <option value={split.loadId}>{split.loadLabel}</option>}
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
          {/* Foglio di stampa: come la griglia Excel di Mario, nomi completi. */}
          {printRoot ? createPortal(
          <div id="smistamento-print" className="hidden print:block">
            {/* In stampa resta solo questo foglio: il resto della pagina (menu,
                intestazione del gestionale) viene nascosto. */}
            <style>{`@page { size: A4 landscape; margin: 10mm; }
              @media print { body > *:not(#smistamento-print) { display: none !important; } html, body { background: #fff !important; } }
              #smistamento-print, #smistamento-print * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }`}</style>
            <div className="smist-print">
              <div className="mb-4 flex items-center justify-between gap-4 border-b-2 border-slate-900 pb-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- logo in stampa, nessuna ottimizzazione */}
                <img src="/brand/logo-ischia-transfer-print.png" alt="Ischia Transfer Service" className="h-14 w-auto" />
                <h1 className="flex-1 text-2xl font-black italic uppercase tracking-tight">Smistamento {event.time} {event.port.replace(/^porto\s+/i, "")}</h1>
                <span className="text-sm font-semibold">{date.split("-").reverse().join("/")} · {event.company} · {boardedTotal} pax</span>
              </div>
              <div className="grid grid-cols-4 gap-x-5 gap-y-5">
                {team.filter((driver) => splits.some((sp) => sp.driverId === driver.id && sp.pax > 0)).map((driver) => {
                  const mine = splits.filter((sp) => sp.driverId === driver.id && sp.pax > 0);
                  const total = mine.reduce((sum, sp) => sum + sp.pax, 0);
                  const blank = Math.max(0, 4 - mine.length);
                  return (
                    <table key={driver.id} className="w-full break-inside-avoid border-collapse border border-slate-800 text-[13px]">
                      <thead>
                        <tr>
                          <th style={{ background: "#fde047", color: "#0f172a" }} className="border border-slate-800 px-2 py-1 text-left text-sm font-black uppercase">{driver.name}</th>
                          <th style={{ background: "#fde047", color: "#0f172a" }} className="w-16 whitespace-nowrap border border-slate-800 px-2 py-1 text-right text-xs font-bold">{total}/{seatsOf(driver)}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {mine.map((sp, index) => (
                          <tr key={index}>
                            <td className="border border-slate-800 px-2 py-1 font-bold uppercase leading-tight">{shortHotelName(sp.loadLabel)}</td>
                            <td className="border border-slate-800 px-2 py-1 text-right text-base font-black">{sp.pax}</td>
                          </tr>
                        ))}
                        {Array.from({ length: blank }).map((_, index) => (
                          <tr key={`b${index}`}><td className="border border-slate-800 px-2 py-1">&nbsp;</td><td className="border border-slate-800" /></tr>
                        ))}
                      </tbody>
                    </table>
                  );
                })}
              </div>
              {check.unassignedPax > 0 ? <p className="mt-4 text-sm font-bold">Da assegnare: {check.unassignedPax} pax</p> : null}
            </div>
          </div>, printRoot) : null}
          {team.length === 0 ? <p className="text-sm text-slate-500 print:hidden">Scegli gli autisti al porto, poi premi &quot;Proponi smistamento&quot; o aggiungi gli hotel a mano.</p> : null}
        </>
      )}
    </section>
  );
}
