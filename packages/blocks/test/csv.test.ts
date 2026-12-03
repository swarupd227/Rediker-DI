import { describe, expect, it } from 'vitest';
import type { TableBlock } from '@rdi/block-schemas';
import { tableCsv } from '../src/table/csv.ts';

const block = { type: 'table', data: { columns: [{ field: 'name', headerName: 'Student' }, { field: 'n', headerName: 'Days' }, { field: 'id', headerName: 'Id', hidden: true }], rows: [{ name: 'Shah, "A"', n: -2, id: 7 }, { name: '=HYPERLINK("x")', n: null, id: 8 }], rowCount: 2 } } as unknown as TableBlock;

describe('tableCsv', () => {
  it('writes visible columns, quotes what needs it and defuses formulas', () => {
    expect(tableCsv(block)).toBe('Student,Days\r\n"Shah, ""A""",-2\r\n"\'=HYPERLINK(""x"")",\r\n');
  });
});
