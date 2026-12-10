-- Precedenza coincidenze col continente (regola di Mario): l'autista con questa
-- casella ha la precedenza su partenze per aeroporto/Napoli porto/Pompei/Beverello
-- e arrivi da stazione/aeroporto, se è libero. Non è un'esclusiva.
alter table public.driver_profiles
  add column if not exists continent_priority boolean not null default false;
