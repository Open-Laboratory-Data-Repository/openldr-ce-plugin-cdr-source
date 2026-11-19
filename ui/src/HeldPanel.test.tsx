import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
import { resetLocale } from './i18n';
import type { CheckRun, HeldItem, HeldRow } from './api';
import { checkRun, copyRun, heldRow, setupFake, type FakeCheck } from './testing/fake';
import { chooseOption, findToast, openMenuItems, parseCsv, pressMenu, readOptions, toastTexts, valueOf } from './testing/ui';
import { requestRows } from './exports';
import { ALL_LABS, BIG_EXPORT } from './HeldPanel';

// Layer proven here: the Held back tab's own logic against a fake SDK, in jsdom. Not proven:
// CE's held store, the iframe, layout at phone width, real findings from a real decode.
// Every value below is made up. Selects and the sheet are Radix parts drawn into document.body.

const copies = [copyRun({ id: 'cp1', connectorId: 'ms' }), copyRun({ id: 'cp2', connectorId: 'ref', options: { role: 'reference', requestIdPrefix: 'TZ' } })];
const runs = [checkRun({ status: 'completed' })];

const rows = (n: number, from = 0): HeldRow[] => Array.from({ length: n }, (_, i) => heldRow({ key: `REQ${String(from + i + 1).padStart(4, '0')}` }));

/** A fake held list over `all`, with the filter applied as CE applies it. */
function heldOver(all: HeldRow[]) {
  return vi.fn(async (input: Parameters<FakeCheck['held']>[0]) => {
    const kept = all.filter((r) => (input.reason ? r.reason === input.reason : true) && (input.label ? r.label === input.label : true));
    return { rows: kept.slice(input.offset, input.offset + input.limit), total: kept.length };
  });
}

/** CE's held items read by key (design 11.2): rows in key order after `after`, with the last key
 *  of the page as `next`, or null on the last page. `total` may be set to differ from the rows. */
function byKeyOver(all: Array<HeldRow | HeldItem>, total?: number) {
  return vi.fn(async (input: Parameters<NonNullable<FakeCheck['heldItems']>>[0] & { after?: string | null }) => {
    const kept = all.filter((r) => (input.reason ? r.reason === input.reason : true) && (input.label ? r.label === input.label : true)
      && (input.laboratory === undefined ? true : r.laboratory === input.laboratory))
      .map((r) => ({ findings: [], check: null, ...r }) as HeldItem).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const rest = kept.filter((r) => input.after === null || input.after === undefined || r.key > input.after);
    const items = rest.slice(0, input.limit);
    return { items, total: total ?? kept.length, next: rest.length > input.limit ? items[items.length - 1]!.key : null };
  });
}

const item = (over: Partial<HeldItem> = {}): HeldItem => ({
  ...heldRow({ key: 'REQ0001', label: 'held_both' }),
  findings: [
    { class: 'specimen_missing', severity: 'error', message: 'No specimen is recorded for an ordered test.', details: {} },
    { class: 'dates_out_of_order', severity: 'warn', message: 'Dates are out of order.', panel_code: 'FBC', details: { registered: '03/04/2019 08:15', analysed: '2019-03-03T10:00' } },
    { class: 'new_rule', severity: 'grave', message: 'Made up.', details: { count: 2, ok: false, list: ['a', 'b'] } },
  ],
  check: {
    status: 'failed',
    fields: [
      { field: 'collected_at', status: 'match', source: '04/03/2019 07:00', v1: '2019-03-04T07:00:00.000Z' },
      { field: 'panel_code', status: 'mismatch', source: 'FBC', v1: 'FBCD', reason: 'codes differ' },
      { field: 'zz_field', status: 'brand_new', source: null, v1: 'Ward nine' },
    ],
    results: {
      total: 3, match: 1, mismatch: 0, only_source: 1, only_v1: 1,
      rows: [
        { panel_code: 'FBC', param_code: 'WBC', status: 'only_v1', fields: [{ field: 'result', status: 'only_v1', source: null, v1: '6.4' }] },
        { panel_code: 'FBC', param_code: 'HGB', status: 'only_source', fields: [{ field: 'observation_desc', status: 'match', source: 'Made up hgb', v1: 'Made up hgb' }, { field: 'result', status: 'only_source', source: 12.1, v1: null }] },
      ],
    },
  },
  ...over,
});

const pane = () => within(screen.getByTestId('held-panel'));
const byId = (id: string) => screen.getByTestId(id);
const choose = (id: string, value: string) => chooseOption(byId(id), value);
const keysShown = () => within(byId('held-table')).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-key'));

async function openHeld(check: Partial<FakeCheck> = {}, files?: { download: (input: { filename: string; mime: string; text: string }) => Promise<void> }) {
  setupFake({ copies, check: { list: async () => runs, status: async () => runs[0]!, ...check }, files });
  render(<App pollMs={5} />);
  await screen.findByTestId('copy-panel');
  fireEvent.click(screen.getByTestId('tab-held'));
  await screen.findByTestId('held-panel');
}

beforeEach(() => resetLocale());

describe('the Held back tab', () => {
  it('shows 25 rows a page and pages through them', async () => {
    const held = heldOver(rows(60));
    await openHeld({ held });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', offset: 0, limit: 25 });
    expect(byId('held-range').textContent).toBe('1 to 25 of 60');
    expect((byId('held-prev') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(byId('held-next'));
    await waitFor(() => expect(keysShown()[0]).toBe('REQ0026'));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', offset: 25, limit: 25 });
    fireEvent.click(byId('held-next'));
    await waitFor(() => expect(byId('held-range').textContent).toBe('51 to 60 of 60'));
    expect(keysShown()).toHaveLength(10);
    expect((byId('held-next') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(byId('held-prev'));
    await waitFor(() => expect(byId('held-range').textContent).toBe('26 to 50 of 60'));
  });

  it('draws request, why and when, with plain names for why', async () => {
    const all = [
      heldRow({ key: 'A1', label: 'held_rules' }),
      heldRow({ key: 'A2', label: 'held_check' }),
      heldRow({ key: 'A3', label: 'held_both' }),
      heldRow({ key: 'A4', reason: 'error', label: null, error: 'NO_REGISTRATION' }),
      heldRow({ key: 'A5', label: 'brand_new' }),
      heldRow({ key: 'A6', label: null }),
    ];
    await openHeld({ held: heldOver(all) });
    await waitFor(() => expect(keysShown()).toHaveLength(6));
    expect(within(byId('held-table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Request', 'Why', 'When']);
    const why = (key: string) => byId(`held-row-${key}`).querySelectorAll('td')[1]!.textContent;
    expect(why('A1')).toBe('Held by rules');
    expect(why('A2')).toBe('Held by check');
    expect(why('A3')).toBe('Held by rules and check');
    expect(why('A4')).toBe('Error: NO_REGISTRATION');
    expect(why('A5')).toBe('brand_new');
    expect(why('A6')).toBe('Held back');
    expect(byId('held-row-A1').textContent).toContain(new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date('2026-11-16T08:10:00.000Z')));
  });

  it('filters by why and goes back to the first page', async () => {
    const all = [...rows(30), heldRow({ key: 'C1', label: 'held_rules' }), heldRow({ key: 'E1', reason: 'error', label: null, error: 'NO_GROUP' })];
    const held = heldOver(all);
    await openHeld({ held });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    expect(readOptions(byId('held-filter')).map(([, text]) => text))
      .toEqual(['All', 'Held by rules', 'Held by check', 'Held by rules and check', 'Error']);
    fireEvent.click(byId('held-next'));
    await waitFor(() => expect(byId('held-range').textContent).toBe('26 to 32 of 32'));
    choose('held-filter', 'held_rules');
    await waitFor(() => expect(keysShown()).toEqual(['C1']));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', label: 'held_rules', offset: 0, limit: 25 });
    choose('held-filter', 'error');
    await waitFor(() => expect(keysShown()).toEqual(['E1']));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', reason: 'error', offset: 0, limit: 25 });
    choose('held-filter', 'held_check');
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', label: 'held_check', offset: 0, limit: 25 });
  });

  it('draws the empty state, not an empty table, when nothing is held', async () => {
    await openHeld({ held: heldOver([]) });
    expect((await pane().findByTestId('held-empty')).textContent).toMatch(/Nothing is held back/);
    expect(pane().queryByTestId('held-table')).toBeNull();
    expect(pane().queryByTestId('held-next')).toBeNull();
  });

  it('says a check must run first when no copy has a check run', async () => {
    await openHeld({ list: async () => [] });
    expect((await pane().findByTestId('held-none')).textContent).toMatch(/Processing tab/);
  });

  it('opens a row in a panel with the findings, both sides of the check and the results', async () => {
    const heldItem = vi.fn(async () => item());
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001', label: 'held_both' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    const detail = await screen.findByTestId('held-detail');
    expect(heldItem).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001' });
    expect(detail.getAttribute('role')).toBe('dialog');
    expect(await within(detail).findByText('REQ0001')).toBeTruthy();
    expect(within(detail).getByTestId('held-detail-why').textContent).toBe('Held by rules and check');

    const findings = within(byId('held-findings')).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    // The rule code sits small under the message, which already says it in words.
    expect(findings).toEqual([
      ['Error', 'No specimen is recorded for an ordered test.specimen_missing', ''],
      ['Warning', 'Dates are out of order.dates_out_of_order', 'Test panel: FBCregistered: 03/04/2019 08:15analysed: 2019-03-03T10:00'],
      ['grave', 'Made up.new_rule', 'count: 2ok: falselist: a, b'],
    ]);
    expect(within(byId('held-findings')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Severity', 'Message', 'Values']);
    expect(byId('held-findings').querySelector('[data-part="code"]')!.textContent).toBe('specimen_missing');

    expect(byId('held-check-status').textContent).toBe('Failed');
    const fieldTable = byId('held-check-fields');
    expect(within(fieldTable).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Field', 'Source', 'Reference', 'Status', 'Reason']);
    const fields = within(fieldTable).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    // Differences first, in their own order; fields get plain names; an unknown one keeps its code.
    expect(fields).toEqual([
      ['Test panel', 'FBC', 'FBCD', 'Different', 'codes differ'],
      ['zz_field', '(none)', 'Ward nine', 'brand_new', ''],
      ['Time collected', '04/03/2019 07:00', '2019-03-04T07:00:00.000Z', 'Same', ''],
    ]);

    expect(byId('held-results-summary').textContent).toBe('Results: 3. Same: 1. Different: 0. Only in source: 1. Only in reference: 1.');
    const results = within(byId('held-results')).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(results).toEqual([
      ['FBC / WBC', 'Result', '(none)', '6.4', 'Only in reference', ''],
      ['FBC / HGB', 'Result', '12.1', '(none)', 'Only in source', ''],
      ['FBC / HGB', 'Test name', 'Made up hgb', 'Made up hgb', 'Same', ''],
    ]);
    // The data names the two sides by system. The page never shows those names.
    expect(detail.textContent).not.toMatch(/disa|v1|only_source|only_v1/i);
  });

  it('closes on the close button and on Escape, and gives focus back to the row', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() });
    const opener = await pane().findByTestId('held-open-REQ0001');
    fireEvent.click(opener);
    await screen.findByTestId('held-detail');
    expect(byId('held-main').hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(byId('held-detail-close'));
    fireEvent.click(byId('held-detail-close'));
    expect(screen.queryByTestId('held-detail')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(byId('held-open-REQ0001')));

    fireEvent.click(byId('held-open-REQ0001'));
    await screen.findByTestId('held-detail');
    fireEvent.keyDown(byId('held-detail'), { key: 'Escape' });
    expect(screen.queryByTestId('held-detail')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(byId('held-open-REQ0001')));
  });

  it('draws an error row with no findings and no check, and a row with both null, without a crash', async () => {
    const all = [heldRow({ key: 'E1', reason: 'error', label: null, error: 'NO_LAB_REQUESTS' }), heldRow({ key: 'N1', label: null })];
    const heldItem = vi.fn(async ({ key }: { key: string }) => (key === 'E1'
      ? { ...all[0]!, findings: [], check: null }
      : { ...all[1]!, findings: null, check: null }));
    await openHeld({ held: heldOver(all), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-E1'));
    await screen.findByTestId('held-detail');
    expect((await screen.findByTestId('held-error')).textContent).toContain('NO_LAB_REQUESTS');
    expect(byId('held-findings-none').textContent).toMatch(/No findings/);
    expect(byId('held-check-none').textContent).toMatch(/not compared/);
    fireEvent.click(byId('held-detail-close'));

    fireEvent.click(byId('held-open-N1'));
    await screen.findByTestId('held-detail');
    expect(await screen.findByTestId('held-findings-none')).toBeTruthy();
    expect(screen.queryByTestId('held-error')).toBeNull();
  });

  it('draws parts of another shape without a crash', async () => {
    const heldItem = vi.fn(async () => ({
      ...heldRow({ key: 'W1' }),
      findings: { not: 'a list' },
      check: { status: 'failed', fields: [null, 5, { field: 'ward' }], results: { rows: 'x' } },
    }));
    await openHeld({ held: heldOver([heldRow({ key: 'W1' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-W1'));
    expect(await screen.findByTestId('held-findings-none')).toBeTruthy();
    const fields = within(byId('held-check-fields')).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(fields).toEqual([['', '(none)', '(none)', '', ''], ['', '(none)', '(none)', '', ''], ['Ward', '(none)', '(none)', '', '']]);
    expect(byId('held-results-none')).toBeTruthy();
    expect(screen.queryByTestId('held-results-summary')).toBeNull();
  });

  it('says not compared when the request had no reference twin, and gone when the row left the store', async () => {
    const heldItem = vi.fn(async ({ key }: { key: string }) => (key === 'U1' ? { ...heldRow({ key: 'U1', label: 'held_rules' }), findings: [], check: { status: 'unchecked' } } : null));
    await openHeld({ held: heldOver([heldRow({ key: 'U1' }), heldRow({ key: 'G1' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-U1'));
    expect((await screen.findByTestId('held-check-status')).textContent).toBe('Not compared');
    expect(screen.queryByTestId('held-check-fields')).toBeNull();
    fireEvent.click(byId('held-detail-close'));
    fireEvent.click(byId('held-open-G1'));
    expect((await screen.findByTestId('held-gone')).textContent).toMatch(/no longer held back/);
  });

  it('writes no value to the console and puts none in a label or title', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() });
      fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
      await screen.findByTestId('held-findings');
      for (const s of spies) expect(s).not.toHaveBeenCalled();
      const labelled = [...document.querySelectorAll('[aria-label],[title]')].map((e) => `${e.getAttribute('aria-label') ?? ''}${e.getAttribute('title') ?? ''}`).join('\n');
      for (const value of ['REQ0001', 'FBCD', 'Ward nine', '6.4', '03/04/2019']) expect(labelled).not.toContain(value);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});

describe('the Held back tab after review', () => {
  const lines = (cell: Element) => [...cell.querySelectorAll('[data-part="line"]')].map((l) => l.textContent);

  it('reads the runs again when the tab comes back to the front', async () => {
    const list: CheckRun[] = [];
    await openHeld({ list: async () => list, held: heldOver(rows(3)) });
    expect(await pane().findByTestId('held-none')).toBeTruthy();
    list.push(checkRun({ status: 'completed' }));
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-held'));
    await waitFor(() => expect(keysShown()).toHaveLength(3));
  });

  it('goes to the last page when the page shown is now past the end', async () => {
    const all = rows(60);
    const held = heldOver(all);
    await openHeld({ held });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    fireEvent.click(byId('held-next'));
    await waitFor(() => expect(keysShown()[0]).toBe('REQ0026'));
    // A Start again saved most of them.
    all.splice(10);
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-held'));
    await waitFor(() => expect(byId('held-range').textContent).toBe('1 to 10 of 10'));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', offset: 0, limit: 25 });
    expect(pane().queryByTestId('held-empty')).toBeNull();
  });

  it('reads the list again while the check is live, without leaving the tab', async () => {
    const all = rows(2);
    await openHeld({ list: async () => [checkRun({ status: 'running' })], status: async () => checkRun({ status: 'running' }), held: heldOver(all) });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    all.push(...rows(3, 2));
    await waitFor(() => expect(keysShown()).toHaveLength(5));
  });

  it('draws nested values as plain lines, the dates pairs as plain sentences, and never JSON', async () => {
    const heldItem = async () => item({
      findings: [
        {
          class: 'dates_out_of_order', severity: 'warn', message: '2 pair(s) of dates are out of order.',
          details: { pairs: [
            { earlier: 'registered', earlier_value: '03/04/2019 08:15', later: 'analysed', later_value: '2019-03-03T10:00:00', test_code: 'FBC' },
            { earlier: 'specimen', earlier_value: '03/04/2019 07:00', later: 'received', later_value: '03/03/2019 09:00' },
          ] },
        },
        { class: 'x', severity: 'info', message: 'Mixed.', details: { codes: ['A', 'B', 3], where: { panel: 'FBC', n: 2, inner: { a: true } }, rows: [{ a: 1, b: 'two' }], none: null } },
      ],
    });
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    const valueCells = [...byId('held-findings').querySelectorAll('tbody tr')].map((r) => r.querySelectorAll('td')[2]!);
    // The dates are shown as the page shows other dates (final wave, M12).
    const at = (y: number, m: number, d: number, h: number, mi: number) =>
      new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d, h, mi)));
    expect(lines(valueCells[0]!)).toEqual([
      `registered ${at(2019, 3, 4, 8, 15)}, then analysed ${at(2019, 3, 3, 10, 0)} (FBC)`,
      `specimen ${at(2019, 3, 4, 7, 0)}, then received ${at(2019, 3, 3, 9, 0)}`,
    ]);
    expect(lines(valueCells[1]!)).toEqual(['codes: A, B, 3', 'where: panel: FBC · n: 2 · inner: a: true', 'a: 1 · b: two', 'none: (none)']);
    for (const c of valueCells) expect(c.textContent).not.toMatch(/[{}[\]"]/);
  });

  it('names the date steps in French', async () => {
    resetLocale();
    setupFake({ copies, locale: 'fr', check: { list: async () => runs, held: heldOver([heldRow({ key: 'R1' })]), heldItem: async () => item({
      findings: [{ class: 'dates_out_of_order', severity: 'warn', message: 'm', details: { pairs: [{ earlier: 'registered', earlier_value: 'a', later: 'analysed', later_value: 'b' }] } }],
    }) } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-held'));
    fireEvent.click(await screen.findByTestId('held-open-R1'));
    await screen.findByTestId('held-findings');
    expect(lines(byId('held-findings').querySelectorAll('tbody td')[2]!)).toEqual(['enregistrement a, puis analyse b']);
  });

  it('marks the panel tables to stack on a phone, each cell with its column name', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-results');
    for (const id of ['held-findings', 'held-check-fields', 'held-results']) {
      const table = byId(id);
      expect(table.hasAttribute('data-stack')).toBe(true);
      const heads = [...table.querySelectorAll('th')].map((h) => h.textContent);
      for (const row of table.querySelectorAll('tbody tr')) {
        expect([...row.querySelectorAll('td')].map((c) => c.getAttribute('data-label'))).toEqual(heads);
      }
    }
  });

  it('shows only the differences when asked, in the check and in the results', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-results');
    const count = (id: string) => byId(id).querySelectorAll('tbody tr').length;
    for (const [box, table, all, diff] of [['held-check-diff', 'held-check-fields', 3, 2], ['held-results-diff', 'held-results', 3, 2]] as const) {
      const input = byId(box);
      expect(input.getAttribute('aria-checked')).toBe('false');
      expect(input.closest('label')!.textContent).toBe('Only differences');
      expect(count(table)).toBe(all);
      fireEvent.click(input);
      expect(count(table)).toBe(diff);
      expect([...byId(table).querySelectorAll('tbody tr')].every((r) => r.getAttribute('data-status') !== 'match')).toBe(true);
    }
  });
});

describe('the Held back tab: fixes of P3', () => {
  const lines = (cell: Element) => [...cell.querySelectorAll('[data-part="line"]')].map((l) => l.textContent);
  const valueCells = () => [...byId('held-findings').querySelectorAll('tbody tr')].map((r) => r.querySelectorAll('td')[2]!);

  it('goes back to the first page when the total drops to zero', async () => {
    const all = rows(30);
    const held = heldOver(all);
    await openHeld({ held });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    fireEvent.click(byId('held-next'));
    await waitFor(() => expect(keysShown()[0]).toBe('REQ0026'));
    all.splice(0);
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-held'));
    expect((await pane().findByTestId('held-empty')).textContent).toMatch(/Nothing is held back/);
    await waitFor(() => expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', offset: 0, limit: 25 }));
  });

  it('shows what CE answered when its total and its rows do not agree, not the old page', async () => {
    // A CE that counts 30 but has no row past the first 25.
    const held = vi.fn(async (input: Parameters<FakeCheck['held']>[0]) => ({ rows: input.offset === 0 ? rows(25) : [], total: 30 }));
    await openHeld({ held });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    fireEvent.click(byId('held-next'));
    expect(await pane().findByTestId('held-empty')).toBeTruthy();
    expect(pane().queryByTestId('held-table')).toBeNull();
    expect(pane().queryByTestId('held-list-loading')).toBeNull();
  });

  it('draws details that are a plain list, names known keys and leaves out empty ones', async () => {
    const heldItem = async () => item({
      findings: [
        { class: 'a', severity: 'warn', message: 'List.', details: ['A', 'B', 3] },
        { class: 'b', severity: 'warn', message: 'Where.', panel_code: 'FBC', panel_index: 2, observation_code: 'WBC', details: { ward: 'W9', empty: [], none: {} } },
      ],
    });
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    const cells = valueCells();
    expect(lines(cells[0]!)).toEqual(['A, B, 3']);
    expect(lines(cells[1]!)).toEqual(['Test panel: FBC', 'Panel number: 2', 'Test code: WBC', 'Ward: W9']);
  });

  it('shows an empty source or reference value as (none), so its line still shows on a phone', async () => {
    const heldItem = async () => item({
      check: { status: 'failed', fields: [{ field: 'ward', status: 'mismatch', source: '', v1: 'Ward nine' }] },
    });
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-check-fields');
    const cells = [...byId('held-check-fields').querySelectorAll('tbody td')].map((c) => c.textContent);
    expect(cells.slice(0, 3)).toEqual(['Ward', '(none)', 'Ward nine']);
  });

  it('pages a long list of findings in its sheet', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ class: `r${i}`, severity: 'info', message: `m${i}`, details: {} }));
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item({ findings: many }) });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    expect(byId('held-findings').querySelectorAll('tbody tr')).toHaveLength(25);
    const next = within(byId('held-detail')).getAllByRole('button', { name: 'Next page' })[0]!;
    await act(async () => { fireEvent.click(next); });
    expect(byId('held-findings').querySelectorAll('tbody tr')).toHaveLength(5);
  });
});

describe('the Held back tab: the menu and the exports (fix round 1)', () => {
  const saver = () => vi.fn(async (_input: { filename: string; mime: string; text: string }) => {});
  const pageMenu = () => pressMenu(byId('page-actions'));
  const pick = (id: string) => { pageMenu(); fireEvent.click(byId(id)); };
  const itemsOf = (key: string, n = 1): HeldItem[] => Array.from({ length: n }, (_, i) => item({ ...heldRow({ key: `${key}${i}` }) }));

  it('offers Refresh, then the exports only on a CE that can save files', async () => {
    await openHeld({ held: heldOver(rows(3)) });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    pageMenu();
    expect(openMenuItems()).toEqual(['held-refresh']);
  });

  it('offers the page export, and the list and full findings exports only with heldItems', async () => {
    await openHeld({ held: heldOver(rows(3)) }, { download: saver() });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    pageMenu();
    // The list export reads by key, which needs heldItems (final wave, design 11.2).
    expect(openMenuItems()).toEqual(['held-refresh', 'held-export-page']);
    expect(screen.getByRole('menu').querySelectorAll('[role="separator"]')).toHaveLength(1);
  });

  it('offers Export all findings under Export findings of this page when CE has heldItems', async () => {
    await openHeld({ held: heldOver(rows(3)), heldItems: async () => ({ items: [], total: 0 }) }, { download: saver() });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    pageMenu();
    expect(openMenuItems()).toEqual(['held-refresh', 'held-export-list', 'held-export-page', 'held-export-all']);
  });

  it('puts the filters on one toolbar with the count at the right, and the pagination under the table', async () => {
    await openHeld({ held: heldOver(rows(60)) });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    const bar = byId('held-toolbar');
    expect(bar.contains(byId('held-copy'))).toBe(true);
    expect(bar.contains(byId('held-filter'))).toBe(true);
    expect(byId('held-count').textContent).toBe('60 held');
    const table = byId('held-table');
    expect(table.compareDocumentPosition(byId('held-range')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('exports every held request under the filter, 100 at a time, with a guarded formula cell', async () => {
    const all = [...rows(249), heldRow({ key: '=EVIL()', reason: 'error', label: null, error: 'NO_GROUP' })];
    const held = heldOver(all);
    const heldItems = byKeyOver(all);
    const download = saver();
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    try {
      await openHeld({ held, heldItems }, { download });
      await waitFor(() => expect(keysShown()).toHaveLength(25));
      pick('held-export-list');
      await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
      // Read by key, 100 at a time (final wave, design 11.2).
      expect(heldItems.mock.calls.map(([i]) => [i.after, i.limit])).toEqual([[null, 100], ['REQ0099', 100], ['REQ0199', 100]]);
      const input = download.mock.calls[0]![0];
      expect(input.filename).toMatch(/^held-requests-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(input.mime).toBe('text/csv');
      const lines = parseCsv(input.text);
      expect(lines[0]).toEqual(['Request', 'Laboratory', 'Why', 'Error code', 'Held at']);
      expect(lines).toHaveLength(251);
      // In key order: the made-up formula key sorts first.
      expect(lines[1]).toEqual(["'=EVIL()", '', 'Error: NO_GROUP', 'NO_GROUP', '2026-11-16T08:10:00.000Z']);
      expect(lines[2]).toEqual(['REQ0001', '', 'Held by check', '', '2026-11-16T08:10:00.000Z']);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('shows how far the list export has read, and Cancel stops it and saves nothing', async () => {
    const all = rows(250);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const base = byKeyOver(all);
    const heldItems = vi.fn(async (input: Parameters<typeof base>[0]) => {
      if (input.after) await gate;
      return base(input);
    });
    const download = saver();
    await openHeld({ held: heldOver(all), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    pick('held-export-list');
    expect((await screen.findByTestId('held-export-progress')).textContent).toBe('Reading 100 of 250');
    pageMenu();
    expect(openMenuItems()).toEqual(['held-refresh', 'held-export-cancel']);
    fireEvent.click(byId('held-export-cancel'));
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 10)); });
    expect(download).not.toHaveBeenCalled();
    expect(screen.queryByTestId('held-export-progress')).toBeNull();
  });

  it('exports the findings of the requests on this page: findings, and the checks that differ', async () => {
    const download = saver();
    const heldItem = vi.fn(async ({ key }: { key: string }) => item({ ...heldRow({ key }) }));
    await openHeld({ held: heldOver(rows(2)), heldItem }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    pick('held-export-page');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(heldItem.mock.calls.map(([i]) => i.key)).toEqual(['REQ0001', 'REQ0002']);
    const input = download.mock.calls[0]![0];
    expect(input.filename).toMatch(/^held-findings-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = parseCsv(input.text);
    expect(lines[0]).toEqual(['Request', 'Kind', 'Severity or status', 'Rule or field', 'Message or reason', 'Source value', 'Reference value']);
    const first = lines.slice(1).filter((l) => l[0] === 'REQ0001');
    expect(first).toEqual([
      ['REQ0001', 'finding', 'Error', 'specimen_missing', 'No specimen is recorded for an ordered test.', '', ''],
      ['REQ0001', 'finding', 'Warning', 'dates_out_of_order', 'Dates are out of order.', 'Test panel: FBC; registered: 03/04/2019 08:15; analysed: 2019-03-03T10:00', ''],
      ['REQ0001', 'finding', 'grave', 'new_rule', 'Made up.', 'count: 2; ok: false; list: a, b', ''],
      ['REQ0001', 'field', 'Different', 'Test panel', 'codes differ', 'FBC', 'FBCD'],
      ['REQ0001', 'field', 'brand_new', 'zz_field', '', '(none)', 'Ward nine'],
      ['REQ0001', 'result', 'Only in reference', 'FBC / WBC / Result', '', '(none)', '6.4'],
      ['REQ0001', 'result', 'Only in source', 'FBC / HGB / Result', '', '12.1', '(none)'],
    ]);
  });

  it('exports all findings in batches of 200 until the total, with the same rows as the page export', async () => {
    const download = saver();
    const everything = itemsOf('R', 450);
    const heldItems = byKeyOver(everything);
    await openHeld({ held: heldOver(rows(450)), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    pick('held-export-all');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(heldItems.mock.calls.map(([i]) => i.limit)).toEqual([200, 200, 200]);
    expect(heldItems.mock.calls[0]![0].after).toBeNull();
    const input = download.mock.calls[0]![0];
    expect(input.filename).toMatch(/^held-findings-all-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = parseCsv(input.text).slice(1);
    // The same rows as "Export findings of this page" gives for the same requests.
    const inKeyOrder = [...everything].sort((a, b) => (a.key < b.key ? -1 : 1));
    expect(lines).toEqual(inKeyOrder.flatMap((i) => requestRows(i, true)).map((r) => r.map((c) => (/^[=+\-@\t\r]/.test(c) ? `'${c}` : c))));
  });

  it('sends the filter with the full findings export', async () => {
    const download = saver();
    const heldItems = vi.fn(async () => ({ items: itemsOf('E', 1), total: 1, next: null }));
    await openHeld({ held: heldOver([heldRow({ key: 'E1', reason: 'error', label: null, error: 'X' })]), heldItems }, { download });
    choose('held-filter', 'error');
    await waitFor(() => expect(keysShown()).toEqual(['E1']));
    pick('held-export-all');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(heldItems).toHaveBeenCalledWith({ copyId: 'cp1', reason: 'error', offset: 0, limit: 200, after: null });
  });

  it('Cancel stops the full findings export and saves nothing', async () => {
    const download = saver();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const everything = itemsOf('R', 450);
    const base = byKeyOver(everything);
    const heldItems = vi.fn(async (input: Parameters<typeof base>[0]) => {
      if (input.after) await gate;
      return base(input);
    });
    await openHeld({ held: heldOver(rows(450)), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    pick('held-export-all');
    expect((await screen.findByTestId('held-export-progress')).textContent).toBe('Reading 200 of 450');
    pick('held-export-cancel');
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 10)); });
    expect(heldItems).toHaveBeenCalledTimes(2);
    expect(download).not.toHaveBeenCalled();
  });

  it(`asks first when the full findings export would read more than ${BIG_EXPORT.toLocaleString('en')} requests`, async () => {
    const download = saver();
    const big = BIG_EXPORT + 1;
    const heldItems = vi.fn(async () => ({ items: [] as HeldItem[], total: big }));
    const held = vi.fn(async () => ({ rows: rows(25), total: big }));
    await openHeld({ held, heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    pick('held-export-all');
    const ask = await screen.findByTestId('held-export-big');
    expect(ask.textContent).toContain('50,001');
    expect(ask.textContent).toMatch(/memory/);
    expect(heldItems).not.toHaveBeenCalled();
    fireEvent.click(byId('held-export-big-no'));
    expect(screen.queryByTestId('held-export-big')).toBeNull();
    expect(heldItems).not.toHaveBeenCalled();
    pick('held-export-all');
    fireEvent.click(await screen.findByTestId('held-export-big-yes'));
    await waitFor(() => expect(heldItems).toHaveBeenCalledTimes(1));
  });

  it('exports one request, every row of it, from the sheet', async () => {
    const download = saver();
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() }, { download });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-export'));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const input = download.mock.calls[0]![0];
    expect(input.filename).toMatch(/^held-request-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = parseCsv(input.text);
    // Matches included this time.
    expect(lines.slice(1).filter((l) => l[2] === 'Same').map((l) => l[3])).toEqual(['Time collected', 'FBC / HGB / Test name']);
    expect(lines).toHaveLength(1 + 3 + 3 + 3);
  });

  it('has no export in the sheet on a CE that cannot save files', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    expect(screen.queryByTestId('held-detail-actions')).toBeNull();
  });

  it('after Cancel and a new export, the cancelled one saves nothing: one run, one file', async () => {
    const download = saver();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let firstRun = true;
    const base = byKeyOver(rows(150));
    const heldItems = vi.fn(async (input: Parameters<typeof base>[0]) => {
      // The first export's second batch waits; the second export reads straight through.
      if (input.after && firstRun) { firstRun = false; await gate; }
      return base(input);
    });
    await openHeld({ held: heldOver(rows(150)), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    pick('held-export-list');
    expect((await screen.findByTestId('held-export-progress')).textContent).toBe('Reading 100 of 150');
    pick('held-export-cancel');
    pick('held-export-list');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    // The first run now finishes its read. It must not save a second file.
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(download).toHaveBeenCalledTimes(1);
    expect(parseCsv(download.mock.calls[0]![0].text)).toHaveLength(151);
    expect(screen.queryByTestId('held-export-progress')).toBeNull();
  });
});


// P6: CE counts each laboratory and keeps a held request's laboratory code. The held list can
// then be filtered by laboratory, and the exports follow the filters on screen.
describe('the Held back tab: laboratories (P6)', () => {
  const saver = () => vi.fn(async (_input: { filename: string; mime: string; text: string }) => {});
  const labCounts = { read: 1, saved: 0, held: 1, failed: 0, labels: {} };
  const withLabs = (codes: Array<string | null>): CheckRun => ({ ...checkRun({ status: 'completed' }), laboratories: codes.map((code) => ({ code, counts: labCounts })) });
  const labRows = [heldRow({ key: 'A1', laboratory: 'TDS' }), heldRow({ key: 'B1', laboratory: 'MBY' }), heldRow({ key: 'C1', laboratory: null })];
  /** The fake held list, with the laboratory filter applied as CE applies it. */
  const heldByLab = (all: HeldRow[]) => vi.fn(async (input: Parameters<FakeCheck['held']>[0]) => {
    const kept = all.filter((r) => (input.laboratory === undefined ? true : r.laboratory === input.laboratory));
    return { rows: kept.slice(input.offset, input.offset + input.limit), total: kept.length };
  });
  const pick = (id: string) => { pressMenu(byId('page-actions')); fireEvent.click(byId(id)); };

  it('draws no laboratory filter and no column on a server that sends no laboratories', async () => {
    await openHeld({ held: heldOver(rows(2)) });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    expect(screen.queryByTestId('held-lab')).toBeNull();
    expect(within(byId('held-table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Request', 'Why', 'When']);
  });

  it('lists the laboratory codes of the source’s last check, beside the other filters', async () => {
    const run = withLabs(['TDS', 'MBY', null]);
    await openHeld({ list: async () => [run], status: async () => run, held: heldByLab(labRows) });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    expect(byId('held-toolbar').contains(byId('held-lab'))).toBe(true);
    expect(readOptions(byId('held-lab'))).toEqual([[ALL_LABS, 'All laboratories'], ['TDS', 'TDS'], ['MBY', 'MBY']]);
    expect(byId('held-lab').getAttribute('aria-label')).toBe('Laboratory');
  });

  it('shows each row’s laboratory code as a column', async () => {
    const run = withLabs(['TDS', 'MBY']);
    await openHeld({ list: async () => [run], status: async () => run, held: heldByLab(labRows) });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    expect(within(byId('held-table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Request', 'Laboratory', 'Why', 'When']);
    expect(['A1', 'B1', 'C1'].map((k) => byId(`held-lab-${k}`).textContent)).toEqual(['TDS', 'MBY', '']);
  });

  // demo.4 item 10: the Held back list could not show one kind of problem. A Finding filter lists the
  // codes this check found, each with its count, and sends the one picked.
  it('filters by a finding code picked from the codes found, with their counts', async () => {
    const rows = [heldRow({ key: 'A1' }), heldRow({ key: 'B1' })];
    const held = vi.fn(async (input: Parameters<FakeCheck['held']>[0]) => {
      const kept = input.finding === 'specimen_missing' ? rows.slice(0, 1) : rows;
      return { rows: kept, total: kept.length };
    });
    const heldCodes = vi.fn(async () => [{ code: 'specimen_missing', count: 2385 }, { code: 'record_has_no_observations', count: 3322 }]);
    await openHeld({ held, heldCodes });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    expect(heldCodes).toHaveBeenCalledWith({ copyId: 'cp1' });
    expect(readOptions(byId('held-finding'))).toEqual([['*', 'All findings'], ['specimen_missing', 'specimen_missing (2,385)'], ['record_has_no_observations', 'record_has_no_observations (3,322)']]);
    choose('held-finding', 'specimen_missing');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', finding: 'specimen_missing', offset: 0, limit: 25 });
  });

  it('draws no Finding filter on a CE that gives no codes', async () => {
    await openHeld({ held: async () => ({ rows: [heldRow({ key: 'A1' })], total: 1 }) });
    await waitFor(() => expect(keysShown()).toHaveLength(1));
    expect(screen.queryByTestId('held-finding')).toBeNull();
  });

  it('sends the laboratory chosen to held, and goes back to the first page', async () => {
    const run = withLabs(['TDS', 'MBY']);
    const held = heldByLab(labRows);
    await openHeld({ list: async () => [run], status: async () => run, held });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    choose('held-lab', 'TDS');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    expect(held).toHaveBeenLastCalledWith({ copyId: 'cp1', laboratory: 'TDS', offset: 0, limit: 25 });
    choose('held-lab', ALL_LABS);
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    expect(held.mock.calls[held.mock.calls.length - 1]![0]).not.toHaveProperty('laboratory');
  });

  it('exports the list under the laboratory chosen, and names the code in the file name', async () => {
    const run = withLabs(['T/D.S', 'MBY']);
    const all = [heldRow({ key: 'A1', laboratory: 'T/D.S' }), heldRow({ key: 'B1', laboratory: 'MBY' })];
    const held = heldByLab(all);
    const heldItems = byKeyOver(all);
    const download = saver();
    await openHeld({ list: async () => [run], status: async () => run, held, heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    choose('held-lab', 'T/D.S');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    pick('held-export-list');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(heldItems.mock.calls.map(([i]) => i.laboratory)).toEqual(['T/D.S']);
    const input = download.mock.calls[0]![0];
    expect(input.filename).toMatch(/^held-requests-TDS-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(parseCsv(input.text).slice(1).map((l) => l[0])).toEqual(['A1']);
  });

  it('sends the laboratory with the full findings export, and names it in the file name', async () => {
    const run = withLabs(['TDS']);
    const download = saver();
    const heldItems = vi.fn(async () => ({ items: [item({ ...heldRow({ key: 'A1', laboratory: 'TDS' }) })], total: 1, next: null }));
    await openHeld({ list: async () => [run], status: async () => run, held: heldByLab(labRows), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    choose('held-lab', 'TDS');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    pick('held-export-all');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(heldItems).toHaveBeenCalledWith({ copyId: 'cp1', laboratory: 'TDS', offset: 0, limit: 200, after: null });
    expect(download.mock.calls[0]![0].filename).toMatch(/^held-findings-all-TDS-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('names no laboratory in the file name when none is chosen, or when its code has no letter or digit', async () => {
    const run = withLabs(['...', 'TDS']);
    const download = saver();
    const all = [heldRow({ key: 'A1', laboratory: '...' })];
    await openHeld({ list: async () => [run], status: async () => run, held: heldByLab(all) }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(1));
    pick('held-export-page');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(download.mock.calls[0]![0].filename).toMatch(/^held-findings-\d{4}-\d{2}-\d{2}\.csv$/);
    choose('held-lab', '...');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    pick('held-export-page');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2));
    expect(download.mock.calls[1]![0].filename).toMatch(/^held-findings-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('goes back to all laboratories when another source is chosen', async () => {
    const one = withLabs(['TDS']);
    const two = { ...withLabs(['MBY']), id: 'ck2', copyId: 'cp3' };
    const held = heldByLab(labRows);
    setupFake({ copies: [...copies, copyRun({ id: 'cp3', connectorId: 'ms2' })], check: { list: async () => [one, two], status: async (id) => (id === 'ck2' ? two : one), held } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-held'));
    await screen.findByTestId('held-panel');
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    choose('held-lab', 'TDS');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    choose('held-copy', 'cp3');
    await waitFor(() => expect(held).toHaveBeenLastCalledWith({ copyId: 'cp3', offset: 0, limit: 25 }));
    expect(readOptions(byId('held-lab'))).toEqual([[ALL_LABS, 'All laboratories'], ['MBY', 'MBY']]);
  });

  // P6 fix 1, I3.
  it('goes back to all laboratories when the run no longer holds the code chosen', async () => {
    const four = { ...withLabs(['TDS', 'MBY', 'ABC', 'XYZ']), status: 'running' as const };
    let current: CheckRun = four;
    const held = heldByLab(labRows);
    await openHeld({ list: async () => [current], status: async () => current, held });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    choose('held-lab', 'TDS');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    // The check starts again: the run has no laboratories yet.
    current = { ...four, laboratories: [] };
    await waitFor(() => expect(screen.queryByTestId('held-lab')).toBeNull());
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    expect(held.mock.calls[held.mock.calls.length - 1]![0]).not.toHaveProperty('laboratory');
    // Nothing is held back as "filtered": the list is the whole list.
    expect(screen.queryByTestId('held-empty')).toBeNull();
  });

  it('goes back to all laboratories when the run still has laboratories but not the code chosen', async () => {
    const four = { ...withLabs(['TDS', 'MBY']), status: 'running' as const };
    let current: CheckRun = four;
    const held = heldByLab(labRows);
    await openHeld({ list: async () => [current], status: async () => current, held });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    choose('held-lab', 'TDS');
    await waitFor(() => expect(keysShown()).toEqual(['A1']));
    current = { ...four, laboratories: withLabs(['MBY']).laboratories };
    await waitFor(() => expect(valueOf(byId('held-lab'))).toBe(ALL_LABS));
    await waitFor(() => expect(held.mock.calls[held.mock.calls.length - 1]![0]).not.toHaveProperty('laboratory'));
  });

  // P6 fix 1, M4.
  it('puts a Laboratory column after the request column in the list export, empty when there is none', async () => {
    const run = withLabs(['TDS']);
    const download = saver();
    await openHeld({ list: async () => [run], status: async () => run, held: heldByLab(labRows), heldItems: byKeyOver(labRows) }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    pick('held-export-list');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const lines = parseCsv(download.mock.calls[0]![0].text);
    expect(lines[0]!.slice(0, 2)).toEqual(['Request', 'Laboratory']);
    expect(lines.slice(1).map((l) => [l[0], l[1]])).toEqual([['A1', 'TDS'], ['B1', 'MBY'], ['C1', '']]);
  });
});

// P8: the Feedback tab for an OpenLDR v1 source. Its held requests carry findings and no
// comparison, since nothing was compared. Layer proven here: the tab against a fake SDK.
describe('the Feedback tab for an OpenLDR v1 source (P8)', () => {
  const v1Copy = copyRun({ id: 'cp1', connectorId: 'ms', options: { role: 'source', kind: 'openldr-v1', hasPatients: 'true', hasAst: 'true' } as never });
  const v1Run = checkRun({ status: 'completed', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' } });
  const held = [heldRow({ key: 'V1-0001', label: 'held_rules' }), heldRow({ key: 'V1-0002', label: 'held_rules' }), heldRow({ key: 'V1-0003', reason: 'error', label: null, error: 'NO_REGISTRATION' })];

  async function openV1() {
    setupFake({ copies: [v1Copy], check: { list: async () => [v1Run], status: async () => v1Run, held: heldOver(held), heldItem: async () => item({ key: 'V1-0001', label: 'held_rules', check: null, findings: [{ class: 'dates_out_of_order', severity: 'error', message: 'Dates are out of order.', details: { pairs: ['received before taken'] } }] }) } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-held'));
    await screen.findByTestId('held-panel');
  }

  it('lists its held requests and filters by Held by rules', async () => {
    await openV1();
    await waitFor(() => expect(keysShown()).toEqual(['V1-0001', 'V1-0002', 'V1-0003']));
    choose('held-filter', 'held_rules');
    await waitFor(() => expect(keysShown()).toEqual(['V1-0001', 'V1-0002']));
  });

  it('opens a held request that has findings and no comparison', async () => {
    await openV1();
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    fireEvent.click(byId('held-row-V1-0001').querySelector('button, a, [role="button"]') ?? byId('held-row-V1-0001'));
    const detail = await screen.findByTestId('held-detail');
    expect(within(detail).getByTestId('held-detail-why').textContent).toBe('Held by rules');
    expect(detail.textContent).toContain('Dates are out of order.');
  });
});

// The final fix wave. Layer proven here: the tab against a fake SDK in jsdom. Not proven: CE's
// read by key, which another hand is building; `itemsByKey` stands in for it.
describe('the Feedback tab: the final fix wave', () => {
  const saver = () => vi.fn(async (_input: { filename: string; mime: string; text: string }) => {});
  const pick = (id: string) => { pressMenu(byId('page-actions')); fireEvent.click(byId(id)); };
  const itemsOf = (n: number) => rows(n).map((r) => item({ ...r, findings: [], check: null }));

  // I2: only sources that exist are offered.
  it('offers only sources that exist, and never reads or names one that was removed', async () => {
    const gone = checkRun({ id: 'ck9', copyId: 'cp9', status: 'completed' });
    const held = heldOver(rows(2));
    await openHeld({ list: async () => [gone, runs[0]!], status: async () => runs[0]!, held });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    expect(valueOf(byId('held-copy'))).toBe('cp1');
    expect(readOptions(byId('held-copy')).map(([v]) => v)).toEqual(['cp1']);
    expect(held.mock.calls.every(([i]) => i.copyId === 'cp1')).toBe(true);
    expect(byId('held-panel').textContent).not.toContain('cp9');
  });

  it('goes back to the first source that exists when the chosen one is removed, then to its empty state', async () => {
    let current = [...copies, copyRun({ id: 'cp5', connectorId: 'ms2' })];
    const run5 = checkRun({ id: 'ck5', copyId: 'cp5', status: 'completed' });
    const held = heldOver(rows(1));
    setupFake({ copies: [], copy: { list: async () => current }, check: { list: async () => [runs[0]!, run5], status: async (id) => (id === 'ck5' ? run5 : runs[0]!), held } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-held'));
    await waitFor(() => expect(keysShown()).toHaveLength(1));
    choose('held-copy', 'cp5');
    await waitFor(() => expect(held).toHaveBeenLastCalledWith({ copyId: 'cp5', offset: 0, limit: 25 }));
    current = copies;
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-held'));
    await waitFor(() => expect(valueOf(byId('held-copy'))).toBe('cp1'));
    current = [copies[1]!];
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-held'));
    await waitFor(() => expect(byId('held-none')).toBeTruthy());
    expect(byId('held-panel').textContent).not.toMatch(/cp1|cp5/);
  });

  it('after the same connector is added again, shows no old check, as Processing does', async () => {
    // CE removes a source's check with it (design 11.4), so the new source has no run.
    setupFake({ copies, check: { list: async () => [] } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-held'));
    await waitFor(() => expect(byId('held-none')).toBeTruthy());
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(screen.getByTestId('check-not-started')).toBeTruthy());
  });

  // M2: an empty list of codes draws no column.
  it('draws no Laboratory column when the run sends only requests with no code', async () => {
    const run = { ...checkRun({ status: 'completed' }), laboratories: [{ code: null, counts: { read: 1, saved: 0, held: 1, failed: 0, labels: {} } }] };
    await openHeld({ list: async () => [run], status: async () => run, held: heldOver(rows(2)) });
    await waitFor(() => expect(keysShown()).toHaveLength(2));
    expect(within(byId('held-table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Request', 'Why', 'When']);
  });

  // Design 11.2: an export reads by key.
  it('exports the list by key, from no key until next is null', async () => {
    const download = saver();
    const heldItems = byKeyOver(itemsOf(250));
    await openHeld({ held: heldOver(rows(250)), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(25));
    pick('held-export-list');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    expect(heldItems.mock.calls.map(([i]) => i.after)).toEqual([null, 'REQ0100', 'REQ0200']);
    expect(heldItems.mock.calls.map(([i]) => i.limit)).toEqual([100, 100, 100]);
    expect(parseCsv(download.mock.calls[0]![0].text)).toHaveLength(251);
  });

  it('saves no file when the rows read differ from the total, and says the export failed', async () => {
    const download = saver();
    const heldItems = byKeyOver(itemsOf(3), 4);
    await openHeld({ held: heldOver(rows(3)), heldItems }, { download });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    pick('held-export-all');
    await findToast('The export did not work. Nothing was saved.');
    expect(screen.queryByTestId('held-export-error')).toBeNull();
    expect(download).not.toHaveBeenCalled();
  });

  it('offers no list export on a CE that cannot read held requests by batch', async () => {
    await openHeld({ held: heldOver(rows(3)) }, { download: saver() });
    await waitFor(() => expect(keysShown()).toHaveLength(3));
    pressMenu(byId('page-actions'));
    expect(openMenuItems()).toEqual(['held-refresh', 'held-export-page']);
  });

  // M5: no export while the check of that source is live.
  for (const id of ['held-export-list', 'held-export-page', 'held-export-all']) {
    it(`refuses ${id} while the check of the source is live, and says to wait or stop it`, async () => {
      const download = saver();
      const live = checkRun({ status: 'running' });
      const heldItems = byKeyOver(itemsOf(3));
      const heldItem = vi.fn(async () => item());
      await openHeld({ list: async () => [live], status: async () => live, held: heldOver(rows(3)), heldItems, heldItem }, { download });
      await waitFor(() => expect(keysShown()).toHaveLength(3));
      pick(id);
      expect((await screen.findByTestId('held-export-live')).textContent).toBe('An export cannot run while the check of this source runs. Wait for it to finish, or stop it on the Processing tab.');
      expect(heldItems).not.toHaveBeenCalled();
      expect(heldItem).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
    });
  }

  // I4: on a phone the sheet scrolls, not the tables in it.
  it('caps the height of the sheet tables only from the sm breakpoint up', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => item() });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-results');
    for (const id of ['held-findings', 'held-check-fields', 'held-results']) {
      const classes = byId(id).parentElement!.className.split(/\s+/);
      expect(classes, id).toContain('sm:max-h-[24rem]');
      expect(classes, id).not.toContain('max-h-[24rem]');
    }
  });
});

describe('the Held back tab shows its errors as toasts', () => {
  it('says the tab could not load, in the empty state, when the runs could not be read', async () => {
    await openHeld({ list: async () => { throw new Error('RUNS_DOWN'); } });
    await findToast('RUNS_DOWN');
    expect(byId('held-none').textContent).toBe('This tab could not load.');
    expect(screen.queryByTestId('held-load-error')).toBeNull();
  });

  it('keeps its no-run text for a tab that loaded and has no check run', async () => {
    await openHeld({ list: async () => [] });
    expect((await pane().findByTestId('held-none')).textContent).toMatch(/Processing tab/);
    expect(toastTexts()).toHaveLength(0);
  });

  it('shows a failed list as a toast, once, however often the tab is visited', async () => {
    await openHeld({ held: async () => { throw new Error('HELD_DOWN'); } });
    await findToast('HELD_DOWN');
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByTestId('tab-copy'));
      fireEvent.click(screen.getByTestId('tab-held'));
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(toastTexts().filter((t) => t.includes('HELD_DOWN'))).toHaveLength(1);
    expect(screen.queryByTestId('held-list-error')).toBeNull();
  });

  it('shows a request that could not be opened as a toast', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => { throw new Error('ITEM_DOWN'); } });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await findToast('ITEM_DOWN');
    expect(screen.queryByTestId('held-detail-error')).toBeNull();
  });

  it('says the tab could not load in the list area, not blank, when the list failed and the toast is closed', async () => {
    await openHeld({ held: async () => { throw new Error('HELD_DOWN'); } });
    await findToast('HELD_DOWN');
    fireEvent.click(document.querySelector('[data-sonner-toast] [data-close-button]')!);
    await waitFor(() => expect(toastTexts()).toHaveLength(0));
    expect(pane().getByTestId('held-empty').textContent).toBe('This tab could not load.');
  });

  it('says the request could not load in the sheet, not blank, when it could not be opened', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => { throw new Error('ITEM_DOWN'); } });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await findToast('ITEM_DOWN');
    const failed = within(byId('held-detail')).getByTestId('held-detail-failed');
    expect(failed.textContent).toBe('This tab could not load.');
    expect(failed.className).toContain('min-h-[8rem]');
  });

  it('takes the could-not-open toast away when the sheet is closed', async () => {
    await openHeld({ held: heldOver([heldRow({ key: 'REQ0001' })]), heldItem: async () => { throw new Error('ITEM_DOWN'); } });
    fireEvent.click(await pane().findByTestId('held-open-REQ0001'));
    await findToast('ITEM_DOWN');
    fireEvent.click(byId('held-detail-close'));
    await waitFor(() => expect(toastTexts().filter((t) => t.includes('ITEM_DOWN'))).toHaveLength(0));
  });
});

describe('an empty tab shows only its stripes, edge to edge', () => {
  it('hides the help line and bleeds the stripes when no check has run', async () => {
    await openHeld({ list: async () => [] });
    const none = await pane().findByTestId('held-none');
    expect(pane().queryByText(/The requests the check held back/)).toBeNull();
    for (const c of ['-mx-4', '-mt-4']) expect(none.className.split(' ')).toContain(c);
  });

  it('shows the help line when a check has run', async () => {
    await openHeld({ held: heldOver([]) });
    await pane().findByTestId('held-empty');
    expect(pane().getByText(/The requests the check held back/)).toBeTruthy();
  });
});
