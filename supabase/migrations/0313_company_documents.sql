-- 0313: documenti aziendali (DURC, REN, visura camerale, licenze...) con
-- scadenza, file allegato e registro degli avvisi email già inviati.
--
-- I file stanno nel bucket privato esistente "vehicle-documents", cartella
-- <tenant_id>/company/<document_id>/ (niente nuovo bucket da creare).
-- Accesso solo dalle API con service role, come per Telepass (0306).

create table if not exists public.company_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  doc_type text not null check (doc_type in (
    'durc', 'ren', 'visura', 'licenza', 'albo_autotrasporto', 'assicurazione', 'antimafia', 'altro'
  )),
  title text not null check (char_length(title) between 1 and 120),
  issued_on date null,
  expiry_date date null,
  note text null check (note is null or char_length(note) <= 500),
  document_path text null,
  document_name text null check (document_name is null or char_length(document_name) <= 240),
  document_uploaded_at timestamptz null,
  archived_at timestamptz null,
  created_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_documents_dates_check check (issued_on is null or expiry_date is null or expiry_date >= issued_on),
  constraint company_documents_path_check check (
    document_path is null or document_path like (tenant_id::text || '/company/' || id::text || '/%')
  )
);

create index if not exists company_documents_tenant_expiry_idx
  on public.company_documents(tenant_id, expiry_date) where archived_at is null;

-- Un avviso per documento, scadenza e fase (20 giorni, 7 giorni, giorno stesso):
-- se il documento viene rinnovato con una nuova scadenza, gli avvisi ripartono.
create table if not exists public.company_document_alerts_sent (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  document_id uuid not null references public.company_documents(id) on delete cascade,
  due_date date not null,
  stage text not null check (stage in ('d20', 'd7', 'd0')),
  sent_at timestamptz not null default now(),
  unique (document_id, due_date, stage)
);

alter table public.company_documents enable row level security;
alter table public.company_document_alerts_sent enable row level security;
revoke all on public.company_documents, public.company_document_alerts_sent from anon, authenticated;
grant all on public.company_documents, public.company_document_alerts_sent to service_role;
