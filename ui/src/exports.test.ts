import { readAll } from './exports';

// Layer proven here: how an export reads a long list. Not proven: CE's paging.

describe('reading a list for an export', () => {
  const source = (total: number) => vi.fn(async (offset: number, limit: number) => ({
    items: Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({ n: offset + i, bulky: 'x'.repeat(100) })),
    total,
  }));

  it('reads batches until the total, and keeps only what each batch was turned into', async () => {
    const read = source(450);
    const progress = vi.fn();
    const map = vi.fn((items: Array<{ n: number; bulky: string }>) => items.map((x) => [String(x.n)]));
    const out = await readAll(read, 200, progress, () => false, map);
    expect(read.mock.calls).toEqual([[0, 200], [200, 200], [400, 200]]);
    expect(map).toHaveBeenCalledTimes(3);
    expect(progress.mock.calls).toEqual([[200, 450], [400, 450], [450, 450]]);
    // The batches hold the mapped rows, not the items read.
    expect(out!.flat()).toEqual(Array.from({ length: 450 }, (_, i) => [String(i)]));
    expect(JSON.stringify(out)).not.toContain('xxxx');
  });

  it('turns each batch as it arrives, before the next read', async () => {
    const order: string[] = [];
    const read = vi.fn(async (offset: number) => { order.push(`read ${offset}`); return { items: [offset], total: 2 }; });
    await readAll(read, 1, () => {}, () => false, (items: number[]) => { order.push(`map ${items[0]}`); return items; });
    expect(order).toEqual(['read 0', 'map 0', 'read 1', 'map 1']);
  });

  it('stops at an empty batch and when cancelled', async () => {
    const empty = vi.fn(async () => ({ items: [] as number[], total: 10 }));
    expect(await readAll(empty, 5, () => {}, () => false, (x: number[]) => x)).toEqual([]);
    expect(empty).toHaveBeenCalledTimes(1);
    let stop = false;
    const read = vi.fn(async (offset: number) => { stop = true; return { items: [offset], total: 10 }; });
    expect(await readAll(read, 1, () => {}, () => stop, (x: number[]) => x)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
