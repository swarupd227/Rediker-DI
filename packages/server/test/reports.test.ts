import { describe, expect, it } from 'vitest';
import { newReport, reportDue, reportRequest, runReport, standardReports } from '@rdi/agents';
import type { SemanticService } from '@rdi/semantic';
import { loadModel } from '../../semantic/src/model.ts';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { reportNotifications, Reports } from '../src/reports.ts';

const semantic = {
  model: { metrics: { incidents: { label: 'Discipline incidents', dimensionsAllowed: ['grade_level'] } }, dimensions: { grade_level: { label: 'Grade level', synonyms: ['grade'] } } },
  search: () => ({ metrics: [{ name: 'incidents' }] }),
} as unknown as SemanticService;

describe('saved reports', () => {
  it('are read from a request, and not from talk of report cards', () => {
    expect(reportRequest(semantic, 'Save a weekly report of incidents by grade')).toEqual({ metric: 'incidents', dimension: 'grade_level', schedule: 'weekly' });
    expect(reportRequest(semantic, 'Add the report cards')).toBeNull();
    expect(reportRequest(semantic, 'How many incidents by grade?')).toBeNull();
  });

  it('accept only defined measures and breakdowns', () => {
    expect(newReport(semantic, 'u', { metric: '__proto__' })).toBeNull();
    expect(newReport(semantic, 'u', { metric: 'incidents', dimension: 'gender' })).toBeNull();
  });

  it('include six standard ones, all defined in the school model', () => {
    const school = readdirSync(join(import.meta.dirname, '../../semantic/models/schools'))[0]!.replace('.yaml', '');
    const all = standardReports({ model: loadModel(school) } as unknown as SemanticService);
    expect(all).toHaveLength(6);
    expect(new Set(all.map((r) => r.id)).size).toBe(6);
    expect(all.every((r) => /^rpt_[a-z0-9]+$/.test(r.id))).toBe(true);
  });

  it('show a long breakdown as a table alone, highest first', async () => {
    const school = readdirSync(join(import.meta.dirname, '../../semantic/models/schools'))[0]!.replace('.yaml', '');
    const rows = Array.from({ length: 13 }, (_, i) => ({ infraction: `Type ${String(i).padStart(2, '0')}`, incidents: i }));
    const result = { rows, columns: [{ key: 'infraction', label: 'Infraction', kind: 'dimension' }, { key: 'incidents', label: 'Discipline incidents', kind: 'metric', format: 'count' }], years: ['2026-27'], caveats: [], lineage: [], filtersApplied: [], queryId: 'sq_1', build: { buildId: 'B-1', completedAt: '2026-11-28T00:00:00' } };
    const fake = { model: loadModel(school), build: { buildId: 'B-1', asOf: '2026-11-28' }, query: async () => result, definition: (n: string) => loadModel(school).metrics[n] } as unknown as SemanticService;
    const { blocks } = await runReport(fake, newReport(fake, 'u', { metric: 'incidents', dimension: 'infraction' })!);
    expect(blocks.map((b) => b.type)).toEqual(['table']);
    expect((blocks[0]!.data as unknown as { rows: { incidents: number }[] }).rows[0]!.incidents).toBe(12);
  });

  it('are private, and fall due on their schedule', async () => {
    const store = new Reports();
    const r = newReport(semantic, 'u', { metric: 'incidents', schedule: 'weekly' }, new Date('2026-12-01'))!;
    await store.save(r);
    expect(await store.mine('someone else')).toEqual([]);
    await store.remove('someone else', r.id);
    expect(await store.mine('u')).toHaveLength(1);
    expect(reportDue(r, new Date('2026-12-05'))).toBe(false);
    expect(reportNotifications(await store.mine('u'), new Set(), new Date('2026-12-09'))).toHaveLength(1);
  });
});
