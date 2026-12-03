#!/usr/bin/env node
/**
 * Applica una migrazione SQL al database Supabase di produzione tramite la
 * Management API (POST /v1/projects/{ref}/database/query).
 * Usato SOLO dal workflow manuale .github/workflows/apply-migration.yml.
 *
 * Modalità:
 *   apply <file>   esegue il file in una transazione e lo registra in
 *                  ops.applied_migrations; rifiuta file già registrati
 *   baseline       registra come "già applicate" tutte le migrazioni presenti
 *                  in supabase/migrations senza eseguirle (primo avvio: finora
 *                  erano applicate a mano dal SQL Editor)
 *   status         elenca le migrazioni presenti nel repo e non registrate
 *
 * File ammessi: supabase/migrations/*.sql e supabase/ops/*.sql.
 * Env: SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_ID, GITHUB_ACTOR (facoltativo).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const token = process.env.SUPABASE_ACCESS_TOKEN;
const projectId = process.env.SUPABASE_PROJECT_ID;
const actor = process.env.GITHUB_ACTOR || "manual";
const [mode, fileArg] = process.argv.slice(2);

if (!token || !projectId) {
  console.error("SUPABASE_ACCESS_TOKEN e SUPABASE_PROJECT_ID sono obbligatori.");
  process.exit(1);
}

const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

async function query(sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${projectId}/database/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: sql, read_only: false }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 2000)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// Schema separato: i tipi TypeScript sono generati solo da "public".
const REGISTRY = `
create schema if not exists ops;
revoke all on schema ops from public, anon, authenticated;
create table if not exists ops.applied_migrations (
  filename text primary key,
  sha256 text,
  applied_at timestamptz not null default now(),
  applied_by text,
  mode text not null check (mode in ('apply', 'baseline'))
);
alter table ops.applied_migrations enable row level security;
revoke all on ops.applied_migrations from public, anon, authenticated;
`;

function migrationFiles() {
  return readdirSync(resolve("supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
}

async function registered() {
  const rows = await query("select filename from ops.applied_migrations");
  return new Set((Array.isArray(rows) ? rows : []).map((r) => r.filename));
}

async function main() {
  await query(REGISTRY);

  if (mode === "baseline") {
    const files = migrationFiles();
    const values = files.map((f) => `(${literal(f)}, ${literal(actor)}, 'baseline')`).join(",\n");
    await query(`insert into ops.applied_migrations (filename, applied_by, mode) values ${values} on conflict (filename) do nothing;`);
    console.log(`Baseline: ${files.length} migrazioni registrate come già applicate (nessuna eseguita).`);
    return;
  }

  if (mode === "status") {
    const done = await registered();
    const pending = migrationFiles().filter((f) => !done.has(f));
    console.log(pending.length ? `Non registrate:\n${pending.join("\n")}` : "Tutte le migrazioni del repo risultano registrate.");
    return;
  }

  if (mode !== "apply" || !fileArg) {
    console.error("Uso: apply-migration.mjs apply <supabase/migrations/x.sql|supabase/ops/x.sql> | baseline | status");
    process.exit(1);
  }

  const path = fileArg.replace(/^\.\//, "");
  if (!/^supabase\/(migrations|ops)\/[A-Za-z0-9_.-]+\.sql$/.test(path)) {
    console.error(`File non ammesso: ${path}`);
    process.exit(1);
  }
  const sql = readFileSync(resolve(path), "utf8");
  const name = basename(path);
  const key = path.startsWith("supabase/ops/") ? `ops/${name}` : name;
  if ((await registered()).has(key)) {
    console.error(`${key} risulta già applicata: niente da fare.`);
    process.exit(1);
  }
  if (/\bconcurrently\b/i.test(sql)) {
    console.error("La migrazione usa CONCURRENTLY, che non può girare in una transazione: va applicata a mano.");
    process.exit(1);
  }

  const sha = createHash("sha256").update(sql).digest("hex");
  // Tutto o niente: la migrazione e la registrazione nella stessa transazione.
  const result = await query(`begin;
${sql}
;
insert into ops.applied_migrations (filename, sha256, applied_by, mode) values (${literal(key)}, ${literal(sha)}, ${literal(actor)}, 'apply');
commit;`);
  console.log(`Applicata: ${key} (sha256 ${sha.slice(0, 12)}…)`);
  if (Array.isArray(result) && result.length) console.log(JSON.stringify(result).slice(0, 2000));
}

main().catch((err) => {
  console.error(`ERRORE: ${err.message}`);
  process.exit(1);
});
