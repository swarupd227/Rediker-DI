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
}

export function buildProblems({ counts, previous, orphanEnrollments }: BuildCounts, allowShrink = false): string[] {
  const problems = REQUIRED.filter((t) => !counts[t]).map((t) => `${t} is empty`);
  if (orphanEnrollments) problems.push(`${orphanEnrollments} enrolments belong to no extracted school year`);
  if (!allowShrink)
    for (const [t, before] of Object.entries(previous ?? {})) {
      const now = counts[t] ?? 0;
      if (before > 0 && now < before * SHRINK) problems.push(`${t} fell from ${before} to ${now} rows`);
    }
  return problems;
}
