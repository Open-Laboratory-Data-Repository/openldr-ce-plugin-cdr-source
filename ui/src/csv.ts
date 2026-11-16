// CSV for the page's exports. One helper, so every file follows the same rules:
// a header row, every cell in double quotes with inner quotes doubled, CRLF line ends, and a
// UTF-8 byte order mark first so a spreadsheet reads accents. A cell that a spreadsheet would
// run as a formula gets a leading apostrophe.

const BOM = '﻿';
/** A cell starting with one of these is a formula to a spreadsheet. */
const FORMULA_START = /^[=+\-@\t\r]/;

/** One cell: guarded against formulas, then quoted. */
export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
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

/** A fixed file name from a kind and today's date, never from a value: `held-requests-2026-11-16.csv`. */
export function fileName(kind: string, at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${kind}-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}.csv`;
}
