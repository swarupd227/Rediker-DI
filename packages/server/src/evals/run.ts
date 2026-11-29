// Runs the golden set through the Concierge in-process (offline planner by default; --live uses Claude)
// and checks each turn's outcome, metric, breakdown and wording. Run: npm run eval [-- --live]
import { AnthropicModelClient, AuditLog, Concierge, hasClaudeCredentials, type RunSink } from '@rdi/agents';
import type { Block } from '@rdi/block-schemas';
import { SemanticService } from '@rdi/semantic';
import { readerPool } from '@rdi/warehouse';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PERSONAS } from '../personas.ts';
import { GOLDEN } from './sets.ts';

const live = process.argv.includes('--live');
if (live && !hasClaudeCredentials()) {
  console.error('--live needs DI_ANTHROPIC_API_KEY in .env');
  process.exit(1);
}
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const pool = readerPool();
const semantic = await SemanticService.create(pool, 'murthys_academy');
const audit = new AuditLog({ dir: join(tmpdir(), `rdi-eval-${Date.now()}`) });
const concierge = new Concierge({ semantic, pool, model: live ? new AnthropicModelClient() : null, audit, tenant: 'murthys_academy' });

interface Recorded {
  text: string[];
  blocks: Block[];
  routed: string[];
}

function recorder(): { sink: RunSink; rec: Recorded } {
  const rec: Recorded = { text: [], blocks: [], routed: [] };
  const sink: RunSink = {
    signal: new AbortController().signal,
    routing: (agent) => rec.routed.push(agent),
    plan: () => 'plan',
    step: () => {},
    text: async (md) => void rec.text.push(md),
    block: async (b) => void rec.blocks.push(b),
    suggestion: () => {},
  };
  return { sink, rec };
}

let pass = 0;
const failures: string[] = [];
for (const c of GOLDEN.filter((x) => !only || x.id === only)) {
  const { sink, rec } = recorder();
  const who = PERSONAS[c.persona]!;
  const before = (await audit.recent(1))[0]?.runId;
  const runId = `E-${c.id}-${Date.now()}`;
  let error = '';
  try {
    await concierge.run(who, { threadId: `eval-${c.id}`, runId, text: c.question, contextLabels: [] }, sink);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const rec2 = (await audit.recent(5)).find((r) => r.runId === runId);
  void before;
  const problems: string[] = [];
  if (error) problems.push(`threw: ${error}`);
  if (rec2?.outcome !== c.outcome) problems.push(`outcome ${rec2?.outcome} (want ${c.outcome})`);
  const calls = (rec2?.toolCalls ?? []).filter((t) => t.ok);
  const metrics = calls.flatMap((t) => {
    const input = t.input as { metrics?: string[]; metric?: string; request?: { metrics?: string[] } };
    return input.metrics ?? input.request?.metrics ?? (input.metric ? [input.metric] : []);
  });
  if (c.metric && !c.metric.some((m) => metrics.includes(m))) problems.push(`metrics [${metrics.join(', ')}] (want one of ${c.metric.join(', ')})`);
  if (c.by) {
    const dims = calls.flatMap((t) => {
      const input = t.input as { dimensions?: string[]; request?: { dimensions?: string[] } };
      return input.dimensions ?? input.request?.dimensions ?? [];
    });
    if (!dims.includes(c.by)) problems.push(`grouped by [${dims.join(', ')}] (want ${c.by})`);
  }
  const all = [...rec.text, ...rec.blocks.map((b) => JSON.stringify(b.data))].join(' ');
  if (c.says && !c.says.test(all)) problems.push(`answer does not say ${c.says}`);
  if (problems.length) failures.push(`✗ ${c.id} (${c.persona}): ${c.question}\n    ${problems.join('\n    ')}\n    said: ${rec.text.join(' ').slice(0, 220)}`);
  else pass++;
  console.log(`${problems.length ? '✗' : '✓'} ${c.id.padEnd(14)} ${rec.text[0]?.replace(/\s+/g, ' ').slice(0, 110) ?? rec.blocks.map((b) => b.type).join(',')}`);
}
const total = only ? 1 : GOLDEN.length;
console.log(`\n${pass}/${total} passed (${live ? 'live Claude' : 'offline planner'})`);
if (failures.length) console.log(`\n${failures.join('\n')}`);
await pool.end();
process.exit(failures.length ? 1 : 0);
