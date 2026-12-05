"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FUEL_PAYMENT_LABELS, FUEL_PAYMENT_METHODS, fuelPaymentLabel, type FuelPaymentMethod } from "@/lib/fuel-payment";
import { isPlausibleKmPerLiter, summarizeFuelSelection } from "@/lib/fleet-fuel-consumption";
import { DateInput, SectionCard } from "@/components/ui";
import { hasSupabaseEnv, supabase } from "@/lib/supabase/client";
import { utaNetFromGross } from "@/lib/fuel-cost";

type VehicleOption = {
  id: string;
  label: string;
  plate?: string | null;
  license_number?: string | null;
};

type FuelRecord = {
  id: string;
  vehicle_id: string | null;
  rental_plate?: string | null;
  fuel_date: string;
  liters?: number | null;
  cost?: number | null;
  gross_cost?: number | null;
  km_at_fuel?: number | null;
  fuel_type?: string | null;
  station?: string | null;
  invoice_supplier?: FuelPaymentMethod | null;
  driver_name?: string | null;
  notes?: string | null;
  approval_status: "pending" | "approved" | "rejected";
  fiscal_document_url?: string | null;
  fiscal_document_name?: string | null;
  submitted_via_qr?: boolean;
  vehicle?: VehicleOption | null;
};

type FuelDocumentModalState = {
  record: FuelRecord;
  mode: "approve" | "edit";
};

type EditModalState = {
  record: FuelRecord;
  form: {
    vehicle_id: string;
    rental_plate: string;
    fuel_date: string;
    liters: string;
    cost: string;
    cost_basis: "net" | "gross";
    km_at_fuel: string;
    fuel_type: string;
    station: string;
    invoice_supplier: string;
    driver_name: string;
    notes: string;
  };
};

type DriverOption = { id: string; full_name: string };

const PAYMENT_OPTIONS = FUEL_PAYMENT_METHODS.map((method) => (
  <option key={method} value={method}>{FUEL_PAYMENT_LABELS[method]}</option>
));

type FuelRole = "admin" | "operator" | "supervisor" | string;

async function accessToken() {
  if (!hasSupabaseEnv || !supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Valore speciale della tendina "Mezzo": mezzo a noleggio, non in flotta (solo targa). */
const RENTAL = "__noleggio__";
const normalizePlateInput = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Mezzo della flotta o targa di noleggio, come li vuole l'API. */
function vehiclePayload(vehicleId: string, rentalPlate: string) {
  return vehicleId === RENTAL
    ? { vehicle_id: null, rental_plate: normalizePlateInput(rentalPlate) }
    : { vehicle_id: vehicleId, rental_plate: null };
}
const isValidRentalPlate = (value: string) => /^[A-Z0-9]{4,10}$/.test(normalizePlateInput(value));

const EMPTY_FORM = {
  vehicle_id: "",
  rental_plate: "",
  fuel_date: new Date().toISOString().slice(0, 10),
  liters: "",
  cost: "",
  km_at_fuel: "",
  fuel_type: "diesel",
  station: "",
  invoice_supplier: "",
  driver_name: "",
  notes: "",
};

const PLACEHOLDER_FISCAL_DOCUMENT_HOSTS = new Set(["example.com", "example.org", "example.net"]);
const PAGE_SIZE = 10;

function isoDay(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Intervalli rapidi calcolati sulla data locale (Europe/Rome), non UTC.
function datePreset(preset: "this_month" | "last_month" | "this_year") {
  const today = new Date();
  if (preset === "this_month") return { from: isoDay(new Date(today.getFullYear(), today.getMonth(), 1)), to: isoDay(today) };
  if (preset === "last_month") return {
    from: isoDay(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
    to: isoDay(new Date(today.getFullYear(), today.getMonth(), 0)),
  };
  return { from: isoDay(new Date(today.getFullYear(), 0, 1)), to: isoDay(today) };
}

function fmtMoney(value: number | null | undefined) {
  return value != null ? `EUR ${value.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "-";
}

function fmtFuelCost(record: FuelRecord) {
  return record.cost == null ? "-" : `EUR ${record.cost.toLocaleString("it-IT", {
    minimumFractionDigits: record.invoice_supplier === "UTA" ? 4 : 2,
    maximumFractionDigits: record.invoice_supplier === "UTA" ? 4 : 2,
  })}`;
}

function fmtNumber(value: number | null | undefined, suffix = "") {
  return value != null ? `${value.toLocaleString("it-IT")}${suffix}` : "-";
}

function fmtDate(value: string) {
  return new Date(`${value}T00:00:00`).toLocaleDateString("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function fmtLiters(value: number) {
  return `${value.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} L`;
}

function fmtUnitPrice(record: FuelRecord) {
  if (!record.cost || !record.liters) return "-";
  return (record.cost / record.liters).toLocaleString("it-IT", {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  });
}

function normalizeFiscalDocumentUrl(raw: string | null | undefined) {
  const value = (raw ?? "").trim();
  if (!value) return { ok: true as const, url: null };
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return { ok: false as const, error: "Il documento fiscale deve usare un link http o https valido." };
    }
    if (PLACEHOLDER_FISCAL_DOCUMENT_HOSTS.has(parsed.hostname.toLowerCase())) {
      return { ok: false as const, error: "Il documento fiscale collegato è un link di esempio e va sostituito con il file reale." };
    }
    return { ok: true as const, url: parsed.toString() };
  } catch {
    return { ok: false as const, error: "Il link del documento fiscale non è valido." };
  }
}

export default function FleetFuelPage() {
  const [records, setRecords] = useState<FuelRecord[]>([]);
  const [vehicles, setVehicles] = useState<VehicleOption[]>([]);
  const [drivers, setDrivers] = useState<DriverOption[]>([]);
  const [currentRole, setCurrentRole] = useState<FuelRole>("operator");
  const [counts, setCounts] = useState({ pending: 0, approved: 0, rejected: 0 });
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "approved" | "rejected">("pending");
  const [searchQuery, setSearchQuery] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [approvedTotals, setApprovedTotals] = useState<{ count: number; cost: number; liters: number } | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [documentModal, setDocumentModal] = useState<FuelDocumentModalState | null>(null);
  const [documentModalSaving, setDocumentModalSaving] = useState(false);
  const [documentModalUrl, setDocumentModalUrl] = useState("");
  const [documentModalName, setDocumentModalName] = useState("");
  const [editModal, setEditModal] = useState<EditModalState | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [supplierRecord, setSupplierRecord] = useState<FuelRecord | null>(null);
  const [supplierChoice, setSupplierChoice] = useState<FuelPaymentMethod | "">("");
  const [supplierSaving, setSupplierSaving] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<FuelRecord | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedRecord, setSelectedRecord] = useState<FuelRecord | null>(null);
  // Rifornimenti spuntati per calcolare il consumo medio su un tratto.
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const toggleChecked = (id: string) => setCheckedIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [requestedEditId, setRequestedEditId] = useState<string | null>(null);

  const showToast = useCallback((text: string, ok: boolean) => {
    setToast({ text, ok });
    setTimeout(() => setToast(null), 3000);
  }, []);

  const load = useCallback(async () => {
    const token = await accessToken();
    if (!token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    const query = params.size > 0 ? `?${params.toString()}` : "";
    const res = await fetch(`/api/ops/fuel-entries${query}`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = await res.json().catch(() => null) as {
      ok?: boolean;
      error?: string;
      records?: FuelRecord[];
      vehicles?: VehicleOption[];
      drivers?: DriverOption[];
      truncated?: boolean;
      approved_totals?: { count: number; cost: number; liters: number };
      counts?: { pending?: number; approved?: number; rejected?: number };
      current_role?: FuelRole;
    } | null;
    if (!res.ok || !json?.ok) {
      showToast(json?.error ?? "Errore caricamento rifornimenti.", false);
      setLoading(false);
      return;
    }
    setRecords(json.records ?? []);
    setVehicles(json.vehicles ?? []);
    setDrivers(json.drivers ?? []);
    setTruncated(Boolean(json.truncated));
    setApprovedTotals(json.approved_totals ?? null);
    setCounts({
      pending: json.counts?.pending ?? 0,
      approved: json.counts?.approved ?? 0,
      rejected: json.counts?.rejected ?? 0,
    });
    setCurrentRole(json.current_role ?? "operator");
    setLoading(false);
  }, [dateFrom, dateTo, showToast, statusFilter]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [load]);

  useEffect(() => {
    const editId = new URLSearchParams(window.location.search).get("edit");
    if (!editId) return;
    setRequestedEditId(editId);
    setStatusFilter("all");
  }, []);

  useEffect(() => {
    if (!requestedEditId) return;
    const record = records.find((item) => item.id === requestedEditId);
    if (!record) return;
    setEditModal({
      record,
      form: {
        vehicle_id: record.vehicle_id ?? RENTAL,
        rental_plate: record.rental_plate ?? "",
        fuel_date: record.fuel_date,
        liters: record.liters != null ? String(record.liters) : "",
        cost: record.cost != null ? String(record.cost) : "",
        cost_basis: "net",
        km_at_fuel: record.km_at_fuel != null ? String(record.km_at_fuel) : "",
        fuel_type: record.fuel_type ?? "diesel",
        station: record.station ?? "",
        invoice_supplier: record.invoice_supplier ?? "",
        driver_name: record.driver_name ?? "",
        notes: record.notes ?? "",
      },
    });
    setRequestedEditId(null);
    window.history.replaceState({}, "", window.location.pathname);
  }, [records, requestedEditId]);

  const visibleRecords = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) return records;
    return records.filter((record) => [
      record.vehicle?.label,
      record.vehicle?.plate,
      record.vehicle?.license_number,
      record.station,
      record.driver_name,
      record.invoice_supplier,
      record.fuel_type,
      record.fiscal_document_name,
      record.notes,
    ].some((value) => (value ?? "").toLowerCase().includes(needle)));
  }, [records, searchQuery]);

  const fuelSummary = useMemo(() => {
    // Totali dal server: tutti gli approvati del periodo, qualunque sia il filtro
    // di stato e anche oltre i 250 record mostrati nell'elenco.
    const totalCost = approvedTotals?.cost ?? 0;
    const totalLiters = approvedTotals?.liters ?? 0;
    const missingDocuments = visibleRecords.filter((record) => {
      const hasDocument = Boolean((record.fiscal_document_url ?? "").trim() || (record.fiscal_document_name ?? "").trim());
      return record.approval_status === "approved" && !hasDocument;
    }).length;
    return {
      totalCost,
      totalLiters,
      averagePrice: totalLiters > 0 ? totalCost / totalLiters : null,
      missingDocuments,
    };
  }, [approvedTotals, visibleRecords]);

  const checkedRecords = useMemo(() => records.filter((record) => checkedIds.has(record.id)), [records, checkedIds]);
  const checkedVehicleCount = useMemo(() => new Set(checkedRecords.map((record) => record.vehicle_id ?? record.rental_plate ?? "?")).size, [checkedRecords]);
  const checkedSummary = useMemo(() => summarizeFuelSelection(checkedRecords), [checkedRecords]);

  const totalPages = Math.max(1, Math.ceil(visibleRecords.length / PAGE_SIZE));
  const paginatedRecords = useMemo(
    () => visibleRecords.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [currentPage, visibleRecords],
  );

  async function createManualFuelEntry() {
    const token = await accessToken();
    if (!token) return;
    setSaving(true);
    const res = await fetch("/api/ops/fuel-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: "create",
        data: {
          ...vehiclePayload(form.vehicle_id, form.rental_plate),
          fuel_date: form.fuel_date,
          liters: form.liters ? Number(form.liters) : null,
          cost: form.cost ? Number(form.cost) : null,
          km_at_fuel: form.km_at_fuel ? Number(form.km_at_fuel) : null,
          fuel_type: form.fuel_type || null,
          station: form.station || null,
          invoice_supplier: form.invoice_supplier || null,
          driver_name: form.driver_name.trim() || null,
          notes: form.notes || null,
          submitted_via_qr: false,
          cost_input: form.invoice_supplier === "UTA" ? "gross" : "net",
        },
      }),
    });
    const json = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    setSaving(false);
    if (!res.ok || !json?.ok) {
      showToast(json?.error ?? "Salvataggio rifornimento fallito.", false);
      return;
    }
    setForm(EMPTY_FORM);
    setShowCreateModal(false);
    showToast("Rifornimento aggiunto.", true);
    void load();
  }

  async function updateFuelApproval(record: FuelRecord, approval_status: "approved" | "rejected") {
    const token = await accessToken();
    if (!token) return;
    if (approval_status === "approved") {
      setDocumentModal({ record, mode: "approve" });
      setDocumentModalUrl(record.fiscal_document_url ?? "");
      setDocumentModalName(record.fiscal_document_name ?? "");
      return;
    }

    const res = await fetch("/api/ops/fuel-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: "approve",
        data: {
          id: record.id,
          approval_status,
          fiscal_document_url: null,
          fiscal_document_name: null,
        },
      }),
    });
    const json = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    if (!res.ok || !json?.ok) {
      showToast(json?.error ?? "Aggiornamento rifornimento fallito.", false);
      return;
    }
    showToast("Rifornimento respinto.", true);
    void load();
  }

  async function updateFuelDocument(record: FuelRecord) {
    setDocumentModal({ record, mode: "edit" });
    setDocumentModalUrl(record.fiscal_document_url ?? "");
    setDocumentModalName(record.fiscal_document_name ?? "");
  }

  async function saveFuelDocumentModal() {
    if (!documentModal) return;
    const token = await accessToken();
    if (!token) return;
    const fiscal_document_url_input = documentModalUrl;
    const fiscal_document_name = documentModalName;
    const fiscalDocumentUrl = normalizeFiscalDocumentUrl(fiscal_document_url_input);
    if (!fiscalDocumentUrl.ok) {
      showToast(fiscalDocumentUrl.error, false);
      return;
    }
    setDocumentModalSaving(true);

    const res = await fetch("/api/ops/fuel-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: documentModal.mode === "approve" ? "approve" : "update_document",
        data: {
          id: documentModal.record.id,
          ...(documentModal.mode === "approve" ? { approval_status: "approved" as const } : {}),
          fiscal_document_url: fiscalDocumentUrl.url,
          fiscal_document_name: fiscal_document_name || null,
        },
      }),
    });
    const json = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    setDocumentModalSaving(false);
    if (!res.ok || !json?.ok) {
      showToast(json?.error ?? (documentModal.mode === "approve" ? "Approvazione rifornimento fallita." : "Aggiornamento documento fiscale fallito."), false);
      return;
    }
    setDocumentModal(null);
    setDocumentModalUrl("");
    setDocumentModalName("");
    if (documentModal.mode === "approve" && statusFilter === "pending") {
      setStatusFilter("approved");
      setCurrentPage(1);
      showToast("Rifornimento approvato e spostato nella lista Approvati.", true);
      return;
    }
    showToast(documentModal.mode === "approve" ? "Rifornimento approvato." : "Documento fiscale aggiornato.", true);
    void load();
  }

  function openFiscalDocument(record: FuelRecord) {
    const fiscalDocumentUrl = normalizeFiscalDocumentUrl(record.fiscal_document_url);
    if (!fiscalDocumentUrl.ok || !fiscalDocumentUrl.url) {
      showToast(fiscalDocumentUrl.ok ? "Documento fiscale non collegato." : fiscalDocumentUrl.error, false);
      return;
    }
    window.open(fiscalDocumentUrl.url, "_blank", "noopener,noreferrer");
  }

  function hasFiscalDocument(record: FuelRecord) {
    return Boolean((record.fiscal_document_url ?? "").trim() || (record.fiscal_document_name ?? "").trim());
  }

  function canEditFiscalDocument(record: FuelRecord) {
    return currentRole === "admin" && hasFiscalDocument(record);
  }

  function canInsertFiscalDocument(record: FuelRecord) {
    return !hasFiscalDocument(record);
  }

  function openEditModal(record: FuelRecord) {
    setEditModal({
      record,
      form: {
        vehicle_id: record.vehicle_id ?? RENTAL,
        rental_plate: record.rental_plate ?? "",
        fuel_date:  record.fuel_date,
        liters:     record.liters != null ? String(record.liters) : "",
        cost:       record.cost != null ? String(record.cost) : "",
        cost_basis: "net",
        km_at_fuel: record.km_at_fuel != null ? String(record.km_at_fuel) : "",
        fuel_type:  record.fuel_type ?? "diesel",
        station:    record.station ?? "",
        invoice_supplier: record.invoice_supplier ?? "",
        driver_name: record.driver_name ?? "",
        notes:      record.notes ?? "",
      },
    });
  }

  function openSupplierModal(record: FuelRecord) {
    setSupplierRecord(record);
    setSupplierChoice("");
  }

  async function saveSupplier() {
    if (!supplierRecord || !supplierChoice || supplierSaving) return;
    const token = await accessToken();
    if (!token) { showToast("Sessione scaduta. Accedi di nuovo.", false); return; }
    setSupplierSaving(true);
    try {
      const res = await fetch("/api/ops/fuel-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "assign_supplier", data: { id: supplierRecord.id, invoice_supplier: supplierChoice } }),
      });
      const json = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) { showToast(json?.error ?? "Associazione non riuscita.", false); return; }
      setSupplierRecord(null);
      showToast("Fornitore associato.", true);
      void load();
    } catch {
      showToast("Connessione non disponibile. Riprova.", false);
    } finally {
      setSupplierSaving(false);
    }
  }

  async function saveEdit() {
    if (!editModal) return;
    const token = await accessToken();
    if (!token) return;
    setEditSaving(true);
    const f = editModal.form;
    const res = await fetch("/api/ops/fuel-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: "edit",
        data: {
          id:         editModal.record.id,
          ...vehiclePayload(f.vehicle_id, f.rental_plate),
          fuel_date:  f.fuel_date,
          liters:     f.liters ? Number(f.liters) : null,
          cost:       f.cost ? Number(f.cost) : null,
          cost_input: f.cost_basis,
          km_at_fuel: f.km_at_fuel ? Number(f.km_at_fuel) : null,
          fuel_type:  f.fuel_type || null,
          station:    f.station || null,
          invoice_supplier: f.invoice_supplier || null,
          driver_name: f.driver_name.trim() || null,
          notes:      f.notes || null,
        },
      }),
    });
    const json = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    setEditSaving(false);
    if (!res.ok || !json?.ok) { showToast(json?.error ?? "Salvataggio fallito.", false); return; }
    setEditModal(null);
    showToast("Rifornimento modificato.", true);
    void load();
  }

  async function deleteRecord(record: FuelRecord) {
    const token = await accessToken();
    if (!token) return;
    setDeleteLoading(true);
    const res = await fetch("/api/ops/fuel-entries", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "delete", data: { id: record.id } }),
    });
    const json = await res.json().catch(() => null) as { ok?: boolean; error?: string } | null;
    setDeleteLoading(false);
    if (!res.ok || !json?.ok) { showToast(json?.error ?? "Eliminazione fallita.", false); return; }
    setDeleteConfirm(null);
    showToast("Rifornimento eliminato.", true);
    void load();
  }

  function documentEditHint(record: FuelRecord) {
    if (record.approval_status !== "approved" || !hasFiscalDocument(record)) return null;
    if (currentRole === "admin") return "Documento fiscale modificabile da admin.";
    return "Documento fiscale già inserito. Modifica riservata ad admin.";
  }

  return (
    <section className="page-section">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <nav className="flex items-center gap-1 text-xs text-slate-500" aria-label="Percorso pagina">
            <a href="/dashboard" className="hover:text-slate-900">Operazioni</a><span>/</span><a href="/fleet-ops" className="hover:text-slate-900">Flotta</a><span>/</span><span>Rifornimenti</span>
          </nav>
          <p className="mt-1 text-sm text-slate-600">Controllo consumi, approvazioni e documenti fiscali.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href="/fleet-ops/fuel/reconcile" className="inline-flex min-h-10 items-center rounded-xl border border-blue-200 px-4 text-sm font-semibold text-blue-800 hover:bg-blue-50">Confronta fatture</a>
          <a href="/fleet-ops/cards" className="inline-flex min-h-10 items-center rounded-xl border border-blue-200 px-4 text-sm font-semibold text-blue-800 hover:bg-blue-50">Carte e autisti</a>
          <a href="/fleet-ops/consumi" className="inline-flex min-h-10 items-center rounded-xl border border-blue-200 px-4 text-sm font-semibold text-blue-800 hover:bg-blue-50">Consumi per mezzo</a>
          <button type="button" onClick={() => setShowCreateModal(true)} className="btn-primary inline-flex min-h-10 items-center justify-center gap-2 px-4 text-sm">
            <span aria-hidden="true" className="text-lg leading-none">+</span>Nuovo rifornimento
          </button>
        </div>
      </div>

      {toast ? (
        <div className={`fixed bottom-6 right-6 z-50 rounded-xl border px-4 py-3 text-sm font-medium shadow-lg ${toast.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"}`}>
          {toast.text}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          { label: "Da approvare", value: String(counts.pending), note: "richiedono controllo", tone: "amber" },
          { label: "Costo approvato", value: fmtMoney(fuelSummary.totalCost), note: dateFrom || dateTo ? "nel periodo selezionato" : "tutti i periodi", tone: "blue" },
          { label: "Litri approvati", value: `${fuelSummary.totalLiters.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} L`, note: "rifornimenti validati", tone: "emerald" },
          { label: "Prezzo medio", value: fuelSummary.averagePrice != null ? `EUR ${fuelSummary.averagePrice.toLocaleString("it-IT", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}/L` : "-", note: "costo / litri", tone: "violet" },
        ].map((item) => (
          <div key={item.label} className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${item.tone === "amber" ? "bg-amber-500" : item.tone === "emerald" ? "bg-emerald-500" : item.tone === "violet" ? "bg-violet-500" : "bg-blue-500"}`} />
              <p className="text-[11px] font-semibold uppercase text-slate-500">{item.label}</p>
            </div>
            <p className="mt-2 text-xl font-bold text-slate-950 sm:text-2xl">{loading ? "..." : item.value}</p>
            <p className="mt-1 text-xs text-slate-500">{item.note}</p>
          </div>
        ))}
      </div>

      {documentModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4">
          <div className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="border-b border-slate-100 px-5 py-4">
              <p className="text-sm font-semibold text-slate-900">
                {documentModal.mode === "approve" ? "Approva rifornimento" : "Modifica documento fiscale"}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {documentModal.record.vehicle?.label ?? "Veicolo"} - {new Date(documentModal.record.fuel_date).toLocaleDateString("it-IT")}
              </p>
            </div>
            <div className="space-y-4 px-5 py-4">
              <label className="block text-xs font-semibold text-slate-500">
                Numero ricevuta
                <input
                  data-no-uppercase
                  value={documentModalName}
                  onChange={(event) => setDocumentModalName(event.target.value)}
                  placeholder="Ricevuta Q8 09/05/2026"
                  className="input-saas mt-1 w-full"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-500">
                URL documento fiscale (opzionale)
                <input
                  data-no-uppercase
                  value={documentModalUrl}
                  onChange={(event) => setDocumentModalUrl(event.target.value)}
                  placeholder="https://..."
                  className="input-saas mt-1 w-full"
                />
              </label>
              <p className="text-xs text-slate-400">
                Inserisci almeno il numero o riferimento della ricevuta. Lascia vuoto l’URL se il file non è ancora disponibile.
              </p>
            </div>
            <div className="flex flex-col gap-2 border-t border-slate-100 px-5 py-4 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  if (documentModalSaving) return;
                  setDocumentModal(null);
                  setDocumentModalUrl("");
                  setDocumentModalName("");
                }}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50"
              >
                Annulla
              </button>
              <button
                type="button"
                disabled={documentModalSaving}
                onClick={() => void saveFuelDocumentModal()}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {documentModalSaving ? "Salvataggio..." : documentModal.mode === "approve" ? "Approva rifornimento" : "Salva documento"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {supplierRecord ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4" role="dialog" aria-modal="true" aria-label="Associa fornitore">
          <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-5 shadow-2xl">
            <h2 className="text-base font-bold text-slate-900">Come è stato pagato?</h2>
            <p className="mt-2 text-sm text-slate-600">{supplierRecord.vehicle?.label ?? "Veicolo"} · {fmtDate(supplierRecord.fuel_date)} · {supplierRecord.station ?? "Distributore non indicato"}</p>
            <label className="mt-5 block text-xs font-semibold text-slate-600">
              Carta aziendale usata (non la marca del distributore) o pagato dall&apos;autista
              <select className="input-saas mt-2 w-full" value={supplierChoice} onChange={e => setSupplierChoice(e.target.value as FuelPaymentMethod | "")}>
                <option value="">Seleziona</option>{PAYMENT_OPTIONS}
              </select>
            </label>
            {supplierChoice === "UTA" && supplierRecord.cost != null && supplierRecord.gross_cost == null ? (
              <p className="mt-3 text-xs text-emerald-700">Importo pagato: {fmtMoney(supplierRecord.cost)}. Costo netto registrato: €{utaNetFromGross(supplierRecord.cost).toFixed(4)}.</p>
            ) : null}
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" disabled={supplierSaving} onClick={() => setSupplierRecord(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600">Annulla</button>
              <button type="button" disabled={!supplierChoice || supplierSaving} onClick={() => void saveSupplier()} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{supplierSaving ? "Salvataggio..." : "Salva"}</button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ── Modale modifica rifornimento ────────────────────────────────── */}
      {editModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4">
          <div className="w-full max-w-lg rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="border-b border-slate-100 px-5 py-4">
              <p className="text-sm font-semibold text-slate-900">Modifica rifornimento</p>
              <p className="mt-1 text-xs text-slate-500">{editModal.record.vehicle?.label ?? "Veicolo"}</p>
            </div>
            <div className="grid gap-3 px-5 py-4">
              <label className="text-xs font-semibold text-slate-500">
                Mezzo
                <select className="input-saas mt-1 w-full" value={editModal.form.vehicle_id}
                  onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, vehicle_id: e.target.value } } : null)}>
                  {vehicles.map(v => <option key={v.id} value={v.id}>{v.label}{v.plate ? ` - ${v.plate}` : ""}</option>)}
                  <option value={RENTAL}>Mezzo a noleggio (non in flotta)</option>
                </select>
              </label>
              {editModal.form.vehicle_id === RENTAL ? (
                <label className="text-xs font-semibold text-slate-500">
                  Targa del mezzo a noleggio
                  <input className="input-saas mt-1 w-full font-mono uppercase" value={editModal.form.rental_plate} placeholder="Es. AB123CD"
                    onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, rental_plate: e.target.value } } : null)} />
                </label>
              ) : null}
              <label className="text-xs font-semibold text-slate-500">
                Data
                <DateInput className="input-saas mt-1 w-full" value={editModal.form.fuel_date}
                  onChange={iso => setEditModal(m => m ? { ...m, form: { ...m.form, fuel_date: iso } } : null)} />
              </label>
              <label className="text-xs font-semibold text-slate-500">
                Autista
                <input className="input-saas mt-1 w-full" list="fuel-office-driver-options" autoComplete="off" maxLength={120}
                  placeholder="Seleziona o scrivi il nome" value={editModal.form.driver_name}
                  onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, driver_name: e.target.value } } : null)} />
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-xs font-semibold text-slate-500">
                  Litri
                  <input className="input-saas mt-1 w-full" type="number" min="0" step="0.01" value={editModal.form.liters}
                    onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, liters: e.target.value } } : null)} />
                </label>
                <label className="text-xs font-semibold text-slate-500">
                  {editModal.form.cost_basis === "gross" ? "Importo pagato (IVA inclusa)" : editModal.form.invoice_supplier === "UTA" ? "Costo netto (€)" : "Costo (€)"}
                  <input className="input-saas mt-1 w-full" type="number" min="0" step={editModal.form.cost_basis === "gross" ? "0.01" : "0.0001"} value={editModal.form.cost}
                    onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, cost: e.target.value } } : null)} />
                </label>
                <label className="text-xs font-semibold text-slate-500">
                  Km al rifornimento
                  <input className="input-saas mt-1 w-full" type="number" min="0" value={editModal.form.km_at_fuel}
                    onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, km_at_fuel: e.target.value } } : null)} />
                </label>
                <label className="text-xs font-semibold text-slate-500">
                  Tipo carburante
                  <select className="input-saas mt-1 w-full" value={editModal.form.fuel_type}
                    onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, fuel_type: e.target.value } } : null)}>
                    <option value="diesel">Diesel</option>
                    <option value="benzina">Benzina</option>
                    <option value="gas">Gas</option>
                    <option value="elettrico">Elettrico</option>
                    <option value="ibrido">Ibrido</option>
                  </select>
                </label>
              </div>
              {editModal.form.cost_basis === "gross" && editModal.form.cost && Number.isFinite(Number(editModal.form.cost)) ? (
                <p className="text-xs text-emerald-700">Netto UTA calcolato: €{utaNetFromGross(Number(editModal.form.cost)).toFixed(4)}</p>
              ) : null}
              <label className="text-xs font-semibold text-slate-500">
                Distributore
                <input className="input-saas mt-1 w-full" value={editModal.form.station}
                  onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, station: e.target.value } } : null)} />
              </label>
              <label className="text-xs font-semibold text-slate-500">
                Pagamento
                <select className="input-saas mt-1 w-full" value={editModal.form.invoice_supplier}
                  onChange={e => setEditModal(m => {
                    if (!m) return null;
                    const nextSupplier = e.target.value;
                    const grossInput = nextSupplier === "UTA" && m.form.invoice_supplier !== "UTA";
                    const leavingUta = m.form.invoice_supplier === "UTA" && nextSupplier !== "UTA" && m.form.cost_basis === "net";
                    return { ...m, form: { ...m.form, invoice_supplier: nextSupplier,
                      cost_basis: grossInput ? "gross" : "net",
                      cost: grossInput && m.record.gross_cost != null ? String(m.record.gross_cost)
                        : leavingUta && m.record.gross_cost != null ? String(m.record.gross_cost) : m.form.cost } };
                  })}>
                  <option value="">Da associare</option>{PAYMENT_OPTIONS}
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-500">
                Note
                <textarea className="input-saas mt-1 w-full resize-none" rows={2} value={editModal.form.notes}
                  onChange={e => setEditModal(m => m ? { ...m, form: { ...m.form, notes: e.target.value } } : null)} />
              </label>
            </div>
            <div className="flex gap-2 border-t border-slate-100 px-5 py-4 sm:justify-end">
              <button type="button" onClick={() => setEditModal(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">
                Annulla
              </button>
              <button type="button" disabled={editSaving} onClick={() => void saveEdit()}
                className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                {editSaving ? "Salvataggio..." : "Salva modifiche"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ── Conferma eliminazione ────────────────────────────────────────── */}
      {deleteConfirm ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4">
          <div className="w-full max-w-sm rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="px-6 py-5">
              <p className="text-sm font-semibold text-slate-900">Eliminare questo rifornimento?</p>
              <p className="mt-1 text-xs text-slate-500">
                {deleteConfirm.vehicle?.label ?? "Veicolo"} - {new Date(deleteConfirm.fuel_date).toLocaleDateString("it-IT")}
                {deleteConfirm.cost != null ? ` - EUR ${deleteConfirm.cost.toFixed(2)}` : ""}
              </p>
              <p className="mt-2 text-xs text-rose-600">L&apos;operazione è irreversibile.</p>
            </div>
            <div className="flex gap-2 border-t border-slate-100 px-5 py-4 sm:justify-end">
              <button type="button" onClick={() => setDeleteConfirm(null)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">
                Annulla
              </button>
              <button type="button" disabled={deleteLoading} onClick={() => void deleteRecord(deleteConfirm)}
                className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
                {deleteLoading ? "Eliminazione..." : "Elimina"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div>
        <SectionCard
          title="Coda rifornimenti"
          subtitle={`${visibleRecords.length} registrazioni visibili su ${records.length}${dateFrom || dateTo ? ` · periodo ${dateFrom ? fmtDate(dateFrom) : "inizio"} – ${dateTo ? fmtDate(dateTo) : "oggi"}` : ""}`}
          actions={(
            <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto">
              <input
                className="input-saas h-10 min-w-0 basis-full text-xs lg:w-64 lg:basis-auto"
                value={searchQuery}
                onChange={(event) => { setSearchQuery(event.target.value); setCurrentPage(1); }}
                placeholder="Cerca mezzo, targa, distributore o fornitore"
              />
              <div className="flex basis-full flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-500">
                  Dal
                  <DateInput className="input-saas h-10 w-36 text-xs" value={dateFrom} max={dateTo || undefined}
                    title="Data iniziale (gg/mm/aaaa)"
                    onChange={(iso) => { setDateFrom(iso); setCurrentPage(1); }} />
                </label>
                <label className="flex items-center gap-1 text-xs font-semibold text-slate-500">
                  Al
                  <DateInput className="input-saas h-10 w-36 text-xs" value={dateTo} min={dateFrom || undefined}
                    title="Data finale (gg/mm/aaaa)"
                    onChange={(iso) => { setDateTo(iso); setCurrentPage(1); }} />
                </label>
                {([
                  ["this_month", "Questo mese"],
                  ["last_month", "Mese scorso"],
                  ["this_year", "Quest'anno"],
                ] as const).map(([preset, label]) => {
                  const range = datePreset(preset);
                  const active = dateFrom === range.from && dateTo === range.to;
                  return (
                    <button key={preset} type="button"
                      onClick={() => { setDateFrom(range.from); setDateTo(range.to); setCurrentPage(1); }}
                      className={`min-h-10 rounded-lg border px-3 py-2 text-xs font-semibold ${active ? "border-violet-600 bg-violet-50 text-violet-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
                      {label}
                    </button>
                  );
                })}
                {dateFrom || dateTo ? (
                  <button type="button" onClick={() => { setDateFrom(""); setDateTo(""); setCurrentPage(1); }}
                    className="min-h-10 rounded-lg px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50">
                    Azzera date
                  </button>
                ) : null}
              </div>
              {([
                ["pending", `Da approvare (${counts.pending})`],
                ["approved", `Approvati (${counts.approved})`],
                ["rejected", `Respinti (${counts.rejected})`],
                ["all", "Tutti"],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => { setStatusFilter(value); setCurrentPage(1); }}
                  className={`min-h-10 rounded-lg border px-3 py-2 text-xs font-semibold ${statusFilter === value ? "border-violet-600 bg-violet-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        >
          {truncated && !loading ? (
            <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800">
              L&apos;elenco mostra solo i 250 rifornimenti più recenti (i totali qui sopra invece sono completi). Per vedere quelli più vecchi restringi il periodo con il filtro date.
            </p>
          ) : null}
          {checkedRecords.length > 0 ? (
            <div className="sticky top-2 z-20 mb-3 rounded-xl border border-violet-200 bg-violet-50 px-4 py-3 text-sm shadow-sm">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <strong className="text-violet-900">{checkedSummary.count} {checkedSummary.count === 1 ? "rifornimento selezionato" : "rifornimenti selezionati"}</strong>
                <span>Litri: <strong>{fmtLiters(checkedSummary.liters)}</strong></span>
                <span>Costo: <strong>EUR {checkedSummary.cost.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></span>
                {checkedVehicleCount > 1 ? (
                  <span className="font-semibold text-amber-800">Per il consumo medio seleziona rifornimenti di un solo mezzo.</span>
                ) : checkedSummary.kmPerLiter != null && checkedSummary.kmSpan != null ? (
                  <>
                    <span>Km: <strong>{checkedSummary.firstKm?.toLocaleString("it-IT")} → {checkedSummary.lastKm?.toLocaleString("it-IT")}</strong> ({checkedSummary.kmSpan.toLocaleString("it-IT")} km)</span>
                    <span>Consumo medio: <strong className={isPlausibleKmPerLiter(checkedSummary.kmSpan, checkedSummary.litersForAverage) ? "text-violet-900" : "text-rose-700"}>
                      {checkedSummary.kmPerLiter.toFixed(2).replace(".", ",")} km/L · {(100 / checkedSummary.kmPerLiter).toFixed(1).replace(".", ",")} L/100 km
                    </strong></span>
                  </>
                ) : (
                  <span className="text-slate-600">Servono almeno 2 rifornimenti con i km per il consumo medio.</span>
                )}
                <button type="button" onClick={() => setCheckedIds(new Set())} className="ml-auto rounded-lg border border-violet-200 bg-white px-3 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-100">Deseleziona</button>
              </div>
              <p className="mt-1 text-xs text-slate-600">
                Consumo = km tra la prima e l&apos;ultima lettura ÷ litri messi dopo la prima lettura ({fmtLiters(checkedSummary.litersForAverage)}): il pieno della prima lettura copre km precedenti e non si conta.
                {checkedSummary.missingKm > 0 ? ` ${checkedSummary.missingKm} senza km: i loro litri sono inclusi se stanno tra due letture.` : ""}
                {checkedVehicleCount <= 1 && checkedSummary.kmPerLiter != null && checkedSummary.kmSpan != null && !isPlausibleKmPerLiter(checkedSummary.kmSpan, checkedSummary.litersForAverage) ? " Valore impossibile: probabilmente manca un rifornimento nella selezione o un km è sbagliato." : ""}
              </p>
            </div>
          ) : null}
          {loading ? (
            <p className="text-sm text-slate-400">Caricamento...</p>
          ) : visibleRecords.length === 0 ? (
            statusFilter === "pending" && !searchQuery.trim()
              ? <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">✓ Nessun rifornimento da approvare.</p>
              : <p className="text-sm text-slate-400">Nessun rifornimento trovato per il filtro corrente.</p>
          ) : (
            <>
            {/* Sotto ~1040 px di riquadro la tabella scorre in orizzontale invece di tagliare Stato e dettaglio. */}
            <div className="hidden overflow-x-auto rounded-lg border border-slate-200 lg:block"><div className="min-w-[960px]">
              <div className="grid grid-cols-[24px_84px_minmax(170px,1.5fr)_minmax(120px,1fr)_64px_95px_56px_68px_minmax(90px,1fr)_90px_20px] items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 text-[10px] font-bold uppercase text-slate-500">
                <span title="Seleziona per calcolare il consumo medio">✓</span><span>Data</span><span>Mezzo / autista</span><span>Distributore / Fornitore</span><span>Litri</span><span>Costo</span><span>EUR/L</span><span>Km</span><span>Documento</span><span>Stato</span><span />
              </div>
              {paginatedRecords.map((record) => (
                <div key={record.id} role="button" tabIndex={0} aria-label={`Dettaglio rifornimento ${record.vehicle?.label ?? "veicolo"} del ${fmtDate(record.fuel_date)}`} onClick={() => setSelectedRecord(record)} onKeyDown={e => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setSelectedRecord(record); } }} className="grid w-full cursor-pointer grid-cols-[24px_84px_minmax(170px,1.5fr)_minmax(120px,1fr)_64px_95px_56px_68px_minmax(90px,1fr)_90px_20px] items-center gap-2 border-b border-slate-100 bg-white px-4 py-3 text-left text-xs last:border-b-0 hover:bg-violet-50/40">
                  <input type="checkbox" aria-label="Seleziona per il consumo medio" checked={checkedIds.has(record.id)}
                    onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onChange={() => toggleChecked(record.id)} className="h-4 w-4 cursor-pointer" />
                  <span className="text-slate-600">{fmtDate(record.fuel_date)}</span>
                  <span className="min-w-0"><strong className="block truncate text-slate-900">{record.vehicle?.label ?? "Veicolo"}</strong><span className="text-slate-500">{record.vehicle?.plate ?? "Targa non indicata"}</span><span className={`block truncate ${record.driver_name ? "text-slate-700" : "italic text-slate-400"}`}>{record.driver_name ?? "Autista non indicato"}</span></span>
                  <span className="min-w-0"><span className="block truncate text-slate-600">{record.station ?? "Non indicato"}</span>{record.invoice_supplier ? <span className={`block text-[11px] font-semibold ${record.invoice_supplier === "CONTANTI" ? "text-amber-700" : "text-blue-700"}`}>{fuelPaymentLabel(record.invoice_supplier)}</span> : <button type="button" onClick={e => { e.stopPropagation(); openSupplierModal(record); }} className="block text-left text-[11px] font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900">Fornitore da associare</button>}</span>
                  <span className="font-semibold text-slate-700">{record.liters != null ? fmtLiters(record.liters) : "-"}</span>
                  <span className="font-semibold text-slate-900" title={record.gross_cost != null ? `Pagato dall'autista: €${record.gross_cost.toFixed(2)}` : undefined}>{fmtFuelCost(record)}{record.invoice_supplier === "UTA" ? <span className="block text-[10px] font-normal text-slate-500">netto IVA</span> : null}</span>
                  <span className="text-slate-600">{fmtUnitPrice(record)}</span>
                  <span className="text-slate-600">{fmtNumber(record.km_at_fuel)}</span>
                  <span className={`truncate ${hasFiscalDocument(record) ? "text-blue-700" : "font-medium text-rose-600"}`}>{record.fiscal_document_name ?? "Mancante"}</span>
                  <span className={`w-fit rounded-full border px-2.5 py-1 text-[10px] font-semibold ${record.approval_status === "approved" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : record.approval_status === "rejected" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-amber-200 bg-amber-50 text-amber-700"}`}>{record.approval_status === "approved" ? "Approvato" : record.approval_status === "rejected" ? "Respinto" : "Da approvare"}</span>
                  <span className="text-lg text-slate-400" aria-hidden="true">›</span>
                </div>
              ))}
            </div></div>
            <div className="space-y-3 lg:hidden">
              {paginatedRecords.map((record) => (
                <article key={record.id} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <label className="mb-1 flex items-center gap-2 text-xs font-semibold text-slate-500">
                        <input type="checkbox" checked={checkedIds.has(record.id)} onChange={() => toggleChecked(record.id)} className="h-4 w-4" />
                        Seleziona per il consumo medio
                      </label>
                      <p className="text-sm font-semibold text-slate-900">
                        {record.vehicle?.label ?? "Veicolo"} {record.vehicle?.plate ? `- ${record.vehicle.plate}` : ""}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {new Date(record.fuel_date).toLocaleDateString("it-IT")} - {record.station ?? "Distributore non indicato"} - {record.fuel_type ?? "tipo non indicato"} · {record.invoice_supplier ? fuelPaymentLabel(record.invoice_supplier) : "Pagamento da associare"}
                      </p>
                      {!record.invoice_supplier && <button type="button" onClick={() => openSupplierModal(record)} className="mt-2 text-left text-xs font-semibold text-blue-700 underline underline-offset-2">Associa fornitore</button>}
                      <p className="mt-1 text-xs text-slate-400">
                        Autista: {record.driver_name ?? "non indicato"} · {record.submitted_via_qr ? "Caricato da QR driver" : "Inserimento ufficio"}{record.vehicle?.license_number ? ` - Licenza ${record.vehicle.license_number}` : ""}
                      </p>
                    </div>
                    <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                      record.approval_status === "approved" ? "border-emerald-200 bg-emerald-50 text-emerald-700" :
                      record.approval_status === "rejected" ? "border-rose-200 bg-rose-50 text-rose-700" :
                      "border-amber-200 bg-amber-50 text-amber-700"
                    }`}>
                      {record.approval_status === "approved" ? "Approvato" : record.approval_status === "rejected" ? "Respinto" : "Da approvare"}
                    </span>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-slate-400">Litri</p>
                      <p className="mt-1 text-sm font-semibold text-slate-700">{record.liters != null ? fmtLiters(record.liters) : "-"}</p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-slate-400">Costo</p>
                      <p className="mt-1 text-sm font-semibold text-slate-700">{fmtFuelCost(record)}</p>
                      {record.gross_cost != null ? <p className="text-[11px] text-slate-500">Pagato EUR {record.gross_cost.toFixed(2)}</p> : null}
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-slate-400">Km</p>
                      <p className="mt-1 text-sm font-semibold text-slate-700">{record.km_at_fuel != null ? record.km_at_fuel.toLocaleString("it-IT") : "-"}</p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                      <p className="text-[11px] uppercase tracking-wide text-slate-400">EUR/L</p>
                      <p className="mt-1 text-sm font-semibold text-slate-700">{fmtUnitPrice(record)}</p>
                    </div>
                  </div>

                  {record.notes ? <p className="mt-3 text-sm text-slate-500">{record.notes}</p> : null}

                  <div className="hidden">
                    {currentRole === "admin" ? (
                      <>
                        <button type="button" onClick={() => openEditModal(record)}
                          className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                          ✏️ Modifica
                        </button>
                        <button type="button" onClick={() => setDeleteConfirm(record)}
                          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100">
                          🗑️ Elimina
                        </button>
                      </>
                    ) : null}
                    {record.fiscal_document_url ? (
                      <button
                        type="button"
                        onClick={() => openFiscalDocument(record)}
                        className="rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100"
                      >
                        Apri documento fiscale
                      </button>
                    ) : null}
                    {record.approval_status === "approved" && canInsertFiscalDocument(record) ? (
                      <button
                        type="button"
                        onClick={() => void updateFuelDocument(record)}
                        className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                      >
                        Aggiungi documento fiscale
                      </button>
                    ) : null}
                    {record.approval_status === "approved" && canEditFiscalDocument(record) ? (
                      <button
                        type="button"
                        onClick={() => void updateFuelDocument(record)}
                        className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                      >
                        Modifica documento fiscale
                      </button>
                    ) : null}
                    {record.approval_status !== "approved" ? (
                      <button type="button" onClick={() => void updateFuelApproval(record, "approved")} className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100">
                        Approva
                      </button>
                    ) : null}
                    {record.approval_status !== "rejected" ? (
                      <button type="button" onClick={() => void updateFuelApproval(record, "rejected")} className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100">
                        Respingi
                      </button>
                    ) : null}
                  </div>
                  {documentEditHint(record) ? (
                    <p className="mt-2 text-xs text-slate-400">
                      {documentEditHint(record)}
                    </p>
                  ) : null}
                  <button type="button" onClick={() => setSelectedRecord(record)} className="mt-3 flex min-h-11 w-full items-center justify-between border-t border-slate-100 pt-3 text-sm font-semibold text-violet-700">
                    <span className={hasFiscalDocument(record) ? "text-blue-700" : "text-rose-600"}>{record.fiscal_document_name ?? "Documento mancante"}</span>
                    <span>Dettagli ›</span>
                  </button>
                </article>
              ))}
            </div>
            <div className="mt-4 flex flex-col gap-3 border-t border-slate-200 pt-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
              <span>{Math.min((currentPage - 1) * PAGE_SIZE + 1, visibleRecords.length)}-{Math.min(currentPage * PAGE_SIZE, visibleRecords.length)} di {visibleRecords.length} risultati</span>
              <div className="flex items-center gap-2">
                <button type="button" disabled={currentPage === 1} onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} className="min-h-10 rounded-lg border border-slate-200 px-3 font-semibold text-slate-700 disabled:opacity-40">Indietro</button>
                <span className="min-w-16 text-center font-semibold text-slate-700">{currentPage} / {totalPages}</span>
                <button type="button" disabled={currentPage === totalPages} onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} className="min-h-10 rounded-lg border border-slate-200 px-3 font-semibold text-slate-700 disabled:opacity-40">Avanti</button>
              </div>
            </div>
            </>
          )}
        </SectionCard>

        {showCreateModal ? (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/35" role="dialog" aria-modal="true" aria-label="Nuovo rifornimento">
        <div className="h-full w-full overflow-y-auto bg-white p-4 shadow-2xl sm:max-w-md sm:p-5">
        <SectionCard
          title="Nuovo rifornimento ufficio"
          subtitle="Per inserimenti manuali o correzioni amministrative."
          className="border-0 p-0 shadow-none"
          actions={<button type="button" onClick={() => setShowCreateModal(false)} className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-xl text-slate-500" aria-label="Chiudi">×</button>}
        >
          <div className="grid gap-3">
            <label className="text-xs font-semibold text-slate-500">
              Mezzo
              <select className="input-saas mt-1 w-full" value={form.vehicle_id} onChange={(event) => setForm((current) => ({ ...current, vehicle_id: event.target.value }))}>
                <option value="">Seleziona mezzo</option>
                {vehicles.map((vehicle) => (
                  <option key={vehicle.id} value={vehicle.id}>
                    {vehicle.label}{vehicle.plate ? ` - ${vehicle.plate}` : ""}
                  </option>
                ))}
                <option value={RENTAL}>Mezzo a noleggio (non in flotta)</option>
              </select>
            </label>
            {form.vehicle_id === RENTAL ? (
              <label className="text-xs font-semibold text-slate-500">
                Targa del mezzo a noleggio *
                <input className="input-saas mt-1 w-full font-mono uppercase" value={form.rental_plate} placeholder="Es. AB123CD"
                  onChange={(event) => setForm((current) => ({ ...current, rental_plate: event.target.value }))} />
                <span className="mt-1 block font-normal text-slate-400">Il rifornimento resta registrato con la targa: non serve creare il mezzo in flotta.</span>
              </label>
            ) : null}
            <label className="text-xs font-semibold text-slate-500">
              Data
              <DateInput className="input-saas mt-1 w-full" value={form.fuel_date} onChange={(iso) => setForm((current) => ({ ...current, fuel_date: iso }))} />
            </label>
            <label className="text-xs font-semibold text-slate-500">
              Autista
              <input className="input-saas mt-1 w-full" list="fuel-office-driver-options" autoComplete="off" maxLength={120}
                placeholder="Seleziona o scrivi il nome" value={form.driver_name}
                onChange={(event) => setForm((current) => ({ ...current, driver_name: event.target.value }))} />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-500">
                Litri
                <input className="input-saas mt-1 w-full" type="number" min="0" step="0.01" value={form.liters} onChange={(event) => setForm((current) => ({ ...current, liters: event.target.value }))} />
              </label>
              <label className="text-xs font-semibold text-slate-500">
                {form.invoice_supplier === "UTA" ? "Importo pagato (IVA inclusa)" : "Costo (€)"}
                <input className="input-saas mt-1 w-full" type="number" min="0" step={form.invoice_supplier === "UTA" ? "0.01" : "0.0001"} value={form.cost} onChange={(event) => setForm((current) => ({ ...current, cost: event.target.value }))} />
                {form.invoice_supplier === "UTA" && form.cost && Number.isFinite(Number(form.cost)) ? (
                  <span className="mt-1 block font-normal text-emerald-700">Netto UTA calcolato: €{utaNetFromGross(Number(form.cost)).toFixed(4)}</span>
                ) : null}
              </label>
              <label className="text-xs font-semibold text-slate-500">
                Km al rifornimento
                <input className="input-saas mt-1 w-full" type="number" min="0" value={form.km_at_fuel} onChange={(event) => setForm((current) => ({ ...current, km_at_fuel: event.target.value }))} />
              </label>
              <label className="text-xs font-semibold text-slate-500">
                Tipo carburante
                <select className="input-saas mt-1 w-full" value={form.fuel_type} onChange={(event) => setForm((current) => ({ ...current, fuel_type: event.target.value }))}>
                  <option value="diesel">Diesel</option>
                  <option value="benzina">Benzina</option>
                  <option value="gas">Gas</option>
                  <option value="elettrico">Elettrico</option>
                  <option value="ibrido">Ibrido</option>
                </select>
              </label>
            </div>
            <label className="text-xs font-semibold text-slate-500">
              Distributore
              <input className="input-saas mt-1 w-full" value={form.station} onChange={(event) => setForm((current) => ({ ...current, station: event.target.value }))} />
            </label>
            <label className="text-xs font-semibold text-slate-500">
              Pagamento (se noto)
              <select className="input-saas mt-1 w-full" value={form.invoice_supplier} onChange={(event) => setForm((current) => ({ ...current, invoice_supplier: event.target.value }))}>
                <option value="">Da associare</option>{PAYMENT_OPTIONS}
              </select>
            </label>
            <label className="text-xs font-semibold text-slate-500">
              Note
              <textarea className="input-saas mt-1 w-full resize-none" rows={3} value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} />
            </label>
            <button type="button" disabled={saving || !form.vehicle_id || !form.fuel_date || (form.vehicle_id === RENTAL && !isValidRentalPlate(form.rental_plate))} onClick={() => void createManualFuelEntry()} className="btn-primary py-2 text-sm disabled:opacity-50">
              {saving ? "Salvataggio..." : "Salva rifornimento"}
            </button>
          </div>
        </SectionCard>
        </div>
        </div>
        ) : null}
      </div>

      {selectedRecord ? (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/25" role="dialog" aria-modal="true" aria-label="Dettaglio rifornimento">
          <aside className="flex h-full w-full flex-col bg-white shadow-2xl sm:max-w-md">
            <header className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div><p className="text-base font-bold text-slate-950">Dettaglio rifornimento</p><p className="mt-0.5 text-xs text-slate-500">{fmtDate(selectedRecord.fuel_date)}</p></div>
              <button type="button" onClick={() => setSelectedRecord(null)} className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 text-xl text-slate-500" aria-label="Chiudi">×</button>
            </header>
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
              <div><p className="text-lg font-bold text-slate-950">{selectedRecord.vehicle?.label ?? "Veicolo"}</p><p className="text-sm text-slate-500">{selectedRecord.vehicle?.plate ?? "Targa non indicata"}</p></div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-5 border-y border-slate-100 py-5">
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Litri</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{selectedRecord.liters != null ? fmtLiters(selectedRecord.liters) : "-"}</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">{selectedRecord.invoice_supplier === "UTA" ? "Costo netto" : "Costo totale"}</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{fmtFuelCost(selectedRecord)}</dd>{selectedRecord.gross_cost != null && <p className="text-xs text-slate-500">Pagato EUR {selectedRecord.gross_cost.toFixed(2)}</p>}</div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Pagamento</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{fuelPaymentLabel(selectedRecord.invoice_supplier)}</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Prezzo al litro</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{fmtUnitPrice(selectedRecord)} EUR/L</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Chilometraggio</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{fmtNumber(selectedRecord.km_at_fuel, " km")}</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Distributore</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{selectedRecord.station ?? "Non indicato"}</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Autista</dt><dd className={`mt-1 text-sm font-semibold ${selectedRecord.driver_name ? "text-slate-900" : "text-rose-600"}`}>{selectedRecord.driver_name ?? "Non indicato — usa Modifica per inserirlo"}</dd></div>
                <div><dt className="text-[10px] font-bold uppercase text-slate-400">Provenienza</dt><dd className="mt-1 text-sm font-semibold text-slate-900">{selectedRecord.submitted_via_qr ? "QR autista" : "Inserimento ufficio"}</dd></div>
              </dl>
              <div><p className="text-[10px] font-bold uppercase text-slate-400">Documento fiscale</p><button type="button" disabled={!selectedRecord.fiscal_document_url} onClick={() => openFiscalDocument(selectedRecord)} className="mt-2 text-left text-sm font-semibold text-blue-700 disabled:text-slate-400">{selectedRecord.fiscal_document_name ?? "Documento non collegato"}</button></div>
              {selectedRecord.notes ? <div><p className="text-[10px] font-bold uppercase text-slate-400">Note</p><p className="mt-2 text-sm text-slate-600">{selectedRecord.notes}</p></div> : null}
              {documentEditHint(selectedRecord) ? <p className="text-xs text-slate-400">{documentEditHint(selectedRecord)}</p> : null}
            </div>
            <footer className="grid gap-2 border-t border-slate-200 bg-white p-4">
              {selectedRecord.approval_status !== "approved" ? <button type="button" onClick={() => { setSelectedRecord(null); void updateFuelApproval(selectedRecord, "approved"); }} className="min-h-11 rounded-lg bg-violet-600 px-4 text-sm font-semibold text-white hover:bg-violet-700">Approva</button> : null}
              {selectedRecord.approval_status !== "rejected" ? <button type="button" onClick={() => { setSelectedRecord(null); void updateFuelApproval(selectedRecord, "rejected"); }} className="min-h-11 rounded-lg border border-rose-300 px-4 text-sm font-semibold text-rose-700 hover:bg-rose-50">Respingi</button> : null}
              {selectedRecord.approval_status === "approved" && canInsertFiscalDocument(selectedRecord) ? <button type="button" onClick={() => { const record = selectedRecord; setSelectedRecord(null); void updateFuelDocument(record); }} className="min-h-11 rounded-lg border border-blue-200 px-4 text-sm font-semibold text-blue-700">Aggiungi documento fiscale</button> : null}
              {selectedRecord.approval_status === "approved" && canEditFiscalDocument(selectedRecord) ? <button type="button" onClick={() => { const record = selectedRecord; setSelectedRecord(null); void updateFuelDocument(record); }} className="min-h-11 rounded-lg border border-blue-200 px-4 text-sm font-semibold text-blue-700">Modifica documento fiscale</button> : null}
              <div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => { const record = selectedRecord; setSelectedRecord(null); openEditModal(record); }} className="min-h-11 rounded-lg border border-slate-200 px-4 text-sm font-semibold text-slate-700">Modifica</button>{currentRole === "admin" && <button type="button" onClick={() => { const record = selectedRecord; setSelectedRecord(null); setDeleteConfirm(record); }} className="min-h-11 rounded-lg border border-slate-200 px-4 text-sm font-semibold text-rose-700">Elimina</button>}</div>
            </footer>
          </aside>
        </div>
      ) : null}
      <datalist id="fuel-office-driver-options">
        {drivers.map((driver) => <option key={driver.id} value={driver.full_name} />)}
      </datalist>
    </section>
  );
}
