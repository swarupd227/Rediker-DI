// AI settings for administrators: the Anthropic key Rediker DI's agents use. A key is tested before it
// is saved, stored encrypted in the app schema, and used at once. It never leaves the server again:
// the page sees its last four characters, who set it and when, and the last test.
import { decryptSecret, encryptSecret, type SettingStore } from '@rdi/warehouse';
import { AnthropicModelClient, testClaudeKey, type ModelClient } from './model.ts';

export interface AiConnectionStatus {
  source: 'settings' | 'deployment' | 'none';
  last4: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
  live: boolean;
}

const KEY = 'anthropic_api_key';
const LAST_TEST = 'anthropic_last_test';
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

export class AiConnection {
  private key: string | null = null;
  private source: AiConnectionStatus['source'] = 'none';

  constructor(
    private readonly store: SettingStore,
    /** Called with the model to use whenever the key changes. */
    private readonly apply: (model: ModelClient | null) => void,
    private readonly deploymentKey = process.env.DI_ANTHROPIC_API_KEY ?? null,
  ) {}

  /** Reads the saved key (or the deployment's) and applies it. A saved key wins over the deployment's. */
  async init() {
    const saved = await this.store.get(KEY).catch(() => null);
    let key: string | null = null;
    if (saved) {
      try {
        key = decryptSecret(saved.value);
        this.source = 'settings';
      } catch {
        console.error('[ai] the saved key could not be decrypted (DI_SECRET_KEY changed?); falling back');
      }
    }
    if (!key && this.deploymentKey) {
      key = this.deploymentKey;
      this.source = 'deployment';
    }
    this.key = key;
    if (!key) this.source = 'none';
    this.apply(key ? new AnthropicModelClient(undefined, undefined, key) : null);
    return this.status();
  }

  async status(): Promise<AiConnectionStatus> {
    const saved = this.source === 'settings' ? await this.store.get(KEY) : null;
    const test = await this.store.get(LAST_TEST).catch(() => null);
    return {
      source: this.source,
      last4: this.key ? this.key.slice(-4) : null,
      updatedBy: saved?.updatedBy ?? null,
      updatedAt: saved?.updatedAt ?? null,
      lastTest: test ? (JSON.parse(test.value) as AiConnectionStatus['lastTest']) : null,
      live: Boolean(this.key),
    };
  }

  /** Tests a new key, or the one in use when none is given. Testing the one in use records the result. */
  async test(candidate?: string) {
    const key = candidate?.trim() || this.key;
    if (!key) return { ok: false, message: 'There is no key to test. Paste one first.', ms: 0 };
    if (candidate && !KEY_SHAPE.test(candidate.trim())) return { ok: false, message: 'That does not look like an Anthropic API key (it starts with sk-ant-).', ms: 0 };
    const r = await testClaudeKey(key);
    if (!candidate) await this.store.set(LAST_TEST, JSON.stringify({ at: new Date().toISOString(), ok: r.ok, message: r.message }), null);
    return r;
  }

  /** Saves a key only if it works, then switches to it at once. */
  async save(candidate: string, by: string) {
    const key = candidate.trim();
    if (!KEY_SHAPE.test(key)) return { ok: false, message: 'That does not look like an Anthropic API key (it starts with sk-ant-).' };
    const r = await testClaudeKey(key);
    if (!r.ok) return { ok: false, message: `Not saved: ${r.message}` };
    await this.store.set(KEY, encryptSecret(key), by);
    await this.store.set(LAST_TEST, JSON.stringify({ at: new Date().toISOString(), ok: true, message: r.message }), by);
    this.key = key;
    this.source = 'settings';
    this.apply(new AnthropicModelClient(undefined, undefined, key));
    return { ok: true, message: 'Saved. Rediker DI is answering with Claude using this key now.', status: await this.status() };
  }
}
