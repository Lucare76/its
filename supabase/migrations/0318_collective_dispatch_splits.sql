-- 0318: smistamento dei TUTTI. Per un arrivo collettivo (stessa nave e porto)
-- quali hotel e quanti passeggeri carica ogni autista. Un hotel può essere
-- diviso tra più autisti (es. President 48 = 23 + 25). I nomi dei passeggeri
-- li controlla l'assistente al porto: qui servono solo hotel e numeri.
--
-- event_key = chiave dell'arrivo (porto, ora, compagnia, ora nave), la stessa
-- di collective_ferry_convocations. Si salva tutto lo smistamento di un arrivo
-- in una volta (le righe vecchie vengono sostituite).

create table if not exists public.collective_dispatch_splits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  date date not null,
  event_key text not null check (length(event_key) between 1 and 500),
  driver_profile_id uuid not null,
  driver_name text not null check (char_length(driver_name) between 1 and 120),
  capacity integer null check (capacity is null or capacity between 1 and 120),
  load_id text not null check (length(load_id) between 1 and 200),
  load_label text not null check (char_length(load_label) between 1 and 200),
  pax integer not null check (pax between 1 and 500),
  position integer not null default 0,
  updated_by uuid null,
  created_at timestamptz not null default now()
);

create index if not exists collective_dispatch_splits_event_idx
  on public.collective_dispatch_splits(tenant_id, date, event_key);

alter table public.collective_dispatch_splits enable row level security;
revoke all on public.collective_dispatch_splits from public, anon, authenticated;
grant select, insert, update, delete on public.collective_dispatch_splits to service_role;
create policy collective_dispatch_no_client_access on public.collective_dispatch_splits
  for all to authenticated using (false) with check (false);
