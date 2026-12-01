// "Who are they?": the students a counting metric counts, under the same year, filters and purview.
// Only metrics with a students_where condition can list students. Names are returned with an opaque
// enrolment id for Student 360; nothing else about the student leaves this function.
import type { Pool } from 'mysql2/promise';
import { canonicalValue, setting, type CompileEnv } from './compile.ts';
import { SemanticError, type QueryContext } from './request.ts';

export interface StudentRow {
  enrollmentId: number;
  name: string;
  gradeLevel: string;
  homeroom: string;
  absencePct: number | null;
  /** Null in a year whose attendance wasn't taken. */
  absenceDays: number | null;
  incidents: number;
}

export interface StudentList {
  metric: string;
  label: string;
  year: string;
  total: number;
  students: StudentRow[];
  filtersApplied: string[];
}

export async function listStudents(pool: Pool, env: CompileEnv, req: { metric: string; filters?: { dimension: string; values: string[] }[]; limit?: number }, ctx: QueryContext): Promise<StudentList> {
  const m = env.model.metrics[req.metric];
  if (!m) throw new SemanticError('UNKNOWN_METRIC', `There is no metric called "${req.metric}".`);
  if (!m.studentsWhere) throw new SemanticError('NO_SOURCE', `${m.label} is not counted in students, so there is no list of students behind it.`);
  const source = env.model.sources.student_year!;
  const where = [setting(m.studentsWhere, env.model)];
  const params: (string | number)[] = [];
  const applied: string[] = [];
  let year = env.currentYear;
  for (const f of req.filters ?? []) {
    const dim = env.model.dimensions[f.dimension];
    const expr = dim?.exprs.student_year;
    if (!dim || !expr) throw new SemanticError('UNKNOWN_DIMENSION', `Students cannot be listed by ${f.dimension}.`);
    const values = f.values.map((v) => {
      const hit = canonicalValue(f.dimension, v, env.dimensionValues[f.dimension] ?? []);
      if (!hit) throw new SemanticError('UNKNOWN_FILTER_VALUE', `"${v}" is not a ${dim.label.toLowerCase()}.`);
      return hit;
    });
    if (f.dimension === 'school_year') {
      year = values[0]!;
      continue;
    }
    where.push(`${expr} IN (${values.map(() => '?').join(', ')})`);
    params.push(...values);
    applied.push(`${dim.label} is ${values.join(', ')}`);
  }
  where.unshift(`${source.year_column} = ?`);
  params.unshift(year);
  if (ctx.purviewGrades) {
    if (!ctx.purviewGrades.length) throw new SemanticError('NO_ACCESS', 'Your access does not include any grade level.');
    where.push(`${source.purview_column} IN (${ctx.purviewGrades.map(() => '?').join(', ')})`);
    params.push(...ctx.purviewGrades);
    applied.push(`Limited to your grades: ${ctx.purviewGrades.join(', ')}`);
  }
  const from = [`FROM ${source.table} AS ${source.alias}`, ...source.joins, `WHERE ${where.join(' AND ')}`].join('\n');
  const limit = Math.min(Math.max(req.limit ?? 50, 1), 200);
  const [[count]] = (await pool.query(`SELECT COUNT(*) AS n ${from}`, params)) as unknown as [[{ n: number }]];
  const [rows] = (await pool.query(
    `SELECT e.enrollment_id, e.student_name, e.grade_level, e.homeroom, a.absence_pct, a.absence_days, COALESCE(b.incidents, 0) AS incidents ${from}
     ORDER BY COALESCE(a.absence_pct, 0) DESC, COALESCE(b.incidents, 0) DESC, e.last_name, e.first_name LIMIT ${limit}`,
    params,
  )) as unknown as [{ enrollment_id: number; student_name: string; grade_level: string; homeroom: string; absence_pct: number | null; absence_days: number | null; incidents: number }[]];
  return {
    metric: m.name,
    label: m.label,
    year,
    total: Number(count.n),
    students: rows.map((r) => ({ enrollmentId: r.enrollment_id, name: r.student_name, gradeLevel: r.grade_level, homeroom: r.homeroom, absencePct: r.absence_pct === null ? null : Number(r.absence_pct), absenceDays: r.absence_days === null ? null : Number(r.absence_days), incidents: Number(r.incidents) })),
    filtersApplied: [`School year: ${year}`, ...applied],
  };
}
