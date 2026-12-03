// Follow-up tasks in the app schema (rdi_app.app_task), and who may see and change each one.
import { eligibleOwners, type Assignee, type TaskStore } from '@rdi/agents';
import type { AppNotification, FollowUpTask } from '@rdi/block-schemas';
import type { Pool } from '@rdi/warehouse';
import { PERSONAS, type PersonaDef } from './personas.ts';

export const assignees = (): Assignee[] => Object.values(PERSONAS).map((p) => ({ id: p.id, name: p.name, title: p.title, purviewGrades: p.purviewGrades, canFollowUp: p.apps.includes('students') }));

export class Tasks implements TaskStore {
  private readonly memory = new Map<string, FollowUpTask>();

  constructor(private readonly pool?: Pool) {}

  async save(task: FollowUpTask) {
    if (!this.pool) return void this.memory.set(task.id, structuredClone(task));
    await this.pool.query('INSERT INTO app_task (id, at, status, record) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE status = VALUES(status), record = VALUES(record)', [task.id, task.createdAt.slice(0, 23).replace('T', ' '), task.status, JSON.stringify(task)]);
  }

  async get(id: string) {
    if (!this.pool) return structuredClone(this.memory.get(id) ?? null);
    const [rows] = (await this.pool.query('SELECT record FROM app_task WHERE id = ?', [id])) as unknown as [{ record: FollowUpTask | string }[]];
    return rows[0] ? parse(rows[0].record) : null;
  }

  async all() {
    if (!this.pool) return [...this.memory.values()].map((t) => structuredClone(t)).reverse();
    const [rows] = (await this.pool.query('SELECT record FROM app_task ORDER BY at DESC LIMIT 200')) as unknown as [{ record: FollowUpTask | string }[]];
    return rows.map((r) => parse(r.record));
  }
}

const parse = (r: FollowUpTask | string) => (typeof r === 'string' ? (JSON.parse(r) as FollowUpTask) : r);

const isHead = (p: PersonaDef) => p === PERSONAS.principal;
const maySeeStudents = (p: PersonaDef, t: FollowUpTask) => p.apps.includes('students') && (!p.purviewGrades || t.grades.every((g) => p.purviewGrades!.includes(g)));

/** The requester, the owner and the Head of School, and only while their grades cover every student on it. */
export const maySee = (p: PersonaDef, t: FollowUpTask) => maySeeStudents(p, t) && (isHead(p) || t.requestedById === p.id || t.ownerId === p.id);
export const mayDecide = (p: PersonaDef, t: FollowUpTask) => maySee(p, t) && t.status === 'proposed' && (isHead(p) || t.requestedById === p.id);
export const mayComplete = (p: PersonaDef, t: FollowUpTask) => maySee(p, t) && t.status === 'open' && (isHead(p) || t.ownerId === p.id);

export const forPerson = (p: PersonaDef, t: FollowUpTask) => ({
  ...t,
  canDecide: mayDecide(p, t),
  canComplete: mayComplete(p, t),
  owners: mayDecide(p, t) ? eligibleOwners(assignees(), t.grades).map((o) => ({ id: o.id, name: o.name })) : undefined,
});

export type TaskAction = { action: 'approve' | 'reject' | 'done'; ownerId?: string; due?: string };

/** The task after a person's decision, or why it is refused. */
export function decide(p: PersonaDef, t: FollowUpTask, req: TaskAction, now = new Date()): FollowUpTask | 'forbidden' | 'invalid' {
  if (req.action === 'done') return mayComplete(p, t) ? { ...t, status: 'done', doneAt: now.toISOString(), doneByName: p.name } : 'forbidden';
  if (!mayDecide(p, t)) return 'forbidden';
  const decided = { ...t, decidedByName: p.name, decidedAt: now.toISOString() };
  if (req.action === 'reject') return { ...decided, status: 'rejected' };
  if (req.action !== 'approve') return 'invalid';
  const owner = eligibleOwners(assignees(), t.grades).find((o) => o.id === (req.ownerId ?? t.ownerId));
  const due = req.due ?? t.due;
  if (!owner || !/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due))) return 'invalid';
  return { ...decided, status: 'open', ownerId: owner.id, ownerName: owner.name, due };
}

/** What is waiting for this person: proposals to decide, and tasks given to them. */
export function taskNotifications(p: PersonaDef, tasks: FollowUpTask[], read: ReadonlySet<string>): AppNotification[] {
  return tasks.flatMap((t) => {
    const waiting = mayDecide(p, t);
    const mine = t.status === 'open' && t.ownerId === p.id && maySee(p, t);
    if (!waiting && !mine) return [];
    const id = `${t.id}:${t.status}`;
    return [{ id, group: 'agent_runs' as const, title: waiting ? 'Waiting for your approval' : 'A task was given to you', detail: t.title, at: t.decidedAt ?? t.createdAt, read: read.has(id), link: '/todos' }];
  });
}
