// Blocks people pinned to their Home, in the app schema (rdi_app.app_pin). A pin is the block as it
// was shown, so its figures stay those of that day; each belongs to one person and only they see it.
import { createHash } from 'node:crypto';
import { validateBlock, type Block, type PinnedBlock } from '@rdi/block-schemas';
import type { Pool } from '@rdi/warehouse';

export const MAX_PINS = 20;
const MAX_CHARS = 200_000;

/** The pin for a block the person is looking at, or null when it isn't a block DI would display. */
export function newPin(owner: string, raw: unknown, now = new Date()): PinnedBlock | null {
  if (!raw || typeof raw !== 'object' || JSON.stringify(raw).length > MAX_CHARS) return null;
  const block = { ...(raw as Block), status: 'complete' } as Block;
  if (!validateBlock(block).ok) return null;
  // Pinning the same thing twice keeps one pin.
  const id = `pin_${createHash('sha256').update(`${owner}|${block.type}|${block.title ?? ''}|${JSON.stringify(block.data)}`).digest('hex').slice(0, 20)}`;
  return { id, pinnedAt: now.toISOString(), block: { ...block, actions: block.actions?.filter((a) => a.kind !== 'pin') } };
}

export class Pins {
  private readonly memory = new Map<string, PinnedBlock & { owner: string }>();

  constructor(private readonly pool?: Pool) {}

  async save(owner: string, pin: PinnedBlock) {
    if (!this.pool) return void this.memory.set(pin.id, { ...structuredClone(pin), owner });
    await this.pool.query('INSERT INTO app_pin (id, at, owner, record) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE record = VALUES(record)', [pin.id, pin.pinnedAt.slice(0, 23).replace('T', ' '), owner, JSON.stringify(pin)]);
  }

  async mine(owner: string): Promise<PinnedBlock[]> {
    if (!this.pool) return [...this.memory.values()].filter((p) => p.owner === owner).map(({ owner: _, ...p }) => structuredClone(p)).reverse();
    const [rows] = (await this.pool.query('SELECT record FROM app_pin WHERE owner = ? ORDER BY at DESC LIMIT ?', [owner, MAX_PINS])) as unknown as [{ record: PinnedBlock | string }[]];
    return rows.map((r) => (typeof r.record === 'string' ? (JSON.parse(r.record) as PinnedBlock) : r.record));
  }

  async remove(owner: string, id: string) {
    if (!this.pool) return void (this.memory.get(id)?.owner === owner && this.memory.delete(id));
    await this.pool.query('DELETE FROM app_pin WHERE id = ? AND owner = ?', [id, owner]);
  }
}
