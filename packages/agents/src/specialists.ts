// The school specialists. The Concierge picks one in code from the question's words; each runs on the
// same governed engine as Analytics Q&A (same tools, same figure checks) with its own domain guidance.

export interface Specialist {
  name: string;
  asks: RegExp;
  guidance: string;
}

export const SPECIALISTS: Specialist[] = [
  {
    name: 'Student Support',
    asks: /\b(watch[- ]?list|early[- ]warning|emergency contacts?|guardians?|family contacts?|students? support|counsell?or)\b/i,
    guidance: 'You look after students who may need support: early warning, the watch list and family contacts. When you name a group of students, offer to show who they are. A person can ask DI to create a follow-up for that group, which waits for approval.',
  },
  {
    name: 'Attendance',
    asks: /\b(attendance|absen(t|ce|ces|tee|teeism)|tard(y|ies)|unexcused|present)\b/i,
    guidance: 'You know attendance. AdminPlus records exceptions only, and some years have no attendance taken: say a year has no figure rather than treating it as zero. Chronic absence is 10% or more of school days; at risk is 5% to under 10%.',
  },
  {
    name: 'Behavior',
    asks: /\b(incidents?|infractions?|behaviou?r|discipline|suspen(ded|sions?)|detentions?|referrals?)\b/i,
    guidance: 'You know discipline. Several school years hold largely the same incidents copied at year rollover: never add those years together or describe a trend across them.',
  },
  {
    name: 'Enrollment',
    asks: /\b(enrol+(ed|ment|ments|ling)?|withdr(awn|ew|awals?)|re-?enrol+\w*|retention|new students?|class size|sections?)\b/i,
    guidance: 'You know enrolment, withdrawals, re-enrolment and class sizes. Count each student once per school year.',
  },
];

export const specialistFor = (question: string): Specialist | null => SPECIALISTS.find((s) => s.asks.test(question)) ?? null;
