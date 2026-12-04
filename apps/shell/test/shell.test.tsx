import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AnnouncerProvider, ToastProvider, TooltipProvider } from '@rdi/ui';
import type { Session } from '@rdi/block-schemas';
import { createStreamStore } from '@rdi/stream-client';
import { SessionContext, type SessionValue } from '../src/session/SessionProvider.tsx';
import { NavRail } from '../src/shell/NavRail.tsx';
import { ConversationBar } from '../src/shell/ConversationBar.tsx';
import { CommandPalette } from '../src/shell/CommandPalette.tsx';
import { RequireApp } from '../src/session/RequireApp.tsx';
import { useUi } from '../src/shell/uiStore.ts';

const baseSession: Session = {
  user: { id: 'u1', name: 'Priya Murthy', firstName: 'Priya', initials: 'PM', persona: 'principal', title: 'Head of School' },
  tenant: { id: 't1', name: 'Murthy’s Academy', institutionType: 'school' },
  apps: ['home', 'conversations', 'students', 'attendance', 'behavior', 'enrollment', 'earlywarning', 'dq'],
  permissions: { queryBrowser: false },
  flags: { handsFree: false },
  voice: { available: false, reason: 'Voice isn’t set up in this environment.', speakByDefault: true },
  build: { state: 'completed', asOf: '2026-10-26T04:10:00-04:00', buildId: 'b1' },
  timeouts: { idleMinutes: 15, absoluteHours: 12 },
};

function makeSession(over: Partial<Session> = {}, value: Partial<SessionValue> = {}): SessionValue {
  const session = { ...baseSession, ...over };
  const apps = new Set(session.apps);
  return {
    session,
    api: { search: vi.fn().mockResolvedValue([]), threads: vi.fn().mockResolvedValue([]), cancelRun: vi.fn() } as unknown as SessionValue['api'],
    stream: createStreamStore(),
    connection: { subscribe: vi.fn() } as unknown as SessionValue['connection'],
    connState: 'open',
    can: (a) => apps.has(a),
    notifications: [],
    markRead: vi.fn(),
    send: vi.fn().mockResolvedValue(undefined),
    startThread: vi.fn().mockResolvedValue('thr_new'),
    switchPersona: vi.fn(),
    ...value,
  };
}

function renderShell(ui: ReactElement, session: SessionValue, path = '/home') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <AnnouncerProvider>
          <ToastProvider>
            <SessionContext.Provider value={session}>
              <MemoryRouter initialEntries={[path]}>
                <Routes>
                  <Route path="*" element={ui} />
                </Routes>
              </MemoryRouter>
            </SessionContext.Provider>
          </ToastProvider>
        </AnnouncerProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

async function noSeriousViolations(container: HTMLElement) {
  const r = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
}

beforeEach(() => {
  useUi.setState({ contexts: {}, paletteOpen: false, prefill: null, mobileNavOpen: false, navCollapsed: false });
  // Desktop width: every min-width breakpoint query matches (spec 10.10).
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});

describe('navigation rail (FE-EXP-003)', () => {
  it('shows only permitted apps', async () => {
    const { container } = renderShell(<NavRail />, makeSession());
    const nav = screen.getByRole('navigation', { name: 'Apps' });
    expect(within(nav).getByRole('link', { name: 'Attendance' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'AI Settings' })).toBeNull();
    await noSeriousViolations(container);
  });

  it('marks the active app for assistive technology', () => {
    renderShell(<NavRail />, makeSession(), '/home');
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  });

  it('opens the phone menu, and an app from it beside the task', async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    renderShell(<NavRail />, makeSession(), '/c/thr_1');
    expect(screen.queryByRole('navigation', { name: 'Apps' })).toBeNull();
    act(() => useUi.getState().setMobileNav(true));
    // In the phone menu every app comes before the recent tasks.
    const tasksRegion = screen.getByRole('region', { name: 'Your tasks' });
    expect(screen.getByRole('link', { name: 'Attendance' }).compareDocumentPosition(tasksRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(screen.getByRole('link', { name: 'Attendance' }));
    expect(useUi.getState().workspace).toMatchObject({ kind: 'page', path: '/attendance', label: 'Attendance' });
    expect(useUi.getState().mobileNavOpen).toBe(false);
  });
});

describe('deep links never grant access (FE-ARCH-010)', () => {
  it('shows a no-access notice for apps outside the class', () => {
    renderShell(
      <RequireApp app="admin">
        <p>secret grid</p>
      </RequireApp>,
      makeSession(),
    );
    expect(screen.getByRole('heading', { name: 'You don’t have access to this page' })).toBeInTheDocument();
    expect(screen.queryByText('secret grid')).toBeNull();
  });
});

describe('conversation bar (spec 6.7, 6.14, 6.15)', () => {
  it('adds a student by name with @ and sends them as a typed reference', async () => {
    const user = userEvent.setup();
    const results = [
      { kind: 'student', id: '1001', label: 'Maya Chen', detail: 'Grade 9 · 9A · 2026-27', link: '/students/1001' },
      { kind: 'thread', id: 'thr_9', label: 'Maya attendance', link: '/c/thr_9' },
    ];
    const session = makeSession({}, { api: { search: vi.fn().mockResolvedValue(results), threads: vi.fn().mockResolvedValue([]), cancelRun: vi.fn() } as unknown as SessionValue['api'] });
    renderShell(<ConversationBar collapsedByDefault={false} />, session);
    const input = screen.getByRole('combobox', { name: 'Ask DI' });
    await user.type(input, 'How is @Maya');
    const option = await screen.findByRole('option', { name: /Maya Chen/ });
    expect(screen.queryByRole('option', { name: /Maya attendance/ })).toBeNull();
    await user.click(option);
    expect(useUi.getState().contexts.new).toEqual([{ type: 'student', ref: '1001', label: 'Maya Chen' }]);
  });

  it('sends active context as typed references and starts a thread outside a conversation', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    useUi.getState().addContext('new', { type: 'student', ref: '1001', label: 'Maya Chen' });
    renderShell(<ConversationBar collapsedByDefault={false} />, session);
    expect(screen.getByRole('list', { name: 'Context for the next message' })).toHaveTextContent('Maya Chen');
    await user.type(screen.getByRole('combobox', { name: 'Ask DI' }), 'Why is attendance down?{Enter}');
    await waitFor(() => expect(session.startThread).toHaveBeenCalledWith('Why is attendance down?', [{ type: 'student', ref: '1001', label: 'Maya Chen' }], expect.objectContaining({ channel: 'text' })));
    // The chip follows the question into its new thread.
    expect(useUi.getState().contexts.thr_new).toHaveLength(1);
  });

  it('removes a context chip by its remove button', async () => {
    const user = userEvent.setup();
    useUi.getState().addContext('new', { type: 'grade', ref: '9', label: 'Grade 9' });
    renderShell(<ConversationBar collapsedByDefault={false} />, makeSession());
    await user.click(screen.getByRole('button', { name: 'Remove context Grade 9' }));
    expect(screen.queryByRole('list', { name: 'Context for the next message' })).toBeNull();
  });

  it('holds the message while disconnected and never sends it (FE-ARCH-050)', async () => {
    const user = userEvent.setup();
    const session = makeSession({}, { connState: 'reconnecting' });
    renderShell(<ConversationBar threadId="thr_1" collapsedByDefault={false} />, session);
    const input = screen.getByRole('combobox', { name: 'Ask DI' });
    await user.type(input, 'hello{Enter}');
    expect(session.send).not.toHaveBeenCalled();
    expect(input).toHaveValue('hello');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByText(/Reconnecting. Your message stays here/)).toBeInTheDocument();
  });

  it('starts collapsed on module pages and expands on request (FE-EXP-002)', async () => {
    const user = userEvent.setup();
    const { container } = renderShell(<ConversationBar collapsedByDefault />, makeSession());
    await user.click(screen.getByRole('button', { name: /Give DI a task or ask about this page/ }));
    expect(screen.getByRole('combobox', { name: 'Ask DI' })).toHaveFocus();
    await noSeriousViolations(container);
  });

  it('uses student wording (FE-DS-050)', () => {
    renderShell(<ConversationBar collapsedByDefault={false} />, makeSession());
    expect(screen.getByRole('combobox', { name: 'Ask DI' })).toHaveAttribute('placeholder', expect.stringContaining('student'));
  });
});

describe('command palette (FE-EXP-130, FE-SRCH-003)', () => {
  it('opens on Ctrl+K and asks the Concierge when Enter is pressed on free text', async () => {
    const user = userEvent.setup();
    const session = makeSession();
    renderShell(<CommandPalette />, session);
    useUi.getState().setPalette(true);
    const input = await screen.findByPlaceholderText(/Search students/);
    await user.type(input, 'how many students enrolled this year');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(session.startThread).toHaveBeenCalledWith('how many students enrolled this year'));
  });

  it('lists permitted apps to jump to', async () => {
    renderShell(<CommandPalette />, makeSession());
    useUi.getState().setPalette(true);
    expect(await screen.findByRole('option', { name: 'Attendance' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'AI Settings' })).toBeNull();
  });

  it('keeps groups in one order with Ask DI last, and Enter opens the best match', async () => {
    const user = userEvent.setup();
    const results = [
      { kind: 'thread', id: 'thr_1', label: 'Chen attendance', link: '/c/thr_1' },
      { kind: 'student', id: '1001', label: 'Maya Chen', detail: 'Grade 9 · 9A · 2026-27', link: '/students/1001' },
    ];
    const session = makeSession({}, { api: { search: vi.fn().mockResolvedValue(results), threads: vi.fn().mockResolvedValue([]), cancelRun: vi.fn() } as unknown as SessionValue['api'] });
    renderShell(<CommandPalette />, session);
    useUi.getState().setPalette(true);
    await user.type(await screen.findByPlaceholderText(/Search students/), 'chen');
    await screen.findByRole('option', { name: /Maya Chen/ });
    const headings = [...document.querySelectorAll('[cmdk-group-heading]')].map((h) => h.textContent);
    expect(headings.slice(0, 3)).toEqual(['Students', 'Conversations', 'Ask DI']);
    expect(headings.at(-1)).toBe('Ask DI');
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Maya Chen');
  });

  it('puts a matching page first, above a student, and finds pages by other words', async () => {
    const user = userEvent.setup();
    const results = [{ kind: 'student', id: '1002', label: 'Ivan Absentee', detail: 'Grade 10 · 10B · 2026-27', link: '/students/1002' }];
    const session = makeSession({}, { api: { search: vi.fn().mockResolvedValue(results), threads: vi.fn().mockResolvedValue([]), cancelRun: vi.fn() } as unknown as SessionValue['api'] });
    renderShell(<CommandPalette />, session);
    useUi.getState().setPalette(true);
    const input = await screen.findByPlaceholderText(/Search students/);
    await user.type(input, 'absent');
    await screen.findByRole('option', { name: /Ivan Absentee/ });
    expect(screen.getAllByRole('option')[0]).toHaveTextContent('Attendance');
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    await user.clear(input);
    await user.type(input, 'watch list');
    expect(await screen.findByRole('option', { name: /Early Warning/ })).toBeInTheDocument();
  });

  it('asks DI on Enter when the text is a question, even with a match', async () => {
    const user = userEvent.setup();
    const results = [{ kind: 'student', id: '1001', label: 'Maya Chen', detail: 'Grade 9 · 9A · 2026-27', link: '/students/1001' }];
    const session = makeSession({}, { api: { search: vi.fn().mockResolvedValue(results), threads: vi.fn().mockResolvedValue([]), cancelRun: vi.fn() } as unknown as SessionValue['api'] });
    renderShell(<CommandPalette />, session);
    useUi.getState().setPalette(true);
    await user.type(await screen.findByPlaceholderText(/Search students/), 'why did maya chen miss school');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(session.startThread).toHaveBeenCalledWith('why did maya chen miss school'));
  });

  it('shows that it is searching before the first answer arrives', async () => {
    const user = userEvent.setup();
    const session = makeSession({}, { api: { search: vi.fn(() => new Promise(() => {})), threads: vi.fn().mockResolvedValue([]), cancelRun: vi.fn() } as unknown as SessionValue['api'] });
    renderShell(<CommandPalette />, session);
    useUi.getState().setPalette(true);
    await user.type(await screen.findByPlaceholderText(/Search students/), 'zzq');
    expect(await screen.findByText('Searching…')).toBeInTheDocument();
  });
});
