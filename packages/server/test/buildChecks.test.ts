import { describe, expect, it } from 'vitest';
import { buildProblems, REQUIRED } from '../../warehouse/src/checks.ts';

const full = Object.fromEntries(REQUIRED.map((t) => [t, 100]));

describe('build checks', () => {
  it('pass a complete build', () => {
    expect(buildProblems({ counts: full, previous: { enrollment: 100 }, orphanEnrollments: 0 })).toEqual([]);
  });

  it('refuse an empty, orphaned or much smaller one', () => {
    expect(buildProblems({ counts: { ...full, incident: 0 }, orphanEnrollments: 2 })).toHaveLength(2);
    const shrunk = { counts: full, previous: { enrollment: 200 }, orphanEnrollments: 0 };
    expect(buildProblems(shrunk)).toEqual(['enrollment fell from 200 to 100 rows']);
    expect(buildProblems(shrunk, true)).toEqual([]);
  });

  it('compare key totals with the source database', () => {
    const source = { students_total: 100, attendance_total: 100, incidents_total: 100 };
    expect(buildProblems({ counts: full, orphanEnrollments: 0, source, incidents: 90 })).toEqual([]);
    expect(buildProblems({ counts: { ...full, daily_attendance: 50, enrollment: 120 }, orphanEnrollments: 0, source, incidents: 90 })).toEqual(['120 students loaded but the source holds only 100', "only 50 of the source's 100 attendance rows arrived"]);
  });
});
