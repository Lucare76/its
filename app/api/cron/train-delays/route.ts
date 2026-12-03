/**
 * GET/POST /api/cron/train-delays — avvisi email sui ritardi dei treni in arrivo a Napoli.
 *
 * Chiamato ogni 15 minuti da Supabase (pg_cron + pg_net), non da Vercel: il piano
 * Hobby di Vercel esegue i cron al massimo una volta al giorno.
 *
 * Autenticazione e configurazione stanno nel database (train_monitor_settings):
 * `Authorization: Bearer <token>`, dove sha256(token) = cron_token_hash del tenant.
 * Il token in chiaro sta solo nel Vault di Supabase; nessuna variabile su Vercel.
 *
 * Ogni esecuzione: arrivi di oggi con un treno riconoscibile e arrivo previsto tra
 * 30 minuti fa e le prossime 3 ore → stato del treno (Trenitalia/Italo) → mail se il
 * ritardo supera 15 minuti, poi solo se peggiora di altri 20 o se il treno è soppresso.
 * Se le fonti non rispondono da oltre un'ora arriva una mail "monitoraggio non disponibile".
 */
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/server/supabase-admin";
import { emailDataTable, emailHtml } from "@/lib/server/email-layout";
import { sendEmail } from "@/lib/server/send-email";
import { fetchTrainStatus, type TrainStatus } from "@/lib/server/train-status";
import {
  minutesOf,
  serviceTrainArrival,
  shouldNotifyTrainDelay,
  type TrainOperator,
} from "@/lib/train-reference";

export const runtime = "nodejs";
export const maxDuration = 60;

const WINDOW_BEFORE_MIN = 30;
const WINDOW_AFTER_MIN = 180;
const MAX_TRAINS_PER_RUN = 15;
const OUTAGE_ALERT_AFTER_MS = 60 * 60 * 1000;

type ServiceRow = {
  id: string;
  date: string;
  time: string | null;
  direction: string | null;
  status: string | null;
  customer_name: string | null;
  pax: number | null;
  hotel_id: string | null;
  notes: string | null;
  transport_code: string | null;
  train_arrival_number: string | null;
  train_arrival_time: string | null;
  is_test_data: boolean | null;
  is_draft: boolean | null;
};

function esc(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function romeNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")) };
}

async function handle(request: NextRequest) {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (token.length < 32) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: settings } = await admin
    .from("train_monitor_settings")
    .select("tenant_id, alert_emails, enabled")
    .eq("cron_token_hash", createHash("sha256").update(token).digest("hex"))
    .maybeSingle();
  const config = settings as { tenant_id: string; alert_emails: string; enabled: boolean } | null;
  if (!config) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  if (!config.enabled) return NextResponse.json({ ok: true, skipped: "monitoraggio disattivato" });
  const tenantId = config.tenant_id;
  const recipients = config.alert_emails.split(/[,;\s]+/).filter((e) => e.includes("@"));
  if (recipients.length === 0) return NextResponse.json({ ok: true, skipped: "nessun destinatario" });

  const { date, minutes: nowMin } = romeNow();

  const { data, error } = await admin
    .from("services")
    .select("id, date, time, direction, status, customer_name, pax, hotel_id, notes, transport_code, train_arrival_number, train_arrival_time, is_test_data, is_draft")
    .eq("tenant_id", tenantId)
    .eq("date", date)
    .eq("direction", "arrival")
    .neq("status", "cancelled")
    .limit(2000);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  // Treni nella finestra di controllo, con i servizi collegati.
  const trains = new Map<string, { operator: TrainOperator; number: string; label: string; services: Array<ServiceRow & { scheduledTime: string | null }> }>();
  for (const service of (data ?? []) as ServiceRow[]) {
    if (service.is_test_data || service.is_draft) continue;
    const train = serviceTrainArrival(service);
    if (!train) continue;
    const at = minutesOf(train.scheduledTime);
    if (at === null || at < nowMin - WINDOW_BEFORE_MIN || at > nowMin + WINDOW_AFTER_MIN) continue;
    const key = `${train.operator}:${train.number}`;
    const entry = trains.get(key) ?? { operator: train.operator, number: train.number, label: train.label, services: [] };
    entry.services.push({ ...service, scheduledTime: train.scheduledTime });
    trains.set(key, entry);
  }
  if (trains.size === 0) return NextResponse.json({ ok: true, date, trains: 0 });

  const selected = Array.from(trains.values()).slice(0, MAX_TRAINS_PER_RUN);
  const statuses = new Map<string, TrainStatus>();
  for (const train of selected) statuses.set(`${train.operator}:${train.number}`, await fetchTrainStatus(train.operator, train.number));

  const { data: alertRows } = await admin
    .from("train_delay_alerts")
    .select("operator, train_number, last_delay_min, cancelled_notified")
    .eq("tenant_id", tenantId)
    .eq("service_date", date);
  const previous = new Map(
    ((alertRows ?? []) as Array<{ operator: string; train_number: string; last_delay_min: number | null; cancelled_notified: boolean }>)
      .map((row) => [`${row.operator}:${row.train_number}`, row])
  );

  // Nomi hotel e autisti solo per i treni da segnalare.
  const toNotify = selected.filter((train) => {
    const status = statuses.get(`${train.operator}:${train.number}`);
    if (!status || status.state !== "ok") return false;
    const prev = previous.get(`${train.operator}:${train.number}`);
    return shouldNotifyTrainDelay(
      prev ? { lastDelayMin: prev.last_delay_min, cancelledNotified: prev.cancelled_notified } : null,
      { delayMin: status.delayMin, cancelled: status.cancelled }
    );
  });

  const serviceIds = toNotify.flatMap((t) => t.services.map((s) => s.id));
  const hotelIds = Array.from(new Set(toNotify.flatMap((t) => t.services.map((s) => s.hotel_id)).filter((id): id is string => Boolean(id))));
  const hotelNames = new Map<string, string>();
  const driverNames = new Map<string, string>();
  if (hotelIds.length > 0) {
    const { data: hotels } = await admin.from("hotels").select("id, name").eq("tenant_id", tenantId).in("id", hotelIds);
    for (const hotel of (hotels ?? []) as Array<{ id: string; name: string | null }>) hotelNames.set(hotel.id, hotel.name ?? "");
  }
  if (serviceIds.length > 0) {
    const { data: assignments } = await admin
      .from("assignments")
      .select("service_id, driver_profile_id")
      .eq("tenant_id", tenantId)
      .in("service_id", serviceIds);
    const rows = (assignments ?? []) as Array<{ service_id: string; driver_profile_id: string | null }>;
    const driverIds = Array.from(new Set(rows.map((r) => r.driver_profile_id).filter((id): id is string => Boolean(id))));
    const names = new Map<string, string>();
    if (driverIds.length > 0) {
      const { data: drivers } = await admin.from("driver_profiles").select("id, full_name").eq("tenant_id", tenantId).in("id", driverIds);
      for (const d of (drivers ?? []) as Array<{ id: string; full_name: string | null }>) names.set(d.id, d.full_name ?? "");
    }
    for (const row of rows) if (row.driver_profile_id) driverNames.set(row.service_id, names.get(row.driver_profile_id) ?? "");
  }

  let sent = 0;
  for (const train of toNotify) {
    const status = statuses.get(`${train.operator}:${train.number}`) as Extract<TrainStatus, { state: "ok" }>;
    const headline = status.cancelled ? `${train.label} SOPPRESSO` : `${train.label} +${status.delayMin} min`;
    const firstPickup = train.services[0]?.scheduledTime ?? "";
    const subject = `🚆 ${headline} — ritiro stazione ${firstPickup}`;
    const serviceLines = train.services.map((s) => [
      `${s.scheduledTime ?? "--:--"} · ${s.customer_name ?? "Cliente"}`,
      [
        `${s.pax ?? "?"} pax`,
        s.hotel_id ? hotelNames.get(s.hotel_id) : null,
        driverNames.get(s.id) ? `autista ${driverNames.get(s.id)}` : "nessun autista assegnato",
      ].filter(Boolean).join(" · "),
    ] as [string, string]);
    const html = emailHtml(
      `<p><strong>${esc(headline)}</strong> in arrivo a ${esc(status.station)}.</p>
      ${emailDataTable([
        ["Arrivo previsto", esc(status.scheduledArrival ?? "non disponibile")],
        [status.cancelled ? "Stato" : "Nuovo arrivo stimato", esc(status.cancelled ? "Treno soppresso: verifica con il cliente" : status.expectedArrival ?? "non disponibile")],
      ])}
      <p>Servizi collegati:</p>
      ${emailDataTable(serviceLines.map(([k, v]) => [esc(k), esc(v)]))}
      <p style="font-size:12px;color:#64748b">Dati da ${train.operator === "italo" ? "Italo" : "ViaggiaTreno (Trenitalia)"}, fonte non ufficiale: in caso di dubbio verifica sul sito.</p>`,
      { title: subject, preheader: `Ritardo treno per ${train.services.length} servizi` }
    );
    const result = await sendEmail({ to: recipients, subject, html });
    if (!result.ok) continue;
    sent += 1;
    await admin.from("train_delay_alerts").upsert(
      {
        tenant_id: tenantId,
        service_date: date,
        operator: train.operator,
        train_number: train.number,
        last_delay_min: status.delayMin,
        cancelled_notified: status.cancelled || Boolean(previous.get(`${train.operator}:${train.number}`)?.cancelled_notified),
        notified_at: new Date().toISOString(),
      },
      { onConflict: "tenant_id,service_date,operator,train_number" }
    );
  }

  // Salute del monitoraggio: una mail al giorno se le fonti non rispondono da oltre un'ora.
  const results = Array.from(statuses.values());
  const anySuccess = results.some((s) => s.state !== "error");
  const now = new Date();
  const { data: healthRow } = await admin
    .from("train_monitor_health")
    .select("last_success_at, failing_since, outage_notified_at")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const health = healthRow as { last_success_at: string | null; failing_since: string | null; outage_notified_at: string | null } | null;
  let outageNotified = false;
  if (anySuccess) {
    await admin.from("train_monitor_health").upsert({ tenant_id: tenantId, last_success_at: now.toISOString(), failing_since: null }, { onConflict: "tenant_id" });
  } else {
    const failingSince = health?.failing_since ?? now.toISOString();
    const alreadyToday = health?.outage_notified_at?.slice(0, 10) === now.toISOString().slice(0, 10);
    if (!alreadyToday && now.getTime() - new Date(failingSince).getTime() >= OUTAGE_ALERT_AFTER_MS) {
      const subject = "⚠️ Monitoraggio treni non disponibile";
      const result = await sendEmail({
        to: recipients,
        subject,
        html: emailHtml(
          `<p>Da oltre un'ora le fonti dei ritardi (ViaggiaTreno / Italo) non rispondono.</p>
          <p>Finché non torna disponibile <strong>non arriveranno avvisi di ritardo</strong>: controlla i treni a mano.</p>`,
          { title: subject }
        ),
      });
      outageNotified = result.ok;
    }
    await admin.from("train_monitor_health").upsert(
      { tenant_id: tenantId, failing_since: failingSince, ...(outageNotified ? { outage_notified_at: now.toISOString() } : {}) },
      { onConflict: "tenant_id" }
    );
  }

  return NextResponse.json({
    ok: true,
    date,
    trains: selected.length,
    sent,
    outageNotified,
    states: Object.fromEntries(Array.from(statuses.entries()).map(([k, s]) => [k, s.state === "ok" ? `+${s.delayMin}${s.cancelled ? " soppresso" : ""}` : s.state])),
  });
}

export async function GET(request: NextRequest) {
  return handle(request);
}

export async function POST(request: NextRequest) {
  return handle(request);
}
