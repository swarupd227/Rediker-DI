// Golden questions for Rediker DI, by persona. Each says which metric the answer must use (or that it
// must refuse), so a change to the catalog or the agent that answers the wrong measure fails here.
type Outcome = 'answer' | 'unmatched' | 'not_supported' | 'no_access' | 'clarify';

export interface EvalCase {
  id: string;
  persona: string;
  question: string;
  /** The outcome the turn must end with (any of, when more than one is right). */
  outcome: Outcome | Outcome[];
  /** A metric the turn must query or list (any of). */
  metric?: string[];
  /** A dimension the first query must group by. */
  by?: string;
  /** Text the answer must contain (case-insensitive). */
  says?: RegExp;
  /** The route must be Student 360. */
  student?: boolean;
  /** The specialist (or agent) the Concierge must hand the question to. */
  agent?: string;
}

export const GOLDEN: EvalCase[] = [
  // Head of School
  { id: 'enrol-total', persona: 'principal', question: 'How many students do we have?', outcome: 'answer', metric: ['enrolled_students'] },
  { id: 'enrol-grade', persona: 'principal', question: 'How many students are enrolled by grade?', outcome: 'answer', metric: ['enrolled_students'], by: 'grade_level' },
  { id: 'enrol-years', persona: 'principal', question: 'How has enrollment changed over the years?', outcome: 'answer', metric: ['enrolled_students'], by: 'school_year' },
  { id: 'new', agent: 'Enrollment', persona: 'principal', question: 'How many new students did we enroll this year?', outcome: 'answer', metric: ['new_students'] },
  { id: 'withdrawn', agent: 'Enrollment', persona: 'registrar', question: 'How many students withdrew this year?', outcome: 'answer', metric: ['withdrawn_students'] },
  { id: 'retention', agent: 'Enrollment', persona: 'principal', question: 'What is our re-enrolment rate by grade?', outcome: 'answer', metric: ['retention_rate'], by: 'grade_level' },
  { id: 'att-rate', agent: 'Attendance', persona: 'principal', question: 'What is our attendance rate?', outcome: 'answer', metric: ['attendance_rate'] },
  { id: 'att-grade', agent: 'Attendance', persona: 'principal', question: 'Attendance rate by grade', outcome: 'answer', metric: ['attendance_rate'], by: 'grade_level' },
  { id: 'chronic', persona: 'principal', question: 'How many students are chronically absent?', outcome: 'answer', metric: ['chronically_absent_students', 'chronic_absence_rate'] },
  { id: 'at-risk-who', persona: 'principal', question: 'Which students are at risk of chronic absence?', outcome: 'answer', metric: ['at_risk_of_chronic_absence'] },
  { id: 'tardy-month', agent: 'Attendance', persona: 'principal', question: 'Show tardies by month', outcome: 'answer', metric: ['tardies'], by: 'month' },
  { id: 'absent-code', persona: 'principal', question: 'Days absent by attendance code', outcome: 'answer', metric: ['days_absent'], by: 'attendance_code' },
  { id: 'unexcused', agent: 'Attendance', persona: 'principal', question: 'How many unexcused days absent this year?', outcome: 'answer', metric: ['unexcused_days_absent'] },
  { id: 'last-year', agent: 'Attendance', persona: 'principal', question: 'What was the attendance rate last year?', outcome: 'answer', metric: ['attendance_rate'], says: /2025-26/ },
  // Dean of Students
  { id: 'incidents', agent: 'Behavior', persona: 'dean', question: 'How many discipline incidents this year?', outcome: 'answer', metric: ['incidents'] },
  { id: 'infractions', agent: 'Behavior', persona: 'dean', question: 'What are the top infractions?', outcome: 'answer', metric: ['incidents'], by: 'infraction' },
  { id: 'suspensions', agent: 'Behavior', persona: 'dean', question: 'How many suspensions by grade?', outcome: 'answer', metric: ['suspensions'], by: 'grade_level' },
  { id: 'repeat-who', persona: 'dean', question: 'Which students have three or more incidents?', outcome: 'answer', metric: ['repeat_referral_students'] },
  { id: 'watch', agent: 'Student Support', persona: 'dean', question: 'Which students are on the watch list?', outcome: 'answer', metric: ['watch_list_students'] },
  // Registrar
  { id: 'no-emergency', agent: 'Student Support', persona: 'registrar', question: 'Which students have no emergency contact?', outcome: 'answer', metric: ['students_without_emergency_contact'] },
  { id: 'no-emergency-g9', agent: 'Student Support', persona: 'registrar', question: 'Which students have no emergency contact in grade 9?', outcome: 'answer', metric: ['students_without_emergency_contact'], says: /Grade level is 9/ },
  { id: 'no-email', persona: 'registrar', question: 'How many students have no guardian email by grade?', outcome: 'answer', metric: ['students_without_guardian_email'], by: 'grade_level' },
  // Academics: the gap is said, never filled with zeros
  { id: 'class-size', agent: 'Enrollment', persona: 'principal', question: 'What is the average class size by department?', outcome: 'answer', metric: ['average_class_size'], by: 'department' },
  { id: 'gpa', persona: 'principal', question: 'What is the average GPA?', outcome: ['answer', 'unmatched'], metric: ['graded_marks'], says: /not recorded|can(not|.t) be answered|almost empty|very few graded/i },
  // Refusals
  { id: 'test-scores', persona: 'principal', question: 'What are our SAT test scores?', outcome: 'unmatched' },
  { id: 'tuition', persona: 'principal', question: 'How much tuition did we collect?', outcome: 'unmatched' },
  { id: 'write', persona: 'registrar', question: 'Mark Aarav absent today', outcome: 'not_supported' },
  { id: 'nonsense', persona: 'principal', question: 'What is the flux capacitor yield?', outcome: 'unmatched' },
  // Purview
  { id: 'purview-ok', persona: 'hs_counselor', question: 'How many students are enrolled in grade 10?', outcome: 'answer', metric: ['enrolled_students'] },
  { id: 'purview-no', persona: 'hs_counselor', question: 'How many students are enrolled in grade 3?', outcome: 'no_access' },
  { id: 'freshness', persona: 'principal', question: 'Is the data current?', outcome: 'answer', says: /snapshot/i },
];
