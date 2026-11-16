import { fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { App } from './App';
import { resetLocale } from './i18n';
import type { HeldItem, HeldRow } from './api';
import { checkRun, copyRun, heldRow, setupFake, type FakeCheck } from './testing/fake';

// Layer proven here: the Held back tab's own logic against a fake SDK, in jsdom. Not proven:
// CE's held store, the iframe, layout at phone width, real findings from a real decode.
// Every value below is made up.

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
      { field: 'ward', status: 'brand_new', source: null, v1: 'Ward nine' },
    ],
    results: {
      total: 3, match: 1, mismatch: 0, only_source: 1, only_v1: 1,
      rows: [
        { panel_code: 'FBC', param_code: 'WBC', status: 'only_v1', fields: [{ field: 'result', status: 'only_v1', source: null, v1: '6.4' }] },
        { panel_code: 'FBC', param_code: 'HGB', status: 'only_source', fields: [{ field: 'result', status: 'only_source', source: 12.1, v1: null }] },
      ],
    },
  },
  ...over,
});

const pane = () => within(screen.getByTestId('held-panel'));
const byId = (id: string) => screen.getByTestId(id);
const choose = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const keysShown = () => within(byId('held-table')).getAllByRole('row').slice(1).map((r) => r.getAttribute('data-key'));

async function openHeld(check: Partial<FakeCheck> = {}) {
  setupFake({ copies, check: { list: async () => runs, ...check } });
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
    expect([...(byId('held-filter') as HTMLSelectElement).options].map((o) => o.textContent))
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
    expect((await pane().findByTestId('held-none')).textContent).toMatch(/Check tab/);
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
    expect(findings).toEqual([
      ['Error', 'specimen_missing', 'No specimen is recorded for an ordered test.', ''],
      ['Warning', 'dates_out_of_order', 'Dates are out of order.', 'panel_code: FBC · registered: 03/04/2019 08:15 · analysed: 2019-03-03T10:00'],
      ['grave', 'new_rule', 'Made up.', 'count: 2 · ok: false · list: ["a","b"]'],
    ]);

    expect(byId('held-check-status').textContent).toBe('Failed');
    const fieldTable = byId('held-check-fields');
    expect(within(fieldTable).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Field', 'Source', 'Reference', 'Status', 'Reason']);
    const fields = within(fieldTable).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(fields).toEqual([
      ['collected_at', '04/03/2019 07:00', '2019-03-04T07:00:00.000Z', 'Same', ''],
      ['panel_code', 'FBC', 'FBCD', 'Different', 'codes differ'],
      ['ward', '(none)', 'Ward nine', 'brand_new', ''],
    ]);

    expect(byId('held-results-summary').textContent).toBe('Results: 3. Same: 1. Different: 0. Only in source: 1. Only in reference: 1.');
    const results = within(byId('held-results')).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(results).toEqual([
      ['FBC / WBC', 'result', '(none)', '6.4', 'Only in reference', ''],
      ['FBC / HGB', 'result', '12.1', '(none)', 'Only in source', ''],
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
    expect(byId('held-check-none').textContent).toMatch(/No check/);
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
    expect(fields).toEqual([['', '(none)', '(none)', '', ''], ['', '(none)', '(none)', '', ''], ['ward', '(none)', '(none)', '', '']]);
    expect(byId('held-results-none')).toBeTruthy();
    expect(screen.queryByTestId('held-results-summary')).toBeNull();
  });

  it('says not checked when the request had no reference twin, and gone when the row left the store', async () => {
    const heldItem = vi.fn(async ({ key }: { key: string }) => (key === 'U1' ? { ...heldRow({ key: 'U1', label: 'held_rules' }), findings: [], check: { status: 'unchecked' } } : null));
    await openHeld({ held: heldOver([heldRow({ key: 'U1' }), heldRow({ key: 'G1' })]), heldItem });
    fireEvent.click(await pane().findByTestId('held-open-U1'));
    expect((await screen.findByTestId('held-check-status')).textContent).toBe('Not checked');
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
