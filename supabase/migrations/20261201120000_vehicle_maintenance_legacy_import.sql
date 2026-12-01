-- Lo storico Excel può essere importato più volte senza duplicare gli interventi.
alter table public.vehicle_maintenance
  add column if not exists legacy_import_fingerprint text;

create unique index if not exists uq_vehicle_maintenance_legacy_import
  on public.vehicle_maintenance (tenant_id, legacy_import_fingerprint)
  where legacy_import_fingerprint is not null;
