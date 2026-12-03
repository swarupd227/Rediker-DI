import { describe, expect, it } from 'vitest';
import type { FollowUpTask } from '@rdi/block-schemas';
import { PERSONAS } from '../src/personas.ts';
import { decide, maySee, taskNotifications, Tasks } from '../src/tasks.ts';

const { principal, hs_counselor: hs, ms_lead: ms, it_admin: it_, dean } = PERSONAS as Record<string, (typeof PERSONAS)[string]>;
const task: FollowUpTask = { id: 'tsk_1', status: 'proposed', set: 'watch_list', title: 'Follow up', year: '2026-27', total: 1, students: [{ enrollmentId: 1, name: 'A', grade: '11' }], grades: ['11'], ownerId: hs!.id, ownerName: hs!.name, due: '2026-12-10', requestedById: dean!.id, requestedByName: dean!.name, createdAt: '2026-12-03T10:00:00.000Z' };

describe('follow-up tasks', () => {
  it('are visible only to those involved whose grades cover the students', () => {
    expect([principal, dean, hs, ms, it_].map((p) => maySee(p!, task))).toEqual([true, true, true, false, false]);
  });

  it('become a task only through an approval by the requester or the Head of School', () => {
    expect(decide(hs!, task, { action: 'approve' })).toBe('forbidden');
    expect(decide(dean!, task, { action: 'done' })).toBe('forbidden');
    expect(decide(dean!, task, { action: 'approve', ownerId: ms!.id })).toBe('invalid');
    expect(decide(dean!, task, { action: 'approve', due: 'soon' })).toBe('invalid');
    const open = decide(principal!, task, { action: 'approve' }) as FollowUpTask;
    expect(open).toMatchObject({ status: 'open', decidedByName: principal!.name });
    expect(decide(hs!, open, { action: 'done' })).toMatchObject({ status: 'done' });
    expect(decide(principal!, open, { action: 'approve' })).toBe('forbidden');
  });

  it('notify whoever has something to do', async () => {
    const store = new Tasks();
    await store.save(task);
    expect(taskNotifications(dean!, await store.all(), new Set())[0]?.title).toBe('Waiting for your approval');
    expect(taskNotifications(hs!, await store.all(), new Set())).toEqual([]);
    await store.save({ ...task, status: 'open' });
    expect(taskNotifications(hs!, await store.all(), new Set())[0]?.title).toBe('A task was given to you');
  });
});
