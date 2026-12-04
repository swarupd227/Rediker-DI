// Starts the Rediker DI server: the read-only warehouse pool, the app schema (AI settings,
// conversations, audit), the semantic layer, the Concierge, and the HTTP/WebSocket protocol the shell
// speaks. The AI key comes from AI settings (saved by an administrator) or DI_ANTHROPIC_API_KEY;
// without one, Ask uses the offline planner. DI_DEMO_ACCESS_CODE puts a deployed demo behind a code.
import { AiConnection, AuditLog, Concierge } from '@rdi/agents';
import { SemanticService } from '@rdi/semantic';
import { AzureSpeechProvider, FakeSpeechProvider, VoiceGateway } from '@rdi/voice';
import { appPool, readerPool, SettingStore, warehouseAvailable } from '@rdi/warehouse';
import { ActivityLog } from './activity.ts';
import { startServer } from './server.ts';
import { PERSONAS } from './personas.ts';
import { Pins } from './pins.ts';
import { Reads } from './reads.ts';
import { Reports } from './reports.ts';
import { assignees, Tasks } from './tasks.ts';
import { ThreadStore } from './threads.ts';

const TENANT = process.env.RDI_TENANT ?? 'murthys_academy';
const port = Number(process.env.PORT ?? 8788);

const pool = readerPool();
if (!(await warehouseAvailable(pool))) {
  console.error('The warehouse has no completed build. Run: npm run db:up && npm run db:extract && npm run db:load');
  process.exit(1);
}
const app = appPool();
const semantic = await SemanticService.create(pool, TENANT);
const audit = new AuditLog({ pool: app });
const tasks = new Tasks(app);
const reports = new Reports(app);
const concierge = new Concierge({ semantic, pool, model: null, audit, tenant: TENANT, tasks: { store: tasks, people: assignees }, reports: { store: reports, allowed: (id) => Object.values(PERSONAS).some((p) => p.id === id && p.apps.includes('reports')) } });
const ai = new AiConnection(new SettingStore(app), (model) => concierge.setModel(process.argv.includes('--offline') ? null : model));
const status = await ai.init();
// Voice goes through Azure AI Speech when its key and region are set. --fake-voice is for developers:
// the recogniser "hears" these in turn and speech is silent; no audio is interpreted.
const speechKey = process.env.DI_AZURE_SPEECH_KEY;
const speechRegion = process.env.DI_AZURE_SPEECH_REGION;
const voice = new VoiceGateway({
  provider: process.argv.includes('--fake-voice')
    ? new FakeSpeechProvider(['what is our attendance rate', 'how many students do we have'])
    : speechKey && speechRegion
      ? new AzureSpeechProvider({ key: speechKey, region: speechRegion, voice: process.env.DI_AZURE_SPEECH_VOICE })
      : null,
});
await startServer({ voice, reads: new Reads(app), pins: new Pins(app), port, semantic, pool, concierge, audit, ai, threadStore: new ThreadStore(app), activity: new ActivityLog(app), tasks, reports, accessCode: process.env.DI_DEMO_ACCESS_CODE || undefined, secret: process.env.DI_SECRET_KEY, staticDir: process.env.DI_STATIC_DIR });
console.log(
  [
    `Rediker DI server on http://localhost:${port}`,
    semantic.model.schoolName,
    `build ${semantic.build.buildId}`,
    `current year ${semantic.build.currentYear}`,
    concierge.live ? `live Claude (key from ${status.source})` : 'offline planner',
    `voice ${voice.providerName ?? 'off'}`,
    process.env.DI_DEMO_ACCESS_CODE ? 'access code on' : 'no access code',
  ].join(' · '),
);
