// Checks voice end to end without a microphone: asks the server to speak its one fixed phrase, then
// plays that audio back as an utterance and reads what was recognised.
// Usage: RDI_ACCESS_CODE=... npx tsx src/evals/voice.ts --base=https://<app>
import WebSocket from 'ws';
import type { VoiceServerMessage } from '@rdi/block-schemas';

const base = process.argv.find((a) => a.startsWith('--base='))?.slice(7) ?? 'http://localhost:8788';
let gate = '';
if (process.env.RDI_ACCESS_CODE) {
  const g = await fetch(`${base}/demo-access`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: process.env.RDI_ACCESS_CODE }).toString() });
  gate = g.headers.get('set-cookie')?.split(';')[0] ?? '';
  if (!gate) throw new Error(`The access code was refused (${g.status})`);
}
const headers = { cookie: [gate, 'rdi_persona=principal'].filter(Boolean).join('; ') };
const session = (await (await fetch(`${base}/v1/session`, { headers })).json()) as { voice: { available: boolean; reason?: string } };
if (!session.voice.available) throw new Error(`Voice is off: ${session.voice.reason}`);
const { ticket } = (await (await fetch(`${base}/v1/stream/ticket`, { method: 'POST', headers })).json()) as { ticket: string };

const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/v1/voice?ticket=${ticket}`, { headers });
const audio: Buffer[] = [];
const waiting: ((m: VoiceServerMessage) => void)[] = [];
ws.on('message', (data: Buffer, binary: boolean) => {
  if (binary) return void audio.push(data);
  const m = JSON.parse(String(data)) as VoiceServerMessage;
  if (m.type === 'error') throw new Error(`${m.code}: ${m.message}`);
  for (const w of waiting) w(m);
});
const next = (type: VoiceServerMessage['type']) =>
  new Promise<VoiceServerMessage>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No ${type} within 30 s`)), 30_000);
    waiting.push((m) => m.type === type && (clearTimeout(timer), resolve(m)));
  });
await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));

const spoke = next('tts.end');
ws.send(JSON.stringify({ type: 'say', phrase: 'not_heard' }));
await spoke;
const pcm = Buffer.concat(audio);
console.log(`speech out: ${(pcm.length / 32000).toFixed(1)} s of audio`);

const ready = next('session.ready');
ws.send(JSON.stringify({ type: 'session.start', mode: 'push_to_talk', language: 'en-US', audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1, frameMs: 100 }, tts: { enabled: false, rate: 1 } }));
await ready;
const heard = next('transcript.final');
for (let i = 0; i < pcm.length; i += 3200) {
  ws.send(pcm.subarray(i, i + 3200), { binary: true });
  await new Promise((r) => setTimeout(r, 60));
}
ws.send(JSON.stringify({ type: 'utterance.end' }));
const final = (await heard) as Extract<VoiceServerMessage, { type: 'transcript.final' }>;
console.log(`speech in: "${final.text}" (confidence ${final.confidence.toFixed(2)})`);
ws.close();
if (!/microphone/i.test(final.text)) throw new Error('The round trip did not come back as spoken');
console.log('voice round trip passed');
