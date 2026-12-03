// Saved reports in the app schema (rdi_app.app_report). Each belongs to one person and only they see it.
import { reportDue, type ReportStore } from '@rdi/agents';
import type { AppNotification, SavedReport } from '@rdi/block-schemas';
import type { Pool } from '@rdi/warehouse';

export class Reports implements ReportStore {
  private readonly memory = new Map<string, SavedReport>();

  constructor(private readonly pool?: Pool) {}

  async save(report: SavedReport) {
    if (!this.pool) return void this.memory.set(report.id, structuredClone(report));
    await this.pool.query('INSERT INTO app_report (id, at, owner, record) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE record = VALUES(record)', [report.id, report.createdAt.slice(0, 23).replace('T', ' '), report.ownerId, JSON.stringify(report)]);
  }

  async mine(owner: string): Promise<SavedReport[]> {
    if (!this.pool) return [...this.memory.values()].filter((r) => r.ownerId === owner).map((r) => structuredClone(r)).reverse();
    const [rows] = (await this.pool.query('SELECT record FROM app_report WHERE owner = ? ORDER BY at DESC LIMIT 100', [owner])) as unknown as [{ record: SavedReport | string }[]];
    return rows.map((r) => (typeof r.record === 'string' ? (JSON.parse(r.record) as SavedReport) : r.record));
  }

  async remove(owner: string, id: string) {
    if (!this.pool) return void (this.memory.get(id)?.ownerId === owner && this.memory.delete(id));
    await this.pool.query('DELETE FROM app_report WHERE id = ? AND owner = ?', [id, owner]);
  }
}

export function reportNotifications(reports: SavedReport[], read: ReadonlySet<string>, now = new Date()): AppNotification[] {
  return reports.filter((r) => reportDue(r, now)).map((r) => {
    const id = `${r.id}:${r.openedAt ?? 'new'}`;
    return { id, group: 'agent_runs' as const, title: 'A report is due', detail: r.title, at: now.toISOString(), read: read.has(id), link: '/reports' };
  });
}
