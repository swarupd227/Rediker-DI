// Data dictionary and lineage: every measure DI can answer with, how it is worked out, what it can be
// broken down by, and which AdminPlus tables it comes from. Read from the semantic model the queries use.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Skeleton } from '@rdi/ui';
import { useSession } from '../session/SessionProvider.tsx';
import { useUi } from '../shell/uiStore.ts';
import page from './Page.module.css';
import styles from './AuditLogPage.module.css';
import own from './TodosPage.module.css';

// Keyed by the address's search, so a new one (or the menu's plain link) starts the box afresh.
export function DictionaryPage() {
  const [params] = useSearchParams();
  const find = params.get('find') ?? '';
  return <Dictionary key={find} initial={find} />;
}

function Dictionary({ initial }: { initial: string }) {
  const { api } = useSession();
  const q = useQuery({ queryKey: ['dictionary'], queryFn: () => api.dictionary() });
  // A source label under a figure opens the dictionary already narrowed to its table.
  const [find, setFind] = useState(initial);
  useEffect(() => {
    useUi.getState().visit({ kind: 'view', path: '/dictionary', label: 'Data Dictionary' });
  }, []);
  const needle = find.trim().toLowerCase();
  // A table's exact name lists the measures read from it, not every mention of the word.
  const table = q.data?.measures.some((m) => m.tables.includes(find.trim()));
  const items = q.data?.measures.filter((m) => (table ? m.tables.includes(find.trim()) : !needle || `${m.label} ${m.description} ${m.tables.join(' ')}`.toLowerCase().includes(needle)));
  return (
    <div className={page.page}>
      <header className={page.header}>
        <h1 className={page.title}>Data Dictionary</h1>
        <p className={page.lede}>What each measure means and where it comes from. DI answers only with these. A measure counted per student lists every AdminPlus table that feeds the student record it is counted from.</p>
      </header>
      <label className={styles.select}>
        <span>Find a measure or an AdminPlus table</span>
        <input type="search" value={find} onChange={(e) => setFind(e.target.value)} />
      </label>
      {q.isPending && <Skeleton height="240px" radius="md" />}
      {q.isError && <p role="alert">The dictionary could not be loaded. Try again in a moment.</p>}
      {items?.length === 0 && <p>No measure matches.</p>}
      {items?.map((m) => (
        <article key={m.name} className={`${styles.panel} ${own.card}`} aria-labelledby={m.name}>
          <div className={styles.panelHead}>
            <h2 id={m.name} className={styles.panelTitle}>
              {m.label}
            </h2>
          </div>
          <p>{m.description}</p>
          <p>
            <strong>Worked out as:</strong> {m.formula}
          </p>
          <p>
            <strong>Comes from:</strong> {m.tables.join(', ')} (AdminPlus) → Rediker DI snapshot → {m.label}
          </p>
          {m.dimensions.length > 0 && (
            <p>
              <strong>Can be broken down by:</strong> {m.dimensions.join(', ')}
            </p>
          )}
          {m.caveat && (
            <p>
              <strong>Known gap:</strong> {m.caveat}
            </p>
          )}
        </article>
      ))}
    </div>
  );
}
