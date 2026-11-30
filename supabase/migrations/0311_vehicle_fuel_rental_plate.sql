-- Rifornimenti di mezzi a noleggio (non in flotta, senza QR): si registrano
-- dall'ufficio con la sola targa, senza scheda mezzo.
-- Ogni rifornimento ha O un mezzo della flotta O una targa di noleggio.

alter table public.vehicle_fuel alter column vehicle_id drop not null;

alter table public.vehicle_fuel
  add column if not exists rental_plate text null;

alter table public.vehicle_fuel drop constraint if exists vehicle_fuel_rental_plate_format;
alter table public.vehicle_fuel add constraint vehicle_fuel_rental_plate_format
  check (rental_plate is null or rental_plate ~ '^[A-Z0-9]{4,10}$');

-- Esattamente uno dei due (confronto tra booleani: mai NULL).
alter table public.vehicle_fuel drop constraint if exists vehicle_fuel_vehicle_or_rental;
alter table public.vehicle_fuel add constraint vehicle_fuel_vehicle_or_rental
  check ((vehicle_id is null) <> (rental_plate is null));

create index if not exists idx_vehicle_fuel_rental_plate
  on public.vehicle_fuel(tenant_id, rental_plate) where rental_plate is not null;
