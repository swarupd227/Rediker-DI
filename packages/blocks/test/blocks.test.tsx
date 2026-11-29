import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import type { ReactElement } from 'react';
import { AnnouncerProvider, TooltipProvider } from '@rdi/ui';
import type { Block } from '@rdi/block-schemas';
import { chartFixture, kpiFixture, kpiGroupFixture, noticeFixtures, planStepsFixture, tableFixture, textFixture } from '@rdi/block-schemas/fixtures';
import { BlockHostProvider, BlockRenderer, safeHref, type BlockHost } from '../src/index.ts';

// ECharts needs a real layout engine; component tests check the frame and the table view instead.
vi.mock('../src/chart/EChart.tsx', () => ({ EChart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} /> }));

function renderBlock(ui: ReactElement, host: BlockHost = {}) {
  return render(
    <TooltipProvider>
      <AnnouncerProvider>
        <BlockHostProvider value={host}>{ui}</BlockHostProvider>
      </AnnouncerProvider>
    </TooltipProvider>,
  );
}

async function expectNoSeriousA11yViolations(container: HTMLElement) {
  // Colour contrast is checked against tokens in the tokens package; jsdom cannot compute it.
  const result = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
  const serious = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

const cases: [string, Block][] = [
  ['text', textFixture],
  ['kpi', kpiFixture],
  ['kpi_group', kpiGroupFixture],
  ['chart', chartFixture],
  ['plan_steps', planStepsFixture],
  ...noticeFixtures.map((n) => [`notice ${n.data.kind}`, n] as [string, Block]),
];

describe('every block in every state has no serious accessibility violations (FE-ARCH-100, FE-ARCH-101)', () => {
  for (const [name, block] of cases) {
    it(`${name}: complete`, async () => {
      const { container } = renderBlock(<BlockRenderer block={block} status="complete" />);
      await screen.findAllByRole('article');
      await expectNoSeriousA11yViolations(container);
    });
    it(`${name}: loading`, async () => {
      const { container } = renderBlock(<BlockRenderer block={{ ...block, data: {} }} status="loading" />);
      await expectNoSeriousA11yViolations(container);
    });
  }
});

describe('frame', () => {
  it('shows source chips and the snapshot freshness, never "live" (FE-EXP-110)', () => {
    renderBlock(<BlockRenderer block={kpiGroupFixture} />);
    const sources = screen.getByRole('list', { name: 'Sources' });
    expect(within(sources).getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText(/Data as of snapshot/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\b(live|real time|real-time)\b/i);
  });

  it('shows a locked source without a link (spec 6.13)', () => {
    const locked = { ...tableFixture, provenance: { ...tableFixture.provenance, sources: [{ kind: 'table' as const, label: 'Health records', accessible: false }] } };
    renderBlock(<BlockRenderer block={locked} />, { onSourceOpen: () => {} });
    expect(screen.getByText('Health records').closest('button')).toBeNull();
    expect(screen.getByText('(no access)')).toBeInTheDocument();
  });

  it('marks the block busy while loading', () => {
    renderBlock(<BlockRenderer block={{ ...textFixture, data: {} }} status="loading" />);
    expect(screen.getByRole('article')).toHaveAttribute('aria-busy', 'true');
  });
});

describe('validation and safety (spec 9.1, FE-GEN-010)', () => {
  it('renders a notice instead of an unknown block type', () => {
    renderBlock(<BlockRenderer block={{ ...textFixture, type: 'hologram', data: { html: '<img src=x onerror=alert(1)>' } } as unknown as Block} />);
    expect(screen.getByText('This kind of result cannot be shown here yet.')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('strips raw HTML from markdown and blocks links outside the allow-list', async () => {
    const md = 'Hello <script>alert(1)</script><b>bold</b> [deep](/attendance) [evil](https://evil.example/x) [js](javascript:alert(1))';
    renderBlock(<BlockRenderer block={{ ...textFixture, data: { markdown: md } }} />);
    // The Markdown renderer is lazy-loaded (bundle budget), so wait for it.
    expect(await screen.findByRole('link', { name: 'deep' }, { timeout: 5000 })).toHaveAttribute('href', '/attendance');
    expect(document.querySelector('script, b')).toBeNull();
    expect(screen.queryByRole('link', { name: 'evil' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'js' })).toBeNull();
  });

  it('allows only relative deep links', () => {
    expect(safeHref('/c/thr_1')).toBe('/c/thr_1');
    expect(safeHref('//evil.example')).toBeNull();
    expect(safeHref('https://example.com/a')).toBeNull();
    expect(safeHref('javascript:alert(1)')).toBeNull();
  });

  it('offers a table view for charts (FE-GEN-002)', async () => {
    const user = userEvent.setup();
    renderBlock(<BlockRenderer block={chartFixture} />);
    await user.click(await screen.findByRole('radio', { name: 'Table view' }));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('rowheader', { name: 'Grade 11' })).toBeInTheDocument();
    expect(within(table).getByText('95.5%')).toBeInTheDocument();
  });

  it('shows a no-data notice, never an empty chart frame', () => {
    renderBlock(<BlockRenderer block={{ ...chartFixture, data: { ...chartFixture.data, dataset: { ...chartFixture.data.dataset, source: [] } } }} />);
    expect(screen.getByText('No rows matched.')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('kpi', () => {
  it('describes the change in words for screen readers, not colour alone', () => {
    renderBlock(<BlockRenderer block={{ ...kpiGroupFixture }} />);
    expect(screen.getByText(/Up 0.3% vs last year, unfavorable/)).toBeInTheDocument();
    expect(screen.getByText(/Up 0.9% vs last year, favorable/)).toBeInTheDocument();
  });
});

describe('plan steps', () => {
  it('expands operations and offers Stop for a running run (FE-EXP-061, FE-EXP-090)', async () => {
    const user = userEvent.setup();
    const onCancelRun = vi.fn();
    renderBlock(<BlockRenderer block={planStepsFixture} />, { onCancelRun });
    const toggle = screen.getAllByRole('button', { name: '1 operation' })[0]!;
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('semantic.query')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onCancelRun).toHaveBeenCalledWith('R-20261026-0051');
  });

  it('hides SQL unless the user may view it', async () => {
    const user = userEvent.setup();
    const block = { ...planStepsFixture, data: { ...planStepsFixture.data, steps: [{ ...planStepsFixture.data.steps[0]!, operations: [{ name: 'query.run', sql: 'SELECT 1' }] }] } };
    const { unmount } = renderBlock(<BlockRenderer block={block} />, { canViewSql: false });
    await user.click(screen.getByRole('button', { name: '1 operation' }));
    expect(screen.queryByText('SELECT 1')).toBeNull();
    unmount();
    renderBlock(<BlockRenderer block={block} />, { canViewSql: true });
    await user.click(screen.getByRole('button', { name: '1 operation' }));
    expect(screen.getByText('SELECT 1')).toBeInTheDocument();
  });
});

describe('table', () => {
  it('renders declared columns with formatted values', async () => {
    renderBlock(<BlockRenderer block={tableFixture} />);
    expect(await screen.findByText('Grade 11', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText('Chronically absent')).toBeInTheDocument();
  });
});
