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

/** CE refuses one saved file over 64 MiB. Each part stays under this, leaving room for the header. */
export const PART_MAX_BYTES = 60 * 1024 * 1024;

/** UTF-8 length of a string, without building the bytes. */
function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i += 1; }
    else n += 3;
  }
  return n;
}

/** A file's text in parts of at most `maxBytes` each, every part with the byte order mark and the
 *  header, so each opens on its own. One part when the whole file fits. A single row larger than
 *  `maxBytes` still gets a part of its own; CE then refuses that part. */
export function csvParts(header: readonly string[], rows: ReadonlyArray<readonly string[]>, maxBytes: number = PART_MAX_BYTES): string[] {
  const head = BOM + csvLine(header) + '\r\n';
  const headBytes = utf8Length(head);
  const parts: string[] = [];
  let lines: string[] = [];
  let bytes = headBytes;
  for (const row of rows) {
    const line = csvLine(row) + '\r\n';
    const lineBytes = utf8Length(line);
    if (lines.length > 0 && bytes + lineBytes > maxBytes) {
      parts.push(head + lines.join(''));
      lines = [];
      bytes = headBytes;
    }
    lines.push(line);
    bytes += lineBytes;
  }
  parts.push(head + lines.join(''));
  return parts;
}

/** The name of part `i` (from 1) of `n`: `held-findings-all-2026-11-18-part-1-of-2.csv`. One part keeps the plain name. */
export function partName(name: string, i: number, n: number): string {
  return n === 1 ? name : name.replace(/\.csv$/, `-part-${i}-of-${n}.csv`);
}
