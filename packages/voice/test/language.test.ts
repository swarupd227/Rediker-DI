// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normaliseTranscript, sentences, speakable } from '../src/index.ts';

const n = (s: string) => normaliseTranscript(s).normalised;

describe('spoken school language (spec 7.7)', () => {
  it('turns quantities into numerals', () => {
    expect(n('students absent more than ten days')).toBe('Students absent more than 10 days');
    expect(n('fees over two point five thousand dollars')).toBe('Fees over $2,500');
    expect(n('students with three plus incidents')).toBe('Students with 3+ incidents');
    expect(n('absences in q three')).toBe('Absences in Q3');
  });

  it('says grade levels the way the data names them', () => {
    expect(n('ninth grade attendance')).toBe('Grade 9 attendance');
    expect(n('how many ninth graders are absent')).toBe('How many grade 9 students are absent');
    expect(n('chronic absence in grade nine')).toBe('Chronic absence in grade 9');
    expect(n('kinder enrollment')).toBe('Kindergarten enrollment');
    expect(n('pre k students')).toBe('Pre-K students');
  });

  it('writes school years and homerooms as codes', () => {
    expect(n('attendance for twenty twenty-six twenty-seven')).toBe('Attendance for 2026-27');
    expect(n('enrollment from 2025 to 2026')).toBe('Enrollment from 2025-26');
    expect(n('students in homeroom nine b')).toBe('Students in homeroom 9B');
  });

  it('rejoins acronyms the recogniser splits', () => {
    expect(n('students with a g p a under two')).toBe('Students with a GPA under two');
    expect(n('how many students have an i e p')).toBe('How many students have an IEP');
  });

  it('leaves ordinary words alone', () => {
    expect(n('show me the one in homeroom with Ms Ortiz')).toBe('Show me the one in homeroom with Ms Ortiz');
  });

  it('flags spoken student numbers for an on-screen lookup and keeps only four digits', () => {
    const r = normaliseTranscript('show student four five two one');
    expect(r.normalised).toBe('Show student …4521');
    expect(r.identifiers).toEqual([{ kind: 'student', last4: '4521' }]);
    expect(normaliseTranscript('student number 20261234 attendance').normalised).toBe('Student …1234 attendance');
  });

  it('removes SSNs and card numbers before anything is stored (spec 7.9)', () => {
    const r = normaliseTranscript('her social is 123-45-6789 and card 4111 1111 1111 1111');
    expect(r.text).not.toMatch(/6789|4111/);
    expect(r.redactions).toEqual(['SSN', 'CARD']);
  });
});

describe('text for listening (spec 7.11)', () => {
  it('says figures as words and never reads identifiers in full', () => {
    expect(speakable('Attendance is **95.8%**, up **0.4%**.')).toBe('Attendance is 95.8 percent, up 0.4 percent.');
    expect(speakable('Maya Chen (…4521) missed 12 days, 3+ incidents.')).toBe('Maya Chen ending in 4521 missed 12 days, 3 plus incidents.');
    expect(speakable('Incident **#88227** this week.')).toBe('Incident number 88227 this week.');
    expect(speakable('4 students, **$790.00** in fees, and $12.50 more.')).toBe('4 students, 790 dollars in fees, and 12.50 dollars more.');
    expect(speakable('Student 20261234')).toBe('Student ending in 1234');
  });

  it('splits sentences for captions', () => {
    expect(sentences('One thing. Two things! 3 more?')).toEqual(['One thing.', 'Two things!', '3 more?']);
    expect(sentences('Left out: J. Ortiz, for now. Next.')).toEqual(['Left out: J. Ortiz, for now.', 'Next.']);
  });
});
