// Rediker DI experience server: the REST and WebSocket protocol DI Next's shell speaks (spec 12),
// backed by the K-12 Concierge, Student 360 and module views. Threads are kept in memory; a restart
// starts with an empty task list.
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AppId, AppViewId, ClientMessage, HomeBriefing, SearchResult, SendMessageRequest, Session, StreamEvent, StreamingEnvelope, ThreadSummary } from '@rdi/block-schemas';
import { AuditLog, Concierge, k12Home, k12View, searchStudents, student360, StudentNotFound, type K12ViewId, type RunSink } from '@rdi/agents';
import type { SemanticService } from '@rdi/semantic';
import type { Pool } from '@rdi/warehouse';
import { DEFAULT_PERSONA, isPersona, PERSONAS, type PersonaDef } from './personas.ts';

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
  staticDir?: string;
}

const id = (prefix: string, n = 12) => `${prefix}${randomBytes(n).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, n)}`;
const blockId = () => id('blk_', 16);
const VIEWS: K12ViewId[] = ['students', 'attendance', 'behavior', 'enrollment', 'academics', 'contacts', 'earlywarning', 'dq'];
const VIEW_APP: Record<K12ViewId, AppId> = { students: 'students', attendance: 'attendance', behavior: 'behavior', enrollment: 'enrollment', academics: 'academics', contacts: 'contacts', earlywarning: 'earlywarning', dq: 'dq' };

export function startServer(deps: ServerDeps) {
  const { port, semantic, pool, concierge } = deps;
  const threads = new Map<string, Thread>();
  const sockets = new Map<WebSocket, { persona: string; subs: Set<string> }>();
  const tickets = new Map<string, string>();
  const runs = new Map<string, { threadId: string; abort: AbortController; done: boolean }>();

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
    }
    return t;
  };
  const emit = (threadId: string, e: Emit) => {
    const t = threads.get(threadId)!;
    const event = { ...e, threadId, seq: ++t.seq, ts: new Date().toISOString() } as unknown as StreamEvent;
    t.events.push(event);
    t.summary.updatedAt = event.ts;
    const json = JSON.stringify(event);
    for (const [ws, s] of sockets) if (s.subs.has(threadId) && ws.readyState === ws.OPEN) ws.send(json);
    return event;
  };

  /** Maps a run's sink calls to stream events, as DI Next's live runtime does. */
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
    try {
      await concierge.run(who, { threadId, runId, text: body.input.text, contextLabels: (body.context ?? []).map((c) => c.label) }, sinkFor(threadId, runId, abort.signal));
      if (abort.signal.aborted) return;
      runs.get(runId)!.done = true;
      emit(threadId, { type: 'run.completed', runId } as Emit);
    } catch (err) {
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
      permissions: { queryBrowser: p.canViewSql, dashboardAdmin: false },
      slashCommands: [],
      flags: { voiceMediumConfirm: false, handsFree: false },
      voice: { available: false, reason: 'Voice is not set up for this demo.', speakByDefault: false },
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
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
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
        ...students.map((s) => ({ kind: 'member' as const, id: String(s.enrollmentId), label: s.name, detail: `Grade ${s.gradeLevel} · ${s.homeroom} · ${s.schoolYear}`, link: `/students/${s.enrollmentId}` })),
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
    if (method === 'GET' && path === '/v1/notifications') return json(res, 200, { notifications: [] });
    if (method === 'POST' && path === '/v1/notifications/read') return json(res, 204);
    if (method === 'POST' && (path === '/v1/feedback' || path === '/v1/feedback/general')) {
      await readBody(req);
      return json(res, 204);
    }
    if (method === 'GET' && path === '/v1/audit/runs') {
      if (!who.apps.includes('audit')) return json(res, 404, { code: 'NOT_FOUND' });
      return json(res, 200, { records: await deps.audit.recent(100), unmatched: await deps.audit.unmatched(50) });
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
        return json(res, 200, t!.summary);
      }
      if (method === 'DELETE') {
        t!.deleted = true;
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

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    const ticket = url.searchParams.get('ticket') ?? '';
    const owner = tickets.get(ticket);
    if (url.pathname !== '/v1/stream' || !owner || !tickets.delete(ticket)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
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
        server.close(() => done());
      }),
  };
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

/** Serves the built shell; unknown paths get index.html so deep links work. */
function staticFiles(dir: string) {
  const root = resolve(dir);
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
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff' });
    createReadStream(file).pipe(res);
  };
}
