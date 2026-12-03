// Follow-up tasks (the one thing DI creates). An agent or a person proposes; nothing becomes a task
// until a person approves it, and DI never writes to AdminPlus. Which students a task is about comes
// from a governed metric under the requester's grades, in code: names never reach a model.
import { randomBytes } from 'node:crypto';
import type { FollowUpSet, FollowUpTask } from '@rdi/block-schemas';
import type { SemanticService } from '@rdi/semantic';

export const FOLLOW_UP_SETS: Record<FollowUpSet, { metric: string; title: string; contact: boolean; asks: RegExp }> = {
  watch_list: { metric: 'watch_list_students', title: 'Follow up with watch-list students', contact: false, asks: /watch[- ]?list/i },
  at_risk: { metric: 'at_risk_of_chronic_absence', title: 'Follow up with students at risk of chronic absence', contact: false, asks: /at[- ]risk|attendance|absen/i },
  chronic: { metric: 'chronically_absent_students', title: 'Follow up with chronically absent students', contact: false, asks: /chronic(ally)?[- ]absen/i },
  no_emergency_contact: { metric: 'students_without_emergency_contact', title: 'Add missing emergency contacts', contact: true, asks: /emergency contact|contact (list|clean|gap)/i },
};

/** Someone a task can be given to, with the grades they may see (undefined is every grade). */
export interface Assignee {
  id: string;
  name: string;
  title: string;
  purviewGrades?: string[];
  canFollowUp: boolean;
}

export interface TaskStore {
  save(task: FollowUpTask): Promise<void>;
  get(id: string): Promise<FollowUpTask | null>;
  all(): Promise<FollowUpTask[]>;
}

export class NothingToFollowUp extends Error {}

const covers = (a: Assignee, grades: string[]) => !a.purviewGrades || grades.every((g) => a.purviewGrades!.includes(g));

/** Who may be given these students: anyone who works with students and may see every one of their grades. */
export const eligibleOwners = (people: Assignee[], grades: string[]) => people.filter((p) => p.canFollowUp && covers(p, grades));

/** Contact gaps go to the registrar; students go to the narrowest person whose grades hold all of them. */
function defaultOwner(people: Assignee[], grades: string[], contact: boolean): Assignee | undefined {
  const eligible = eligibleOwners(people, grades);
  return (
    eligible.find((p) => (contact ? /registrar/i.test(p.title) : p.purviewGrades !== undefined)) ??
    eligible.find((p) => /dean/i.test(p.title)) ??
    eligible[0]
  );
}

export async function proposeFollowUp(
  semantic: SemanticService,
  people: Assignee[],
  who: { id: string; name: string; purviewGrades?: string[] },
  req: { set: FollowUpSet; grades?: string[] },
  now = new Date(),
): Promise<FollowUpTask> {
  const set = FOLLOW_UP_SETS[req.set];
  const list = await semantic.students(
    { metric: set.metric, filters: req.grades?.length ? [{ dimension: 'grade_level', values: req.grades }] : [], limit: 200 },
    { purviewGrades: who.purviewGrades, canViewSql: false },
  );
  if (!list.total) throw new NothingToFollowUp(`No students are in that group for ${list.year}.`);
  const students = list.students.map((s) => ({ enrollmentId: s.enrollmentId, name: s.name, grade: s.gradeLevel }));
  const grades = [...new Set(students.map((s) => s.grade))];
  // A longer list than is shown may hold other grades, so use every grade the requester could reach.
  const reach = list.total > students.length ? (req.grades ?? who.purviewGrades ?? semantic.dimensionValues.grade_level ?? grades) : grades;
  const owner = defaultOwner(people, reach, set.contact);
  return {
    id: `tsk_${randomBytes(9).toString('hex')}`,
    status: 'proposed',
    set: req.set,
    title: `${set.title}${req.grades?.length ? ` (grade ${req.grades.join(', ')})` : ''}`,
    year: list.year,
    total: list.total,
    students,
    grades: reach,
    ownerId: owner?.id ?? who.id,
    ownerName: owner?.name ?? who.name,
    due: new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10),
    requestedById: who.id,
    requestedByName: who.name,
    createdAt: now.toISOString(),
  };
}

const ACTION = /\b(create|make|add|set ?up|draft|propose|prepare|open|assign|start)\b.{0,60}\b(follow[- ]?ups?|tasks?|to-?dos?|outreach|contact (list|clean[- ]?up))\b/i;

/** "Create a follow-up for the grade 9 students without an emergency contact": the group and grades asked for. */
export function followUpRequest(text: string): { set: FollowUpSet | null; grades?: string[] } | null {
  if (!ACTION.test(text)) return null;
  const set = (['no_emergency_contact', 'chronic', 'watch_list', 'at_risk'] as FollowUpSet[]).find((k) => FOLLOW_UP_SETS[k].asks.test(text)) ?? null;
  const grade = /\bgrade\s+(\d{1,2})\b/i.exec(text)?.[1];
  return { set, grades: grade ? [grade] : undefined };
}
