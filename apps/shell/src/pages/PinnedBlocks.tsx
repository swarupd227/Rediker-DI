// What this person pinned: each block as it was when pinned, with its own snapshot date.
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BlockHostProvider, BlockRenderer } from '@rdi/blocks';
import { Button, useToast } from '@rdi/ui';
import { useSession } from '../session/SessionProvider.tsx';
import { useShellBlockHost } from '../shell/useShellBlockHost.ts';
import home from './HomePage.module.css';
import styles from './PinnedBlocks.module.css';

export function PinnedBlocks() {
  const { api } = useSession();
  const host = useShellBlockHost();
  const toast = useToast();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['pins'], queryFn: () => api.pins(), refetchOnMount: 'always' });
  // After unpinning, the keyboard stays in this section: on the card that took its place, or the heading.
  const section = useRef<HTMLElement>(null);
  const removed = useRef<number | null>(null);
  const [unpinned, setUnpinned] = useState(false);
  useEffect(() => {
    if (removed.current === null) return;
    const buttons = section.current?.querySelectorAll<HTMLElement>('[data-unpin]');
    const next = buttons?.[Math.min(removed.current, buttons.length - 1)];
    (next ?? section.current?.querySelector<HTMLElement>('h2'))?.focus();
    removed.current = null;
  }, [q.data]);
  // The section stays while there is a focus to place, even once the last pin has gone.
  if (!q.data || (!q.data.items.length && !unpinned)) return null;
  return (
    <section ref={section} className={home.section} aria-labelledby="h-pinned">
      <h2 id="h-pinned" className={home.sectionTitle} tabIndex={-1}>
        Pinned
      </h2>
      <p className={styles.note}>{q.data.items.length ? 'Kept as they were when you pinned them.' : 'Nothing pinned.'}</p>
      <BlockHostProvider value={host}>
        <ul className={styles.list}>
          {q.data.items.map((p, i) => (
            <li key={p.id}>
              <BlockRenderer block={p.block} />
              <Button
                size="sm"
                variant="secondary"
                className={styles.remove}
                data-unpin
                aria-label={`Unpin ${p.block.title ?? 'card'}`}
                onClick={() =>
                  void api.unpin(p.id).then(
                    () => {
                      removed.current = i;
                      setUnpinned(true);
                      return client.invalidateQueries({ queryKey: ['pins'] });
                    },
                    () => toast.show('That could not be removed. Try again.'),
                  )
                }
              >
                Unpin
              </Button>
            </li>
          ))}
        </ul>
      </BlockHostProvider>
    </section>
  );
}
