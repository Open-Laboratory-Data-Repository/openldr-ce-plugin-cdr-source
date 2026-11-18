import { csvCell, csvParts, fileName, partName, toCsv } from './csv';

// Layer proven here: the CSV text the page hands the host. Not proven: how a spreadsheet opens it.

describe('the CSV helper', () => {
  it('quotes every cell and doubles inner quotes', () => {
    expect(csvCell('plain')).toBe('"plain"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('')).toBe('""');
  });

  it('puts an apostrophe before a cell a spreadsheet would run as a formula', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r']) {
      expect(csvCell(`${start}SUM(A1)`)).toBe(`"'${start}SUM(A1)"`);
    }
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    // Only at the start.
    expect(csvCell('a=b')).toBe('"a=b"');
  });

  it('writes a byte order mark, a header row and CRLF line ends', () => {
    const text = toCsv(['Request', 'Why'], [['R1', 'Held'], ['R2', '=1+1']]);
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text.slice(1)).toBe('"Request","Why"\r\n"R1","Held"\r\n"R2","\'=1+1"\r\n');
  });

  it('keeps accents and line breaks inside a cell', () => {
    expect(toCsv(['A'], [['Répartição\nlinha']]).slice(1)).toBe('"A"\r\n"Répartição\nlinha"\r\n');
  });

  it('names a file from its kind and the date only', () => {
    expect(fileName('held-requests', new Date(2026, 10, 16, 23, 59))).toBe('held-requests-2026-11-16.csv');
    expect(fileName('check-summary', new Date(2026, 0, 5))).toBe('check-summary-2026-01-05.csv');
  });

  it('leaves a plain number or a clock offset as it is, and guards every other cell that starts like a formula', () => {
    // Real values a laboratory writes: a negative result, a decimal, a signed count, a small
    // number in exponent form, a time zone.
    for (const value of ['-5', '-5.2', '-0,5', '+3', '1.2e-3', '-1.2E+3', '+03:00', '-05:30']) {
      expect(csvCell(value), value).toBe(`"${value}"`);
    }
    // A cell that only starts with a sign, or with = or @, is still guarded.
    for (const value of ['-cmd|x', '+SUM(A1)', '=1+1', '@x', '-2+3+cmd|x', '+03:00x', '-', '+']) {
      expect(csvCell(value), value).toBe(`"'${value.replace(/"/g, '""')}"`);
    }
    expect(csvCell('\t-5')).toBe('"\'\t-5"');
  });
});


describe('a big export is split into parts under the per-file limit of CE (real test F14)', () => {
  const header = ['A', 'B'];
  const rows = Array.from({ length: 10 }, (_, i) => [`row${i}`, 'x'.repeat(20)]);

  it('keeps one part, equal to the whole file, when it fits', () => {
    expect(csvParts(header, rows)).toEqual([toCsv(header, rows)]);
  });

  it('splits by size, every part starting with the header, and loses no row', () => {
    const parts = csvParts(header, rows, 120);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) {
      expect(p.startsWith('\uFEFF"A","B"\r\n')).toBe(true);
      expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(120);
    }
    const body = parts.map((p) => p.split('\r\n').slice(1, -1)).flat();
    expect(body).toEqual(rows.map((r) => `"${r[0]}","${r[1]}"`));
  });

  it('counts a non-ASCII character by its UTF-8 bytes', () => {
    const parts = csvParts(['é'], [['ééééé'], ['ééééé']], 30);
    for (const p of parts) expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(30);
  });

  it('names the parts, and leaves a single file its plain name', () => {
    expect(partName('held-findings-all-2026-11-18.csv', 1, 2)).toBe('held-findings-all-2026-11-18-part-1-of-2.csv');
    expect(partName('held-findings-all-2026-11-18.csv', 1, 1)).toBe('held-findings-all-2026-11-18.csv');
  });
});
