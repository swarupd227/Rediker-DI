// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { agree, gradeList } from '../src/views.ts';

describe('sentences built from figures', () => {
  it.each([
    ['1 students are on the watch list.', '1 student is on the watch list.'],
    ['No student is chronically absent, and 0 are at risk of it.', 'No student is chronically absent, and none are at risk of it.'],
    ['691 students are enrolled; 0 are on the watch list.', '691 students are enrolled; none are on the watch list.'],
    ['0 students are on the watch list.', 'No students are on the watch list.'],
    ['This year. 0 students have no contact.', 'This year. No students have no contact.'],
    ['10 students are at risk and 2,750 students are enrolled.', '10 students are at risk and 2,750 students are enrolled.'],
    ['Attendance is 98.0% and 100 students are late.', 'Attendance is 98.0% and 100 students are late.'],
  ])('%s', (from, to) => {
    expect(agree(from)).toBe(to);
  });
  it('lists grades the way a person says them', () => {
    expect(gradeList(['9', '10', '11', '12'])).toBe('9, 10, 11 and 12');
    expect(gradeList(['9'])).toBe('9');
  });
});
