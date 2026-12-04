// Rediker DI experience server: the REST and WebSocket protocol the shell speaks, backed by the K-12
// Concierge, Student 360 and module views. Conversations are kept in the app schema when a ThreadStore
// is given (they then survive restarts and deploys), otherwise in memory.
import { randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AppId, AuditLogPage, AuditRunTrace, ClientMessage, HomeBriefing, SearchResult, SendMessageRequest, Session, StreamEvent, StreamingEnvelope, ThreadSummary } from '@rdi/block-schemas';
import { AiConnection, AuditLog, Concierge, FOLLOW_UP_SETS, k12Home, k12View, newReport, standardReports, NothingToFollowUp, proposeFollowUp, runReport, searchStudents, student360, StudentNotFound, type K12ViewId, type RunSink } from '@rdi/agents';
import type { SemanticService } from '@rdi/semantic';
import type { Pool } from '@rdi/warehouse';
import { ActivityLog, readActivity } from './activity.ts';
import { fileSender, sendBody } from './compress.ts';
import { demoGate } from './gate.ts';
import { DEFAULT_PERSONA, isPersona, PERSONAS, type PersonaDef } from './personas.ts';
import { MAX_PINS, newPin, Pins } from './pins.ts';
import { Reads } from './reads.ts';
import { reportNotifications, Reports } from './reports.ts';
import { assignees, decide, forPerson, maySee, taskNotifications, Tasks, type TaskAction } from './tasks.ts';
import { VoiceGateway } from '@rdi/voice';
import { spoken } from './speech.ts';
import type { ThreadStore } from './threads.ts';

type Emit = Omit<StreamEvent, 'threadId' | 'seq' | 'ts'> & Record<string, unknown>;

interface Thread {
  owner: string;
  summary: ThreadSummary;
  events: StreamEvent[];
  seq: number;
  deleted: boolean;
}

export interface ServerDeps {
  port: number;
  semantic: SemanticService;
  pool: Pool;
  concierge: Concierge;
  audit: AuditLog;
  ai: AiConnection;
  staticDir?: string;
  /** Where conversations are kept; without it they live in memory only. */
  threadStore?: ThreadStore;
  /** Where feedback and exports are kept; without it they live in memory only. */
  activity?: ActivityLog;
  /** Follow-ups; the same store the Concierge proposes into. */
  tasks?: Tasks;
  reports?: Reports;
  reads?: Reads;
  pins?: Pins;
  /** Speech in and out; without a provider the microphone is hidden. */
  voice?: VoiceGateway;
  /** A shared demo access code; without it there is no gate (local development). */
  accessCode?: string;
  /** Signs the access-code cookie. */
  secret?: string;
}

const id = (prefix: string, n = 12) => `${prefix}${randomBytes(n).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, n)}`;
const blockId = () => id('blk_', 16);
const VIEWS: K12ViewId[] = ['students', 'attendance', 'behavior', 'enrollment', 'academics', 'contacts', 'earlywarning', 'dq'];
const VIEW_APP: Record<K12ViewId, AppId> = { students: 'students', attendance: 'attendance', behavior: 'behavior', enrollment: 'enrollment', academics: 'academics', contacts: 'contacts', earlywarning: 'earlywarning', dq: 'dq' };

export async function startServer(deps: ServerDeps) {
  const { port, semantic, pool, concierge } = deps;
  const store = deps.threadStore;
  const activity = deps.activity ?? new ActivityLog();
  const tasks = deps.tasks ?? new Tasks();
  const reads = deps.reads ?? new Reads();
  const pins = deps.pins ?? new Pins();
  const voice = deps.voice ?? new VoiceGateway({ provider: null });
  // The school's own words, to bias recognition. Never student names.
  const vocabulary = [...Object.values(semantic.model.metrics).map((m) => m.label), ...['attendance_code', 'infraction', 'department'].flatMap((d) => semantic.dimensionValues[d] ?? [])];
  const reports = deps.reports ?? new Reports();
  const threads: Map<string, Thread> = store ? await store.loadAll() : new Map();
  const gate = demoGate(deps.accessCode, deps.secret ?? 'rediker-di-local');
  const sockets = new Map<WebSocket, { persona: string; subs: Set<string> }>();
  const tickets = new Map<string, string>();
  const runs = new Map<string, { threadId: string; abort: AbortController; done: boolean }>();

  for (const [threadId, t] of threads) {
    const open = new Set<string>();
    for (const e of t.events) {
      if (e.type === 'run.started') open.add(e.runId);
      else if (e.type === 'run.completed' || e.type === 'run.failed' || e.type === 'run.cancelled') open.delete(e.runId);
    }
    for (const runId of open) {
      const event = { type: 'run.failed', runId, threadId, seq: ++t.seq, ts: new Date().toISOString(), error: { code: 'INTERRUPTED', userMessage: 'This answer was cut off when Rediker DI restarted. Ask again to get it.', referenceId: runId } } as unknown as StreamEvent;
      t.events.push(event);
      store?.saveEvent(event);
      store?.saveThread(threadId, t);
    }
  }

  const personaOf = (req: IncomingMessage) => {
    const m = /(?:^|;\s*)rdi_persona=([a-z_]+)/.exec(req.headers.cookie ?? '');
    return isPersona(m?.[1]) ? m![1]! : DEFAULT_PERSONA;
  };

  const thread = (owner: string, threadId: string, title = 'New conversation') => {
    let t = threads.get(threadId);
    if (!t) {
      const now = new Date().toISOString();
      t = { owner, summary: { threadId, title, createdAt: now, updatedAt: now, archived: false, turns: 0 }, events: [], seq: 0, deleted: false };
      threads.set(threadId, t);
      store?.saveThread(threadId, t);
    }
    return t;
  };
  const save = (threadId: string) => {
    const t = threads.get(threadId);
    if (t) store?.saveThread(threadId, t);
  };
  const emit = (threadId: string, e: Emit) => {
    const t = threads.get(threadId)!;
    const event = { ...e, threadId, seq: ++t.seq, ts: new Date().toISOString() } as unknown as StreamEvent;
    t.events.push(event);
    t.summary.updatedAt = event.ts;
    store?.saveEvent(event);
    store?.saveThread(threadId, t);
    const json = JSON.stringify(event);
    for (const [ws, s] of sockets) if (s.subs.has(threadId) && ws.readyState === ws.OPEN) ws.send(json);
    return event;
  };

  /** Maps a run's sink calls to stream events. */
  const sinkFor = (threadId: string, runId: string, signal: AbortSignal): RunSink => {
    const e = (ev: Emit) => emit(threadId, ev);
    const start = (block: StreamingEnvelope) => e({ type: 'block.start', runId, block } as Emit);
    const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    return {
      signal,
      routing: (agent, reason) => e({ type: 'routing', runId, agent, reason: reason ?? '' } as Emit),
      plan: (title, agent, steps) => {
        const bid = blockId();
        start({ id: bid, type: 'plan_steps', version: '1.0.0', title, status: 'streaming', provenance: { agent, runId, sources: [] }, freshness: { kind: 'none' }, data: { runId, cancellable: true, state: 'running', steps: steps.map((s) => ({ id: s.id, label: s.label ?? s.id, agent: s.agent ?? agent, state: s.state, operations: s.operation ? [{ name: s.operation }] : [] })) } } as StreamingEnvelope);
        e({ type: 'block.end', runId, blockId: bid } as Emit);
        return bid;
      },
      step: (planBlockId, u) => e({ type: 'tool.progress', runId, blockId: planBlockId, step: u } as Emit),
      text: async (markdown, agent, sources = []) => {
        const bid = blockId();
        start({ id: bid, type: 'text', version: '1.0.0', status: 'streaming', provenance: { agent, runId, sources }, freshness: { kind: 'none' }, data: { markdown: '' } } as StreamingEnvelope);
        const chunks = markdown.match(/\S+\s*/g) ?? [];
        for (let i = 0; i < chunks.length && !signal.aborted; i += 3) {
          e({ type: 'token.delta', runId, blockId: bid, text: chunks.slice(i, i + 3).join('') } as Emit);
          await pause(25);
        }
        e({ type: 'block.end', runId, blockId: bid } as Emit);
      },
      block: async (block) => {
        const ops = Object.entries(block.data)
          .filter(([, value]) => value !== undefined)
          .map(([k, value]) => ({ op: 'add' as const, path: `/${k}`, value }));
        start({ ...block, data: {}, status: 'streaming' } as StreamingEnvelope);
        await pause(40);
        e({ type: 'block.patch', runId, blockId: block.id, ops } as Emit);
        e({ type: 'block.end', runId, blockId: block.id } as Emit);
      },
      suggestion: (text) => e({ type: 'suggestion', runId, text } as Emit),
    };
  };

  const runTurn = async (who: PersonaDef, threadId: string, runId: string, body: SendMessageRequest) => {
    const abort = new AbortController();
    runs.set(runId, { threadId, abort, done: false });
    emit(threadId, { type: 'run.started', runId, agents: ['DI Concierge'] } as Emit);
    // A spoken request's answer is also spoken, to the person who asked.
    const plain = sinkFor(threadId, runId, abort.signal);
    const aloud = body.inputChannel === 'voice' ? spoken(plain, voice, threadId, who.id) : null;
    try {
      await concierge.run(who, { threadId, runId, text: body.input.text, contextLabels: (body.context ?? []).map((c) => c.label) }, aloud?.sink ?? plain);
      aloud?.done();
      if (abort.signal.aborted) return;
      runs.get(runId)!.done = true;
      emit(threadId, { type: 'run.completed', runId } as Emit);
    } catch (err) {
      aloud?.done();
      if (abort.signal.aborted) return;
      runs.get(runId)!.done = true;
      console.error(`[run ${runId}]`, err);
      emit(threadId, { type: 'run.failed', runId, error: { code: 'AGENT_FAILED', userMessage: 'Something went wrong answering that. Nothing was changed. Try again, or rephrase the question.', referenceId: runId } } as Emit);
    }
  };

  const session = (pid: string): Session => {
    const p = PERSONAS[pid]!;
    return {
      user: { id: p.id, name: p.name, firstName: p.firstName, initials: p.initials, persona: pid, title: p.title },
      tenant: { id: semantic.model.tenant, name: semantic.model.schoolName, institutionType: 'school' },
      apps: p.apps,
      permissions: { queryBrowser: p.canViewSql },
      flags: { handsFree: false },
      voice: { ...voice.status(), speakByDefault: true },
      build: { state: 'completed', asOf: `${semantic.build.completedAt}+00:00`, buildId: semantic.build.buildId },
      timeouts: { idleMinutes: 240, absoluteHours: 12 },
      personas: Object.entries(PERSONAS).map(([k, v]) => ({ id: k, label: `${v.name} · ${v.label}` })),
    };
  };

  const json = (res: ServerResponse, status: number, body?: unknown) => {
    if (body === undefined) {
      res.writeHead(status);
      res.end();
      return;
    }
    sendBody(res, status, 'application/json', JSON.stringify(body));
  };
  const readBody = async <T>(req: IncomingMessage): Promise<T> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > 1_000_000) throw new Error('Body too large');
      chunks.push(c as Buffer);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    return (raw ? JSON.parse(raw) : {}) as T;
  };
  const files = deps.staticDir ? staticFiles(deps.staticDir) : null;

  const server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      console.error('[http]', err);
      if (!res.headersSent) json(res, 500, { code: 'INTERNAL' });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const path = url.pathname;
    const method = req.method ?? 'GET';
    let pid = personaOf(req);
    if (path === '/healthz') return json(res, 200, { status: 'ok', build: semantic.build.buildId });
    // Signing out forgets the persona and the access code, and starts again (real sign-in replaces this).
    if (path === '/v1/sign-out') {
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.writeHead(303, { location: '/', 'set-cookie': [`rdi_demo=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`, `rdi_persona=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`] });
      res.end();
      return;
    }
    if (gate && (await gate.handle(req, res, path))) return;
    if (files && !path.startsWith('/v1/') && (method === 'GET' || method === 'HEAD')) return files(path, res);

    if (method === 'GET' && path === '/v1/session') {
      const p = url.searchParams.get('persona');
      if (isPersona(p)) {
        pid = p;
        res.setHeader('set-cookie', `rdi_persona=${p}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      }
      return json(res, 200, session(pid));
    }
    const who = PERSONAS[pid]!;
    const ctx = { purviewGrades: who.purviewGrades, canViewSql: who.canViewSql };
    const mine = (t: Thread | undefined) => t && !t.deleted && t.owner === who.id;

    if (method === 'GET' && path === '/v1/home') {
      const home = await k12Home(semantic, ctx, who);
      const body: HomeBriefing = { ...home, build: session(pid).build };
      return json(res, 200, body);
    }
    if (method === 'GET' && path === '/v1/search') {
      const q = url.searchParams.get('q') ?? '';
      const students = who.apps.includes('students') ? await searchStudents(pool, q, who.purviewGrades) : [];
      const results: SearchResult[] = [
        ...students.map((s) => ({ kind: 'student' as const, id: String(s.enrollmentId), label: s.name, detail: `Grade ${s.gradeLevel} · ${s.homeroom} · ${s.schoolYear}`, link: `/students/${s.enrollmentId}` })),
        ...[...threads.values()].filter((t) => mine(t) && t.summary.title.toLowerCase().includes(q.toLowerCase())).slice(0, 5).map((t) => ({ kind: 'thread' as const, id: t.summary.threadId, label: t.summary.title, link: `/c/${t.summary.threadId}` })),
      ];
      return json(res, 200, { results });
    }
    const app = /^\/v1\/apps\/([a-z]+)$/.exec(path);
    if (method === 'GET' && app) {
      const view = app[1] as K12ViewId;
      if (!VIEWS.includes(view) || !who.apps.includes(VIEW_APP[view])) return json(res, 404, { code: 'NOT_FOUND' });
      return json(res, 200, await k12View(view, semantic, ctx, pool));
    }
    const stu = /^\/v1\/students\/(\d+)$/.exec(path);
    if (method === 'GET' && stu) {
      if (!who.apps.includes('students')) return json(res, 404, { code: 'NOT_FOUND' });
      try {
        return json(res, 200, await student360(pool, Number(stu[1]), who.purviewGrades));
      } catch (e) {
        if (e instanceof StudentNotFound) return json(res, 404, { code: 'NOT_FOUND' });
        throw e;
      }
    }
    // ---- AI settings (administrators only): the key goes in and never comes back out ----
    if (path === '/v1/settings/ai' || path === '/v1/settings/ai/test') {
      if (!who.apps.includes('admin')) return json(res, 404, { code: 'NOT_FOUND' });
      if (method === 'GET' && path === '/v1/settings/ai') return json(res, 200, await deps.ai.status());
      const body = await readBody<{ key?: string }>(req).catch(() => ({}) as { key?: string });
      const key = typeof body.key === 'string' && body.key.trim() ? body.key : undefined;
      if (method === 'POST' && path === '/v1/settings/ai/test') return json(res, 200, await deps.ai.test(key));
      if (method === 'PUT' && path === '/v1/settings/ai') {
        if (!key) return json(res, 400, { ok: false, message: 'Enter the new API key.' });
        const r = await deps.ai.save(key, who.name);
        return json(res, r.ok ? 200 : 400, r);
      }
    }
    if (method === 'GET' && path === '/v1/notifications') {
      const read = await reads.of(who.id);
      const due = who.apps.includes('reports') ? reportNotifications(await reports.mine(who.id), read) : [];
      return json(res, 200, { notifications: [...taskNotifications(who, await tasks.all(), read), ...due] });
    }
    if (method === 'POST' && path === '/v1/notifications/read') {
      const body = await readBody<{ ids?: unknown }>(req).catch(() => ({ ids: [] }));
      if (Array.isArray(body.ids)) await reads.add(who.id, body.ids.map(String));
      return json(res, 204);
    }
    if (method === 'GET' && path === '/v1/dictionary') return who.apps.includes('dictionary') ? json(res, 200, { measures: semantic.dictionary() }) : json(res, 404, { code: 'NOT_FOUND' });
    // ---- pins: private to their owner ----
    const pinPath = /^\/v1\/pins(?:\/(pin_[a-f0-9]+))?$/.exec(path);
    if (pinPath) {
      if (method === 'GET' && !pinPath[1]) return json(res, 200, { items: await pins.mine(who.id) });
      if (method === 'POST' && !pinPath[1]) {
        const body = await readBody<{ block?: unknown }>(req).catch(() => ({}) as { block?: unknown });
        const pin = newPin(who.id, body.block);
        if (!pin) return json(res, 400, { code: 'INVALID_INPUT' });
        const have = await pins.mine(who.id);
        if (have.length >= MAX_PINS && !have.some((p) => p.id === pin.id)) return json(res, 409, { code: 'FULL' });
        await pins.save(who.id, pin);
        return json(res, 204);
      }
      if (method === 'DELETE' && pinPath[1]) {
        await pins.remove(who.id, pinPath[1]);
        return json(res, 204);
      }
    }
    // ---- saved reports: private to their owner, run under the owner's grades ----
    const reportPath = /^\/v1\/reports(?:\/(rpt_[a-z0-9]+))?$/.exec(path);
    if (reportPath) {
      if (!who.apps.includes('reports')) return json(res, 404, { code: 'NOT_FOUND' });
      const id = reportPath[1];
      if (method === 'GET' && !id) {
        const measures = Object.entries(semantic.model.metrics).map(([name, m]) => ({ name, label: m.label, dimensions: m.dimensionsAllowed.map((d) => ({ name: d, label: semantic.model.dimensions[d]!.label })) }));
        return json(res, 200, { items: await reports.mine(who.id), standard: standardReports(semantic), measures: measures.sort((a, b) => a.label.localeCompare(b.label)) });
      }
      if (method === 'POST' && !id) {
        const body = await readBody<{ metric?: string; dimension?: string; schedule?: string }>(req).catch(() => ({}) as Record<string, string>);
        const report = newReport(semantic, who.id, { metric: String(body.metric), dimension: body.dimension ? String(body.dimension) : undefined, schedule: body.schedule });
        if (!report) return json(res, 400, { code: 'INVALID_INPUT' });
        await reports.save(report);
        return json(res, 204);
      }
      const standard = id ? standardReports(semantic).find((r) => r.id === id) : undefined;
      const report = standard ?? (id ? (await reports.mine(who.id)).find((r) => r.id === id) : undefined);
      if (!report) return json(res, 404, { code: 'NOT_FOUND' });
      if (method === 'DELETE' && !standard) {
        await reports.remove(who.id, report.id);
        return json(res, 204);
      }
      if (method === 'GET') {
        try {
          const result = await runReport(semantic, report, who.purviewGrades);
          if (!standard) await reports.save({ ...report, openedAt: new Date().toISOString() });
          return json(res, 200, result);
        } catch {
          return json(res, 409, { code: 'CANNOT_RUN' });
        }
      }
    }
    // ---- follow-ups: proposed here or by an agent, created only on a person's approval ----
    const taskPath = /^\/v1\/tasks(?:\/(tsk_[a-z0-9]+))?$/.exec(path);
    if (taskPath) {
      if (!who.apps.includes('todos')) return json(res, 404, { code: 'NOT_FOUND' });
      if (method === 'GET' && !taskPath[1]) return json(res, 200, { items: (await tasks.all()).filter((t) => maySee(who, t)).map((t) => forPerson(who, t)) });
      if (method === 'POST' && !taskPath[1]) {
        const body = await readBody<{ set?: string }>(req).catch(() => ({}) as { set?: string });
        const set = Object.keys(FOLLOW_UP_SETS).find((k) => k === body.set) as keyof typeof FOLLOW_UP_SETS | undefined;
        if (!set) return json(res, 400, { code: 'INVALID_INPUT' });
        try {
          await tasks.save(await proposeFollowUp(semantic, assignees(), who, { set }));
          return json(res, 204);
        } catch (e) {
          if (e instanceof NothingToFollowUp) return json(res, 409, { code: 'NOTHING', message: e.message });
          throw e;
        }
      }
      if (method === 'POST' && taskPath[1]) {
        const task = await tasks.get(taskPath[1]);
        if (!task || !maySee(who, task)) return json(res, 404, { code: 'NOT_FOUND' });
        const body = await readBody<TaskAction>(req).catch(() => ({}) as TaskAction);
        const next = ['approve', 'reject', 'done'].includes(body.action) ? decide(who, task, body) : 'invalid';
        if (next === 'forbidden') return json(res, 403, { code: 'FORBIDDEN' });
        if (next === 'invalid') return json(res, 400, { code: 'INVALID_INPUT' });
        await tasks.save(next);
        return json(res, 204);
      }
    }
    if (method === 'POST' && (path === '/v1/feedback' || path === '/v1/feedback/general' || path === '/v1/exports')) {
      const entry = readActivity(path, await readBody<Record<string, unknown>>(req).catch(() => ({})));
      if (!entry) return json(res, 400, { code: 'INVALID_INPUT' });
      await activity.add({ ...entry, userId: who.id, userName: who.name });
      return json(res, 204);
    }
    if (method === 'GET' && path === '/v1/activity') {
      if (!who.apps.includes('audit')) return json(res, 404, { code: 'NOT_FOUND' });
      return json(res, 200, { items: await activity.recent(100) });
    }
    // ---- Agent Audit Log: everyone's runs for those with the audit app, otherwise their own ----
    if (method === 'GET' && path === '/v1/audit/runs') {
      const everyone = who.apps.includes('audit');
      const f = url.searchParams;
      const days = Number(f.get('days') ?? 0);
      const all = (await deps.audit.recent(1000)).filter((r) => everyone || r.userId === who.id);
      const items = all.filter(
        (r) =>
          (!f.get('person') || r.userId === f.get('person')) &&
          (!f.get('agent') || r.route.agent === f.get('agent')) &&
          (!f.get('outcome') || r.outcome === f.get('outcome')) &&
          (!days || Date.parse(r.at) >= Date.now() - days * 86_400_000) &&
          (!f.get('q') || r.question.toLowerCase().includes(f.get('q')!.toLowerCase())),
      );
      const offset = Number(f.get('offset') ?? 0);
      const nameOf = (userId: string) => Object.values(PERSONAS).find((p) => p.id === userId)?.name ?? userId;
      const page: AuditLogPage = {
        everyone,
        items: items.slice(offset, offset + 50).map((r) => ({
          runId: r.runId,
          at: r.at,
          user: { id: r.userId, name: nameOf(r.userId) },
          threadId: r.threadId,
          agent: r.route.agent,
          question: r.question,
          outcome: r.outcome,
          durationMs: r.durationMs,
          tokens: r.usage.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0),
          costUsd: r.totalCostUsd,
          toolCalls: r.toolCalls.length,
          steps: r.toolCalls.length,
        })),
        total: items.length,
        totals: { runs: items.length, failed: items.filter((r) => r.outcome === 'failed').length, refused: items.filter((r) => r.outcome === 'no_access').length, costUsd: Math.round(items.reduce((s, r) => s + r.totalCostUsd, 0) * 1e4) / 1e4 },
        agents: [...new Set(all.map((r) => r.route.agent))].sort(),
        people: [...new Set(all.map((r) => r.userId))].map((uid) => ({ id: uid, name: nameOf(uid) })),
        since: all.at(-1)?.at ?? null,
      };
      return json(res, 200, page);
    }
    const trace = /^\/v1\/audit\/runs\/([^/]+)$/.exec(path);
    if (method === 'GET' && trace) {
      const r = await deps.audit.find(decodeURIComponent(trace[1]!));
      if (!r || (!who.apps.includes('audit') && r.userId !== who.id)) return json(res, 404, { code: 'NOT_FOUND' });
      const events = threads.get(r.threadId)?.events.filter((e) => e.runId === r.runId) ?? [];
      const start = Date.parse(r.at) - r.durationMs;
      const timeline: AuditRunTrace['timeline'] = [{ at: new Date(start).toISOString(), offsetMs: 0, kind: 'question', title: r.question }];
      for (const e of events) {
        const offsetMs = Math.max(0, Date.parse(e.ts) - start);
        if (e.type === 'routing') timeline.push({ at: e.ts, offsetMs, kind: 'routing', title: `Routed to ${e.agent}`, detail: e.reason, agent: e.agent });
        else if (e.type === 'tool.progress' && (e.step.state === 'done' || e.step.state === 'failed')) timeline.push({ at: e.ts, offsetMs, kind: 'step', title: e.step.label ?? e.step.id, detail: e.step.resultSummary, status: e.step.state === 'done' ? 'ok' : 'failed', operation: e.step.operation });
        else if (e.type === 'block.start' && e.block.type !== 'plan_steps') timeline.push({ at: e.ts, offsetMs, kind: e.block.type === 'text' ? 'text' : 'block', title: e.block.title ?? e.block.type, sources: e.block.provenance.sources.map((s) => s.label) });
      }
      timeline.push({ at: r.at, offsetMs: r.durationMs, kind: 'outcome', title: `Outcome: ${r.outcome}`, detail: r.error, status: r.outcome === 'failed' ? 'failed' : 'ok' });
      const body: AuditRunTrace = {
        runId: r.runId,
        at: r.at,
        durationMs: r.durationMs,
        user: { id: r.userId, name: Object.values(PERSONAS).find((p) => p.id === r.userId)?.name ?? r.userId },
        threadId: r.threadId,
        question: r.question,
        maskedIdentifiers: r.maskedIdentifiers,
        agent: r.route.agent,
        route: { intent: r.route.agent, agent: r.route.agent, confidence: null, mode: r.route.mode },
        outcome: r.outcome,
        error: r.error,
        modelVersion: r.modelVersion,
        buildId: r.buildId,
        usage: r.usage.map((u) => ({ model: u.model, role: u.role, inputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens, costUsd: u.costUsd })),
        costUsd: r.totalCostUsd,
        toolCalls: r.toolCalls,
        numericRemovals: r.numericRemovals,
        timeline,
        partial: events.length === 0,
        truncated: false,
      };
      return json(res, 200, body);
    }
    if (method === 'POST' && path === '/v1/stream/ticket') {
      const ticket = id('tkt_', 24);
      tickets.set(ticket, pid);
      setTimeout(() => tickets.delete(ticket), 30_000);
      return json(res, 200, { ticket });
    }
    if (path === '/v1/threads') {
      if (method === 'GET') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const archived = url.searchParams.get('archived') === 'true';
        const list = [...threads.values()].filter((t) => mine(t) && t.summary.archived === archived && t.summary.title.toLowerCase().includes(q)).map((t) => t.summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        return json(res, 200, { threads: list });
      }
      if (method === 'POST') {
        const body = await readBody<{ title?: string }>(req);
        return json(res, 201, thread(who.id, id('thr_', 12), body.title ?? 'New conversation').summary);
      }
    }
    const one = /^\/v1\/threads\/([^/]+)$/.exec(path);
    if (one) {
      const t = threads.get(decodeURIComponent(one[1]!));
      if (!mine(t)) return json(res, 404, { code: 'NOT_FOUND' });
      if (method === 'GET') return json(res, 200, t!.summary);
      if (method === 'PATCH') {
        const patch = await readBody<{ title?: string; archived?: boolean }>(req);
        if (patch.title !== undefined) t!.summary.title = patch.title.slice(0, 120) || t!.summary.title;
        if (patch.archived !== undefined) t!.summary.archived = patch.archived;
        save(t!.summary.threadId);
        return json(res, 200, t!.summary);
      }
      if (method === 'DELETE') {
        t!.deleted = true;
        save(t!.summary.threadId);
        return json(res, 204);
      }
    }
    const send = /^\/v1\/threads\/([^/]+)\/messages$/.exec(path);
    if (method === 'POST' && send) {
      const threadId = decodeURIComponent(send[1]!);
      const existing = threads.get(threadId);
      if (existing && !mine(existing)) return json(res, 404, { code: 'NOT_FOUND' });
      const body = await readBody<SendMessageRequest>(req);
      if (typeof body.input?.text !== 'string' || !body.input.text.trim()) return json(res, 400, { code: 'EMPTY' });
      body.input.text = body.input.text.replace(/\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{32,}|AKIA[0-9A-Z]{16})\b/g, '⟨SECRET⟩');
      const t = thread(who.id, threadId);
      if (t.summary.turns === 0 && t.summary.title === 'New conversation') t.summary.title = body.input.text.replace(/\s+/g, ' ').trim().slice(0, 80);
      t.summary.turns += 1;
      save(threadId);
      const messageId = id('msg_', 8);
      const runId = `R-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(2).toString('hex')}`;
      const accepted = emit(threadId, { type: 'message.accepted', messageId, clientMessageId: body.clientMessageId, text: body.input.text } as Emit);
      void runTurn(who, threadId, runId, body);
      return json(res, 202, { messageId, runId, threadId, seq: accepted.seq });
    }
    const cancel = /^\/v1\/runs\/([^/]+)\/cancel$/.exec(path);
    if (method === 'POST' && cancel) {
      cancelRun(decodeURIComponent(cancel[1]!));
      return json(res, 202, {});
    }
    json(res, 404, { code: 'NOT_FOUND' });
  }

  const cancelRun = (runId: string) => {
    const r = runs.get(runId);
    if (!r || r.done) return;
    r.abort.abort();
    r.done = true;
    emit(r.threadId, { type: 'run.cancelled', runId, completedSteps: [] } as Emit);
  };

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: { threshold: 1024 } });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const ticket = url.searchParams.get('ticket') ?? '';
    const owner = tickets.get(ticket);
    if (gate && !gate.allowed(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if ((url.pathname !== '/v1/stream' && url.pathname !== '/v1/voice') || !owner || !tickets.delete(ticket)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (url.pathname === '/v1/voice') return voice.handleUpgrade(req, socket, head, { vocabulary, owner: PERSONAS[owner]!.id });
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.set(ws, { persona: owner, subs: new Set() });
      ws.on('message', (raw) => onMessage(ws, raw));
      ws.on('close', () => sockets.delete(ws));
    });
  });

  const replay = (ws: WebSocket, threadId: string, lastSeq: number) => {
    const t = threads.get(threadId);
    const s = sockets.get(ws);
    if (!t || !s || t.owner !== PERSONAS[s.persona]!.id) return;
    for (const e of t.events) if (e.seq > lastSeq) ws.send(JSON.stringify(e));
  };

  function onMessage(ws: WebSocket, raw: unknown) {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw)) as ClientMessage;
    } catch {
      return;
    }
    const s = sockets.get(ws);
    if (!s) return;
    if (msg.type === 'hello') {
      ws.send(JSON.stringify({ type: 'welcome', sessionId: id('ses_', 12), serverTime: new Date().toISOString(), heartbeatSeconds: 20 }));
      for (const { threadId, lastSeq } of msg.resume) {
        s.subs.add(threadId);
        replay(ws, threadId, lastSeq);
      }
    } else if (msg.type === 'subscribe') {
      s.subs.add(msg.threadId);
      replay(ws, msg.threadId, msg.lastSeq);
    } else if (msg.type === 'unsubscribe') s.subs.delete(msg.threadId);
    else if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    else if (msg.type === 'run.cancel') cancelRun(msg.runId);
  }

  server.listen(port);
  return {
    server,
    close: () =>
      new Promise<void>((done) => {
        for (const r of runs.values()) r.abort.abort();
        for (const ws of sockets.keys()) ws.terminate();
        wss.close();
        voice.close();
        server.close(() => void (store?.flush() ?? Promise.resolve()).then(() => done()));
      }),
  };
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

/** Serves the built shell; unknown paths get index.html so deep links work. */
function staticFiles(dir: string) {
  const root = resolve(dir);
  const sender = fileSender();
  sender.warm(root);
  return (path: string, res: ServerResponse) => {
    let decoded = '/';
    try {
      decoded = decodeURIComponent(path);
    } catch {
      // A malformed path gets the app.
    }
    const target = resolve(join(root, decoded));
    const inside = target.startsWith(root + sep) || target === root;
    const file = inside && existsSync(target) && statSync(target).isFile() ? target : join(root, 'index.html');
    sender.send(res, file, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff' });
  };
}
