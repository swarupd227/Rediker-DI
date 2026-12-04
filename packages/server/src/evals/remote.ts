// Runs the golden set against a deployed app, over the same REST and WebSocket protocol the web app
// uses, and checks each turn from the app's own audit record. The tasks it creates are removed again
// (their audit records stay). With live AI on, every question is billed to the app's AI key.
// Usage: RDI_ACCESS_CODE=... npx tsx src/evals/remote.ts --base=https://<app> [--only=id,id] [--out=file.json]
import { validateBlock, type AuditRunTrace } from '@rdi/block-schemas';
import { writeFileSync } from 'node:fs';
import WebSocket from 'ws';
import { problemsWith } from './checks.ts';
import { GOLDEN } from './sets.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const base = arg('base');
if (!base) throw new Error('--base=https://<app> is required');
const only = arg('only')?.split(',');
const out = arg('out');
const TURN_MS = 180_000;

/** The network between here and the app may drop connections: each request is tried three times. */
async function request(path: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(90_000) });
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

let gateCookie = '';
if (process.env.RDI_ACCESS_CODE) {
  const g = await request('/demo-access', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: process.env.RDI_ACCESS_CODE }).toString() });
  gateCookie = g.headers.get('set-cookie')?.split(';')[0] ?? '';
  if (!gateCookie) throw new Error(`The access code was refused (${g.status})`);
}
const headersFor = (persona: string) => ({ 'content-type': 'application/json', cookie: [gateCookie, `rdi_persona=${persona}`].filter(Boolean).join('; ') });

interface Streamed {
  text: Map<string, string>;
  blocks: Map<string, { type: string; title?: string; subtitle?: string; data: Record<string, unknown>; [envelope: string]: unknown }>;
}

/** Sends one question and collects what streams back until the run ends. */
async function ask(persona: string, threadId: string, question: string): Promise<{ runId: string; seen: Streamed; failed?: string; ms: number }> {
  const headers = headersFor(persona);
  const { ticket } = (await (await request('/v1/stream/ticket', { method: 'POST', headers })).json()) as { ticket: string };
  const ws = new WebSocket(`${base!.replace(/^http/, 'ws')}/v1/stream?ticket=${ticket}`, { headers: { cookie: headers.cookie } });
  const seen: Streamed = { text: new Map(), blocks: new Map() };
  try {
    return await new Promise((resolve, reject) => {
      let started = 0;
      const timer = setTimeout(() => reject(new Error('no answer within the time limit')), TURN_MS);
      const done = (v: { runId: string; failed?: string }) => {
        clearTimeout(timer);
        resolve({ ...v, seen, ms: Date.now() - started });
      };
      ws.on('error', reject);
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'hello', clientVersion: 'eval', locale: 'en-US', blockSupport: {}, resume: [{ threadId, lastSeq: 0 }] }));
        started = Date.now();
        void request(`/v1/threads/${threadId}/messages`, { method: 'POST', headers, body: JSON.stringify({ clientMessageId: `eval-${started}`, input: { kind: 'text', text: question }, inputChannel: 'text', context: [] }) }).catch(reject);
      });
      ws.on('message', (raw) => {
        const e = JSON.parse(String(raw)) as { type: string; runId: string; blockId?: string; text?: string; block?: { id: string; type: string; title?: string; subtitle?: string; data: Record<string, unknown> }; ops?: { path: string; value: unknown }[]; error?: { userMessage: string } };
        if (e.type === 'token.delta') seen.text.set(e.blockId!, (seen.text.get(e.blockId!) ?? '') + e.text);
        else if (e.type === 'block.start') seen.blocks.set(e.block!.id, { ...e.block!, data: { ...e.block!.data } });
        else if (e.type === 'block.patch') for (const op of e.ops ?? []) { const b = seen.blocks.get(e.blockId!); if (b) b.data[op.path.slice(1)] = op.value; }
        else if (e.type === 'run.completed') done({ runId: e.runId });
        else if (e.type === 'run.failed') done({ runId: e.runId, failed: e.error?.userMessage ?? 'failed' });
      });
    });
  } finally {
    ws.close();
  }
}

const cases = GOLDEN.filter((c) => !only || only.includes(c.id));
const results: Record<string, unknown>[] = [];
let pass = 0;
let cost = 0;
for (const c of cases) {
  const headers = headersFor(c.persona);
  let threadId = '';
  try {
    threadId = ((await (await request('/v1/threads', { method: 'POST', headers, body: '{}' })).json()) as { threadId: string }).threadId;
    const r = await ask(c.persona, threadId, c.question);
    const trace = (await (await request(`/v1/audit/runs/${r.runId}`, { headers })).json()) as AuditRunTrace;
    const narrative = [...r.seen.text.values()].join(' ').trim();
    const blocks = [...r.seen.blocks.values()].filter((b) => b.type !== 'plan_steps' && b.type !== 'text');
    const problems = problemsWith(c, { outcome: trace.outcome, toolCalls: trace.toolCalls ?? [], shown: [narrative, ...blocks.map((b) => JSON.stringify(b))].join(' '), narrative, removed: trace.numericRemovals ?? [], agent: trace.route?.agent });
    if (r.failed) problems.push(`run failed: ${trace.error ?? r.failed}`);
    for (const b of blocks) {
      // As the web app receives it once complete.
      const v = validateBlock({ ...b, status: 'complete' });
      if (!v.ok) problems.push(`"${b.title ?? b.type}" would not display: ${v.issues.slice(0, 3).join('; ')}`);
    }
    if (!problems.length) pass++;
    cost += trace.costUsd ?? 0;
    const notice = blocks.filter((b) => b.type === 'notice').map((b) => `${String(b.data.message)} ${String(b.data.detail ?? '')}`).join(' ');
    results.push({ id: c.id, persona: c.persona, question: c.question, outcome: trace.outcome, agent: trace.route?.agent, mode: trace.route?.mode, problems, narrative, notice, blocks: blocks.map((b) => b.type), tools: (trace.toolCalls ?? []).map((t) => ({ name: t.name, ok: t.ok, input: t.name === 'submit_answer' ? undefined : t.input, error: t.error })), removed: trace.numericRemovals, models: trace.usage?.map((u) => u.model), costUsd: trace.costUsd, ms: trace.durationMs, wallMs: r.ms });
    console.log(`${problems.length ? '✗' : '✓'} ${c.id.padEnd(16)} ${String(trace.durationMs ?? '').padStart(6)} ms  $${(trace.costUsd ?? 0).toFixed(3)}  ${(narrative || notice || blocks.map((b) => b.type).join(',')).replace(/\s+/g, ' ').slice(0, 100)}${problems.length ? `\n    ${problems.join('\n    ')}` : ''}`);
  } catch (e) {
    results.push({ id: c.id, question: c.question, problems: [`could not run: ${(e as Error).message}`] });
    console.log(`✗ ${c.id.padEnd(16)} could not run: ${(e as Error).message}`);
  } finally {
    if (threadId) await request(`/v1/threads/${threadId}`, { method: 'DELETE', headers }).catch(() => console.log(`    (task ${threadId} was not removed)`));
    if (out) writeFileSync(out, JSON.stringify(results, null, 2));
  }
}
console.log(`\n${pass}/${cases.length} passed against ${base} · AI cost $${cost.toFixed(2)}`);
process.exit(pass === cases.length ? 0 : 1);
