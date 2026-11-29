// Conversations kept in the app schema (rdi_app), so a restart or a deploy keeps everyone's tasks.
// Events are appended in order; a thread is replayed from them when someone reopens it.
import type { StreamEvent, ThreadSummary } from '@rdi/block-schemas';
import type { Pool } from '@rdi/warehouse';

export interface StoredThread {
  owner: string;
  summary: ThreadSummary;
  events: StreamEvent[];
  seq: number;
  deleted: boolean;
}

export class ThreadStore {
  /** Writes go one after another, so events land in order even when they arrive faster than MySQL. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly pool: Pool) {}

  async loadAll(): Promise<Map<string, StoredThread>> {
    const out = new Map<string, StoredThread>();
    const [threads] = (await this.pool.query('SELECT thread_id, owner, summary, deleted, seq FROM app_thread')) as unknown as [{ thread_id: string; owner: string; summary: ThreadSummary | string; deleted: number; seq: number }[]];
    for (const t of threads) out.set(t.thread_id, { owner: t.owner, summary: typeof t.summary === 'string' ? (JSON.parse(t.summary) as ThreadSummary) : t.summary, events: [], seq: t.seq, deleted: Boolean(t.deleted) });
    const [events] = (await this.pool.query('SELECT thread_id, event FROM app_event ORDER BY thread_id, seq')) as unknown as [{ thread_id: string; event: StreamEvent | string }[]];
    for (const e of events) out.get(e.thread_id)?.events.push(typeof e.event === 'string' ? (JSON.parse(e.event) as StreamEvent) : e.event);
    return out;
  }

  saveThread(threadId: string, t: StoredThread) {
    this.enqueue(() => this.pool.query('INSERT INTO app_thread (thread_id, owner, summary, deleted, seq) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE summary = VALUES(summary), deleted = VALUES(deleted), seq = VALUES(seq)', [threadId, t.owner, JSON.stringify(t.summary), t.deleted ? 1 : 0, t.seq]));
  }

  saveEvent(e: StreamEvent) {
    this.enqueue(() => this.pool.query('INSERT IGNORE INTO app_event (thread_id, seq, event) VALUES (?, ?, ?)', [e.threadId, e.seq, JSON.stringify(e)]));
  }

  flush() {
    return this.queue;
  }

  private enqueue(write: () => Promise<unknown>) {
    this.queue = this.queue.then(write).catch((err: unknown) => console.error('[threads] could not save:', (err as Error).message));
  }
}
