// Asks one question over the same REST + WebSocket protocol the shell uses, and prints what streams
// back. Run: npx tsx src/evals/ask.ts [--base=http://localhost:5175] [--persona=dean] "question"
import WebSocket from 'ws';

const args = process.argv.slice(2);
const base = args.find((a) => a.startsWith('--base='))?.slice(7) ?? 'http://localhost:8788';
const persona = args.find((a) => a.startsWith('--persona='))?.slice(10) ?? 'principal';
const question = args.filter((a) => !a.startsWith('--')).join(' ') || 'How many students are enrolled by grade?';

const res = await fetch(`${base}/v1/session?persona=${persona}`);
const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
const headers = { 'content-type': 'application/json', cookie };
const thread = (await (await fetch(`${base}/v1/threads`, { method: 'POST', headers, body: '{}' })).json()) as { threadId: string };
const { ticket } = (await (await fetch(`${base}/v1/stream/ticket`, { method: 'POST', headers })).json()) as { ticket: string };
const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/v1/stream?ticket=${ticket}`);
const texts = new Map<string, string>();
const started = Date.now();
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'hello', clientVersion: 'probe', locale: 'en-US', blockSupport: {}, resume: [{ threadId: thread.threadId, lastSeq: 0 }] }));
  void fetch(`${base}/v1/threads/${thread.threadId}/messages`, { method: 'POST', headers, body: JSON.stringify({ clientMessageId: 'probe1', input: { kind: 'text', text: question }, inputChannel: 'text', context: [] }) });
});
ws.on('message', (raw) => {
  const e = JSON.parse(String(raw)) as { type: string; [k: string]: unknown };
  if (e.type === 'routing') console.log(`→ ${e.agent as string}`);
  if (e.type === 'tool.progress') {
    const s = e.step as { label?: string; state: string; resultSummary?: string };
    if (s.state === 'done' || s.state === 'failed') console.log(`  · ${s.label ?? ''} ${s.state}${s.resultSummary ? `: ${s.resultSummary}` : ''}`);
  }
  if (e.type === 'token.delta') texts.set(e.blockId as string, (texts.get(e.blockId as string) ?? '') + (e.text as string));
  if (e.type === 'block.end' && texts.has(e.blockId as string)) console.log(`\n${texts.get(e.blockId as string)}\n`);
  if (e.type === 'block.start') {
    const b = e.block as { type: string; title?: string };
    if (b.type !== 'text' && b.type !== 'plan_steps') console.log(`  [${b.type}] ${b.title ?? ''}`);
  }
  if (e.type === 'block.patch') {
    const ops = e.ops as { path: string; value: unknown }[];
    const msg = ops.find((o) => o.path === '/message')?.value;
    if (msg) console.log(`  notice: ${String(msg)}`);
  }
  if (e.type === 'run.completed' || e.type === 'run.failed') {
    console.log(`${e.type} in ${Date.now() - started} ms${e.type === 'run.failed' ? `: ${JSON.stringify(e.error)}` : ''}`);
    ws.close();
  }
});
