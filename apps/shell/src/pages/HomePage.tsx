// Home (spec 6.3, 8.2): one place to hand DI a task, then what needs attention and the school year at
// a glance. Figures come from governed definitions in the semantic layer.
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { BlockHostProvider, BlockRenderer, formatAsOf } from '@rdi/blocks';
import { Button, Skeleton } from '@rdi/ui';
import type { HomeSection } from '@rdi/block-schemas';
import { useSession } from '../session/SessionProvider.tsx';
import { ConversationBar } from '../shell/ConversationBar.tsx';
import { useShellBlockHost } from '../shell/useShellBlockHost.ts';
import { useUi } from '../shell/uiStore.ts';
import { PinnedBlocks } from './PinnedBlocks.tsx';
import styles from './HomePage.module.css';

/** Enough to start from. The list below is what matters; a wall of prompts pushes it off the screen. */
const MAX_PROMPTS = 4;
/** The day planner's own phrasings ("What should I do today?", "What's on my plate today?"). */
const TODAY_PROMPT = /\bwhat should (i|we) do today\b|\bwhat[’']?s on my plate\b/i;

/** The server greets in the school's time; this is the time where the person is reading. */
const greetingNow = (greeting: string) => {
  const hour = new Date().getHours();
  return greeting.replace(/^Good \w+/, `Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}`);
};

/** The narrative marks key figures with **bold**; nothing else in it is markup. */
const Narrative = ({ text }: { text: string }) => (
  <p className={styles.narrative}>
    {text.split('**').map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}
  </p>
);

export function HomePage() {
  const { api, startThread, session } = useSession();
  const navigate = useNavigate();
  const home = useQuery({ queryKey: ['home'], queryFn: () => api.home(), refetchOnMount: 'always' });
  const host = useShellBlockHost();

  useEffect(() => {
    useUi.getState().visit({ kind: 'view', path: '/home', label: 'Home' });
  }, []);

  const ask = async (text: string) => navigate(`/c/${await startThread(text)}`);

  if (home.isPending) return <HomeSkeleton />;
  if (home.isError) {
    return (
      <div className={styles.page}>
        <p className={styles.error} role="alert">
          The briefing could not be loaded. <Button size="sm" onClick={() => void home.refetch()}>Try again</Button>
        </p>
      </div>
    );
  }

  const h = home.data;
  // A completed snapshot days old is still a warning: the figures are not current.
  const ok = h.build.state === 'completed' && (h.build.ageDays ?? 0) < 2;
  const section = (id: HomeSection['id']) => h.sections.find((s) => s.id === id);
  const glance = section('glance');
  const kpis = glance?.blocks.filter((b) => b.type === 'kpi_group' || b.type === 'kpi') ?? [];
  const panel = (s: HomeSection) => (
    <section key={s.id} className={styles.section} aria-labelledby={`h-${s.id}`}>
      <h2 id={`h-${s.id}`} className={styles.sectionTitle}>
        {s.title}
        {s.id === 'attention' && <span className={styles.count}>{s.blocks.reduce((n, b) => n + (b.type === 'list' ? b.data.items.length : 1), 0)}</span>}
      </h2>
      <div className={styles.blocks}>
        {s.blocks.map((b) => (
          <BlockRenderer key={b.id} block={{ ...b, title: s.id === 'attention' ? b.title : undefined }} />
        ))}
      </div>
    </section>
  );
  // Desktop reads like a briefing: what needs attention on the left, the year in brief on the right.
  // Home already is the answer to "what should I do today?", so that prompt would only retell the page.
  const prompts = h.suggestions.filter((s) => !TODAY_PROMPT.test(s));
  const main = h.sections.filter((s) => s.id !== 'glance');

  return (
    // The header names the snapshot once; cards from the same snapshot don't say it again.
    <BlockHostProvider value={{ ...host, pageBuildId: h.build.buildId }}>
      <div className={styles.page}>
        <header className={styles.hero}>
          <div className={styles.heroText}>
            <h1 className={styles.greeting}>{greetingNow(h.greeting)}</h1>
            <p className={clsx(styles.freshness, !ok && styles.stale)}>
              {ok ? <CircleCheck size={14} aria-hidden /> : <TriangleAlert size={14} aria-hidden />}
              {/* A stale snapshot says so in one sentence instead of a date that looks current. */}
              {ok ? formatAsOf(h.build.asOf) : (h.build.message ?? `${formatAsOf(h.build.asOf)} · the latest snapshot load is ${h.build.state}`)}
              <span className={styles.who}>
                {' '}
                · {session.tenant.name}
              </span>
            </p>
          </div>
          <ConversationBar collapsedByDefault={false} hero />
          {prompts.length > 0 && (
            <ul className={styles.prompts} aria-label="Try asking">
              {prompts.slice(0, MAX_PROMPTS).map((s) => (
                <li key={s}>
                  <button type="button" className={styles.prompt} onClick={() => void ask(s)}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </header>

        {kpis.length > 0 && (
          // Each tile opens on click and explains itself with its ⓘ, so the source chips would only repeat the names.
          <BlockHostProvider value={{ ...host, pageBuildId: h.build.buildId, hideSources: true }}>
            <section className={styles.kpis} aria-label={glance?.title ?? 'Key figures'}>
              {kpis.map((b) => (
                <BlockRenderer key={b.id} block={{ ...b, title: undefined }} />
              ))}
            </section>
          </BlockHostProvider>
        )}

        <div className={styles.columns}>
          <div className={styles.mainCol}>{main.map((s) => panel(s))}</div>
          <div className={styles.sideCol}>
            {h.narrative && (
              <section className={styles.section} aria-labelledby="h-brief">
                <h2 id="h-brief" className={styles.sectionTitle}>
                  In brief
                </h2>
                <div className={styles.card}>
                  <Narrative text={h.narrative} />
                </div>
                {glance?.blocks
                  .filter((b) => b.type !== 'kpi_group' && b.type !== 'kpi')
                  .map((b) => (
                    <BlockRenderer key={b.id} block={{ ...b, title: undefined }} />
                  ))}
              </section>
            )}
          </div>
        </div>

        {/* Below the briefing, so what needs attention stays first. */}
        <PinnedBlocks />

        <p className={styles.footnote}>
          Signed in as {session.user.name}, {session.user.title}. Figures come from governed definitions in the semantic layer.
        </p>
      </div>
    </BlockHostProvider>
  );
}

function HomeSkeleton() {
  return (
    <div className={styles.page} aria-busy="true" aria-label="Loading your briefing">
      <Skeleton width="320px" height="44px" />
      <Skeleton height="120px" radius="md" />
      <Skeleton height="200px" radius="md" />
      <Skeleton height="160px" radius="md" />
    </div>
  );
}
