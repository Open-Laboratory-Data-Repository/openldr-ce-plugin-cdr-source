import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
import { resetLocale } from './i18n';
import type { CheckRun } from './api';
import { chooseOption, findToast, openMenuItems, parseCsv, pressMenu, readOptions, toastTexts, valueOf } from './testing/ui';
import { checkRun, copyRun, setupFake, type FakeCheck } from './testing/fake';

// Layer proven here: the Check tab's own logic against a fake SDK, in jsdom. Not proven: CE's
// check operations, the iframe, layout at phone width. The browser check on a live CE covers those.
// Selects and menus are Radix parts drawn into document.body; testing/ui.ts drives them. The
// tab's actions are in the page's one dots menu, on the tab line (`page-actions`).

const source = copyRun({ id: 'cp1', connectorId: 'ms' });
const reference = copyRun({ id: 'cp2', connectorId: 'ref', options: { role: 'reference', requestIdPrefix: 'TZDISA' } });
const unfinished = copyRun({ id: 'cp3', connectorId: 'ms2', status: 'running' });
// P6: a site has one reference, so the shared list holds one.
const allCopies = [source, reference, unfinished];

const pane = () => screen;
// Form tests reach the fields through the settings sheet, as an operator does.
function byId(id: string): HTMLElement {
  if (id.startsWith('check-opt-') && !screen.queryByTestId('check-settings-sheet')) {
    pressMenu(screen.getByTestId('page-actions'));
    fireEvent.click(screen.getByTestId('check-settings'));
  }
  return pane().getByTestId(id);
}
const click = (id: string) => (id === 'page-actions'
  ? pressMenu(screen.queryByTestId('check-settings-sheet') ? byId('check-settings-actions') : byId(id))
  : fireEvent.click(byId(id)));
const type = (id: string, value: string) => fireEvent.input(byId(id), { target: { value } });
const choose = (id: string, value: string) => chooseOption(byId(id), value);
const optionTexts = (id: string) => readOptions(byId(id)).map(([, text]) => text);
const optionValues = (id: string) => readOptions(byId(id)).map(([value]) => value);
const key = (k: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k });
const menuItems = () => pane().queryAllByRole('menuitem').map((i) => i.getAttribute('data-testid'));

async function openCheck(check: Partial<FakeCheck> = {}, copies = allCopies) {
  setupFake({ copies, check });
  render(<App pollMs={5} />);
  await screen.findByTestId('copy-panel');
  fireEvent.click(screen.getByTestId('tab-check'));
  await screen.findByTestId('check-panel');
  await waitFor(() => expect(pane().queryByTestId('check-loading')).toBeNull());
}

function fillGood() {
  type('check-opt-labCode', 'TDS');
  type('check-opt-tz', '+03:00');
  type('check-opt-requestIdPrefix', 'TZDISA');
}

beforeEach(() => resetLocale());

describe('the Check tab', () => {
  it('offers only finished sources as the source, and names the site’s reference', async () => {
    await openCheck();
    expect(optionValues('check-source')).toEqual(['cp1']);
    expect(optionTexts('check-source')).toEqual(['Main source']);
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
  });

  it('says what to do when no copy has finished', async () => {
    await openCheck({}, [unfinished]);
    expect(byId('check-none').textContent).toMatch(/Sources tab/);
    expect(pane().queryByTestId('check-source')).toBeNull();
    // The page menu on the tab line offers nothing on this tab.
    expect((byId(screen.queryByTestId('check-settings-sheet') ? 'check-settings-actions' : 'page-actions') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Start sends the chosen copies and the decode options', async () => {
    const start = vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));
    await openCheck({ start });
    fillGood();
    type('check-opt-labName', ' Main lab ');
    click('page-actions');
    expect(menuItems()).toEqual(['check-start']);
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith({
      copyId: 'cp1',
      referenceCopyId: 'cp2',
      options: { site: 'tanzania', labCode: 'TDS', labName: 'Main lab', tz: '+03:00', requestIdPrefix: 'TZDISA', poc_format: 'facility_ward' },
    });
    await waitFor(() => expect(byId('check-status').textContent).toMatch(/Queued/));
  });

  it('sends a null reference when the site has none, and the second point of care form when chosen', async () => {
    const start = vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));
    await openCheck({ start }, [source]);
    fillGood();
    choose('check-opt-pocFormat', 'district_facility_ward');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0]).toMatchObject({ copyId: 'cp1', referenceCopyId: null, options: { poc_format: 'district_facility_ward' } });
    expect(start.mock.calls[0]![0].options).not.toHaveProperty('labName');
  });

  it('names a wrong field under it and offers no Start until it is fixed', async () => {
    await openCheck();
    type('check-opt-labCode', 'TDS');
    type('check-opt-tz', '3 hours');
    expect(byId('check-problem-tz').textContent).toMatch(/\+03:00/);
    expect((byId(screen.queryByTestId('check-settings-sheet') ? 'check-settings-actions' : 'page-actions') as HTMLButtonElement).disabled).toBe(true);
    type('check-opt-tz', 'Z');
    expect(pane().queryByTestId('check-problem-tz')).toBeNull();
    expect((byId(screen.queryByTestId('check-settings-sheet') ? 'check-settings-actions' : 'page-actions') as HTMLButtonElement).disabled).toBe(false);
  });

  it('has no Start while a run is live; Stop calls stop and the form is read-only', async () => {
    const live = checkRun({ status: 'running' });
    let current: CheckRun = live;
    const stop = vi.fn(async () => (current = { ...live, status: 'stopping' }));
    await openCheck({ list: async () => [live], status: async () => current, stop });
    expect((byId('check-opt-labCode') as HTMLInputElement).value).toBe('TDS');
    expect((byId('check-opt-labCode') as HTMLInputElement).readOnly).toBe(true);
    // P6: Source stays choosable while the check runs.
    expect((byId('check-source') as HTMLButtonElement).disabled).toBe(false);
    click('page-actions');
    expect(menuItems()).toEqual(['check-stop']);
    click('check-stop');
    await waitFor(() => expect(stop).toHaveBeenCalledWith('ck1'));
    await waitFor(() => expect(byId('check-status').textContent).toMatch(/Stopping/));
    // Stopping: nothing can be done, so the menu does not open.
    expect((byId(screen.queryByTestId('check-settings-sheet') ? 'check-settings-actions' : 'page-actions') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Start again, not Start, once a run has finished', async () => {
    const done = checkRun({ status: 'completed', finishedAt: '2026-11-16T09:00:00.000Z' });
    const start = vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));
    await openCheck({ list: async () => [done], status: async () => done, start });
    click('page-actions');
    expect(menuItems()).toEqual(['check-settings', 'check-source-details', 'check-restart']);
    expect(byId('check-restart').textContent).toBe('Start again');
    click('check-restart');
    await waitFor(() => expect(start).toHaveBeenCalledWith({ copyId: 'cp1', referenceCopyId: 'cp2', options: done.options }));
  });

  it('draws the status, the four counts and the label counts with plain names', async () => {
    const live = checkRun({ counts: { read: 18500, saved: 17204, held: 1271, failed: 25, resources: 1, labels: { held_check: 429, passed: 12410, zz_new: 3, other: 2, unchecked: 4794, held_rules: 842, held_both: 7 } } });
    await openCheck({ list: async () => [live], status: async () => live });
    expect(byId('check-status').textContent).toBe('Checking');
    expect(byId('check-count-read').textContent).toContain('18,500');
    expect(byId('check-count-saved').textContent).toContain('17,204');
    expect(byId('check-count-held').textContent).toContain('1,271');
    expect(byId('check-count-failed').textContent).toContain('25');
    const labels = within(byId('check-labels')).getAllByRole('listitem').map((li) => li.textContent);
    expect(byId('check-labels-heading').textContent).toBe('Breakdown');
    expect(labels).toEqual([
      'Passed: 12,410', 'Not compared: 4,794', 'Held by rules: 842', 'Held by check: 429', 'Held by rules and check: 7', 'Other: 2', 'zz_new: 3',
    ]);
  });

  it('shows a status it does not know as its own text', async () => {
    const odd = { ...checkRun(), status: 'pondering' } as unknown as CheckRun;
    await openCheck({ list: async () => [odd], status: async () => odd });
    expect(byId('check-status').textContent).toBe('pondering');
  });

  it('reads the run again while it is live and stops once it has finished', async () => {
    let calls = 0;
    const status = vi.fn(async () => {
      calls += 1;
      return calls >= 2 ? checkRun({ status: 'completed', counts: { ...checkRun().counts, read: 20000 } }) : checkRun();
    });
    await openCheck({ list: async () => [checkRun()], status });
    await waitFor(() => expect(byId('check-status').textContent).toBe('Finished'));
    expect(byId('check-count-read').textContent).toContain('20,000');
    const after = status.mock.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(status.mock.calls.length).toBe(after);
  });

  it('shows the waiting line and its error', async () => {
    const waiting = checkRun({ status: 'waiting', waiting: { since: '2026-11-16T08:20:00.000Z', attempt: 3, error: 'DB_DOWN' } });
    await openCheck({ list: async () => [waiting], status: async () => waiting });
    expect(byId('check-waiting').textContent).toContain('3');
    expect(byId('check-last-error').textContent).toContain('DB_DOWN');
  });

  it('shows why a start was refused', async () => {
    await openCheck({ start: async () => { throw new Error('COPY_NOT_COMPLETED'); } });
    fillGood();
    click('page-actions');
    click('check-start');
    await findToast('COPY_NOT_COMPLETED');
    expect(pane().queryByTestId('check-start-error')).toBeNull();
  });

  it('says so when this CE has no check operations', async () => {
    setupFake({ copies: allCopies });
    delete (window as unknown as { openldr: { imports: { check?: unknown } } }).openldr.imports.check;
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await findToast(/could not load/);
    expect(screen.queryByTestId('check-load-error')).toBeNull();
  });
});

describe('the Check tab after review', () => {
  it('reads the copies and runs again when the tab comes back to the front', async () => {
    const list = [unfinished];
    setupFake({ copies: list });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    expect(await screen.findByTestId('check-none')).toBeTruthy();
    // The copy finishes while the tester is on another tab.
    list.splice(0, 1, { ...unfinished, status: 'completed' });
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(optionValues('check-source')).toEqual(['cp3']));
  });

  it('keeps the picked source copy when the lists are read again', async () => {
    const second = copyRun({ id: 'cp5', connectorId: 'ms2' });
    await openCheck({}, [source, second, reference]);
    choose('check-source', 'cp5');
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-check'));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(valueOf(byId('check-source'))).toBe('cp5');
  });

  it('shows no problem under a field the user has not touched', async () => {
    await openCheck();
    expect(pane().queryByTestId('check-problem-labCode')).toBeNull();
    expect(pane().queryByTestId('check-problem-tz')).toBeNull();
    byId('check-opt-labCode');
    // Settings are available, but Start requires valid fields.
    expect((byId(screen.queryByTestId('check-settings-sheet') ? 'check-settings-actions' : 'page-actions') as HTMLButtonElement).disabled).toBe(true);
    type('check-opt-labCode', ' ');
    expect(byId('check-problem-labCode').textContent).toMatch(/Required/);
    expect(pane().queryByTestId('check-problem-tz')).toBeNull();
  });

  it('says in the page language that this OpenLDR has no check operations', async () => {
    setupFake({ copies: allCopies, locale: 'fr' });
    delete (window as unknown as { openldr: { imports: { check?: unknown } } }).openldr.imports.check;
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    const text = await findToast(/vérifications/);
    expect(text).toMatch(/vérifications/);
    expect(text).not.toMatch(/no check operations/);
  });

  it('draws a run with no counts, no labels and no options without a crash', async () => {
    const bare = { ...checkRun(), counts: null, options: null } as unknown as CheckRun;
    await openCheck({ list: async () => [bare], status: async () => bare });
    expect(byId('check-status').textContent).toBe('Checking');
    expect(byId('check-count-read').textContent).toContain('0');
    expect(pane().queryByTestId('check-labels')).toBeNull();
  });

  it('fills the request id prefix from the site’s reference only when it is empty', async () => {
    const second = copyRun({ id: 'cp5', connectorId: 'ms2' });
    await openCheck({}, [source, second, reference]);
    expect((byId('check-opt-requestIdPrefix') as HTMLInputElement).value).toBe('TZDISA');
    type('check-opt-requestIdPrefix', 'MINE');
    choose('check-source', 'cp5');
    choose('check-source', 'cp1');
    expect((byId('check-opt-requestIdPrefix') as HTMLInputElement).value).toBe('MINE');
  });

  it('after a refused start, reads the runs again so a run made elsewhere shows', async () => {
    let calls = 0;
    const list = vi.fn(async () => (calls++ === 0 ? [] : [checkRun({ status: 'running' })]));
    await openCheck({ list, start: async () => { throw new Error('RUN_IS_LIVE'); }, status: async () => checkRun({ status: 'running' }) });
    fillGood();
    click('page-actions');
    click('check-start');
    await findToast('RUN_IS_LIVE');
    await waitFor(() => expect(byId('check-status').textContent).toBe('Checking'));
    click('page-actions');
    expect(menuItems()).toEqual(['check-stop']);
  });

  it('after a start, gives focus to the menu button once it is on again, never leaving it on the page body', async () => {
    await openCheck();
    fillGood();
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(byId('check-status').textContent).toMatch(/Queued/));
    // Queued: Stop is offered, so the button is on.
    await waitFor(() => expect(document.activeElement).toBe(byId('page-actions')));
  });

  it('after a start that leaves nothing to do, gives focus to the status line', async () => {
    // The server answers with a run that is already stopping: no item is usable, the button is off.
    await openCheck({ start: async (input) => checkRun({ ...input, status: 'stopping' }), status: async () => checkRun({ status: 'stopping' }) });
    fillGood();
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(byId('check-status').textContent).toMatch(/Stopping/));
    await waitFor(() => expect(document.activeElement).toBe(byId('page-actions')));
  });

  it('shows how many of the copied requests have been read, with a bar', async () => {
    const withTotal = copyRun({ id: 'cp1', connectorId: 'ms', sets: { requests: { keys: 20053, rows: 1, bytes: 1, skipped: 0, done: true } } });
    const run = checkRun({ counts: { ...checkRun().counts, read: 18500 } });
    await openCheck({ list: async () => [run], status: async () => run }, [withTotal, reference]);
    expect(byId('check-progress').textContent).toBe('Source progress · 18,500 of 20,053 requests read (92%)');
    const bar = byId('check-bar');
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('18500');
    expect(bar.getAttribute('aria-valuemax')).toBe('20053');
  });

  it('shows only the count read when the copy does not give a total', async () => {
    const noTotal = copyRun({ id: 'cp1', connectorId: 'ms', sets: { parameters: { keys: 5, rows: 5, bytes: 1, skipped: 0, done: true } }, setOrder: ['parameters'] });
    const run = checkRun({ counts: { ...checkRun().counts, read: 18500 } });
    await openCheck({ list: async () => [run], status: async () => run }, [noTotal, reference]);
    expect(byId('check-progress').textContent).toBe('Source progress · 18,500 requests read');
    expect(pane().queryByTestId('check-bar')).toBeNull();
  });

  it('shows only the count read, with no bar, when the total is below the count read', async () => {
    const small = copyRun({ id: 'cp1', connectorId: 'ms', sets: { requests: { keys: 18000, rows: 1, bytes: 1, skipped: 0, done: true } } });
    const run = checkRun({ counts: { ...checkRun().counts, read: 18500 } });
    await openCheck({ list: async () => [run], status: async () => run }, [small, reference]);
    expect(byId('check-progress').textContent).toBe('Source progress · 18,500 requests read');
    expect(pane().queryByTestId('check-bar')).toBeNull();
  });
});

describe('the Check tab: percent read', () => {
  async function progressFor(read: number, total: number | null, status: CheckRun['status'] = 'running') {
    const sets: Record<string, { keys: number; rows: number; bytes: number; skipped: number; done: boolean }> = total === null
      ? { parameters: { keys: 5, rows: 5, bytes: 1, skipped: 0, done: true } }
      : { requests: { keys: total, rows: 1, bytes: 1, skipped: 0, done: true } };
    const src = copyRun({ id: 'cp1', connectorId: 'ms', sets, setOrder: Object.keys(sets) });
    const run = checkRun({ status, counts: { ...checkRun().counts, read } });
    await openCheck({ list: async () => [run], status: async () => run }, [src, reference]);
    return { line: byId('check-progress').textContent, bar: pane().queryByTestId('check-bar') };
  }

  it('shows the whole percent, rounded down, and gives the bar the same value', async () => {
    const { line, bar } = await progressFor(13000, 20053);
    expect(line).toBe('Source progress · 13,000 of 20,053 requests read (64%)');
    expect(bar!.getAttribute('data-percent')).toBe('64');
    expect((bar!.firstElementChild as HTMLElement).style.width).toBe('64%');
  });

  it('shows 99% at 99.9%, never rounding up to 100%', async () => {
    const { line, bar } = await progressFor(19980, 20000);
    expect(line).toBe('Source progress · 19,980 of 20,000 requests read (99%)');
    expect(bar!.getAttribute('data-percent')).toBe('99');
  });

  it('shows 100% for a finished run that read every request', async () => {
    const { line, bar } = await progressFor(20053, 20053, 'completed');
    expect(line).toBe('Source progress · 20,053 of 20,053 requests read (100%)');
    expect(bar!.getAttribute('data-percent')).toBe('100');
  });

  it('shows no percent when the total is not known', async () => {
    const { line, bar } = await progressFor(18500, null);
    expect(line).toBe('Source progress · 18,500 requests read');
    expect(line).not.toMatch(/%/);
    expect(bar).toBeNull();
  });

  it('puts the percent in each language', async () => {
    for (const [locale, want] of [['fr', /\(64\s%\)/], ['pt', /\(64%\)/]] as const) {
      resetLocale();
      const src = copyRun({ id: 'cp1', connectorId: 'ms', sets: { requests: { keys: 20053, rows: 1, bytes: 1, skipped: 0, done: true } } });
      const run = checkRun({ counts: { ...checkRun().counts, read: 13000 } });
      setupFake({ copies: [src, reference], check: { list: async () => [run], status: async () => run }, locale });
      const view = render(<App pollMs={5} />);
      await screen.findByTestId('copy-panel');
      fireEvent.click(screen.getByTestId('tab-check'));
      expect((await screen.findByTestId('check-progress')).textContent).toMatch(want);
      view.unmount();
    }
  });
});

describe('the Check tab: fixes of P3', () => {
  it('opens on the site’s reference, with its prefix', async () => {
    await openCheck();
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
    expect((byId('check-opt-requestIdPrefix') as HTMLInputElement).value).toBe('TZDISA');
  });

  // P6 fix 1, M2: the waiting line is true only while the reference is reading.
  it('says what is true for a reference that stopped, failed or is being removed', async () => {
    const lines: Record<string, RegExp> = {
      stopped: /stopped.*Sources tab/s, failed: /failed.*Sources tab/s, deleting: /being removed/,
    };
    for (const [status, line] of Object.entries(lines)) {
      const ref = copyRun({ id: 'cp4', connectorId: 'ms2', status: status as 'stopped', options: { role: 'reference', requestIdPrefix: 'X' } });
      await openCheck({}, [source, ref]);
      expect(byId('check-reference-waiting').textContent).toMatch(line);
      expect(byId('check-reference-waiting').textContent).not.toMatch(/has not finished reading/);
      cleanup();
    }
  });

  it('names a reference that has not finished, and does not start without it (P6)', async () => {
    const stoppedRef = copyRun({ id: 'cp4', connectorId: 'ms2', status: 'stopped', options: { role: 'reference', requestIdPrefix: 'X' } });
    await openCheck({}, [source, stoppedRef]);
    expect(byId('check-reference-line').textContent).toBe('Second source');
    expect(byId('check-reference-waiting')).toBeTruthy();
  });

  it('keeps the lists shown when a read on return to the tab fails', async () => {
    let fail = false;
    const run = checkRun({ status: 'completed' });
    const list = vi.fn(async () => { if (fail) throw new Error('RUNS_DOWN'); return [run]; });
    await openCheck({ list, status: async () => run });
    expect(byId('check-status').textContent).toBe('Finished');
    fail = true;
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-check'));
    await findToast(/could not load/);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2);
    // The run and the copies are still there: the tab did not fall back to "no copy has finished".
    expect(byId('check-status').textContent).toBe('Finished');
    expect(valueOf(byId('check-source'))).toBe('cp1');
    expect(pane().queryByTestId('check-none')).toBeNull();
  });

  it('does not let a list read that a start overtook hide the run just started', async () => {
    let answer: (v: CheckRun[]) => void = () => {};
    let calls = 0;
    const list = vi.fn(() => (calls++ === 0 ? Promise.resolve([] as CheckRun[]) : new Promise<CheckRun[]>((resolve) => { answer = resolve; })));
    const start = vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));
    // Status reads never answer, so only the list read can change the run shown.
    await openCheck({ list, start, status: () => new Promise<CheckRun | null>(() => {}) });
    // Back to the tab: a read of the lists starts, and is slow.
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    fillGood();
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(byId('check-status').textContent).toMatch(/Queued/));
    // The old read answers now, from before the start: no run.
    await act(async () => { answer([]); await new Promise((r) => setTimeout(r, 20)); });
    expect(pane().queryByTestId('check-status')?.textContent).toMatch(/Queued/);
  });
});

describe('the Check tab: the menu on the tab line and the summary export (fix round 1)', () => {
  const saver = () => vi.fn(async (_input: { filename: string; mime: string; text: string }) => {});
  async function openWith(check: Partial<FakeCheck>, files?: { download: ReturnType<typeof saver> }) {
    setupFake({ copies: allCopies, check, files });
    const view = render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await screen.findByTestId('check-panel');
    await waitFor(() => expect(pane().queryByTestId('check-loading')).toBeNull());
    return view;
  }

  it('offers the items of each run state, and the export only on a CE that can save files', async () => {
    const cases: Array<[CheckRun | null, string[]]> = [
      // With no run and an option still empty, Start opens Check settings (final wave, I1).
      [null, ['check-settings', 'check-start']],
      [checkRun({ status: 'running' }), ['check-settings', 'check-source-details', 'check-stop']],
      [checkRun({ status: 'stopping' }), ['check-settings', 'check-source-details']],
      [checkRun({ status: 'completed' }), ['check-settings', 'check-source-details', 'check-restart']],
    ];
    for (const [run, want] of cases) {
      resetLocale();
      const view = await openWith({ list: async () => (run ? [run] : []), status: async () => run });
      if (want.length === 0) {
        expect((byId(screen.queryByTestId('check-settings-sheet') ? 'check-settings-actions' : 'page-actions') as HTMLButtonElement).disabled).toBe(true);
      } else {
        click('page-actions');
        expect(openMenuItems()).toEqual(want);
      }
      view.unmount();
      await act(() => new Promise((r) => setTimeout(r, 0)));
    }
  });

  // demo.4 item 9: a check cut by a restart says so beside its status.
  it('says a check run was interrupted beside its status, with how many times', async () => {
    const cut = checkRun({ status: 'completed', interruptions: [
      { id: 'i1', at: '2026-11-16T08:10:00.000Z', cause: 'server-restart', phase: null, resumedAt: '2026-11-16T08:12:00.000Z', resumedBy: 'self', continuedAs: null },
      { id: 'i2', at: '2026-11-16T08:20:00.000Z', cause: 'lease-expired', phase: null, resumedAt: '2026-11-16T08:22:00.000Z', resumedBy: 'person', continuedAs: null },
    ] } as never);
    await openWith({ list: async () => [cut], status: async () => cut });
    expect((await screen.findByTestId('check-cuts')).textContent).toBe('Interrupted 2 times');
  });

  it('adds Export summary under a separator when the host can save files', async () => {
    const done = checkRun({ status: 'completed' });
    await openWith({ list: async () => [done], status: async () => done }, { download: saver() });
    click('page-actions');
    expect(openMenuItems()).toEqual(['check-settings', 'check-source-details', 'check-restart', 'check-export']);
    expect(screen.getByRole('menu').querySelectorAll('[role="separator"]')).toHaveLength(1);
  });

  // demo.4 item 4: the summary downloaded with no word on the page, so a user could not tell it
  // was saved. A toast now names the file.
  it('says the summary was saved, with the file name', async () => {
    const download = saver();
    const done = checkRun({ status: 'completed' });
    await openWith({ list: async () => [done], status: async () => done }, { download });
    click('page-actions');
    click('check-export');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const name = download.mock.calls[0]![0].filename as string;
    expect(await findToast(`Saved ${name}.`)).toBeTruthy();
  });

  it('exports the summary: each count, each label by name, the status, the times, the copies and the options', async () => {
    const download = saver();
    const done = checkRun({
      status: 'completed', finishedAt: '2026-11-16T09:00:00.000Z',
      counts: { read: 20053, saved: 18000, held: 2000, failed: 53, resources: 1, labels: { passed: 17000, held_rules: 1500, zz_new: 3 } },
      options: { site: 'tanzania', labCode: '=CMD', tz: '+03:00', requestIdPrefix: 'TZDISA', poc_format: 'facility_ward' },
    });
    await openWith({ list: async () => [done], status: async () => done }, { download });
    click('page-actions');
    click('check-export');
    await waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const input = download.mock.calls[0]![0];
    expect(input.filename).toMatch(/^check-summary-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(input.mime).toBe('text/csv');
    expect(parseCsv(input.text)).toEqual([
      ['Item', 'Value'],
      ['Read', '20053'], ['Saved', '18000'], ['Held back', '2000'], ['Failed', '53'],
      ['Passed', '17000'], ['Held by rules', '1500'], ['zz_new', '3'],
      ['Status', 'Finished'], ['Started', '2026-11-16T08:00:00.000Z'], ['Finished', '2026-11-16T09:00:00.000Z'],
      ['Source', 'Main source'], ['Reference', 'Old warehouse'],
      ['Option: Site profile', 'tanzania'], ['Option: Laboratory code', "'=CMD"], ['Option: UTC offset', '+03:00'],
      ['Option: Request id prefix', 'TZDISA'], ['Option: Point of care in the reference', 'facility_ward'],
    ]);
  });
});


describe('Check results and settings sheet', () => {
  it('shows the result before opening settings and keeps recorded options separate from edits', async () => {
    const done = checkRun({ status: 'completed' });
    await openCheck({ list: async () => [done] });
    expect(screen.queryByTestId('check-form')).toBeNull();
    expect(byId('check-status').textContent).toBe('Finished');
    pressMenu(byId('page-actions'));
    fireEvent.click(screen.getByTestId('check-settings'));
    const sheet = screen.getByTestId('check-settings-sheet');
    expect(sheet.contains(screen.getByTestId('check-form'))).toBe(true);
    fireEvent.input(screen.getByTestId('check-opt-tz'), { target: { value: 'Z' } });
    expect(byId('check-run-context').textContent).toContain('+03:00');
    expect(byId('check-run-context').textContent).not.toContain('UTC offsetZ');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('check-settings-sheet')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(byId('page-actions')));
  });
});

// P5: the operator asked for one pair of names, Source and Reference. P6 replaced the reference
// control with a line: the site has one reference, and nobody picks it per check.
describe('the Check tab: Source and Reference (P5, P6)', () => {
  const form = () => screen.getByTestId('check-source-form');
  const labels = () => [...form().querySelectorAll('label')].map((l) => l.textContent);

  it('labels Source and Reference, Reference directly under Source, outside the settings sheet', async () => {
    await openCheck();
    expect(labels()).toEqual(['Source', 'Reference']);
    const parts = [...form().querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'));
    expect(parts.slice(0, 2)).toEqual(['check-source', 'check-reference-line']);
    expect(screen.queryByTestId('check-settings-sheet')).toBeNull();
    expect((byId('check-source') as HTMLButtonElement).disabled).toBe(false);
    pressMenu(byId('page-actions'));
    fireEvent.click(screen.getByTestId('check-settings'));
    const sheet = screen.getByTestId('check-settings-sheet');
    expect(sheet.querySelector('[data-testid^="check-reference"]')).toBeNull();
  });

  it('keeps Source on and the reference named while a check is live', async () => {
    const live = checkRun({ status: 'running', referenceCopyId: 'cp2' });
    await openCheck({ list: async () => [live], status: async () => live });
    expect(labels()).toEqual(['Source', 'Reference']);
    expect(valueOf(byId('check-source'))).toBe('cp1');
    expect((byId('check-source') as HTMLButtonElement).disabled).toBe(false);
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
    // The reference is not repeated as a line of text under the status.
    expect(byId('check-run-context').textContent).not.toMatch(/Reference|Old warehouse/);
  });

  it('starts again with the site’s reference, after the settings sheet is opened and closed', async () => {
    const done = checkRun({ status: 'completed', referenceCopyId: 'cp2' });
    const start = vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));
    await openCheck({ list: async () => [done], status: async () => done, start });
    pressMenu(byId('page-actions'));
    fireEvent.click(screen.getByTestId('check-settings'));
    const sheet = screen.getByTestId('check-settings-sheet');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('check-settings-sheet')).toBeNull());
    pressMenu(byId('page-actions'));
    fireEvent.click(screen.getByTestId('check-restart'));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ copyId: 'cp1', referenceCopyId: 'cp2', options: done.options }));
  });

  it('names Source and Reference in French and Portuguese', async () => {
    for (const [locale, want] of [['fr', ['Source', 'Référence']], ['pt', ['Origem', 'Referência']]] as const) {
      resetLocale();
      setupFake({ copies: allCopies, locale });
      const view = render(<App pollMs={5} />);
      await screen.findByTestId('copy-panel');
      fireEvent.click(screen.getByTestId('tab-check'));
      await screen.findByTestId('check-source-form');
      expect(labels()).toEqual(want);
      view.unmount();
    }
  });
});

// P6: a site has one reference, or none. The check uses it; nobody picks it per check. Source
// stays choosable while a check runs, so a person can look at another source's check.
describe('the Check tab: the site’s one reference (P6)', () => {
  const second = copyRun({ id: 'cp5', connectorId: 'ms2' });
  const form = () => screen.getByTestId('check-source-form');
  const labels = () => [...form().querySelectorAll('label')].map((l) => l.textContent);
  const startWith = async (copies: ReturnType<typeof copyRun>[]) => {
    const start = vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));
    await openCheck({ start }, copies);
    fillGood();
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    return start.mock.calls[0]![0];
  };

  it('has no Reference control; one line under Source names the site’s reference', async () => {
    await openCheck({}, [source, reference]);
    expect(screen.queryByTestId('check-reference')).toBeNull();
    expect(labels()).toEqual(['Source', 'Reference']);
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
  });

  it('starts with the site’s reference', async () => {
    expect((await startWith([source, reference])).referenceCopyId).toBe('cp2');
  });

  it('says when the site has no reference, and starts with none', async () => {
    await openCheck({}, [source]);
    expect(byId('check-reference-line').textContent).toBe('This site has no reference. Requests are saved as not compared.');
    cleanup();
    expect((await startWith([source])).referenceCopyId).toBeNull();
  });

  it('fills the request id prefix from the site’s reference', async () => {
    await openCheck({}, [source, reference]);
    expect((byId('check-opt-requestIdPrefix') as HTMLInputElement).value).toBe('TZDISA');
  });

  it('does not guess between two references: it says so and offers no start', async () => {
    const otherRef = copyRun({ id: 'cp6', connectorId: 'ms2', options: { role: 'reference', requestIdPrefix: 'X' } });
    await openCheck({}, [source, reference, otherRef]);
    expect(byId('check-references-many').textContent).toBe('This site has more than one reference. Remove all but one on the Sources tab, then start the check.');
    expect(byId('check-reference-line').textContent).not.toMatch(/Old warehouse|Second source/);
    fillGood();
    click('page-actions');
    expect(menuItems()).not.toContain('check-start');
  });

  it('offers no start while the reference has not finished, and says why', async () => {
    const reading = copyRun({ id: 'cp2', connectorId: 'ref', status: 'running', options: { role: 'reference', requestIdPrefix: 'TZDISA' } });
    await openCheck({}, [source, reading]);
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
    expect(byId('check-reference-waiting').textContent).toBe('The reference has not finished reading. A check can start once it has.');
    fillGood();
    click('page-actions');
    expect(menuItems()).not.toContain('check-start');
  });

  it('keeps Source choosable while a check runs, and shows the other source’s check', async () => {
    const live = checkRun({ status: 'running' });
    const done = checkRun({ id: 'ck2', copyId: 'cp5', status: 'completed', counts: { read: 7, saved: 7, held: 0, failed: 0, resources: 7, labels: {} } });
    await openCheck({ list: async () => [live, done], status: async (id) => (id === 'ck1' ? live : done) }, [source, second, reference]);
    expect((byId('check-source') as HTMLButtonElement).disabled).toBe(false);
    choose('check-source', 'cp5');
    await waitFor(() => expect(byId('check-status').textContent).toBe('Finished'));
    expect(byId('check-count-read').textContent).toMatch(/7/);
  });
});

// P8: a check on an OpenLDR v1 source. It is not compared, so the page names no reference and asks
// for the time zone only. Layer proven here: the page against a fake SDK, in jsdom. Not proven:
// that CE and the plugin accept the payload (the Rust tests pin what the plugin reads).
describe('a check on an OpenLDR v1 source (P8)', () => {
  const v1Options = { role: 'source', kind: 'openldr-v1', hasPatients: 'true', hasAst: 'true' } as never;
  const v1Source = copyRun({ id: 'cp1', connectorId: 'ms', options: v1Options });
  const lab = copyRun({ id: 'cp5', connectorId: 'ms2' });
  const SENTENCE = 'An OpenLDR v1 source is not compared.';
  const startFake = () => vi.fn(async (input: Parameters<FakeCheck['start']>[0]) => checkRun({ ...input, status: 'queued' }));

  it('shows a disabled Reference select that reads Not applicable', async () => {
    await openCheck({}, [v1Source]);
    expect(byId('check-reference-na').textContent).toBe('Not applicable');
    expect((byId('check-reference-na') as HTMLButtonElement).disabled).toBe(true);
    expect(byId('check-source-form').querySelector('label[for="check-reference-na"]')?.textContent).toBe('Reference');
    expect(pane().queryByTestId('check-reference-line')).toBeNull();
    expect(pane().queryByTestId('check-references-many')).toBeNull();
    expect(pane().queryByTestId('check-v1-not-compared')).toBeNull();
    expect(byId('check-source-form').textContent).not.toMatch(/no reference/i);
  });

  it('says it even if a reference is still on the list, and does not wait for it', async () => {
    const reading = copyRun({ id: 'cp2', connectorId: 'ref', status: 'running', options: { role: 'reference', requestIdPrefix: 'TZLAB' } });
    await openCheck({}, [v1Source, reading]);
    expect(byId('check-reference-na').textContent).toBe('Not applicable');
    expect(pane().queryByTestId('check-reference-waiting')).toBeNull();
    type('check-opt-tz', '+03:00');
    click('page-actions');
    expect(menuItems()).toContain('check-start');
  });

  it('asks for the time zone only, in the check settings', async () => {
    await openCheck({}, [v1Source]);
    byId('check-opt-tz');
    const labels = [...byId('check-form').querySelectorAll('label')].map((l) => l.textContent);
    expect(labels).toEqual(['UTC offset']);
    for (const gone of ['site', 'labCode', 'labName', 'requestIdPrefix', 'pocFormat']) expect(pane().queryByTestId(`check-opt-${gone}`), gone).toBeNull();
  });

  it('starts with kind and time zone, and no reference', async () => {
    const start = startFake();
    await openCheck({ start }, [v1Source]);
    type('check-opt-tz', '+03:00');
    click('page-actions');
    expect(menuItems()).toEqual(['check-start']);
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith({ copyId: 'cp1', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' } });
    await waitFor(() => expect(byId('check-status').textContent).toMatch(/Queued/));
  });

  it('sends no reference even when an old reference is on the list', async () => {
    const start = startFake();
    await openCheck({ start }, [v1Source, reference]);
    type('check-opt-tz', 'Z');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith({ copyId: 'cp1', referenceCopyId: null, options: { kind: 'openldr-v1', tz: 'Z' } });
  });

  it('offers no start until the time zone is right, and nothing else is needed', async () => {
    await openCheck({}, [v1Source]);
    // Opening the settings: with no time zone there is nothing to start.
    byId('check-opt-tz');
    click('page-actions');
    expect(menuItems()).toEqual([]);
    key('Escape');
    type('check-opt-tz', 'EAT');
    expect(byId('check-problem-tz')).toBeTruthy();
    type('check-opt-tz', '+03:00');
    click('page-actions');
    expect(menuItems()).toEqual(['check-start']);
  });

  it('starts again with the same two options', async () => {
    const done = checkRun({ status: 'completed', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' } });
    const start = startFake();
    await openCheck({ start, list: async () => [done], status: async () => done }, [v1Source]);
    click('page-actions');
    expect(menuItems()).toContain('check-restart');
    click('check-restart');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start).toHaveBeenCalledWith({ copyId: 'cp1', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' } });
  });

  it('leaves a lab-system source as it was: its reference, its options, and no kind', async () => {
    const start = startFake();
    await openCheck({ start }, [lab, reference]);
    expect(pane().queryByTestId('check-reference-na')).toBeNull();
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
    type('check-opt-labCode', 'TDS');
    type('check-opt-tz', '+03:00');
    type('check-opt-requestIdPrefix', 'TZLAB');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const sent = start.mock.calls[0]![0];
    expect(sent).toEqual({
      copyId: 'cp5', referenceCopyId: 'cp2',
      options: { site: 'tanzania', labCode: 'TDS', tz: '+03:00', requestIdPrefix: 'TZLAB', poc_format: 'facility_ward' },
    });
    expect(sent.options).not.toHaveProperty('kind');
  });

  it('follows the source picked: the sentence and the one field for a v1 source, the full form for a lab system', async () => {
    await openCheck({}, [v1Source, lab, reference]);
    expect(optionValues('check-source')).toEqual(['cp1', 'cp5']);
    expect(byId('check-reference-na')).toBeTruthy();
    choose('check-source', 'cp5');
    await waitFor(() => expect(pane().queryByTestId('check-reference-na')).toBeNull());
    expect(byId('check-reference-line').textContent).toBe('Old warehouse');
    expect(byId('check-opt-labCode')).toBeTruthy();
    choose('check-source', 'cp1');
    await waitFor(() => expect(byId('check-reference-na')).toBeTruthy());
    expect(pane().queryByTestId('check-opt-labCode')).toBeNull();
  });

  it('sends kind and time zone only after the picker goes from a lab-system source to an OpenLDR v1 source', async () => {
    const start = startFake();
    await openCheck({ start }, [v1Source, lab, reference]);
    choose('check-source', 'cp5');
    type('check-opt-labCode', 'TDS');
    type('check-opt-requestIdPrefix', 'TZLAB');
    key('Escape');
    await waitFor(() => expect(pane().queryByTestId('check-settings-sheet')).toBeNull());
    choose('check-source', 'cp1');
    await waitFor(() => expect(byId('check-reference-na')).toBeTruthy());
    type('check-opt-tz', '+03:00');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0]).toEqual({ copyId: 'cp1', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' } });
  });

  it('sends the lab-system options, with no kind, after the picker goes from an OpenLDR v1 source back to a lab-system source', async () => {
    const start = startFake();
    await openCheck({ start }, [v1Source, lab, reference]);
    type('check-opt-tz', '+03:00');
    key('Escape');
    await waitFor(() => expect(pane().queryByTestId('check-settings-sheet')).toBeNull());
    choose('check-source', 'cp5');
    await waitFor(() => expect(pane().queryByTestId('check-reference-na')).toBeNull());
    // Each source has its own options (final wave, I1): the time zone typed for the v1 source
    // is not this one's.
    expect((byId('check-opt-tz') as HTMLInputElement).value).toBe('');
    type('check-opt-tz', '+03:00');
    type('check-opt-labCode', 'TDS');
    type('check-opt-requestIdPrefix', 'TZLAB');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const sent = start.mock.calls[0]![0];
    expect(sent).toEqual({
      copyId: 'cp5', referenceCopyId: 'cp2',
      options: { site: 'tanzania', labCode: 'TDS', tz: '+03:00', requestIdPrefix: 'TZLAB', poc_format: 'facility_ward' },
    });
    expect(sent.options).not.toHaveProperty('kind');
  });

  it('shows the counts and only the labels the check gave, not compared and held by rules', async () => {
    const run = checkRun({ status: 'completed', referenceCopyId: null, options: { kind: 'openldr-v1', tz: '+03:00' },
      counts: { read: 100, saved: 90, held: 8, failed: 2, resources: 500, labels: { unchecked: 92, held_rules: 8 } } });
    await openCheck({ list: async () => [run], status: async () => run }, [v1Source]);
    expect(byId('check-count-read').textContent).toMatch(/100/);
    expect(byId('check-count-held').textContent).toMatch(/8/);
    expect(within(byId('check-labels')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Held by rules: 8']);
    expect(byId('check-run-context').textContent).toContain('KindOpenLDR v1');
    expect(byId('check-labels-v1').textContent).toBe('An OpenLDR v1 source is not compared.');
  });

  it('says in French and Portuguese that it is not compared', async () => {
    const { bundles } = await import('./i18n');
    expect(bundles.fr['check.v1NotCompared']).toBe('Une source OpenLDR v1 n’est pas comparée.');
    expect(bundles.pt['check.v1NotCompared']).toBe('Uma origem OpenLDR v1 não é comparada.');
  });
});

// The final fix wave. Layer proven here: the tab against a fake SDK in jsdom. Not proven: CE's
// answer to `fromStart`, which another hand is building; these tests use stand-ins for it.
describe('the Check tab: the final fix wave', () => {
  const second = copyRun({ id: 'cp5', connectorId: 'ms2' });
  // A reference of its own, with a made-up prefix.
  const ref = copyRun({ id: 'cp2', connectorId: 'ref', options: { role: 'reference', requestIdPrefix: 'TZLAB' } });
  const startFake = (over: Partial<CheckRun> = {}) => vi.fn(async (input: Parameters<FakeCheck['start']>[0] & { fromStart?: boolean }) => checkRun({ ...input, status: 'queued', ...over }));
  const sheetOpen = () => screen.queryByTestId('check-settings-sheet') !== null;
  const valueIn = (id: string) => (screen.getByTestId(id) as HTMLInputElement).value;

  // I1: the options belong to their source.
  it('starts a second source with none of the first source’s options, and only from Check settings', async () => {
    const run = checkRun({ status: 'completed', options: { site: 'tanzania', labCode: 'TDS', labName: 'Made up lab', tz: '+03:00', requestIdPrefix: 'TZLAB', poc_format: 'district_facility_ward' } });
    const start = startFake();
    await openCheck({ list: async () => [run], status: async () => run, start }, [source, second, ref]);
    expect(valueOf(byId('check-source'))).toBe('cp1');
    choose('check-source', 'cp5');
    await waitFor(() => expect(pane().queryByTestId('check-run')).toBeNull());
    // Start is in the page menu. With the lab code empty it opens Check settings and starts nothing.
    click('page-actions');
    expect(menuItems()).toContain('check-start');
    click('check-start');
    await waitFor(() => expect(sheetOpen()).toBe(true));
    expect(start).not.toHaveBeenCalled();
    expect(valueIn('check-opt-labCode')).toBe('');
    expect(valueIn('check-opt-labName')).toBe('');
    expect(valueIn('check-opt-tz')).toBe('');
    expect(valueOf(screen.getByTestId('check-opt-pocFormat'))).toBe('facility_ward');
    // The prefix still comes from the site's reference.
    expect(valueIn('check-opt-requestIdPrefix')).toBe('TZLAB');
    // The empty field says what is wrong.
    expect(screen.getByTestId('check-problem-labCode')).toBeTruthy();
    type('check-opt-labCode', 'MBY');
    type('check-opt-tz', 'Z');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0]).toEqual({
      copyId: 'cp5', referenceCopyId: 'cp2',
      options: { site: 'tanzania', labCode: 'MBY', tz: 'Z', requestIdPrefix: 'TZLAB', poc_format: 'facility_ward' },
    });
  });

  it('keeps what was typed for each source when the picker goes away and back', async () => {
    await openCheck({}, [source, second, ref]);
    type('check-opt-labCode', 'AAA');
    key('Escape');
    await waitFor(() => expect(sheetOpen()).toBe(false));
    choose('check-source', 'cp5');
    expect((byId('check-opt-labCode') as HTMLInputElement).value).toBe('');
    type('check-opt-labCode', 'BBB');
    key('Escape');
    await waitFor(() => expect(sheetOpen()).toBe(false));
    choose('check-source', 'cp1');
    expect((byId('check-opt-labCode') as HTMLInputElement).value).toBe('AAA');
  });

  it('shows the run’s lab code beside its time zone, on a phone too', async () => {
    const done = checkRun({ status: 'completed' });
    await openCheck({ list: async () => [done], status: async () => done });
    const line = byId('check-run-context');
    expect(line.textContent).toContain('TDS');
    expect(line.textContent).toContain('+03:00');
    expect(line.textContent).toContain('KindLab system');
    expect(screen.queryByTestId('check-labels-v1')).toBeNull();
    expect(line.className.split(/\s+/)).not.toContain('hidden');
  });

  // Design 11.1: a stopped or failed check carries on.
  for (const status of ['stopped', 'failed'] as const) {
    it(`offers Continue check and Start again from the first request on a ${status} run`, async () => {
      const was = checkRun({ status, counts: { ...checkRun().counts, read: 500 } });
      const start = startFake({ counts: { ...checkRun().counts, read: 500 } });
      await openCheck({ list: async () => [was], status: async () => was, start });
      click('page-actions');
      expect(menuItems()).toEqual(['check-settings', 'check-source-details', 'check-continue', 'check-restart']);
      expect(byId('check-continue').textContent).toBe('Continue check');
      expect(byId('check-restart').textContent).toBe('Start again from the first request');
      click('check-continue');
      await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
      expect(start.mock.calls[0]![0]).toEqual({ copyId: 'cp1', referenceCopyId: 'cp2', options: was.options });
      expect((await pane().findByTestId('check-start-outcome')).textContent).toBe('The check carried on from where it stopped. The requests read before are kept.');
    });
  }

  it('sends fromStart for Start again from the first request, and says the check began at the first request', async () => {
    const was = checkRun({ status: 'stopped' });
    const start = startFake({ counts: { ...checkRun().counts, read: 0 } });
    await openCheck({ list: async () => [was], status: async () => was, start });
    click('page-actions');
    click('check-restart');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0]).toEqual({ copyId: 'cp1', referenceCopyId: 'cp2', options: was.options, fromStart: true });
    expect((await pane().findByTestId('check-start-outcome')).textContent).toBe('The check began again at the first request.');
  });

  it('says the check began at the first request when CE did not carry it on', async () => {
    const was = checkRun({ status: 'stopped' });
    const start = startFake({ counts: { ...checkRun().counts, read: 0 } });
    await openCheck({ list: async () => [was], status: async () => was, start });
    click('page-actions');
    click('check-continue');
    expect((await pane().findByTestId('check-start-outcome')).textContent).toBe('The check began again at the first request.');
  });

  it('offers Start again, with no fromStart, on a finished run', async () => {
    const done = checkRun({ status: 'completed' });
    const start = startFake({ counts: { ...checkRun().counts, read: 0 } });
    await openCheck({ list: async () => [done], status: async () => done, start });
    click('page-actions');
    expect(menuItems()).toEqual(['check-settings', 'check-source-details', 'check-restart']);
    expect(byId('check-restart').textContent).toBe('Start again');
    click('check-restart');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0]).not.toHaveProperty('fromStart');
  });

  // P6 M3: a reference added elsewhere is used.
  it('reads the list once before a start, so a reference added elsewhere is used', async () => {
    let current = [source];
    const start = startFake();
    setupFake({ copies: [], copy: { list: async () => current }, check: { start } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await screen.findByTestId('check-panel');
    await waitFor(() => expect(pane().queryByTestId('check-loading')).toBeNull());
    fillGood();
    current = [source, reference];
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]![0].referenceCopyId).toBe('cp2');
  });

  it('does not start when the fresh list holds a reference that has not finished, and says why', async () => {
    let current = [source];
    const start = startFake();
    setupFake({ copies: [], copy: { list: async () => current }, check: { start } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(pane().queryByTestId('check-loading')).toBeNull());
    fillGood();
    current = [source, copyRun({ id: 'cp2', connectorId: 'ref', status: 'running', options: { role: 'reference', requestIdPrefix: 'TZLAB' } })];
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(byId('check-reference-waiting')).toBeTruthy());
    expect(start).not.toHaveBeenCalled();
  });

  // M9: no stripes that claim emptiness the tab does not know.
  it('draws no not-started stripes when the run list could not be read', async () => {
    await openCheck({ list: async () => { throw new Error('made up failure'); } });
    await findToast('made up failure');
    expect(pane().queryByTestId('check-not-started')).toBeNull();
  });

  // I2: a source that is gone is not offered, and the tab moves on.
  it('goes to the source that is left when the chosen one is removed, then to its empty state', async () => {
    let current = [source, second, reference];
    const run5 = checkRun({ id: 'ck5', copyId: 'cp5', status: 'completed' });
    setupFake({ copies: [], copy: { list: async () => current }, check: { list: async () => [run5], status: async () => run5 } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(valueOf(byId('check-source'))).toBe('cp5'));
    current = [source, reference];
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(valueOf(byId('check-source'))).toBe('cp1'));
    expect(optionValues('check-source')).toEqual(['cp1']);
    expect(pane().queryByTestId('check-run')).toBeNull();
    current = [reference];
    fireEvent.click(screen.getByTestId('tab-copy'));
    fireEvent.click(screen.getByTestId('tab-check'));
    await waitFor(() => expect(byId('check-none')).toBeTruthy());
    expect(screen.getByTestId('check-panel').textContent).not.toMatch(/cp5|cp1/);
  });
});

describe('the Check tab shows its errors as toasts', () => {
  it('says the tab could not load, in the empty state, when the lists could not be read', async () => {
    setupFake({ copies: [], copy: { list: async () => { throw new Error('copy store down'); } } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await screen.findByTestId('check-panel');
    await waitFor(() => expect(byId('check-none').textContent).toBe('This tab could not load.'));
    await findToast('copy store down');
  });

  it('keeps the no-source text for a tab that loaded and has nothing finished', async () => {
    await openCheck({}, [unfinished]);
    expect(byId('check-none').textContent).toMatch(/No source has finished yet/);
    expect(toastTexts()).toHaveLength(0);
  });

  it('raises one toast when the same load error comes back on each visit', async () => {
    await openCheck({ list: async () => { throw new Error('RUNS_DOWN'); } });
    await findToast('RUNS_DOWN');
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByTestId('tab-copy'));
      fireEvent.click(screen.getByTestId('tab-check'));
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(toastTexts().filter((t) => t.includes('RUNS_DOWN'))).toHaveLength(1);
  });

  it('raises a toast for each of two failed starts', async () => {
    await openCheck({ start: async () => { throw new Error('REFUSED'); } });
    fillGood();
    click('page-actions');
    click('check-start');
    await findToast('REFUSED');
    click('page-actions');
    click('check-start');
    await waitFor(() => expect(toastTexts().filter((t) => t.includes('REFUSED'))).toHaveLength(2));
  });

  it('shows the last error of a failed run as a toast, not a line on the tab', async () => {
    const failed = checkRun({ status: 'failed', lastError: 'DB_GONE' });
    await openCheck({ list: async () => [failed], status: async () => failed });
    await findToast('DB_GONE');
    expect(pane().queryByTestId('check-last-error')).toBeNull();
  });

  it('says the tab could not load under the form when the sources load but the runs do not', async () => {
    await openCheck({ list: async () => { throw new Error('RUNS_DOWN'); } });
    await findToast('RUNS_DOWN');
    expect(byId('check-load-failed').textContent).toBe('This tab could not load.');
    expect(pane().queryByTestId('check-not-started')).toBeNull();
  });
});

describe('an empty tab shows only its stripes, edge to edge', () => {
  it('bleeds the stripes on all four sides when no source has finished', async () => {
    await openCheck({}, [unfinished]);
    const cls = byId('check-none').className.split(' ');
    for (const c of ['-m-4']) expect(cls).toContain(c);
  });

  it('keeps the form and bleeds the stripes to the left, right and bottom when no check has started', async () => {
    await openCheck({ list: async () => [] });
    const cls = (await pane().findByTestId('check-not-started')).className.split(' ');
    for (const c of ['-mx-4', '-mb-4', '-mt-4']) expect(cls).toContain(c);
    expect(pane().getByTestId('check-source')).toBeTruthy();
  });

  it('keeps the form and bleeds the stripes when the runs could not load', async () => {
    await openCheck({ list: async () => { throw new Error('RUNS_DOWN2'); } });
    await findToast('RUNS_DOWN2');
    const cls = byId('check-load-failed').className.split(' ');
    for (const c of ['-mx-4', '-mb-4', '-mt-4']) expect(cls).toContain(c);
    expect(pane().getByTestId('check-source')).toBeTruthy();
  });
});
