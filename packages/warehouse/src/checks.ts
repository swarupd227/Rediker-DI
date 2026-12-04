// What a new build must pass before it replaces the one in use.

/** Tables the school cannot be described without. */
export const REQUIRED = ['school', 'year', 'enrollment', 'daily_attendance', 'incident', 'k12f_enrollment', 'k12f_attendance_summary'] as const;
/** A table this much smaller than in the build in use is taken to be a broken extract. */
const SHRINK = 0.8;

export interface BuildCounts {
  /** Rows per table in the new build. */
  counts: Record<string, number>;
  /** Rows per table in the build in use, when there is one. */
  previous?: Record<string, number>;
  /** Enrolments pointing at a school year that was not extracted. */
  orphanEnrollments: number;
  /** Totals the extract counted in the source database itself (k12_source_count). */
  source?: Record<string, number>;
  /** Distinct incidents loaded. */
  incidents?: number;
}

/** Loaded total against the source's, and the share of it that must arrive. The rest is what the extract
    leaves out on purpose: rows with no student id or day, undated incidents and within-year repeats. */
const TOTALS = [
  { label: 'students', source: 'students_total', loaded: (b: BuildCounts) => b.counts.enrollment, atLeast: 0.98 },
  { label: 'attendance rows', source: 'attendance_total', loaded: (b: BuildCounts) => b.counts.daily_attendance, atLeast: 0.95 },
  { label: 'incidents', source: 'incidents_total', loaded: (b: BuildCounts) => b.incidents, atLeast: 0.85 },
];

export function buildProblems(build: BuildCounts, allowShrink = false): string[] {
  const { counts, previous, orphanEnrollments, source } = build;
  const problems = REQUIRED.filter((t) => !counts[t]).map((t) => `${t} is empty`);
  if (orphanEnrollments) problems.push(`${orphanEnrollments} enrolments belong to no extracted school year`);
  if (!allowShrink)
    for (const [t, before] of Object.entries(previous ?? {})) {
      const now = counts[t] ?? 0;
      if (before > 0 && now < before * SHRINK) problems.push(`${t} fell from ${before} to ${now} rows`);
    }
  for (const t of TOTALS) {
    const total = source?.[t.source];
    const loaded = t.loaded(build);
    if (total === undefined || loaded === undefined) continue;
    if (loaded > total) problems.push(`${loaded} ${t.label} loaded but the source holds only ${total}`);
    else if (loaded < total * t.atLeast) problems.push(`only ${loaded} of the source's ${total} ${t.label} arrived`);
  }
  return problems;
}
