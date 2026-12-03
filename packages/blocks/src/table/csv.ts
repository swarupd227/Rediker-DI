// A table block as CSV: the columns people see, the rows the server sent (already limited to what
// this person may see). A value a spreadsheet would run as a formula is quoted as text.
import type { TableBlock } from '@rdi/block-schemas';

const FORMULA = /^[=+\-@\t\r]/;

const field = (v: unknown) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? String(v) : FORMULA.test(String(v)) ? `'${String(v)}` : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};

export function tableCsv(block: TableBlock): string {
  const columns = block.data.columns.filter((c) => !c.hidden);
  const lines = [columns.map((c) => field(c.headerName)), ...(block.data.rows ?? []).map((r) => columns.map((c) => field(r[c.field])))];
  return `${lines.map((l) => l.join(',')).join('\r\n')}\r\n`;
}
