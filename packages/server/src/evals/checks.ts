// What a golden case requires of a turn, shared by the in-process run (run.ts) and the run against a
// deployed app (remote.ts).
import type { EvalCase } from './sets.ts';

export interface Turned {
  outcome?: string;
  toolCalls: { name: string; input: unknown; ok: boolean }[];
  /** Everything shown: the narrative and the blocks (titles, subtitles, data), as one string. */
  shown: string;
  narrative: string;
  /** Sentences the figure check removed from the answer. */
  removed: string[];
  /** The agent the run was routed to. */
  agent?: string;
}

type ToolInput = { metrics?: string[]; metric?: string; dimensions?: string[]; request?: { metrics?: string[]; dimensions?: string[] } };

export function problemsWith(c: EvalCase, t: Turned): string[] {
  const problems: string[] = [];
  const wanted: string[] = [c.outcome].flat();
  if (!wanted.includes(t.outcome ?? '')) problems.push(`outcome ${t.outcome} (want ${wanted.join(' or ')})`);
  if (c.agent && t.agent !== c.agent) problems.push(`answered by ${t.agent} (want ${c.agent})`);
  // An answer that lost a sentence to the figure check, or arrives with no words, is not a good answer.
  if (t.removed.length && t.outcome === 'answer') problems.push(`${t.removed.length} sentence(s) removed: ${t.removed.join(' | ').slice(0, 200)}`);
  if (t.outcome === 'answer' && !t.narrative.trim()) problems.push('the answer has no narrative');
  const inputs = t.toolCalls.filter((x) => x.ok).map((x) => x.input as ToolInput);
  const metrics = inputs.flatMap((i) => i.metrics ?? i.request?.metrics ?? (i.metric ? [i.metric] : []));
  if (t.outcome === 'answer' && c.metric && !c.metric.some((m) => metrics.includes(m))) problems.push(`metrics [${metrics.join(', ')}] (want one of ${c.metric.join(', ')})`);
  if (c.by) {
    const dims = inputs.flatMap((i) => i.dimensions ?? i.request?.dimensions ?? []);
    if (!dims.includes(c.by)) problems.push(`grouped by [${dims.join(', ')}] (want ${c.by})`);
  }
  if (c.says && !c.says.test(t.shown)) problems.push(`answer does not say ${c.says}`);
  return problems;
}
