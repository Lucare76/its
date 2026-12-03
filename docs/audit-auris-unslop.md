# Audit ITS/AURIS — revisione unslop

Branch: `feat/auris-unslop-optimization` · data: 3 dicembre 2026 · nessun deploy, nessun merge, nessuna modifica al database.

## Perimetro e metodo

- 131 pagine, 339 rotte API, 424 moduli in `lib/`, 478 file di test unitari.
- Audit in sola lettura su codice, migrazioni e configurazione, con conteggi ripetibili (vedi "Segnali misurati").
- **Non** ho potuto vedere l'app in esecuzione: `.env` locale punta al database di produzione e non ho credenziali. Le valutazioni UI sono fatte sul codice, non su screenshot.
- Il connettore Supabase disponibile punta a un altro progetto (`Aurora-Control`, gestionale di magazzino/ristorazione), non al database ITS (`lnjg…`). I suoi avvisi di sicurezza **non** riguardano ITS e non sono riportati qui. Il database ITS non è stato interrogato.

## Direzione visiva

- **Prodotto.** Gestionale operativo di un'azienda di transfer a Ischia: prenotazioni dalle agenzie, piano del giorno, autisti e mezzi, traghetti Medmar e SNAV.
- **Carattere.** Esatto, rapido, di banchina.
- **Mondo.** Il molo alle sei del mattino: tabellone delle partenze, biglietti del traghetto, il blu e l'arancio del logo ITS.
- **Momenti.** Le cifre della giornata (servizi, arrivi, partenze, anomalie) e la colonna degli orari nelle tabelle operative.
- **Firma.** Orari in cifre tabellari nel blu del logo; il punto arancio del logo solo per ciò che va guardato adesso.

Il marchio reale è il logo (blu `#3a77b6` circa e arancio `#f5a01e` circa). I gradienti indaco-viola non ne facevano parte.

## Cosa è stato fatto (7 commit reversibili)

| Commit | Cosa | Rischio |
|---|---|---|
| `0e8bd330` | Badge inbox: query ridotta ai 4 campi JSON usati, logica identica (14 casi di test) | Basso |
| `fef2f790` | `api/ops/ferry-schedules`: richiesta sessione staff (era service role senza controllo, nessun chiamante) | Basso |
| `909a0335` | Fondamenta: token grafite + blu del logo, `indigo` → blu del logo, pesi max 600, card/pulsanti piatti, intestazioni tabella senza maiuscoletto, focus visibile, reduced motion | Medio (visivo, globale) |
| `9850f240` | 79 gradienti decorativi e ombre colorate → tinte unite in 12 file | Basso |
| `07fe2125` | Cornice: logo leggibile, contrasto del piede utente, toast accessibili, niente emoji nelle notifiche | Basso |
| `5d8ac59f` | Cruscotto: KPI come numeri, rimossi banner morti + 1 fetch + 1 canale Realtime inutilizzati | Basso |
| `4b941a3f` | Autista: `watchPosition` non resta più acceso dopo lo stop o dopo una riconnessione | Basso |

Ogni commit si annulla da solo con `git revert <hash>`.

### File modificati

`app/globals.css`, `tailwind.config.ts`, `lib/inbox-review.ts`, `app/(app)/layout.tsx`, `app/(app)/dashboard/page.tsx`, `app/(app)/driver/page.tsx`, `app/api/ops/ferry-schedules/route.ts`, `tests/unit/inbox-review-projection.test.ts` (nuovo), e solo classi CSS in: `bus-network`, `cancellazioni`, `dispatch`, `disponibilita`, `foglio-viaggio`, `mappa-live`, `navette-hotel`, `piano-giorno`, `services/new`, `settings/users`, `whatsapp`, `components/services-table.tsx`.

### Bug corretti

1. **Link illeggibili.** `--color-accent` era pesca `#fad4c0`; `text-accent` (fermate bus, suggerimenti di assegnazione) aveva contrasto ~1,4:1 su bianco.
2. **Piede utente invisibile.** Nome utente `text-slate-700` su sidebar `#082b4c`.
3. **Logo poco leggibile.** Logo trasparente con testo blu sopra un gradiente viola scuro.
4. **GPS lasciato acceso** sul telefono dell'autista durante le disposizioni (race nel callback di `subscribe`, watch duplicati alle riconnessioni).
5. **Dark mode:** modali e campi in focus restavano bianchi.
6. **Typecheck rosso** solo per tipi `.next` obsoleti (`auth/resolve-login`, rimosso nel #113): rigenerati con `next typegen`. Nessun errore nel codice sorgente.

## Segnali misurati (main → branch)

| Segnale | main | branch |
|---|---:|---:|
| Righe con `bg-gradient-*` | 31 | 2 |
| Righe con `linear/radial-gradient` | 50 | 36 |
| Righe con ombre colorate | 28 | 2 |
| Righe con `transition-all` | 35 | 21 |
| Righe con `uppercase` | 823 | 811 |
| Pesi 700–900 effettivi | 1.189 classi | 0 (tema: max 600) |
| Emoji nel codice UI | 797 | ~770 (puliti cornice e cruscotto) |

Impatto su rete e costi, per ogni operatore collegato:

- **Badge inbox:** a ogni evento Realtime su `inbound_emails` si scaricavano fino a 2000 `parsed_json` completi; ora 4 valori scalari per riga. Con 400 servizi al giorno e gli aggiornamenti di parsing, è il risparmio più grande di questo giro. Non misurato in byte: serve il database reale.
- **Cruscotto:** una chiamata a `/api/settings/users` (elenco completo utenti) e un canale Realtime in meno a ogni apertura.
- Nessuna dipendenza aggiunta, nessun servizio a pagamento.

## Test

| Verifica | Esito |
|---|---|
| `pnpm typecheck` | 0 errori (prima: 1, tipi `.next` obsoleti) |
| `pnpm lint` | 0 errori, solo warning preesistenti |
| `pnpm test` | 479 file, 6693 test passati (6679 + 14 nuovi) |
| `pnpm build` | riuscita, 386/386 pagine, sull'ultimo commit |

**Non eseguiti** (non li considero superati): E2E Playwright (richiedono app attiva e un database di test), importazione prenotazioni/Aleste reale, anti-duplicato su dati reali, convocazioni Medmar/SNAV, aggiornamento stati dall'app autista, GPS su telefono reale, firme, blocco mezzi, manutenzioni, rifornimenti UTA, km/litro, stampe, uso simultaneo di più operatori, verifica visiva su desktop/tablet/telefono. Servono un ambiente di staging con dati di prova.

## Roadmap

### P0 — bloccanti per il go-live

Nessun bloccante dimostrato dall'audit statico. Prima del go-live vanno però **eseguiti** gli E2E dei flussi critici su staging (vedi "Non eseguiti"): senza, il go-live non è verificato.

### P1 — sicurezza, stabilità, prestazioni (richiedono approvazione)

1. **Inserimento pubblico nelle segnalazioni QR.** La policy `public_insert_vehicle_qr_reports ... with check (true)` (migrazione 0150) permette a chiunque abbia la chiave anon pubblica di inserire segnalazioni su qualsiasi veicolo, saltando il token QR. La rotta pubblica `api/vehicle/[token]` usa già il service role, quindi la policy non serve. Proposta (migrazione da applicare a mano dopo approvazione):
   ```sql
   drop policy if exists "public_insert_vehicle_qr_reports" on public.vehicle_qr_reports;
   ```
2. **Cruscotto: tutta la posta storica a ogni apertura.** `lib/server/dashboard-data.ts:103` legge `id, subject, parsed_json` di **tutte** le email del tenant, senza limite né finestra di date. Cresce senza fine. Proposta: limitarla a una finestra (es. 60 giorni) o spostare i conteggi in una funzione SQL. Tocca i conteggi mostrati: serve approvazione.
3. **Assegnazioni concorrenti.** L'indice unico `(service_id, tenant_id)` (migrazione 0137) impedisce doppioni, ma tra due operatori vince l'ultimo che salva, senza avviso. Proposta: controllo ottimistico su `updated_at` in `api/ops/assign-service` con messaggio "assegnazione cambiata da un collega". Cambia il flusso: serve approvazione.
4. **Proxy geocoding aperti.** `api/geocode/streets` e `api/geocode/comuni` girano senza autenticazione né limite verso servizi esterni. I chiamanti sono pagine autenticate: aggiungere l'header di sessione e `authorizePricingRequest`.
5. **Realtime senza filtro tenant.** Il layout ascolta `vehicle_qr_reports` senza filtro (la tabella non ha `tenant_id`; RLS filtra la consegna, ma il canale riceve ogni inserimento). Aggiungere `tenant_id` alla tabella o filtrare per veicolo.
6. **Layout da 1.783 righe in un solo componente client.** Auth, notifiche, Realtime, sidebar e topbar insieme: ogni badge che cambia rirenderizza l'intera cornice. Estrarre `useShellNotifications` e i componenti sidebar/topbar (refactor graduale, senza cambi funzionali).

### P2 — efficienza operativa

1. **Nome autista nel cruscotto.** La colonna "Autista / Veicolo" mostra "Autista assegnato" invece del nome: in giornate da 400 servizi l'operatore deve aprire il servizio per saperlo. Serve il nome in `dashboard-data`.
2. **Stato servizio leggibile.** La tabella del cruscotto mostra il valore grezzo del database (`assigned`, `partito`…). Usare le etichette già definite per i badge di stato.
3. **Pagine giganti.** `piano-giorno` (5.264 righe), `bus-network` (5.205), `whatsapp` (3.102), `inbox` (3.073): difficili da mantenere e lente da idratare. Spezzare per sezioni, a partire da `piano-giorno`.
4. **61 `confirm()` e 16 `alert()` nativi.** Bloccano la pagina e non sono stilizzabili; sostituirli con un dialogo di conferma unico, con l'azione distruttiva nominata ("Elimina 3 servizi").
5. **Paginazione lato server** per le liste che oggi scaricano tutto e paginano nel browser (cruscotto: 50 per pagina sul client).

### P3 — estetica e UX

1. **Emoji residue:** ~770 in 72 file (le più dense: piano-giorno, bus-network, whatsapp-log, mappa-live). Sostituire con icone di linea a 16 px, un passaggio per pagina.
2. **Maiuscoletto spaziato:** 811 righe con `uppercase`, molte con `tracking-[0.2em]`. Targhe e codici restano maiuscoli; le etichette passano a testo normale.
3. **869 dimensioni testo in pixel** (`text-[10px]`, `text-[11px]`): sotto 12 px non si legge su tablet al sole. Portarle a `text-xs`.
4. **Gradienti residui** sulla mappa live (tinte di stato, piccole) e nel modal motivazionale.
5. **Voci attive della sidebar:** ancora tre stili (slate-900, blu, superficie). Unificarli in uno.
6. **Font:** Avenir Next/Segoe UI dipende dal sistema operativo (Mac e Windows vedono font diversi). Valutare un font caricato con `next/font` (nessuna dipendenza nuova).
7. **Avatar** con personaggi Nintendo (Bowser, Toadette, Peach, Mario) e suono `mario.mp3`: scelta del cliente, ma sono proprietà intellettuale altrui in un prodotto commerciale. Da valutare.

### P4 — futuro

1. Vista "piano del giorno" come tabellone orario a tutta pagina per i picchi da 400 servizi.
2. Scorciatoie da tastiera per assegnare autista e mezzo senza mouse.
3. Protezione password compromesse in Supabase Auth (da verificare sul progetto ITS).

## Interventi che richiedono approvazione

- P1.1 (migrazione policy QR), P1.2 (finestra dati cruscotto), P1.3 (blocco ottimistico assegnazioni), P1.5 (schema `vehicle_qr_reports`).
- Push del branch per la preview Vercel (vedi sotto).

## Preview

Il branch è solo locale. Per una preview da confrontare con la versione attuale basta pushare `feat/auris-unslop-optimization`: Vercel crea una preview deployment, non tocca produzione e i cron girano solo in produzione. Attenzione: le preview usano le variabili d'ambiente "Preview" del progetto; se puntano al database di produzione, la preview legge e **scrive** sui dati reali come l'app in produzione.

## Valutazione go-live

Il codice è in buono stato di base (typecheck pulito, 6693 test verdi, build riuscita, auth coerente sulle rotte `/api/ops`). Il go-live non si può dichiarare pronto finché i flussi critici non sono provati end-to-end su staging e finché P1.1 e P1.2 non sono decisi.
