// Loads and validates the K-12 semantic model (models/k12.yaml) and applies a school's overrides
// (models/schools/<tenant>.yaml). A governed shape (sources, dimensions, measures, metrics), with the
// school year as the time axis and grade level as the purview.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

const ident = z.string().regex(/^[a-z][a-z0-9_]*$/);
/** SQL fragments live only in reviewed model files; they never come from users or models. */
const sqlFragment = z.string().min(1).max(600);

const StockSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  settings: z.record(ident, z.object({ type: z.literal('integer'), default: z.number().int(), description: z.string() })),
  sources: z.record(
    ident,
    z.object({
      table: ident,
      alias: ident,
      joins: z.array(sqlFragment).default([]),
      filters: z.array(sqlFragment).default([]),
      /** The school-year name expression, for the default "current year" filter. */
      year_column: sqlFragment,
      /** The grade-level name expression a purview limits; omit for sources with no student (sections). */
      purview_column: sqlFragment.optional(),
      /** The student-year key, when rows can be listed as students (see records.ts). */
      student_column: sqlFragment.optional(),
      lineage: z.array(z.string()),
    }),
  ),
  dimensions: z.record(
    ident,
    z.object({
      label: z.string(),
      description: z.string(),
      synonyms: z.array(z.string()).default([]),
      exprs: z.record(ident, sqlFragment),
      values_sql: sqlFragment.optional(),
      values: z.array(z.string()).optional(),
      /** Student-identifying: never offered to a role without student detail. */
      sensitive: z.boolean().default(false),
    }),
  ),
  measures: z.record(ident, z.object({ unit: z.enum(['count', 'days', 'number']), exprs: z.record(ident, sqlFragment) })),
  metrics: z.record(
    ident,
    z.object({
      label: z.string(),
      type: z.enum(['simple', 'ratio']),
      measure: ident.optional(),
      numerator: ident.optional(),
      denominator: ident.optional(),
      /** Ratio scale: percent multiplies by 100; per_100 counts per hundred students; plain divides. */
      scale: z.enum(['percent', 'per_100', 'plain']).default('percent'),
      format: z.enum(['count', 'percent_1', 'decimal', 'days']),
      description: z.string(),
      basis: z.string().optional(),
      synonyms: z.array(z.string()).default([]),
      owner: z.string(),
      dimensions_allowed: z.array(ident),
      requires_any: z.array(z.string()).default([]),
      /** Which students the metric counts, for "who are they?" (a condition on the student_year source). */
      students_where: sqlFragment.optional(),
      /** A known gap in the source, said with every answer that uses the metric. */
      caveat: z.string().optional(),
      /** The year used when none is named: the current one, or the one before (a rate the current year can't have yet). */
      default_year: z.enum(['current', 'previous']).default('current'),
    }),
  ),
});

const OverrideSchema = z.object({
  tenant: z.string(),
  stock_version: z.string(),
  revision: z.number().int().positive(),
  school_name: z.string(),
  synonyms: z.record(ident, z.array(z.string())).default({}),
  labels: z.record(ident, z.string()).default({}),
  settings: z.record(ident, z.number().int()).default({}),
});

type Stock = z.infer<typeof StockSchema>;
export type MetricFormat = Stock['metrics'][string]['format'];

export interface Metric {
  name: string;
  label: string;
  type: 'simple' | 'ratio';
  measures: string[];
  scale: 'percent' | 'per_100' | 'plain';
  format: MetricFormat;
  description: string;
  basis?: string;
  synonyms: string[];
  owner: string;
  dimensionsAllowed: string[];
  requiresAny: string[];
  studentsWhere?: string;
  caveat?: string;
  defaultYear: 'current' | 'previous';
}

export interface Dimension {
  name: string;
  label: string;
  description: string;
  synonyms: string[];
  exprs: Record<string, string>;
  valuesSql?: string;
  values?: string[];
  sensitive: boolean;
}

export interface Measure {
  name: string;
  unit: 'count' | 'days' | 'number';
  exprs: Record<string, string>;
}

export type Source = Stock['sources'][string] & { name: string };

export interface SemanticModel {
  /** e.g. "1.0.0+t1" */
  version: string;
  tenant: string;
  schoolName: string;
  settings: Record<string, number>;
  sources: Record<string, Source>;
  dimensions: Record<string, Dimension>;
  measures: Record<string, Measure>;
  metrics: Record<string, Metric>;
}

/** The model files; RDI_MODELS_DIR points at them when the server runs as a bundle (production image). */
export const MODELS_DIR = process.env.RDI_MODELS_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'models');

export function loadModel(tenant: string, dir = MODELS_DIR): SemanticModel {
  const stock = StockSchema.parse(parse(readFileSync(join(dir, 'k12.yaml'), 'utf8')));
  const override = OverrideSchema.parse(parse(readFileSync(join(dir, 'schools', `${tenant}.yaml`), 'utf8')));
  if (override.stock_version !== stock.version) throw new Error(`School ${tenant} pins model ${override.stock_version} but ${stock.version} is loaded`);
  const label = (name: string, base: string) => override.labels[name] ?? base;

  const settings = Object.fromEntries(Object.entries(stock.settings).map(([k, v]) => [k, override.settings[k] ?? v.default]));
  const sources = Object.fromEntries(Object.entries(stock.sources).map(([name, s]) => [name, { ...s, name }]));
  const measures = Object.fromEntries(
    Object.entries(stock.measures).map(([name, m]) => {
      for (const s of Object.keys(m.exprs)) if (!sources[s]) throw new Error(`Measure ${name} names unknown source ${s}`);
      return [name, { name, ...m }];
    }),
  );
  const dimensions = Object.fromEntries(
    Object.entries(stock.dimensions).map(([name, d]) => {
      for (const s of Object.keys(d.exprs)) if (!sources[s]) throw new Error(`Dimension ${name} names unknown source ${s}`);
      return [name, { name, label: label(name, d.label), description: d.description, synonyms: [...d.synonyms, ...(override.synonyms[name] ?? [])], exprs: d.exprs, valuesSql: d.values_sql, values: d.values, sensitive: d.sensitive }];
    }),
  );
  const metrics = Object.fromEntries(
    Object.entries(stock.metrics).map(([name, m]) => {
      const ms = m.type === 'simple' ? [m.measure!] : [m.numerator!, m.denominator!];
      for (const x of ms) if (!measures[x]) throw new Error(`Metric ${name} uses unknown measure ${x}`);
      for (const d of m.dimensions_allowed) if (!dimensions[d]) throw new Error(`Metric ${name} allows unknown dimension ${d}`);
      // Every allowed dimension must be computable for every measure, or a breakdown would fail at run time.
      for (const d of m.dimensions_allowed) {
        for (const x of ms) {
          const ok = Object.keys(measures[x]!.exprs).some((s) => dimensions[d]!.exprs[s]);
          if (!ok) throw new Error(`Metric ${name}: dimension ${d} has no expression on any source of measure ${x}`);
        }
      }
      return [
        name,
        {
          name,
          label: label(name, m.label),
          type: m.type,
          measures: ms,
          scale: m.scale,
          format: m.format,
          description: m.description,
          basis: m.basis,
          synonyms: [...m.synonyms, ...(override.synonyms[name] ?? [])],
          owner: m.owner,
          dimensionsAllowed: m.dimensions_allowed,
          requiresAny: m.requires_any,
          studentsWhere: m.students_where,
          caveat: m.caveat,
          defaultYear: m.default_year,
        } satisfies Metric,
      ];
    }),
  );
  return { version: `${stock.version}+t${override.revision}`, tenant, schoolName: override.school_name, settings, sources, dimensions, measures, metrics };
}
