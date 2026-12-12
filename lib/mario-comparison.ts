/**
 * Confronto tra la lista servizi di Mario (Excel con la colonna autista) e il
 * piano proposto dall'Assegnazione Intelligente per la stessa giornata.
 *
 * Misure:
 *  - stesso autista: il piano ha scelto proprio l'autista di Mario;
 *  - stesso giro: il piano ha messo il servizio sull'autista che, nel piano,
 *    fa "il giro" di quell'autista di Mario (abbinamento per massima
 *    sovrapposizione). A parità di mezzo il nome è quasi arbitrario: conta
 *    che i servizi siano raggruppati come li raggruppa Mario;
 *  - coppie ritrovate: quante coppie di servizi che Mario dà allo stesso
 *    autista sono insieme anche nel piano.
 * I servizi "TUTTI" sono esclusi (si confrontano con lo Smistamento).
 */

import type { VroomPassengerCoverage } from "./vroom-input";

export type MarioRow = {
  rowNumber: number;
  driverRaw: string;
  drivers: string[];
  time: string | null;
  /** Colonna "serv.": orario del servizio (nave/treno/volo), se presente. */
  servTime: string | null;
  pax: number | null;
  cliente: string;
  da: string;
  a: string;
  imbarco: string;
  serv: string;
  nominativo: string;
  tutti: boolean;
};

const clean = (value: unknown) => (value == null ? "" : String(value).replace(/\s+/g, " ").trim());

export function normText(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function toTime(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
  if (typeof value === "number" && value >= 0 && value < 1) {
    const minutes = Math.round(value * 24 * 60);
    return `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }
  const match = String(value).match(/(\d{1,2})[:.,](\d{2})/);
  if (!match) return null;
  return `${match[1].padStart(2, "0")}:${match[2]}`;
}

/** Nomi autista da una cella: "JAMAL ANDY" -> ["JAMAL", "ANDY"], "ALBERTO SEBON" resta uno se è un autista noto. */
export function splitDriverCell(cell: string, knownDrivers: string[] = []): string[] {
  const text = clean(cell);
  if (!text) return [];
  const norm = normText(text);
  const known = knownDrivers.map((name) => ({ name, key: normText(name) })).filter((d) => d.key);
  // Prima i nomi completi noti (es. "ALBERTO SEBON"), poi i nomi singoli.
  const found: string[] = [];
  let rest = ` ${norm} `;
  for (const driver of [...known].sort((a, b) => b.key.length - a.key.length)) {
    if (rest.includes(` ${driver.key} `)) {
      found.push(driver.name);
      rest = rest.replace(` ${driver.key} `, " ");
    }
  }
  const leftover = rest.trim().split(/[\s/,+&-]+/).filter((token) => token.length > 1);
  return [...found, ...leftover.map((token) => token.toUpperCase())];
}

/** Righe della lista di Mario da un foglio (array di righe). Trova da sola l'intestazione. */
export function parseMarioSheet(sheet: unknown[][], knownDrivers: string[] = []): MarioRow[] {
  const headerIndex = sheet.findIndex((row) => {
    const cells = (row ?? []).map((cell) => normText(clean(cell)));
    return cells.includes("autista") && cells.includes("inizio");
  });
  if (headerIndex < 0) return [];
  const header = sheet[headerIndex].map((cell) => normText(clean(cell)));
  const col = (name: string) => header.findIndex((cell) => cell === name || cell.startsWith(name));
  const idx = {
    autista: col("autista"), inizio: col("inizio"), pax: col("pax"), cliente: col("cliente"),
    da: col("da"), a: header.findIndex((cell) => cell === "a"), imbarco: col("imbarco"), serv: col("serv"), nominativo: col("nominativo"),
  };
  const rows: MarioRow[] = [];
  sheet.slice(headerIndex + 1).forEach((row, offset) => {
    const get = (i: number) => (i >= 0 ? (row ?? [])[i] : null);
    const driverRaw = clean(get(idx.autista));
    const time = toTime(get(idx.inizio));
    const cliente = clean(get(idx.cliente));
    const nominativo = clean(get(idx.nominativo));
    if (!time && !cliente && !nominativo) return;
    const paxValue = Number(get(idx.pax));
    const tutti = normText(driverRaw) === "tutti";
    rows.push({
      rowNumber: headerIndex + offset + 2,
      driverRaw,
      drivers: tutti ? [] : splitDriverCell(driverRaw, knownDrivers),
      time, servTime: toTime(get(idx.serv)), pax: Number.isFinite(paxValue) && paxValue > 0 ? Math.round(paxValue) : null,
      cliente, da: clean(get(idx.da)), a: clean(get(idx.a)), imbarco: clean(get(idx.imbarco)), serv: clean(get(idx.serv)), nominativo,
      tutti,
    });
  });
  return rows;
}

export type ComparableService = {
  id: string;
  time: string | null;
  pax: number | null;
  customer_name: string | null;
  hotel_name: string | null;
  direction: string | null;
  notes?: string | null;
};

function minutes(time: string | null): number | null {
  if (!time) return null;
  const [h, m] = time.slice(0, 5).split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

const STOP = new Set(["hotel", "terme", "grand", "albergo", "di", "da", "del", "della", "la", "il", "le", "e", "x", "pax", "sig", "sigra", "fam", "famiglia"]);

function tokens(value: string): Set<string> {
  return new Set(normText(value).split(" ").filter((t) => t.length > 2 && !STOP.has(t)));
}

function overlap(a: Set<string>, b: Set<string>): number {
  let count = 0;
  for (const token of a) if (b.has(token)) count += 1;
  return count;
}

/** Punteggio di somiglianza riga di Mario / servizio del gestionale (più alto = meglio). */
export function matchScore(row: MarioRow, service: ComparableService): number {
  const serviceMin = minutes(service.time);
  // Il servizio può avere come orario l'inizio (ritiro) o l'orario nave/treno.
  const diffs = [minutes(row.time), minutes(row.servTime)].filter((m): m is number => m != null).map((m) => Math.abs(m - (serviceMin ?? 0)));
  if (serviceMin == null || diffs.length === 0) return -Infinity;
  const diff = Math.min(...diffs);
  if (diff > 45) return -Infinity;
  let score = 30 - diff * 0.6;
  if (row.pax != null && service.pax != null) score += row.pax === service.pax ? 15 : -Math.min(15, Math.abs(row.pax - service.pax) * 3);
  const names = tokens(`${row.nominativo} ${row.cliente}`);
  score += overlap(names, tokens(`${service.customer_name ?? ""} ${service.notes ?? ""}`)) * 12;
  const places = tokens(`${row.da} ${row.a}`);
  score += overlap(places, tokens(service.hotel_name ?? "")) * 10;
  return score;
}

/** Abbinamento uno-a-uno righe/servizi, dal punteggio migliore; sotto soglia resta non abbinato. */
export function matchRows(rows: MarioRow[], services: ComparableService[], threshold = 28): Map<number, string> {
  const candidates: Array<{ row: number; service: string; score: number }> = [];
  for (const row of rows) {
    for (const service of services) {
      const score = matchScore(row, service);
      if (score >= threshold) candidates.push({ row: row.rowNumber, service: service.id, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const byRow = new Map<number, string>();
  const usedServices = new Set<string>();
  for (const candidate of candidates) {
    if (byRow.has(candidate.row) || usedServices.has(candidate.service)) continue;
    byRow.set(candidate.row, candidate.service);
    usedServices.add(candidate.service);
  }
  return byRow;
}

export const formatPassengerCoverage = ({ covered, requested }: VroomPassengerCoverage) =>
  `${covered}/${requested} coperti · ${requested - covered} da assegnare`;

export type PlanAssignment = {
  serviceId: string;
  driver: string | null;
  /** Gruppo diviso su più mezzi (solo proposta): tutti gli autisti coinvolti. */
  drivers?: string[];
  coverage?: VroomPassengerCoverage;
};

/**
 * Nomi della lista di Mario -> autisti del gestionale. Automatico se il nome
 * coincide o se è il nome di battesimo di un solo autista; gli alias salvati
 * (es. KMARIO -> MARIO) hanno la precedenza.
 */
export function autoDriverAliases(excelNames: string[], gestionaleNames: string[], saved: Record<string, string> = {}): Record<string, string | null> {
  const result: Record<string, string | null> = {};
  for (const name of excelNames) {
    const key = normText(name);
    if (saved[key]) { result[key] = saved[key]; continue; }
    const exact = gestionaleNames.find((g) => normText(g) === key);
    if (exact) { result[key] = exact; continue; }
    const byFirst = gestionaleNames.filter((g) => normText(g).split(" ")[0] === key);
    result[key] = byFirst.length === 1 ? byFirst[0] : null;
  }
  return result;
}

/** Sostituisce i nomi dell'Excel con quelli del gestionale secondo gli alias. */
/** Valore dell'abbinamento per una ditta esterna: quei servizi escono dal confronto. */
export const EXTERNAL_COMPANY = "__ditta_esterna__";

export function applyDriverAliases(rows: MarioRow[], aliases: Record<string, string | null>): MarioRow[] {
  return rows.map((row) => ({
    ...row,
    // Le ditte esterne si tolgono: una riga solo esterna resta senza autisti e non si confronta,
    // ma il suo servizio viene comunque abbinato (così non finisce tra quelli "non in lista").
    drivers: row.drivers.map((d) => aliases[normText(d)] ?? d).filter((d) => d !== EXTERNAL_COMPANY),
  }));
}

export function countExternalRows(rows: MarioRow[], aliases: Record<string, string | null>) {
  return rows.filter((row) => !row.tutti && row.drivers.length > 0 &&
    row.drivers.every((d) => aliases[normText(d)] === EXTERNAL_COMPANY)).length;
}

export type ComparisonLine = {
  row: MarioRow;
  serviceId: string | null;
  planDriver: string | null;
  equivalentDriver: string | null;
  sameDriver: boolean;
  sameGiro: boolean;
  partialCoverage?: VroomPassengerCoverage;
};

export type ComparisonResult = {
  lines: ComparisonLine[];
  comparable: number;
  sameDriver: number;
  sameGiro: number;
  pairsMario: number;
  pairsFound: number;
  unmatchedRows: MarioRow[];
  excludedTutti: number;
  giroMap: Array<{ mario: string; plan: string; shared: number }>;
};

/**
 * Confronto su righe abbinate con un solo autista di Mario (le righe con più
 * autisti, es. "JAMAL ANDY", contano come "stesso autista" se il piano ne ha
 * scelto uno dei due, ma non entrano nel calcolo dei giri).
 */
export function compareWithMario(rows: MarioRow[], matches: Map<number, string>, plan: PlanAssignment[]): ComparisonResult {
  const partialByService = new Map(plan.flatMap(({ serviceId, coverage }) =>
    coverage && coverage.covered < coverage.requested ? [[serviceId, coverage] as const] : [],
  ));
  const planByService = new Map(plan.map((p) => [p.serviceId, p.driver && !partialByService.has(p.serviceId) ? normText(p.driver) : null]));
  const planSets = new Map(plan.map((p) => [p.serviceId, (p.drivers?.length ? p.drivers : p.driver ? [p.driver] : []).map(normText)]));
  const planName = new Map(plan.flatMap((p) => (p.drivers?.length ? p.drivers : p.driver ? [p.driver] : [])).map((name) => [normText(name), name]));
  const sameName = (a: string, b: string) => a === b || a.split(" ")[0] === b.split(" ")[0];
  const excludedTutti = rows.filter((row) => row.tutti).length;
  const relevant = rows.filter((row) => !row.tutti && row.drivers.length > 0);
  const unmatchedRows = relevant.filter((row) => !matches.has(row.rowNumber));
  const matched = relevant.filter((row) => matches.has(row.rowNumber));

  // Abbinamento giri: autista di Mario -> autista del piano con più servizi in comune.
  const overlapCount = new Map<string, Map<string, number>>();
  for (const row of matched) {
    if (row.drivers.length !== 1) continue;
    const planDriver = planByService.get(matches.get(row.rowNumber)!);
    if (!planDriver) continue;
    const mario = normText(row.drivers[0]);
    const inner = overlapCount.get(mario) ?? new Map<string, number>();
    inner.set(planDriver, (inner.get(planDriver) ?? 0) + 1);
    overlapCount.set(mario, inner);
  }
  const pairsList: Array<{ mario: string; plan: string; shared: number }> = [];
  for (const [mario, inner] of overlapCount) for (const [planDriver, shared] of inner) pairsList.push({ mario, plan: planDriver, shared });
  pairsList.sort((a, b) => b.shared - a.shared);
  const giro = new Map<string, string>();
  const takenPlan = new Set<string>();
  const giroMap: ComparisonResult["giroMap"] = [];
  for (const pair of pairsList) {
    if (giro.has(pair.mario) || takenPlan.has(pair.plan)) continue;
    giro.set(pair.mario, pair.plan);
    takenPlan.add(pair.plan);
    giroMap.push({ mario: pair.mario.toUpperCase(), plan: planName.get(pair.plan) ?? pair.plan, shared: pair.shared });
  }

  const lines: ComparisonLine[] = relevant.map((row) => {
    const serviceId = matches.get(row.rowNumber) ?? null;
    const planDrivers = serviceId ? planSets.get(serviceId) ?? [] : [];
    const partialCoverage = serviceId ? partialByService.get(serviceId) : undefined;
    const marioKeys = row.drivers.map(normText);
    const equivalent = row.drivers.length === 1 ? giro.get(marioKeys[0]) ?? null : null;
    // Gruppi divisi (Mario e/o piano su più autisti): stesso giro se almeno metà degli
    // autisti di Mario hanno il loro "equivalente" tra quelli del piano.
    const equivalents = marioKeys.map((key) => giro.get(key)).filter((value): value is string => Boolean(value));
    const sameGiro = row.drivers.length === 1
      ? Boolean(equivalent && planDrivers.includes(equivalent))
      : equivalents.filter((value) => planDrivers.includes(value)).length >= Math.ceil(marioKeys.length / 2);
    return {
      row, serviceId,
      planDriver: planDrivers.length ? planDrivers.map((key) => planName.get(key) ?? key).join(" + ") : null,
      equivalentDriver: equivalent ? planName.get(equivalent) ?? equivalent : null,
      sameDriver: !partialCoverage && planDrivers.some((planKey) => marioKeys.some((key) => sameName(key, planKey))),
      sameGiro: !partialCoverage && planDrivers.length > 0 && sameGiro,
      ...(partialCoverage ? { partialCoverage } : {}),
    };
  });

  // Coppie: servizi che Mario dà allo stesso autista (singolo) e che il piano tiene insieme.
  const single = matched.filter((row) => row.drivers.length === 1);
  let pairsMario = 0;
  let pairsFound = 0;
  for (let i = 0; i < single.length; i += 1) {
    for (let j = i + 1; j < single.length; j += 1) {
      if (normText(single[i].drivers[0]) !== normText(single[j].drivers[0])) continue;
      pairsMario += 1;
      const a = planByService.get(matches.get(single[i].rowNumber)!);
      const b = planByService.get(matches.get(single[j].rowNumber)!);
      if (a && a === b) pairsFound += 1;
    }
  }

  const comparable = lines.filter((line) => line.serviceId).length;
  return {
    lines, comparable,
    sameDriver: lines.filter((line) => line.sameDriver).length,
    sameGiro: lines.filter((line) => line.sameGiro).length,
    pairsMario, pairsFound, unmatchedRows, excludedTutti, giroMap,
  };
}
