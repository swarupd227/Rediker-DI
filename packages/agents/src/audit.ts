// AI audit record and usage ledger (spec 26.10, 28.2). One record per turn: who asked,
// how it was routed, every tool call, tokens and cost, and the outcome. With a database pool the
// records go to rdi_app.app_audit and survive restarts; without one (tests, evals) to a local file.
// Questions nothing in the catalog could answer are the records whose outcome is "unmatched".
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from '@rdi/warehouse';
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
  constructor(private readonly target: { pool: Pool } | { dir: string } = { dir: DATA_DIR }) {}

  async write(r: Omit<AuditRecord, 'usage' | 'totalCostUsd'> & { usage: Usage[] }) {
    const usage = r.usage.map((u) => ({ ...u, costUsd: Math.round(costUsd(u) * 1e6) / 1e6 }));
    const record: AuditRecord = { ...r, usage, totalCostUsd: Math.round(usage.reduce((s, u) => s + u.costUsd, 0) * 1e6) / 1e6 };
    if ('pool' in this.target) {
      await this.target.pool.query('INSERT INTO app_audit (run_id, at, user_id, outcome, record) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE record = VALUES(record), outcome = VALUES(outcome)', [record.runId, record.at.replace('T', ' ').replace('Z', ''), record.userId, record.outcome, JSON.stringify(record)]);
    } else {
      await mkdir(this.target.dir, { recursive: true });
      await appendFile(join(this.target.dir, 'ai-audit.jsonl'), `${JSON.stringify(record)}\n`);
    }
    return record;
  }

  /** The most recent records, newest first. */
  async recent(limit = 50): Promise<AuditRecord[]> {
    if ('pool' in this.target) {
      const [rows] = (await this.target.pool.query('SELECT record FROM app_audit ORDER BY at DESC LIMIT ?', [limit])) as unknown as [{ record: AuditRecord | string }[]];
      return rows.map((r) => (typeof r.record === 'string' ? (JSON.parse(r.record) as AuditRecord) : r.record));
    }
    const text = await readFile(join(this.target.dir, 'ai-audit.jsonl'), 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .reverse()
      .map((l) => JSON.parse(l) as AuditRecord);
  }

  async find(runId: string): Promise<AuditRecord | null> {
    if ('pool' in this.target) {
      const [rows] = (await this.target.pool.query('SELECT record FROM app_audit WHERE run_id = ?', [runId])) as unknown as [{ record: AuditRecord | string }[]];
      const r = rows[0]?.record;
      return r ? (typeof r === 'string' ? (JSON.parse(r) as AuditRecord) : r) : null;
    }
    return (await this.recent(10_000)).find((r) => r.runId === runId) ?? null;
  }
}
