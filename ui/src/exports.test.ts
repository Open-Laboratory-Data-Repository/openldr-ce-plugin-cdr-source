import { readByKey, summaryRows, withLaboratory } from './exports';
import { checkRun } from './testing/fake';

// Layer proven here: how an export reads a long list. Not proven: CE's paging by key.

describe('reading held requests by key for an export (design 11.2)', () => {
  /** A fake held list read by key: rows whose key is greater than `after`, in key order, with
   *  the last key of the page as `next`, or null on the last page. */
  const byKey = (keys: string[], total = keys.length) => vi.fn(async (after: string | null) => {
    const rest = keys.filter((k) => after === null || k > after).sort();
    const items = rest.slice(0, 2).map((k) => ({ key: k, bulky: 'x'.repeat(100) }));
    return { items, total, next: rest.length > 2 ? items[items.length - 1]!.key : null };
  });

  it('reads from no key until next is null, and keeps only what each batch was turned into', async () => {
    const read = byKey(['K1', 'K2', 'K3', 'K4', 'K5']);
    const progress = vi.fn();
    const out = await readByKey(read, progress, () => false, (items: Array<{ key: string }>) => items.map((x) => [x.key]));
    expect(read.mock.calls.map(([after]) => after)).toEqual([null, 'K2', 'K4']);
    expect(progress.mock.calls).toEqual([[2, 5], [4, 5], [5, 5]]);
    expect(out!.flat()).toEqual([['K1'], ['K2'], ['K3'], ['K4'], ['K5']]);
    expect(JSON.stringify(out)).not.toContain('xxxx');
  });

  it('fails when the rows read differ from the total, so no file is saved', async () => {
    await expect(readByKey(byKey(['K1', 'K2', 'K3'], 4), () => {}, () => false, (x) => x)).rejects.toThrow('EXPORT_COUNT');
    await expect(readByKey(byKey(['K1', 'K2', 'K3'], 2), () => {}, () => false, (x) => x)).rejects.toThrow('EXPORT_COUNT');
  });

  it('fails on a CE that does not page by key, and on a key that does not move on', async () => {
    const old = vi.fn(async () => ({ items: [1], total: 1 }));
    await expect(readByKey(old, () => {}, () => false, (x: number[]) => x)).rejects.toThrow('NO_KEY_PAGING');
    const stuck = vi.fn(async () => ({ items: [{ key: 'A' }], total: 9, next: 'A' }));
    await expect(readByKey(stuck, () => {}, () => false, (x) => x)).rejects.toThrow();
    expect(stuck.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('stops and returns null when cancelled', async () => {
    let stop = false;
    const read = vi.fn(async (after: string | null) => { stop = true; return { items: [{ key: 'A' }], total: 2, next: after === null ? 'A' : null }; });
    expect(await readByKey(read, () => {}, () => stop, (x) => x)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('the summary names the kind of source (M3)', () => {
  it('writes Kind by its name and the value by the name the page gives it', () => {
    const run = checkRun({ status: 'completed', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' } });
    const rows = summaryRows(run, (id) => id);
    expect(rows).toContainEqual(['Option: Kind', 'OpenLDR v1']);
    expect(rows.flat()).not.toContain('openldr-v1');
    expect(rows).toContainEqual(['Option: UTC offset', '+03:00']);
  });
});

// P6: the summary gains one row per laboratory, and a laboratory chosen is named in the file name.
describe('laboratories in the exports (P6)', () => {
  const lab = (code: string | null, read: number) => ({ code, counts: { read, saved: read - 1, held: 1, failed: 0, labels: {} } });

  it('adds one row per laboratory to the summary, after the source rows', () => {
    const run = { ...checkRun({ status: 'completed' }), laboratories: [lab('TDS', 10), lab(null, 3)] };
    const rows = summaryRows(run, (id) => id);
    expect(rows.slice(-2)).toEqual([
      ['Laboratory TDS', 'Read 10; saved 9; held back 1; failed 0'],
      ['Unassigned laboratory', 'Read 3; saved 2; held back 1; failed 0'],
    ]);
  });

  it('adds no laboratory row when the server sends none', () => {
    const rows = summaryRows(checkRun({ status: 'completed' }), (id) => id);
    expect(rows.filter(([item]) => item!.startsWith('Laboratory'))).toEqual([]);
  });

  it('puts the code, reduced to letters and digits, after the kind of file', () => {
    expect(withLaboratory('held-findings-all', 'TDS')).toBe('held-findings-all-TDS');
    expect(withLaboratory('held-requests', 'T/D.S-1')).toBe('held-requests-TDS1');
    expect(withLaboratory('held-requests', '...')).toBe('held-requests');
    expect(withLaboratory('held-requests', null)).toBe('held-requests');
  });
});

describe('the summary of a v1 run', () => {
  const base = { status: 'completed' as const, referenceCopyId: null, counts: { read: 100, saved: 100, held: 8, failed: 0, resources: 0, labels: { unchecked: 92, held_rules: 8 } } };
  it('a v1 run’s summary has no Not compared row, and its reference reads Not applicable', () => {
    const rows = summaryRows(checkRun({ ...base, options: { kind: 'openldr-v1', tz: '+03:00' } }), (id) => id);
    expect(rows.find((r) => r[0] === 'Not compared')).toBeUndefined();
    expect(rows).toContainEqual(['Held by rules', '8']);
    expect(rows.filter((r) => r[1] === 'Not applicable')).toHaveLength(1);
    expect(rows.some((r) => r[1] === 'This site has no reference')).toBe(false);
  });
  it('a run without a kind keeps the Not compared row and its no-reference wording', () => {
    const rows = summaryRows(checkRun({ ...base, options: { tz: '+03:00' } }), (id) => id);
    expect(rows).toContainEqual(['Not compared', '92']);
    expect(rows.some((r) => r[1] === 'This site has no reference')).toBe(true);
  });
});
