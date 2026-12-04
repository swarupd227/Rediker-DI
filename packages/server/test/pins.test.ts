import { describe, expect, it } from 'vitest';
import { newPin, Pins } from '../src/pins.ts';

const block = {
  id: 'blk_k0000000000000', type: 'kpi', version: '1.0.0', title: 'Enrolled students',
  data: { label: 'Enrolled students', value: 10, unit: 'count' },
  provenance: { agent: 'DI', runId: 'run_1', operations: ['semantic.query'], sources: [] },
  freshness: { kind: 'snapshot', asOf: '2026-11-28T00:00:00+00:00', buildId: 'B-1' },
  actions: [{ id: 'pin', kind: 'pin', label: 'Pin to Home' }],
};

describe('pins', () => {
  it('keep only blocks DI would display, without the pin action', () => {
    expect(newPin('u', { type: 'kpi' })).toBeNull();
    expect(newPin('u', 'text')).toBeNull();
    expect(newPin('u', block)?.block.actions).toEqual([]);
  });

  it('are one per block and private to their owner', async () => {
    const store = new Pins();
    const pin = newPin('u', block)!;
    await store.save('u', pin);
    await store.save('u', newPin('u', block)!);
    expect(await store.mine('u')).toHaveLength(1);
    expect(await store.mine('someone else')).toEqual([]);
    await store.remove('someone else', pin.id);
    expect(await store.mine('u')).toHaveLength(1);
    await store.remove('u', pin.id);
    expect(await store.mine('u')).toEqual([]);
  });
});
