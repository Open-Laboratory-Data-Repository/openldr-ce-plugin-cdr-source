// CSV for the page's exports. One helper, so every file follows the same rules:
// a header row, every cell in double quotes with inner quotes doubled, CRLF line ends, and a
// UTF-8 byte order mark first so a spreadsheet reads accents. A cell that a spreadsheet would
// run as a formula gets a leading apostrophe. A cell that is only a signed number or a clock
// offset is a real value, such as a result of -5 or a time zone of +03:00, and is left as it is.

const BOM = '﻿';
/** A cell starting with one of these is a formula to a spreadsheet. */
const FORMULA_START = /^[=+\-@\t\r]/;
/** A cell that starts with + or - but is a plain number. */
const PLAIN_NUMBER = /^[+-]?\d+(?:[.,]\d+)?(?:[eE][+-]?\d+)?$/;
/** A cell that starts with + or - but is a clock offset. */
const CLOCK_OFFSET = /^[+-]\d{2}:\d{2}$/;

/** Whether a spreadsheet would run this cell. A plain number or a clock offset is a value. */
function runsAsFormula(value: string): boolean {
  if (!FORMULA_START.test(value)) return false;
  if (value[0] === '+' || value[0] === '-') return !(PLAIN_NUMBER.test(value) || CLOCK_OFFSET.test(value));
  return true;
}

/** One cell: guarded against formulas, then quoted. */
export function csvCell(value: string): string {
  const safe = runsAsFormula(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const csvLine = (cells: readonly string[]): string => cells.map(csvCell).join(',');

/** A whole file from a header and its rows. Lines are built apart and joined once. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<readonly string[]>): string {
  const lines = new Array<string>(rows.length + 1);
  lines[0] = csvLine(header);
  for (let i = 0; i < rows.length; i += 1) lines[i + 1] = csvLine(rows[i]!);
  return BOM + lines.join('\r\n') + '\r\n';
}

/** A file name from a kind and today's date, never from a patient value (a laboratory code is not one, and may follow the kind): `held-requests-2026-11-16.csv`. */
export function fileName(kind: string, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${kind}-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}.csv`;
}
