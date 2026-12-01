-- Documenti flotta (libretti fronte/retro, fatture manutenzione e Telepass):
-- limite per file da 10 MB a 25 MB. Deve coincidere con
-- VEHICLE_DOCUMENT_MAX_BYTES in lib/vehicle-document-limits.ts.
-- Il piano gratuito di Supabase consente al massimo 50 MB per file.
update storage.buckets
   set file_size_limit = 26214400
 where id = 'vehicle-documents';
