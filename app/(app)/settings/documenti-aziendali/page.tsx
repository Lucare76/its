"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DateInput, PageHeader, SectionCard } from "@/components/ui";
import { getToken, supabase } from "@/lib/supabase/client";
import { VEHICLE_DOCUMENT_MAX_MB } from "@/lib/vehicle-document-limits";
import {
  COMPANY_DOC_LABEL, COMPANY_DOC_TYPES, companyDocStatus, daysBetween,
  type CompanyDocStatus, type CompanyDocType,
} from "@/lib/company-documents";

type Doc = {
  id: string; doc_type: CompanyDocType; title: string; issued_on: string | null; expiry_date: string | null;
  note: string | null; document_name: string | null; document_path: string | null; archived_at: string | null;
};
type Form = { id?: string; doc_type: CompanyDocType; title: string; issued_on: string; expiry_date: string; note: string };

const MAX_BYTES = VEHICLE_DOCUMENT_MAX_MB * 1024 * 1024;
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fmtDate = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("it-IT") : "—");
const emptyForm = (): Form => ({ doc_type: "durc", title: COMPANY_DOC_LABEL.durc, issued_on: "", expiry_date: "", note: "" });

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
    const payload = { ...form, issued_on: form.issued_on || null, expiry_date: form.expiry_date || null, note: form.note || null };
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
        subtitle="DURC, REN, visura camerale e altri documenti con scadenza. Avviso email 20 giorni prima, 7 giorni prima e il giorno della scadenza."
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
                setForm((f) => (f ? { ...f, doc_type: type, title: !f.title || f.title === COMPANY_DOC_LABEL[f.doc_type] ? COMPANY_DOC_LABEL[type] : f.title } : f));
              }}>
                {COMPANY_DOC_TYPES.map((t) => <option key={t} value={t}>{COMPANY_DOC_LABEL[t]}</option>)}
              </select>
            </label>
            <label className={`${label} sm:col-span-2`}>Nome *
              <input className={input} value={form.title} maxLength={120} onChange={(e) => setForm((f) => (f ? { ...f, title: e.target.value } : f))} />
            </label>
            <label className={label}>Rilasciato il
              <DateInput className={input} value={form.issued_on} onChange={(iso) => setForm((f) => (f ? { ...f, issued_on: iso } : f))} />
            </label>
            <label className={label}>Scadenza
              <DateInput className={input} value={form.expiry_date} onChange={(iso) => setForm((f) => (f ? { ...f, expiry_date: iso } : f))} />
            </label>
            <label className={label}>File (PDF o foto)
              <input className={input} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
            <label className={`${label} sm:col-span-3`}>Nota
              <input className={input} value={form.note} maxLength={500} onChange={(e) => setForm((f) => (f ? { ...f, note: e.target.value } : f))} />
            </label>
          </div>
          <p className="mt-2 text-xs text-slate-500">Senza scadenza non partono avvisi. Al rinnovo aggiorna la scadenza e carica il nuovo file: gli avvisi ripartono da soli.</p>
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
                        <p className="text-xs text-slate-500">{COMPANY_DOC_LABEL[d.doc_type]}{d.issued_on ? ` · rilasciato ${fmtDate(d.issued_on)}` : ""}{d.note ? ` · ${d.note}` : ""}</p>
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {fmtDate(d.expiry_date)}
                        {left !== null ? <p className="text-xs text-slate-500">{left > 0 ? `tra ${left} gg` : left === 0 ? "oggi" : `da ${-left} gg`}</p> : null}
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
                          <button type="button" disabled={busy} className={`${btn} border border-slate-200 text-slate-600 hover:bg-slate-50`}
                            onClick={() => { setForm({ id: d.id, doc_type: d.doc_type, title: d.title, issued_on: d.issued_on ?? "", expiry_date: d.expiry_date ?? "", note: d.note ?? "" }); setFile(null); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Modifica</button>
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
