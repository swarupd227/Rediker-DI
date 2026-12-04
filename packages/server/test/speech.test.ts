import { describe, expect, it } from 'vitest';
import type { RunSink } from '@rdi/agents';
import { VoiceGateway } from '@rdi/voice';
import { spoken } from '../src/speech.ts';

describe('spoken answers', () => {
  it('reads text and notices to the person who asked, and still shows them', async () => {
    const said: [string, string, string][] = [];
    const voice = new VoiceGateway({ provider: null });
    voice.speak = (threadId, text, owner) => said.push([threadId, text, owner]);
    const shown: string[] = [];
    const base = { signal: new AbortController().signal, routing: () => {}, text: async (md: string) => void shown.push(md), block: async () => void shown.push('block') } as unknown as RunSink;
    const tap = spoken(base, voice, 't1', 'u1');
    tap.sink.routing('Attendance', '');
    await tap.sink.text('Attendance is **98.1%**.', 'Attendance');
    await tap.sink.block({ type: 'table', data: {} } as never);
    await tap.sink.block({ type: 'notice', data: { message: 'Not held.' } } as never);
    tap.done();
    expect(said).toEqual([
      ['t1', 'Attendance is 98.1 percent. Based on the latest snapshot.', 'u1'],
      ['t1', 'Not held.', 'u1'],
    ]);
    expect(shown).toHaveLength(3);
  });
});
