// Feedback people sent and files they took out, for whoever administers DI. Read only.
import { useQuery } from '@tanstack/react-query';
import type { ActivityEntry } from '@rdi/block-schemas';
import { useSession } from '../session/SessionProvider.tsx';
import styles from './AuditLogPage.module.css';

const when = (iso: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));

const what = (e: ActivityEntry) =>
  e.kind === 'export'
    ? `${e.format?.toUpperCase()} of “${e.title}”${e.rows === undefined ? '' : `, ${e.rows.toLocaleString('en-US')} ${e.rows === 1 ? 'row' : 'rows'}`}`
    : e.kind === 'answer_feedback'
      ? `${e.rating === 'up' ? 'Helpful' : 'Not helpful'}${e.comment ? `: ${e.comment}` : ''}`
      : (e.comment ?? '');

const KIND = { feedback: 'Feedback', answer_feedback: 'Answer rating', export: 'Export' } as const;

export function ActivityPanel() {
  const { api } = useSession();
  const q = useQuery({ queryKey: ['activity'], queryFn: () => api.activity() });
  return (
    <section className={styles.panel} aria-labelledby="activity">
      <div className={styles.panelHead}>
        <h2 id="activity" className={styles.panelTitle}>
          Feedback and exports
        </h2>
      </div>
      {q.isError && <p className={styles.empty}>This list could not be loaded. Try again in a moment.</p>}
      {q.data?.length === 0 && <p className={styles.empty}>Nothing yet.</p>}
      {!!q.data?.length && (
        // Focusable so the wide table can be scrolled from the keyboard on a narrow screen.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Feedback and exports">
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Person</th>
                <th scope="col">Kind</th>
                <th scope="col">What</th>
                <th scope="col">Page</th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((e) => (
                <tr key={e.id}>
                  <td className={styles.nowrap}>{when(e.at)}</td>
                  <td className={styles.nowrap}>{e.userName}</td>
                  <td className={styles.nowrap}>{KIND[e.kind]}</td>
                  <td className={styles.question}>{what(e)}</td>
                  <td className={styles.nowrap}>{e.page ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
