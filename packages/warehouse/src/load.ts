// Builds the warehouse from a snapshot (.snapshot/*.csv, written by extract/extract-rediker.ps1):
// loads every k12_* table into a staging schema, computes the k12f_* facts, checks them, and only
// then swaps them into place, so a failed or broken build leaves the one in use untouched. Also
// (re)creates the read-only account the app uses. Run: npm run db:load [-- --allow-shrink]
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from './csv.ts';
import { buildProblems, REQUIRED } from './checks.ts';
import { APP_DDL, APP_SCHEMA, APP_USER, appPassword } from './appdb.ts';
import { createPool, READER, readerPassword, rootUrl, WAREHOUSE, type Pool } from './db.ts';

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = resolve(process.env.RDI_SNAPSHOT_DIR ?? join(here, '..', '..', '..', '.snapshot'));

/** Snapshot file -> warehouse table, in load order. */
const TABLES = ['school', 'year', 'term', 'grade_level', 'enrollment', 'staff', 'course', 'section', 'roster', 'school_day', 'attendance_code', 'daily_attendance', 'incident', 'infraction', 'incident_action', 'action', 'contact', 'student_contact', 'mark', 'source_count'] as const;
const FILE: Record<string, string> = { source_count: 'source_counts' };

const STAGING = `${WAREHOUSE}_staging`;
const RETIRED = `${WAREHOUSE}_retired`;

export async function load(snapshot = SNAPSHOT, allowShrink = false) {
  const manifestPath = join(snapshot, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error(`No snapshot at ${snapshot}. Run the extract first (npm run db:extract).`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')) as { source: { server: string; database: string }; extractedAt: string; tables: Record<string, { rows: number }> };

  const root = createPool(rootUrl(), { connectionLimit: 1 });
  const started = Date.now();
  try {
    await root.query(`DROP DATABASE IF EXISTS \`${STAGING}\``);
    await root.query(`CREATE DATABASE \`${STAGING}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    await root.query(`USE \`${STAGING}\``);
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
    const [facts] = (await root.query("SELECT table_name AS t, table_rows AS n FROM information_schema.tables WHERE table_schema = ? AND table_name LIKE 'k12f\\_%' ORDER BY table_name", [STAGING])) as unknown as [{ t: string; n: number }[]];
    for (const f of facts) console.log(`${f.t.padEnd(24)} ~${f.n}`);

    // Checks before the new build replaces the one in use.
    const checked: Record<string, number> = { ...counts };
    for (const t of REQUIRED.filter((t) => t.startsWith('k12f_'))) {
      const [[row]] = (await root.query(`SELECT COUNT(*) AS n FROM ${t}`)) as unknown as [[{ n: number }]];
      checked[t] = Number(row.n);
    }
    const [[orphans]] = (await root.query('SELECT COUNT(*) AS n FROM k12_enrollment e LEFT JOIN k12_year y ON y.year_id = e.year_id WHERE y.year_id IS NULL')) as unknown as [[{ n: number }]];
    const [sourceRows] = (await root.query('SELECT measure, value FROM k12_source_count')) as unknown as [{ measure: string; value: number }[]];
    const source = Object.fromEntries(sourceRows.map((r) => [r.measure, Number(r.value)]));
    const [[distinct]] = (await root.query('SELECT COUNT(DISTINCT incident_id) AS n FROM k12_incident')) as unknown as [[{ n: number }]];
    const problems = buildProblems({ counts: checked, previous: await previousCounts(root), orphanEnrollments: Number(orphans.n), source, incidents: Number(distinct.n) }, allowShrink);
    if (problems.length) throw new Error(`The new build failed its checks, so the one in use is unchanged: ${problems.join('; ')}`);

    // As-of: the latest date the data describes (attendance or incidents), not the day it was loaded.
    const [[asOf]] = (await root.query('SELECT GREATEST(COALESCE((SELECT MAX(day_date) FROM k12_daily_attendance), DATE("1900-01-01")), COALESCE((SELECT MAX(incident_date) FROM k12_incident), DATE("1900-01-01"))) AS d')) as unknown as [[{ d: string }]];
    const buildId = `B-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
    await root.query('INSERT INTO meta_build VALUES (?, ?, ?, NOW(), ?, ?, ?, ?)', [buildId, 'completed', asOf.d.slice(0, 10), manifest.source.server, manifest.source.database, manifest.extractedAt, JSON.stringify({ counts: checked, checks: 'passed', ms: Date.now() - started })]);
    await publish(root);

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

/** Row counts of the build in use, if there is one. */
async function previousCounts(root: Pool): Promise<Record<string, number> | undefined> {
  try {
    const [rows] = (await root.query(`SELECT * FROM \`${WAREHOUSE}\`.meta_build WHERE state = 'completed'`)) as unknown as [Record<string, unknown>[]];
    for (const value of Object.values(rows.at(-1) ?? {})) {
      const o = typeof value === 'string' && value.startsWith('{') ? JSON.parse(value) : value;
      if (o && typeof o === 'object' && 'counts' in o) return (o as { counts: Record<string, number> }).counts;
    }
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code !== 'ER_BAD_DB_ERROR' && code !== 'ER_NO_SUCH_TABLE') throw e;
  }
  return undefined;
}

/** Moves every staged table into the warehouse in one atomic rename. */
async function publish(root: Pool) {
  const tables = async (db: string) => {
    const [rows] = (await root.query('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ?', [db])) as unknown as [{ t: string }[]];
    return rows.map((r) => r.t);
  };
  await root.query(`CREATE DATABASE IF NOT EXISTS \`${WAREHOUSE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  await root.query(`DROP DATABASE IF EXISTS \`${RETIRED}\``);
  await root.query(`CREATE DATABASE \`${RETIRED}\``);
  const moves = [
    ...(await tables(WAREHOUSE)).map((t) => `\`${WAREHOUSE}\`.\`${t}\` TO \`${RETIRED}\`.\`${t}\``),
    ...(await tables(STAGING)).map((t) => `\`${STAGING}\`.\`${t}\` TO \`${WAREHOUSE}\`.\`${t}\``),
  ];
  await root.query(`RENAME TABLE ${moves.join(', ')}`);
  await root.query(`DROP DATABASE \`${RETIRED}\``);
  await root.query(`DROP DATABASE \`${STAGING}\``);
  await root.query(`USE \`${WAREHOUSE}\``);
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
    : () => load(SNAPSHOT, process.argv.includes('--allow-shrink'));
  run().catch((err: unknown) => {
    // The failing statement can be megabytes of values: the message and the statement's start are enough.
    const e = err as { message?: string; sql?: string };
    console.error(e.message ?? err, e.sql ? `\n  in: ${e.sql.slice(0, 300)}` : '');
    process.exit(1);
  });
}
