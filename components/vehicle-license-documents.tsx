"use client";

import { useCallback, useEffect, useState } from "react";
import { DateInput } from "@/components/ui";
import { getToken, supabase } from "@/lib/supabase/client";
import { companyDocStatus, type CompanyDocStatus } from "@/lib/company-documents";
import { VEHICLE_DOCUMENT_MAX_BYTES, VEHICLE_DOCUMENT_MAX_MB } from "@/lib/vehicle-document-limits";

type License = {
  id: string; title: string; issued_on: string | null; expiry_date: string | null;
  document_path: string | null; document_name: string | null; archived_at: string | null;
};

const style: Record<CompanyDocStatus, string> = {
  expired: "text-red-700", critical: "text-orange-700", warning: "text-amber-700",
  ok: "text-emerald-700", none: "text-slate-500",
};

export function VehicleLicenseDocuments({ vehicleId }: { vehicleId: string }) {
  const [licenses, setLicenses] = useState<License[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<License | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("Licenza / autorizzazione NCC");
  const [issued, setIssued] = useState("");
  const [expiry, setExpiry] = useState("");
  const [file, setFile] = useState<File | null>(null);

  const request = useCallback(async (action: string, data: Record<string, unknown>) => {
    const token = await getToken();
    if (!token) throw new Error("Sessione scaduta.");
    const response = await fetch("/api/ops/company-documents", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ action, data }),
    });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error ?? "Operazione non riuscita.");
    return json;
  }, []);

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) return;
    const response = await fetch(`/api/ops/company-documents?vehicle_id=${vehicleId}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
    });
    const json = await response.json();
    if (response.ok) setLicenses(json.documents ?? []);
    else setError(json.error ?? "Licenze non disponibili.");
  }, [vehicleId]);

  useEffect(() => { void load(); }, [load]);

  function edit(doc?: License) {
    setEditing(doc ?? null);
    setTitle(doc?.title ?? "Licenza / autorizzazione NCC");
    setIssued(doc?.issued_on ?? "");
    setExpiry(doc?.expiry_date ?? "");
    setFile(null);
    setError("");
    setShowForm(true);
  }

  async function save() {
    if (!title.trim()) return setError("Inserisci il nome della licenza.");
    if (issued && expiry && expiry < issued) return setError("La scadenza precede il rilascio.");
    if (file && file.size > VEHICLE_DOCUMENT_MAX_BYTES) return setError(`File troppo grande (massimo ${VEHICLE_DOCUMENT_MAX_MB} MB).`);
    setBusy(true); setError("");
    try {
      const saved = await request(editing ? "update" : "create", {
        ...(editing ? { id: editing.id } : {}), vehicle_id: vehicleId,
        doc_type: "licenza", title: title.trim(), issued_on: issued || null,
        expiry_date: expiry || null, note: null, alert_days: null,
      });
      const id = editing?.id ?? saved.id;
      if (file) {
        if (!supabase) throw new Error("Caricamento non disponibile.");
        const signed = await request("upload_url", { id, file_name: file.name, content_type: file.type || "application/octet-stream", size: file.size });
        const { error: uploadError } = await supabase.storage.from("vehicle-documents")
          .uploadToSignedUrl(signed.path, signed.token, file, { contentType: file.type });
        if (uploadError) throw uploadError;
        await request("attach", { id, path: signed.path, file_name: file.name });
      }
      setShowForm(false);
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "Errore salvataggio."); }
    finally { setBusy(false); }
  }

  async function open(id: string) {
    try {
      const result = await request("open", { id });
      window.open(result.url, "_blank", "noopener");
    } catch (e) { setError(e instanceof Error ? e.message : "File non disponibile."); }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h3 className="text-sm font-bold text-slate-700">Licenze del mezzo</h3>
          <p className="text-xs text-slate-500">Scadenze con avvisi email 20 e 7 giorni prima e il giorno stesso.</p></div>
        <button type="button" className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700" onClick={() => edit()}>+ Nuova licenza</button>
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-red-700">{error}</p>}
      {licenses.filter((doc) => !doc.archived_at).map((doc) => {
        const status = companyDocStatus(doc.expiry_date, new Date().toISOString().slice(0, 10));
        return <div key={doc.id} className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-sm">
          <div><strong>{doc.title}</strong><p className={`text-xs ${style[status]}`}>
            {doc.expiry_date ? `Scadenza ${new Date(`${doc.expiry_date}T00:00:00`).toLocaleDateString("it-IT")}` : "Scadenza non indicata"}
          </p></div>
          <div className="flex gap-3 text-xs">
            {doc.document_path && <button type="button" className="text-blue-700 underline" onClick={() => void open(doc.id)}>Apri file</button>}
            <button type="button" className="text-blue-700 underline" onClick={() => edit(doc)}>Modifica / rinnova</button>
          </div>
        </div>;
      })}
      {licenses.length === 0 && !showForm && <p className="mt-3 text-xs text-slate-500">Nessuna licenza registrata per questo mezzo.</p>}
      {showForm && <div className="mt-4 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
        <label className="text-xs font-semibold">Nome licenza<input className="input-saas mt-1 w-full" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} /></label>
        <label className="text-xs font-semibold">File PDF o foto (facoltativo)<input className="input-saas mt-1 w-full" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <label className="text-xs font-semibold">Rilasciata il<DateInput className="input-saas mt-1 w-full" value={issued} onChange={setIssued} /></label>
        <label className="text-xs font-semibold">Scadenza<DateInput className="input-saas mt-1 w-full" value={expiry} onChange={setExpiry} /></label>
        <div className="flex gap-2 sm:col-span-2">
          <button type="button" disabled={busy} onClick={() => void save()} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? "Salvataggio..." : "Salva licenza"}</button>
          <button type="button" disabled={busy} onClick={() => setShowForm(false)} className="rounded-lg border px-4 py-2 text-xs">Annulla</button>
        </div>
      </div>}
    </div>
  );
}
