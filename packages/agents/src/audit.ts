// AI audit record and usage ledger, after DI Next (spec 26.10, 28.2). One JSON line per turn: who asked,
// how it was routed, every tool call, tokens and cost, and the outcome. Local development writes to
// .data/ai-audit.jsonl; questions nothing in the catalog could answer go to .data/unmatched-questions.jsonl.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { costUsd, type Usage } from './model.ts';

export interface ToolCallRecord {
  name: string;
  input: unknown;
  ok: boolean;
  resultRef?: string;
  error?: string;
  ms: number;
}

export interface AuditRecord {
  at: string;
  tenant: string;
  userId: string;
  role: string;
  threadId: string;
  runId: string;
  /** The question after pre-screen masking; raw identifiers are never written. */
  question: string;
  maskedIdentifiers: number;
  route: { agent: string; mode: 'live' | 'offline' | 'deterministic' };
  toolCalls: ToolCallRecord[];
  outcome: string;
  numericRemovals: string[];
  usage: (Usage & { costUsd: number })[];
  totalCostUsd: number;
  modelVersion?: string;
  buildId?: string;
  error?: string;
  durationMs: number;
}

export const DATA_DIR = process.env.DI_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.data');

export class AuditLog {
  constructor(private readonly dir = DATA_DIR) {}

  async write(r: Omit<AuditRecord, 'usage' | 'totalCostUsd'> & { usage: Usage[] }) {
    const usage = r.usage.map((u) => ({ ...u, costUsd: Math.round(costUsd(u) * 1e6) / 1e6 }));
    const record: AuditRecord = { ...r, usage, totalCostUsd: Math.round(usage.reduce((s, u) => s + u.costUsd, 0) * 1e6) / 1e6 };
    await mkdir(this.dir, { recursive: true });
    await appendFile(join(this.dir, 'ai-audit.jsonl'), `${JSON.stringify(record)}\n`);
    if (record.outcome === 'unmatched') await appendFile(join(this.dir, 'unmatched-questions.jsonl'), `${JSON.stringify({ at: record.at, question: record.question, role: record.role })}\n`);
    return record;
  }

  async recent(limit = 50): Promise<AuditRecord[]> {
    const text = await readFile(join(this.dir, 'ai-audit.jsonl'), 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .map((l) => JSON.parse(l) as AuditRecord);
  }

  async unmatched(limit = 50): Promise<{ at: string; question: string; role: string }[]> {
    const text = await readFile(join(this.dir, 'unmatched-questions.jsonl'), 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .map((l) => JSON.parse(l) as { at: string; question: string; role: string });
  }
}
