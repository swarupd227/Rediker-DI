import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { opensBeside, viewLabel } from '../src/shell/paneViews.ts';

describe('views beside a task', () => {
  it('opens views beside the conversation, and leaves tasks and Home as pages', () => {
    for (const path of ['/students', '/students/1001', '/attendance?grade=9', '/earlywarning', '/dq']) expect(opensBeside(path), path).toBe(true);
    for (const path of ['/home', '/c/thr_1', '/c/new?q=hello', '/settings/ai', '/audit', '/studentsx']) expect(opensBeside(path), path).toBe(false);
  });

  it('names a view after the app it sits under, the most specific first', () => {
    const apps = [{ label: 'Students', path: '/students' }, { label: 'Early Warning', path: '/earlywarning' }, { label: 'Attendance', path: '/attendance' }];
    expect(viewLabel('/attendance?grade=9', apps)).toBe('Attendance');
    expect(viewLabel('/students/1001', apps)).toBe('Students');
    expect(viewLabel('/somewhere', apps)).toBe('View');
  });
});

describe('the pane knows every view', () => {
  it('has a route for each view in the app router that opens beside a task', () => {
    const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf-8');
    const pane = new Set([...read('../src/shell/PagePane.tsx').matchAll(/<Route path="\/([^"*]+?)\/?\*?"/g)].map((m) => m[1]!.replace(/\/$/, '')));
    const views = [...read('../src/router.tsx').matchAll(/path: '([^']+)'/g)].map((m) => m[1]!.replace(/\/?\*$/, '')).filter((p) => opensBeside(`/${p}`) && !p.includes(':'));
    expect(views.length).toBeGreaterThan(6);
    expect(views.filter((v) => !pane.has(v))).toEqual([]);
  });
});
