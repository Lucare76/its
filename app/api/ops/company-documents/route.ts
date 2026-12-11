/**
 * Documenti aziendali (DURC, REN, visura...) con scadenza e file allegato.
 * GET: elenco. POST { action, data }: create, update, archive, delete,
 * upload_url, attach, open. File nel bucket privato "vehicle-documents",
 * cartella <tenant_id>/company/<document_id>/ (vincolo in migrazione 0313).
 */
import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";
import { COMPANY_DOC_TYPES, HOLDER_DOC_TYPES, type CompanyDocType } from "@/lib/company-documents";
import { MAINTENANCE_INVOICE_BUCKET, MAINTENANCE_INVOICE_MAX_BYTES, isAllowedInvoiceType } from "@/lib/server/maintenance-invoice";

export const runtime = "nodejs";

const ROLES = ["admin", "operator", "supervisor"];
const FIELDS = "id, vehicle_id, doc_type, title, issued_on, expiry_date, alert_days, holder_name, held_from, held_to, note, document_name, document_path, document_uploaded_at, archived_at, created_at, updated_at";
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)));
const optionalDate = isoDate.nullable().optional().transform((v) => v || null);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => v || null);
const uuid = z.string().uuid();
const docFields = {
  doc_type: z.enum(COMPANY_DOC_TYPES),
  vehicle_id: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(120),
  issued_on: optionalDate,
  expiry_date: optionalDate,
  note: optionalText(500),
  holder_name: optionalText(120),
  held_from: optionalDate,
  held_to: optionalDate,
  // null = avvisi standard (20, 7, giorno stesso)
  alert_days: z.array(z.number().int().min(0).max(365)).min(1).max(6).nullable().optional()
    .transform((v) => (v && v.length ? [...new Set(v)].sort((a, b) => b - a) : null)),
};

const schemas = {
  create: z.object(docFields),
  update: z.object({ id: uuid, ...docFields }),
  archive: z.object({ id: uuid, archived: z.boolean() }),
  delete: z.object({ id: uuid }),
  upload_url: z.object({ id: uuid, file_name: z.string().trim().min(1).max(240), content_type: z.string().max(120), size: z.number().int().min(1) }),
  attach: z.object({ id: uuid, path: z.string().max(500), file_name: z.string().trim().min(1).max(240) }),
  open: z.object({ id: uuid }),
  assign_vehicle: z.object({ id: uuid, vehicle_id: uuid }),
};
type Action = keyof typeof schemas;

function folderOf(tenantId: string, id: string) {
  return `${tenantId}/company/${id}`;
}
function safeName(fileName: string) {
  return fileName.normalize("NFKD").replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, ".").replace(/_+/g, "_").slice(-120) || "documento";
}
function datesOk(issued: unknown, expiry: unknown) {
  return !issued || !expiry || String(expiry) >= String(issued);
}
/** Possessore e periodo solo per le carte; per gli altri tipi si azzerano. */
function holderFields(data: Record<string, unknown>) {
  if (!HOLDER_DOC_TYPES.has(data.doc_type as CompanyDocType)) return { holder_name: null, held_from: null, held_to: null };
  return { holder_name: data.holder_name ?? null, held_from: data.held_from ?? null, held_to: data.held_to ?? null };
}

export async function GET(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const db = auth.admin as unknown as SupabaseClient;
  const vehicleId = request.nextUrl.searchParams.get("vehicle_id");
  if (vehicleId && !uuid.safeParse(vehicleId).success) return NextResponse.json({ error: "Mezzo non valido." }, { status: 400 });
  let query = db.from("company_documents").select(FIELDS)
    .eq("tenant_id", auth.membership.tenant_id)
    .order("archived_at", { ascending: true, nullsFirst: true })
    .order("expiry_date", { ascending: true, nullsFirst: false });
  query = vehicleId ? query.eq("vehicle_id", vehicleId).eq("doc_type", "licenza") : query.is("vehicle_id", null);
  const { data, error } = await query;
  if (error) {
    const missing = error.code === "42P01" || error.message.includes("company_documents");
    return NextResponse.json({ error: missing ? "Sezione non ancora attiva: va applicata la migrazione 0313." : error.message }, { status: missing ? 503 : 500 });
  }
  return NextResponse.json({ documents: data ?? [] });
}

export async function POST(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ROLES);
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => null) as { action?: string; data?: unknown } | null;
  const action = body?.action as Action | undefined;
  if (!action || !(action in schemas)) return NextResponse.json({ error: "Azione non valida." }, { status: 400 });
  const parsed = schemas[action].safeParse(body?.data);
  if (!parsed.success) return NextResponse.json({ error: "Dati non validi: controlla i campi." }, { status: 400 });
  const data = parsed.data as Record<string, unknown>;
  const db = auth.admin as unknown as SupabaseClient;
  const tenantId = auth.membership.tenant_id;
  const storage = auth.admin.storage.from(MAINTENANCE_INVOICE_BUCKET);

  async function vehicleExists(vehicleId: string) {
    const { data: vehicle, error } = await db.from("vehicles").select("id")
      .eq("tenant_id", tenantId).eq("id", vehicleId).maybeSingle();
    if (error) throw new Error(error.message);
    return Boolean(vehicle);
  }

  async function load(id: string) {
    const { data: row } = await db.from("company_documents").select("id, document_path")
      .eq("tenant_id", tenantId).eq("id", id).maybeSingle();
    return row as { id: string; document_path: string | null } | null;
  }

  if (action === "create") {
    if (data.doc_type === "licenza" && (!data.vehicle_id || !(await vehicleExists(String(data.vehicle_id)))))
      return NextResponse.json({ error: "Scegli un mezzo valido per la licenza." }, { status: 400 });
    if (data.doc_type !== "licenza" && data.vehicle_id)
      return NextResponse.json({ error: "Solo la licenza può essere associata a un mezzo." }, { status: 400 });
    if (!datesOk(data.issued_on, data.expiry_date)) return NextResponse.json({ error: "La scadenza è prima del rilascio." }, { status: 400 });
    if (!datesOk(data.held_from, data.held_to)) return NextResponse.json({ error: "Il periodo di possesso finisce prima di iniziare." }, { status: 400 });
    const { data: row, error } = await db.from("company_documents").insert({
      ...holderFields(data),
      tenant_id: tenantId, vehicle_id: data.vehicle_id ?? null, doc_type: data.doc_type, title: data.title, issued_on: data.issued_on,
      expiry_date: data.expiry_date, alert_days: data.alert_days, note: data.note, created_by: auth.user.id,
    }).select("id").maybeSingle();
    if (error || !row) return NextResponse.json({ error: error?.message ?? "Documento non salvato." }, { status: 500 });
    return NextResponse.json({ ok: true, id: row.id });
  }

  const doc = await load(String(data.id));
  if (!doc) return NextResponse.json({ error: "Documento non trovato." }, { status: 404 });

  if (action === "update") {
    if (data.doc_type === "licenza" && (!data.vehicle_id || !(await vehicleExists(String(data.vehicle_id)))))
      return NextResponse.json({ error: "Scegli un mezzo valido per la licenza." }, { status: 400 });
    if (data.doc_type !== "licenza" && data.vehicle_id)
      return NextResponse.json({ error: "Solo la licenza può essere associata a un mezzo." }, { status: 400 });
    if (!datesOk(data.issued_on, data.expiry_date)) return NextResponse.json({ error: "La scadenza è prima del rilascio." }, { status: 400 });
    if (!datesOk(data.held_from, data.held_to)) return NextResponse.json({ error: "Il periodo di possesso finisce prima di iniziare." }, { status: 400 });
    const { error } = await db.from("company_documents").update({
      ...holderFields(data),
      vehicle_id: data.vehicle_id ?? null, doc_type: data.doc_type, title: data.title, issued_on: data.issued_on, expiry_date: data.expiry_date,
      alert_days: data.alert_days, note: data.note, updated_at: new Date().toISOString(),
    }).eq("tenant_id", tenantId).eq("id", doc.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (action === "assign_vehicle") {
    if (!(await vehicleExists(String(data.vehicle_id)))) return NextResponse.json({ error: "Mezzo non trovato." }, { status: 404 });
    const { data: assigned, error } = await db.from("company_documents")
      .update({ vehicle_id: data.vehicle_id, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId).eq("id", doc.id).eq("doc_type", "licenza")
      .is("vehicle_id", null).select("id").maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!assigned) return NextResponse.json({ error: "Licenza già assegnata o documento non valido." }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  if (action === "archive") {
    const { error } = await db.from("company_documents")
      .update({ archived_at: data.archived ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId).eq("id", doc.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (action === "delete") {
    if (auth.membership.role !== "admin") return NextResponse.json({ error: "Solo un amministratore può eliminare un documento." }, { status: 403 });
    const { error } = await db.from("company_documents").delete().eq("tenant_id", tenantId).eq("id", doc.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (doc.document_path) await storage.remove([doc.document_path]);
    return NextResponse.json({ ok: true });
  }

  if (action === "upload_url") {
    if (Number(data.size) > MAINTENANCE_INVOICE_MAX_BYTES) return NextResponse.json({ error: "File troppo grande." }, { status: 400 });
    if (!isAllowedInvoiceType(String(data.content_type))) return NextResponse.json({ error: "Formato non ammesso: PDF, JPG, PNG o WEBP." }, { status: 400 });
    const path = `${folderOf(tenantId, doc.id)}/${Date.now()}_${safeName(String(data.file_name))}`;
    const { data: signed, error } = await storage.createSignedUploadUrl(path);
    if (error || !signed) return NextResponse.json({ error: error?.message ?? "Caricamento non disponibile." }, { status: 500 });
    return NextResponse.json({ ok: true, path, token: signed.token });
  }

  if (action === "attach") {
    const folder = folderOf(tenantId, doc.id);
    const path = String(data.path);
    if (!path.startsWith(`${folder}/`) || path.slice(folder.length + 1).includes("/")) {
      return NextResponse.json({ error: "Percorso del file non valido." }, { status: 400 });
    }
    const { data: listed, error: listError } = await storage.list(folder, { limit: 100 });
    if (listError) return NextResponse.json({ error: listError.message }, { status: 500 });
    if (!(listed ?? []).some((object) => `${folder}/${object.name}` === path)) {
      return NextResponse.json({ error: "Il file non risulta caricato: riprova." }, { status: 409 });
    }
    const { error } = await db.from("company_documents")
      .update({ document_path: path, document_name: data.file_name, document_uploaded_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("tenant_id", tenantId).eq("id", doc.id);
    if (error) {
      await storage.remove([path]);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    if (doc.document_path && doc.document_path !== path) await storage.remove([doc.document_path]);
    return NextResponse.json({ ok: true });
  }

  // open
  if (!doc.document_path) return NextResponse.json({ error: "Nessun file allegato." }, { status: 404 });
  const { data: signed, error } = await storage.createSignedUrl(doc.document_path, 300);
  if (error || !signed) return NextResponse.json({ error: error?.message ?? "File non disponibile." }, { status: 500 });
  return NextResponse.json({ ok: true, url: signed.signedUrl });
}
