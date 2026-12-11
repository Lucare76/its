-- La licenza NCC appartiene al mezzo. Le licenze storiche senza mezzo
-- restano visibili nei documenti aziendali finché l'ufficio le assegna.
alter table public.company_documents
  add column if not exists vehicle_id uuid references public.vehicles(id) on delete set null;

alter table public.company_documents
  add constraint company_documents_vehicle_license_check
  check (vehicle_id is null or doc_type = 'licenza');

create index if not exists company_documents_vehicle_idx
  on public.company_documents (tenant_id, vehicle_id)
  where vehicle_id is not null;
