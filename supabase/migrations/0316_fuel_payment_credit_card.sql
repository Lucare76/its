-- 0316: rifornimenti, nuovo metodo di pagamento CARTA_CREDITO (carta di
-- credito aziendale). Separato da CONTANTI, che resta il pagamento di tasca
-- propria dell'autista da rimborsare. Nessuna riga esistente cambia.

alter table public.vehicle_fuel
  drop constraint if exists vehicle_fuel_invoice_supplier_check;

alter table public.vehicle_fuel
  add constraint vehicle_fuel_invoice_supplier_check
    check (invoice_supplier is null or invoice_supplier in ('ENI', 'UTA', 'Q8', 'CARTA_CREDITO', 'CONTANTI'));
