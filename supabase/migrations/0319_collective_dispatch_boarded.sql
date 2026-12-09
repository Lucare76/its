-- 0319: smistamento TUTTI, passeggeri davvero imbarcati per hotel.
-- Lo smistamento si fa sui numeri verificati dalle assistenti di porto, non
-- sulle prenotazioni. Qui si salvano gli imbarcati di ogni hotel per arrivo
-- (anche hotel non presenti tra le prenotazioni, load_id "manual:..."), così
-- prenotati e imbarcati restano entrambi visibili. Le prenotazioni non cambiano.

create table if not exists public.collective_dispatch_boarded (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  date date not null,
  event_key text not null check (length(event_key) between 1 and 500),
  load_id text not null check (length(load_id) between 1 and 200),
  load_label text not null check (char_length(load_label) between 1 and 200),
  zone text null check (zone is null or char_length(zone) <= 120),
  boarded integer not null check (boarded between 0 and 500),
  updated_by uuid null,
  created_at timestamptz not null default now(),
  unique (tenant_id, date, event_key, load_id)
);

alter table public.collective_dispatch_boarded enable row level security;
revoke all on public.collective_dispatch_boarded from public, anon, authenticated;
grant select, insert, update, delete on public.collective_dispatch_boarded to service_role;
create policy collective_dispatch_boarded_no_client_access on public.collective_dispatch_boarded
  for all to authenticated using (false) with check (false);
