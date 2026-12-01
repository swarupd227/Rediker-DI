// Student 360 and student search: one student's years at the school, attendance, behaviour, schedule
// and contacts, read from the warehouse under the viewer's grade purview. Code builds every block;
// nothing here goes to a model.
import type { AppView, Block, KpiGroupBlock, ListBlock, TableBlock } from '@rdi/block-schemas';
import type { Pool } from '@rdi/warehouse';
import { formatMetric, newBlockId } from './answer.ts';

const AGENT = 'Student 360';
const prov = (sources: string[]) => ({ agent: AGENT, operations: ['student.360'], sources: sources.map((s) => ({ kind: 'table' as const, label: `Rediker ${s}` })) });
const fresh = { kind: 'static' as const };

export interface StudentHit {
  enrollmentId: number;
  name: string;
  gradeLevel: string;
  homeroom: string;
  schoolYear: string;
}

type Q = <T>(sql: string, params?: unknown[]) => Promise<T[]>;
const q = (pool: Pool): Q => async <T>(sql: string, params: unknown[] = []) => ((await pool.query(sql, params)) as unknown as [T[]])[0];

/** Students whose name matches, in the current year first, within the purview. */
export async function searchStudents(pool: Pool, text: string, purviewGrades?: string[], limit = 8): Promise<StudentHit[]> {
  const words = text.trim().split(/\s+/).filter((w) => w.length >= 2).slice(0, 3);
  if (!words.length) return [];
  const where = words.map(() => '(e.first_name LIKE ? OR e.last_name LIKE ?)');
  const params: unknown[] = words.flatMap((w) => [`${w}%`, `${w}%`]);
  if (purviewGrades) {
    where.push(`e.grade_level IN (${purviewGrades.map(() => '?').join(', ') || "''"})`);
    params.push(...purviewGrades);
  }
  const rows = await q(pool)<{ enrollment_id: number; student_name: string; grade_level: string; homeroom: string; school_year: string }>(
    `SELECT e.enrollment_id, e.student_name, e.grade_level, e.homeroom, e.school_year FROM k12f_enrollment e
     WHERE ${where.join(' AND ')} AND e.year_sort = (SELECT MAX(e2.year_sort) FROM k12f_enrollment e2 WHERE e2.student_key = e.student_key)
     ORDER BY e.is_current_year DESC, e.last_name, e.first_name LIMIT ${Math.min(limit, 25)}`,
    params,
  );
  return rows.map((r) => ({ enrollmentId: r.enrollment_id, name: r.student_name, gradeLevel: r.grade_level, homeroom: r.homeroom, schoolYear: r.school_year }));
}

export class StudentNotFound extends Error {}

/** Attendance that wasn't taken in a year is not measured: shown as a dash, never as 0. */
const measured = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v));

/** The Student 360 page for one student-year (its enrolment id), as an AppView of blocks. */
export async function student360(pool: Pool, enrollmentId: number, purviewGrades?: string[]): Promise<AppView> {
  const run = q(pool);
  const [e] = await run<{ enrollment_id: number; student_key: string; student_name: string; first_name: string; school_year: string; grade_level: string; homeroom: string; gender: string; home_language: string; is_active: number; entry_date: string | null; withdrawal_date: string | null; birth_date: string | null }>(
    'SELECT enrollment_id, student_key, student_name, first_name, school_year, grade_level, homeroom, gender, home_language, is_active, entry_date, withdrawal_date, birth_date FROM k12f_enrollment WHERE enrollment_id = ?',
    [enrollmentId],
  );
  // Outside the purview reads as not found, so a page never says whether a student exists.
  if (!e || (purviewGrades && !purviewGrades.includes(e.grade_level))) throw new StudentNotFound();

  const [att] = await run<{ school_days: number; absence_days: number; tardies: number; unexcused_absence_days: number; absence_pct: number | null }>('SELECT school_days, absence_days, tardies, unexcused_absence_days, absence_pct FROM k12f_attendance_summary WHERE enrollment_id = ?', [enrollmentId]);
  const [beh] = await run<{ incidents: number; suspensions: number }>('SELECT incidents, suspensions FROM k12f_behavior_summary WHERE enrollment_id = ?', [enrollmentId]);
  const years = await run<{ enrollment_id: number; school_year: string; grade_level: string; homeroom: string; absence_days: number | null; absence_pct: number | null; tardies: number | null; incidents: number; is_active: number }>(
    `SELECT e.enrollment_id, e.school_year, e.grade_level, e.homeroom, a.absence_days, a.absence_pct, a.tardies, COALESCE(b.incidents, 0) AS incidents, e.is_active
     FROM k12f_enrollment e LEFT JOIN k12f_attendance_summary a ON a.enrollment_id = e.enrollment_id LEFT JOIN k12f_behavior_summary b ON b.enrollment_id = e.enrollment_id
     WHERE e.student_key = ? ORDER BY e.year_sort`,
    [e.student_key],
  );
  const absences = await run<{ day_date: string; code_description: string; excused: string; category: string }>("SELECT day_date, code_description, excused, category FROM k12f_attendance WHERE enrollment_id = ? AND category <> 'non_member' ORDER BY day_date DESC LIMIT 12", [enrollmentId]);
  const incidents = await run<{ incident_id: number; incident_date: string; infraction: string; actions: string | null }>(
    `SELECT i.incident_id, i.incident_date, i.infraction, GROUP_CONCAT(DISTINCT x.action ORDER BY x.action SEPARATOR '; ') AS actions
     FROM k12f_incident i LEFT JOIN k12f_incident_action x ON x.incident_id = i.incident_id WHERE i.enrollment_id = ? GROUP BY i.incident_id, i.incident_date, i.infraction ORDER BY i.incident_date DESC, i.incident_id DESC LIMIT 12`,
    [enrollmentId],
  );
  const schedule = await run<{ course: string; section_name: string; teacher: string; room: string | null; department: string }>(
    'SELECT s.course, s.section_name, s.teacher, s.room, s.department FROM k12_roster r JOIN k12f_section s ON s.section_id = r.section_id WHERE r.enrollment_id = ? ORDER BY s.department, s.course',
    [enrollmentId],
  );
  const contacts = await run<{ first_name: string; last_name: string; relationship: string | null; is_primary: number; is_emergency: number; has_email: number; has_phone: number; portal_access: number }>(
    'SELECT c.first_name, c.last_name, sc.relationship, sc.is_primary, sc.is_emergency, c.has_email, c.has_phone, sc.portal_access FROM k12_student_contact sc JOIN k12_contact c ON c.contact_id = sc.contact_id WHERE sc.enrollment_id = ? ORDER BY sc.is_primary DESC, sc.is_emergency DESC',
    [enrollmentId],
  );

  const absencePct = att?.absence_pct ?? null;
  const chronic = absencePct !== null && absencePct >= 10;
  const kpis: KpiGroupBlock = {
    id: newBlockId('s3k'),
    type: 'kpi_group',
    version: '1.0.0',
    title: `${e.school_year} at a glance`,
    provenance: prov(['OfficeDailyAttendance', 'Incidents', 'MasterCalendar']),
    freshness: fresh,
    data: {
      layout: 'row',
      items: [
        { label: 'Days absent', value: measured(att?.absence_days), unit: 'number', format: { decimals: 1 } },
        { label: '% of school days absent', value: absencePct === null ? null : Math.round(Number(absencePct) * 10) / 10, unit: 'percent', format: { decimals: 1 } },
        { label: 'Tardies', value: measured(att?.tardies), unit: 'count', format: { decimals: 0 } },
        { label: 'Discipline incidents', value: Number(beh?.incidents ?? 0), unit: 'count', format: { decimals: 0 } },
      ],
    },
  };
  const history: TableBlock = {
    id: newBlockId('s3y'),
    type: 'table',
    version: '1.0.0',
    title: 'Years at the school',
    provenance: prov(['Student', 'Gradelevel', 'APYear']),
    freshness: fresh,
    data: {
      columns: [
        { field: 'year', headerName: 'School year', type: 'text', pinned: 'left' },
        { field: 'grade', headerName: 'Grade', type: 'text' },
        { field: 'homeroom', headerName: 'Homeroom', type: 'text' },
        { field: 'absent', headerName: 'Days absent', type: 'number' },
        { field: 'pct', headerName: '% absent', type: 'percent' },
        { field: 'tardies', headerName: 'Tardies', type: 'count' },
        { field: 'incidents', headerName: 'Incidents', type: 'count' },
      ],
      rows: years.map((y) => ({ year: y.school_year, grade: y.grade_level, homeroom: y.homeroom, absent: measured(y.absence_days), pct: y.absence_pct === null ? null : Math.round(Number(y.absence_pct) * 10) / 10, tardies: measured(y.tardies), incidents: Number(y.incidents) })),
      rowCount: years.length,
      rowActions: years.map((y) => (y.enrollment_id === enrollmentId ? {} : { link: `/students/${y.enrollment_id}` })),
    },
  };
  const list = (id: string, title: string, items: ListBlock['data']['items'], sources: string[]): ListBlock => ({ id: newBlockId(id), type: 'list', version: '1.0.0', title, provenance: prov(sources), freshness: fresh, data: { items, layout: 'list' } });
  const blocks: Block[] = [
    kpis,
    history,
    list(
      's3a',
      'Recent attendance',
      absences.map((a, i) => ({ id: `a${i}`, title: a.code_description, meta: a.day_date, badge: { label: a.excused, tone: a.excused === 'Unexcused' ? 'warning' : 'neutral' } })),
      ['OfficeDailyAttendance', 'Attendancecode'],
    ),
    list(
      's3i',
      'Recent incidents',
      incidents.map((x) => ({ id: `i${x.incident_id}`, title: x.infraction, subtitle: x.actions ?? 'No action recorded', meta: x.incident_date })),
      ['Incidents', 'IncidentInfractions', 'IncidentActions'],
    ),
    {
      id: newBlockId('s3s'),
      type: 'table',
      version: '1.0.0',
      title: `Schedule, ${e.school_year}`,
      provenance: prov(['SectionStudent', 'Section', 'Course', 'Staff']),
      freshness: fresh,
      data: {
        columns: [
          { field: 'course', headerName: 'Course', type: 'text', pinned: 'left' },
          { field: 'section', headerName: 'Section', type: 'text' },
          { field: 'teacher', headerName: 'Teacher', type: 'text' },
          { field: 'room', headerName: 'Room', type: 'text' },
        ],
        rows: schedule.map((s) => ({ course: s.course, section: s.section_name, teacher: s.teacher, room: s.room ?? '' })),
        rowCount: schedule.length,
      },
    },
    list(
      's3c',
      'Family and contacts',
      contacts.map((c, i) => ({
        id: `c${i}`,
        title: [c.first_name, c.last_name].filter(Boolean).join(' ') || 'Unnamed contact',
        subtitle: [c.relationship, c.is_primary ? 'Primary' : null, c.is_emergency ? 'Emergency contact' : null, c.portal_access ? 'Portal access' : null].filter(Boolean).join(' · ') || undefined,
        meta: [c.has_email ? 'E-mail on file' : 'No e-mail', c.has_phone ? 'Phone on file' : 'No phone'].join(' · '),
      })),
      ['StudentContact', 'Contact', 'Relationship'],
    ),
  ];
  const firstYear = years[0]?.school_year;
  return {
    title: e.student_name,
    lede: `Grade ${e.grade_level} · Homeroom ${e.homeroom} · ${e.school_year}${e.is_active ? '' : ' · Withdrawn'}${firstYear && firstYear !== e.school_year ? ` · At the school since ${firstYear}` : ''}`,
    take: {
      headline: chronic
        ? `${e.first_name} has missed ${formatMetric(absencePct, 'percent_1')} of school days this year, which is chronic absence${(beh?.incidents ?? 0) >= 3 ? `, and has ${formatMetric(Number(beh!.incidents), 'count')} discipline incidents` : ''}.`
        : (beh?.incidents ?? 0) >= 3
          ? `${e.first_name} has ${formatMetric(Number(beh!.incidents), 'count')} discipline incidents this year; attendance is ${absencePct === null ? 'not recorded' : `${formatMetric(100 - absencePct, 'percent_1')}`}.`
          : `${e.first_name}'s attendance is ${absencePct === null ? 'not recorded' : formatMetric(100 - absencePct, 'percent_1')} this year, with ${formatMetric(Number(beh?.incidents ?? 0), 'count')} discipline ${beh?.incidents === 1 ? 'incident' : 'incidents'}.`,
      action: chronic ? { label: 'Compare with the grade', ask: `What is the chronic absence rate in grade ${e.grade_level}?` } : undefined,
    },
    tiles: [],
    prompts: [`How does grade ${e.grade_level} attendance compare with other grades?`, `Which students in grade ${e.grade_level} are chronically absent?`],
    blocks,
    notice: contacts.length ? undefined : 'No parent, guardian or other contact is on file for this student.',
  };
}
