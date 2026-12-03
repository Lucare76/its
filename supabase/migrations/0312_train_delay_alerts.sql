-- Avvisi email sui ritardi dei treni in arrivo a Napoli (cron /api/cron/train-delays).
-- Tabelle usate solo dal server con service role.

create table if not exists public.train_delay_alerts (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  service_date date not null,
  operator text not null check (operator in ('italo', 'trenitalia')),
  train_number text not null check (length(train_number) between 3 and 6),
  last_delay_min integer,
  cancelled_notified boolean not null default false,
  notified_at timestamptz not null default now(),
  primary key (tenant_id, service_date, operator, train_number)
);

-- Configurazione per tenant: destinatari e impronta (sha256) del token con cui
-- pg_cron chiama l'endpoint. Il token in chiaro sta solo nel Vault di Supabase.
create table if not exists public.train_monitor_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  alert_emails text not null check (length(alert_emails) between 3 and 1000),
  cron_token_hash text not null unique check (cron_token_hash ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.train_monitor_health (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  last_success_at timestamptz,
  failing_since timestamptz,
  outage_notified_at timestamptz
);

alter table public.train_monitor_settings enable row level security;
revoke all on public.train_monitor_settings from public, anon, authenticated;
grant select, insert, update, delete on public.train_monitor_settings to service_role;
drop policy if exists train_monitor_settings_no_client_access on public.train_monitor_settings;
create policy train_monitor_settings_no_client_access on public.train_monitor_settings
  for all to authenticated using (false) with check (false);

alter table public.train_delay_alerts enable row level security;
alter table public.train_monitor_health enable row level security;
revoke all on public.train_delay_alerts from public, anon, authenticated;
revoke all on public.train_monitor_health from public, anon, authenticated;
grant select, insert, update, delete on public.train_delay_alerts to service_role;
grant select, insert, update, delete on public.train_monitor_health to service_role;

drop policy if exists train_delay_alerts_no_client_access on public.train_delay_alerts;
create policy train_delay_alerts_no_client_access on public.train_delay_alerts
  for all to authenticated using (false) with check (false);
drop policy if exists train_monitor_health_no_client_access on public.train_monitor_health;
create policy train_monitor_health_no_client_access on public.train_monitor_health
  for all to authenticated using (false) with check (false);

-- Configurazione del tenant e pianificazione ogni 15 minuti (pg_cron + pg_net)
-- NON sono in questa migrazione: contengono dati del tenant e un token, e si
-- creano a mano dal SQL Editor (istruzioni nella PR).
