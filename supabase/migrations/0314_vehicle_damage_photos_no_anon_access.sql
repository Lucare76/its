-- 0314: foto danni da QR, niente più accesso anonimo diretto al bucket.
--
-- Prima (0102) chiunque, anche senza login, poteva:
--   - caricare qualsiasi file in qualsiasi cartella di vehicle-damage-photos;
--   - elencare tutte le foto di tutti i mezzi tramite l'API storage.
-- Ora il caricamento passa da un URL firmato rilasciato dal server
-- (POST /api/vehicle/[token], action "photo_upload_url"), valido solo per la
-- cartella del mezzo del QR. Gli URL firmati non hanno bisogno di policy.
--
-- Il bucket resta pubblico: le foto già salvate si aprono ancora dal loro
-- link diretto (che contiene un identificativo casuale), ma non si possono
-- più elencare né caricarne di nuove senza passare dal server.
--
-- APPLICARE SOLO DOPO il deploy del codice che usa photo_upload_url.

drop policy if exists "public_upload_vehicle_damage_photos" on storage.objects;
drop policy if exists "public_read_vehicle_damage_photos" on storage.objects;
