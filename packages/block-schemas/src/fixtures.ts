// Synthetic, valid sample blocks for tests. The school, people and figures are fictional
// (a K-12 independent school, "student" terminology).
import type { ChartBlock, KpiBlock, KpiGroupBlock, NoticeBlock, PlanStepsBlock, TableBlock, TextBlock } from './blocks.ts';
import type { Freshness, Provenance } from './envelope.ts';

export const BUILD_AS_OF = '2026-10-26T04:10:00-04:00';
export const snapshot: Freshness = { kind: 'snapshot', asOf: BUILD_AS_OF, buildId: 'bld_20261026' };

const analytics = (sources: Provenance['sources'], extra: Partial<Provenance> = {}): Provenance => ({
  agent: 'Analytics Q&A',
  runId: 'R-20261026-0042',
  operations: ['semantic.query'],
  sources,
  purviewApplied: true,
  ...extra,
});

export const textFixture: TextBlock = {
  id: 'blk_txtAttendance01',
  type: 'text',
  version: '1.0.0',
  provenance: analytics([{ kind: 'metric', label: 'Attendance rate', ref: 'metric:attendance_rate' }]),
  freshness: snapshot,
  data: {
    markdown:
      'Attendance is **95.8%** so far this year, ahead of last year (**94.9%**). Most of the gain came from the **upper grades**:\n\n' +
      '- **Grade 11** improved most, up 1.6 points.\n' +
      '- **Grade 6** was the only grade to slip (−0.4 points), after a run of absences in October.\n\n' +
      'See the [grade breakdown](/c/thr_9xQ2/b/blk_tblGradeAttend01) for every grade.',
  },
  speakable: 'Attendance is 95.8 percent this year, led by grade 11. Grade 6 was the only grade to slip.',
};

export const kpiFixture: KpiBlock = {
  id: 'blk_kpiEnrolled0001',
  type: 'kpi',
  version: '1.0.0',
  provenance: analytics([{ kind: 'metric', label: 'Enrolled students', ref: 'metric:enrolled_students' }]),
  freshness: snapshot,
  actions: [
    { id: 'a1', kind: 'explain', label: 'Explain' },
    { id: 'a2', kind: 'pin', label: 'Pin', riskTier: 'low' },
  ],
  data: {
    label: 'Enrolled students',
    value: 1_212,
    unit: 'count',
    comparison: { label: 'vs last year', value: 2.4, unit: 'percent', direction: 'up', goodWhen: 'up' },
    sparkline: [1101, 1118, 1126, 1140, 1152, 1163, 1170, 1181, 1190, 1198, 1205, 1212],
    metricRef: 'metric:enrolled_students',
  },
};

export const kpiGroupFixture: KpiGroupBlock = {
  id: 'blk_kpgGlance00001',
  type: 'kpi_group',
  version: '1.0.0',
  title: 'This year at a glance',
  provenance: analytics([
    { kind: 'metric', label: 'Enrolled students', ref: 'metric:enrolled_students' },
    { kind: 'metric', label: 'Attendance rate', ref: 'metric:attendance_rate' },
    { kind: 'metric', label: 'Chronic absence rate', ref: 'metric:chronic_absence_rate' },
    { kind: 'metric', label: 'Incidents', ref: 'metric:incidents' },
  ], { agent: 'Home Briefing' }),
  freshness: snapshot,
  data: {
    layout: 'row',
    items: [
      kpiFixture.data,
      {
        label: 'Attendance rate',
        value: 95.8,
        unit: 'percent',
        format: { decimals: 1 },
        comparison: { label: 'vs last year', value: 0.9, unit: 'percent', direction: 'up', goodWhen: 'up' },
        sparkline: [94.1, 94.4, 94.6, 94.9, 95.0, 95.2, 95.3, 95.5, 95.6, 95.7, 95.7, 95.8],
        metricRef: 'metric:attendance_rate',
      },
      {
        label: 'Chronic absence rate',
        value: 4.1,
        unit: 'percent',
        format: { decimals: 1 },
        comparison: { label: 'vs last year', value: 0.3, unit: 'percent', direction: 'up', goodWhen: 'down' },
        sparkline: [3.2, 3.4, 3.5, 3.5, 3.6, 3.7, 3.8, 3.8, 3.9, 4.0, 4.0, 4.1],
        metricRef: 'metric:chronic_absence_rate',
      },
      {
        label: 'Incidents',
        value: 38,
        unit: 'count',
        comparison: { label: 'this month', value: 12, unit: 'count', direction: 'flat', goodWhen: 'down' },
        metricRef: 'metric:incidents',
      },
    ],
  },
};

const grades = ['Grade 6', 'Grade 7', 'Grade 8', 'Grade 9', 'Grade 10', 'Grade 11'];
const lastYear = [96.1, 95.2, 94.8, 94.3, 94.0, 93.9];
const thisYear = [95.7, 95.6, 95.3, 95.1, 95.2, 95.5];

export const chartFixture: ChartBlock = {
  id: 'blk_chtGradeAttend1',
  type: 'chart',
  version: '2.0.0',
  title: 'Attendance rate by grade',
  subtitle: '2026-27 vs 2025-26',
  provenance: analytics([
    { kind: 'metric', label: 'Attendance rate', ref: 'metric:attendance_rate' },
    { kind: 'table', label: 'Daily attendance', ref: 'table:k12f_attendance' },
  ], { filters: ['School year: 2026-27 vs 2025-26', 'Limited to your purview: all grades'] }),
  freshness: snapshot,
  actions: [
    { id: 'a1', kind: 'explain', label: 'Explain' },
    { id: 'a2', kind: 'pin', label: 'Pin', riskTier: 'low' },
    { id: 'a3', kind: 'open_workspace', label: 'Open grid' },
    { id: 'a4', kind: 'export', label: 'Export' },
  ],
  a11y: { summary: 'Bar chart of attendance rate by grade. Grade 6 is highest at 95.7%. Grade 11 improved most, from 93.9% to 95.5%. Grade 6 slipped slightly.' },
  data: {
    chartType: 'bar',
    dataset: {
      dimensions: [{ name: 'grade', displayName: 'Grade', type: 'ordinal' }, { name: 'last', displayName: '2025-26' }, { name: 'this', displayName: '2026-27' }],
      source: grades.map((g, i) => [g, lastYear[i]!, thisYear[i]!]),
    },
    series: [
      { name: '2025-26', encode: { x: 'grade', y: 'last' }, comparison: true },
      { name: '2026-27', encode: { x: 'grade', y: 'this' } },
    ],
    axes: { y: [{ title: 'Attendance rate', unit: 'percent' }] },
    legend: true,
  },
};

const months = ['Aug 2026', 'Sep 2026', 'Oct 2026', 'Nov 2026', 'Dec 2026', 'Jan 2027', 'Feb 2027', 'Mar 2027', 'Apr 2027', 'May 2027', 'Jun 2027', 'Jul 2027'];
export const lineChartFixture: ChartBlock = {
  id: 'blk_chtChronicTrend',
  type: 'chart',
  version: '2.0.0',
  title: 'Chronic absence trend',
  subtitle: 'Monthly, this school year',
  provenance: analytics([{ kind: 'metric', label: 'Chronic absence rate', ref: 'metric:chronic_absence_rate' }]),
  freshness: snapshot,
  a11y: { summary: 'Line chart. Chronic absence rose from 3.2% to 4.1% over 12 months, crossing the 4.0% watch level in June.' },
  data: {
    chartType: 'line',
    dataset: {
      dimensions: [{ name: 'month', displayName: 'Month', type: 'ordinal' }, { name: 'rate', displayName: 'Chronic absence rate' }, { name: 'prior', displayName: 'Same months last year' }],
      source: months.map((m, i) => [m, [3.2, 3.4, 3.5, 3.5, 3.6, 3.7, 3.8, 3.8, 3.9, 4.0, 4.0, 4.1][i]!, [2.9, 3.0, 3.0, 3.1, 3.1, 3.2, 3.2, 3.3, 3.3, 3.4, 3.4, 3.5][i]!]),
    },
    series: [
      { name: 'Same months last year', encode: { x: 'month', y: 'prior' }, comparison: true },
      { name: 'Chronic absence rate', encode: { x: 'month', y: 'rate' } },
    ],
    axes: { y: [{ title: 'Rate', unit: 'percent' }] },
    markLines: [{ value: 4, label: 'Watch level 4.0%' }],
    legend: true,
  },
};

export const tableFixture: TableBlock = {
  id: 'blk_tblGradeAttend01',
  type: 'table',
  version: '1.0.0',
  title: 'Attendance by grade, 2026-27',
  provenance: analytics([{ kind: 'table', label: 'Daily attendance', ref: 'table:k12f_attendance' }, { kind: 'metric', label: 'Attendance rate', ref: 'metric:attendance_rate' }]),
  freshness: snapshot,
  actions: [
    { id: 'a1', kind: 'open_workspace', label: 'Open grid' },
    { id: 'a2', kind: 'export', label: 'Export' },
  ],
  data: {
    columns: [
      { field: 'grade', headerName: 'Grade', type: 'text', pinned: 'left' },
      { field: 'students', headerName: 'Students', type: 'count' },
      { field: 'rate', headerName: 'Attendance', type: 'percent' },
      { field: 'change', headerName: 'Change', type: 'percent' },
      { field: 'chronic', headerName: 'Chronically absent', type: 'count' },
      { field: 'days', headerName: 'Avg days absent', type: 'days' },
    ],
    rows: grades.map((grade, i) => ({
      grade,
      students: [204, 198, 211, 196, 203, 200][i]!,
      rate: thisYear[i]!,
      change: thisYear[i]! - lastYear[i]!,
      chronic: [6, 8, 9, 11, 9, 7][i]!,
      days: [3.1, 3.4, 3.6, 3.8, 3.7, 3.3][i]!,
    })),
    sort: [{ field: 'change', dir: 'desc' }],
    rowCount: 6,
  },
};

export const planStepsFixture: PlanStepsBlock = {
  id: 'blk_plnWatchList01',
  type: 'plan_steps',
  version: '1.0.0',
  title: 'Finding students on the watch list',
  provenance: { agent: 'Analytics Q&A', runId: 'R-20261026-0051', sources: [{ kind: 'table', label: 'Daily attendance', ref: 'table:k12f_attendance' }] },
  freshness: snapshot,
  data: {
    runId: 'R-20261026-0051',
    cancellable: true,
    state: 'running',
    steps: [
      {
        id: 's1',
        label: 'Reading attendance for this school year',
        agent: 'Analytics Q&A',
        state: 'done',
        startedAt: '2026-10-26T14:03:02Z',
        endedAt: '2026-10-26T14:03:04Z',
        resultSummary: 'Found 64 students absent 5% or more of school days',
        operations: [{ name: 'semantic.query', params: { metric: 'at_risk_of_chronic_absence', school_year: '2026-27' } }],
      },
      {
        id: 's2',
        label: 'Counting behavior incidents for each student',
        agent: 'Analytics Q&A',
        state: 'running',
        startedAt: '2026-10-26T14:03:04Z',
        operations: [{ name: 'semantic.query', params: { metric: 'incidents' } }],
      },
      { id: 's3', label: 'Keeping students with three or more incidents', agent: 'Analytics Q&A', state: 'waiting' },
      { id: 's4', label: 'Listing them by grade and homeroom', agent: 'Analytics Q&A', state: 'waiting' },
    ],
  },
};

const noticeData: NoticeBlock['data'][] = [
  { kind: 'no_access', message: 'You do not have access to grade 12 attendance.', permission: 'Purview: grades 6-8' },
  {
    kind: 'no_data',
    message: 'No students matched these filters.',
    detail: 'Filters: Grade is 4 · Homeroom is 4B · School year is 2026-27. Try widening the school year or removing the homeroom filter.',
  },
  { kind: 'error', message: 'The semantic query timed out.', referenceId: 'err_4c1d', retryable: true },
  {
    kind: 'uncertain',
    message: 'Did you mean the attendance rate or chronic absence?',
    options: [
      { id: 'o1', label: 'Attendance rate' },
      { id: 'o2', label: 'Students chronically absent' },
    ],
  },
  { kind: 'build_status', message: 'The latest snapshot has not finished loading. Showing data from the 24 Oct snapshot.' },
  { kind: 'beta', message: 'Early warning is in beta. Figures may change as more signals are added.' },
];

export const noticeFixtures: NoticeBlock[] = noticeData.map((data, i) => ({
  id: `blk_notice${String(i).padStart(8, '0')}`,
  type: 'notice',
  version: '1.0.0',
  provenance: { agent: 'DI Concierge', sources: [] },
  freshness: data.kind === 'build_status' ? { kind: 'snapshot', asOf: '2026-10-24T04:12:00-04:00', stale: true } : { kind: 'none' },
  data,
}));
