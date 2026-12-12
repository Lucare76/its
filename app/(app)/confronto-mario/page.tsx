"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateInput, PageHeader, SectionCard } from "@/components/ui";
import { getToken } from "@/lib/supabase/client";
import { GiornataPerAutista, type ExtraPlanService } from "./giornata-per-autista";
import { EXTERNAL_COMPANY, countExternalRows, applyDriverAliases, autoDriverAliases, normText, parseMarioSheet, formatPassengerCoverage, type ComparableService, type ComparisonLine, type MarioRow } from "@/lib/mario-comparison";
import type { VroomPassengerCoverage } from "@/lib/vroom-input";

type Line = ComparisonLine & {
  service: { time: string | null; customer_name: string | null; hotel_name: string | null; pax: number | null } | null;
};
type Result = {
  lines: Line[]; comparable: number; sameDriver: number; sameGiro: number; pairsMario: number; pairsFound: number;
  unmatchedRows: MarioRow[]; excludedTutti: number; giroMap: Array<{ mario: string; plan: string; shared: number }>;
};
type Plan = { id: string; generated_at: string; services_count: number; status: string } | null;

const ALIAS_KEY = "confronto-mario-alias";
const PLAN_STATUS_LABEL: Record<string, string> = {
  auto_safe: "proposto (sicuro)",
  review: "proposto (da rivedere)",
  manual: "assegnazione già esistente",
  locked: "bloccato",
  assente: "non nel piano",
  unresolved_senza_autista: "senza autista: nessun candidato",
  review_senza_autista: "senza autista: da rivedere",
  manual_senza_autista: "senza autista (TUTTI/manuale)",
  gruppo_diviso: "gruppo diviso su più mezzi (proposta)",
  vroom: "proposto da VROOM",
  copertura_parziale: "copertura parziale",
};
const pct = (part: number, total: number) => (total > 0 ? `${Math.round((part / total) * 100)}%` : "—");

function loadSavedAliases(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(ALIAS_KEY) ?? "{}") as Record<string, string>; } catch { return {}; }
}

export default function ConfrontoMarioPage() {
  const [date, setDate] = useState("2026-10-18");
  const [drivers, setDrivers] = useState<string[]>([]);
  const [plan, setPlan] = useState<Plan>(null);
  const [rows, setRows] = useState<MarioRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [aliases, setAliases] = useState<Record<string, string | null>>({});
  const [result, setResult] = useState<Result | null>(null);
  const [totals, setTotals] = useState<{ services_total: number; services_unmatched: number } | null>(null);
  const [planStatus, setPlanStatus] = useState<Record<string, number>>({});
  const [planReasons, setPlanReasons] = useState<Array<[string, number]>>([]);
  const [partialServices, setPartialServices] = useState<Array<{ id: string; service: ComparableService | null; coverage: VroomPassengerCoverage }>>([]);
  const [extraPlan, setExtraPlan] = useState<ExtraPlanService[]>([]);
  const [view, setView] = useState<"autisti" | "servizi">("autisti");
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState<"attuale" | "vroom">("attuale");
  const [vroomInfo, setVroomInfo] = useState<{ matrix_source: string; duration_ms: number; vehicles_count: number } | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const auth = useCallback(async () => ({ Authorization: `Bearer ${await getToken()}` }), []);

  const loadInfo = useCallback(async (day: string) => {
    const res = await fetch(`/api/ops/confronto-mario?date=${day}`, { headers: await auth(), cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { setMessage({ text: json.error ?? "Caricamento non riuscito.", ok: false }); return; }
    setDrivers(json.drivers ?? []);
    setPlan(json.plan ?? null);
  }, [auth]);

  useEffect(() => { setResult(null); void loadInfo(date); }, [date, loadInfo]);

  const excelNames = useMemo(() => [...new Set(rows.flatMap((row) => row.drivers))].sort(), [rows]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setResult(null);
    try {
      const XLSX = await import("xlsx");
      const book = XLSX.read(await file.arrayBuffer());
      const sheet = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, raw: true });
      const parsed = parseMarioSheet(sheet, drivers);
      if (parsed.length === 0) { setMessage({ text: "Nel file non trovo la riga con 'autista' e 'inizio': serve la lista servizi di Mario con gli autisti.", ok: false }); return; }
      setRows(parsed);
      setFileName(file.name);
      const names = [...new Set(parsed.flatMap((row) => row.drivers))];
      setAliases(autoDriverAliases(names, drivers, loadSavedAliases()));
      setMessage({ text: `${parsed.length} righe lette (${parsed.filter((r) => r.tutti).length} TUTTI, escluse dal confronto).`, ok: true });
    } catch {
      setMessage({ text: "File non leggibile: serve un Excel (.xlsx).", ok: false });
    }
  }

  function setAlias(name: string, value: string) {
    const key = normText(name);
    setAliases((current) => ({ ...current, [key]: value || null }));
    try {
      const saved = loadSavedAliases();
      if (value) saved[key] = value; else delete saved[key];
      localStorage.setItem(ALIAS_KEY, JSON.stringify(saved));
    } catch { /* memoria del browser non disponibile: alias solo per questa sessione */ }
  }

  async function generatePlan() {
    if (plan && !window.confirm(`Esiste già un piano per il ${date.split("-").reverse().join("/")}. Rigenerarlo? È solo una proposta: le assegnazioni non cambiano.`)) return;
    setBusy(true);
    const res = await fetch("/api/ops/piano-giorno/assignment-plan", {
      method: "POST", headers: { "Content-Type": "application/json", ...(await auth()) }, body: JSON.stringify({ date }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok || json.ok === false) { setMessage({ text: json.error ?? "Piano non generato.", ok: false }); return; }
    await loadInfo(date);
    setMessage({ text: "Piano dell'Assegnazione Intelligente pronto (solo proposta, niente confermato).", ok: true });
  }

  async function compare() {
    setBusy(true);
    const res = await fetch("/api/ops/confronto-mario", {
      method: "POST", headers: { "Content-Type": "application/json", ...(await auth()) },
      body: JSON.stringify({ date, rows: applyDriverAliases(rows, aliases), engine }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (json.need_plan) { setMessage({ text: "Per questa data non c'è ancora un piano dell'Assegnazione Intelligente: generalo prima.", ok: false }); return; }
    if (!res.ok) { setMessage({ text: json.error ?? "Confronto non riuscito.", ok: false }); return; }
    setResult(json.result);
    setTotals({ services_total: json.services_total, services_unmatched: json.services_unmatched });
    setPlanStatus(json.plan_status ?? {});
    setPlanReasons(json.plan_reasons ?? []);
    setPartialServices(json.partial_services ?? []);
    setExtraPlan(json.extra_plan ?? []);
    setVroomInfo(json.vroom ?? null);
    setMessage(null);
  }

  const missingAliases = excelNames.filter((name) => !aliases[normText(name)]);
  const lines = result ? result.lines.filter((line) => line.serviceId && (!onlyDiff || !line.sameGiro)) : [];
  const btn = "inline-flex min-h-9 items-center justify-center rounded-lg px-3 text-sm font-semibold disabled:opacity-50";

  return (
    <section className="page-section">
      <PageHeader
        title="Confronto con Mario"
        subtitle="La lista servizi di Mario con gli autisti contro il piano dell'Assegnazione Intelligente dello stesso giorno. Sola lettura: non cambia nessuna assegnazione."
        breadcrumbs={[{ label: "Operativo", href: "/piano-giorno" }, { label: "Confronto con Mario" }]}
      />
      {message ? <p className={`mb-3 rounded-lg px-3 py-2 text-sm ${message.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{message.text}</p> : null}

      <SectionCard title="1. Giornata e lista di Mario" className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold text-slate-500">Data
            <DateInput className="input-saas mt-1 block" value={date} onChange={(iso) => { if (iso) setDate(iso); }} />
          </label>
          <label className="text-xs font-semibold text-slate-500">Lista servizi di Mario (.xlsx, con la colonna autista)
            <input type="file" accept=".xlsx,.xls" className="input-saas mt-1 block" onChange={(e) => void onFile(e.target.files?.[0])} />
          </label>
          {fileName ? <span className="pb-2 text-xs text-slate-500">{fileName} · {rows.length} righe</span> : null}
        </div>
      </SectionCard>

      {excelNames.length > 0 ? (
        <SectionCard title="2. Autisti della lista → autisti del gestionale" className="mb-4">
          <p className="mb-2 text-xs text-slate-500">Abbina i nomi dell&apos;Excel (es. KMARIO, ZMARIO) agli autisti del gestionale. Le scelte restano salvate in questo browser.</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {excelNames.map((name) => {
              const value = aliases[normText(name)] ?? "";
              return (
                <label key={name} className={`rounded-lg border px-2 py-1.5 text-xs font-semibold ${value ? "border-slate-200" : "border-amber-300 bg-amber-50"}`}>
                  {name}
                  <select className="input-saas mt-1 block w-full" value={value} onChange={(e) => setAlias(name, e.target.value)}>
                    <option value="">— scegli —</option>
                    <option value={EXTERNAL_COMPANY}>Ditta esterna (escludi dal confronto)</option>
                    {drivers.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </label>
              );
            })}
          </div>
          {countExternalRows(rows, aliases) > 0 ? <p className="mt-2 text-xs text-slate-500">{countExternalRows(rows, aliases)} righe date a ditte esterne: escluse dal confronto.</p> : null}
          {missingAliases.length > 0 ? <p className="mt-2 text-xs font-semibold text-amber-800">Da abbinare: {missingAliases.join(", ")}. Senza abbinamento quei servizi non risultano mai &quot;stesso autista&quot;.</p> : null}
        </SectionCard>
      ) : null}

      <SectionCard title="3. Piano dell'Assegnazione Intelligente" className="mb-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {plan ? (
            <span>Piano del {new Date(plan.generated_at).toLocaleString("it-IT")} · {plan.services_count} servizi</span>
          ) : <span className="text-amber-800">Nessun piano per questa data.</span>}
          <button type="button" className={`${btn} border border-violet-200 text-violet-700 hover:bg-violet-50`} disabled={busy} onClick={() => void generatePlan()}>
            {plan ? "Rigenera piano" : "Genera piano"}
          </button>
          <span className="text-xs text-slate-500">È solo una proposta: le assegnazioni vere non cambiano finché non la confermi nel Piano del Giorno.</span>
        </div>
        <p className="mt-2 text-xs text-slate-500">Il piano usa la Disponibilità del giorno: se quel giorno un autista o un mezzo era diverso da quanto segnato, il confronto ne risente.</p>
      </SectionCard>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="text-xs font-semibold text-slate-500">Motore
          <select className="input-saas mt-1 block" value={engine} onChange={(e) => { setEngine(e.target.value as "attuale" | "vroom"); setResult(null); }}>
            <option value="attuale">Attuale (piano salvato)</option>
            <option value="vroom">VROOM (prova, calcolato al momento)</option>
          </select>
        </label>
        <button type="button" className={`${btn} mt-4 bg-blue-600 text-white hover:bg-blue-700`} disabled={busy || rows.length === 0 || (engine === "attuale" && !plan)} onClick={() => void compare()}>
          {busy && engine === "vroom" ? "VROOM sta calcolando…" : "Confronta"}
        </button>
        {engine === "vroom" ? <span className="mt-4 text-xs text-slate-500">VROOM non salva niente: il piano salvato e le assegnazioni non cambiano.</span> : null}
        {result && vroomInfo && engine === "vroom" ? (
          <span className="mt-4 text-xs text-slate-500">VROOM: {vroomInfo.vehicles_count} mezzi · tempi {vroomInfo.matrix_source === "osrm" ? "stradali reali" : "stimati"} · {(vroomInfo.duration_ms / 1000).toFixed(1)} s</span>
        ) : null}
      </div>

      {result ? (
        <>
          {partialServices.length > 0 ? (
            <SectionCard title="Gruppi non interamente coperti da VROOM" className="mb-4">
              <ul className="space-y-1 text-sm">
                {partialServices.map(({ id, service, coverage }) => (
                  <li key={id} className="text-amber-900">
                    {[service?.time, service?.customer_name || service?.hotel_name].filter(Boolean).join(" · ") || "Servizio"}: <strong>{formatPassengerCoverage(coverage)}</strong>
                  </li>
                ))}
              </ul>
            </SectionCard>
          ) : null}
          <div className="mb-4 grid gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-violet-200 bg-violet-50 p-3">
              <p className="text-xs font-semibold text-violet-700">Stessi giri</p>
              <p className="text-2xl font-bold text-violet-900">{pct(result.sameGiro, result.comparable)}</p>
              <p className="text-xs text-violet-700">{result.sameGiro} su {result.comparable} servizi</p>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-3">
              <p className="text-xs font-semibold text-blue-700">Coppie di Mario ritrovate</p>
              <p className="text-2xl font-bold text-blue-900">{pct(result.pairsFound, result.pairsMario)}</p>
              <p className="text-xs text-blue-700">{result.pairsFound} su {result.pairsMario} coppie</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <p className="text-xs font-semibold text-slate-500">Stesso autista</p>
              <p className="text-2xl font-bold text-slate-900">{pct(result.sameDriver, result.comparable)}</p>
              <p className="text-xs text-slate-500">{result.sameDriver} su {result.comparable}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <p className="text-xs font-semibold text-slate-500">Non confrontabili</p>
              <p className="text-2xl font-bold text-slate-900">{result.unmatchedRows.length}</p>
              <p className="text-xs text-slate-500">righe senza servizio · {result.excludedTutti} TUTTI escluse{totals ? ` · ${totals.services_unmatched} servizi del gestionale non in lista` : ""}</p>
            </div>
          </div>
          {Object.keys(planStatus).length > 0 ? (
            <div className="mb-3 rounded-xl border border-slate-200 bg-white p-3 text-sm">
              <p className="mb-1 text-xs font-semibold text-slate-500">Cosa ha fatto il piano sui servizi confrontati</p>
              <div className="flex flex-wrap gap-2">
                {Object.entries(planStatus).sort((a, b) => b[1] - a[1]).map(([key, count]) => (
                  <span key={key} className={`rounded-full px-2 py-0.5 text-xs font-semibold ${key.includes("senza") || key === "assente" ? "bg-red-50 text-red-800" : key === "copertura_parziale" ? "bg-amber-100 text-amber-900" : key === "manual" ? "bg-slate-100 text-slate-700" : "bg-emerald-50 text-emerald-800"}`}>
                    {PLAN_STATUS_LABEL[key] ?? key}: {count}
                  </span>
                ))}
              </div>
              {planReasons.length > 0 ? (
                <ul className="mt-2 space-y-0.5 text-xs text-slate-700">
                  {planReasons.map(([why, count]) => <li key={why}><strong>{count}×</strong> {why}</li>)}
                </ul>
              ) : null}
              <p className="mt-1 text-xs text-slate-500">Se gran parte è &quot;senza autista&quot;, il confronto misura i buchi del piano (di solito Disponibilità del giorno), non le sue scelte.</p>
            </div>
          ) : null}
          <p className="mb-4 text-xs text-slate-500">
            &quot;Stessi giri&quot; è la misura principale: a parità di mezzo il nome dell&apos;autista è quasi arbitrario, conta che i servizi siano raggruppati come li raggruppa Mario.
            &quot;Coppie ritrovate&quot;: delle coppie di servizi che Mario dà allo stesso autista, quante sono insieme anche nel piano.
          </p>

          <SectionCard title="Giri: autista di Mario → autista del piano" className="mb-4">
            <div className="flex flex-wrap gap-2 text-xs">
              {result.giroMap.map((g) => <span key={g.mario} className="rounded-full border border-slate-200 px-2 py-1"><strong>{g.mario}</strong> → {g.plan} ({g.shared} servizi)</span>)}
            </div>
          </SectionCard>

          <div className="mb-3 inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
            {([["autisti", "Giornata per autista"], ["servizi", "Elenco servizi"]] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setView(key)}
                className={`rounded-md px-3 py-1.5 font-semibold ${view === key ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}>{label}</button>
            ))}
          </div>

          {view === "autisti" ? (
            <SectionCard title="Giornata per autista: Mario a sinistra, piano a destra" className="mb-4">
              <GiornataPerAutista lines={result.lines} extraPlan={extraPlan} giroMap={result.giroMap} />
            </SectionCard>
          ) : null}

          {view === "servizi" ? <SectionCard
            title={`Servizi (${lines.length})`}
            actions={<label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />Solo differenze</label>}
            className="mb-4"
          >
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full table-auto text-sm">
                <thead className="sticky top-0 z-10 bg-white shadow-[0_1px_0_0_rgb(226_232_240)]">
                  <tr className="text-left text-xs text-slate-500">
                    <th className="px-2 py-2">Ora</th><th className="px-2 py-2">Servizio (lista Mario)</th><th className="px-2 py-2">Pax</th>
                    <th className="px-2 py-2">Mario</th><th className="px-2 py-2">Piano</th><th className="px-2 py-2">Esito</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line) => (
                    <tr key={line.row.rowNumber}>
                      <td className="whitespace-nowrap px-2 py-1.5">{line.row.time}</td>
                      <td className="px-2 py-1.5"><span className="font-semibold">{line.row.nominativo || line.row.cliente}</span><span className="block text-xs text-slate-500">{line.row.da} → {line.row.a}</span></td>
                      <td className="px-2 py-1.5">{line.row.pax ?? ""}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-semibold">{line.row.drivers.join(" + ")}</td>
                      <td className="whitespace-nowrap px-2 py-1.5">{line.planDriver ?? <span className="text-red-700">non assegnato</span>}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-xs">
                        {line.partialCoverage ? <span className="rounded-full bg-amber-100 px-2 py-0.5 font-bold text-amber-900">{formatPassengerCoverage(line.partialCoverage)}</span>
                          : line.sameGiro ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800">stesso giro</span>
                          : line.sameDriver ? <span className="rounded-full bg-blue-100 px-2 py-0.5 font-bold text-blue-800">stesso autista</span>
                          : <span className="rounded-full bg-amber-100 px-2 py-0.5 font-bold text-amber-800">diverso{line.equivalentDriver ? ` (giro di ${line.equivalentDriver})` : ""}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard> : null}

          {result.unmatchedRows.length > 0 ? (
            <SectionCard title={`Righe della lista senza servizio nel gestionale (${result.unmatchedRows.length})`}>
              <ul className="text-sm">
                {result.unmatchedRows.map((row) => <li key={row.rowNumber} className="border-b border-slate-100 py-1">{row.time} · {row.nominativo || row.cliente} · {row.pax ?? "?"} pax · {row.drivers.join(" + ")}</li>)}
              </ul>
            </SectionCard>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
