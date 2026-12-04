// The app's own state, apart from the warehouse: settings (the encrypted AI key) and conversations.
// It lives in its own schema (rdi_app) so rebuilding the warehouse never touches it, under its own
// account that can write there and nowhere else. The loader creates both.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { createPool } from './db.ts';

export const APP_SCHEMA = process.env.DI_APP_DB_NAME ?? 'rdi_app';
export const APP_USER = 'rdi_app';
/** Local development default only; deployments set DI_DB_APP_PASSWORD. */
export const appPassword = () => process.env.DI_DB_APP_PASSWORD ?? 'rdi_app_local';

export const appUrl = () => {
  const u = new URL(process.env.DI_DB_HOST_URL ?? 'mysql://127.0.0.1:3309');
  u.username = APP_USER;
  u.password = appPassword();
  u.pathname = `/${APP_SCHEMA}`;
  return u.toString();
};

export const appPool = () => createPool(appUrl(), { connectionLimit: 4 });

/** DDL for the app schema; idempotent, run by the loader with the root account. */
export const APP_DDL = [
  `CREATE TABLE IF NOT EXISTS app_setting (k VARCHAR(64) PRIMARY KEY, v TEXT NOT NULL, updated_by VARCHAR(120) NULL, updated_at DATETIME NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS app_thread (thread_id VARCHAR(40) PRIMARY KEY, owner VARCHAR(64) NOT NULL, summary JSON NOT NULL, deleted TINYINT NOT NULL DEFAULT 0, seq INT NOT NULL DEFAULT 0, KEY (owner))`,
  `CREATE TABLE IF NOT EXISTS app_event (thread_id VARCHAR(40) NOT NULL, seq INT NOT NULL, event JSON NOT NULL, PRIMARY KEY (thread_id, seq))`,
  // One row per AI turn: who asked, how it was routed, every tool call, tokens, cost and outcome.
  `CREATE TABLE IF NOT EXISTS app_audit (run_id VARCHAR(40) PRIMARY KEY, at DATETIME(3) NOT NULL, user_id VARCHAR(64) NOT NULL, outcome VARCHAR(24) NOT NULL, record JSON NOT NULL, KEY (at))`,
  // Feedback people sent and files they exported.
  `CREATE TABLE IF NOT EXISTS app_activity (id VARCHAR(40) PRIMARY KEY, at DATETIME(3) NOT NULL, user_id VARCHAR(64) NOT NULL, kind VARCHAR(24) NOT NULL, record JSON NOT NULL, KEY (at))`,
  // Follow-ups: proposed, then approved or rejected by a person.
  `CREATE TABLE IF NOT EXISTS app_task (id VARCHAR(40) PRIMARY KEY, at DATETIME(3) NOT NULL, status VARCHAR(16) NOT NULL, record JSON NOT NULL, KEY (at))`,
  `CREATE TABLE IF NOT EXISTS app_report (id VARCHAR(40) PRIMARY KEY, at DATETIME(3) NOT NULL, owner VARCHAR(64) NOT NULL, record JSON NOT NULL, KEY (owner, at))`,
  // What each person pinned to their Home.
  `CREATE TABLE IF NOT EXISTS app_pin (id VARCHAR(40) PRIMARY KEY, at DATETIME(3) NOT NULL, owner VARCHAR(64) NOT NULL, record JSON NOT NULL, KEY (owner, at))`,
  // Which notifications each person has read.
  `CREATE TABLE IF NOT EXISTS app_read (user_id VARCHAR(64) NOT NULL, note_id VARCHAR(80) NOT NULL, PRIMARY KEY (user_id, note_id))`,
];

// ---- secrets ------------------------------------------------------------------------------------

/** The key that encrypts stored secrets: DI_SECRET_KEY in a deployment, a fixed one for local development. */
function secretKey(): Buffer {
  const configured = process.env.DI_SECRET_KEY;
  if (!configured && process.env.NODE_ENV === 'production') throw new Error('DI_SECRET_KEY must be set in production');
  return createHash('sha256').update(configured ?? 'rediker-di-local-development-only').digest();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.');
}

export function decryptSecret(sealed: string): string {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('Unreadable secret');
  const decipher = createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
}

// ---- settings -----------------------------------------------------------------------------------

export interface StoredSetting {
  value: string;
  updatedBy: string | null;
  updatedAt: string;
}

export class SettingStore {
  constructor(private readonly pool: Pool) {}

  async get(k: string): Promise<StoredSetting | null> {
    const [rows] = (await this.pool.query('SELECT v, updated_by, updated_at FROM app_setting WHERE k = ?', [k])) as unknown as [{ v: string; updated_by: string | null; updated_at: string }[]];
    const r = rows[0];
    return r ? { value: r.v, updatedBy: r.updated_by, updatedAt: r.updated_at.replace(' ', 'T') + 'Z' } : null;
  }

  async set(k: string, value: string, by: string | null) {
    await this.pool.query('INSERT INTO app_setting (k, v, updated_by, updated_at) VALUES (?, ?, ?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE v = VALUES(v), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)', [k, value, by]);
  }
}
