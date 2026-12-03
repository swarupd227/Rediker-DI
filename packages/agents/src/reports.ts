// Report Builder: a saved governed query, built on the page or by asking. A report holds no figures:
// it is run again each time it is opened, under its owner's grades.
import { randomBytes } from 'node:crypto';
import type { Block, SavedReport, ReportSchedule } from '@rdi/block-schemas';
import type { SemanticService } from '@rdi/semantic';
import { buildBlock } from './answer.ts';

export interface ReportStore {
  save(report: SavedReport): Promise<void>;
}

const DAYS: Record<ReportSchedule, number> = { on_demand: 0, weekly: 7, monthly: 30 };

/** A scheduled report is due once its period has passed since it was last opened. */
export function reportDue(r: SavedReport, now = new Date()): boolean {
  return DAYS[r.schedule] > 0 && now.getTime() - Date.parse(r.openedAt ?? r.createdAt) >= DAYS[r.schedule] * 86_400_000;
}

export function newReport(semantic: SemanticService, ownerId: string, req: { metric: string; dimension?: string; schedule?: string }, now = new Date()): SavedReport | null {
  const metric = Object.hasOwn(semantic.model.metrics, req.metric) ? semantic.model.metrics[req.metric] : undefined;
  if (!metric || (req.dimension && !metric.dimensionsAllowed.includes(req.dimension))) return null;
  const by = req.dimension ? ` by ${semantic.model.dimensions[req.dimension]!.label.toLowerCase()}` : '';
  return {
    id: `rpt_${randomBytes(9).toString('hex')}`,
    ownerId,
    title: `${metric.label}${by}`,
    metric: req.metric,
    dimension: req.dimension,
    schedule: req.schedule === 'weekly' || req.schedule === 'monthly' ? req.schedule : 'on_demand',
    createdAt: now.toISOString(),
  };
}

export async function runReport(semantic: SemanticService, report: SavedReport, purviewGrades?: string[]): Promise<{ blocks: Block[]; years: string[]; caveats: string[] }> {
  const r = await semantic.query({ metrics: [report.metric], dimensions: report.dimension ? [report.dimension] : [] }, { purviewGrades, canViewSql: false });
  const results = new Map([['r1', r]]);
  const build = (spec: Parameters<typeof buildBlock>[0]) => buildBlock(spec, results, new Map(), 'Report Builder', report.id);
  const blocks = report.dimension
    ? [
        build({ type: 'chart', result: 'r1', chart: report.dimension === 'school_year' || report.dimension === 'month' ? 'line' : 'bar', x: report.dimension, title: report.title }),
        build({ type: 'table', result: 'r1', title: report.title }),
      ]
    : [build({ type: 'kpi', result: 'r1', metric: report.metric, where: {}, title: report.title })];
  return { blocks, years: r.years, caveats: r.caveats };
}

const ASK = /\b(save|create|make|build|schedule|set ?up|add)\b.{0,80}\breport\b/i;

/** "Save a weekly report of incidents by grade": what was asked for, or null when it isn't a report request. */
export function reportRequest(semantic: SemanticService, text: string): { metric?: string; dimension?: string; schedule: ReportSchedule } | null {
  if (!ASK.test(text) || /\breport[- ]cards?\b/i.test(text)) return null;
  const schedule: ReportSchedule = /\bweekly|every week\b/i.test(text) ? 'weekly' : /\bmonthly|every month\b/i.test(text) ? 'monthly' : 'on_demand';
  const catalog = semantic.search(text);
  const name = catalog.metrics[0]?.name;
  const metric = name ? semantic.model.metrics[name] : undefined;
  const by = /\bby ([a-z -]+)/i.exec(text)?.[1]?.toLowerCase() ?? '';
  const dimension = metric?.dimensionsAllowed.find((d) => {
    const dim = semantic.model.dimensions[d]!;
    return by && [dim.label, ...dim.synonyms].some((s) => by.startsWith(s.toLowerCase()));
  });
  return { metric: name, dimension, schedule };
}
