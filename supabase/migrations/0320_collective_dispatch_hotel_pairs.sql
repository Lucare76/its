-- 0320: smistamento TUTTI, "hotel vicini" indicati da Mario. Coppie di hotel
-- che conviene far portare dallo stesso autista perché collegati da una strada
-- (es. Carlo Magno <-> La Villa), cosa che dalle zone non si ricava.
-- Si confrontano per nome normalizzato (minuscolo, senza accenti/punteggiatura),
-- con hotel_a < hotel_b per non avere la stessa coppia due volte.

create table if not exists public.collective_dispatch_hotel_pairs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  hotel_a text not null check (char_length(hotel_a) between 1 and 200),
  hotel_b text not null check (char_length(hotel_b) between 1 and 200),
  label_a text not null check (char_length(label_a) between 1 and 200),
  label_b text not null check (char_length(label_b) between 1 and 200),
  created_by uuid null,
  created_at timestamptz not null default now(),
  check (hotel_a < hotel_b),
  unique (tenant_id, hotel_a, hotel_b)
);

alter table public.collective_dispatch_hotel_pairs enable row level security;
revoke all on public.collective_dispatch_hotel_pairs from public, anon, authenticated;
grant select, insert, update, delete on public.collective_dispatch_hotel_pairs to service_role;
create policy collective_dispatch_hotel_pairs_no_client_access on public.collective_dispatch_hotel_pairs
  for all to authenticated using (false) with check (false);
