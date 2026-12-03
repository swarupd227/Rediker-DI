// Report Builder: save a governed measure with a breakdown, open it to run it again, print or download.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BlockHostProvider, BlockRenderer } from '@rdi/blocks';
import { Button, Skeleton, useToast } from '@rdi/ui';
import type { ReportSchedule, SavedReport } from '@rdi/block-schemas';
import { useSession } from '../session/SessionProvider.tsx';
import { useShellBlockHost } from '../shell/useShellBlockHost.ts';
import { useUi } from '../shell/uiStore.ts';
import page from './Page.module.css';
import styles from './AuditLogPage.module.css';
import own from './TodosPage.module.css';

const SCHEDULES: Record<ReportSchedule, string> = { on_demand: 'When I open it', weekly: 'Remind me weekly', monthly: 'Remind me monthly' };

function ReportResult({ report }: { report: SavedReport }) {
  const { api } = useSession();
  const host = useShellBlockHost({});
  const q = useQuery({ queryKey: ['report', report.id], queryFn: () => api.runReport(report.id), refetchOnMount: 'always' });
  if (q.isPending) return <Skeleton height="200px" radius="md" />;
  if (q.isError) return <p role="alert">This report could not be run. It may be outside your access.</p>;
  return (
    <BlockHostProvider value={host}>
      <p>
        School year {q.data.years.join(', ')}. {q.data.caveats.join(' ')}
      </p>
      {q.data.blocks.map((b) => (
        <BlockRenderer key={b.id} block={b} />
      ))}
    </BlockHostProvider>
  );
}

export function ReportsPage() {
  const { api } = useSession();
  const toast = useToast();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['reports'], queryFn: () => api.reports(), refetchOnMount: 'always' });
  const [metric, setMetric] = useState('');
  const [dimension, setDimension] = useState('');
  const [schedule, setSchedule] = useState<ReportSchedule>('on_demand');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    useUi.getState().visit({ kind: 'view', path: '/reports', label: 'Reports' });
  }, []);
  const chosen = q.data?.measures.find((m) => m.name === (metric || q.data.measures[0]?.name));
  const run = (p: Promise<unknown>) =>
    void p.then(
      () => client.invalidateQueries({ queryKey: ['reports'] }),
      () => toast.show('That did not work. Try again.'),
    );
  return (
    <div className={page.page}>
      <header className={page.header}>
        <h1 className={page.title}>Reports</h1>
        <p className={page.lede}>A saved measure, run again each time you open it. A reminder shows in DI when one is due; nothing is e-mailed. You can also ask DI to save a report.</p>
      </header>
      {q.isPending && <Skeleton height="240px" radius="md" />}
      {q.isError && <p role="alert">Reports could not be loaded. Try again in a moment.</p>}
      {q.data && chosen && (
        <div className={own.actions}>
          <label className={styles.select}>
            <span>Measure</span>
            <select
              value={chosen.name}
              onChange={(e) => {
                setMetric(e.target.value);
                setDimension('');
              }}
            >
              {q.data.measures.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.select}>
            <span>Broken down by</span>
            <select value={dimension} onChange={(e) => setDimension(e.target.value)}>
              <option value="">Nothing</option>
              {chosen.dimensions.map((d) => (
                <option key={d.name} value={d.name}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.select}>
            <span>Schedule</span>
            <select value={schedule} onChange={(e) => setSchedule(e.target.value as ReportSchedule)}>
              {Object.entries(SCHEDULES).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" variant="primary" onClick={() => run(api.saveReport({ metric: chosen.name, dimension: dimension || undefined, schedule }))}>
            Save report
          </Button>
        </div>
      )}
      {q.data?.items.length === 0 && <p>No saved reports yet.</p>}
      {q.data?.items.map((r) => (
        <article key={r.id} className={`${styles.panel} ${own.card}`} aria-labelledby={r.id}>
          <div className={styles.panelHead}>
            <h2 id={r.id} className={styles.panelTitle}>
              {r.title}
            </h2>
            <span>{SCHEDULES[r.schedule]}</span>
          </div>
          <div className={own.actions}>
            <Button size="sm" variant="secondary" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
              {open === r.id ? 'Close' : 'Open'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => run(api.removeReport(r.id))}>
              Remove
            </Button>
          </div>
          {open === r.id && <ReportResult report={r} />}
        </article>
      ))}
    </div>
  );
}
