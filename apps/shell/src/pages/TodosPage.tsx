// To-dos and approvals. DI proposes a follow-up; a person approves it before it becomes anyone's task.
// Each card says what exists now and what approving will create. Nothing here writes to AdminPlus.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Skeleton, useToast } from '@rdi/ui';
import type { FollowUpSet, FollowUpTaskView } from '@rdi/block-schemas';
import { useSession } from '../session/SessionProvider.tsx';
import { useUi } from '../shell/uiStore.ts';
import page from './Page.module.css';
import styles from './AuditLogPage.module.css';
import own from './TodosPage.module.css';

const SETS: { id: FollowUpSet; label: string }[] = [
  { id: 'watch_list', label: 'Watch list' },
  { id: 'at_risk', label: 'At risk of chronic absence' },
  { id: 'chronic', label: 'Chronically absent' },
  { id: 'no_emergency_contact', label: 'No emergency contact' },
];
const STATUS = { proposed: ['Waiting for approval', 'warning'], open: ['Open', 'info'], done: ['Done', 'success'], rejected: ['Rejected', 'neutral'] } as const;
const day = (d: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`));

function TaskCard({ task, act }: { task: FollowUpTaskView; act: (id: string, body: { action: 'approve' | 'reject' | 'done'; ownerId?: string; due?: string }) => void }) {
  const [ownerId, setOwner] = useState(task.ownerId);
  const [due, setDue] = useState(task.due);
  const [label, tone] = STATUS[task.status];
  return (
    <article className={`${styles.panel} ${own.card}`} aria-labelledby={task.id}>
      <div className={styles.panelHead}>
        <h2 id={task.id} className={styles.panelTitle}>
          {task.title}
        </h2>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <p>
        {task.total} {task.total === 1 ? 'student' : 'students'}, {task.year}. Asked for by {task.requestedByName}.
        {task.status === 'proposed' && ` Now: no task exists. After approval: a task for the owner, due on the date below.`}
        {task.status === 'open' && ` ${task.ownerName} has this, due ${day(task.due)}. Approved by ${task.decidedByName}.`}
        {task.status === 'done' && ` Completed by ${task.doneByName}.`}
        {task.status === 'rejected' && ` Rejected by ${task.decidedByName}; nothing was created.`}
      </p>
      <details>
        <summary>Students{task.total > task.students.length ? ` (first ${task.students.length})` : ''}</summary>
        <ul className={own.students}>
          {task.students.map((s) => (
            <li key={s.enrollmentId}>
              <Link to={`/students/${s.enrollmentId}`}>{s.name}</Link> · grade {s.grade}
            </li>
          ))}
        </ul>
      </details>
      {task.canDecide && (
        <div className={own.actions}>
          <label className={styles.select}>
            <span>Owner</span>
            <select value={ownerId} onChange={(e) => setOwner(e.target.value)}>
              {task.owners?.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.select}>
            <span>Due</span>
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </label>
          <Button size="sm" variant="primary" onClick={() => act(task.id, { action: 'approve', ownerId, due })}>
            Approve
          </Button>
          <Button size="sm" variant="secondary" onClick={() => act(task.id, { action: 'reject' })}>
            Reject
          </Button>
        </div>
      )}
      {task.canComplete && (
        <div className={own.actions}>
          <Button size="sm" variant="primary" onClick={() => act(task.id, { action: 'done' })}>
            Mark done
          </Button>
        </div>
      )}
    </article>
  );
}

export function TodosPage() {
  const { api } = useSession();
  const toast = useToast();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['tasks'], queryFn: () => api.tasks(), refetchOnMount: 'always' });
  const [set, setSet] = useState<FollowUpSet>('watch_list');
  useEffect(() => {
    useUi.getState().visit({ kind: 'view', path: '/todos', label: 'To-dos' });
  }, []);
  const run = (p: Promise<unknown>) =>
    void p.then(
      () => client.invalidateQueries({ queryKey: ['tasks'] }),
      (e: unknown) => toast.show(e instanceof Error ? e.message : 'That did not work. Try again.'),
    );
  const order = { proposed: 0, open: 1, done: 2, rejected: 3 };
  const items = [...(q.data ?? [])].sort((a, b) => order[a.status] - order[b.status]);
  return (
    <div className={page.page}>
      <header className={page.header}>
        <h1 className={page.title}>To-dos</h1>
        <p className={page.lede}>Follow-ups DI has prepared and people have approved. They live in DI; nothing is written to AdminPlus.</p>
      </header>
      <div className={own.actions}>
        <label className={styles.select}>
          <span>Prepare a follow-up for</span>
          <select value={set} onChange={(e) => setSet(e.target.value as FollowUpSet)}>
            {SETS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <Button size="sm" variant="secondary" onClick={() => run(api.proposeTask({ set }))}>
          Prepare
        </Button>
      </div>
      {q.isPending && <Skeleton height="240px" radius="md" />}
      {q.isError && <p role="alert">To-dos could not be loaded. Try again in a moment.</p>}
      {q.data?.length === 0 && <p>Nothing to do. Prepare a follow-up above, or ask DI to create one.</p>}
      {items.map((t) => (
        <TaskCard key={`${t.id}:${t.status}`} task={t} act={(id, body) => run(api.decideTask(id, body))} />
      ))}
    </div>
  );
}
