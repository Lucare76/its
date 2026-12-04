"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader, SectionCard, SidePanel } from "@/components/ui";
import { hasSupabaseEnv, supabase, getToken} from "@/lib/supabase/client";
import { insuranceSuspensionStatus } from "@/lib/vehicle-compliance";

type StatusLevel = "expired" | "critical" | "warning" | "missing" | "ok";

type ComplianceEntry = {
  expiry_date: string;
  effective_expiry_date?: string;
  days_left: number | null;
  status: StatusLevel;
  company?: string;
  suspension_status?: "none" | "scheduled" | "suspended" | "reactivated" | "ended";
  source?: "policy" | "archived_policy" | "legacy_vehicle";
  suspended_from?: string | null;
  suspended_until?: string | null;
  reactivated_on?: string | null;
  outcome?: string;
  count?: number;
};

type ComplianceOverride = {
  until: string;
  reason: string;
};

type VehicleCompliance = {
  vehicle_id: string;
  label: string;
  plate: string | null;
  capacity: number | null;
  active: boolean;
  compliance_override: ComplianceOverride | null;
  insurance: ComplianceEntry | null;
  inspection: ComplianceEntry | null;
  road_tax: ComplianceEntry | null;
  extinguisher: ComplianceEntry | null;
  tachograph: ComplianceEntry | null;
  worst_status: StatusLevel;
};

type SidePanelVehicle = {
  vehicleId: string;
  label: string;
  plate: string | null;
};

type PanelTab = "insurance" | "inspection" | "road_tax" | "extinguisher" | "tachograph";

type PanelRecords = {
  insurances: Record<string, unknown>[];
  inspections: Record<string, unknown>[];
  extinguishers: Record<string, unknown>[];
  tachographs: Record<string, unknown>[];
};

const STATUS_RANK: Record<StatusLevel, number> = {
  expired: 0,
  critical: 1,
  warning: 2,
  missing: 3,
  ok: 4,
};

const STATUS_LABEL: Record<StatusLevel, string> = {
  expired: "Scaduto",
  critical: "Critico",
  warning: "In scadenza",
  missing: "Non inserito",
  ok: "Valido",
};

const STATUS_CELL: Record<StatusLevel, string> = {
  expired: "bg-rose-50 text-rose-700 border border-rose-200",
  critical: "bg-orange-50 text-orange-700 border border-orange-200",
  warning: "bg-amber-50 text-amber-700 border border-amber-200",
  missing: "bg-slate-50 text-slate-400 border border-slate-200",
  ok: "bg-emerald-50 text-emerald-700 border border-emerald-200",
};

const STATUS_ROW_BG: Record<StatusLevel, string> = {
  expired: "bg-rose-50/50 hover:bg-rose-50",
  critical: "bg-orange-50/40 hover:bg-orange-50",
  warning: "bg-amber-50/30 hover:bg-amber-50",
  missing: "hover:bg-slate-50",
  ok: "hover:bg-slate-50",
};

const STATUS_DOT: Record<StatusLevel, string> = {
  expired: "bg-rose-500",
  critical: "bg-orange-500",
  warning: "bg-amber-400",
  missing: "bg-slate-300",
  ok: "bg-emerald-500",
};

const STATUS_LEFT_BORDER: Record<StatusLevel, string> = {
  expired: "border-l-4 border-l-rose-400",
  critical: "border-l-4 border-l-orange-400",
  warning: "border-l-4 border-l-amber-400",
  missing: "border-l-4 border-l-slate-200",
  ok: "border-l-4 border-l-emerald-400",
};

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function formatDays(days: number | null): string {
  if (days === null) return "—";
  if (days < 0) return `${Math.abs(days)}gg fa`;
  if (days === 0) return "Oggi";
  return `${days}gg`;
}


type DocType = "all" | "insurance" | "inspection" | "road_tax" | "extinguisher" | "tachograph";
type StatusFilter = "all" | "expired" | "critical" | "warning" | "ok";
type ViewMode = "list" | "calendar";

type GracePeriod = {
  compliance_type: string;
  grace_days: number;
};

type CalendarEntry = {
  vehicleId: string;
  label: string;
  plate: string | null;
  type: string;
  status: StatusLevel;
  expiryDate: string;
  daysLeft: number | null;
};

const COMPLIANCE_TYPE_LABELS: Record<string, string> = {
  insurance: "Assicurazione",
  insurance_reactivation: "Riattivazione assicurazione prevista",
  insurance_grace: "Fine copertura assicurazione",
  inspection: "Collaudo",
  road_tax: "Bollo",
  tachograph: "Tachigrafo",
  extinguisher: "Estintore",
};

const DOC_LABELS: Record<DocType, string> = {
  all: "Tutti",
  insurance: "Assicurazione",
  inspection: "Collaudo",
  road_tax: "Bollo",
  extinguisher: "Estintori",
  tachograph: "Tachigrafo",
};

const CALENDAR_TYPE_SHORT_LABEL: Record<string, string> = {
  insurance: "Ass.",
  insurance_reactivation: "Riatt. ass.",
  insurance_grace: "Fine cop.",
  inspection: "Collaudo",
  road_tax: "Bollo",
  extinguisher: "Estintore",
  tachograph: "Tachigrafo",
};

/** "1.200,50" / "1200,5" / "1200.50" -> centesimi; null se vuoto o non valido. */
function euroToCents(raw: string): number | null {
  const text = raw.trim().replace(/\s|€/g, "");
  if (!text) return null;
  const normalized = text.includes(",")
    ? text.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(\.\d{3})+$/.test(text) ? text.replace(/\./g, "") : text;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

function centsToEuroInput(value: unknown): string {
  if (value == null || value === "") return "";
  return (Number(value) / 100).toFixed(2).replace(".", ",");
}

function formatEuroCents(value: unknown): string {
  return (Number(value) / 100).toLocaleString("it-IT", { style: "currency", currency: "EUR" });
}

const EMPTY_INSURANCE = {
  company: "",
  policy_number: "",
  expiry_date: "",
  annual_amount_cents: "",
  payment_frequency: "annual" as "annual" | "semiannual",
  installment_amount: "",
  second_installment_date: "",
  notes: "",
  suspended_from: "",
  suspended_until: "",
  reactivated_on: "",
};

const EMPTY_INSPECTION = {
  inspection_date: new Date().toISOString().slice(0, 10),
  expiry_date: "",
  inspection_center: "",
  outcome: "passed" as "passed" | "failed" | "pending",
  outcome_notes: "",
  notes: "",
};

const EMPTY_EXTINGUISHER = {
  serial_number: "",
  last_revision_date: "",
  expiry_date: "",
  notes: "",
};

const EMPTY_TACHOGRAPH = {
  calibration_date: new Date().toISOString().slice(0, 10),
  expiry_date: "",
  center: "",
  certificate_number: "",
  notes: "",
};

// Mini compliance pill used in mobile cards
function CompliancePill({ label, entry }: { label: string; entry: ComplianceEntry | null }) {
  const status: StatusLevel = entry?.status ?? "missing";
  return (
    <div className={`rounded-xl px-3 py-2 text-xs ${STATUS_CELL[status]}`}>
      <div className="font-semibold opacity-60">{label}</div>
      {entry ? (
        <div className="mt-0.5 font-bold">{entry.suspension_status === "suspended" ? "Polizza sospesa" : formatDays(entry.days_left)}</div>
      ) : (
        <div className="mt-0.5 font-bold">—</div>
      )}
    </div>
  );
}

// Compact 4-dot compliance indicator for table view
function ComplianceDots({ item }: { item: VehicleCompliance }) {
  const docs: [string, ComplianceEntry | null][] = [
    ["A", item.insurance],
    ["C", item.inspection],
    ["B", item.road_tax],
    ["E", item.extinguisher],
    ["T", item.tachograph],
  ];
  return (
    <div className="flex items-center gap-1">
      {docs.map(([letter, entry]) => {
        const s: StatusLevel = entry?.status ?? "missing";
        return (
          <span
            key={letter}
            title={`${letter === "A" ? "Assicurazione" : letter === "C" ? "Collaudo" : letter === "B" ? "Bollo" : letter === "E" ? "Estintori" : "Tachigrafo"}${entry ? entry.suspension_status === "suspended" ? " · Polizza sospesa" : ` · ${formatDays(entry.days_left)}` : " · Non inserito"}`}
            className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-bold ${
              s === "expired" ? "bg-rose-500 text-white" :
              s === "critical" ? "bg-orange-500 text-white" :
              s === "warning" ? "bg-amber-400 text-white" :
              s === "missing" ? "bg-slate-200 text-slate-400" :
              "bg-emerald-100 text-emerald-700"
            }`}
          >
            {letter}
          </span>
        );
      })}
    </div>
  );
}

export default function ScadenzePage() {
  const [items, setItems] = useState<VehicleCompliance[]>([]);
  const [insuranceGraceDays, setInsuranceGraceDays] = useState(15);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [search, setSearch] = useState("");
  const [docFilter, setDocFilter] = useState<DocType>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [panel, setPanel] = useState<SidePanelVehicle | null>(null);
  const [panelTab, setPanelTab] = useState<PanelTab>("insurance");
  const [panelRecords, setPanelRecords] = useState<PanelRecords>({ insurances: [], inspections: [], extinguishers: [], tachographs: [] });
  const [panelLoading, setPanelLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [insuranceForm, setInsuranceForm] = useState(EMPTY_INSURANCE);
  const [inspectionForm, setInspectionForm] = useState(EMPTY_INSPECTION);
  const [roadTaxForm, setRoadTaxForm] = useState({ expiry_date: "", notes: "" });
  const [extinguisherForm, setExtinguisherForm] = useState(EMPTY_EXTINGUISHER);
  const [tachographForm, setTachographForm] = useState(EMPTY_TACHOGRAPH);
  const [showForm, setShowForm] = useState(false);
  const [formMode, setFormMode] = useState<"insert" | "update">("insert");
  const [overrideForm, setOverrideForm] = useState({ until: "", reason: "" });
  const [showOverrideForm, setShowOverrideForm] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);

  // Calendar view
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [calendarDay, setCalendarDay] = useState<number | null>(null);

  // Export modal
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportVehicleIds, setExportVehicleIds] = useState<Set<string>>(new Set());
  const [exportDateFrom, setExportDateFrom] = useState("");
  const [exportDateTo, setExportDateTo] = useState("");

  // Grace periods modal
  const [showGraceModal, setShowGraceModal] = useState(false);
  const [gracePeriods, setGracePeriods] = useState<GracePeriod[]>([]);
  const [graceLoading, setGraceLoading] = useState(false);
  const [graceSaving, setGraceSaving] = useState(false);

  const showToast = useCallback((text: string, ok: boolean) => {
    setToast({ text, ok });
    setTimeout(() => setToast(null), 4000);
  }, []);

  const load = useCallback(async () => {
    const token = await getToken();
    if (!token) { setLoading(false); return; }
    setLoading(true);
    const res = await fetch("/api/vehicles/compliance/summary", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
      const json = await res.json().catch(() => null) as { items?: VehicleCompliance[]; insurance_grace_days?: number } | null;
      setItems(json?.items ?? []);
      setInsuranceGraceDays(typeof json?.insurance_grace_days === "number" ? json.insurance_grace_days : 15);
      setLoading(false);
    }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const loadPanelRecords = useCallback(async (vehicleId: string) => {
    const token = await getToken();
    if (!token) return;
    setPanelLoading(true);
    const [insRes, inspRes, extRes, tachRes] = await Promise.all([
      fetch(`/api/vehicles/${vehicleId}/compliance/insurances`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
      fetch(`/api/vehicles/${vehicleId}/compliance/inspections`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
      fetch(`/api/vehicles/${vehicleId}/compliance/extinguishers`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
      fetch(`/api/vehicles/${vehicleId}/compliance/tachographs`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }),
    ]);
    const [insJson, inspJson, extJson, tachJson] = await Promise.all([
      insRes.json().catch(() => ({ items: [] })),
      inspRes.json().catch(() => ({ items: [] })),
      extRes.json().catch(() => ({ items: [] })),
      tachRes.json().catch(() => ({ items: [] })),
    ]);
    setPanelRecords({
      insurances: insJson.items ?? [],
      inspections: inspJson.items ?? [],
      extinguishers: extJson.items ?? [],
      tachographs: tachJson.items ?? [],
    });
    setPanelLoading(false);
  }, []);

  const resetForms = useCallback(() => {
    setInsuranceForm(EMPTY_INSURANCE);
    setInspectionForm(EMPTY_INSPECTION);
    setRoadTaxForm({ expiry_date: "", notes: "" });
    setExtinguisherForm(EMPTY_EXTINGUISHER);
    setTachographForm(EMPTY_TACHOGRAPH);
  }, []);

  const openPanel = useCallback((v: VehicleCompliance, tab?: PanelTab, autoOpenForm = false) => {
    setPanel({ vehicleId: v.vehicle_id, label: v.label, plate: v.plate });
    setPanelTab(tab ?? "insurance");
    setShowForm(false);
    setFormMode("insert");
    setShowOverrideForm(false);
    setOverrideForm({ until: "", reason: "" });
    resetForms();
    if (autoOpenForm) setShowForm(true);
    void loadPanelRecords(v.vehicle_id);
  }, [loadPanelRecords, resetForms]);

  const getCurrentRecordForTab = useCallback((tab: PanelTab, records: PanelRecords) => {
    if (tab === "insurance") {
      return records.insurances.find((row) => row.is_current === true) ?? null;
    }
    if (tab === "inspection") {
      return records.inspections.find((row) => row.is_current === true) ?? records.inspections[0] ?? null;
    }
    if (tab === "extinguisher") {
      return records.extinguishers.find((row) => row.active === true) ?? records.extinguishers[0] ?? null;
    }
    if (tab === "tachograph") {
      return records.tachographs.find((row) => row.is_current === true) ?? records.tachographs[0] ?? null;
    }
    return null;
  }, []);

  useEffect(() => {
    // Si precompila solo in modifica: "Nuova polizza / rinnovo" parte da un form vuoto.
    if (!panel || !showForm || formMode !== "update") return;
    const timeout = window.setTimeout(() => {
      const panelVehicle = items.find((item) => item.vehicle_id === panel.vehicleId) ?? null;
      const currentRecord = getCurrentRecordForTab(panelTab, panelRecords);

      if (panelTab === "road_tax") {
        if (panelVehicle?.road_tax?.expiry_date) {
          setRoadTaxForm({ expiry_date: panelVehicle.road_tax.expiry_date, notes: "" });
          setFormMode("update");
        } else {
          setRoadTaxForm({ expiry_date: "", notes: "" });
          setFormMode("insert");
        }
        return;
      }

      if (!currentRecord) {
        resetForms();
        setFormMode("insert");
        return;
      }

      if (panelTab === "insurance") {
        setInsuranceForm({
          company: String(currentRecord.company ?? ""),
          policy_number: String(currentRecord.policy_number ?? ""),
          expiry_date: String(currentRecord.expiry_date ?? ""),
          annual_amount_cents: centsToEuroInput(currentRecord.annual_amount_cents),
          payment_frequency: currentRecord.payment_frequency === "semiannual" ? "semiannual" : "annual",
          installment_amount: centsToEuroInput(currentRecord.installment_amount_cents),
          second_installment_date: String(currentRecord.second_installment_date ?? ""),
          notes: String(currentRecord.notes ?? ""),
          suspended_from: String(currentRecord.suspended_from ?? ""),
          suspended_until: String(currentRecord.suspended_until ?? ""),
          reactivated_on: String(currentRecord.reactivated_on ?? ""),
        });
      } else if (panelTab === "inspection") {
        setInspectionForm({
          inspection_date: String(currentRecord.inspection_date ?? new Date().toISOString().slice(0, 10)),
          expiry_date: String(currentRecord.expiry_date ?? ""),
          inspection_center: String(currentRecord.inspection_center ?? ""),
          outcome: (currentRecord.outcome as "passed" | "failed" | "pending" | undefined) ?? "passed",
          outcome_notes: String(currentRecord.outcome_notes ?? ""),
          notes: String(currentRecord.notes ?? ""),
        });
      } else if (panelTab === "extinguisher") {
        setExtinguisherForm({
          serial_number: String(currentRecord.serial_number ?? ""),
          last_revision_date: String(currentRecord.last_revision_date ?? ""),
          expiry_date: String(currentRecord.expiry_date ?? ""),
          notes: String(currentRecord.notes ?? ""),
        });
      } else if (panelTab === "tachograph") {
        setTachographForm({
          calibration_date: String(currentRecord.calibration_date ?? new Date().toISOString().slice(0, 10)),
          expiry_date: String(currentRecord.expiry_date ?? ""),
          center: String(currentRecord.center ?? ""),
          certificate_number: String(currentRecord.certificate_number ?? ""),
          notes: String(currentRecord.notes ?? ""),
        });
      }

      setFormMode("update");
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [formMode, getCurrentRecordForTab, items, panel, panelRecords, panelTab, resetForms, showForm]);

  const handleOverride = useCallback(async (clear?: boolean) => {
    if (!panel) return;
    const token = await getToken();
    if (!token) return;
    if (!clear && (!overrideForm.until || !overrideForm.reason.trim())) {
      showToast("Data limite e motivazione obbligatori", false);
      return;
    }
    setSavingOverride(true);
    const res = await fetch(`/api/vehicles/${panel.vehicleId}/compliance/override`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(clear ? { clear: true } : { until: overrideForm.until, reason: overrideForm.reason }),
    });
    const json = await res.json().catch(() => null) as { error?: string } | null;
    if (!res.ok) {
      showToast(json?.error ?? "Errore", false);
    } else {
      showToast(clear ? "Override rimosso" : "Override impostato", true);
      setShowOverrideForm(false);
      await load();
    }
    setSavingOverride(false);
  }, [panel, overrideForm, showToast, load]);

  const handleSave = useCallback(async () => {
    if (!panel) return;
    const token = await getToken();
    if (!token) return;
    setSaving(true);

    let url = "";
    let body: Record<string, unknown> = {};
    let method: "POST" | "PUT" = "POST";
    const currentRecord = getCurrentRecordForTab(panelTab, panelRecords);
    // "Nuova polizza / rinnovo" crea sempre un record nuovo; solo "Modifica" aggiorna quello attuale.
    const editingCurrent = formMode === "update" && currentRecord !== null;

    if (panelTab === "insurance") {
      if (!insuranceForm.company || !insuranceForm.expiry_date) {
        showToast("Compagnia e data scadenza obbligatori", false);
        setSaving(false);
        return;
      }
      if ((insuranceForm.annual_amount_cents && euroToCents(insuranceForm.annual_amount_cents) === null)
        || (insuranceForm.payment_frequency === "semiannual" && insuranceForm.installment_amount && euroToCents(insuranceForm.installment_amount) === null)) {
        showToast("Importo non valido: usa solo numeri, es. 1200,50", false);
        setSaving(false);
        return;
      }
      url = `/api/vehicles/${panel.vehicleId}/compliance/insurances`;
      method = editingCurrent ? "PUT" : "POST";
      body = {
        ...(editingCurrent ? { id: currentRecord.id } : {}),
        company: insuranceForm.company,
        policy_number: insuranceForm.policy_number || null,
        expiry_date: insuranceForm.expiry_date,
        annual_amount_cents: euroToCents(insuranceForm.annual_amount_cents),
        payment_frequency: insuranceForm.payment_frequency,
        installment_amount_cents: insuranceForm.payment_frequency === "semiannual" ? euroToCents(insuranceForm.installment_amount) : null,
        second_installment_date: insuranceForm.payment_frequency === "semiannual" ? insuranceForm.second_installment_date || null : null,
        notes: insuranceForm.notes || null,
        suspended_from: insuranceForm.suspended_from || null,
        suspended_until: insuranceForm.suspended_until || null,
        reactivated_on: insuranceForm.reactivated_on || null,
      };
    } else if (panelTab === "inspection") {
      if (!inspectionForm.expiry_date) {
        showToast("Data scadenza obbligatoria", false);
        setSaving(false);
        return;
      }
      url = `/api/vehicles/${panel.vehicleId}/compliance/inspections`;
      method = editingCurrent ? "PUT" : "POST";
      body = {
        ...(editingCurrent ? { id: currentRecord.id } : {}),
        inspection_date: inspectionForm.inspection_date,
        expiry_date: inspectionForm.expiry_date,
        inspection_center: inspectionForm.inspection_center || null,
        outcome: inspectionForm.outcome,
        outcome_notes: inspectionForm.outcome_notes || null,
        notes: inspectionForm.notes || null,
      };
    } else if (panelTab === "road_tax") {
      if (!roadTaxForm.expiry_date) {
        showToast("Data scadenza obbligatoria", false);
        setSaving(false);
        return;
      }
      url = "/api/ops/vehicles";
      body = {
        action: "set_vehicle_documents",
        id: panel.vehicleId,
        road_tax_expiry: roadTaxForm.expiry_date,
      };
    } else if (panelTab === "extinguisher") {
      if (!extinguisherForm.expiry_date) {
        showToast("Data scadenza obbligatoria", false);
        setSaving(false);
        return;
      }
      url = `/api/vehicles/${panel.vehicleId}/compliance/extinguishers`;
      method = editingCurrent ? "PUT" : "POST";
      body = {
        ...(editingCurrent ? { id: currentRecord.id } : {}),
        serial_number: extinguisherForm.serial_number || null,
        last_revision_date: extinguisherForm.last_revision_date || null,
        expiry_date: extinguisherForm.expiry_date,
        notes: extinguisherForm.notes || null,
      };
    } else {
      // tachograph
      if (!tachographForm.calibration_date || !tachographForm.expiry_date) {
        showToast("Data taratura e scadenza obbligatorie", false);
        setSaving(false);
        return;
      }
      url = `/api/vehicles/${panel.vehicleId}/compliance/tachographs`;
      method = editingCurrent ? "PUT" : "POST";
      body = {
        ...(editingCurrent ? { id: currentRecord.id } : {}),
        calibration_date: tachographForm.calibration_date,
        expiry_date: tachographForm.expiry_date,
        center: tachographForm.center || null,
        certificate_number: tachographForm.certificate_number || null,
        notes: tachographForm.notes || null,
      };
    }

    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null) as { error?: string } | null;

    if (!res.ok) {
      showToast(json?.error ?? "Errore salvataggio", false);
    } else {
      showToast(formMode === "update" ? "Scadenza aggiornata" : "Scadenza inserita", true);
      setShowForm(false);
      await Promise.all([loadPanelRecords(panel.vehicleId), load()]);
    }
    setSaving(false);
  }, [panel, panelTab, insuranceForm, inspectionForm, roadTaxForm, extinguisherForm, tachographForm, showToast, loadPanelRecords, load, formMode, getCurrentRecordForTab, panelRecords]);

  const handleDelete = useCallback(async () => {
    if (!panel) return;
    const token = await getToken();
    if (!token) return;

    const currentRecord = getCurrentRecordForTab(panelTab, panelRecords);
    if (panelTab !== "road_tax" && !currentRecord) {
      showToast("Nessuna scadenza attiva da disattivare.", false);
      return;
    }

    const confirmed = window.confirm("Disattivare questa scadenza documento? L'operazione riguarda solo il record selezionato.");
    if (!confirmed) return;

    setDeleting(true);
    let res: Response;

    if (panelTab === "road_tax") {
      res = await fetch("/api/ops/vehicles", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_vehicle_documents",
          id: panel.vehicleId,
          road_tax_expiry: null,
        }),
      });
    } else if (panelTab === "extinguisher") {
      res = await fetch(`/api/vehicles/${panel.vehicleId}/compliance/extinguishers`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: currentRecord?.id }),
      });
    } else {
      const endpoint =
        panelTab === "insurance"
          ? "insurances"
          : panelTab === "inspection"
            ? "inspections"
            : "tachographs";
      res = await fetch(`/api/vehicles/${panel.vehicleId}/compliance/${endpoint}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: currentRecord?.id }),
      });
    }

    const json = await res.json().catch(() => null) as { error?: string } | null;
    if (!res.ok) {
      showToast(json?.error ?? "Errore disattivazione", false);
    } else {
      showToast("Scadenza disattivata", true);
      setShowForm(false);
      await Promise.all([loadPanelRecords(panel.vehicleId), load()]);
    }
    setDeleting(false);
  }, [getCurrentRecordForTab, load, loadPanelRecords, panel, panelRecords, panelTab, showToast]);

  const stats = useMemo(() => {
    let expired = 0, critical = 0, warning = 0, ok = 0;
    for (const item of items) {
      const s = item.worst_status;
      if (s === "expired") expired++;
      else if (s === "critical") critical++;
      else if (s === "warning") warning++;
      else ok++;
    }
    return { expired, critical, warning, ok, total: items.length };
  }, [items]);

  const filtered = useMemo(() => {
    return items
      .filter((item) => {
        if (search) {
          const q = search.toLowerCase();
          if (!item.label.toLowerCase().includes(q) && !(item.plate ?? "").toLowerCase().includes(q)) return false;
        }
        if (statusFilter !== "all") {
          if (item.worst_status !== statusFilter) return false;
        }
        if (docFilter !== "all") {
          const entry = item[docFilter as keyof VehicleCompliance] as ComplianceEntry | null;
          const s = entry?.status ?? "missing";
          if (statusFilter !== "all" && s !== statusFilter) return false;
        }
        return true;
      })
      .sort((a, b) =>
        (b.capacity ?? 0) - (a.capacity ?? 0)
        || a.label.localeCompare(b.label, "it", { numeric: true, sensitivity: "base" })
      );
  }, [items, search, docFilter, statusFilter]);

  const toggleStatusFilter = (s: StatusFilter) => {
    setStatusFilter((prev) => prev === s ? "all" : s);
  };

  const openExportModal = useCallback(() => {
    setExportVehicleIds(new Set(filtered.map((i) => i.vehicle_id)));
    setExportDateFrom("");
    setExportDateTo("");
    setShowExportModal(true);
  }, [filtered]);

  const handleExport = useCallback(() => {
    const rows = items.filter((item) => exportVehicleIds.has(item.vehicle_id));
    const exportRows = (exportDateFrom || exportDateTo)
      ? rows.filter((item) => {
          const dates = [item.insurance?.expiry_date, item.inspection?.expiry_date, item.road_tax?.expiry_date, item.extinguisher?.expiry_date, item.tachograph?.expiry_date].filter((d): d is string => !!d);
          return dates.some((d) => (!exportDateFrom || d >= exportDateFrom) && (!exportDateTo || d <= exportDateTo));
        })
      : rows;

    const header = [
      "Mezzo", "Targa", "Capienza",
      "Assicurazione scadenza", "Assicurazione gg", "Assicurazione stato",
      "Collaudo scadenza", "Collaudo gg", "Collaudo stato",
      "Bollo scadenza", "Bollo gg", "Bollo stato",
      "Estintori scadenza", "Estintori gg", "Estintori stato",
      "Tachigrafo scadenza", "Tachigrafo gg", "Tachigrafo stato",
      "Stato generale",
    ];
    const csvRows = exportRows.map((item) => [
      item.label,
      item.plate ?? "",
      item.capacity?.toString() ?? "",
      item.insurance?.expiry_date ?? "",
      item.insurance?.suspension_status === "suspended" ? "" : item.insurance?.days_left?.toString() ?? "",
      item.insurance?.suspension_status === "suspended" ? "sospesa" : item.insurance?.status ?? "missing",
      item.inspection?.expiry_date ?? "",
      item.inspection?.days_left?.toString() ?? "",
      item.inspection?.status ?? "missing",
      item.road_tax?.expiry_date ?? "",
      item.road_tax?.days_left?.toString() ?? "",
      item.road_tax?.status ?? "missing",
      item.extinguisher?.expiry_date ?? "",
      item.extinguisher?.days_left?.toString() ?? "",
      item.extinguisher?.status ?? "missing",
      item.tachograph?.expiry_date ?? "",
      item.tachograph?.days_left?.toString() ?? "",
      item.tachograph?.status ?? "missing",
      item.worst_status,
    ]);
    const csv = [header, ...csvRows]
      .map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(","))
      .join("\r\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `scadenze-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setShowExportModal(false);
  }, [items, exportVehicleIds, exportDateFrom, exportDateTo]);

  const handleExportPDF = useCallback(() => {
    const rows = items.filter((item) => exportVehicleIds.has(item.vehicle_id));
    const exportRows = (exportDateFrom || exportDateTo)
      ? rows.filter((item) => {
          const dates = [item.insurance?.expiry_date, item.inspection?.expiry_date, item.road_tax?.expiry_date, item.extinguisher?.expiry_date, item.tachograph?.expiry_date].filter((d): d is string => !!d);
          return dates.some((d) => (!exportDateFrom || d >= exportDateFrom) && (!exportDateTo || d <= exportDateTo));
        })
      : rows;

    const BG: Record<StatusLevel, string> = {
      expired: "#fee2e2", critical: "#ffedd5", warning: "#fef9c3", missing: "#f8fafc", ok: "#dcfce7",
    };
    const FG: Record<StatusLevel, string> = {
      expired: "#be123c", critical: "#c2410c", warning: "#92400e", missing: "#94a3b8", ok: "#15803d",
    };
    const IT: Record<StatusLevel, string> = {
      expired: "Scaduto", critical: "Critico", warning: "In scadenza", missing: "Non inserito", ok: "Valido",
    };
    const fmt = (iso: string | undefined) => {
      if (!iso) return "—";
      const [y, m, d] = iso.split("-");
      return `${d}/${m}/${y}`;
    };
    const fmtDays = (days: number | null | undefined) => {
      if (days == null) return "—";
      if (days < 0) return `${Math.abs(days)}gg fa`;
      if (days === 0) return "Oggi";
      return `${days}gg`;
    };
    const cell = (entry: ComplianceEntry | null, insurance = false) => {
      if (!entry) return `<td class="missing">—</td>`;
      const s = entry.status;
      if (insurance && entry.suspension_status === "suspended") return `<td style="background:${BG[s]};color:${FG[s]};">Polizza sospesa<br><small>Riattivazione prevista ${entry.suspended_until ? fmt(entry.suspended_until) : "—"}</small><br><small>Scadenza registrata ${fmt(entry.expiry_date)}</small></td>`;
      return `<td style="background:${BG[s]};color:${FG[s]};">${fmt(entry.expiry_date)}<br><small>${fmtDays(entry.days_left)}</small></td>`;
    };

    const tableRows = exportRows.map((item) => {
      const ws = item.worst_status;
      return `<tr>
        <td><strong>${item.label}</strong>${item.plate ? `<br><span class="mono">${item.plate}</span>` : ""}</td>
        <td>${item.capacity ?? "—"}</td>
        ${cell(item.insurance, true)}
        ${cell(item.inspection)}
        ${cell(item.road_tax)}
        ${cell(item.extinguisher)}
        ${cell(item.tachograph)}
        <td style="background:${BG[ws]};color:${FG[ws]};font-weight:600;">${IT[ws]}</td>
      </tr>`;
    }).join("");

    const dateRange = (exportDateFrom || exportDateTo)
      ? ` · Dal ${exportDateFrom ? fmt(exportDateFrom) : "—"} al ${exportDateTo ? fmt(exportDateTo) : "—"}`
      : "";

    const html = `<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8">
<title>Scadenze veicoli — ${new Date().toLocaleDateString("it-IT")}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;font-size:11px;color:#1e293b;padding:20px}
h1{font-size:16px;font-weight:700;margin-bottom:4px}
.meta{font-size:10px;color:#64748b;margin-bottom:16px}
table{width:100%;border-collapse:collapse}
th{background:#f1f5f9;color:#475569;font-size:9px;text-transform:uppercase;letter-spacing:.05em;padding:6px 8px;text-align:left;border-bottom:2px solid #e2e8f0}
td{padding:6px 8px;border-bottom:1px solid #f1f5f9;vertical-align:middle}
.mono{font-family:monospace;font-size:9px;color:#94a3b8}
small{font-size:9px;opacity:.75}
.missing{color:#94a3b8}
@media print{
  body{padding:10px}
  @page{size:A4 landscape;margin:12mm}
  -webkit-print-color-adjust:exact;
  print-color-adjust:exact
}
</style></head><body>
<h1>Scadenze documenti veicoli</h1>
<div class="meta">Generato il ${new Date().toLocaleDateString("it-IT")} alle ${new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })}${dateRange} · ${exportRows.length} veicol${exportRows.length === 1 ? "o" : "i"}</div>
<table><thead><tr>
  <th>Mezzo</th><th>Cap.</th><th>Assicurazione</th><th>Collaudo</th><th>Bollo</th><th>Estintori</th><th>Tachigrafo</th><th>Stato</th>
</tr></thead><tbody>${tableRows}</tbody></table>
</body></html>`;

    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
    setShowExportModal(false);
  }, [items, exportVehicleIds, exportDateFrom, exportDateTo]);

  const loadGracePeriods = useCallback(async () => {
    if (!supabase) return;
    setGraceLoading(true);
    const { data } = await supabase
      .from("vehicle_compliance_grace_periods")
      .select("compliance_type, grace_days");
    const defaults: GracePeriod[] = (["insurance", "inspection", "tachograph", "extinguisher"] as const).map((t) => ({
      compliance_type: t,
      grace_days: (data as GracePeriod[] | null)?.find((r) => r.compliance_type === t)?.grace_days ?? (t === "insurance" ? 15 : 0),
    }));
    setGracePeriods(defaults);
    setGraceLoading(false);
  }, []);

  const openGraceModal = useCallback(() => {
    setShowGraceModal(true);
    void loadGracePeriods();
  }, [loadGracePeriods]);

  const saveGracePeriods = useCallback(async () => {
    if (!supabase) return;
    setGraceSaving(true);
    const { data: session } = await supabase.auth.getSession();
    const userId = session.session?.user?.id ?? null;
    for (const gp of gracePeriods) {
      if (gp.compliance_type === "inspection") continue;
      await supabase.from("vehicle_compliance_grace_periods").upsert(
        { compliance_type: gp.compliance_type, grace_days: gp.grace_days, updated_by: userId },
        { onConflict: "tenant_id,compliance_type" }
      );
    }
    setGraceSaving(false);
    setShowGraceModal(false);
    await load();
    showToast("Proroghe salvate", true);
  }, [gracePeriods, load, showToast]);

  // Calendar data for the visible month, reused by UI and PDF export.
  const calendarData = useMemo(() => {
    const { year, month } = calendarMonth;
    const map: Record<number, CalendarEntry[]> = {};
    for (const item of filtered) {
      const types: [string, ComplianceEntry | null][] = [
        ["insurance", item.insurance],
        ["inspection", item.inspection],
        ["road_tax", item.road_tax],
        ["extinguisher", item.extinguisher],
        ["tachograph", item.tachograph],
      ];
      for (const [type, entry] of types) {
        if (!entry?.expiry_date) continue;
        if (type === "insurance" && entry.suspension_status === "suspended") {
          if (entry.suspended_until) {
            const planned = new Date(`${entry.suspended_until}T12:00:00Z`);
            if (planned.getUTCFullYear() === year && planned.getUTCMonth() === month) {
              const day = planned.getUTCDate();
              if (!map[day]) map[day] = [];
              map[day].push({ vehicleId: item.vehicle_id, label: item.label, plate: item.plate,
                type: "insurance_reactivation", status: entry.status, expiryDate: entry.suspended_until,
                daysLeft: Math.round((planned.getTime() - new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`).getTime()) / 86400000) });
            }
          }
          continue;
        }
        const d = new Date(entry.expiry_date + "T00:00:00Z");
        if (d.getFullYear() === year && d.getMonth() === month) {
          const day = d.getDate();
          if (!map[day]) map[day] = [];
          map[day].push({
            vehicleId: item.vehicle_id,
            label: item.label,
            plate: item.plate,
            type,
            status: entry.status,
            expiryDate: entry.expiry_date,
            daysLeft: entry.days_left,
          });
        }
        // Insurance: add a second dot for the effective coverage deadline.
        if (type === "insurance") {
          const gd = new Date((entry.effective_expiry_date ?? entry.expiry_date) + "T12:00:00Z");
          if (gd.getUTCFullYear() === year && gd.getUTCMonth() === month) {
            const graceDay = gd.getUTCDate();
            if (!map[graceDay]) map[graceDay] = [];
            map[graceDay].push({
              vehicleId: item.vehicle_id,
              label: item.label,
                plate: item.plate,
                type: "insurance_grace",
                status: entry.status,
                expiryDate: gd.toISOString().slice(0, 10),
                daysLeft: entry.days_left === null ? null : entry.days_left + insuranceGraceDays,
              });
            }
          }
        }
    }
    for (const day of Object.keys(map)) {
      map[Number(day)]?.sort((a, b) =>
        STATUS_RANK[a.status] - STATUS_RANK[b.status]
        || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999)
        || a.label.localeCompare(b.label, "it", { numeric: true, sensitivity: "base" })
      );
    }
    return map;
  }, [filtered, calendarMonth, insuranceGraceDays]);

  const calendarExportRows = useMemo(() => {
    return Object.entries(calendarData)
      .flatMap(([day, entries]) => entries.map((entry) => ({ day: Number(day), ...entry })))
      .sort((a, b) =>
        a.day - b.day
        || STATUS_RANK[a.status] - STATUS_RANK[b.status]
        || a.label.localeCompare(b.label, "it", { numeric: true, sensitivity: "base" })
      );
  }, [calendarData]);

  const handleExportCalendarPDF = useCallback(() => {
    const { year, month } = calendarMonth;
    const monthLabel = new Date(year, month, 1).toLocaleDateString("it-IT", { month: "long", year: "numeric" });
    const BG: Record<StatusLevel, string> = {
      expired: "#fee2e2", critical: "#ffedd5", warning: "#fef9c3", missing: "#f8fafc", ok: "#dcfce7",
    };
    const FG: Record<StatusLevel, string> = {
      expired: "#be123c", critical: "#c2410c", warning: "#92400e", missing: "#94a3b8", ok: "#15803d",
    };

    const rows = calendarExportRows.map((entry) => `
      <tr>
        <td>${String(entry.day).padStart(2, "0")}/${String(month + 1).padStart(2, "0")}/${year}</td>
        <td><strong>${entry.label}</strong>${entry.plate ? `<br><span class="mono">${entry.plate}</span>` : ""}</td>
        <td>${COMPLIANCE_TYPE_LABELS[entry.type] ?? entry.type}</td>
        <td style="background:${BG[entry.status]};color:${FG[entry.status]};font-weight:700;">${STATUS_LABEL[entry.status]}</td>
        <td>${formatDate(entry.expiryDate)}</td>
        <td>${formatDays(entry.daysLeft)}</td>
      </tr>
    `).join("");

    const html = `<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8">
<title>Calendario scadenze — ${monthLabel}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;font-size:11px;color:#1e293b;padding:20px}
h1{font-size:18px;font-weight:800;margin-bottom:4px;text-transform:capitalize}
.meta{font-size:10px;color:#64748b;margin-bottom:16px}
table{width:100%;border-collapse:collapse}
th{background:#f1f5f9;color:#475569;font-size:9px;text-transform:uppercase;letter-spacing:.05em;padding:6px 8px;text-align:left;border-bottom:2px solid #e2e8f0}
td{padding:6px 8px;border-bottom:1px solid #f1f5f9;vertical-align:middle}
.mono{font-family:monospace;font-size:9px;color:#94a3b8}
@media print{
  body{padding:10px}
  @page{size:A4 portrait;margin:12mm}
  -webkit-print-color-adjust:exact;
  print-color-adjust:exact
}
</style></head><body>
<h1>Calendario scadenze ${monthLabel}</h1>
<div class="meta">Generato il ${new Date().toLocaleDateString("it-IT")} alle ${new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" })} · ${calendarExportRows.length} scadenz${calendarExportRows.length === 1 ? "a" : "e"}</div>
<table><thead><tr>
  <th>Data</th><th>Mezzo</th><th>Documento</th><th>Stato</th><th>Scadenza</th><th>Residuo</th>
</tr></thead><tbody>${rows || '<tr><td colspan="6">Nessuna scadenza nel mese visibile.</td></tr>'}</tbody></table>
</body></html>`;

    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  }, [calendarExportRows, calendarMonth]);

  const CAL_TYPE_COLOR: Record<string, string> = {
    insurance: "bg-rose-400",
    insurance_reactivation: "bg-amber-500",
    insurance_grace: "bg-rose-200",
    inspection: "bg-blue-400",
    road_tax: "bg-slate-500",
    extinguisher: "bg-orange-400",
    tachograph: "bg-emerald-500",
  };

  const renderTableCell = (item: VehicleCompliance, tab: PanelTab, entry: ComplianceEntry | null) => {
    const openCellEditor = (event: React.MouseEvent) => {
      event.stopPropagation();
      void openPanel(item, tab, true);
    };

    if (!entry) {
      return (
        <button
          type="button"
          onClick={openCellEditor}
          className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-500 hover:border-slate-400 hover:bg-slate-100"
        >
          + Inserisci
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={openCellEditor}
        className={`inline-flex flex-col gap-0.5 rounded-lg px-2 py-1 text-left text-xs font-medium transition hover:opacity-85 ${STATUS_CELL[entry.status]}`}
      >
        {tab === "insurance" && entry.suspension_status === "suspended" ? (
          <><span className="font-bold">Polizza sospesa</span><span className="opacity-75">Riattivazione prevista: {entry.suspended_until ? formatDate(entry.suspended_until) : "—"}</span></>
        ) : (
          <><span>{formatDate(entry.expiry_date)}</span><span className="opacity-75">{tab === "insurance" && entry.source === "archived_policy" ? "Non attuale · verifica" : formatDays(entry.days_left)}</span></>
        )}
      </button>
    );
  };

  return (
    <section className="page-section">
      <PageHeader
        title="Scadenze documenti"
        subtitle="Assicurazioni, collaudi, estintori e tachigrafi — stato in tempo reale."
        breadcrumbs={[
          { label: "Operazioni", href: "/dashboard" },
          { label: "Flotta", href: "/fleet-ops" },
          { label: "Scadenze documenti" },
        ]}
      />

      {/* Clickable stat cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([
          { key: "expired" as StatusFilter, label: "Scaduti", value: stats.expired, color: "text-rose-700", bg: "bg-rose-50 border-rose-200", ring: "ring-rose-400" },
          { key: "critical" as StatusFilter, label: "Critici (≤7 gg)", value: stats.critical, color: "text-orange-700", bg: "bg-orange-50 border-orange-200", ring: "ring-orange-400" },
          { key: "warning" as StatusFilter, label: "In scadenza (≤30 gg)", value: stats.warning, color: "text-amber-700", bg: "bg-amber-50 border-amber-200", ring: "ring-amber-400" },
          { key: "ok" as StatusFilter, label: "Validi", value: stats.ok, color: "text-emerald-700", bg: "bg-white border-slate-200", ring: "ring-emerald-400" },
        ]).map((stat) => (
          <button
            key={stat.key}
            type="button"
            onClick={() => toggleStatusFilter(stat.key)}
            className={`rounded-2xl border p-4 text-left transition-all ${stat.bg} ${statusFilter === stat.key ? `ring-2 ${stat.ring}` : "hover:opacity-80"}`}
          >
            <div className={`text-3xl font-bold tabular-nums ${stat.color}`}>
              {loading ? <span className="text-slate-300">…</span> : stat.value}
            </div>
            <div className="mt-1 text-xs text-slate-500">{stat.label}</div>
            {statusFilter === stat.key && (
              <div className="mt-1.5 text-[10px] font-semibold text-slate-500">Filtro attivo · clicca per rimuovere</div>
            )}
          </button>
        ))}
      </div>

      {/* Filter bar */}
      <SectionCard>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            type="text"
            placeholder="Cerca mezzo o targa…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="input-saas h-9 w-full sm:w-64"
          />
          <select
            value={docFilter}
            onChange={(e) => setDocFilter(e.target.value as DocType)}
            className="input-saas h-9 w-full sm:w-44"
          >
            {(Object.keys(DOC_LABELS) as DocType[]).map((k) => (
              <option key={k} value={k}>{DOC_LABELS[k]}</option>
            ))}
          </select>
          {(search || statusFilter !== "all" || docFilter !== "all") && (
            <button
              type="button"
              onClick={() => { setSearch(""); setStatusFilter("all"); setDocFilter("all"); }}
              className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50"
            >
              Azzera filtri
            </button>
          )}
          <div className="ml-auto flex items-center gap-2 shrink-0">
            <div className="text-xs text-slate-400">
              {loading ? "Caricamento…" : `${filtered.length} veicol${filtered.length === 1 ? "o" : "i"}`}
            </div>
            {/* View toggle */}
            <div className="flex rounded-lg border border-slate-200 overflow-hidden">
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`px-3 py-1.5 text-xs font-semibold transition-colors ${viewMode === "list" ? "bg-blue-600 text-white" : "bg-white text-slate-500 hover:bg-slate-50"}`}
              >
                Lista
              </button>
              <button
                type="button"
                onClick={() => setViewMode("calendar")}
                className={`px-3 py-1.5 text-xs font-semibold transition-colors border-l border-slate-200 ${viewMode === "calendar" ? "bg-blue-600 text-white" : "bg-white text-slate-500 hover:bg-slate-50"}`}
              >
                Calendario
              </button>
            </div>
            {/* Export button */}
            <button
              type="button"
              onClick={openExportModal}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              ↓ Esporta
            </button>
            {/* Grace periods button */}
            <button
              type="button"
              onClick={openGraceModal}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              ⚙ Proroghe
            </button>
          </div>
        </div>
      </SectionCard>

      {/* Calendar view */}
      {viewMode === "calendar" && !loading && (
        <SectionCard>
          {(() => {
            const { year, month } = calendarMonth;
            const monthName = new Date(year, month, 1).toLocaleDateString("it-IT", { month: "long", year: "numeric" });
            const firstDow = new Date(year, month, 1).getDay(); // 0=Sun
            const startOffset = (firstDow + 6) % 7; // Mon=0
            const daysInMonth = new Date(year, month + 1, 0).getDate();
            const cells: (number | null)[] = [
              ...Array(startOffset).fill(null),
              ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
            ];
            const today = new Date();
            const isCurrentMonth = today.getFullYear() === year && today.getMonth() === month;
            return (
              <>
                <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center justify-between sm:justify-start sm:gap-3">
                    <button
                      type="button"
                      onClick={() => setCalendarMonth((m) => {
                        const d = new Date(m.year, m.month - 1, 1);
                        return { year: d.getFullYear(), month: d.getMonth() };
                      })}
                      className="rounded-lg border border-slate-200 px-3 py-1 text-sm text-slate-600 hover:bg-slate-50"
                    >
                      ‹
                    </button>
                    <div className="text-sm font-bold text-slate-800 capitalize">{monthName}</div>
                    <button
                      type="button"
                      onClick={() => setCalendarMonth((m) => {
                        const d = new Date(m.year, m.month + 1, 1);
                        return { year: d.getFullYear(), month: d.getMonth() };
                      })}
                      className="rounded-lg border border-slate-200 px-3 py-1 text-sm text-slate-600 hover:bg-slate-50"
                    >
                      ›
                    </button>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleExportCalendarPDF}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                    >
                      PDF calendario
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-7 gap-1 mb-1">
                  {["Lun", "Mar", "Mer", "Gio", "Ven", "Sab", "Dom"].map((d) => (
                    <div key={d} className="text-center text-[10px] font-bold text-slate-400 uppercase">{d}</div>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {cells.map((day, i) => {
                    if (!day) return <div key={`e-${i}`} />;
                    const entries = calendarData[day] ?? [];
                    const isToday = isCurrentMonth && today.getDate() === day;
                    const isSelected = calendarDay === day;
                    return (
                      <button
                        key={day}
                        type="button"
                        onClick={() => setCalendarDay((prev) => prev === day ? null : day)}
                        className={`rounded-lg border p-1.5 text-left transition-colors ${
                          isSelected ? "border-blue-400 bg-blue-50" :
                          isToday ? "border-blue-200 bg-blue-50/40" :
                          entries.length > 0 ? "border-slate-200 bg-white hover:bg-slate-50" :
                          "border-transparent hover:bg-slate-50"
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between">
                          <div className={`text-xs font-semibold ${isToday ? "text-blue-600" : "text-slate-700"}`}>{day}</div>
                          {entries.length > 0 && (
                            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">
                              {entries.length}
                            </span>
                          )}
                        </div>
                        {entries.length > 0 ? (
                          <div className="space-y-1">
                            {entries.slice(0, 3).map((e, ei) => (
                              <div
                                key={`${e.vehicleId}-${e.type}-${ei}`}
                                title={`${e.label} — ${COMPLIANCE_TYPE_LABELS[e.type] ?? e.type}`}
                                className="flex items-start gap-1 rounded-md bg-slate-50 px-1.5 py-1"
                              >
                                <span className={`mt-1 inline-block h-2 w-2 shrink-0 rounded-full ${CAL_TYPE_COLOR[e.type] ?? "bg-slate-400"}`} />
                                <div className="min-w-0">
                                  <div className="truncate text-[10px] font-semibold text-slate-700">{e.label}</div>
                                  <div className="truncate text-[9px] text-slate-500">{CALENDAR_TYPE_SHORT_LABEL[e.type] ?? COMPLIANCE_TYPE_LABELS[e.type] ?? e.type}</div>
                                </div>
                              </div>
                            ))}
                            {entries.length > 3 && <div className="text-[10px] font-medium text-slate-400">+{entries.length - 3} altre</div>}
                          </div>
                        ) : (
                          <div className="min-h-[56px]" />
                        )}
                      </button>
                    );
                  })}
                </div>
                {/* Legend */}
                <div className="flex flex-wrap gap-3 mt-4 pt-3 border-t border-slate-100">
                  {Object.entries(CAL_TYPE_COLOR).map(([type, color]) => (
                    <div key={type} className="flex items-center gap-1.5 text-xs text-slate-500">
                      <span className={`inline-block h-2.5 w-2.5 rounded-full ${color}`} />
                      {COMPLIANCE_TYPE_LABELS[type]}
                    </div>
                  ))}
                </div>
                {/* Day detail */}
                {calendarDay !== null && (
                  <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="text-sm font-bold text-slate-700 mb-3">
                      Scadenze del {calendarDay} {new Date(year, month, 1).toLocaleDateString("it-IT", { month: "long" })}
                    </div>
                    {(calendarData[calendarDay] ?? []).length === 0 ? (
                      <div className="text-sm text-slate-400">Nessuna scadenza</div>
                    ) : (
                      <div className="space-y-2">
                        {(calendarData[calendarDay] ?? []).map((e, i) => (
                          <div key={i} className="flex items-center gap-2 text-sm">
                            <span className={`inline-block h-2.5 w-2.5 rounded-full shrink-0 ${CAL_TYPE_COLOR[e.type] ?? "bg-slate-400"}`} />
                            <span className="font-medium text-slate-800">{e.label}</span>
                            {e.plate && <span className="text-xs font-mono text-slate-400">{e.plate}</span>}
                            <span className="text-xs text-slate-500 ml-auto">{COMPLIANCE_TYPE_LABELS[e.type] ?? e.type}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            );
          })()}
        </SectionCard>
      )}

      {viewMode === "list" && loading ? (
        <SectionCard>
          <div className="py-12 text-center text-sm text-slate-400">Caricamento...</div>
        </SectionCard>
      ) : viewMode === "list" && filtered.length === 0 && !loading ? (
        <SectionCard>
          <div className="py-12 text-center text-sm text-slate-400">Nessun veicolo trovato per i filtri correnti</div>
        </SectionCard>
      ) : viewMode === "list" ? (
        <>
          {/* Mobile card grid (hidden on sm+) */}
          <div className="sm:hidden space-y-3">
            {filtered.map((item) => (
              <article
                key={item.vehicle_id}
                className={`w-full rounded-2xl border bg-white text-left shadow-sm transition-shadow hover:shadow-md ${STATUS_LEFT_BORDER[item.worst_status]}`}
              >
                <div className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <button type="button" onClick={() => openPanel(item)} className="text-left">
                      <div className="font-semibold text-slate-900">{item.label}</div>
                      {item.plate && <div className="text-xs font-mono text-slate-500">{item.plate}</div>}
                    </button>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${STATUS_CELL[item.worst_status]}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[item.worst_status]}`} />
                        {STATUS_LABEL[item.worst_status]}
                      </span>
                      {!item.active && (
                        <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                          Inattivo
                        </span>
                      )}
                      {item.compliance_override && (
                        <span className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                          Forzato
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {([
                      ["Assicurazione", "insurance", item.insurance],
                      ["Collaudo", "inspection", item.inspection],
                      ["Bollo", "road_tax", item.road_tax],
                      ["Estintori", "extinguisher", item.extinguisher],
                      ["Tachigrafo", "tachograph", item.tachograph],
                    ] as const).map(([label, tab, entry]) => (
                      <button key={label} type="button" onClick={(event) => { event.stopPropagation(); void openPanel(item, tab, true); }} className="text-left">
                        <CompliancePill label={label} entry={entry} />
                      </button>
                    ))}
                  </div>
                </div>
              </article>
            ))}
          </div>

          {/* Desktop table (hidden on <sm) */}
          <SectionCard className="hidden sm:block">
            {/* Scorre dentro il riquadro, così l'intestazione resta visibile */}
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-white shadow-[0_1px_0_0_rgb(226_232_240)]">
                  <tr className="border-b border-slate-200 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    <th className="pb-3 pr-3 pt-2">Mezzo</th>
                    <th className="pb-3 pr-3">Stato</th>
                    <th className="hidden pb-3 pr-3 md:table-cell">Ind.</th>
                    <th className="pb-3 pr-3">Assicurazione</th>
                    <th className="hidden pb-3 pr-3 md:table-cell">Collaudo</th>
                    <th className="hidden pb-3 pr-3 lg:table-cell">Bollo</th>
                    <th className="hidden pb-3 pr-3 xl:table-cell">Estintori</th>
                    <th className="hidden pb-3 xl:table-cell">Tachigrafo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((item) => (
                    <tr
                      key={item.vehicle_id}
                      className={`cursor-pointer transition-colors ${STATUS_ROW_BG[item.worst_status]}`}
                      onClick={() => openPanel(item)}
                    >
                      <td className="py-3 pr-3">
                        <div className="font-semibold text-slate-800">{item.label}</div>
                        {item.plate && <div className="text-xs font-mono text-slate-400">{item.plate}</div>}
                      </td>
                      <td className="py-3 pr-3">
                        <div className="flex flex-col gap-1">
                          <span className={`inline-flex w-fit items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_CELL[item.worst_status]}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[item.worst_status]}`} />
                            {STATUS_LABEL[item.worst_status]}
                          </span>
                          {!item.active && (
                            <span className="inline-flex w-fit items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                              Inattivo
                            </span>
                          )}
                          {item.compliance_override && (
                            <span className="inline-flex w-fit items-center rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                              Forzato
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="hidden py-3 pr-3 md:table-cell">
                        <ComplianceDots item={item} />
                      </td>
                      <td className="py-3 pr-3">{renderTableCell(item, "insurance", item.insurance)}</td>
                      <td className="hidden py-3 pr-3 md:table-cell">{renderTableCell(item, "inspection", item.inspection)}</td>
                      <td className="hidden py-3 pr-3 lg:table-cell">{renderTableCell(item, "road_tax", item.road_tax)}</td>
                      <td className="hidden py-3 pr-3 xl:table-cell">{renderTableCell(item, "extinguisher", item.extinguisher)}</td>
                      <td className="hidden py-3 xl:table-cell">{renderTableCell(item, "tachograph", item.tachograph)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard>
        </>
      ) : null}

      {/* Export modal */}
      {showExportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-base font-bold text-slate-900 mb-1">Esporta scadenze</h2>
            <p className="text-xs text-slate-500 mb-4">Seleziona i mezzi e l&apos;intervallo di scadenza da esportare.</p>
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div>
                <label className="label text-xs">Scadenza dal</label>
                <input type="date" className="input text-sm" value={exportDateFrom} onChange={(e) => setExportDateFrom(e.target.value)} />
              </div>
              <div>
                <label className="label text-xs">al</label>
                <input type="date" className="input text-sm" value={exportDateTo} onChange={(e) => setExportDateTo(e.target.value)} />
              </div>
            </div>
            <div className="mb-5">
              <div className="flex items-center justify-between mb-2">
                <div className="text-xs font-semibold text-slate-700">Mezzi ({exportVehicleIds.size} selezionati)</div>
                <div className="flex gap-3">
                  <button type="button" onClick={() => setExportVehicleIds(new Set(filtered.map((i) => i.vehicle_id)))} className="text-xs text-blue-600 hover:underline">Tutti</button>
                  <button type="button" onClick={() => setExportVehicleIds(new Set())} className="text-xs text-slate-400 hover:underline">Nessuno</button>
                </div>
              </div>
              <div className="max-h-48 overflow-y-auto space-y-0.5 rounded-xl border border-slate-200 p-2">
                {filtered.map((item) => (
                  <label key={item.vehicle_id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50 cursor-pointer text-sm">
                    <input
                      type="checkbox"
                      checked={exportVehicleIds.has(item.vehicle_id)}
                      onChange={(e) => setExportVehicleIds((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(item.vehicle_id); else next.delete(item.vehicle_id);
                        return next;
                      })}
                      className="rounded border-slate-300"
                    />
                    <span className="font-medium text-slate-800">{item.label}</span>
                    {item.plate && <span className="text-xs font-mono text-slate-400">{item.plate}</span>}
                    <span className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_CELL[item.worst_status]}`}>
                      {STATUS_LABEL[item.worst_status]}
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleExport}
                disabled={exportVehicleIds.size === 0}
                className="btn-primary flex-1 disabled:opacity-50"
              >
                CSV
              </button>
              <button
                type="button"
                onClick={handleExportPDF}
                disabled={exportVehicleIds.size === 0}
                className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                PDF
              </button>
              <button
                type="button"
                onClick={() => setShowExportModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50"
              >
                Annulla
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Grace periods modal */}
      {showGraceModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
            <h2 className="text-base font-bold text-slate-900 mb-1">Proroghe scadenze</h2>
            <p className="text-xs text-slate-500 mb-5">Giorni di tolleranza dopo la scadenza dove previsti. Il collaudo segue la regola fissa entro fine mese.</p>
            {graceLoading ? (
              <div className="py-8 text-center text-sm text-slate-400">Caricamento...</div>
            ) : (
              <div className="space-y-3">
                {gracePeriods.map((gp) => (
                  <div key={gp.compliance_type} className="flex items-center justify-between gap-4">
                    <label className="text-sm font-medium text-slate-700 w-36">
                      {COMPLIANCE_TYPE_LABELS[gp.compliance_type] ?? gp.compliance_type}
                      <span className="ml-1 text-xs text-slate-400">
                        {gp.compliance_type === "inspection" ? "(entro fine mese)" : `(+${gp.grace_days} giorni)`}
                      </span>
                    </label>
                    {gp.compliance_type === "inspection" ? (
                      <div className="input-saas flex w-24 items-center justify-end bg-slate-50 text-right text-slate-400">
                        Regola fissa
                      </div>
                    ) : (
                      <input
                        type="number"
                        min="0"
                        max="365"
                        value={gp.grace_days}
                        onChange={(e) => setGracePeriods((prev) =>
                          prev.map((p) => p.compliance_type === gp.compliance_type ? { ...p, grace_days: Number(e.target.value) } : p)
                        )}
                        className="input-saas w-24 text-right"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-2 mt-6">
              <button
                type="button"
                onClick={() => void saveGracePeriods()}
                disabled={graceSaving || graceLoading}
                className="btn-primary flex-1 disabled:opacity-50"
              >
                {graceSaving ? "Salvataggio..." : "Salva"}
              </button>
              <button
                type="button"
                onClick={() => setShowGraceModal(false)}
                className="rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50"
              >
                Annulla
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Side panel */}
      <SidePanel
        open={!!panel}
        title={panel?.label ?? ""}
        subtitle={panel?.plate ?? undefined}
        onClose={() => setPanel(null)}
        widthClassName="max-w-xl"
      >
        {panel && (() => {
          const panelVehicle = items.find((i) => i.vehicle_id === panel.vehicleId);
          const activeOverride = panelVehicle?.compliance_override ?? null;
          const currentRecord = getCurrentRecordForTab(panelTab, panelRecords);
          return (
            <div className="space-y-5">
              {/* Override status */}
              {activeOverride ? (
                <div className="rounded-xl border border-violet-200 bg-violet-50 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-violet-800">Operatività forzata attiva</div>
                      <div className="mt-0.5 text-xs text-violet-700">{activeOverride.reason}</div>
                      <div className="mt-0.5 text-xs text-violet-600">
                        Scade: {formatDate(activeOverride.until.slice(0, 10))}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleOverride(true)}
                      disabled={savingOverride}
                      className="rounded-lg border border-violet-300 bg-white px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50"
                    >
                      Rimuovi
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  {!showOverrideForm ? (
                    <button
                      type="button"
                      onClick={() => setShowOverrideForm(true)}
                      className="w-full rounded-xl border border-dashed border-orange-300 bg-orange-50 py-2 text-xs font-semibold text-orange-700 hover:bg-orange-100"
                    >
                      Forza operatività mezzo (override scadenze)
                    </button>
                  ) : (
                    <div className="rounded-xl border border-orange-200 bg-orange-50 p-3 space-y-3">
                      <div className="text-sm font-semibold text-orange-800">Override operativo</div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className="label text-xs">Valido fino al *</label>
                          <input
                            type="date"
                            className="input text-sm"
                            value={overrideForm.until}
                            onChange={(e) => setOverrideForm((f) => ({ ...f, until: e.target.value }))}
                          />
                        </div>
                        <div>
                          <label className="label text-xs">Motivazione *</label>
                          <input
                            className="input text-sm"
                            placeholder="es. Polizza in rinnovo"
                            value={overrideForm.reason}
                            onChange={(e) => setOverrideForm((f) => ({ ...f, reason: e.target.value }))}
                          />
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleOverride(false)}
                          disabled={savingOverride}
                          className="btn-primary flex-1 text-sm"
                        >
                          {savingOverride ? "..." : "Conferma override"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowOverrideForm(false)}
                          className="btn-secondary text-sm"
                        >
                          Annulla
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab bar */}
              <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 sm:grid-cols-5">
                {(["insurance", "inspection", "road_tax", "extinguisher", "tachograph"] as const).map((tab) => {
                  const labels = { insurance: "Assicurazione", inspection: "Collaudo", road_tax: "Bollo", extinguisher: "Estintori", tachograph: "Tachigrafo" };
                  const entry = panelVehicle?.[tab] ?? null;
                  const s: StatusLevel = entry?.status ?? "missing";
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => { setPanelTab(tab); setShowForm(false); }}
                      className={`rounded-lg py-1.5 text-xs font-semibold transition-colors ${
                        panelTab === tab ? "bg-white shadow text-slate-900" : "text-slate-500 hover:text-slate-700"
                      }`}
                    >
                      <span className="flex items-center justify-center gap-1.5">
                        <span className={`h-1.5 w-1.5 rounded-full ${STATUS_DOT[s]}`} />
                        {labels[tab]}
                      </span>
                    </button>
                  );
                })}
              </div>

              {panelLoading ? (
                <div className="py-8 text-center text-slate-400 text-sm">Caricamento...</div>
              ) : (
                <>
                  <RecordList tab={panelTab} records={panelRecords} roadTaxEntry={panelVehicle?.road_tax ?? null} />

                  {!showForm ? (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {(currentRecord || (panelTab === "road_tax" && panelVehicle?.road_tax)) ? (
                        <button
                          type="button"
                          onClick={() => { setFormMode("update"); setShowForm(true); }}
                          className="btn-primary w-full"
                        >
                          Modifica data
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => { resetForms(); setFormMode("insert"); setShowForm(true); }}
                          className="btn-primary w-full"
                        >
                          + Inserisci scadenza
                        </button>
                      )}
                      {panelTab !== "road_tax" ? (
                        <button
                          type="button"
                          onClick={() => { resetForms(); setFormMode("insert"); setShowForm(true); }}
                          className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          + Nuova polizza / rinnovo
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                      <div className="text-sm font-semibold text-slate-800">
                        {formMode === "update" ? "Modifica scadenza" : "Nuova scadenza"} · {panelTab === "insurance" ? "Assicurazione" : panelTab === "inspection" ? "Collaudo" : panelTab === "road_tax" ? "Bollo" : panelTab === "extinguisher" ? "Estintore" : "Tachigrafo"}
                      </div>
                      {formMode === "update" ? (
                        <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-700">
                          Stai modificando la scadenza attuale. Se invece devi registrare un rinnovo o una nuova polizza, chiudi questo form e usa `+ Nuova polizza / rinnovo`.
                        </div>
                      ) : null}

                      {panelTab === "insurance" && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Compagnia *</label>
                              <input className="input" value={insuranceForm.company} onChange={(e) => setInsuranceForm((f) => ({ ...f, company: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">N. polizza</label>
                              <input className="input" value={insuranceForm.policy_number} onChange={(e) => setInsuranceForm((f) => ({ ...f, policy_number: e.target.value }))} />
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Scadenza *</label>
                              <input type="date" className="input" value={insuranceForm.expiry_date} onChange={(e) => setInsuranceForm((f) => ({ ...f, expiry_date: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Pagamento</label>
                              <select className="input" value={insuranceForm.payment_frequency}
                                onChange={(e) => setInsuranceForm((f) => ({ ...f, payment_frequency: e.target.value === "semiannual" ? "semiannual" : "annual" }))}>
                                <option value="annual">Annuale (una rata)</option>
                                <option value="semiannual">Semestrale (due rate)</option>
                              </select>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div>
                              <label className="label">Premio annuo (€)</label>
                              <input type="text" inputMode="decimal" placeholder="Es. 1200,50" className="input" value={insuranceForm.annual_amount_cents}
                                onChange={(e) => setInsuranceForm((f) => ({ ...f, annual_amount_cents: e.target.value }))} />
                            </div>
                            {insuranceForm.payment_frequency === "semiannual" ? (
                              <>
                                <div>
                                  <label className="label">Rata semestrale (€)</label>
                                  <input type="text" inputMode="decimal" className="input" value={insuranceForm.installment_amount}
                                    placeholder={euroToCents(insuranceForm.annual_amount_cents) != null ? centsToEuroInput(Math.round((euroToCents(insuranceForm.annual_amount_cents) ?? 0) / 2)) : "Es. 600"}
                                    onChange={(e) => setInsuranceForm((f) => ({ ...f, installment_amount: e.target.value }))} />
                                </div>
                                <div>
                                  <label className="label">Data seconda rata</label>
                                  <input type="date" className="input" value={insuranceForm.second_installment_date}
                                    onChange={(e) => setInsuranceForm((f) => ({ ...f, second_installment_date: e.target.value }))} />
                                </div>
                              </>
                            ) : null}
                          </div>
                          {insuranceForm.payment_frequency === "semiannual" ? (
                            <p className="text-xs text-slate-500">Se lasci vuota la rata, il premio annuo vale il doppio della rata e viceversa. Per la seconda rata arriva un avviso 7 giorni prima.</p>
                          ) : null}
                          <div>
                            <label className="label">Note</label>
                            <input className="input" value={insuranceForm.notes} onChange={(e) => setInsuranceForm((f) => ({ ...f, notes: e.target.value }))} />
                          </div>
                          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                            <p className="mb-2 text-sm font-semibold text-amber-900">Sospensione della polizza</p>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                              <label className="label">Dal<input type="date" className="input" value={insuranceForm.suspended_from} onChange={e => setInsuranceForm(f => ({ ...f, suspended_from: e.target.value }))} /></label>
                              <label className="label">Al (previsto)<input type="date" className="input" value={insuranceForm.suspended_until} onChange={e => setInsuranceForm(f => ({ ...f, suspended_until: e.target.value }))} /></label>
                              <label className="label">Riattivata il (se anticipata)<input type="date" className="input" value={insuranceForm.reactivated_on} onChange={e => setInsuranceForm(f => ({ ...f, reactivated_on: e.target.value }))} /></label>
                            </div>
                          </div>
                        </>
                      )}

                      {panelTab === "inspection" && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Data collaudo *</label>
                              <input type="date" className="input" value={inspectionForm.inspection_date} onChange={(e) => setInspectionForm((f) => ({ ...f, inspection_date: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Scadenza *</label>
                              <input type="date" className="input" value={inspectionForm.expiry_date} onChange={(e) => setInspectionForm((f) => ({ ...f, expiry_date: e.target.value }))} />
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Centro revisioni</label>
                              <input className="input" value={inspectionForm.inspection_center} onChange={(e) => setInspectionForm((f) => ({ ...f, inspection_center: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Esito</label>
                              <select className="input" value={inspectionForm.outcome} onChange={(e) => setInspectionForm((f) => ({ ...f, outcome: e.target.value as typeof f.outcome }))}>
                                <option value="passed">Superato</option>
                                <option value="pending">In attesa</option>
                                <option value="failed">Bocciato</option>
                              </select>
                            </div>
                          </div>
                          <div>
                            <label className="label">Note</label>
                            <input className="input" value={inspectionForm.notes} onChange={(e) => setInspectionForm((f) => ({ ...f, notes: e.target.value }))} />
                          </div>
                        </>
                      )}

                      {panelTab === "road_tax" && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Scadenza *</label>
                              <input type="date" className="input" value={roadTaxForm.expiry_date} onChange={(e) => setRoadTaxForm((f) => ({ ...f, expiry_date: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Note</label>
                              <input className="input bg-slate-50 text-slate-400" value={roadTaxForm.notes} onChange={(e) => setRoadTaxForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Non ancora supportate per il bollo" disabled />
                            </div>
                          </div>
                        </>
                      )}

                      {panelTab === "extinguisher" && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">N. seriale</label>
                              <input className="input" value={extinguisherForm.serial_number} onChange={(e) => setExtinguisherForm((f) => ({ ...f, serial_number: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Scadenza *</label>
                              <input type="date" className="input" value={extinguisherForm.expiry_date} onChange={(e) => setExtinguisherForm((f) => ({ ...f, expiry_date: e.target.value }))} />
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Ultima revisione</label>
                              <input type="date" className="input" value={extinguisherForm.last_revision_date} onChange={(e) => setExtinguisherForm((f) => ({ ...f, last_revision_date: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Note</label>
                              <input className="input" value={extinguisherForm.notes} onChange={(e) => setExtinguisherForm((f) => ({ ...f, notes: e.target.value }))} />
                            </div>
                          </div>
                        </>
                      )}

                      {panelTab === "tachograph" && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Data taratura *</label>
                              <input type="date" className="input" value={tachographForm.calibration_date} onChange={(e) => setTachographForm((f) => ({ ...f, calibration_date: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">Scadenza *</label>
                              <input type="date" className="input" value={tachographForm.expiry_date} onChange={(e) => setTachographForm((f) => ({ ...f, expiry_date: e.target.value }))} />
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div>
                              <label className="label">Centro taratura</label>
                              <input className="input" value={tachographForm.center} onChange={(e) => setTachographForm((f) => ({ ...f, center: e.target.value }))} />
                            </div>
                            <div>
                              <label className="label">N. certificato</label>
                              <input className="input" value={tachographForm.certificate_number} onChange={(e) => setTachographForm((f) => ({ ...f, certificate_number: e.target.value }))} />
                            </div>
                          </div>
                          <div>
                            <label className="label">Note</label>
                            <input className="input" value={tachographForm.notes} onChange={(e) => setTachographForm((f) => ({ ...f, notes: e.target.value }))} />
                          </div>
                        </>
                      )}

                      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
                        Upload documento collegato: il backend supporta `document_path` per i documenti compliance, ma questa pagina per ora non gestisce ancora l&apos;upload diretto del file.
                      </div>

                      <div className="flex gap-2 pt-1">
                        <button type="button" onClick={handleSave} disabled={saving} className="btn-primary flex-1">
                          {saving ? "Salvataggio..." : "Salva"}
                        </button>
                        {(currentRecord || (panelTab === "road_tax" && panelVehicle?.road_tax)) ? (
                          <button type="button" onClick={() => void handleDelete()} disabled={deleting} className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50">
                            {deleting ? "..." : "Disattiva"}
                          </button>
                        ) : null}
                        <button type="button" onClick={() => setShowForm(false)} className="btn-secondary">
                          Annulla
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })()}
      </SidePanel>

      {toast && (
        <div className={`fixed bottom-6 right-6 z-50 rounded-2xl px-5 py-3 text-sm font-semibold text-white shadow-lg ${toast.ok ? "bg-emerald-600" : "bg-rose-600"}`}>
          {toast.text}
        </div>
      )}
    </section>
  );
}

type RecordListProps = {
  tab: PanelTab;
  records: PanelRecords;
  roadTaxEntry: ComplianceEntry | null;
};

function RecordList({ tab, records, roadTaxEntry }: RecordListProps) {
  if (tab === "road_tax") {
    return (
      <div className={`rounded-xl border p-3 text-sm ${roadTaxEntry ? "border-slate-200 bg-white" : "border-slate-100 bg-slate-50"}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-slate-800">Bollo veicolo</div>
          {roadTaxEntry ? (
            <span className={`rounded-lg px-2 py-0.5 text-xs font-semibold ${STATUS_CELL[roadTaxEntry.status]}`}>
              {formatDate(roadTaxEntry.expiry_date)} · {formatDays(roadTaxEntry.days_left)}
            </span>
          ) : (
            <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-400">
              Nessuna scadenza
            </span>
          )}
        </div>
        <div className="mt-1 text-xs text-slate-400">
          Il bollo usa il campo dedicato su `vehicles.road_tax_expiry` ed e aggiornato nello stesso summary letto da lista e calendario.
        </div>
      </div>
    );
  }

  const list =
    tab === "insurance" ? records.insurances
    : tab === "inspection" ? records.inspections
    : tab === "tachograph" ? records.tachographs
    : records.extinguishers;

  if (list.length === 0) {
    return <div className="py-4 text-sm text-slate-400 text-center">Nessun record presente</div>;
  }

  return (
    <div className="space-y-2">
      {(list as Record<string, unknown>[]).map((row, i) => {
        const isCurrent = row.is_current === true || row.active === true;
        const suspended = tab === "insurance" && !!row.suspended_from && !!row.suspended_until
          && insuranceSuspensionStatus(new Date().toISOString().slice(0, 10), String(row.suspended_from), String(row.suspended_until), row.reactivated_on ? String(row.reactivated_on) : null) === "suspended";
        const expiry = row.expiry_date as string | null;
        const today = new Date().toISOString().slice(0, 10);
        const days = expiry ? Math.floor((new Date(`${expiry}T00:00:00Z`).getTime() - new Date(`${today}T00:00:00Z`).getTime()) / 86400000) : null;
        const status: StatusLevel = !expiry ? "missing" : days! < 0 ? "expired" : days! <= 7 ? "critical" : days! <= 30 ? "warning" : "ok";

        return (
          <div key={row.id as string ?? i} className={`rounded-xl border p-3 text-sm ${isCurrent ? "border-slate-200 bg-white" : "border-amber-200 bg-amber-50"}`}>
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium text-slate-800">
                {tab === "insurance" && (row.company as string)}
                {tab === "inspection" && `Collaudo ${row.inspection_date ? formatDate(row.inspection_date as string) : ""}`}
                {tab === "extinguisher" && (row.serial_number ? `Sn: ${row.serial_number}` : "Estintore")}
                {tab === "tachograph" && `Taratura ${row.calibration_date ? formatDate(row.calibration_date as string) : ""}`}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {isCurrent && (
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${suspended ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-700"}`}>{suspended ? "Sospesa" : "Attuale"}</span>
                )}
                {!isCurrent && tab === "insurance" && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Non attuale: verificare rinnovo</span>}
                {expiry && (
                  <span className={`rounded-lg px-2 py-0.5 text-xs font-semibold ${STATUS_CELL[status]}`}>
                    {suspended ? `Scadenza registrata: ${formatDate(expiry)}` : `${formatDate(expiry)} · ${formatDays(days)}`}
                  </span>
                )}
              </div>
            </div>
            {tab === "insurance" && !!row.policy_number && (
              <div className="mt-1 text-xs text-slate-400">Polizza: {row.policy_number as string}</div>
            )}
            {tab === "insurance" && row.annual_amount_cents != null && (
              <div className="mt-1 text-xs text-slate-500">
                Premio annuo {formatEuroCents(row.annual_amount_cents)}
                {row.payment_frequency === "semiannual"
                  ? ` · semestrale${row.installment_amount_cents != null ? `, rata ${formatEuroCents(row.installment_amount_cents)}` : ""}${row.second_installment_date ? ` · 2ª rata il ${formatDate(String(row.second_installment_date))}` : ""}`
                  : ""}
              </div>
            )}
            {tab === "tachograph" && (!!row.center || !!row.certificate_number) && (
              <div className="mt-1 text-xs text-slate-500">
                {row.center ? `Centro: ${row.center as string}` : ""}{row.center && row.certificate_number ? " · " : ""}{row.certificate_number ? `Certificato: ${row.certificate_number as string}` : ""}
              </div>
            )}
            {tab === "insurance" && !!row.suspended_from && !!row.suspended_until && (
              <div className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
                Sospensione: {formatDate(String(row.suspended_from))} – {formatDate(String(row.suspended_until))}.
                {row.reactivated_on ? ` Riattivata il ${formatDate(String(row.reactivated_on))}.` : " Non risulta ancora riattivata."}
                {suspended ? " La data di scadenza registrata non viene aggiornata automaticamente: inserisci quella comunicata dall'assicuratore alla riattivazione." : ""}
              </div>
            )}
            {tab === "inspection" && !!row.outcome && (
              <div className="mt-1 text-xs text-slate-400">Esito: {row.outcome === "passed" ? "Superato" : row.outcome === "failed" ? "Bocciato" : "In attesa"}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
