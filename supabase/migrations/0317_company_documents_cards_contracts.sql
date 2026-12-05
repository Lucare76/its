-- 0317: documenti aziendali, nuovi tipi carta di credito, carta carburante e
-- contratto; per le carte chi le ha in possesso e in quale periodo.
-- Non si salvano numeri di carta completi: nel nome basta l'ultimo gruppo di cifre.

alter table public.company_documents
  drop constraint if exists company_documents_doc_type_check;
alter table public.company_documents
  add constraint company_documents_doc_type_check check (doc_type in (
    'durc', 'ren', 'visura', 'licenza', 'albo_autotrasporto', 'assicurazione', 'antimafia',
    'carta_credito', 'carta_carburante', 'contratto', 'altro'
  ));

alter table public.company_documents
  add column if not exists holder_name text null,
  add column if not exists held_from date null,
  add column if not exists held_to date null;

alter table public.company_documents
  drop constraint if exists company_documents_holder_check;
alter table public.company_documents
  add constraint company_documents_holder_check check (
    (holder_name is null or char_length(holder_name) between 1 and 120)
    and (held_from is null or held_to is null or held_to >= held_from)
  );
