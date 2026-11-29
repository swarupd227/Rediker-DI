// Command palette (spec 6.15, 8.3): Ctrl/Cmd+K from anywhere. Typed results for named objects
// within purview; Enter on text that is not an exact match asks the Concierge (FE-SRCH-003).
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { FileText, GraduationCap, MessagesSquare, Moon, Rows4, Sparkles, Sun } from 'lucide-react';
import { usePreferences } from '@rdi/ui';
import type { SearchResult, SearchResultKind } from '@rdi/block-schemas';
import { useSession } from '../session/SessionProvider.tsx';
import { APP_META, appLabel } from './apps.tsx';
import { looksLikeQuestion, startsWords } from './searchMatch.ts';
import { useUi } from './uiStore.ts';
import { useBreakpoint } from './useBreakpoint.ts';
import styles from './CommandPalette.module.css';

const kindIcon: Record<SearchResultKind, ReactNode> = {
  student: <GraduationCap size={16} aria-hidden />,
  thread: <MessagesSquare size={16} aria-hidden />,
  page: <FileText size={16} aria-hidden />,
};

/** Words people use for a page that aren't in its name ("absent" opens Attendance). */
const PAGE_WORDS: Partial<Record<string, string>> = {
  students: 'student 360 profile roster find a student',
  attendance: 'absent absences absence tardy tardies chronic absence ada',
  behavior: 'discipline incidents infractions referrals suspensions detention',
  enrollment: 'enrolment registered new students withdrawals retention re-enrollment',
  academics: 'courses sections classes schedules class size teachers grades gpa report cards',
  contacts: 'parents guardians families emergency contacts phone email',
  earlywarning: 'watch list at risk abc early warning',
  dq: 'checks data quality gaps snapshot',
  audit: 'runs agent log trace',
  admin: 'settings ai key anthropic claude',
};

/** One order every time, so groups don't jump about as results arrive: pages, then students, then tasks. */
const KIND_ORDER: SearchResultKind[] = ['page', 'student', 'thread'];

const kindLabel = (k: SearchResultKind) => ({ student: 'Students', thread: 'Conversations', page: 'Pages' })[k];

export function CommandPalette() {
  const { session, api, startThread } = useSession();
  const { paletteOpen, setPalette } = useUi();
  const { resolvedTheme, setTheme, density, setDensity } = usePreferences();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  // Results are kept with the query they answer, so stale replies never show under newer text.
  const [found, setFound] = useState<{ q: string; results: SearchResult[] }>({ q: '', results: [] });
  // Once the person moves through the list (keys or pointer), Enter opens what they picked.
  const [moved, setMoved] = useState(false);
  const [picked, setPicked] = useState('');
  const threads = useQuery({ queryKey: ['threads', ''], queryFn: () => api.threads(), enabled: paletteOpen });

  // Debounced so results arrive within the 300 ms budget of the last keystroke (FE-SRCH-001).
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => api.search(q, ctrl.signal).then((results) => setFound({ q, results }), () => {}), 80);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, api]);

  const phone = useBreakpoint() === 'phone';
  const setOpen = (open: boolean) => {
    setPalette(open);
    if (!open) setQuery('');
  };
  const close = () => setOpen(false);
  const go = (path: string) => {
    close();
    navigate(path);
  };
  const ask = async (text: string) => {
    close();
    const id = await startThread(text);
    navigate(`/c/${id}`);
  };

  const q = query.trim().toLowerCase();
  const loading = Boolean(q) && found.q !== query.trim();
  // While the next answer is on its way, earlier results that still match stay put instead of vanishing.
  const results = found.q === query.trim() ? found.results : found.results.filter((r) => startsWords(q, `${r.label} ${r.detail ?? ''}`));
  const match = (s: string) => !q || startsWords(q, s);
  const grouped = KIND_ORDER.map((k) => [k, results.filter((r) => r.kind === k)] as const).filter(([, items]) => items.length > 0);
  const question = looksLikeQuestion(query);
  // Until the person picks, Enter opens the best match, or asks DI when it's a question or nothing matches.
  const apps = session.apps.filter((a) => APP_META[a] && match(`${appLabel(a)} ${PAGE_WORDS[a] ?? ''}`));
  // Pages come first once something is typed: "attendance" opens the Attendance page, not a task that mentions it.
  const best = q && apps[0] ? `app:${apps[0]}` : grouped[0] ? `${grouped[0][1][0]!.kind}:${grouped[0][1][0]!.id}` : null;
  const auto = question || !best ? `ask:${query}` : best;
  const recent = (threads.data ?? []).filter((t) => match(t.title)).slice(0, q ? 5 : 4);

  const goTo = apps.length > 0 && (
    <Command.Group heading="Go to">
      {apps.map((a) => (
        <Command.Item key={a} value={`app:${a}`} onSelect={() => go(APP_META[a]!.path)} className={styles.item}>
          <span className={styles.icon}>{APP_META[a]!.icon}</span>
          <span className={styles.label}>{appLabel(a)}</span>
        </Command.Item>
      ))}
    </Command.Group>
  );

  const askItem = q && (
    <Command.Group heading="Ask DI">
      <Command.Item value={`ask:${query}`} onSelect={() => void ask(query.trim())} className={styles.item}>
        <Sparkles size={16} aria-hidden className={styles.askIcon} />
        <span className={styles.label}>
          Ask DI: <strong>{query.trim()}</strong>
        </span>
        {(question || results.length === 0) && <span className={styles.hint}>Enter</span>}
      </Command.Item>
    </Command.Group>
  );

  return (
    <Command.Dialog
      open={paletteOpen}
      onOpenChange={setOpen}
      label="Search or ask DI"
      shouldFilter={false}
      value={moved ? picked : q ? auto : undefined}
      onValueChange={setPicked}
      loop
      overlayClassName={styles.overlay}
      contentClassName={styles.dialog}
    >
      <Command.Input
        value={query}
        onValueChange={(v) => {
          setQuery(v);
          setMoved(false);
        }}
        onKeyDown={(e) => {
          if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp'].includes(e.key)) setMoved(true);
        }} placeholder={phone ? 'Search or ask DI' : 'Search students or ask a question'} className={styles.input} />
      <Command.List className={styles.list} onPointerMove={() => setMoved(true)}>
        {q && goTo}
        {loading && results.length === 0 && <Command.Loading className={styles.empty}>Searching…</Command.Loading>}
        {grouped.map(([kind, items]) => (
          <Command.Group key={kind} heading={kindLabel(kind)}>
            {items.map((r) => (
              <Command.Item key={`${r.kind}:${r.id}`} value={`${r.kind}:${r.id}`} onSelect={() => go(r.link)} className={styles.item}>
                <span className={styles.icon}>{kindIcon[r.kind]}</span>
                <span className={styles.label}>{r.label}</span>
                {r.detail && <span className={styles.detail}>{r.detail}</span>}
              </Command.Item>
            ))}
          </Command.Group>
        ))}
        {recent.length > 0 && (
          <Command.Group heading="Recent tasks">
            {recent.map((t) => (
              <Command.Item key={t.threadId} value={`thread:${t.threadId}`} onSelect={() => go(`/c/${t.threadId}`)} className={styles.item}>
                <span className={styles.icon}>
                  <MessagesSquare size={16} aria-hidden />
                </span>
                <span className={styles.label}>{t.title}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        {!q && goTo}
        {match('theme dark light density compact comfortable') && (
          <Command.Group heading="Preferences">
            <Command.Item value="pref:theme" onSelect={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')} className={styles.item}>
              <span className={styles.icon}>{resolvedTheme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}</span>
              <span className={styles.label}>Switch to {resolvedTheme === 'dark' ? 'light' : 'dark'} theme</span>
            </Command.Item>
            <Command.Item value="pref:density" onSelect={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')} className={styles.item}>
              <span className={styles.icon}>
                <Rows4 size={16} aria-hidden />
              </span>
              <span className={styles.label}>Use {density === 'compact' ? 'comfortable' : 'compact'} density</span>
            </Command.Item>
          </Command.Group>
        )}
        {/* Always last, so it's in the same place every time. */}
        {askItem}
      </Command.List>
      <footer className={styles.footer}>
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>Enter</kbd> open or ask
        </span>
        <span>
          <kbd>Esc</kbd> close
        </span>
        {/* A phone has no Esc key, and the dialog leaves little backdrop to tap. */}
        <button type="button" className={styles.close} onClick={close}>
          Close
        </button>
      </footer>
    </Command.Dialog>
  );
}
