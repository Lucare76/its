-- Ricambi magazzino: lo stato ora segue le quantità (lib/spare-part-status.ts).
-- Riallinea le righe già inserite con lo stato scelto a mano
-- (es. pezzo ordinato, giacenza 0, ma salvato come "Disponibile").
update public.inventory_spare_parts
   set status = case
         when quantity_on_hand > 0 then 'available'
         when quantity_ordered > 0 then 'ordered'
         else 'out_of_stock'
       end,
       updated_at = now()
 where status is distinct from case
         when quantity_on_hand > 0 then 'available'
         when quantity_ordered > 0 then 'ordered'
         else 'out_of_stock'
       end;
