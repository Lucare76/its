"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateInput, PageHeader, SectionCard } from "@/components/ui";
import { getToken, supabase } from "@/lib/supabase/client";
import { VEHICLE_DOCUMENT_MAX_MB } from "@/lib/vehicle-document-limits";
import {
  COMPANY_DOC_LABEL, COMPANY_DOC_TYPES, DEFAULT_DURATION, HOLDER_DOC_TYPES, DURATION_UNIT_LABEL, addDuration, companyDocStatus,
  daysBetween, describeAlertDays, parseAlertDaysInput,
  type CompanyDocStatus, type CompanyDocType, type DurationUnit,
} from "@/lib/company-documents";

type Doc = {
  id: string; doc_type: CompanyDocType; title: string; issued_on: string | null; expiry_date: string | null;
  note: string | null; document_name: string | null; document_path: string | null; archived_at: string | null;
  alert_days?: number[] | null;
  holder_name?: string | null; held_from?: string | null; held_to?: string | null;
};
type Form = {
  id?: string; doc_type: CompanyDocType; title: string; issued_on: string; expiry_date: string; note: string;
  expiry_mode: "date" | "duration"; duration_amount: string; duration_unit: DurationUnit;
  alert_mode: "standard" | "custom"; alert_text: string;
  holder_name: string; held_from: string; held_to: string;
};

const MAX_BYTES = VEHICLE_DOCUMENT_MAX_MB * 1024 * 1024;
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fmtDate = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("it-IT") : "—");
const durationDefaults = (type: CompanyDocType) => {
  const d = DEFAULT_DURATION[type] ?? { amount: 1, unit: "years" as DurationUnit };
  return { duration_amount: String(d.amount), duration_unit: d.unit };
};
const emptyForm = (): Form => ({
  doc_type: "durc", title: COMPANY_DOC_LABEL.durc, issued_on: "", expiry_date: "", note: "",
  expiry_mode: "duration", ...durationDefaults("durc"), alert_mode: "standard", alert_text: "30, 15, 0",
  holder_name: "", held_from: "", held_to: "",
});
const formFromDoc = (d: Doc): Form => ({
  id: d.id, doc_type: d.doc_type, title: d.title, issued_on: d.issued_on ?? "", expiry_date: d.expiry_date ?? "", note: d.note ?? "",
  expiry_mode: "date", ...durationDefaults(d.doc_type),
  alert_mode: d.alert_days && d.alert_days.length ? "custom" : "standard",
  alert_text: d.alert_days && d.alert_days.length ? d.alert_days.join(", ") : "30, 15, 0",
  holder_name: d.holder_name ?? "", held_from: d.held_from ?? "", held_to: d.held_to ?? "",
});
/** Scadenza effettiva del form: scritta a mano o calcolata da rilascio + durata. */
function formExpiry(form: Form): string {
  if (form.expiry_mode === "date") return form.expiry_date;
  return addDuration(form.issued_on, Number(form.duration_amount), form.duration_unit) ?? "";
}

const STATUS_STYLE: Record<CompanyDocStatus, { label: string; cls: string }> = {
  expired: { label: "Scaduto", cls: "bg-red-100 text-red-800" },
  critical: { label: "Entro 7 giorni", cls: "bg-orange-100 text-orange-800" },
  warning: { label: "Entro 20 giorni", cls: "bg-amber-100 text-amber-800" },
  ok: { label: "Valido", cls: "bg-emerald-100 text-emerald-800" },
  none: { label: "Senza scadenza", cls: "bg-slate-100 text-slate-600" },
};

export default function CompanyDocumentsPage() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [vehicles, setVehicles] = useState<Array<{ id: string; label: string; plate: string | null }>>([]);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const today = todayIso();

  const call = useCallback(async (action: string, data: Record<string, unknown>) => {
    const token = await getToken();
    if (!token) return { ok: false, json: { error: "Sessione scaduta." } as Record<string, unknown> };
    const res = await fetch("/api/ops/company-documents", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, data }),
    });
    return { ok: res.ok, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }, []);

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) return;
    const res = await fetch("/api/ops/company-documents", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) setMessage({ text: json.error ?? "Caricamento non riuscito.", ok: false });
    else setDocs(json.documents ?? []);
    setLoading(false);
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- caricamento iniziale dei dati
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    void getToken().then(async (token) => {
      if (!token) return;
      const res = await fetch("/api/ops/vehicles", { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) setVehicles((await res.json()).vehicles ?? []);
    });
  }, []);

  async function assignLicense(doc: Doc) {
    const vehicleId = assignments[doc.id];
    if (!vehicleId) return;
    setBusy(true);
    const result = await call("assign_vehicle", { id: doc.id, vehicle_id: vehicleId });
    setBusy(false);
    setMessage({ text: result.ok ? "Licenza spostata nella scheda del mezzo." : String(result.json.error ?? "Assegnazione non riuscita."), ok: result.ok });
    if (result.ok) await load();
  }

  async function upload(id: string, f: File): Promise<boolean> {
    if (!supabase) return false;
    if (f.size > MAX_BYTES) { setMessage({ text: `File troppo grande (massimo ${VEHICLE_DOCUMENT_MAX_MB} MB).`, ok: false }); return false; }
    const signed = await call("upload_url", { id, file_name: f.name, content_type: f.type || "application/octet-stream", size: f.size });
    if (!signed.ok) { setMessage({ text: String(signed.json.error ?? "Caricamento non disponibile."), ok: false }); return false; }
    const path = String(signed.json.path);
    const { error } = await supabase.storage.from("vehicle-documents").uploadToSignedUrl(path, String(signed.json.token), f, { contentType: f.type });
    if (error) { setMessage({ text: `Caricamento fallito: ${error.message}`, ok: false }); return false; }
    const attached = await call("attach", { id, path, file_name: f.name });
    if (!attached.ok) { setMessage({ text: String(attached.json.error ?? "Allegato non salvato."), ok: false }); return false; }
    return true;
  }

  async function save() {
    if (!form) return;
    setBusy(true);
    const alertDays = form.alert_mode === "custom" ? parseAlertDaysInput(form.alert_text) : null;
    if (form.alert_mode === "custom" && !alertDays) {
      setBusy(false);
      setMessage({ text: "Giorni di avviso non validi: scrivi numeri da 0 a 365 separati da virgola (massimo 6).", ok: false });
      return;
    }
    if (form.expiry_mode === "duration" && !formExpiry(form)) {
      setBusy(false);
      setMessage({ text: "Per calcolare la scadenza servono la data di rilascio e una durata valida.", ok: false });
      return;
    }
    const expiry = formExpiry(form);
    const payload = {
      id: form.id, doc_type: form.doc_type, title: form.title, issued_on: form.issued_on || null,
      expiry_date: expiry || null, note: form.note || null, alert_days: alertDays,
      holder_name: form.holder_name.trim() || null, held_from: form.held_from || null, held_to: form.held_to || null,
    };
    const result = await call(form.id ? "update" : "create", payload);
    let ok = result.ok;
    const id = form.id ?? String(result.json.id ?? "");
    if (ok && file && id) ok = await upload(id, file);
    setBusy(false);
    if (!result.ok) { setMessage({ text: String(result.json.error ?? "Salvataggio non riuscito."), ok: false }); return; }
    if (ok) setMessage({ text: "Documento salvato.", ok: true });
    setForm(null); setFile(null);
    await load();
  }

  async function attachTo(doc: Doc, f: File | undefined) {
    if (!f) return;
    setBusy(true);
    const ok = await upload(doc.id, f);
    setBusy(false);
    if (ok) { setMessage({ text: "File caricato.", ok: true }); await load(); }
  }

  async function open(doc: Doc) {
    const result = await call("open", { id: doc.id });
    if (result.ok) window.open(String(result.json.url), "_blank", "noopener");
    else setMessage({ text: String(result.json.error ?? "File non disponibile."), ok: false });
  }

  async function act(action: "archive" | "delete", doc: Doc, archived?: boolean) {
    if (action === "delete" && !window.confirm(`Eliminare "${doc.title}" e il file allegato? Non si può annullare.`)) return;
    setBusy(true);
    const result = await call(action, action === "archive" ? { id: doc.id, archived } : { id: doc.id });
    setBusy(false);
    setMessage({ text: result.ok ? (action === "delete" ? "Documento eliminato." : archived ? "Documento archiviato." : "Documento ripristinato.") : String(result.json.error ?? "Operazione non riuscita."), ok: result.ok });
    if (result.ok) await load();
  }

  const visible = useMemo(() => docs.filter((d) => (showArchived ? d.archived_at : !d.archived_at)), [docs, showArchived]);
  const counts = useMemo(() => {
    const active = docs.filter((d) => !d.archived_at);
    return {
      expired: active.filter((d) => companyDocStatus(d.expiry_date, today) === "expired").length,
      soon: active.filter((d) => ["critical", "warning"].includes(companyDocStatus(d.expiry_date, today))).length,
      missingFile: active.filter((d) => !d.document_path).length,
    };
  }, [docs, today]);

  const input = "input-saas mt-1 w-full";
  const label = "text-xs font-semibold text-slate-500";
  const btn = "inline-flex min-h-9 items-center justify-center rounded-lg px-3 text-sm font-semibold disabled:opacity-50";

  return (
    <section className="page-section">
      <PageHeader
        title="Documenti aziendali"
        subtitle="DURC, REN, visura, contratti, carte di credito e carburante. Avvisi email standard (20 e 7 giorni prima, giorno stesso) o personalizzati per documento."
        breadcrumbs={[{ label: "Impostazioni", href: "/settings/tenant" }, { label: "Documenti aziendali" }]}
        actions={<button type="button" className={`${btn} bg-blue-600 text-white hover:bg-blue-700`} onClick={() => { setForm(emptyForm()); setFile(null); }}>+ Nuovo documento</button>}
      />

      {message ? (
        <p className={`mb-3 rounded-lg px-3 py-2 text-sm ${message.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>{message.text}</p>
      ) : null}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-red-200 bg-red-50 p-3"><p className="text-xs font-semibold text-red-700">Scaduti</p><p className="text-2xl font-bold text-red-800">{counts.expired}</p></div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-xs font-semibold text-amber-700">In scadenza (20 giorni)</p><p className="text-2xl font-bold text-amber-800">{counts.soon}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-3"><p className="text-xs font-semibold text-slate-500">Senza file allegato</p><p className="text-2xl font-bold text-slate-800">{counts.missingFile}</p></div>
      </div>

      {form ? (
        <SectionCard title={form.id ? "Modifica documento" : "Nuovo documento"} className="mb-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className={label}>Tipo *
              <select className={input} value={form.doc_type} onChange={(e) => {
                const type = e.target.value as CompanyDocType;
                setForm((f) => (f ? {
                  ...f, doc_type: type, ...(f.id ? {} : durationDefaults(type)),
                  title: !f.title || f.title === COMPANY_DOC_LABEL[f.doc_type] ? COMPANY_DOC_LABEL[type] : f.title,
                } : f));
              }}>
                {COMPANY_DOC_TYPES.filter((t) => t !== "licenza").map((t) => <option key={t} value={t}>{COMPANY_DOC_LABEL[t]}</option>)}
              </select>
            </label>
            <label className={`${label} sm:col-span-2`}>Nome *
              <input className={input} value={form.title} maxLength={120} onChange={(e) => setForm((f) => (f ? { ...f, title: e.target.value } : f))} />
            </label>
            <label className={label}>Rilasciato il
              <DateInput className={input} value={form.issued_on} onChange={(iso) => setForm((f) => (f ? { ...f, issued_on: iso } : f))} />
            </label>
            <div className={label}>Scadenza
              <div className="mt-1 inline-flex rounded-lg border border-slate-200 p-0.5">
                {(["date", "duration"] as const).map((mode) => (
                  <button key={mode} type="button"
                    onClick={() => setForm((f) => (f ? { ...f, expiry_mode: mode, expiry_date: mode === "date" && !f.expiry_date ? formExpiry(f) : f.expiry_date } : f))}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${form.expiry_mode === mode ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}>
                    {mode === "date" ? "Data" : "Durata"}
                  </button>
                ))}
              </div>
              {form.expiry_mode === "date" ? (
                <DateInput className={input} value={form.expiry_date} onChange={(iso) => setForm((f) => (f ? { ...f, expiry_date: iso } : f))} />
              ) : (
                <>
                  <div className="mt-1 flex gap-2">
                    <input className="input-saas w-20" type="number" min="1" max="3650" step="1" value={form.duration_amount}
                      onChange={(e) => setForm((f) => (f ? { ...f, duration_amount: e.target.value } : f))} />
                    <select className="input-saas flex-1" value={form.duration_unit}
                      onChange={(e) => setForm((f) => (f ? { ...f, duration_unit: e.target.value as DurationUnit } : f))}>
                      {(Object.keys(DURATION_UNIT_LABEL) as DurationUnit[]).map((u) => <option key={u} value={u}>{DURATION_UNIT_LABEL[u]}</option>)}
                    </select>
                  </div>
                  <p className="mt-1 font-normal text-slate-600">
                    {formExpiry(form) ? <>Scade il <strong>{fmtDate(formExpiry(form))}</strong></> : "Inserisci la data di rilascio"}
                  </p>
                </>
              )}
            </div>
            <label className={label}>File (PDF o foto)
              <input className={input} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
            {HOLDER_DOC_TYPES.has(form.doc_type) ? (
              <>
                <label className={label}>In possesso di
                  <input className={input} value={form.holder_name} maxLength={120} placeholder="Nome e cognome"
                    onChange={(e) => setForm((f) => (f ? { ...f, holder_name: e.target.value } : f))} />
                </label>
                <label className={label}>In possesso dal
                  <DateInput className={input} value={form.held_from} onChange={(iso) => setForm((f) => (f ? { ...f, held_from: iso } : f))} />
                </label>
                <label className={label}>In possesso fino al
                  <DateInput className={input} value={form.held_to} onChange={(iso) => setForm((f) => (f ? { ...f, held_to: iso } : f))} />
                </label>
                <p className="text-xs text-slate-500 sm:col-span-3">Vuoto &quot;fino al&quot; = la ha ancora. Nel nome scrivi solo le ultime 4 cifre della carta, mai il numero completo.</p>
              </>
            ) : null}
            <div className={`${label} sm:col-span-3`}>Avvisi email
              <div className="mt-1 flex flex-wrap items-center gap-3 font-normal text-slate-700">
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={form.alert_mode === "standard"} onChange={() => setForm((f) => (f ? { ...f, alert_mode: "standard" } : f))} />
                  Standard (20 giorni, 7 giorni e il giorno della scadenza)
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={form.alert_mode === "custom"} onChange={() => setForm((f) => (f ? { ...f, alert_mode: "custom" } : f))} />
                  Personalizzati:
                </label>
                {form.alert_mode === "custom" ? (
                  <span className="flex items-center gap-2">
                    <input className="input-saas w-40" value={form.alert_text} placeholder="es. 60, 30, 0"
                      onChange={(e) => setForm((f) => (f ? { ...f, alert_text: e.target.value } : f))} />
                    <span className="text-xs text-slate-500">giorni prima (0 = giorno stesso), massimo 6</span>
                  </span>
                ) : null}
              </div>
              {form.alert_mode === "custom" && form.alert_text.trim() && !parseAlertDaysInput(form.alert_text) ? (
                <p className="mt-1 font-normal text-red-700">Scrivi numeri da 0 a 365 separati da virgola.</p>
              ) : null}
            </div>
            <label className={`${label} sm:col-span-3`}>Nota
              <input className={input} value={form.note} maxLength={500} onChange={(e) => setForm((f) => (f ? { ...f, note: e.target.value } : f))} />
            </label>
          </div>
          <p className="mt-2 text-xs text-slate-500">Senza scadenza non partono avvisi. Al rinnovo aggiorna rilascio e scadenza e carica il nuovo file: gli avvisi ripartono da soli.</p>
          <div className="mt-3 flex gap-2">
            <button type="button" disabled={busy || !form.title.trim()} onClick={() => void save()} className={`${btn} bg-blue-600 text-white hover:bg-blue-700`}>Salva</button>
            <button type="button" disabled={busy} onClick={() => { setForm(null); setFile(null); }} className={`${btn} border border-slate-200 text-slate-600 hover:bg-slate-50`}>Annulla</button>
          </div>
        </SectionCard>
      ) : null}

      <SectionCard
        loading={loading}
        actions={<label className="flex items-center gap-2 text-xs text-slate-600"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />Mostra archiviati</label>}
        title={showArchived ? "Archiviati" : "Documenti"}
      >
        {visible.length === 0 ? (
          <p className="text-sm text-slate-500">{showArchived ? "Nessun documento archiviato." : "Nessun documento: aggiungi DURC, REN, visura..."}</p>
        ) : (
          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-white shadow-[0_1px_0_0_rgb(226_232_240)]">
                <tr className="text-left text-xs text-slate-500">
                  <th className="px-2 py-2">Documento</th><th className="px-2 py-2">Scadenza</th><th className="px-2 py-2">Stato</th><th className="px-2 py-2">File</th><th className="px-2 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((d) => {
                  const status = companyDocStatus(d.expiry_date, today);
                  const left = d.expiry_date ? daysBetween(today, d.expiry_date) : null;
                  return (
                    <tr key={d.id} className="align-top">
                      <td className="px-2 py-2">
                        <p className="font-semibold text-slate-900">{d.title}</p>
                        {HOLDER_DOC_TYPES.has(d.doc_type) && d.holder_name ? (
                          <p className="text-xs font-semibold text-slate-700">
                            In possesso di {d.holder_name}{d.held_from ? ` dal ${fmtDate(d.held_from)}` : ""}{d.held_to ? ` al ${fmtDate(d.held_to)}` : d.held_from ? " (attuale)" : ""}
                          </p>
                        ) : null}
                        <p className="text-xs text-slate-500">{COMPANY_DOC_LABEL[d.doc_type]}{d.issued_on ? ` · rilasciato ${fmtDate(d.issued_on)}` : ""}{d.note ? ` · ${d.note}` : ""}</p>
                        {d.doc_type === "licenza" ? (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <select className="input-saas max-w-56 text-xs" value={assignments[d.id] ?? ""} onChange={(e) => setAssignments((prev) => ({ ...prev, [d.id]: e.target.value }))}>
                              <option value="">Seleziona il mezzo</option>
                              {vehicles.map((v) => <option key={v.id} value={v.id}>{v.label} {v.plate ?? ""}</option>)}
                            </select>
                            <button type="button" disabled={busy || !assignments[d.id]} className="text-xs font-semibold text-blue-700 disabled:opacity-50" onClick={() => void assignLicense(d)}>Sposta licenza al mezzo</button>
                          </div>
                        ) : null}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {fmtDate(d.expiry_date)}
                        {left !== null ? <p className="text-xs text-slate-500">{left > 0 ? `tra ${left} gg` : left === 0 ? "oggi" : `da ${-left} gg`}</p> : null}
                        {d.expiry_date ? <p className="text-[11px] text-slate-400" title="Avvisi email">🔔 {describeAlertDays(d.alert_days)}</p> : null}
                      </td>
                      <td className="px-2 py-2"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_STYLE[status].cls}`}>{STATUS_STYLE[status].label}</span></td>
                      <td className="px-2 py-2">
                        {d.document_path ? (
                          <button type="button" className="text-blue-700 underline" onClick={() => void open(d)}>{d.document_name ?? "Apri"}</button>
                        ) : (
                          <label className="cursor-pointer text-xs font-semibold text-blue-700">Carica file
                            <input type="file" className="hidden" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={busy} onChange={(e) => void attachTo(d, e.target.files?.[0])} />
                          </label>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <div className="flex flex-wrap justify-end gap-1">
                          {d.doc_type !== "licenza" && <button type="button" disabled={busy} className={`${btn} border border-slate-200 text-slate-600 hover:bg-slate-50`}
                            onClick={() => { setForm(formFromDoc(d)); setFile(null); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Modifica</button>}
                          <button type="button" disabled={busy} className={`${btn} border border-slate-200 text-slate-600 hover:bg-slate-50`} onClick={() => void act("archive", d, !d.archived_at)}>{d.archived_at ? "Ripristina" : "Archivia"}</button>
                          <button type="button" disabled={busy} className={`${btn} border border-red-200 text-red-700 hover:bg-red-50`} onClick={() => void act("delete", d)}>Elimina</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </section>
  );
}
