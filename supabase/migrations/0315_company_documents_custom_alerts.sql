-- 0315: documenti aziendali, avvisi email personalizzabili per documento.
--
-- alert_days: giorni prima della scadenza in cui mandare l'avviso
-- (es. {60,30,10,0}). NULL = avvisi standard: 20 giorni, 7 giorni e il
-- giorno stesso. Il registro invii passa da fasi fisse (d20/d7/d0) a
-- "d" + numero di giorni, compatibile con le righe già salvate.

alter table public.company_documents
  add column if not exists alert_days integer[] null;

alter table public.company_documents
  drop constraint if exists company_documents_alert_days_check;
alter table public.company_documents
  add constraint company_documents_alert_days_check check (
    alert_days is null or (
      cardinality(alert_days) between 1 and 6
      and 0 <= all(alert_days)
      and 365 >= all(alert_days)
    )
  );

alter table public.company_document_alerts_sent
  drop constraint if exists company_document_alerts_sent_stage_check;
alter table public.company_document_alerts_sent
  add constraint company_document_alerts_sent_stage_check check (stage ~ '^d[0-9]{1,3}$');
