// A real page beside the conversation. It runs on its own in-memory history, so links inside it stay
// in the pane and Back walks through them, while the task keeps its place. A view that fails stays
// in the pane; the conversation beside it keeps working. Routes mirror router.tsx for the views that
// open here; anything else, such as a task it starts, leaves through the main router.
import { Component, lazy, Suspense, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, UNSAFE_LocationContext, UNSAFE_RouteContext, useLocation, useNavigate } from 'react-router';
import { ArrowLeft, ExternalLink, MessageSquarePlus } from 'lucide-react';
import { Button, IconButton, Skeleton } from '@rdi/ui';
import type { AppId, ContextRef } from '@rdi/block-schemas';
import { RequireApp } from '../session/RequireApp.tsx';
import { useUi } from './uiStore.ts';
import styles from './PagePane.module.css';

const load = <K extends string>(open: () => Promise<Record<K, () => ReactNode>>, name: K) => lazy(() => open().then((m) => ({ default: m[name] })));
const AppViewPage = lazy(() => import('../pages/AppViewPage.tsx').then((m) => ({ default: m.AppViewPage })));
const StudentsPage = load(() => import('../pages/AppViewPage.tsx'), 'StudentsPage');
const StudentPage = load(() => import('../pages/AppViewPage.tsx'), 'StudentPage');

/** Blank router state, so the pane's own routes aren't read as children of the conversation's. */
const NO_ROUTE = { outlet: null, matches: [], isDataRoute: false };

class PaneBoundary extends Component<{ children: ReactNode; route: string }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidUpdate(prev: { route: string }) {
    if (prev.route !== this.props.route && this.state.failed) this.setState({ failed: false });
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className={styles.failed} role="alert">
        This view couldn’t be shown. Your conversation is safe. Try opening it as a page.
      </p>
    );
  }
}

const guard = (app: AppId, el: ReactNode) => <RequireApp app={app}>{el}</RequireApp>;

/** Anything that isn't a view, such as a new task, belongs to the main router. */
function Leave({ to }: { to: (path: string) => void }) {
  const { pathname, search } = useLocation();
  useEffect(() => to(`${pathname}${search}`), [to, pathname, search]);
  return null;
}

function Inside({ label, threadId, leave }: { label: string; threadId?: string; leave: (path: string) => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const here = `${location.pathname}${location.search}`;
  const { setPrefill, moveContext, removeContext } = useUi.getState();

  // A record open here is what "this" means in the conversation beside it (FE-EXP-051). Views add
  // their chip to the new-task composer, so it moves across, and leaves with the record.
  const pending = useUi((s) => s.contexts.new);
  const moved = useRef<ContextRef[]>([]);
  useEffect(() => {
    if (!threadId || !pending?.length) return;
    moved.current.push(...pending);
    moveContext('new', threadId);
  }, [pending, threadId, moveContext]);
  useEffect(
    () => () => {
      if (threadId) for (const chip of moved.current.splice(0)) removeContext(threadId, chip);
    },
    [here, threadId, removeContext],
  );

  return (
    <div className={styles.frame}>
      <div className={styles.tools}>
        {location.key !== 'default' && <IconButton label="Back" icon={<ArrowLeft size={16} aria-hidden />} onClick={() => void navigate(-1)} />}
        <span className={styles.gap} />
        {threadId && (
          <Button size="sm" variant="ghost" icon={<MessageSquarePlus size={14} aria-hidden />} onClick={() => setPrefill(`About ${label}: `)}>
            Ask about this
          </Button>
        )}
        <IconButton label="Open as a page" icon={<ExternalLink size={16} aria-hidden />} onClick={() => leave(here)} />
      </div>
      <div className={styles.view}>
        <PaneBoundary route={here}>
          <Suspense fallback={<Skeleton height="320px" radius="md" />}>
            <Routes>
              <Route path="/students" element={guard('students', <StudentsPage />)} />
              <Route path="/students/:enrollmentId" element={guard('students', <StudentPage />)} />
              <Route path="/attendance/*" element={guard('attendance', <AppViewPage app="attendance" />)} />
              <Route path="/behavior/*" element={guard('behavior', <AppViewPage app="behavior" />)} />
              <Route path="/enrollment/*" element={guard('enrollment', <AppViewPage app="enrollment" />)} />
              <Route path="/academics/*" element={guard('academics', <AppViewPage app="academics" />)} />
              <Route path="/contacts/*" element={guard('contacts', <AppViewPage app="contacts" />)} />
              <Route path="/earlywarning/*" element={guard('earlywarning', <AppViewPage app="earlywarning" />)} />
              <Route path="/dq/*" element={guard('dq', <AppViewPage app="dq" />)} />
              <Route path="*" element={<Leave to={leave} />} />
            </Routes>
          </Suspense>
        </PaneBoundary>
      </div>
    </div>
  );
}

export function PagePane({ path, label, threadId }: { path: string; label: string; threadId?: string }) {
  const outer = useNavigate();
  const leave = useMemo(
    () => (to: string) => {
      useUi.getState().closeWorkspace();
      void outer(to);
    },
    [outer],
  );
  return (
    <UNSAFE_RouteContext.Provider value={NO_ROUTE}>
      <UNSAFE_LocationContext.Provider value={null as never}>
        <MemoryRouter key={path} initialEntries={[path]}>
          <Inside label={label} threadId={threadId} leave={leave} />
        </MemoryRouter>
      </UNSAFE_LocationContext.Provider>
    </UNSAFE_RouteContext.Provider>
  );
}
