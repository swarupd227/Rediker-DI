import { describe, expect, it } from 'vitest';
import type { SemanticService } from '@rdi/semantic';
import { eligibleOwners, followUpRequest, NothingToFollowUp, proposeFollowUp, type Assignee } from '../src/tasks.ts';
import { specialistFor } from '../src/specialists.ts';

const people: Assignee[] = [
  { id: 'head', name: 'Head', title: 'Head of School', canFollowUp: true },
  { id: 'reg', name: 'Reg', title: 'Registrar', canFollowUp: true },
  { id: 'hs', name: 'HS', title: 'High School Counselor', purviewGrades: ['9', '10', '11', '12'], canFollowUp: true },
  { id: 'it', name: 'IT', title: 'DI Administrator', canFollowUp: false },
];

const semantic = (grades: string[]) =>
  ({ students: async () => ({ total: grades.length, year: '2026-27', students: grades.map((g, i) => ({ enrollmentId: i + 1, name: `Student ${i}`, gradeLevel: g })) }), dimensionValues: {} }) as unknown as SemanticService;

describe('follow-up requests', () => {
  it('reads the group and grade asked for', () => {
    expect(followUpRequest('Create a follow-up for the watch list students')).toEqual({ set: 'watch_list', grades: undefined });
    expect(followUpRequest('Make a contact list for grade 9 students without an emergency contact')).toEqual({ set: 'no_emergency_contact', grades: ['9'] });
    expect(followUpRequest('Create a task for the football team')).toEqual({ set: null, grades: undefined });
    expect(followUpRequest('How many students are on the watch list?')).toBeNull();
  });

  it('proposes, never creates, and picks an owner who may see every student', async () => {
    const t = await proposeFollowUp(semantic(['11']), people, { id: 'head', name: 'Head' }, { set: 'watch_list' });
    expect(t).toMatchObject({ status: 'proposed', ownerId: 'hs', total: 1 });
    const mixed = await proposeFollowUp(semantic(['3', '11']), people, { id: 'head', name: 'Head' }, { set: 'watch_list' });
    expect(mixed.ownerId).not.toBe('hs');
    const contacts = await proposeFollowUp(semantic(['11']), people, { id: 'head', name: 'Head' }, { set: 'no_emergency_contact' });
    expect(contacts.ownerId).toBe('reg');
    expect(eligibleOwners(people, ['3']).map((p) => p.id)).toEqual(['head', 'reg']);
  });

  it('says so when nobody is in the group', async () => {
    await expect(proposeFollowUp(semantic([]), people, { id: 'head', name: 'Head' }, { set: 'chronic' })).rejects.toThrow(NothingToFollowUp);
  });
});

describe('specialists', () => {
  it('are picked from the question’s words', () => {
    expect(specialistFor('What is our attendance rate?')?.name).toBe('Attendance');
    expect(specialistFor('Top infractions this year')?.name).toBe('Behavior');
    expect(specialistFor('How many new students did we enroll?')?.name).toBe('Enrollment');
    expect(specialistFor('Who is on the watch list?')?.name).toBe('Student Support');
    expect(specialistFor('What is the average GPA?')).toBeNull();
  });
});
