# Rediker DI

A natural-language Data Intelligence platform for K-12 school administration, built on Rediker AdminPlus data. Staff ask questions in plain English ("Which students are at risk of chronic absence?", "Top infractions by grade") and get answers whose every figure is computed and checked in code from governed definitions, never typed by a model.

| Platform | School domain |
|---|---|
| Shell (conversation, workspace, command palette), design tokens, UI and block renderers, stream client and protocol | `k12_*` warehouse extracted from Rediker's SQL Server, with the source's data traps cleaned in one place |
| Grounded answers: the model fills a typed request, SQL is compiled deterministically, every number is a placeholder resolved and verified in code (`answer.ts`) | K-12 semantic model: enrolment, attendance, chronic absence, behavior, early warning, curriculum, family contacts |
| Model roles (Haiku / Sonnet / Opus) behind one `ModelClient` seam, AI audit ledger, unmatched-question log | Purview by grade level (a counselor sees grades 9–12), personas for a school |
| | Student 360, module pages, Home briefing, Data Quality page |

## Run it

Requires Node 22+, Docker Desktop, and (for a fresh extract) VPN access to the Rediker demo server with a Windows login that can read it.

```bash
npm install
npm run db:up        # MySQL 8.4 on port 3309
npm run db:extract   # read-only extract of the Rediker DB into .snapshot/ (PowerShell, Windows auth)
npm run db:load      # build the warehouse from .snapshot/
npm run dev          # server on :8788, shell on http://localhost:5175
```

Copy `.env.example` to `.env` and set `DI_ANTHROPIC_API_KEY` for live Claude answers. Without it, Ask runs the **offline planner**: the catalog's best metric, the breakdown and values the question names, one governed query, a fixed sentence. Every figure still comes from the warehouse.

`npm run eval:consistency` checks that every breakdown of a count adds up to its total. `npm run eval` runs the golden questions in `packages/server/src/evals/sets.ts` (30 cases across five personas: answers, breakdowns, refusals, purview, freshness). `npm run eval -- --live` runs them on Claude. `npx tsx packages/server/src/evals/ask.ts --persona=dean "Top infractions"` asks one question over the same REST and WebSocket protocol the shell uses.

## How a question is answered

1. **Pre-screen** (`agents/src/prescreen.ts`): student numbers, SSNs, card numbers and pasted keys are replaced with tokens before any model call.
2. **Concierge** (`agents/src/concierge.ts`): requests to change records are refused in code (DI reads AdminPlus and never writes to it). A named student or student number opens Student 360. Everything else goes to Analytics Q&A.
3. **Analytics Q&A** (`agents/src/analytics.ts`) works in a loop with these tools:
   - `semantic_query`
   - `list_students`
   - `semantic_metric_get`
   - `semantic_search`
   - `submit_answer`

   Student names never reach the model: `list_students` returns a count and a list id, and code renders the names.
4. **Semantic layer** (`semantic/models/k12.yaml`, `semantic/src/compile.ts`):
   - The model names metrics and dimensions; the compiler writes parameterised SQL.
   - Without a school year, the current one is used, so a child is never counted once per year.
   - Grade purview is applied by the service and never shown to the model.
5. **Grounding** (`agents/src/answer.ts`): the narrative's `{{placeholders}}` are resolved from results, any sentence with an unbacked number is removed, and charts and tables are built from the full results.

## The data, and what the extract fixes

`packages/warehouse/extract/rediker.sql` holds every extract query, with the reasons. It fixes these source traps:

- `Student` and `Staff` are per school year; the person is `UniqueID`.
- Year-scoped lookups must join on `YearID` too.
- Soft deletes come in three forms: `DeleteStatus = 0`, `IsDeleted = 0`, and `SectionStudent.DeleteStatus <> 'D'`.
- `1900-01-01` means "no date".
- Attendance code `N` (a day outside membership, when the student was not enrolled) is not an absence.
- Discipline incidents are copied into later years at rollover **under new infraction IDs** (infractions are re-created each year). The extract matches copies by ID, so it removes only some of them (open issue below). An incident can carry several infractions.

It never extracts passwords, photos, addresses, e-mail addresses, phone numbers, medical, IEP or fee fields. It keeps only whether a contact has an e-mail or phone on file.

Known gaps in the demo school's data, shown on the Data Quality page:

- **Report-card grades are almost empty:** about 85 graded marks a year. Grade and GPA questions say so rather than answer zero.
- **Discipline is one bulk-generated batch dated 13 May 2025, and 2024-25, 2025-26 and 2026-27 hold largely the same incidents.** Matched by student, date and infraction name there are about 33,000 distinct incidents, against about 99,400 loaded. Each year's figures match what AdminPlus holds for it; adding years together overstates them. Whether to count each incident once is undecided.
- **No student reaches the 10% chronic-absence threshold in any year** (the maximum is 8.6%). The "at risk" band (5% to under 10%) and the watch list carry the signal; the thresholds are settings in the school's model file, not data edits.

## Layout

```
packages/
  warehouse/   extract (T-SQL + PowerShell), schema.sql (k12_* tables, k12f_* facts), loader
  semantic/    K-12 model (k12.yaml, schools/<tenant>.yaml), compiler, catalog search, service, student lists
  agents/      Concierge, Analytics Q&A, answer grounding, Student 360, module views and Home, audit
  server/      REST + WebSocket experience server, personas, evals
  block-schemas, blocks, ui, tokens, stream-client, voice   block contract, renderers, design system, stream protocol, voice
apps/shell/    the web shell: conversation, Home, Student 360, module pages, audit log, AI settings
```

## Not done yet

- Real sign-in (Rediker login or Entra ID); personas are switched per browser.
- Threads are kept in memory, so a restart empties the task list.
- A live SQL Server connector (today's flow is snapshot then load).
- Report Builder and scheduled reports for schools.
- Voice.
- Azure deployment.
