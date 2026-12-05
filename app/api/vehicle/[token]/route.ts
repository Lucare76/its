/**
 * GET  /api/vehicle/[token]         — dati pubblici del veicolo (no auth)
 * POST /api/vehicle/[token]         — azioni driver: segnala danno, km log, rifornimento
 *   body.action = "report"          → segnalazione danno
 *   body.action = "km_start"        → inizio turno (inserisce log)
 *   body.action = "km_end"          → fine turno (aggiorna log con km finale)
 *   body.action = "fuel"            → rifornimento rapido
 *   body.action = "photo_upload_url" → URL firmato per caricare una foto del danno
 *                                      (il bucket non accetta più caricamenti anonimi diretti)
 */
import { isFuelPaymentMethod } from "@/lib/fuel-payment";
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";

import { checkRateLimit } from "@/lib/server/rate-limit";
import { auditLog } from "@/lib/server/ops-audit";

export const runtime = "nodejs";

const MAX_PUBLIC_ACTIONS_PER_15_MIN = { maxAttempts: 12, windowMs: 15 * 60 * 1000 };
const MAX_PHOTO_COUNT = 4;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const DAMAGE_PHOTO_BUCKET = "vehicle-damage-photos";
const DAMAGE_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

type PhotoInput = {
  name?: string;
  type?: string;
  dataUrl?: string;
};

type PublicDocumentStatus = "valid" | "warning" | "expired" | "available";

type PublicVehicleDocument = {
  id: string;
  title: string;
  category: "uploaded" | "libretto" | "compliance";
  file_path: string;
  uploaded_at: string | null;
  due_date: string | null;
  status: PublicDocumentStatus;
  signed_url: string | null;
};

type PublicComplianceItem = {
  key: "insurance" | "road_tax" | "inspection" | "extinguisher" | "tachograph";
  label: string;
  expiry_date: string | null;
  status: "ok" | "warn" | "expired" | "none";
  source: "legacy_vehicle" | "compliance";
};

function documentStatusFromExpiry(dateValue?: string | null): PublicDocumentStatus {
  const status = expiryStatus(dateValue);
  if (status === "ok") return "valid";
  if (status === "warn") return "warning";
  if (status === "expired") return "expired";
  return "available";
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/^["']|["']$/g, "")!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim().replace(/^["']|["']$/g, "")!;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function getClientIp(request: NextRequest) {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    return forwardedFor.split(",")[0]?.trim() || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function buildRateLimitKey(request: NextRequest, token: string, action: string) {
  return `${token}:${action}:${getClientIp(request)}`;
}

function fail(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function expiryStatus(dateValue?: string | null): "ok" | "warn" | "expired" | "none" {
  if (!dateValue) return "none";
  const raw = dateValue.length > 10 ? dateValue.slice(0, 10) : dateValue;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const expiry = new Date(`${raw}T00:00:00Z`);
  const diffDays = Math.floor((expiry.getTime() - today.getTime()) / 86400000);
  if (diffDays < 0) return "expired";
  if (diffDays <= 30) return "warn";
  return "ok";
}

async function createStorageSignedUrl(
  admin: ReturnType<typeof adminClient>,
  bucket: string,
  filePath: string | null | undefined,
  expiresInSeconds = 900
) {
  if (!filePath) return null;
  const { data } = await admin.storage.from(bucket).createSignedUrl(filePath, expiresInSeconds);
  return data?.signedUrl ?? null;
}

function decodeDataUrl(dataUrl: string) {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(dataUrl);
  if (!match) return null;
  const mimeType = match[1]?.trim().toLowerCase();
  const base64 = match[2]?.trim();
  if (!mimeType || !base64) return null;
  try {
    const buffer = Buffer.from(base64, "base64");
    return { mimeType, buffer };
  } catch {
    return null;
  }
}

function extensionFromMimeType(mimeType: string) {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/heic") return "heic";
  if (mimeType === "image/heif") return "heif";
  return "jpg";
}

async function uploadReportPhotos(
  admin: ReturnType<typeof adminClient>,
  vehicleId: string,
  photos: PhotoInput[] | undefined
) {
  if (!photos || photos.length === 0) return [];
  if (photos.length > MAX_PHOTO_COUNT) {
    throw new Error(`Puoi caricare al massimo ${MAX_PHOTO_COUNT} foto.`);
  }

  const uploadedUrls: string[] = [];
  for (let index = 0; index < photos.length; index += 1) {
    const photo = photos[index];
    if (!photo?.dataUrl) {
      throw new Error("Formato foto non valido.");
    }
    const decoded = decodeDataUrl(photo.dataUrl);
    if (!decoded) {
      throw new Error("Impossibile leggere una delle foto selezionate.");
    }
    if (!ALLOWED_IMAGE_TYPES.has(decoded.mimeType)) {
      throw new Error("Tipo file non supportato. Usa JPG, PNG, WEBP o HEIC.");
    }
    if (decoded.buffer.byteLength === 0 || decoded.buffer.byteLength > MAX_PHOTO_BYTES) {
      throw new Error("Ogni foto deve essere inferiore a 5 MB.");
    }

    const ext = extensionFromMimeType(decoded.mimeType);
    const objectPath = `${vehicleId}/${Date.now()}-${index}-${crypto.randomUUID()}.${ext}`;
    const upload = await admin.storage
      .from("vehicle-damage-photos")
      .upload(objectPath, decoded.buffer, {
        contentType: decoded.mimeType,
        upsert: false
      });

    if (upload.error) {
      throw new Error(`Upload foto fallito: ${upload.error.message}`);
    }

    const { data: publicUrlData } = admin.storage.from("vehicle-damage-photos").getPublicUrl(objectPath);
    uploadedUrls.push(publicUrlData.publicUrl);
  }

  return uploadedUrls;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const admin = adminClient();

  const { data: vehicle, error } = await admin
    .from("vehicles")
    .select("id, tenant_id, label, plate, capacity, vehicle_size, notes, insurance_expiry, road_tax_expiry, inspection_expiry, km, telaio, active, radius_vehicle_id, blocked_until, blocked_reason, libretto_document_path, libretto_uploaded_at, libretto_document_path_back, libretto_uploaded_at_back")
    .eq("qr_token", token)
    .maybeSingle();

  if (error || !vehicle) {
    return NextResponse.json({ error: "Veicolo non trovato." }, { status: 404 });
  }

  const [
    anomaliesRes,
    openLogRes,
    kmLogsRes,
    fuelRes,
    driversRes,
    documentsRes,
    insuranceRes,
    inspectionRes,
    extinguishersRes,
    tachographRes,
  ] = await Promise.all([
    admin
      .from("vehicle_anomalies")
      .select("id, severity, title, description, reported_at")
      .eq("vehicle_id", vehicle.id)
      .eq("active", true)
      .order("reported_at", { ascending: false }),
    admin
      .from("vehicle_km_logs")
      .select("id, driver_name, start_km, start_at")
      .eq("vehicle_id", vehicle.id)
      .is("end_km", null)
      .order("start_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("vehicle_km_logs")
      .select("id, driver_name, start_km, end_km, start_at, end_at, notes")
      .eq("vehicle_id", vehicle.id)
      .not("end_km", "is", null)
      .order("start_at", { ascending: false })
      .limit(10),
    admin
      .from("vehicle_fuel")
      .select("id, fuel_date, liters, cost, gross_cost, invoice_supplier, km_at_fuel, fuel_type, station, approval_status")
      .eq("vehicle_id", vehicle.id)
      .eq("approval_status", "approved")
      .order("fuel_date", { ascending: false })
      .limit(10),
    admin
      .from("driver_profiles")
      .select("id, full_name")
      .eq("tenant_id", vehicle.tenant_id)
      .eq("active", true)
      .order("full_name"),
    admin
      .from("vehicle_documents")
      .select("id, title, file_path, uploaded_at")
      .eq("tenant_id", vehicle.tenant_id)
      .eq("vehicle_id", vehicle.id)
      .order("uploaded_at", { ascending: false }),
    admin
      .from("vehicle_insurances")
      .select("id, expiry_date, document_path, created_at")
      .eq("tenant_id", vehicle.tenant_id)
      .eq("vehicle_id", vehicle.id)
      .eq("is_current", true)
      .maybeSingle(),
    admin
      .from("vehicle_inspections")
      .select("id, expiry_date, document_path, created_at")
      .eq("tenant_id", vehicle.tenant_id)
      .eq("vehicle_id", vehicle.id)
      .eq("is_current", true)
      .maybeSingle(),
    admin
      .from("vehicle_extinguishers")
      .select("id, expiry_date, document_path, created_at")
      .eq("tenant_id", vehicle.tenant_id)
      .eq("vehicle_id", vehicle.id)
      .eq("active", true)
      .order("expiry_date", { ascending: true }),
    admin
      .from("vehicle_tachographs")
      .select("id, expiry_date, document_path, created_at")
      .eq("tenant_id", vehicle.tenant_id)
      .eq("vehicle_id", vehicle.id)
      .eq("is_current", true)
      .maybeSingle(),
  ]);

  const compliance: PublicComplianceItem[] = [
    {
      key: "insurance",
      label: "Assicurazione",
      expiry_date: insuranceRes.data?.expiry_date ?? vehicle.insurance_expiry ?? null,
      status: expiryStatus(insuranceRes.data?.expiry_date ?? vehicle.insurance_expiry ?? null),
      source: insuranceRes.data?.expiry_date ? "compliance" : "legacy_vehicle",
    },
    {
      key: "road_tax",
      label: "Bollo",
      expiry_date: vehicle.road_tax_expiry ?? null,
      status: expiryStatus(vehicle.road_tax_expiry ?? null),
      source: "legacy_vehicle",
    },
    {
      key: "inspection",
      label: "Collaudo",
      expiry_date: inspectionRes.data?.expiry_date ?? vehicle.inspection_expiry ?? null,
      status: expiryStatus(inspectionRes.data?.expiry_date ?? vehicle.inspection_expiry ?? null),
      source: inspectionRes.data?.expiry_date ? "compliance" : "legacy_vehicle",
    },
    {
      key: "extinguisher",
      label: "Estintore",
      expiry_date: extinguishersRes.data?.[0]?.expiry_date ?? null,
      status: expiryStatus(extinguishersRes.data?.[0]?.expiry_date ?? null),
      source: "compliance",
    },
    {
      key: "tachograph",
      label: "Tachigrafo",
      expiry_date: tachographRes.data?.expiry_date ?? null,
      status: expiryStatus(tachographRes.data?.expiry_date ?? null),
      source: "compliance",
    },
  ];

  const documentsSeed: Array<Omit<PublicVehicleDocument, "signed_url">> = [
    ...((documentsRes.data ?? []).map((doc) => ({
      id: doc.id,
      title: doc.title,
      category: "uploaded" as const,
      file_path: doc.file_path,
      uploaded_at: doc.uploaded_at ?? null,
      due_date: null,
      status: "available" as const,
    }))),
    ...(vehicle.libretto_document_path ? [{
      id: `libretto-front-${vehicle.id}`,
      title: "Libretto fronte",
      category: "libretto" as const,
      file_path: vehicle.libretto_document_path,
      uploaded_at: vehicle.libretto_uploaded_at ?? null,
      due_date: null,
      status: "available" as const,
    }] : []),
    ...(vehicle.libretto_document_path_back ? [{
      id: `libretto-back-${vehicle.id}`,
      title: "Libretto retro",
      category: "libretto" as const,
      file_path: vehicle.libretto_document_path_back,
      uploaded_at: vehicle.libretto_uploaded_at_back ?? null,
      due_date: null,
      status: "available" as const,
    }] : []),
    ...(insuranceRes.data?.document_path ? [{
      id: `insurance-${insuranceRes.data.id}`,
      title: "Documento assicurazione",
      category: "compliance" as const,
      file_path: insuranceRes.data.document_path,
      uploaded_at: insuranceRes.data.created_at ?? null,
      due_date: insuranceRes.data.expiry_date ?? null,
      status: documentStatusFromExpiry(insuranceRes.data?.expiry_date ?? null),
    }] : []),
    ...(inspectionRes.data?.document_path ? [{
      id: `inspection-${inspectionRes.data.id}`,
      title: "Documento collaudo",
      category: "compliance" as const,
      file_path: inspectionRes.data.document_path,
      uploaded_at: inspectionRes.data.created_at ?? null,
      due_date: inspectionRes.data.expiry_date ?? null,
      status: documentStatusFromExpiry(inspectionRes.data?.expiry_date ?? null),
    }] : []),
    ...((extinguishersRes.data ?? [])
      .filter((item) => Boolean(item.document_path))
      .map((item) => ({
        id: `extinguisher-${item.id}`,
        title: "Documento estintore",
        category: "compliance" as const,
        file_path: item.document_path as string,
        uploaded_at: item.created_at ?? null,
        due_date: item.expiry_date ?? null,
        status: documentStatusFromExpiry(item.expiry_date ?? null),
      }))),
    ...(tachographRes.data?.document_path ? [{
      id: `tachograph-${tachographRes.data.id}`,
      title: "Documento tachigrafo",
      category: "compliance" as const,
      file_path: tachographRes.data.document_path,
      uploaded_at: tachographRes.data.created_at ?? null,
      due_date: tachographRes.data.expiry_date ?? null,
      status: documentStatusFromExpiry(tachographRes.data?.expiry_date ?? null),
    }] : []),
  ];

  const documents: PublicVehicleDocument[] = await Promise.all(
    documentsSeed.map(async (doc) => ({
      ...doc,
      signed_url: await createStorageSignedUrl(admin, "vehicle-documents", doc.file_path),
    }))
  );

  return NextResponse.json({
    vehicle,
    anomalies: anomaliesRes.data ?? [],
    openLog: openLogRes.data ?? null,
    kmLogs: kmLogsRes.data ?? [],
    fuel: fuelRes.data ?? [],
    drivers: driversRes.data ?? [],
    compliance,
    documents,
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const admin = adminClient();

  const { data: vehicle, error } = await admin
    .from("vehicles")
    .select("id, tenant_id")
    .eq("qr_token", token)
    .maybeSingle();

  if (error || !vehicle) {
    return NextResponse.json({ error: "Veicolo non trovato." }, { status: 404 });
  }

  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) return fail("Body non valido.");

  const action = body.action as string;
  if (!["report", "km_start", "km_end", "fuel", "photo_upload_url"].includes(action)) {
    return fail("Azione non riconosciuta.");
  }

  const rateLimit = await checkRateLimit("vehicle-qr", buildRateLimitKey(request, token, action), MAX_PUBLIC_ACTIONS_PER_15_MIN);
  if (!rateLimit.allowed) {
    return fail("Troppi tentativi ravvicinati. Riprova tra qualche minuto.", 429);
  }

  /* ── URL firmato per una foto del danno ─────────────────────────────────── */
  // Il browser dell'autista carica la foto con questo URL monouso, solo nella
  // cartella del proprio mezzo: niente caricamenti anonimi liberi nel bucket.
  if (action === "photo_upload_url") {
    const contentType = typeof body.content_type === "string" ? body.content_type.toLowerCase() : "";
    const size = Number(body.size);
    if (!ALLOWED_IMAGE_TYPES.has(contentType)) return fail("Tipo file non supportato. Usa JPG, PNG, WEBP o HEIC.");
    if (!Number.isFinite(size) || size <= 0 || size > DAMAGE_PHOTO_MAX_BYTES) return fail("Ogni foto deve essere inferiore a 10 MB.");
    const objectPath = `${vehicle.id}/${Date.now()}-${crypto.randomUUID()}.${extensionFromMimeType(contentType)}`;
    const { data: signed, error: signError } = await admin.storage.from(DAMAGE_PHOTO_BUCKET).createSignedUploadUrl(objectPath);
    if (signError || !signed) return fail("Caricamento foto non disponibile, riprova.", 500);
    const { data: publicUrlData } = admin.storage.from(DAMAGE_PHOTO_BUCKET).getPublicUrl(objectPath);
    return NextResponse.json({ ok: true, path: objectPath, token: signed.token, public_url: publicUrlData.publicUrl });
  }

  /* ── Segnalazione danno ─────────────────────────────────────────────────── */
  if (action === "report") {
    const description = (body.description as string)?.trim();
    if (!description) return fail("Descrizione obbligatoria.");
    if (description.length > 2000) return fail("Descrizione troppo lunga.");
    const validSeverities = ["low", "medium", "high", "blocking"];
    const severity = validSeverities.includes(body.severity as string) ? body.severity as string : "low";
    const reporterName = (body.reporter_name as string)?.trim() || null;
    if (!reporterName) return fail("Nome autista obbligatorio.");
    if (reporterName.length > 120) return fail("Nome troppo lungo.");

    // Le foto sono già caricate dal browser: accettiamo solo URL del nostro
    // bucket nella cartella di questo mezzo (niente link esterni arbitrari).
    const photoPrefix = admin.storage.from(DAMAGE_PHOTO_BUCKET).getPublicUrl(`${vehicle.id}/`).data.publicUrl;
    const photoUrls: string[] = Array.isArray(body.photo_urls)
      ? (body.photo_urls as unknown[])
          .filter((u): u is string => typeof u === "string" && u.startsWith(photoPrefix) && !u.slice(photoPrefix.length).includes("/") && !u.includes(".."))
          .slice(0, MAX_PHOTO_COUNT)
      : [];

    await admin.from("vehicle_qr_reports").insert({
      vehicle_id:    vehicle.id,
      reporter_name: reporterName,
      description,
      severity,
      photo_urls:    photoUrls.length > 0 ? photoUrls : null,
    });

    await admin.from("vehicle_anomalies").insert({
      vehicle_id:  vehicle.id,
      severity,
      title:       reporterName ? `Segnalazione da ${reporterName}` : "Segnalazione QR",
      description,
      active:      true,
    });

    return NextResponse.json({ ok: true });
  }

  /* ── Inizio turno ───────────────────────────────────────────────────────── */
  if (action === "km_start") {
    const driverName = (body.driver_name as string)?.trim();
    const startKm    = Number(body.start_km);
    if (!driverName) return fail("Nome autista obbligatorio.");
    if (driverName.length > 120) return fail("Nome autista troppo lungo.");
    if (!Number.isInteger(startKm) || startKm < 0) return fail("Km iniziali non validi.");

    const { data: existingOpenLog } = await admin
      .from("vehicle_km_logs")
      .select("id")
      .eq("vehicle_id", vehicle.id)
      .is("end_km", null)
      .limit(1)
      .maybeSingle();

    if (existingOpenLog?.id) {
      return fail("Esiste gia un turno aperto per questo veicolo.", 409);
    }

    const { data: inserted, error: err } = await admin
      .from("vehicle_km_logs")
      .insert({ vehicle_id: vehicle.id, driver_name: driverName, start_km: startKm })
      .select("id")
      .single();

    if (err) {
      auditLog({
        event: "vehicle_qr_km_start_failed",
        level: "error",
        details: { vehicleId: vehicle.id, message: err.message },
      });
      return NextResponse.json({ error: "Impossibile registrare l'inizio turno." }, { status: 500 });
    }

    // Aggiorna km veicolo
    await admin.from("vehicles").update({ km: startKm }).eq("id", vehicle.id);

    return NextResponse.json({ ok: true, log_id: inserted.id });
  }

  /* ── Fine turno ─────────────────────────────────────────────────────────── */
  if (action === "km_end") {
    const logId = body.log_id as string;
    const endKm = Number(body.end_km);
    if (!logId) return fail("log_id obbligatorio.");
    if (!Number.isInteger(endKm) || endKm < 0) return fail("Km finali non validi.");

    const { data: logRow, error: logError } = await admin
      .from("vehicle_km_logs")
      .select("id, start_km, end_km, vehicle_id")
      .eq("id", logId)
      .eq("vehicle_id", vehicle.id)
      .maybeSingle();

    if (logError || !logRow) return fail("Turno non trovato.", 404);
    if (logRow.end_km !== null) return fail("Questo turno risulta gia chiuso.", 409);
    // A driver must be able to finish the shift even after mistyping the
    // odometer. Keep the submitted value for office review, but do not use an
    // implausible value to overwrite the vehicle's current odometer.
    const kmNeedsReview = endKm < logRow.start_km || endKm - logRow.start_km > 1000;

    const notes = typeof body.notes === "string" ? body.notes.trim() : "";
    if (notes.length > 1000) return fail("Note troppo lunghe.");

    const { error: err } = await admin
      .from("vehicle_km_logs")
      .update({ end_km: endKm, end_at: new Date().toISOString(), notes: notes || null })
      .eq("id", logId);

    if (err) {
      auditLog({
        event: "vehicle_qr_km_end_failed",
        level: "error",
        details: { vehicleId: vehicle.id, logId, message: err.message },
      });
      return NextResponse.json({ error: "Impossibile registrare la fine turno." }, { status: 500 });
    }

    // Aggiorna km veicolo con il valore finale
    if (!kmNeedsReview) {
      await admin.from("vehicles").update({ km: endKm }).eq("id", vehicle.id);
    }

    return NextResponse.json({ ok: true, km_needs_review: kmNeedsReview });
  }

  /* ── Rifornimento rapido ────────────────────────────────────────────────── */
  if (action === "fuel") {
    const liters   = body.liters   ? Number(body.liters)   : null;
    const cost     = body.cost     ? Number(body.cost)     : null;
    const supplier = typeof body.invoice_supplier === "string" ? body.invoice_supplier.trim().toUpperCase() : null;
    const kmAtFuel = body.km_at_fuel ? Number(body.km_at_fuel) : null;
    const fuelType = typeof body.fuel_type === "string" ? body.fuel_type : "diesel";
    const station  = (body.station as string)?.trim() || null;
    const driverName = typeof body.driver_name === "string" ? body.driver_name.trim() : "";
    const validFuelTypes = new Set(["diesel", "benzina", "gas", "elettrico"]);

    if (!validFuelTypes.has(fuelType)) return fail("Tipo carburante non valido.");
    if (liters !== null && (!Number.isFinite(liters) || liters <= 0 || liters > 600)) return fail("Litri non validi.");
    if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > 5000)) return fail("Costo non valido.");
    if (!isFuelPaymentMethod(supplier)) return fail("Indica come hai pagato: contanti / carta di credito.");
    // Dal QR l'autista registra solo i pagamenti di tasca propria; i rifornimenti
    // con carte aziendali (ENI, UTA, Q8) li inserisce l'ufficio.
    if (supplier !== "CONTANTI") return fail("Dal QR si registrano solo rifornimenti pagati con contanti o carta di credito. Per le carte aziendali avvisa l'ufficio.");
    if (supplier === "CONTANTI" && (cost === null || cost <= 0)) return fail("Pagato con contanti o carta di credito: inserisci l'importo pagato.");
    if (kmAtFuel !== null && (!Number.isInteger(kmAtFuel) || kmAtFuel < 0)) return fail("Km al rifornimento non validi.");
    if (!station || station.length < 2) return fail("Indica la località del distributore (es. Forio).");
    if (station.length > 160) return fail("Nome della località troppo lungo.");
    if (!driverName) return fail("Nome autista obbligatorio.");
    if (driverName.length > 120) return fail("Nome autista troppo lungo.");

    // tenant_id richiesto — lo ricaviamo dal veicolo
    const { data: veh } = await admin.from("vehicles").select("tenant_id").eq("id", vehicle.id).single();

    const { error: err } = await admin.from("vehicle_fuel").insert({
      vehicle_id: vehicle.id,
      tenant_id:  veh?.tenant_id,
      fuel_date:  new Date().toISOString().slice(0, 10),
      liters,
      cost,
      gross_cost: null,
      invoice_supplier: supplier,
      km_at_fuel: kmAtFuel,
      fuel_type:  fuelType,
      station,
      driver_name: driverName,
      approval_status: "pending",
      submitted_via_qr: true,
    });

    if (err) {
      auditLog({
        event: "vehicle_qr_fuel_failed",
        level: "error",
        details: { vehicleId: vehicle.id, message: err.message },
      });
      return NextResponse.json({ error: "Impossibile registrare il rifornimento." }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  }

  return fail("Azione non riconosciuta.");
}
