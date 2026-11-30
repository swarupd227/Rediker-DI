// A figure must not depend on how it is sliced: for every additive metric, the breakdown by each
// dimension adds up to the total. Runs against the local warehouse. Run: npm run eval:consistency
import { SemanticService } from '@rdi/semantic';
import { readerPool } from '@rdi/warehouse';

/** Counts that rightly don't add up: one student, course or teacher can fall in several groups. */
const OVERLAPS: Record<string, string[]> = {
  incidents: ['infraction'],
  students_with_incidents: ['infraction', 'month'],
  courses_offered: ['department'],
  teachers: ['department'],
};

const pool = readerPool();
const svc = await SemanticService.create(pool, 'murthys_academy');
const ctx = { canViewSql: false };
let checked = 0;
const wrong: string[] = [];
for (const m of Object.values(svc.model.metrics)) {
  if (m.type !== 'simple') continue;
  for (const year of svc.dimensionValues.school_year ?? []) {
    const filters = [{ dimension: 'school_year', op: 'in' as const, values: [year] }];
    const total = (await svc.query({ metrics: [m.name], filters }, ctx)).rows[0]?.[m.name] ?? null;
    for (const d of m.dimensionsAllowed) {
      if (d === 'school_year' || OVERLAPS[m.name]?.includes(d)) continue;
      const r = await svc.query({ metrics: [m.name], dimensions: [d], filters, limit: 500 }, ctx);
      if (r.truncated) continue;
      const parts = r.rows.map((x) => x[m.name]).filter((v): v is number => typeof v === 'number');
      const sum = parts.length ? parts.reduce((a, b) => a + b, 0) : null;
      checked++;
      if (Math.abs(Number(sum ?? 0) - Number(total ?? 0)) > 0.001) wrong.push(`${m.name} ${year} by ${d}: parts ${sum} ≠ total ${total}`);
    }
  }
}
console.log(`${checked - wrong.length}/${checked} breakdowns add up`);
if (wrong.length) console.log(wrong.join('\n'));
await pool.end();
process.exit(wrong.length ? 1 : 0);
