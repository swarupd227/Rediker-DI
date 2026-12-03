// Table block (FE-GEN-004): the client builds the grid from the declared columns only; the server
// never sends grid options. Lazy-loaded so AG Grid stays out of the shell's initial bundle.
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import type React from 'react';
import type { TableBlock } from '@rdi/block-schemas';
import { Button, TextInput } from '@rdi/ui';
import { useBlockHost } from '../context.tsx';
import { formatInstant, formatValue } from '../format.ts';
import styles from './TableView.module.css';
import { ROW_INDEX, type RowNav } from './rowNav.ts';

// AG Grid (about 1 MB of code and styles) loads only when a grid is drawn: a phone shows most tables
// as cards and never needs it. preloadBlocks() fetches it ahead on a wider screen.
const DataGrid = lazy(() => import('./DataGrid.tsx'));
/** Rough grid heights, so the space is held while the grid loads and nothing jumps. */
const HEADER_PX = 48;
const ROW_PX = 40;

// Enough for a homeroom or a class list to read in the conversation without a scrollbar inside it.
const MAX_AUTO_HEIGHT_ROWS = 25;
// A list longer than this gets a search box, so a person can find one row without scrolling.
const SEARCH_FROM_ROWS = 12;
// On a phone a table of three or more columns reads as one card per row, not a grid scrolled sideways.
const PHONE = '(width <= 640px)';
const STACK_MAX_ROWS = 60;
const NUMERIC = new Set(['number', 'currency', 'percent', 'count', 'days']);

function usePhone() {
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE) : null;
  const [phone, setPhone] = useState(() => query?.matches ?? false);
  useEffect(() => {
    if (!query) return;
    const on = () => setPhone(query.matches);
    query.addEventListener('change', on);
    return () => query.removeEventListener('change', on);
  }, [query]);
  return phone;
}

type Column = TableBlock['data']['columns'][number];
const cell = (c: Column, v: unknown) => (v === null || v === undefined || v === '' ? '—' : NUMERIC.has(c.type ?? 'text') && typeof v === 'number' ? formatValue(v, c.type as never, { decimals: c.type === 'percent' ? 2 : undefined }) : c.type === 'date' ? formatInstant(v) : String(v));

type RowAction = NonNullable<TableBlock['data']['rowActions']>[number];

/** A link that opens in the host's router rather than reloading the page. */
const go = (link: string, onNavigate: ((link: string) => void) | undefined) => (e: React.MouseEvent) => {
  if (!onNavigate) return;
  e.preventDefault();
  onNavigate(link);
};

/** One card per row: the first column is the card's title, the rest are label and value. */
function Stacked({ columns, rows, label, nav, onNavigate }: { columns: Column[]; rows: Record<string, unknown>[]; label: string; nav: (RowAction | undefined)[]; onNavigate?: (link: string) => void }) {
  const [first, ...rest] = columns;
  return (
    <ul className={styles.stack} aria-label={label}>
      {rows.map((r, i) => {
        const row = nav[Number(r[ROW_INDEX] ?? i)];
        const title = first ? cell(first, r[first.field]) : '';
        return (
          <li key={i} className={styles.card}>
            <strong className={styles.cardTitle}>
              {row?.link ? (
                <a href={row.link} className={styles.cardOpen} onClick={go(row.link, onNavigate)}>
                  {title}
                </a>
              ) : (
                title
              )}
            </strong>
            <dl className={styles.pairs}>
              {rest.map((c) => (
                <div key={c.field} className={styles.pair}>
                  <dt>{c.headerName}</dt>
                  <dd className={NUMERIC.has(c.type ?? 'text') ? 'dn-num' : undefined}>{cell(c, r[c.field])}</dd>
                </div>
              ))}
            </dl>
            {!!row?.actions?.length && (
              <div className={styles.cardActions}>
                {row.actions.map((a) => (
                  <a key={a.link} href={a.link} className={styles.cardAction} onClick={go(a.link, onNavigate)}>
                    {a.label}
                  </a>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** True while the browser prints: the grid draws only the rows on screen, so print a plain table. */
function usePrinting() {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);
  return printing;
}

export default function TableView({ block }: { block: TableBlock }) {
  const { columns, rows: raw = [], sort, rowActions, tableActions } = block.data;
  const [query, setQuery] = useState('');
  const host = useBlockHost();
  const listActions = host.onNavigate ? (tableActions ?? []) : [];
  // Each row keeps its position, so its link and actions follow it through sorting and search.
  const rows = useMemo(() => (rowActions?.length ? raw.map((r, i) => ({ ...r, [ROW_INDEX]: i })) : raw), [raw, rowActions]);
  const nav = useMemo<RowNav | undefined>(
    () => (rowActions?.length && host.onNavigate ? { links: rowActions.map((a) => a?.link), actions: rowActions.map((a) => a?.actions), onNavigate: host.onNavigate } : undefined),
    [rowActions, host.onNavigate],
  );
  const phone = usePhone();
  const printing = usePrinting();
  const autoHeight = rows.length <= MAX_AUTO_HEIGHT_ROWS;
  const visible = columns.filter((c) => !c.hidden);
  const stacked = phone && visible.length >= 3 && rows.length <= STACK_MAX_ROWS;
  const q = query.trim().toLowerCase();
  const found = q ? rows.filter((r) => visible.some((c) => String(r[c.field] ?? '').toLowerCase().includes(q))) : rows;
  const name = (block.title ?? 'this table').toLowerCase();
  return (
    <div className={styles.wrap}>
      {/* What can be done with the whole list, before the rows themselves (F2). */}
      {listActions.length > 0 && rows.length > 0 && (
        <div className={styles.listActions}>
          {listActions.map((a, i) => (
            <Button key={a.link} size="sm" variant={i === 0 ? 'primary' : 'secondary'} onClick={() => host.onNavigate!(a.link)}>
              {a.label}
            </Button>
          ))}
        </div>
      )}
      {rows.length > SEARCH_FROM_ROWS && (
        <div className={styles.tools}>
          <TextInput label={`Search ${name}`} hideLabel type="search" placeholder={`Search ${name}`} value={query} onChange={(e) => setQuery(e.target.value)} className={styles.search} />
        </div>
      )}
      {printing ? (
        <table className={styles.print}>
          <thead>
            <tr>
              {visible.map((c) => (
                <th key={c.field} scope="col">
                  {c.headerName}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {found.map((r, i) => (
              <tr key={i}>
                {visible.map((c) => (
                  <td key={c.field}>{cell(c, (r as Record<string, unknown>)[c.field])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : stacked ? (
        <Stacked columns={visible} rows={found} label={block.title ?? 'Table'} nav={nav ? (rowActions ?? []) : []} onNavigate={host.onNavigate} />
      ) : (
        <div className={autoHeight ? undefined : styles.fixed}>
          <Suspense fallback={<div className={styles.loading} style={autoHeight ? { height: HEADER_PX + Math.max(rows.length, 1) * ROW_PX } : undefined} role="status" aria-label={`Loading ${name}`} />}>
            <DataGrid columns={columns} rows={rows} nav={nav} sort={sort} layout={autoHeight ? 'auto' : 'fill'} quickFilter={query.trim() || undefined} ariaLabel={block.title ?? 'Table'} />
          </Suspense>
        </div>
      )}
      {host.onExport && raw.length > 0 && (
        <div className={styles.export}>
          <Button size="sm" variant="ghost" onClick={() => host.onExport!(block)}>
            {block.data.rowCount > raw.length ? `Download CSV (first ${raw.length.toLocaleString()} rows)` : 'Download CSV'}
          </Button>
        </div>
      )}
      {block.data.rowCount > rows.length && (
        <p className={styles.more}>
          Showing {rows.length.toLocaleString()} of {block.data.rowCount.toLocaleString()} rows. Open the grid to see them all.
        </p>
      )}
    </div>
  );
}
