// Builds the warehouse from a snapshot (.snapshot/*.csv, written by extract/extract-rediker.ps1):
// recreates the schema, loads every k12_* table, computes the k12f_* facts, records the build, and
// (re)creates the read-only account the app uses. Run: npm run db:load
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from './csv.ts';
import { APP_DDL, APP_SCHEMA, APP_USER, appPassword } from './appdb.ts';
import { createPool, READER, readerPassword, rootUrl, WAREHOUSE, type Pool } from './db.ts';

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = resolve(process.env.RDI_SNAPSHOT_DIR ?? join(here, '..', '..', '..', '.snapshot'));

/** Snapshot file -> warehouse table, in load order. */
const TABLES = ['school', 'year', 'term', 'grade_level', 'enrollment', 'staff', 'course', 'section', 'roster', 'school_day', 'attendance_code', 'daily_attendance', 'incident', 'infraction', 'incident_action', 'action', 'contact', 'student_contact', 'mark', 'source_count'] as const;
const FILE: Record<string, string> = { source_count: 'source_counts' };

export async function load(snapshot = SNAPSHOT) {
  const manifestPath = join(snapshot, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`No snapshot at ${snapshot}. Run the extract first (npm run db:extract).`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')) as { source: { server: string; database: string }; extractedAt: string; tables: Record<string, { rows: number }> };

  const root = createPool(rootUrl(), { connectionLimit: 1 });
  const started = Date.now();
  try {
    await root.query(`DROP DATABASE IF EXISTS \`${WAREHOUSE}\``);
    await root.query(`CREATE DATABASE \`${WAREHOUSE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    await root.query(`USE \`${WAREHOUSE}\``);
    const ddl = readFileSync(join(here, 'schema.sql'), 'utf8');
    // Statements end with ";;" (a plain ";" can appear inside a statement's comments).
    const statements = ddl
      .split(/;;[ \t]*(?:\r?\n|$)/)
      .map((s) => s.replace(/^(\s*--[^\n]*\n)+/, '').trim())
      .filter(Boolean);
    // Base tables first; facts (CREATE TABLE ... AS / ALTER) after the load.
    const isFact = (s: string) => /CREATE TABLE k12f_|ALTER TABLE k12f_/.test(s);
    for (const s of statements.filter((s) => !isFact(s))) await root.query(s);

    const counts: Record<string, number> = {};
    for (const t of TABLES) {
      const file = join(snapshot, `${FILE[t] ?? t}.csv`);
      const { header, rows } = parseCsv(readFileSync(file, 'utf8'));
      const table = t === 'source_count' ? 'k12_source_count' : `k12_${t}`;
      const cols = header.map((h) => `\`${h}\``).join(', ');
      for (let i = 0; i < rows.length; i += 2000) {
        const chunk = rows.slice(i, i + 2000);
        await root.query(`INSERT INTO ${table} (${cols}) VALUES ?`, [chunk]);
      }
      counts[t] = rows.length;
      const expected = manifest.tables[FILE[t] ?? t]?.rows;
      if (expected !== undefined && expected !== rows.length) throw new Error(`${t}: the extract wrote ${expected} rows but ${rows.length} were read`);
      console.log(`${table.padEnd(24)} ${String(rows.length).padStart(8)}`);
    }

    for (const s of statements.filter(isFact)) await root.query(s);
    const [facts] = (await root.query("SELECT table_name AS t, table_rows AS n FROM information_schema.tables WHERE table_schema = ? AND table_name LIKE 'k12f\\_%' ORDER BY table_name", [WAREHOUSE])) as unknown as [{ t: string; n: number }[]];
    for (const f of facts) console.log(`${f.t.padEnd(24)} ~${f.n}`);

    // As-of: the latest date the data describes (attendance or incidents), not the day it was loaded.
    const [[asOf]] = (await root.query('SELECT GREATEST(COALESCE((SELECT MAX(day_date) FROM k12_daily_attendance), DATE("1900-01-01")), COALESCE((SELECT MAX(incident_date) FROM k12_incident), DATE("1900-01-01"))) AS d')) as unknown as [[{ d: string }]];
    const buildId = `B-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
    await root.query('INSERT INTO meta_build VALUES (?, ?, ?, NOW(), ?, ?, ?, ?)', [buildId, 'completed', asOf.d.slice(0, 10), manifest.source.server, manifest.source.database, manifest.extractedAt, JSON.stringify({ counts, ms: Date.now() - started })]);

    // The app's account reads the warehouse and nothing else.
    await root.query(`CREATE USER IF NOT EXISTS '${READER}'@'%' IDENTIFIED BY ?`, [readerPassword()]);
    await root.query(`ALTER USER '${READER}'@'%' IDENTIFIED BY ?`, [readerPassword()]);
    await root.query(`GRANT SELECT ON \`${WAREHOUSE}\`.* TO '${READER}'@'%'`);
    await ensureAppSchema(root);
    console.log(`build ${buildId} completed, as of ${asOf.d.slice(0, 10)}, in ${Math.round((Date.now() - started) / 1000)} s`);
    return buildId;
  } finally {
    await root.end();
  }
}

/**
 * The app's own schema (settings, conversations) and its account, which can write there and nowhere
 * else. Created if missing and never dropped: a warehouse rebuild keeps the saved AI key and the tasks.
 */
export async function ensureAppSchema(root: Pool) {
  await root.query(`CREATE DATABASE IF NOT EXISTS \`${APP_SCHEMA}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  for (const ddl of APP_DDL) await root.query(ddl.replace('CREATE TABLE IF NOT EXISTS ', `CREATE TABLE IF NOT EXISTS \`${APP_SCHEMA}\`.`));
  await root.query(`CREATE USER IF NOT EXISTS '${APP_USER}'@'%' IDENTIFIED BY ?`, [appPassword()]);
  await root.query(`ALTER USER '${APP_USER}'@'%' IDENTIFIED BY ?`, [appPassword()]);
  await root.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON \`${APP_SCHEMA}\`.* TO '${APP_USER}'@'%'`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // --app-only: create the app schema and its account without rebuilding the warehouse.
  const run = process.argv.includes('--app-only')
    ? async () => {
        const root = createPool(rootUrl(), { connectionLimit: 1 });
        try {
          await ensureAppSchema(root);
          console.log(`app schema ${APP_SCHEMA} ready`);
        } finally {
          await root.end();
        }
      }
    : load;
  run().catch((err: unknown) => {
    // The failing statement can be megabytes of values: the message and the statement's start are enough.
    const e = err as { message?: string; sql?: string };
    console.error(e.message ?? err, e.sql ? `\n  in: ${e.sql.slice(0, 300)}` : '');
    process.exit(1);
  });
}
