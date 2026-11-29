import { describe, expect, it } from 'vitest';
import { validateBlock } from '../src/index.ts';
import {
  chartFixture,
  kpiFixture,
  kpiGroupFixture,
  lineChartFixture,
  noticeFixtures,
  planStepsFixture,
  tableFixture,
  textFixture,
} from '../src/fixtures.ts';

const fixtures = [textFixture, kpiFixture, kpiGroupFixture, chartFixture, lineChartFixture, tableFixture, planStepsFixture, ...noticeFixtures];

describe('validateBlock', () => {
  it.each(fixtures.map((f) => [f.type, f.id, f] as const))('accepts fixture %s %s', (_t, _id, fixture) => {
    const result = validateBlock(fixture);
    expect(result.ok ? 'ok' : result.issues).toBe('ok');
  });

  it('rejects unknown block types (spec 9.1)', () => {
    const result = validateBlock({ ...textFixture, type: 'iframe' });
    expect(result).toMatchObject({ ok: false, reason: 'unknown_type' });
  });

  it('treats block types outside the catalogue as unknown', () => {
    expect(validateBlock({ ...textFixture, type: 'map' })).toMatchObject({ ok: false, reason: 'unknown_type' });
  });

  it('rejects an unsupported major version (FE-GEN-050)', () => {
    expect(validateBlock({ ...textFixture, version: '2.0.0' })).toMatchObject({ ok: false, reason: 'unsupported_version' });
  });

  it('rejects chart options that smuggle formatters or raw ECharts config (FE-GEN-003)', () => {
    const withFormatter = { ...chartFixture, data: { ...chartFixture.data, tooltip: { formatter: 'function(p){return p}' } } };
    expect(validateBlock(withFormatter)).toMatchObject({ ok: false, reason: 'invalid' });
    const withFn = { ...chartFixture, data: { ...chartFixture.data, series: [{ ...chartFixture.data.series[0], encode: { x: 'grade', y: () => 1 } }] } };
    expect(validateBlock(withFn)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('rejects AG Grid options in a table block (FE-GEN-004)', () => {
    const withGridOptions = { ...tableFixture, data: { ...tableFixture.data, gridOptions: { onCellClicked: 'alert(1)' } } };
    expect(validateBlock(withGridOptions)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('rejects unknown envelope properties and malformed ids', () => {
    expect(validateBlock({ ...kpiFixture, html: '<b>x</b>' })).toMatchObject({ ok: false });
    expect(validateBlock({ ...kpiFixture, id: 'blk_short' })).toMatchObject({ ok: false });
  });

  it('enforces size limits (spec 9.3)', () => {
    const tooManyRows = { ...tableFixture, data: { ...tableFixture.data, rows: Array.from({ length: 501 }, () => ({ grade: 'x' })) } };
    expect(validateBlock(tooManyRows)).toMatchObject({ ok: false });
    expect(validateBlock({ ...textFixture, data: { markdown: 'x'.repeat(8001) } })).toMatchObject({ ok: false });
  });

  it('accepts only relative deep links on table rows (spec 11.4)', () => {
    const rows = tableFixture.data.rows!.map(() => ({ link: 'https://example.com/students/1' }));
    expect(validateBlock({ ...tableFixture, data: { ...tableFixture.data, rowActions: rows } })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(validateBlock({ ...tableFixture, data: { ...tableFixture.data, rowActions: [{ link: '/students/1001' }] } })).toMatchObject({ ok: true });
  });
});
