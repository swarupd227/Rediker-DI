// Block type schemas for Slice 0 (spec 9.4, 9.7). Objects are strict: unknown keys are rejected,
// which is how ECharts/AG Grid options, formatters and HTML are kept out (FE-GEN-003, FE-GEN-004).
import { z } from 'zod';
import { envelopeFields, riskTier } from './envelope.ts';

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

// ---- text -------------------------------------------------------------------------------------
export const textData = z.strictObject({
  markdown: z.string().max(8000),
  citations: z.array(z.number().int().nonnegative()).optional(),
});

// ---- kpi --------------------------------------------------------------------------------------
export const valueUnit = z.enum(['currency', 'percent', 'count', 'days', 'number']);
export type ValueUnit = z.infer<typeof valueUnit>;

export const kpiData = z.strictObject({
  label: z.string().max(80),
  value: z.number().nullable(),
  unit: valueUnit,
  format: z.strictObject({ decimals: z.number().int().min(0).max(4).optional(), compact: z.boolean().optional() }).optional(),
  comparison: z
    .strictObject({
      label: z.string().max(60),
      value: z.number(),
      unit: valueUnit.optional(),
      direction: z.enum(['up', 'down', 'flat']),
      goodWhen: z.enum(['up', 'down']),
    })
    .optional(),
  sparkline: z.array(z.number()).max(60).optional(),
  metricRef: z.string().optional(),
});

export const kpiGroupData = z.strictObject({
  items: z.array(kpiData).min(2).max(8),
  layout: z.enum(['row', 'grid']).default('row'),
});

// ---- chart ------------------------------------------------------------------------------------
export const chartData = z.strictObject({
  /**
   * sunburst: each row is a path (its ordinal dimensions, outermost ring last) ending in the measure series[0] encodes as y.
   */
  chartType: z.enum(['line', 'bar', 'stacked_bar', 'area', 'pie', 'donut', 'scatter', 'heatmap', 'combo', 'sunburst']),
  dataset: z.strictObject({
    dimensions: z
      .array(z.strictObject({ name: z.string(), displayName: z.string().optional(), type: z.enum(['ordinal', 'number', 'time']).optional() }))
      .min(1),
    source: z.array(z.array(cell)).max(5000),
  }),
  series: z
    .array(
      z.strictObject({
        name: z.string().max(60),
        type: z.enum(['line', 'bar', 'area', 'scatter']).optional(),
        encode: z.strictObject({ x: z.string(), y: z.string() }),
        stack: z.string().optional(),
        yAxisIndex: z.number().int().min(0).max(1).optional(),
        /** Prior-period series: same hue, lighter, dashed (spec 10.4). */
        comparison: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(20),
  axes: z
    .strictObject({
      x: z.strictObject({ title: z.string().optional() }).optional(),
      y: z.array(z.strictObject({ title: z.string().optional(), unit: valueUnit.optional() })).max(2).optional(),
    })
    .optional(),
  legend: z.boolean().optional(),
  markLines: z.array(z.strictObject({ value: z.number(), label: z.string().max(40) })).max(4).optional(),
  sampled: z.boolean().optional(),
  /**
   * What clicking a bar or point offers: each becomes a follow-up question in the conversation, with
   * "{x}" replaced by the category clicked and "{value}" by its formatted value. Without these the
   * chart offers "Why?" and a breakdown in general words.
   */
  pointActions: z
    .array(z.strictObject({ id: z.string().max(20), kind: z.enum(['drill', 'why', 'rows']), label: z.string().max(60), question: z.string().max(300) }))
    .max(4)
    .optional(),
});

// ---- table ------------------------------------------------------------------------------------
export const columnType = z.enum(['text', 'number', 'currency', 'percent', 'count', 'date', 'days']);

export const tableData = z.strictObject({
  columns: z
    .array(
      z.strictObject({
        field: z.string(),
        headerName: z.string().max(60),
        type: columnType.default('text'),
        pinned: z.enum(['left', 'right']).optional(),
        hidden: z.boolean().optional(),
        width: z.number().int().min(48).max(600).optional(),
      }),
    )
    .min(1)
    .max(60),
  rows: z.array(z.record(z.string(), cell)).max(500).optional(),
  sort: z.array(z.strictObject({ field: z.string(), dir: z.enum(['asc', 'desc']) })).optional(),
  rowCount: z.number().int().nonnegative(),
  /**
   * What each row opens and what can be done with it, by position in `rows`: `link` opens the record
   * the row stands for (a student's profile), and up to three actions are in-app links, where
   * "/c/new?q=…" hands the request to DI. A row without an entry is plain. Links are relative paths
   * only (spec 11.4).
   */
  rowActions: z
    .array(
      z.strictObject({
        link: z.string().regex(/^\/[^/]/).optional(),
        actions: z.array(z.strictObject({ label: z.string().max(30), link: z.string().regex(/^\/[^/]/) })).max(3).optional(),
      }),
    )
    .max(500)
    .optional(),
  /**
   * What can be done with the whole list at once, shown above the table: "Break these down by grade".
   * Each is an in-app link that hands the request to DI. Links are relative paths only.
   */
  tableActions: z.array(z.strictObject({ label: z.string().max(48), link: z.string().regex(/^\/[^/]/) })).max(3).optional(),
});

// ---- notice -----------------------------------------------------------------------------------
export const noticeData = z.strictObject({
  kind: z.enum(['info', 'warning', 'error', 'no_access', 'no_data', 'not_supported', 'uncertain', 'beta', 'build_status']),
  message: z.string().max(600),
  detail: z.string().max(1200).optional(),
  permission: z.string().max(120).optional(),
  referenceId: z.string().max(40).optional(),
  retryable: z.boolean().optional(),
  options: z.array(z.strictObject({ id: z.string(), label: z.string().max(80) })).max(6).optional(),
});

// ---- plan_steps -------------------------------------------------------------------------------
export const stepState = z.enum(['waiting', 'running', 'done', 'skipped', 'failed', 'needs_input']);
export type StepState = z.infer<typeof stepState>;

export const planStep = z.strictObject({
  id: z.string(),
  label: z.string().max(160),
  agent: z.string().max(60),
  state: stepState,
  startedAt: z.iso.datetime({ offset: true }).optional(),
  endedAt: z.iso.datetime({ offset: true }).optional(),
  resultSummary: z.string().max(240).optional(),
  operations: z
    .array(
      z.strictObject({
        name: z.string(),
        params: z.record(z.string(), cell).optional(),
        /** Present only when the server knows the user holds Query Browser (FE-EXP-061). */
        sql: z.string().optional(),
      }),
    )
    .optional(),
  riskTier: riskTier.optional(),
});

export const planStepsData = z.strictObject({
  runId: z.string(),
  steps: z.array(planStep).max(40),
  cancellable: z.boolean(),
  state: z.enum(['running', 'completed', 'failed', 'cancelled']).default('running'),
});

// ---- list -------------------------------------------------------------------------------------
/** Icons are named, never markup; the client maps names to its own icon set. */
export const listIcon = z.enum([
  'alert',
  'trend_down',
  'trend_up',
  'calendar',
  'clock',
  'inbox',
  'task',
  'report',
  'student',
  'database',
]);
export type ListIcon = z.infer<typeof listIcon>;

export const listData = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.string(),
        title: z.string().max(160),
        subtitle: z.string().max(240).optional(),
        meta: z.string().max(80).optional(),
        /** The figure to scan down: a count, an amount or an age, before the title. */
        lead: z.string().max(12).optional(),
        icon: listIcon.optional(),
        /** An in-app deep link (spec 11.4). Relative paths only. */
        link: z.string().regex(/^\/[^/]/).optional(),
        badge: z.strictObject({ label: z.string().max(30), tone: z.enum(['neutral', 'info', 'success', 'warning', 'danger', 'accent']) }).optional(),
        /** Plain-language reason an item was flagged ("Why?", spec 6.3 FE-EXP-013). */
        why: z.string().max(400).optional(),
        /** Up to three things to do with the item, each an in-app link; "/c/new?q=…" hands it to DI. */
        actions: z.array(z.strictObject({ label: z.string().max(30), link: z.string().regex(/^\/[^/]/) })).max(3).optional(),
      }),
    )
    .max(200),
  groupBy: z.string().optional(),
  layout: z.enum(['list', 'columns']).default('list'),
});

// ---- definition_card --------------------------------------------------------------------------
/** A metric's governed definition from the semantic layer (spec 6.12, AI-AGT-041). */
export const definitionData = z.strictObject({
  term: z.string().max(120),
  metricRef: z.string().max(80),
  definition: z.string().max(800),
  formula: z.string().max(300),
  basis: z.string().max(600).optional(),
  owner: z.string().max(80),
  version: z.string().max(40),
  dimensions: z.array(z.string().max(60)).max(20).default([]),
  trendable: z.boolean().default(true),
});

/** DI's view of a record: one sentence, and the next step it would take. Code writes both. */
export const diTake = z.strictObject({
  headline: z.string().max(300),
  action: z.strictObject({ label: z.string().max(40), ask: z.string().max(200) }).optional(),
});

// ---- union ------------------------------------------------------------------------------------
const block = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z.strictObject({ ...envelopeFields, type: z.literal(type), data });

export const textBlock = block('text', textData);
export const kpiBlock = block('kpi', kpiData);
export const kpiGroupBlock = block('kpi_group', kpiGroupData);
export const chartBlock = block('chart', chartData);
export const tableBlock = block('table', tableData);
export const noticeBlock = block('notice', noticeData);
export const planStepsBlock = block('plan_steps', planStepsData);
export const listBlock = block('list', listData);
export const definitionCardBlock = block('definition_card', definitionData);

export const blockSchema = z.discriminatedUnion('type', [
  textBlock,
  kpiBlock,
  kpiGroupBlock,
  chartBlock,
  tableBlock,
  noticeBlock,
  planStepsBlock,
  listBlock,
  definitionCardBlock,
]);

export type Block = z.infer<typeof blockSchema>;
export type BlockOf<T extends Block['type']> = Extract<Block, { type: T }>;
export type TextBlock = BlockOf<'text'>;
export type KpiBlock = BlockOf<'kpi'>;
export type KpiData = z.infer<typeof kpiData>;
export type KpiGroupBlock = BlockOf<'kpi_group'>;
export type ChartBlock = BlockOf<'chart'>;
export type TableBlock = BlockOf<'table'>;
export type NoticeBlock = BlockOf<'notice'>;
export type PlanStepsBlock = BlockOf<'plan_steps'>;
export type PlanStep = z.infer<typeof planStep>;
export type ListBlock = BlockOf<'list'>;
export type DefinitionCardBlock = BlockOf<'definition_card'>;

export const blockSchemasByType = {
  text: textBlock,
  kpi: kpiBlock,
  kpi_group: kpiGroupBlock,
  chart: chartBlock,
  table: tableBlock,
  notice: noticeBlock,
  plan_steps: planStepsBlock,
  list: listBlock,
  definition_card: definitionCardBlock,
} as const;
