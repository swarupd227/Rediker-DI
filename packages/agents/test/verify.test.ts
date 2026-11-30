// @vitest-environment node
// The figure check on narratives. The first cases are sentences live Claude wrote that were wrongly
// removed on the deployed app; the rest make sure a typed figure is still removed.
import { describe, expect, it } from 'vitest';
import { verifyNarrative, type Governed, type Resolved } from '../src/answer.ts';

const governed: Governed = {
  years: ['2022-23', '2023-24', '2024-25', '2025-26', '2026-27', '2027-28'],
  grades: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'],
  percentThresholds: [10, 5],
  countThresholds: [3],
  caveats: ["Most incidents in this school's data share one date (13 May 2025), so trends by month are not meaningful."],
};
const refs = new Map<string, Resolved>(
  [['chronic', '0'], ['enrolled', '2,754'], ['at_risk', '1'], ['rate', '98.1%'], ['total', '2,754']].map(([id, text]) => [id!, { id: id!, text: text!, value: 0 }]),
);
const check = (s: string) => verifyNarrative(s, refs, [], governed);

describe('governed wording is kept', () => {
  it.each([
    '**{{chronic}}** of the {{enrolled}} students enrolled in 2026-27 are chronically absent, which means missing 10% or more of school days.',
    'Attendance is {{rate}} so far this year. {{at_risk}} student is at risk, with absences between 5% and 10% of school days.',
    'In 2026-27, {{total}} students are enrolled across grades 1 to 12.',
    'Grade 8 is the largest, ahead of grades 4 and 5.',
    '{{at_risk}} student is absent 5% to under 10% of days, below the 10% threshold.',
    '{{total}} students have 3 or more incidents in 2025–26.',
    'Most incidents share one date, 13 May 2025, so monthly trends mean little.',
    'Among 9th graders, attendance is {{rate}}.',
  ])('%s', (s) => {
    expect(check(s).removed).toEqual([]);
  });
});

describe('wording around figures', () => {
  const figures = new Map<string, Resolved>([['d', { id: 'd', text: '5', value: 5 }], ['a', { id: 'a', text: '1,205 days', value: 1205 }]]);
  it('says a repeated change figure once', () => {
    expect(verifyNarrative('This year it rose {{d}} by {{d}} compared with last year.', figures, [], governed).text).toBe('This year it rose by 5 compared with last year.');
  });
  it('does not repeat the unit of a days figure', () => {
    expect(verifyNarrative('Medical absence accounts for {{a}} days.', figures, [], governed).text).toBe('Medical absence accounts for 1,205 days.');
  });
});

describe('a typed figure is still removed', () => {
  it.each([
    'There are 2754 students enrolled.',
    'Attendance is 98.1% this year.',
    '12 students are chronically absent.',
    'Attendance fell by 10% this year.',
    'In grade 9, 12 students are at risk.',
    'Grades 9 and 10 have 47 students without a contact.',
    '5 students have no contacts.',
    '33 or more incidents were recorded.',
    'Grade 14 has {{total}} students.',
    'There were {{total}} students in 2030-31.',
    'The 10 students listed need a call.',
  ])('%s', (s) => {
    expect(check(s).removed).toHaveLength(1);
  });
  it('removes a sentence whose placeholder has no figure', () => {
    expect(check('There are {{missing}} students.').removed).toHaveLength(1);
  });
});
