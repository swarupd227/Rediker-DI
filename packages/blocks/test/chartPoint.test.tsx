// Clicking a bar or point offers follow-ups (drill, why, the rows), each asked in the conversation with
// the chart attached; hovering says how the value compares (the month before, or the average).
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnnouncerProvider, TooltipProvider } from '@rdi/ui';
import { blockSchema, type ChartBlock } from '@rdi/block-schemas';
import { chartFixture } from '@rdi/block-schemas/fixtures';
import { BlockHostProvider, BlockRenderer, type BlockHost } from '../src/index.ts';
import { isTimeAxis, pointMenu } from '../src/chart/pointMenu.ts';
import { tooltipLines } from '../src/chart/buildOption.ts';

// ECharts needs a real layout engine: the stand-in reports a click on the second category.
vi.mock('../src/chart/EChart.tsx', () => ({
  EChart: ({ ariaLabel, onPointClick }: { ariaLabel: string; onPointClick?: (p: { index: number; seriesIndex: number | null; offsetX: number; offsetY: number }) => void }) => (
    <div role="img" aria-label={ariaLabel}>
      {onPointClick && <button onClick={() => onPointClick({ index: 1, seriesIndex: null, offsetX: 40, offsetY: 60 })}>point</button>}
    </div>
  ),
}));

const months: ChartBlock = {
  ...chartFixture,
  id: 'blk_chtAbsMonths1',
  title: 'Chronic absence by month',
  data: {
    chartType: 'line',
    dataset: { dimensions: [{ name: 'x', displayName: 'Month', type: 'ordinal' }, { name: 'y', displayName: 'Chronic absence' }], source: [['Aug 2026', 0.5], ['Sep 2026', 0.62], ['Oct 2026', 0.58]] },
    series: [{ name: 'Chronic absence', encode: { x: 'x', y: 'y' } }],
    axes: { y: [{ title: 'Chronic absence', unit: 'percent' }] },
  },
};

describe('point menu', () => {
  it('offers a breakdown and a why for a grade, in plain words', () => {
    const c = pointMenu(chartFixture, { x: 'Grade 11', series: '2026-27', value: 95.5 });
    expect(c.map((x) => x.kind)).toEqual(['drill', 'why']);
    expect(c[0]!.question).toMatch(/^Break down .+ for Grade 11$/);
    expect(c[1]!.question).toMatch(/^Why is .+ for Grade 11\?$/);
  });

  it('asks what moved for a month, and adds the records behind the figure when the block has them', () => {
    expect(isTimeAxis(months)).toBe(true);
    expect(isTimeAxis(chartFixture)).toBe(false);
    const withRecords: ChartBlock = { ...months, actions: [{ id: 'records', kind: 'ask_followup', label: 'Show the students behind it', params: { question: 'Show the students behind chronic absence' } }] };
    const c = pointMenu(withRecords, { x: 'Sep 2026', series: 'Chronic absence', value: 0.62 });
    expect(c.map((x) => x.question)).toEqual(['Show chronic absence by grade for Sep 2026', 'Why did chronic absence change in Sep 2026?', 'Show the students behind chronic absence for Sep 2026']);
    expect(c[2]!.label).toBe('Show the students behind Sep 2026');
  });

  it('uses the agent’s own follow-ups when the chart carries them', () => {
    const own: ChartBlock = { ...chartFixture, data: { ...chartFixture.data, pointActions: [{ id: 'drill', kind: 'drill', label: '{x} by homeroom', question: 'Show attendance in {x} by homeroom' }, { id: 'why', kind: 'why', label: 'Why is {x} at {value}?', question: 'Why is attendance {value} in {x}?' }] } };
    expect(blockSchema.safeParse(own).success).toBe(true);
    const c = pointMenu(own, { x: 'Grade 9', series: '2026-27', value: 95.1 });
    expect(c[0]!.question).toBe('Show attendance in Grade 9 by homeroom');
    expect(c[1]!.question).toMatch(/^Why is attendance \S+ in Grade 9\?$/);
    expect(c[0]!.label).toBe('Grade 9 by homeroom');
  });
});

describe('hover', () => {
  const fmt = (v: unknown) => `${String(v)}%`;
  it('says the change from the month before', () => {
    const lines = tooltipLines(months, fmt, true)([{ dataIndex: 1, seriesIndex: 0, name: 'Sep 2026' }]);
    expect(lines).toBe('Sep 2026\n0.62% (up 0.12 pts from Aug 2026)\nClick for more');
  });
  it('says how many more or fewer for counts', () => {
    const people: ChartBlock = { ...months, data: { ...months.data, axes: { y: [{ title: 'Students', unit: 'count' }] }, dataset: { ...months.data.dataset, source: [['Jun 2026', 1_177], ['Jul 2026', 1_189]] } } };
    expect(tooltipLines(people, String, false)([{ dataIndex: 1, seriesIndex: 0, name: 'Jul 2026' }])).toBe('Jul 2026\n1189 (up 12 from Jun 2026)');
  });

  it('says the gap from the average across grades', () => {
    const bars: ChartBlock = { ...months, data: { ...months.data, chartType: 'bar', dataset: { dimensions: [{ name: 'x', displayName: 'Grade' }, { name: 'y' }], source: [['Grade 6', 1], ['Grade 7', 2], ['Grade 8', 3]] } } };
    expect(tooltipLines(bars, fmt, false)([{ dataIndex: 2, seriesIndex: 0, name: 'Grade 8' }])).toBe('Grade 8\n3% (1.00 pts above the average)');
  });
});

describe('clicking a point', () => {
  it('opens the menu at the point and asks the choice in the conversation', async () => {
    const onAction = vi.fn();
    const host: BlockHost = { onAction };
    render(
      <TooltipProvider>
        <AnnouncerProvider>
          <BlockHostProvider value={host}>
            <BlockRenderer block={months} />
          </BlockHostProvider>
        </AnnouncerProvider>
      </TooltipProvider>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'point' }, { timeout: 20_000 }));
    expect(await screen.findByText('Sep 2026: 0.62%')).toBeTruthy();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Why did it move in Sep 2026?' }));
    expect(onAction).toHaveBeenCalledWith(months, expect.objectContaining({ kind: 'ask_followup', params: { question: 'Why did chronic absence change in Sep 2026?' } }));
  });

  it('offers nothing when the host cannot ask', async () => {
    render(
      <TooltipProvider>
        <AnnouncerProvider>
          <BlockHostProvider value={{}}>
            <BlockRenderer block={months} />
          </BlockHostProvider>
        </AnnouncerProvider>
      </TooltipProvider>,
    );
    await screen.findByRole('img');
    expect(screen.queryByRole('button', { name: 'point' })).toBeNull();
  });
});
