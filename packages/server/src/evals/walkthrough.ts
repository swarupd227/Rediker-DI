// Walks a deployed app as every demo persona, over its API: each page they may open loads and every
// block on it passes the browser's own validation, pages they may not open are refused, grade limits
// hold, and every page's headline is printed to be read.
// Usage: RDI_ACCESS_CODE=... npx tsx src/evals/walkthrough.ts --base=https://<app> [--out=file.json]
import { validateBlock, type AppView, type DataDictionary, type HomeBriefing, type ReportList, type SearchResult, type Session } from '@rdi/block-schemas';
import { writeFileSync } from 'node:fs';
import { PERSONAS } from '../personas.ts';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const base = arg('base');
if (!base) throw new Error('--base=https://<app> is required');
const out = arg('out');
const VIEWS = ['students', 'attendance', 'behavior', 'enrollment', 'academics', 'contacts', 'earlywarning', 'dq'] as const;

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(90_000) });
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

let gate = '';
if (process.env.RDI_ACCESS_CODE) {
  const g = await request('/demo-access', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: process.env.RDI_ACCESS_CODE }).toString() });
  gate = g.headers.get('set-cookie')?.split(';')[0] ?? '';
  if (!gate) throw new Error(`The access code was refused (${g.status})`);
}

const problems: string[] = [];
const pages: Record<string, unknown>[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) problems.push(what);
};
/** The web app drops a block that fails its schema and shows an error in its place. */
const renders = (blocks: unknown[], where: string) => {
  for (const b of blocks) {
    const v = validateBlock(b);
    if (!v.ok) expect(false, `${where}: "${(b as { title?: string }).title}" would not display: ${v.issues.slice(0, 3).join('; ')}`);
  }
};

// Without the code, nothing is served.
expect((await request('/v1/session')).status === 401 || !gate, 'the API answered without the access code');

for (const [id, persona] of Object.entries(PERSONAS)) {
  const headers = { cookie: [gate, `rdi_persona=${id}`].filter(Boolean).join('; ') };
  const get = async (path: string) => {
    const started = Date.now();
    const r = await request(path, { headers });
    const body = r.ok ? ((await r.json()) as unknown) : null;
    return { status: r.status, body, ms: Date.now() - started };
  };
  const session = (await get('/v1/session')).body as Session;
  expect(session.user.name === persona.name, `${id}: signed in as ${session.user.name}`);
  console.log(`\n== ${persona.name} · ${persona.label}${persona.purviewGrades ? ` (grades ${persona.purviewGrades.join(', ')})` : ''}`);

  const home = await get('/v1/home');
  expect(home.status === 200, `${id}: home ${home.status}`);
  const h = home.body as HomeBriefing | null;
  if (h) console.log(`  home ${home.ms} ms: ${h.narrative ?? '(no narrative)'}`);
  if (h) renders(h.sections.flatMap((s) => s.blocks), `${id}: home`);
  // Home offers no link to a page this person may not open.
  for (const b of h?.sections.flatMap((s) => s.blocks) ?? []) {
    if (b.type !== 'list') continue;
    for (const item of b.data.items) {
      const view = VIEWS.find((v) => item.link === `/${v}`);
      if (view) expect(persona.apps.includes(view), `${id}: home links to ${view}, which they can't open`);
    }
  }
  pages.push({ persona: id, page: 'home', ms: home.ms, body: h });

  for (const view of VIEWS) {
    const allowed = persona.apps.includes(view);
    const r = await get(`/v1/apps/${view}`);
    if (!allowed) {
      expect(r.status === 404, `${id}: ${view} should be refused, got ${r.status}`);
      continue;
    }
    expect(r.status === 200, `${id}: ${view} returned ${r.status}`);
    const v = r.body as AppView | null;
    if (!v) continue;
    console.log(`  ${view} ${r.ms} ms: ${v.take.headline}`);
    renders(v.blocks, `${id}: ${view}`);
    // A grade-limited person sees only their grades in every table that names a grade.
    if (persona.purviewGrades) {
      for (const b of v.blocks) {
        if (b.type !== 'table') continue;
        const outside = (b.data.rows ?? []).map((row) => row.grade ?? row.grade_level).filter((g) => g !== undefined && !persona.purviewGrades!.includes(String(g)));
        expect(!outside.length, `${id}: ${view} shows grade ${[...new Set(outside)].join(', ')}`);
      }
    }
    pages.push({ persona: id, page: view, ms: r.ms, body: v });
  }

  const admin = await get('/v1/settings/ai');
  expect(persona.apps.includes('admin') ? admin.status === 200 : admin.status === 404, `${id}: AI settings ${admin.status}`);
  const audit = await get('/v1/audit/runs');
  expect(audit.status === 200, `${id}: audit ${audit.status}`);
  if (!persona.apps.includes('audit')) {
    const items = (audit.body as { everyone: boolean; items: { user: { id: string } }[] } | null) ?? { everyone: true, items: [] };
    expect(!items.everyone && items.items.every((x) => x.user.id === persona.id), `${id}: sees other people's audit runs`);
  }

  // Feedback and exports are for administrators.
  const activity = await get('/v1/activity');
  expect(persona.apps.includes('audit') ? activity.status === 200 : activity.status === 404, `${id}: activity ${activity.status}`);

  // To-dos are for those who work with students; nobody sees a task outside their grades.
  const todo = await get('/v1/tasks');
  expect(persona.apps.includes('todos') ? todo.status === 200 : todo.status === 404, `${id}: to-dos ${todo.status}`);
  if (persona.purviewGrades) {
    const items = (todo.body as { items: { grades: string[] }[] } | null)?.items ?? [];
    expect(items.every((t) => t.grades.every((g) => persona.purviewGrades!.includes(g))), `${id}: sees a task outside the grades`);
  }

  // Everyone has a Home to pin to.
  expect((await get('/v1/pins')).status === 200, `${id}: pins`);

  const rep = await get('/v1/reports');
  expect(persona.apps.includes('reports') ? rep.status === 200 : rep.status === 404, `${id}: reports ${rep.status}`);
  // Every standard report runs for everyone who has Reports, and its blocks display.
  for (const s of (rep.body as ReportList | null)?.standard ?? []) {
    const run = await get(`/v1/reports/${s.id}`);
    expect(run.status === 200, `${id}: standard report "${s.title}" returned ${run.status}`);
    if (run.body) renders((run.body as { blocks: unknown[] }).blocks.map((b) => ({ ...(b as object), status: 'complete' })), `${id}: ${s.title}`);
  }

  // The dictionary lists every measure with the tables it comes from.
  const dict = await get('/v1/dictionary');
  expect(persona.apps.includes('dictionary') ? dict.status === 200 : dict.status === 404, `${id}: dictionary ${dict.status}`);
  const measures = (dict.body as DataDictionary | null)?.measures;
  if (measures) expect(measures.length > 0 && measures.every((m) => m.tables.length > 0), `${id}: a measure names no source table`);

  // Student search and Student 360 stay inside the person's grades.
  const found = ((await get('/v1/search?q=Pra&kind=student')).body as { results: SearchResult[] } | null)?.results.filter((x) => x.link.startsWith('/students/')) ?? [];
  if (!persona.apps.includes('students')) expect(!found.length, `${id}: search returned students`);
  else if (persona.purviewGrades) expect(found.every((x) => persona.purviewGrades!.includes(/Grade (\S+)/.exec(x.detail ?? '')?.[1] ?? '')), `${id}: search shows a grade outside purview`);
  if (found[0]) {
    const s = await get(`/v1/students/${found[0].id}`);
    expect(s.status === 200, `${id}: Student 360 ${s.status}`);
    if (s.body) console.log(`  student 360 ${s.ms} ms: ${(s.body as AppView).take.headline}`);
    if (s.body) renders((s.body as AppView).blocks, `${id}: Student 360`);
    pages.push({ persona: id, page: 'student360', ms: s.ms, body: s.body });
  }
  if (persona.purviewGrades) {
    // A student outside the grades reads as not found: find one as the Head of School, ask as this person.
    const all = (await request('/v1/search?q=Pra&kind=student', { headers: { cookie: [gate, 'rdi_persona=principal'].join('; ') } }).then((r) => r.json())) as { results: SearchResult[] };
    const other = all.results.find((x) => x.link.startsWith('/students/') && !persona.purviewGrades!.includes(/Grade (\S+)/.exec(x.detail ?? '')?.[1] ?? ''));
    if (other) expect((await get(`/v1/students/${other.id}`)).status === 404, `${id}: can open a student outside the grades`);
  }
}

const times = pages.map((p) => Number(p.ms)).sort((a, b) => a - b);
console.log(`\n${pages.length} pages loaded · median ${times[Math.floor(times.length / 2)]} ms · slowest ${times.at(-1)} ms`);
console.log(problems.length ? `${problems.length} problem(s):\n${problems.join('\n')}` : 'No access or loading problems.');
if (out) writeFileSync(out, JSON.stringify({ problems, pages }, null, 2));
process.exit(problems.length ? 1 : 0);
