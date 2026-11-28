// Starts the Rediker DI server: the read-only warehouse pool, the semantic layer, the Concierge, and
// the HTTP/WebSocket protocol the shell speaks. Without DI_ANTHROPIC_API_KEY, Ask uses the offline planner.
import { AnthropicModelClient, AuditLog, Concierge, hasClaudeCredentials } from '@rdi/agents';
import { SemanticService } from '@rdi/semantic';
import { readerPool, warehouseAvailable } from '@rdi/warehouse';
import { startServer } from './server.ts';

const TENANT = process.env.RDI_TENANT ?? 'murthys_academy';
const port = Number(process.env.PORT ?? 8788);

const pool = readerPool();
if (!(await warehouseAvailable(pool))) {
  console.error('The warehouse has no completed build. Run: npm run db:up && npm run db:extract && npm run db:load');
  process.exit(1);
}
const semantic = await SemanticService.create(pool, TENANT);
const audit = new AuditLog();
const model = hasClaudeCredentials() && !process.argv.includes('--offline') ? new AnthropicModelClient() : null;
const concierge = new Concierge({ semantic, pool, model, audit, tenant: TENANT });
startServer({ port, semantic, pool, concierge, audit, staticDir: process.env.DI_STATIC_DIR });
console.log(`Rediker DI server on http://localhost:${port} · ${semantic.model.schoolName} · build ${semantic.build.buildId} · current year ${semantic.build.currentYear} · ${model ? 'live Claude' : 'offline planner'}`);
