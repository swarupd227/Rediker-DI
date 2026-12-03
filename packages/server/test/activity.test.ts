import { describe, expect, it } from 'vitest';
import { ActivityLog, readActivity } from '../src/activity.ts';

describe('feedback and exports', () => {
  it('keeps what was sent, trimmed to its limits', () => {
    expect(readActivity('/v1/feedback/general', { comment: '  slow page  ', page: '/attendance' })).toEqual({ kind: 'feedback', comment: 'slow page', page: '/attendance' });
    expect(readActivity('/v1/feedback/general', { comment: 'x'.repeat(900) })?.comment).toHaveLength(500);
    expect(readActivity('/v1/feedback', { runId: 'run_1', rating: 'down' })).toMatchObject({ kind: 'answer_feedback', rating: 'down' });
    expect(readActivity('/v1/exports', { format: 'csv', title: 'Watch list', page: '/students', rows: 1 })).toMatchObject({ kind: 'export', format: 'csv', rows: 1 });
  });

  it('refuses what carries nothing', () => {
    expect(readActivity('/v1/feedback/general', { comment: '   ' })).toBeNull();
    expect(readActivity('/v1/feedback', { runId: 'run_1', rating: 'sideways' })).toBeNull();
    expect(readActivity('/v1/exports', { format: 'exe' })).toBeNull();
  });

  it('lists the newest first', async () => {
    const log = new ActivityLog();
    await log.add({ kind: 'feedback', comment: 'first', userId: 'u', userName: 'U' });
    await log.add({ kind: 'feedback', comment: 'second', userId: 'u', userName: 'U' });
    expect((await log.recent()).map((e) => e.comment)).toEqual(['second', 'first']);
  });
});
