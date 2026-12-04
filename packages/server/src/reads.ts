// Which notifications each person has read (rdi_app.app_read), so a restart doesn't bring them back.
import type { Pool } from '@rdi/warehouse';

export class Reads {
  private readonly memory = new Set<string>();

  constructor(private readonly pool?: Pool) {}

  async add(userId: string, ids: string[]) {
    const rows = ids.slice(0, 200).map((id) => [userId, id.slice(0, 80)]);
    if (!rows.length) return;
    if (!this.pool) return void rows.forEach(([u, n]) => this.memory.add(`${u}|${n}`));
    await this.pool.query('INSERT IGNORE INTO app_read (user_id, note_id) VALUES ?', [rows]);
  }

  async of(userId: string): Promise<Set<string>> {
    if (!this.pool) return new Set([...this.memory].filter((k) => k.startsWith(`${userId}|`)).map((k) => k.slice(userId.length + 1)));
    const [rows] = (await this.pool.query('SELECT note_id FROM app_read WHERE user_id = ?', [userId])) as unknown as [{ note_id: string }[]];
    return new Set(rows.map((r) => r.note_id));
  }
}
