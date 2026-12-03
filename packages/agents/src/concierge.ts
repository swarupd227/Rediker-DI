// The Concierge: every turn is pre-screened, then routed. Requests to change AdminPlus
// are refused in code; a named student opens Student 360; everything else goes to Analytics Q&A.
// One audit record is written per turn.
import type { SemanticService } from '@rdi/semantic';
import type { Pool } from '@rdi/warehouse';
import { runAnalytics, AGENT_NAME, type MemoryTurn } from './analytics.ts';
import { noticeBlock } from './answer.ts';
import type { AuditLog } from './audit.ts';
import type { ModelClient, Usage } from './model.ts';
import { prescreen } from './prescreen.ts';
import { newReport, reportRequest, type ReportStore } from './reports.ts';
import type { RunSink } from './sink.ts';
import { specialistFor } from './specialists.ts';
import { FOLLOW_UP_SETS, followUpRequest, NothingToFollowUp, proposeFollowUp, type Assignee, type TaskStore } from './tasks.ts';
import { searchStudents } from './students.ts';

export interface Persona {
  id: string;
  name: string;
  firstName: string;
  title: string;
  /** Grade levels this person may see; undefined is the whole school. */
  purviewGrades?: string[];
  canViewSql: boolean;
}

export interface Turn {
  threadId: string;
  runId: string;
  text: string;
  contextLabels: string[];
}

/** Write requests: DI reads AdminPlus and never changes it. */
const WRITE = /\b(change|update|edit|set|delete|remove|drop|mark|record|enter|add|enrol|enroll|withdraw|excuse|suspend|expel|email|e-mail|text|message|call|notify|send)\b.{0,40}\b(student|attendance|absen|grade|mark|record|contact|parent|guardian|family|families|incident|address|phone|email)/i;
const READ_VERBS = /^(how|what|which|who|show|list|compare|give|tell|break|why|where|is|are|do|does|did|can you show|count)\b/i;
const STUDENT_ASK = /\b(?:tell me about|look up|lookup|find|open|show me|student 360(?: for)?|profile (?:for|of)|record (?:for|of))\s+(?:student\s+)?([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+){0,2})\b/;

export class Concierge {
  private readonly memory = new Map<string, MemoryTurn[]>();

  constructor(
    private readonly deps: { semantic: SemanticService; pool: Pool; model: ModelClient | null; audit: AuditLog; tenant: string; tasks?: { store: TaskStore; people: () => Assignee[] }; reports?: { store: ReportStore; allowed: (userId: string) => boolean } },
  ) {}

  get live() {
    return this.deps.model !== null;
  }

  /** Switches the model at once (a key saved in AI settings); null goes back to the offline planner. */
  setModel(model: ModelClient | null) {
    this.deps.model = model;
  }

  async run(who: Persona, turn: Turn, sink: RunSink): Promise<{ outcome: string }> {
    const started = Date.now();
    const screened = prescreen(turn.text);
    let outcome = 'answer';
    let agent = AGENT_NAME;
    let modelled = false;
    let toolCalls: Parameters<AuditLog['write']>[0]['toolCalls'] = [];
    let usage: Usage[] = [];
    let numericRemovals: string[] = [];
    let error: string | undefined;
    try {
      if (screened.findings.some((f) => f.kind === 'secret')) {
        agent = 'DI Concierge';
        outcome = 'not_supported';
        await sink.block(noticeBlock('not_supported', 'That looked like an access key, so I dropped it and didn’t keep it.', agent, turn.runId, { detail: 'Keys are set by your DI administrator in AI settings, never in a conversation.' }));
      } else if (this.deps.reports?.allowed(who.id) && reportRequest(this.deps.semantic, screened.text)) {
        agent = 'Report Builder';
        outcome = await this.saveReport(who, turn, screened.text, sink);
      } else if (this.deps.tasks && followUpRequest(screened.text)) {
        agent = 'Student Support';
        outcome = await this.followUp(who, turn, screened.text, sink);
      } else if (WRITE.test(screened.text) && !READ_VERBS.test(screened.text.trim())) {
        agent = 'DI Concierge';
        outcome = 'not_supported';
        sink.routing(agent, 'Request to change school records');
        await sink.block(noticeBlock('not_supported', 'Rediker DI reads AdminPlus data and never changes it.', agent, turn.runId, { detail: 'Make that change in AdminPlus. I can show you the figures or the students it affects.' }));
      } else if (await this.studentLookup(who, turn, screened, sink)) {
        agent = 'Student 360';
      } else {
        const specialist = specialistFor(screened.text) ?? undefined;
        agent = specialist?.name ?? AGENT_NAME;
        modelled = true;
        const result = await runAnalytics(
          { runId: turn.runId, question: screened.text, school: this.deps.semantic.model.schoolName, user: { name: who.name, title: who.title }, purviewGrades: who.purviewGrades, canViewSql: who.canViewSql, history: this.memory.get(turn.threadId) ?? [], contextLabels: turn.contextLabels, specialist },
          { model: this.deps.model, semantic: this.deps.semantic },
          sink,
        );
        outcome = result.outcome;
        toolCalls = result.toolCalls;
        usage = result.usage;
        numericRemovals = result.numericRemovals;
        error = result.error;
        if (result.memory) this.memory.set(turn.threadId, [...(this.memory.get(turn.threadId) ?? []), result.memory].slice(-6));
      }
    } catch (err) {
      outcome = 'failed';
      error = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      await this.deps.audit
        .write({
          at: new Date().toISOString(),
          tenant: this.deps.tenant,
          userId: who.id,
          role: who.title,
          threadId: turn.threadId,
          runId: turn.runId,
          question: screened.text,
          maskedIdentifiers: screened.findings.length,
          route: { agent, mode: modelled ? (this.live ? 'live' : 'offline') : 'deterministic' },
          toolCalls,
          outcome,
          numericRemovals,
          usage,
          modelVersion: this.deps.semantic.model.version,
          buildId: this.deps.semantic.build.buildId,
          error,
          durationMs: Date.now() - started,
        })
        .catch((e: unknown) => console.error('[audit]', e));
    }
    return { outcome };
  }

  /** Saves a report asked for in words. It is private and holds no figures, so it needs no approval. */
  private async saveReport(who: Persona, turn: Turn, text: string, sink: RunSink): Promise<string> {
    const agent = 'Report Builder';
    sink.routing(agent, 'Request to save a report');
    const asked = reportRequest(this.deps.semantic, text)!;
    const report = asked.metric ? newReport(this.deps.semantic, who.id, { metric: asked.metric, dimension: asked.dimension, schedule: asked.schedule }) : null;
    if (!report) {
      await sink.block(noticeBlock('uncertain', 'I couldn’t map that to a defined measure, so I haven’t saved a report. You can pick one on the Reports page.', agent, turn.runId));
      return 'unmatched';
    }
    await this.deps.reports!.store.save(report);
    const when = report.schedule === 'on_demand' ? '' : ` DI will remind you ${report.schedule}.`;
    await sink.text(`Saved the report **${report.title}**.${when} [Open it in Reports](/reports).`, agent);
    return 'answer';
  }

  /** Prepares a follow-up for approval. Code picks the students; no model is involved. */
  private async followUp(who: Persona, turn: Turn, text: string, sink: RunSink): Promise<string> {
    const agent = 'Student Support';
    const { store, people } = this.deps.tasks!;
    const request = followUpRequest(text)!;
    sink.routing(agent, 'Request to prepare a follow-up');
    if (!people().some((p) => p.id === who.id && p.canFollowUp)) {
      await sink.block(noticeBlock('no_access', 'Preparing follow-ups for students is outside your access.', agent, turn.runId, { permission: 'Student access' }));
      return 'no_access';
    }
    if (!request.set) {
      await sink.block(noticeBlock('uncertain', 'Which students should the follow-up be for?', agent, turn.runId, { options: Object.values(FOLLOW_UP_SETS).slice(0, 3).map((s, i) => ({ id: `o${i + 1}`, label: `Create a task: ${s.title.charAt(0).toLowerCase()}${s.title.slice(1)}` })) }));
      return 'clarify';
    }
    if (request.grades && who.purviewGrades && !request.grades.every((g) => who.purviewGrades!.includes(g))) {
      await sink.block(noticeBlock('no_access', 'That’s outside the grades you can see.', agent, turn.runId, { permission: 'Grade access' }));
      return 'no_access';
    }
    try {
      const task = await proposeFollowUp(this.deps.semantic, people(), who, { set: request.set, grades: request.grades });
      await store.save(task);
      await sink.text(`I prepared a follow-up: **${task.title}**, ${task.total} ${task.total === 1 ? 'student' : 'students'}, proposed owner ${task.ownerName}. Nothing is created until it is approved. [Review it in To-dos](/todos).`, agent);
      return 'answer';
    } catch (e) {
      if (!(e instanceof NothingToFollowUp)) throw e;
      await sink.block(noticeBlock('uncertain', e.message, agent, turn.runId));
      return 'not_found';
    }
  }

  /** "Tell me about Aarav Shah" or a student number: the matching students, each opening Student 360. */
  private async studentLookup(who: Persona, turn: Turn, screened: ReturnType<typeof prescreen>, sink: RunSink) {
    const number = screened.findings.find((f) => f.kind === 'student_number');
    const name = STUDENT_ASK.exec(turn.text)?.[1];
    if (!number && !name) return false;
    let hits: Awaited<ReturnType<typeof searchStudents>> = [];
    if (number) {
      const [rows] = (await this.deps.pool.query('SELECT e.enrollment_id, e.student_name, e.grade_level, e.homeroom, e.school_year FROM k12f_enrollment e WHERE e.student_key = ? ORDER BY e.year_sort DESC LIMIT 1', [screened.tokens[number.token]])) as unknown as [{ enrollment_id: number; student_name: string; grade_level: string; homeroom: string; school_year: string }[]];
      hits = rows.filter((r) => !who.purviewGrades || who.purviewGrades.includes(r.grade_level)).map((r) => ({ enrollmentId: r.enrollment_id, name: r.student_name, gradeLevel: r.grade_level, homeroom: r.homeroom, schoolYear: r.school_year }));
    } else if (name) {
      // A name that is also a catalog word ("Show Attendance") is a question, not a student.
      const catalog = this.deps.semantic.search(name);
      if (catalog.matched) return false;
      hits = await searchStudents(this.deps.pool, name, who.purviewGrades);
      if (!hits.length) return false;
    }
    sink.routing('Student 360', 'A student named in the question');
    if (!hits.length) {
      await sink.block(noticeBlock('uncertain', 'I couldn’t find a student with that number in the grades you can see.', 'Student 360', turn.runId));
      return true;
    }
    await sink.text(hits.length === 1 ? `Here is **${hits[0]!.name}**, grade ${hits[0]!.gradeLevel}, homeroom ${hits[0]!.homeroom}.` : `I found ${hits.length} students with that name. Open one to see their Student 360.`, 'Student 360');
    await sink.block({
      id: `blk_stu${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 32).padEnd(16, '0'),
      type: 'list',
      version: '1.0.0',
      title: hits.length === 1 ? 'Student 360' : 'Matching students',
      provenance: { agent: 'Student 360', runId: turn.runId, operations: ['student.search'], sources: [{ kind: 'table', label: 'Rediker Student' }] },
      freshness: { kind: 'static' },
      data: { layout: 'list', items: hits.map((h) => ({ id: String(h.enrollmentId), title: h.name, subtitle: `Grade ${h.gradeLevel} · Homeroom ${h.homeroom} · ${h.schoolYear}`, link: `/students/${h.enrollmentId}` })) },
    });
    return true;
  }
}
