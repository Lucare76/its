/**
 * Dimensione massima dei file della flotta (libretti, documenti, fatture di
 * manutenzione e Telepass). Deve coincidere con file_size_limit del bucket
 * "vehicle-documents" (migrazione 0309). Supabase gratuito arriva a 50 MB.
 */
export const VEHICLE_DOCUMENT_MAX_MB = 25;
export const VEHICLE_DOCUMENT_MAX_BYTES = VEHICLE_DOCUMENT_MAX_MB * 1024 * 1024;
