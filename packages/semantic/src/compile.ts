// Semantic query compiler. Produces identical SQL for identical requests and model versions, and every
// value is a bind parameter. Time is the school year: a request that neither filters nor groups by
// school_year reads the current year only, so "how many students" never counts a child five times.
import type { Metric, SemanticModel, Source } from './model.ts';
import { SemanticError, type QueryContext, type SemanticQueryRequest } from './request.ts';

export interface CompiledPart {
  source: string;
  sql: string;
  params: (string | number)[];
  measures: string[];
  dimensions: string[];
}

export interface CompiledQuery {
  request: SemanticQueryRequest;
  metrics: Metric[];
  parts: CompiledPart[];
  /** The school years the answer covers, for the "filters applied" line and the narrative. */
  years: string[];
  /** Plain-English filters for the answer's "filters applied" line. */
  filtersApplied: string[];
  lineage: { metric: string; measures: string[]; tables: string[] }[];
}

export interface CompileEnv {
  model: SemanticModel;
  /** Canonical values per dimension, for matching free-text filter values. */
  dimensionValues: Record<string, string[]>;
  /** The current school year's name, e.g. "2026-27". */
  currentYear: string;
}

function closest(value: string, options: string[]): string[] {
  const v = value.toLowerCase();
  return options.filter((o) => o.toLowerCase().includes(v) || v.includes(o.toLowerCase())).slice(0, 3);
}

export function setting(sql: string, model: SemanticModel) {
  return sql.replace(/\{\{\s*setting\.([a-z_]+)\s*\}\}/g, (_, k: string) => {
    const v = model.settings[k];
    if (v === undefined || !Number.isInteger(v)) throw new Error(`Unknown setting ${k}`);
    return String(v);
  });
}

/** "grade 7", "7th grade", "Grade 07" all name the grade level "7". */
export function canonicalValue(dimension: string, v: string, options: string[]): string | undefined {
  const t = v.trim().toLowerCase();
  const exact = options.find((o) => o.toLowerCase() === t);
  if (exact) return exact;
  if (dimension === 'grade_level') {
    const n = /^(?:grade\s*)?0*(\d{1,2})(?:st|nd|rd|th)?(?:\s*grade)?$/.exec(t)?.[1];
    if (n) return options.find((o) => o === n);
    if (/^k(indergarten)?$/.test(t)) return options.find((o) => /^k/i.test(o));
  }
  if (dimension === 'school_year') {
    // "2024-2025", "2024/25", "24-25" are 2024-25.
    const m = /^(?:20)?(\d{2})\s*[-/]\s*(?:20)?(\d{2})$/.exec(t);
    if (m) return options.find((o) => o === `20${m[1]}-${m[2]}`);
  }
  return undefined;
}

export function compile(request: SemanticQueryRequest, ctx: QueryContext, env: CompileEnv): CompiledQuery {
  const { model } = env;
  const metrics = request.metrics.map((m) => {
    const metric = model.metrics[m];
    if (!metric) throw new SemanticError('UNKNOWN_METRIC', `There is no metric called "${m}".`, Object.keys(model.metrics).filter((k) => k.includes(m.split('_')[0] ?? m)).slice(0, 3));
    return metric;
  });
  for (const d of request.dimensions) {
    if (!model.dimensions[d]) throw new SemanticError('UNKNOWN_DIMENSION', `There is no dimension called "${d}".`, Object.keys(model.dimensions));
    for (const m of metrics) {
      if (!m.dimensionsAllowed.includes(d)) throw new SemanticError('DIMENSION_NOT_ALLOWED', `${m.label} cannot be broken down by ${model.dimensions[d]!.label.toLowerCase()}.`, m.dimensionsAllowed.map((x) => model.dimensions[x]!.label));
    }
  }

  const filters = request.filters.map((f) => {
    const dim = model.dimensions[f.dimension];
    if (!dim) throw new SemanticError('UNKNOWN_DIMENSION', `There is no dimension called "${f.dimension}".`, Object.keys(model.dimensions));
    for (const m of metrics) if (!m.dimensionsAllowed.includes(f.dimension)) throw new SemanticError('DIMENSION_NOT_ALLOWED', `${m.label} cannot be filtered by ${dim.label.toLowerCase()}.`);
    const options = env.dimensionValues[f.dimension] ?? [];
    const values = f.values.map((v) => {
      const hit = canonicalValue(f.dimension, v, options);
      if (!hit) throw new SemanticError('UNKNOWN_FILTER_VALUE', `"${v}" is not a ${dim.label.toLowerCase()}.`, closest(v, options).length ? closest(v, options) : options.slice(0, 8));
      return hit;
    });
    return { ...f, values };
  });

  // The current school year unless the request names years or compares them. A metric the current year
  // cannot have yet (re-enrolment needs the following year) defaults to the year before.
  const yearFilter = filters.find((f) => f.dimension === 'school_year');
  const byYear = request.dimensions.includes('school_year');
  const allYears = env.dimensionValues.school_year ?? [];
  const previousYear = allYears[allYears.indexOf(env.currentYear) - 1];
  const defaultYear = metrics.every((m) => m.defaultYear === 'previous') && previousYear ? previousYear : env.currentYear;
  if (!yearFilter && !byYear) filters.push({ dimension: 'school_year', op: 'in', values: [defaultYear] });
  const applied = filters.find((f) => f.dimension === 'school_year');
  const years = !applied ? allYears : applied.op === 'in' ? applied.values : allYears.filter((y) => !applied.values.includes(y));

  // Purview: the grade levels a user may see, applied to every part with students in it.
  if (ctx.purviewGrades) {
    if (!ctx.purviewGrades.length) throw new SemanticError('NO_ACCESS', 'Your access does not include any grade level.');
    const outside = filters.filter((f) => f.dimension === 'grade_level' && f.op === 'in').flatMap((f) => f.values.filter((v) => !ctx.purviewGrades!.includes(v)));
    if (outside.length) throw new SemanticError('NO_ACCESS', `Grade ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside the grades you can see.`);
  }

  const groups = new Map<string, { source: Source; measures: string[] }>();
  const lineage: CompiledQuery['lineage'] = [];
  for (const m of metrics) {
    const tables = new Set<string>();
    for (const measureName of m.measures) {
      const measure = model.measures[measureName]!;
      const source = Object.values(model.sources).find((s) => measure.exprs[s.name] && request.dimensions.every((d) => model.dimensions[d]!.exprs[s.name]) && filters.every((f) => model.dimensions[f.dimension]!.exprs[s.name]));
      if (!source) throw new SemanticError('NO_SOURCE', `${m.label} cannot be combined with those breakdowns and filters.`, m.dimensionsAllowed.map((x) => model.dimensions[x]!.label));
      if (ctx.purviewGrades && !source.purview_column) {
        // A source without students (sections) carries no grade, so a limited purview cannot see it whole.
        throw new SemanticError('NO_ACCESS', `${m.label} covers the whole school, outside the grades you can see.`);
      }
      source.lineage.forEach((t) => tables.add(t));
      const g = groups.get(source.name) ?? { source, measures: [] };
      if (!g.measures.includes(measureName)) g.measures.push(measureName);
      groups.set(source.name, g);
    }
    // In the model's order of importance: the first tables are the ones an answer cites.
    lineage.push({ metric: m.name, measures: m.measures, tables: [...tables] });
  }

  const parts: CompiledPart[] = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, g]) => compilePart(g.source, g.measures, request.dimensions, filters, ctx.purviewGrades ?? null, env));

  const filtersApplied = [
    ...filters.map((f) =>
      f.dimension === 'school_year' && !yearFilter
        ? `School year: ${f.values.join(', ')} (${f.values[0] === env.currentYear ? 'the current year' : 'the latest complete year for this measure'})`
        : `${model.dimensions[f.dimension]!.label} ${f.op === 'in' ? 'is' : 'is not'} ${f.values.join(', ')}`,
    ),
    ...(ctx.purviewGrades ? [`Limited to your grades: ${ctx.purviewGrades.join(', ')}`] : []),
  ];
  return { request, metrics, parts, years, filtersApplied, lineage };
}

function compilePart(source: Source, measures: string[], dimensions: string[], filters: { dimension: string; op: 'in' | 'not_in'; values: string[] }[], purviewGrades: string[] | null, env: CompileEnv): CompiledPart {
  const { model } = env;
  const params: (string | number)[] = [];
  const select: string[] = [];
  const groupBy: string[] = [];
  dimensions.forEach((d, i) => {
    select.push(`${model.dimensions[d]!.exprs[source.name]!} AS d${i}`);
    groupBy.push(`d${i}`);
  });
  const where = source.filters.map((f) => setting(f, model));
  if (purviewGrades && source.purview_column) {
    where.push(`${source.purview_column} IN (${purviewGrades.map(() => '?').join(', ')})`);
    params.push(...purviewGrades);
  }
  for (const f of filters) {
    where.push(`${model.dimensions[f.dimension]!.exprs[source.name]} ${f.op === 'in' ? 'IN' : 'NOT IN'} (${f.values.map(() => '?').join(', ')})`);
    params.push(...f.values);
  }
  for (const m of measures) select.push(`${setting(model.measures[m]!.exprs[source.name]!, model)} AS m_${m}`);
  const sql = [
    `SELECT ${select.join(', ')}`,
    `FROM ${source.table} AS ${source.alias}`,
    ...source.joins,
    where.length ? `WHERE ${where.join(' AND ')}` : '',
    groupBy.length ? `GROUP BY ${groupBy.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { source: source.name, sql, params, measures, dimensions };
}
