// The module pages: DI's view first, then the figures and records to check (spec 6.2). The server
// decides who sees what; every page is read-only.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { BlockHostProvider, BlockRenderer } from '@rdi/blocks';
import { Skeleton } from '@rdi/ui';
import type { AppView, AppViewId, SearchResult } from '@rdi/block-schemas';
import { ApiError } from '@rdi/stream-client';
import { useSession } from '../session/SessionProvider.tsx';
import { DiTake } from '../shell/DiTake.tsx';
import { KpiTiles } from '../shell/KpiTiles.tsx';
import { useShellBlockHost } from '../shell/useShellBlockHost.ts';
import { useUi } from '../shell/uiStore.ts';
import page from './Page.module.css';
import styles from './AppViewPage.module.css';

function useView(app: AppViewId, path: string) {
  const { api } = useSession();
  const q = useQuery({ queryKey: ['app', app], queryFn: () => api.appView(app) });
  const title = q.data?.title;
  useEffect(() => {
    if (title) useUi.getState().visit({ kind: 'view', path, label: title });
  }, [title, path]);
  return q;
}

function Frame({ q, children }: { q: ReturnType<typeof useView>; children: (v: AppView) => React.ReactNode }) {
  const v = q.data;
  return (
    <div className={page.page}>
      <header className={page.header}>
        <h1 className={page.title}>{v?.title ?? ' '}</h1>
        {v && <p className={page.lede}>{v.lede}</p>}
      </header>
      {q.isPending && <Skeleton height="320px" radius="md" />}
      {q.isError && (
        <p className={styles.message} role="alert">
          {q.error instanceof ApiError && q.error.status === 404 ? 'This isn’t available for your access or in this environment.' : 'This page could not be loaded. Try again in a moment.'}
        </p>
      )}
      {v && (
        <div className={styles.stack}>
          <DiTake take={v.take} more={v.prompts} />
          {v.notice && (
            <p className={styles.notice} role="note">
              {v.notice}
            </p>
          )}
          <KpiTiles tiles={v.tiles.map((t) => ({ label: t.label, value: t.value, detail: t.detail, ask: t.ask, tone: t.tone === 'danger' || t.tone === 'warning' ? t.tone : 'neutral' }))} />
          {children(v)}
          {v.links?.map((l) => (
            <Link key={l.to} to={l.to} className={styles.link}>
              {l.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** Charts, short lists and narrow tables sit side by side when there are two or more; wide tables take the row. */
const half = (b: AppView['blocks'][number]) => b.type === 'chart' || b.type === 'list' || b.type === 'kpi' || (b.type === 'table' && b.data.columns.length <= 3);

/** Which blocks take half a row. One left without a partner takes the whole row, so no gap sits beside it. */
function halfRows(blocks: AppView['blocks']) {
  const side = blocks.map(half);
  let run = 0;
  for (let i = 0; i <= side.length; i++) {
    if (side[i]) run++;
    else {
      if (run % 2) side[i - 1] = false;
      run = 0;
    }
  }
  return side;
}

export function Blocks({ view }: { view: AppView }) {
  const host = useShellBlockHost({});
  const side = halfRows(view.blocks);
  return (
    <BlockHostProvider value={host}>
      <div className={styles.dashboard}>
        {view.blocks.map((b, i) => (
          <div key={b.id} className={side[i] ? styles.half : styles.full}>
            <BlockRenderer block={b} />
          </div>
        ))}
      </div>
    </BlockHostProvider>
  );
}

export function AppViewPage({ app }: { app: AppViewId }) {
  const q = useView(app, `/${app}`);
  return <Frame q={q}>{(v) => <Blocks view={v} />}</Frame>;
}

// ---- students ----------------------------------------------------------------------------------

function Finder({ who }: { who: string }) {
  const { api } = useSession();
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ q: string; results: SearchResult[] } | null>(null);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => api.search(q, ctrl.signal).then((results) => setFound({ q, results: results.filter((r) => r.kind === 'student') }), () => {}), 150);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [text, api]);
  const shown = text.trim().length >= 2 && found ? found : null;
  return (
    <section className={styles.query} aria-label={`Find a ${who}`}>
      <span className={styles.search}>
        <Search size={16} aria-hidden />
        <input className={styles.searchInput} type="search" aria-label={`Search ${who}s`} placeholder={`Search ${who}s by name`} value={text} onChange={(e) => setText(e.target.value)} />
      </span>
      {shown && (
        <ul className={styles.saved} aria-live="polite">
          {shown.results.map((r) => (
            <li key={r.id}>
              <Link to={r.link} className={styles.event}>
                <strong>{r.label}</strong>
                {r.detail && <span className={styles.tileLabel}>{r.detail}</span>}
              </Link>
            </li>
          ))}
          {!shown.results.length && <li className={styles.tileLabel}>No {who}s match “{shown.q}” in your purview.</li>}
        </ul>
      )}
    </section>
  );
}

/** Students: find any student, plus the school's watch lists (Rediker DI). */
export function StudentsPage() {
  const q = useView('students', '/students');
  return (
    <Frame q={q}>
      {(v) => (
        <>
          <Finder who="student" />
          <Blocks view={v} />
        </>
      )}
    </Frame>
  );
}

/** Student 360: one student-year, from GET /v1/students/:id. */
export function StudentPage() {
  const { api } = useSession();
  const { enrollmentId = '' } = useParams();
  const q = useQuery({ queryKey: ['student', enrollmentId], queryFn: () => api.student360(enrollmentId) });
  const title = q.data?.title;
  useEffect(() => {
    if (title) useUi.getState().visit({ kind: 'view', path: `/students/${enrollmentId}`, label: title });
  }, [title, enrollmentId]);
  return (
    <Frame q={q}>
      {(v) => <Blocks view={v} />}
    </Frame>
  );
}
