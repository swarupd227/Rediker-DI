// Every view, thread and block has a URL (spec 11.4, FE-ARCH-010). Opening a URL never grants
// access: each route checks the session's apps, and the server enforces again.
// Routes other than Home load on demand to keep the initial bundle within budget (spec 11.1, 11.10).
import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate } from 'react-router';
import { RouteError } from './shell/RouteError.tsx';
import { Root } from './Root.tsx';
import { AppShell } from './shell/AppShell.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { RequireApp } from './session/RequireApp.tsx';
import type { AppId } from '@rdi/block-schemas';

const ThreadPage = lazy(() => import('./pages/ThreadPage.tsx').then((m) => ({ default: m.ThreadPage })));
const NewThreadPage = lazy(() => import('./pages/NewThreadPage.tsx').then((m) => ({ default: m.NewThreadPage })));
const ConversationsPage = lazy(() => import('./pages/ConversationsPage.tsx').then((m) => ({ default: m.ConversationsPage })));
const AppViewPage = lazy(() => import('./pages/AppViewPage.tsx').then((m) => ({ default: m.AppViewPage })));
const StudentsPage = lazy(() => import('./pages/AppViewPage.tsx').then((m) => ({ default: m.StudentsPage })));
const StudentPage = lazy(() => import('./pages/AppViewPage.tsx').then((m) => ({ default: m.StudentPage })));
const NotFound = lazy(() => import('./pages/NotFound.tsx').then((m) => ({ default: m.NotFound })));
const TodosPage = lazy(() => import('./pages/TodosPage.tsx').then((m) => ({ default: m.TodosPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage.tsx').then((m) => ({ default: m.ReportsPage })));
const DictionaryPage = lazy(() => import('./pages/DictionaryPage.tsx').then((m) => ({ default: m.DictionaryPage })));
const AiSettingsPage = lazy(() => import('./pages/AiSettingsPage.tsx').then((m) => ({ default: m.AiSettingsPage })));
const AuditLogPage = lazy(() => import('./pages/AuditLogPage.tsx').then((m) => ({ default: m.AuditLogPage })));
const RunTracePage = lazy(() => import('./pages/AuditLogPage.tsx').then((m) => ({ default: m.RunTracePage })));

const page = (el: ReactNode) => <Suspense fallback={null}>{el}</Suspense>;
const guarded = (app: AppId, el: ReactNode) => page(<RequireApp app={app}>{el}</RequireApp>);

export const router = createBrowserRouter([
  {
    element: <Root />,
    // Never the router's developer screen: a page from an older release reloads onto the new one.
    errorElement: <RouteError />,
    children: [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <Navigate to="/home" replace /> },
          { path: 'home', element: <HomePage /> },
          { path: 'c', element: page(<ConversationsPage />) },
          { path: 'c/new', element: page(<NewThreadPage />) },
          { path: 'c/:threadId', element: page(<ThreadPage />) },
          { path: 'c/:threadId/b/:blockId', element: page(<ThreadPage />) },
          { path: 'students', element: guarded('students', <StudentsPage />) },
          { path: 'students/:enrollmentId', element: guarded('students', <StudentPage />) },
          { path: 'attendance/*', element: guarded('attendance', <AppViewPage app="attendance" />) },
          { path: 'behavior/*', element: guarded('behavior', <AppViewPage app="behavior" />) },
          { path: 'enrollment/*', element: guarded('enrollment', <AppViewPage app="enrollment" />) },
          { path: 'academics/*', element: guarded('academics', <AppViewPage app="academics" />) },
          { path: 'contacts/*', element: guarded('contacts', <AppViewPage app="contacts" />) },
          { path: 'earlywarning/*', element: guarded('earlywarning', <AppViewPage app="earlywarning" />) },
          { path: 'dq/*', element: guarded('dq', <AppViewPage app="dq" />) },
          // The audit log lists every run for AI admins; a run's trace is open to the person who asked too (the server decides).
          { path: 'todos', element: guarded('todos', <TodosPage />) },
          { path: 'reports', element: guarded('reports', <ReportsPage />) },
          { path: 'dictionary', element: guarded('dictionary', <DictionaryPage />) },
          { path: 'audit', element: guarded('audit', <AuditLogPage />) },
          { path: 'audit/runs/:runId', element: page(<RunTracePage />) },
          { path: 'settings/ai', element: guarded('admin', <AiSettingsPage />) },
          { path: '*', element: page(<NotFound />) },
        ],
      },
    ],
  },
]);
