// Experience Layer REST shapes used by the shell (spec 11.3, 12.1). Shared by the client and the
// mock server so both sides of the contract stay in step.
import type { Block } from './blocks.ts';

export type InstitutionType = 'school';

/** Apps in the navigation rail (spec 6.2). Each appears only when the persona may use it. */
export type AppId =
  | 'home'
  | 'conversations'
  | 'students'
  | 'attendance'
  | 'behavior'
  | 'enrollment'
  | 'academics'
  | 'contacts'
  | 'earlywarning'
  | 'dq'
  | 'todos'
  | 'reports'
  | 'dictionary'
  | 'audit'
  | 'admin';

export interface BuildStatus {
  state: 'completed' | 'running' | 'failed' | 'late';
  /** Time of the build the data comes from (the last successful one when this one failed). */
  asOf: string;
  buildId: string;
  expectedBy?: string;
  message?: string;
  /** Whole days since the build the data comes from; two or more means no new build has run. */
  ageDays?: number;
}

/** GET /v1/session (spec 11.3). Access is enforced by the server; the client only shows or hides. */
export interface Session {
  user: { id: string; name: string; firstName: string; initials: string; persona: string; title: string };
  tenant: { id: string; name: string; institutionType: InstitutionType };
  apps: AppId[];
  permissions: { queryBrowser: boolean };
  flags: { handsFree: boolean };
  /**
   * Voice for this user (spec 7). `available` is false when the tenant has voice off or no speech
   * service is configured; the client then shows why instead of a working microphone.
   * `speakByDefault` is false where answers should not be read aloud (FE-VOICE-081).
   */
  voice: { available: boolean; reason?: string; speakByDefault: boolean };
  build: BuildStatus;
  timeouts: { idleMinutes: number; absoluteHours: number };
  /** Demo only: personas a developer can switch between. */
  personas?: { id: string; label: string }[];
}

export interface ThreadSummary {
  threadId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
  turns: number;
}

/** GET /v1/home: the per-user briefing assembled from the latest snapshot (spec 6.3). */
export interface HomeBriefing {
  greeting: string;
  /** The briefing in brief, written out in a few sentences from computed values. */
  narrative?: string;
  build: BuildStatus;
  sections: HomeSection[];
  suggestions: string[];
}

export type HomeSectionId = 'build_notice' | 'attention' | 'glance';

export interface HomeSection {
  id: HomeSectionId;
  title: string;
  blocks: Block[];
}

export type SearchResultKind = 'student' | 'thread' | 'page';

/** GET /v1/search: typed results within the user's purview (spec 8.3). */
export interface SearchResult {
  kind: SearchResultKind;
  id: string;
  label: string;
  detail?: string;
  /** An in-app deep link. */
  link: string;
}

/** Feedback someone sent, or a file they took out of DI. */
export interface ActivityEntry {
  id: string;
  at: string;
  userId: string;
  userName: string;
  kind: 'feedback' | 'answer_feedback' | 'export';
  page?: string;
  comment?: string;
  runId?: string;
  rating?: 'up' | 'down';
  format?: 'csv' | 'pdf';
  title?: string;
  rows?: number;
}

export type FollowUpSet = 'watch_list' | 'at_risk' | 'chronic' | 'no_emergency_contact';

/** A follow-up: proposed until a person approves it. */
export interface FollowUpTask {
  id: string;
  status: 'proposed' | 'open' | 'done' | 'rejected';
  set: FollowUpSet;
  title: string;
  year: string;
  total: number;
  students: { enrollmentId: number; name: string; grade: string }[];
  /** Every grade the students may be in: who can see or own the task depends on it. */
  grades: string[];
  ownerId: string;
  ownerName: string;
  due: string;
  requestedById: string;
  requestedByName: string;
  createdAt: string;
  decidedByName?: string;
  decidedAt?: string;
  doneByName?: string;
  doneAt?: string;
}

/** A task as one person sees it. */
export interface FollowUpTaskView extends FollowUpTask {
  canDecide: boolean;
  canComplete: boolean;
  owners?: { id: string; name: string }[];
}

export type ReportSchedule = 'on_demand' | 'weekly' | 'monthly';

/** A saved governed query. It holds no figures. */
export interface SavedReport {
  id: string;
  ownerId: string;
  title: string;
  metric: string;
  dimension?: string;
  schedule: ReportSchedule;
  createdAt: string;
  openedAt?: string;
}

export interface ReportList {
  items: SavedReport[];
  /** Pre-built, the same for everyone; they can be opened but not removed. */
  standard: SavedReport[];
  measures: { name: string; label: string; dimensions: { name: string; label: string }[] }[];
}

/** A block kept on a person's Home, as it was shown when they pinned it. */
export interface PinnedBlock {
  id: string;
  pinnedAt: string;
  block: Block;
}

export interface DataDictionary {
  measures: { name: string; label: string; description: string; formula: string; dimensions: string[]; tables: string[]; caveat?: string }[];
}

export type NotificationGroup = 'system' | 'agent_runs';

export interface AppNotification {
  id: string;
  group: NotificationGroup;
  title: string;
  detail?: string;
  at: string;
  link?: string;
  read: boolean;
  /** Set when it is meant for one person; otherwise it belongs to whoever is signed in. */
  userId?: string;
}

export type AppViewId = 'students' | 'attendance' | 'behavior' | 'enrollment' | 'academics' | 'contacts' | 'earlywarning' | 'dq';

export interface AppTile {
  label: string;
  value: string;
  detail?: string;
  tone?: 'neutral' | 'warning' | 'danger';
  /** What to ask DI about this figure; the tile then starts that task when clicked. */
  ask?: string;
}

/** A workspace page: DI's view, then the figures and records to check. */
export interface AppView {
  title: string;
  lede: string;
  take: DiTake;
  tiles: AppTile[];
  prompts: string[];
  blocks: Block[];
  /** Plainly says what this page can't do yet. */
  notice?: string;
  links?: { label: string; to: string }[];
}

/** DI's view of a page: one sentence, and the next step it would take. Code writes both. */
export interface DiTake {
  headline: string;
  action?: { label: string; ask: string };
}

// ---- Agent audit log (spec 26.10, AI-GRD-090) ----------------------------------------------------

export type AuditOutcome = 'answer' | 'unmatched' | 'clarify' | 'not_supported' | 'no_access' | 'failed' | 'cancelled' | 'scripted' | 'not_found';

/** One agent run in the audit log. */
export interface AuditRunSummary {
  runId: string;
  at: string;
  user: { id: string; name: string };
  threadId: string;
  agent: string;
  question: string;
  outcome: AuditOutcome | string;
  durationMs: number | null;
  tokens: number;
  costUsd: number;
  toolCalls: number;
  steps: number;
}

/** GET /v1/audit/runs: runs newest first, with what the filters can choose from. */
export interface AuditLogPage {
  /** False for someone without AI-admin access: they see their own runs only. */
  everyone: boolean;
  items: AuditRunSummary[];
  total: number;
  totals: { runs: number; failed: number; refused: number; costUsd: number };
  agents: string[];
  people: { id: string; name: string }[];
  /** When the permanent audit store began keeping runs. */
  since: string | null;
}

/** One moment in a run, as the trace shows it. */
export interface AuditTraceEntry {
  at: string;
  /** Milliseconds since the run began, when known. */
  offsetMs: number | null;
  kind: 'question' | 'routing' | 'plan' | 'step' | 'text' | 'block' | 'suggestion' | 'action' | 'record' | 'outcome';
  title: string;
  detail?: string;
  status?: 'ok' | 'failed' | 'started' | 'waiting' | 'skipped';
  agent?: string;
  operation?: string;
  sources?: string[];
}

/** GET /v1/audit/runs/{runId}: everything recorded about one run. */
export interface AuditRunTrace {
  runId: string;
  at: string;
  durationMs: number | null;
  user: { id: string; name: string };
  threadId: string;
  question: string;
  /** Identifiers such as student numbers masked before the question reached any model. */
  maskedIdentifiers: number;
  agent: string;
  route: { intent: string; agent: string; confidence: number | null; mode: string; concepts?: string[] };
  outcome: string;
  error?: string;
  modelVersion?: string;
  buildId?: string;
  usage: { model: string; role: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number }[];
  costUsd: number;
  toolCalls: { name: string; input: unknown; ok: boolean; ms: number; error?: string; resultRef?: string }[];
  /** Figures taken out of an answer because they could not be checked against data. */
  numericRemovals: string[];
  timeline: AuditTraceEntry[];
  /** True for a run recorded before step-by-step tracing: the usage ledger has its summary only. */
  partial: boolean;
  truncated: boolean;
}
