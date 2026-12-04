// Experience Layer REST calls the shell makes (spec 12.1, 12.3).
import type {
  AuditLogPage,
  AuditRunTrace,
  ActivityEntry, FollowUpSet, ReportList, DataDictionary, PinnedBlock, ReportSchedule, Block, FollowUpTaskView,
  AppNotification,
  AppView,
  AppViewId,
  HomeBriefing,
  SearchResult,
  SendMessageRequest,
  Session,
  ThreadSummary,
} from '@rdi/block-schemas';

/** Maps to the spec's error model: callers show permission, conflict and server messages (spec 11.8). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`${status} ${path}`);
  }
}

export interface ApiClientOptions {
  baseUrl: string;
  /** Access token is held in memory only (FE-ARCH-061). */
  token?: () => string | null;
}

/** Settings › AI connection: where the Anthropic key in use comes from, never the key itself. */
export interface AiConnection {
  source: 'settings' | 'deployment' | 'none';
  last4: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
  /** Whether DI is answering with Claude (false: the offline planner). */
  live: boolean;
}
export interface AiKeyTest {
  ok: boolean;
  message: string;
  ms: number;
}

let counter = 0;
export const newClientMessageId = () => `cm_${Date.now().toString(36)}${(counter++).toString(36)}`;

export function createApiClient({ baseUrl, token }: ApiClientOptions) {
  const headers = (extra: Record<string, string> = {}) => {
    const t = token?.();
    return { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}), ...extra };
  };

  const get = async <T>(path: string, signal?: AbortSignal): Promise<T> => {
    const res = await fetch(`${baseUrl}${path}`, { headers: headers(), signal });
    if (!res.ok) throw new ApiError(res.status, path);
    return (await res.json()) as T;
  };

  const send = async <T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> => {
    const res = await fetch(`${baseUrl}${path}`, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) throw new ApiError(res.status, path);
    return (res.status === 204 ? undefined : await res.json()) as T;
  };

  return {
    async sendMessage(threadId: string, body: SendMessageRequest) {
      const res = await fetch(`${baseUrl}/v1/threads/${encodeURIComponent(threadId)}/messages`, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`send failed: ${res.status}`);
      return (await res.json()) as { messageId: string; runId: string; threadId: string; seq: number };
    },

    async cancelRun(runId: string) {
      await fetch(`${baseUrl}/v1/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', headers: headers() });
    },

    session: (persona?: string) => get<Session>(`/v1/session${persona ? `?persona=${encodeURIComponent(persona)}` : ''}`),
    home: () => get<HomeBriefing>('/v1/home'),
    threads: (q = '', archived = false) => get<{ threads: ThreadSummary[] }>(`/v1/threads?${new URLSearchParams({ q, archived: String(archived) })}`).then((r) => r.threads),
    thread: (threadId: string) => get<ThreadSummary>(`/v1/threads/${encodeURIComponent(threadId)}`),
    createThread: (title?: string) => send<ThreadSummary>('POST', '/v1/threads', { title }),
    updateThread: (threadId: string, patch: { title?: string; archived?: boolean }) => send<ThreadSummary>('PATCH', `/v1/threads/${encodeURIComponent(threadId)}`, patch),
    deleteThread: (threadId: string) => send<void>('DELETE', `/v1/threads/${encodeURIComponent(threadId)}`),
    search: (q: string, signal?: AbortSignal) => get<{ results: SearchResult[] }>(`/v1/search?q=${encodeURIComponent(q)}`, signal).then((r) => r.results),
    /** The Agent Audit Log: runs newest first, filtered. */
    auditRuns: (f: { person?: string; agent?: string; outcome?: string; days?: number; q?: string; offset?: number } = {}) =>
      get<AuditLogPage>(`/v1/audit/runs?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))}`),
    /** One run's whole trace. */
    auditTrace: (runId: string) => get<AuditRunTrace>(`/v1/audit/runs/${encodeURIComponent(runId)}`),
    notifications: () => get<{ notifications: AppNotification[] }>('/v1/notifications').then((r) => r.notifications),
    markNotificationsRead: (ids: string[]) => send<void>('POST', '/v1/notifications/read', { ids }),
    appView: (id: AppViewId) => get<AppView>(`/v1/apps/${id}`),
    /** Student 360 for one student-year. */
    student360: (enrollmentId: string) => get<AppView>(`/v1/students/${encodeURIComponent(enrollmentId)}`),
    // Settings › AI connection (administrators): the key goes in, never comes back; only its last four characters.
    aiConnection: () => get<AiConnection>('/v1/settings/ai'),
    async testAiKey(key?: string): Promise<AiKeyTest> {
      const res = await fetch(`${baseUrl}/v1/settings/ai/test`, { method: 'POST', headers: headers(), body: JSON.stringify(key ? { key } : {}) });
      const json = (await res.json().catch(() => ({}))) as AiKeyTest;
      if (!res.ok) throw new Error(json.message ?? 'The test could not run.');
      return json;
    },
    async saveAiKey(key: string): Promise<{ ok: boolean; message: string; status?: AiConnection }> {
      const res = await fetch(`${baseUrl}/v1/settings/ai`, { method: 'PUT', headers: headers(), body: JSON.stringify({ key }) });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; status?: AiConnection };
      return { ok: res.ok && json.ok !== false, message: json.message ?? (res.ok ? 'Saved.' : 'The key was not saved.'), status: json.status };
    },
    feedback: (f: { runId: string; rating: 'up' | 'down'; comment?: string }) => send<void>('POST', '/v1/feedback', f),
    /** Feedback about DI or a page, from the header's Feedback button. */
    generalFeedback: (f: { comment: string; page: string }) => send<void>('POST', '/v1/feedback/general', f),
    /** Follow-ups this person may see. */
    tasks: () => get<{ items: FollowUpTaskView[] }>('/v1/tasks').then((r) => r.items),
    proposeTask: async (body: { set: FollowUpSet }) => {
      const res = await fetch(`${baseUrl}/v1/tasks`, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { message?: string }).message ?? 'The follow-up could not be prepared.');
    },
    decideTask: (id: string, body: { action: 'approve' | 'reject' | 'done'; ownerId?: string; due?: string }) => send<void>('POST', `/v1/tasks/${encodeURIComponent(id)}`, body),
    dictionary: () => get<DataDictionary>('/v1/dictionary'),
    pins: () => get<{ items: PinnedBlock[] }>('/v1/pins'),
    pin: (block: Block) => send<void>('POST', '/v1/pins', { block }),
    unpin: (id: string) => send<void>('DELETE', `/v1/pins/${encodeURIComponent(id)}`),
    reports: () => get<ReportList>('/v1/reports'),
    runReport: (id: string) => get<{ blocks: Block[]; years: string[]; caveats: string[] }>(`/v1/reports/${encodeURIComponent(id)}`),
    saveReport: (body: { metric: string; dimension?: string; schedule: ReportSchedule }) => send<void>('POST', '/v1/reports', body),
    removeReport: (id: string) => send<void>('DELETE', `/v1/reports/${encodeURIComponent(id)}`),
    /** Records a file about to leave DI. */
    exportLog: (e: { format: 'csv' | 'pdf'; title: string; page: string; rows?: number }) => send<void>('POST', '/v1/exports', e),
    /** Feedback and exports, for administrators. */
    activity: () => get<{ items: ActivityEntry[] }>('/v1/activity').then((r) => r.items),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
