// What people did with DI's answers: feedback they sent and what they took out as a file. Kept in the
// app schema (rdi_app.app_activity); without a pool it lives in memory (tests, offline runs).
import { randomBytes } from 'node:crypto';
import type { ActivityEntry } from '@rdi/block-schemas';
import type { Pool } from '@rdi/warehouse';

export type NewActivity = Omit<ActivityEntry, 'id' | 'at'>;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Reads a request body into an entry; null when it carries nothing worth keeping. */
export function readActivity(path: string, body: Record<string, unknown>): Omit<NewActivity, 'userId' | 'userName'> | null {
  if (path === '/v1/feedback') {
    const runId = text(body.runId, 60);
    const rating = body.rating === 'up' || body.rating === 'down' ? body.rating : undefined;
    return runId && rating ? { kind: 'answer_feedback', runId, rating, comment: text(body.comment, 500) || undefined } : null;
  }
  if (path === '/v1/feedback/general') {
    const comment = text(body.comment, 500);
    return comment ? { kind: 'feedback', comment, page: text(body.page, 200) } : null;
  }
  const format = body.format === 'csv' || body.format === 'pdf' ? body.format : undefined;
  const rows = typeof body.rows === 'number' && Number.isInteger(body.rows) && body.rows >= 0 ? body.rows : undefined;
  return format ? { kind: 'export', format, title: text(body.title, 200), page: text(body.page, 200), rows } : null;
}

export class ActivityLog {
  private readonly memory: ActivityEntry[] = [];

  constructor(private readonly pool?: Pool) {}

  async add(entry: NewActivity): Promise<void> {
    const full: ActivityEntry = { ...entry, id: `act_${randomBytes(9).toString('hex')}`, at: new Date().toISOString() };
    if (!this.pool) {
      this.memory.unshift(full);
      return;
    }
    await this.pool.query('INSERT INTO app_activity (id, at, user_id, kind, record) VALUES (?, ?, ?, ?, ?)', [full.id, full.at.slice(0, 23).replace('T', ' '), full.userId, full.kind, JSON.stringify(full)]);
  }

  async recent(limit = 100): Promise<ActivityEntry[]> {
    if (!this.pool) return this.memory.slice(0, limit);
    const [rows] = (await this.pool.query('SELECT record FROM app_activity ORDER BY at DESC LIMIT ?', [limit])) as unknown as [{ record: ActivityEntry | string }[]];
    return rows.map((r) => (typeof r.record === 'string' ? (JSON.parse(r.record) as ActivityEntry) : r.record));
  }
}
