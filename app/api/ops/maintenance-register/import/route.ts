import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { authorizePricingRequest } from "@/lib/server/pricing-auth";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const EMPTY_SHEET_NAMES = new Set(["registro manutenzione veico (2)", "registro manutenzione veicolo"]);

type ParsedGroup = {
  sheet: string; sourceLabel: string; sourcePlate: string | null;
  rowStart: number; rowEnd: number; maintenanceDate: string; km: number | null;
  description: string; replacedParts: string[]; provider: string | null;
  cost: number | null; warnings: string[];
};

function cell(sheet: XLSX.WorkSheet, column: string, row: number) {
  return sheet[`${column}${row}`]?.v;
}
function text(value: unknown) {
  return typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
}
function plate(value: unknown) {
  const normalized = text(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
  return normalized || null;
}
function date(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "number") {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.y >= 2000 && parsed.y <= 2100) return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
  }
  const raw = text(value);
  const match = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!match) return null;
  const [, day, month, year] = match;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}
function km(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1000 && value <= 2_000_000) return value;
  const raw = text(value);
  if (!raw || /\*/.test(raw)) return null;
  const parsed = Number(raw.replace(/[^0-9]/g, ""));
  return Number.isInteger(parsed) && parsed >= 1000 && parsed <= 2_000_000 ? parsed : null;
}
function cost(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100_000) return null;
  return Math.round(value * 100) / 100;
}
const DEDUPE_CHUNK = 40;

function fingerprint(group: ParsedGroup) {
  return createHash("sha256").update([
    "maintenance-excel-v1", group.sheet, group.sourcePlate ?? "", group.rowStart,
    group.maintenanceDate, group.description,
  ].join("|")).digest("hex");
}

function parseWorkbook(buffer: Buffer): { groups: ParsedGroup[]; skippedSheets: string[] } {
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });
  const groups: ParsedGroup[] = [];
  const skippedSheets: string[] = [];

  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const sourceLabel = text(cell(sheet, "H", 4)) || name.replace(/^Registro man(?:utenzione)?\s*/i, "").trim();
    const sourcePlate = plate(cell(sheet, "H", 5));
    if (EMPTY_SHEET_NAMES.has(name.toLowerCase()) || (!sourceLabel && !sourcePlate)) {
      skippedSheets.push(name);
      continue;
    }

    const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1");
    let current: { rowStart: number; maintenanceDate: string; km: number | null; lines: string[]; providers: string[]; costs: number[]; warnings: string[] } | null = null;
    const push = (rowEnd: number) => {
      if (!current || current.lines.length === 0) return;
      const providers = Array.from(new Set(current.providers));
      const uniqueLines = Array.from(new Set(current.lines));
      groups.push({
        sheet: name, sourceLabel, sourcePlate, rowStart: current.rowStart, rowEnd,
        maintenanceDate: current.maintenanceDate, km: current.km,
        description: uniqueLines.join("; ").slice(0, 4000),
        replacedParts: uniqueLines.slice(0, 80),
        provider: providers.length ? providers.join(" / ").slice(0, 500) : null,
        cost: current.costs.length ? Math.round(current.costs.reduce((sum, item) => sum + item, 0) * 100) / 100 : null,
        warnings: current.warnings,
      });
    };

    for (let row = Math.max(12, range.s.r + 1); row <= range.e.r + 1; row += 1) {
      const recordDate = date(cell(sheet, "B", row));
      if (recordDate) {
        push(row - 1);
        current = { rowStart: row, maintenanceDate: recordDate, km: km(cell(sheet, "C", row)), lines: [], providers: [], costs: [], warnings: [] };
      }
      if (!current) continue;
      const description = text(cell(sheet, "D", row));
      if (description && !/^tot(?:ale)?\s*:?$/i.test(description)) current.lines.push(description);
      const provider = text(cell(sheet, "H", row));
      if (provider) current.providers.push(provider);
      const rawCost = cell(sheet, "E", row);
      const parsedCost = cost(rawCost);
      if (parsedCost !== null) current.costs.push(parsedCost);
      else if (typeof rawCost === "number" && rawCost > 100_000) current.warnings.push(`Costo anomalo escluso alla riga ${row}: ${rawCost.toLocaleString("it-IT")}`);
    }
    push(range.e.r + 1);
  }
  return { groups, skippedSheets };
}

export async function POST(request: NextRequest) {
  const auth = await authorizePricingRequest(request, ["admin", "operator"]);
  if (auth instanceof NextResponse) return auth;

  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const mode = form?.get("mode") === "apply" ? "apply" : "preview";
  if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".xlsx")) {
    return NextResponse.json({ error: "Carica un file Excel .xlsx." }, { status: 400 });
  }
  if (file.size > MAX_FILE_BYTES) return NextResponse.json({ error: "File troppo grande (massimo 12 MB)." }, { status: 400 });

  try {
    const parsed = parseWorkbook(Buffer.from(await file.arrayBuffer()));
    const tenantId = auth.membership.tenant_id;
    const { data: existingVehicles, error: vehiclesError } = await auth.admin.from("vehicles")
      .select("id, label, plate, active, decommissioned_at").eq("tenant_id", tenantId);
    if (vehiclesError) throw new Error(vehiclesError.message);

    const vehicleByPlate = new Map((existingVehicles ?? []).flatMap((vehicle) => {
      const normalized = plate(vehicle.plate);
      return normalized ? [[normalized, vehicle] as const] : [];
    }));
    const sourceVehicleKeys = new Map<string, { label: string; plate: string | null }>();
    for (const group of parsed.groups) {
      const key = `${group.sourceLabel}|\${group.sourcePlate ?? ""}`;
      if (!sourceVehicleKeys.has(key)) sourceVehicleKeys.set(key, { label: group.sourceLabel, plate: group.sourcePlate });
    }
    const unmatched = Array.from(sourceVehicleKeys.values()).filter((source) => !source.plate || !vehicleByPlate.has(source.plate));
    const matchedGroups = parsed.groups.filter((group) => group.sourcePlate && vehicleByPlate.has(group.sourcePlate)).length;

    if (mode === "preview") {
      return NextResponse.json({
        ok: true, mode, file_name: file.name, groups: parsed.groups.length, matched_groups: matchedGroups,
        archived_vehicles_to_create: unmatched, skipped_sheets: parsed.skippedSheets,
        warnings: parsed.groups.flatMap((group) => group.warnings.map((warning) => `${group.sheet}, ${group.maintenanceDate}: ${warning}`)),
        sample: parsed.groups.slice(0, 8).map((group) => ({ sheet: group.sheet, date: group.maintenanceDate, description: group.description, plate: group.sourcePlate, cost: group.cost })),
      });
    }

    const createdArchives: Array<{ id: string; label: string; plate: string | null; active: boolean; decommissioned_at: string | null }> = [];
    for (const source of unmatched) {
      const { data, error } = await auth.admin.from("vehicles").insert({
        tenant_id: tenantId, label: source.label || "Mezzo storico", plate: source.plate,
        active: false, decommissioned_at: new Date().toISOString().slice(0, 10),
        // Richiesti dal vincolo vehicles_decommission_check (migrazione 0304).
        decommission_recorded_at: new Date().toISOString(), decommissioned_by: auth.user.id,
        decommission_reason: "other",
        decommission_note: "Creato dall'importazione dello storico Excel. Dismesso/da verificare prima di un eventuale ripristino.",
      }).select("id, label, plate, active, decommissioned_at").single();
      if (error) throw new Error(error.message);
      createdArchives.push(data);
    }
    for (const vehicle of createdArchives) if (vehicle.plate) vehicleByPlate.set(vehicle.plate, vehicle);

    const rows = parsed.groups.flatMap((group) => {
      const vehicle = group.sourcePlate ? vehicleByPlate.get(group.sourcePlate) : null;
      if (!vehicle) return [];
      return [{
        tenant_id: tenantId, vehicle_id: vehicle.id, maintenance_date: group.maintenanceDate,
        description: group.description, cost: group.cost, km_at_service: group.km,
        provider: group.provider, maintenance_kind: "ordinary", execution_mode: group.replacedParts.length > 1 ? "multiple" : "single",
        replaced_parts: group.replacedParts, notes: [
          `Storico importato da Excel · foglio "${group.sheet}" · righe ${group.rowStart}-${group.rowEnd}.`,
          ...group.warnings,
        ].join(" "),
        created_by: auth.user.id, legacy_import_fingerprint: fingerprint(group),
      }];
    });
    // Controllo doppioni a blocchi: centinaia di impronte (64 caratteri l'una)
    // in un solo filtro rendono l'indirizzo della richiesta troppo lungo e il
    // database risponde "Bad Request".
    const fingerprints = rows.map((row) => row.legacy_import_fingerprint);
    const existingFingerprints = new Set<string>();
    for (let index = 0; index < fingerprints.length; index += DEDUPE_CHUNK) {
      const { data: alreadyImported, error: duplicatesError } = await auth.admin.from("vehicle_maintenance")
        .select("legacy_import_fingerprint").eq("tenant_id", tenantId)
        .in("legacy_import_fingerprint", fingerprints.slice(index, index + DEDUPE_CHUNK));
      if (duplicatesError) throw new Error(duplicatesError.message);
      for (const row of alreadyImported ?? []) if (row.legacy_import_fingerprint) existingFingerprints.add(row.legacy_import_fingerprint);
    }
    const rowsToInsert = rows.filter((row) => !existingFingerprints.has(row.legacy_import_fingerprint));

    for (let index = 0; index < rowsToInsert.length; index += 100) {
      const { error } = await auth.admin.from("vehicle_maintenance").insert(rowsToInsert.slice(index, index + 100));
      if (error) throw new Error(error.message);
    }
    return NextResponse.json({
      ok: true, mode, imported: rowsToInsert.length, already_present: rows.length - rowsToInsert.length,
      archived_vehicles_created: createdArchives.length, skipped_sheets: parsed.skippedSheets,
      warnings: parsed.groups.flatMap((group) => group.warnings.map((warning) => `${group.sheet}, ${group.maintenanceDate}: ${warning}`)),
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Importazione non riuscita." }, { status: 500 });
  }
}
