// The module pages (Attendance, Behaviour, Enrolment, Academics, Family contacts, Early warning, Data
// quality) and the Home briefing. Every figure is a semantic query, so a page and an answer to the same
// question always agree; the "take" sentences are written by code from those figures.
import type { AppTile, AppView, Block, HomeBriefing, KpiBlock, ListBlock } from '@rdi/block-schemas';
import type { SemanticResult, SemanticService } from '@rdi/semantic';
import type { Pool } from '@rdi/warehouse';
import { buildBlock, formatMetric, newBlockId } from './answer.ts';
import { studentsBlock } from './analytics.ts';

export type K12ViewId = 'students' | 'attendance' | 'behavior' | 'enrollment' | 'academics' | 'contacts' | 'earlywarning' | 'dq';

export interface ViewContext {
  purviewGrades?: string[];
  canViewSql: boolean;
}

const AGENT = 'Rediker DI';

/** Agreement in sentences built from figures: "1 student is", "1 incident", "no students", "none are". */
export function agree(text: string): string {
  return text
    .replace(/\b1 (student|incident|day|section|course|teacher|contact)s\b/g, '1 $1')
    .replace(/\b(1 [a-z-]+(?: [a-z-]+)?) are\b/g, '$1 is')
    .replace(/\b(1 [a-z-]+(?: [a-z-]+)?) have\b/g, '$1 has')
    .replace(/\b1 are\b/g, '1 is')
    .replace(/\b1 have\b/g, '1 has')
    .replace(/(^|[.!?]\s+)0 students\b/g, '$1No students')
    .replace(/(?<![\d.,])0 students\b/g, 'no students')
    .replace(/(^|[.!?]\s+)0 are\b/g, '$1None are')
    .replace(/(?<![\d.,])0 are\b/g, 'none are');
}

/** "9, 10, 11 and 12". */
export const gradeList = (grades: string[]) => (grades.length < 2 ? grades.join('') : `${grades.slice(0, -1).join(', ')} and ${grades.at(-1)}`);

const agreeView = (v: AppView): AppView => ({
  ...v,
  lede: agree(v.lede),
  take: { ...v.take, headline: agree(v.take.headline) },
  notice: v.notice ? agree(v.notice) : undefined,
});

class Page {
  readonly results = new Map<string, SemanticResult>();
  constructor(
    readonly svc: SemanticService,
    readonly ctx: ViewContext,
  ) {}
  /** One result for a page section; more than four metrics run as several requests, merged by row. */
  async q(id: string, metrics: string[], dimensions: string[] = [], filters: { dimension: string; op: 'in' | 'not_in'; values: string[] }[] = []) {
    const chunks: string[][] = [];
    for (let i = 0; i < metrics.length; i += 4) chunks.push(metrics.slice(i, i + 4));
    const parts = await Promise.all(chunks.map((m) => this.svc.query({ metrics: m, dimensions, filters }, this.ctx)));
    const [first, ...rest] = parts;
    const key = (row: Record<string, unknown>) => dimensions.map((d) => String(row[d])).join('\u0000');
    const r = { ...first!, columns: [...first!.columns], rows: first!.rows.map((x) => ({ ...x })), lineage: [...first!.lineage], listable: [...first!.listable], caveats: [...first!.caveats] };
    for (const part of rest) {
      r.columns.push(...part.columns.filter((c) => c.kind === 'metric'));
      r.lineage.push(...part.lineage);
      r.listable.push(...part.listable);
      r.caveats.push(...part.caveats.filter((c) => !r.caveats.includes(c)));
      for (const row of part.rows) {
        const hit = r.rows.find((x) => key(x) === key(row));
        if (hit) Object.assign(hit, row);
        else r.rows.push({ ...row });
      }
    }
    this.results.set(id, r);
    return r;
  }
  value(id: string, metric: string, where: Record<string, string> = {}) {
    const r = this.results.get(id)!;
    const row = r.rows.find((x) => Object.entries(where).every(([k, v]) => String(x[k]) === v));
    const v = row?.[metric];
    return typeof v === 'number' ? v : null;
  }
  fmt(id: string, metric: string, where: Record<string, string> = {}) {
    return formatMetric(this.value(id, metric, where), this.svc.model.metrics[metric]!.format);
  }
  tile(id: string, metric: string, ask: string, tone?: AppTile['tone'], where: Record<string, string> = {}): AppTile {
    return { label: this.svc.model.metrics[metric]!.label, value: this.fmt(id, metric, where), ask, ...(tone ? { tone } : {}) };
  }
  chart(id: string, x: string, title: string, metric?: string, chart: 'bar' | 'line' | 'donut' | 'stacked_bar' = 'bar', series_by?: string): Block {
    return buildBlock({ type: 'chart', result: id, chart, x, title, ...(metric ? { metric } : {}), ...(series_by ? { series_by } : {}) }, this.results, new Map(), AGENT, 'view');
  }
  table(id: string, title: string): Block {
    return buildBlock({ type: 'table', result: id, title }, this.results, new Map(), AGENT, 'view');
  }
  /** The highest row of a breakdown, for a take sentence. */
  top(id: string, metric: string, dim: string) {
    const rows = [...this.results.get(id)!.rows].filter((r) => typeof r[metric] === 'number').sort((a, b) => Number(b[metric]) - Number(a[metric]));
    return rows[0] ? { name: String(rows[0][dim]), value: formatMetric(Number(rows[0][metric]), this.svc.model.metrics[metric]!.format) } : null;
  }
  previousYear() {
    const years = this.svc.dimensionValues.school_year ?? [];
    return years[years.indexOf(this.svc.build.currentYear) - 1];
  }
}

export async function k12View(id: K12ViewId, svc: SemanticService, ctx: ViewContext, pool: Pool): Promise<AppView> {
  return agreeView(await buildView(id, svc, ctx, pool));
}

async function buildView(id: K12ViewId, svc: SemanticService, ctx: ViewContext, pool: Pool): Promise<AppView> {
  const p = new Page(svc, ctx);
  const year = svc.build.currentYear;
  switch (id) {
    case 'students': {
      await p.q('now', ['enrolled_students', 'new_students', 'withdrawn_students', 'watch_list_students']);
      const list = await svc.students({ metric: 'watch_list_students', limit: 25 }, ctx);
      return {
        title: 'Students',
        lede: `Find any student to open their Student 360: years at the school, attendance, behavior, schedule and family contacts.${ctx.purviewGrades ? ` You can see grades ${ctx.purviewGrades.join(', ')}.` : ''}`,
        take: { headline: `${p.fmt('now', 'enrolled_students')} students are enrolled in ${year}; ${p.fmt('now', 'watch_list_students')} are on the watch list.`, action: { label: 'Watch list', ask: 'Which students are on the watch list?' } },
        tiles: [p.tile('now', 'enrolled_students', 'How many students are enrolled by grade?'), p.tile('now', 'new_students', 'Which students are new this year?'), p.tile('now', 'withdrawn_students', 'Which students withdrew this year?'), p.tile('now', 'watch_list_students', 'Which students are on the watch list?', 'warning')],
        prompts: ['Which students in grade 9 are at risk of chronic absence?', 'Which students have no emergency contact?'],
        blocks: [studentsBlock(list, 'Watch-list students', AGENT, 'view')],
      };
    }
    case 'attendance': {
      await p.q('now', ['attendance_rate', 'chronically_absent_students', 'at_risk_of_chronic_absence', 'chronic_absence_rate', 'days_absent', 'tardies', 'unexcused_days_absent']);
      await p.q('grade', ['attendance_rate', 'absence_rate', 'at_risk_of_chronic_absence', 'chronically_absent_students'], ['grade_level']);
      await p.q('type', ['days_absent'], ['attendance_type']);
      await p.q('years', ['attendance_rate', 'chronically_absent_students', 'at_risk_of_chronic_absence'], ['school_year']);
      const chronic = p.value('now', 'chronically_absent_students') ?? 0;
      // With no one chronically absent, the students to reach are the ones approaching it.
      const listMetric = chronic > 0 ? 'chronically_absent_students' : 'at_risk_of_chronic_absence';
      const list = await svc.students({ metric: listMetric, limit: 25 }, ctx);
      const lowest = [...p.results.get('grade')!.rows].filter((r) => typeof r.attendance_rate === 'number').sort((a, b) => Number(a.attendance_rate) - Number(b.attendance_rate))[0];
      return {
        title: 'Attendance',
        lede: `Daily attendance for ${year}, from AdminPlus office attendance. Days outside membership are not absences; half days count as half. Chronic absence is missing 10% or more of school days; at risk is 5% to under 10%.`,
        take: {
          headline: `Attendance is ${p.fmt('now', 'attendance_rate')} this year. ${chronic > 0 ? `${p.fmt('now', 'chronically_absent_students')} students are chronically absent` : 'No student is chronically absent'}, and ${p.fmt('now', 'at_risk_of_chronic_absence')} ${(p.value('now', 'at_risk_of_chronic_absence') ?? 0) === 1 ? 'is' : 'are'} at risk of it${lowest ? `; grade ${lowest.grade_level} has the lowest attendance at ${formatMetric(Number(lowest.attendance_rate), 'percent_1')}` : ''}.`,
          action: { label: 'See who', ask: chronic > 0 ? 'Which students are chronically absent?' : 'Which students are at risk of chronic absence?' },
        },
        tiles: [
          p.tile('now', 'attendance_rate', 'What is our attendance rate by grade?'),
          p.tile('now', 'chronically_absent_students', 'Which students are chronically absent?', chronic > 0 ? 'danger' : undefined),
          p.tile('now', 'at_risk_of_chronic_absence', 'Which students are at risk of chronic absence?', 'warning'),
          p.tile('now', 'days_absent', 'Days absent by attendance code'),
          p.tile('now', 'tardies', 'Tardies by grade'),
        ],
        prompts: ['Which homerooms have the lowest attendance?', 'How does attendance compare with last year by grade?', 'Unexcused days absent by month'],
        blocks: [
          p.chart('grade', 'grade_level', 'Absence rate by grade', 'absence_rate'),
          p.chart('grade', 'grade_level', 'Students at risk of chronic absence by grade', 'at_risk_of_chronic_absence'),
          p.chart('type', 'attendance_type', 'Days absent by type', 'days_absent', 'donut'),
          p.table('years', 'Attendance by school year'),
          studentsBlock(list, svc.model.metrics[listMetric]!.label, AGENT, 'view'),
        ],
      };
    }
    case 'behavior': {
      await p.q('now', ['incidents', 'students_with_incidents', 'incident_rate', 'repeat_referral_students']);
      await p.q('act', ['suspensions', 'detentions']);
      await p.q('infr', ['incidents'], ['infraction'], []);
      await p.q('grade', ['incident_rate'], ['grade_level']);
      await p.q('action', ['actions_taken'], ['action_type']);
      const r = p.results.get('infr')!;
      r.rows.sort((a, b) => Number(b.incidents) - Number(a.incidents));
      r.rows.splice(10);
      const top = p.top('infr', 'incidents', 'infraction');
      const caveat = svc.model.metrics.incidents!.caveat;
      return {
        title: 'Behavior',
        lede: `Discipline incidents and the actions taken in ${year}, as AdminPlus holds them for that year.`,
        take: { headline: `${p.fmt('now', 'incidents')} incidents involving ${p.fmt('now', 'students_with_incidents')} students this year${top ? `; the most common is ${top.name.toLowerCase()} (${top.value})` : ''}.`, action: { label: 'Repeat incidents', ask: 'Which students have three or more incidents?' } },
        tiles: [
          p.tile('now', 'incidents', 'Incidents by grade'),
          p.tile('now', 'students_with_incidents', 'Students with incidents by grade'),
          p.tile('now', 'incident_rate', 'Incidents per 100 students by grade'),
          p.tile('now', 'repeat_referral_students', 'Which students have three or more incidents?', 'warning'),
          p.tile('act', 'suspensions', 'Suspensions by grade'),
          p.tile('act', 'detentions', 'Detentions by action'),
        ],
        prompts: ['Top infractions by grade', 'How many suspensions by gender?', 'Which students have three or more incidents?'],
        blocks: [p.chart('infr', 'infraction', 'Top infractions', 'incidents'), p.chart('grade', 'grade_level', 'Incidents per 100 students by grade', 'incident_rate'), p.chart('action', 'action_type', 'Actions taken', 'actions_taken', 'donut')],
        notice: caveat,
      };
    }
    case 'enrollment': {
      await p.q('now', ['enrolled_students', 'new_students', 'withdrawn_students']);
      await p.q('grade', ['enrolled_students'], ['grade_level']);
      await p.q('gender', ['enrolled_students'], ['gender']);
      await p.q('years', ['enrolled_students', 'new_students', 'retention_rate'], ['school_year']);
      const prev = p.previousYear();
      return {
        title: 'Enrollment',
        lede: `Students enrolled in ${year}, each counted once (AdminPlus keeps one student record per year).`,
        take: { headline: `${p.fmt('now', 'enrolled_students')} students are enrolled in ${year}, ${p.fmt('now', 'new_students')} of them new to the school${prev ? `; ${p.fmt('years', 'retention_rate', { school_year: prev })} of ${prev}'s students re-enrolled` : ''}.`, action: { label: 'By grade', ask: 'How many students are enrolled by grade?' } },
        tiles: [p.tile('now', 'enrolled_students', 'How many students are enrolled by grade?'), p.tile('now', 'new_students', 'Which students are new this year?'), p.tile('now', 'withdrawn_students', 'Which students withdrew this year?'), ...(prev ? [p.tile('years', 'retention_rate', 'What is the re-enrolment rate by grade?', undefined, { school_year: prev })] : [])].map((t, i) => (i === 3 && prev ? { ...t, label: `Re-enrolment from ${prev}` } : t)),
        prompts: ['Enrollment by grade and gender', 'How has enrollment changed over the years?', 'Re-enrolment rate by grade last year'],
        blocks: [p.chart('grade', 'grade_level', 'Enrolled students by grade', 'enrolled_students'), p.chart('years', 'school_year', 'Enrolled students by school year', 'enrolled_students', 'line'), p.chart('gender', 'gender', 'Enrolled students by gender', 'enrolled_students', 'donut'), p.table('years', 'Enrollment by school year')],
      };
    }
    case 'academics': {
      await p.q('now', ['sections', 'average_class_size', 'courses_offered', 'teachers', 'over_capacity_sections', 'graded_marks']);
      await p.q('dept', ['sections', 'average_class_size'], ['department']);
      const graded = p.value('now', 'graded_marks') ?? 0;
      const [[slots]] = (await pool.query("SELECT value FROM k12_source_count WHERE measure = 'marks_total'")) as unknown as [[{ value: number } | undefined]];
      return {
        title: 'Academics',
        lede: `Courses, sections and class sizes for ${year}, from AdminPlus scheduling.`,
        take: { headline: `${p.fmt('now', 'sections')} sections across ${p.fmt('now', 'courses_offered')} courses, averaging ${p.fmt('now', 'average_class_size')} students a class.` },
        tiles: [p.tile('now', 'sections', 'Sections by department'), p.tile('now', 'average_class_size', 'Average class size by department'), p.tile('now', 'courses_offered', 'Courses offered by department'), p.tile('now', 'teachers', 'Teachers by department'), p.tile('now', 'over_capacity_sections', 'Which sections are over capacity?', 'warning')],
        prompts: ['Average class size by teacher', 'Which departments have the most sections?'],
        blocks: [p.chart('dept', 'department', 'Sections by department', 'sections'), p.table('dept', 'Sections and class size by department')],
        notice: `Report-card grades and GPA are not recorded for this school: ${formatMetric(graded, 'count')} graded marks this year${slots ? ` out of ${formatMetric(slots.value, 'count')} grade slots in AdminPlus over all years` : ''}. Grade, GPA, failing and honor-roll questions will work once report cards are entered.`,
      };
    }
    case 'contacts': {
      await p.q('now', ['students_without_emergency_contact', 'students_without_guardian_email', 'students_without_contacts', 'enrolled_students']);
      await p.q('grade', ['students_without_emergency_contact', 'students_without_guardian_email'], ['grade_level']);
      const list = await svc.students({ metric: 'students_without_emergency_contact', limit: 25 }, ctx);
      return {
        title: 'Family contacts',
        lede: `Whether each enrolled student in ${year} has a guardian on file and a way to reach them. DI reads only whether an e-mail or phone exists, never the value.`,
        take: { headline: `${p.fmt('now', 'students_without_emergency_contact')} of ${p.fmt('now', 'enrolled_students')} students have no emergency contact, and ${p.fmt('now', 'students_without_guardian_email')} have no guardian e-mail on file.`, action: { label: 'See who', ask: 'Which students have no emergency contact?' } },
        tiles: [p.tile('now', 'students_without_emergency_contact', 'Which students have no emergency contact?', 'warning'), p.tile('now', 'students_without_guardian_email', 'Students without a guardian e-mail by grade'), p.tile('now', 'students_without_contacts', 'Which students have no contacts?', 'danger')],
        prompts: ['Students without an emergency contact by homeroom'],
        blocks: [p.table('grade', 'Contact gaps by grade'), studentsBlock(list, 'Students without an emergency contact', AGENT, 'view')],
      };
    }
    case 'earlywarning': {
      await p.q('now', ['early_warning_students', 'watch_list_students', 'chronically_absent_students', 'at_risk_of_chronic_absence']);
      await p.q('now2', ['repeat_referral_students', 'enrolled_students']);
      await p.q('grade', ['early_warning_students', 'watch_list_students'], ['grade_level']);
      const ew = p.value('now', 'early_warning_students') ?? 0;
      const listMetric = ew > 0 ? 'early_warning_students' : 'watch_list_students';
      const list = await svc.students({ metric: listMetric, limit: 50 }, ctx);
      return {
        title: 'Early warning',
        lede: `The attendance and behavior signals of the ABC early-warning model for ${year}. Early warning: chronically absent (10%+ of days) and three or more incidents. Watch list: at risk of chronic absence (5% to under 10%) and three or more incidents. Course performance is left out until report-card grades are recorded.`,
        take: {
          headline: ew > 0 ? `${p.fmt('now', 'early_warning_students')} students are both chronically absent and repeatedly referred for discipline; ${p.fmt('now', 'watch_list_students')} more are on the watch list.` : `No student meets the early-warning definition this year, because none is chronically absent. ${p.fmt('now', 'watch_list_students')} students are on the watch list: approaching chronic absence with three or more incidents.`,
          action: { label: 'By grade', ask: `${ew > 0 ? 'Early-warning' : 'Watch-list'} students by grade` },
        },
        tiles: [
          p.tile('now', 'early_warning_students', 'Which students are early-warning students?', ew > 0 ? 'danger' : undefined),
          p.tile('now', 'watch_list_students', 'Which students are on the watch list?', 'warning'),
          p.tile('now', 'at_risk_of_chronic_absence', 'Which students are at risk of chronic absence?', 'warning'),
          p.tile('now2', 'repeat_referral_students', 'Which students have three or more incidents?'),
        ],
        prompts: ['Watch-list students by homeroom', 'How many students in grade 9 are at risk of chronic absence?'],
        blocks: [p.chart('grade', 'grade_level', `${svc.model.metrics[listMetric]!.label} by grade`, listMetric), studentsBlock(list, svc.model.metrics[listMetric]!.label, AGENT, 'view')],
        notice: svc.model.metrics.incidents!.caveat ? `Behavior signal: ${svc.model.metrics.incidents!.caveat} Almost every student has three or more incidents, so in this data the watch list is driven by attendance.` : undefined,
      };
    }
    case 'dq':
      return dataQuality(pool, svc);
  }
}

/** What the snapshot holds and what it leaves out, so nobody reads a gap as a zero. */
async function dataQuality(pool: Pool, svc: SemanticService): Promise<AppView> {
  const run = async <T>(sql: string) => ((await pool.query(sql)) as unknown as [T[]])[0];
  const counts = Object.fromEntries((await run<{ measure: string; value: number }>('SELECT measure, value FROM k12_source_count')).map((r) => [r.measure, Number(r.value)]));
  const [[b]] = (await pool.query('SELECT build_id, as_of_date, completed_at, extracted_at, source_server, source_database, notes FROM meta_build ORDER BY completed_at DESC LIMIT 1')) as unknown as [[{ build_id: string; as_of_date: string; completed_at: string; extracted_at: string; source_server: string; source_database: string; notes: { counts: Record<string, number> } | string }]];
  const notes = typeof b.notes === 'string' ? (JSON.parse(b.notes) as { counts: Record<string, number> }) : b.notes;
  const yearRows = await run<{ school_year: string; students: number; attendance: number; incidents: number; school_days: number }>(
    `SELECT e.school_year, COUNT(*) AS students,
       (SELECT COUNT(*) FROM k12f_attendance a WHERE a.year_id = e.year_id AND a.category <> 'non_member') AS attendance,
       (SELECT COUNT(DISTINCT i.incident_id) FROM k12_incident i WHERE i.year_id = e.year_id) AS incidents,
       (SELECT school_days FROM k12f_year_days d WHERE d.year_id = e.year_id) AS school_days
     FROM k12f_enrollment e GROUP BY e.year_id, e.school_year ORDER BY MIN(e.year_sort)`,
  );
  const [[dated]] = (await pool.query(
    `SELECT COUNT(DISTINCT incident_id) AS n, COUNT(DISTINCT CASE WHEN incident_date = t.d THEN incident_id END) AS on_top_day, MAX(t.d) AS top_day
     FROM k12_incident CROSS JOIN (SELECT incident_date AS d FROM k12_incident GROUP BY incident_date ORDER BY COUNT(DISTINCT incident_id) DESC LIMIT 1) t`,
  )) as unknown as [[{ n: number; on_top_day: number; top_day: string }]];
  const c = (n: number | undefined) => formatMetric(n ?? null, 'count');
  const findings: ListBlock = {
    id: newBlockId('dqf'),
    type: 'list',
    version: '1.0.0',
    title: 'What to know about this data',
    provenance: { agent: AGENT, sources: [{ kind: 'table', label: 'Rediker AdminPlus snapshot' }] },
    freshness: { kind: 'static' },
    data: {
      layout: 'list',
      items: [
        { id: 'marks', title: 'Report-card grades are almost empty', subtitle: `${c(notes.counts.mark)} graded marks out of ${c(counts.marks_total)} grade slots; GPA is set for ${c(counts.gpa_records_with_value)} of ${c(counts.gpa_records)} student-years.`, badge: { label: 'Gap', tone: 'danger' }, why: 'Grade, GPA, failing-course and honor-roll questions are refused rather than answered with zeros.' },
        { id: 'inc', title: 'Discipline is one bulk batch', subtitle: `${c(Number(dated.on_top_day))} of ${c(Number(dated.n))} incident records are dated ${String(dated.top_day).slice(0, 10)}. 2024-25, 2025-26 and 2026-27 hold largely the same incidents, so don't add them together.`, badge: { label: 'Caution', tone: 'warning' }, why: `Each year shows what AdminPlus holds for it; incidents are copied at year rollover. Entries repeated within a year are counted once, and ${c(counts.incidents_undated)} undated incidents were dropped. A single year is usable; totals across years and trends are not.` },
        { id: 'att', title: 'Attendance is exception-based and uneven by year', subtitle: 'AdminPlus records only absences, half days, tardies and days outside membership. Those days (code N) are excluded from absence. 2023-24 is almost all code N rows.', badge: { label: 'Note', tone: 'info' } },
        { id: 'cal', title: 'School calendars are incomplete', subtitle: 'School days per year are the calendar days with membership plus any day attendance was taken, so absence rates have a real denominator.', badge: { label: 'Note', tone: 'info' } },
        { id: 'pii', title: 'What DI does not take', subtitle: 'Passwords, photos, addresses, e-mail addresses, phone numbers, medical, IEP and fee fields are never extracted. Only whether a contact has an e-mail or phone is kept.', badge: { label: 'Privacy', tone: 'success' } },
      ],
    },
  };
  const table: Block = {
    id: newBlockId('dqy'),
    type: 'table',
    version: '1.0.0',
    title: 'What each school year holds',
    provenance: { agent: AGENT, sources: [{ kind: 'table', label: 'Rediker DI warehouse' }] },
    freshness: { kind: 'static' },
    data: {
      columns: [
        { field: 'year', headerName: 'School year', type: 'text', pinned: 'left' },
        { field: 'students', headerName: 'Students', type: 'count' },
        { field: 'days', headerName: 'School days', type: 'count' },
        { field: 'attendance', headerName: 'Attendance records', type: 'count' },
        { field: 'incidents', headerName: 'Incidents', type: 'count' },
      ],
      rows: yearRows.map((r) => ({ year: r.school_year, students: Number(r.students), days: Number(r.school_days), attendance: Number(r.attendance), incidents: Number(r.incidents) })),
      rowCount: yearRows.length,
    },
  };
  return {
    title: 'Data quality',
    lede: `Snapshot of ${b.source_database} on ${b.source_server}, extracted ${b.extracted_at.slice(0, 10)}, built ${b.completed_at.slice(0, 10)} (build ${b.build_id}, semantic model ${svc.model.version}).`,
    take: { headline: 'Enrolment, attendance, discipline, schedules and contacts are usable; report-card grades are not recorded in this school’s data.' },
    tiles: [
      { label: 'Student records', value: c(notes.counts.enrollment), detail: 'one per student per year' },
      { label: 'Attendance records', value: c(notes.counts.daily_attendance) },
      { label: 'Incident records, all years', value: c(Number(dated.n)), detail: `${c(notes.counts.incident)} incident-infraction rows` },
      { label: 'Graded marks', value: c(notes.counts.mark), tone: 'danger' },
    ],
    prompts: ['Is the data current?'],
    blocks: [findings, table],
  };
}

/** Home: the day's briefing, from the same governed figures. */
export async function k12Home(svc: SemanticService, ctx: ViewContext, who: { firstName: string; apps: readonly string[] }): Promise<Omit<HomeBriefing, 'build'>> {
  const p = new Page(svc, ctx);
  const year = svc.build.currentYear;
  await p.q('now', ['enrolled_students', 'attendance_rate', 'chronically_absent_students', 'at_risk_of_chronic_absence', 'incidents', 'watch_list_students', 'students_without_emergency_contact']);
  const prev = p.previousYear();
  if (prev) await p.q('prev', ['enrolled_students', 'attendance_rate', 'incidents'], [], [{ dimension: 'school_year', op: 'in', values: [prev] }]);
  const kpi = (metric: string, label?: string): KpiBlock => {
    const b = buildBlock({ type: 'kpi', result: 'now', metric, where: {}, title: label ?? svc.model.metrics[metric]!.label }, p.results, new Map(), AGENT, 'home') as KpiBlock;
    // A measure with a known gap (copied incidents) gets no comparison with last year: it would mislead.
    const before = prev && !svc.model.metrics[metric]!.caveat ? p.value('prev', metric) : null;
    const now = p.value('now', metric);
    if (before !== null && now !== null && prev) {
      const pct = svc.model.metrics[metric]!.format === 'percent_1';
      const change = pct ? now - before : before ? ((now - before) / Math.abs(before)) * 100 : 0;
      b.data.comparison = { label: `vs ${prev}`, value: Math.round(change * 10) / 10, unit: pct ? 'number' : 'percent', direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat', goodWhen: /incident|absen/.test(metric) ? 'down' : 'up' };
    }
    return b;
  };
  const figures = {
    id: newBlockId('hkg'),
    type: 'kpi_group' as const,
    version: '1.0.0',
    title: `${year} so far`,
    provenance: { agent: AGENT, operations: ['semantic.query'], sources: [] },
    freshness: { kind: 'static' as const },
    data: { layout: 'row' as const, items: [kpi('enrolled_students').data, kpi('attendance_rate').data, kpi('at_risk_of_chronic_absence').data, kpi('incidents').data] },
  };
  // A row links to its page only for someone who may open that page; the question beside it stays.
  const page = (app: string) => (who.apps.includes(app) ? { link: `/${app}` } : {});
  const needs: ListBlock = {
    id: newBlockId('hnd'),
    type: 'list',
    version: '1.0.0',
    title: 'Worth your attention',
    provenance: { agent: AGENT, operations: ['semantic.query'], sources: [] },
    freshness: { kind: 'static' },
    data: {
      layout: 'list',
      items: [
        { id: 'wl', title: agree(`${p.fmt('now', 'watch_list_students')} students on the watch list`), subtitle: 'Approaching chronic absence and three or more incidents this year', icon: 'alert', ...page('earlywarning'), badge: { label: 'Early warning', tone: 'danger' }, why: 'Attendance and behavior warning signs together are the strongest early predictor of disengagement in this data. No student is chronically absent yet; these are the closest.', actions: [{ label: 'Who are they?', link: `/c/new?q=${encodeURIComponent('Which students are on the watch list?')}` }] },
        { id: 'ar', title: agree(`${p.fmt('now', 'at_risk_of_chronic_absence')} students at risk of chronic absence`), subtitle: 'Absent 5% to under 10% of school days so far', icon: 'alert', ...page('attendance'), badge: { label: 'Attendance', tone: 'warning' }, actions: [{ label: 'By grade', link: `/c/new?q=${encodeURIComponent('Students at risk of chronic absence by grade')}` }] },
        { id: 'ec', title: agree(`${p.fmt('now', 'students_without_emergency_contact')} students without an emergency contact`), subtitle: 'No contact is marked as an emergency contact in AdminPlus', icon: 'alert', ...page('contacts'), badge: { label: 'Contacts', tone: 'warning' }, actions: [{ label: 'Who?', link: `/c/new?q=${encodeURIComponent('Which students have no emergency contact?')}` }] },
      ],
    },
  };
  const att = p.value('now', 'attendance_rate');
  return {
    greeting: `Good ${greetingTime()}, ${who.firstName}`,
    narrative: agree(`${ctx.purviewGrades ? `Your grades (${gradeList(ctx.purviewGrades)}) have` : `${svc.model.schoolName} has`} ${p.fmt('now', 'enrolled_students')} students enrolled in ${year}. Attendance is ${formatMetric(att, 'percent_1')}${prev && p.value('prev', 'attendance_rate') !== null ? `, against ${p.fmt('prev', 'attendance_rate')} in ${prev}` : ''}. ${(p.value('now', 'chronically_absent_students') ?? 0) > 0 ? `${p.fmt('now', 'chronically_absent_students')} students are chronically absent` : 'No student is chronically absent'}, and ${p.fmt('now', 'at_risk_of_chronic_absence')} ${(p.value('now', 'at_risk_of_chronic_absence') ?? 0) === 1 ? 'is' : 'are'} at risk of it.`),
    sections: [
      { id: 'attention', title: 'Needs attention', blocks: [needs] },
      { id: 'glance', title: `${year} at a glance`, blocks: [figures] },
    ],
    suggestions: ['Which students are at risk of chronic absence?', 'How does attendance compare with last year by grade?', 'What are the top infractions this year?', 'How many new students did we enroll this year?'],
  };
}

const greetingTime = () => {
  const h = new Date().getHours();
  return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
};
