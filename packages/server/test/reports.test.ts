import { describe, expect, it } from 'vitest';
import { newReport, reportDue, reportRequest } from '@rdi/agents';
import type { SemanticService } from '@rdi/semantic';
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
