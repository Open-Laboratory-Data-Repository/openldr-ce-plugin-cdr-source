import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMockOpenldr, type PluginCopyRun } from '@openldr/plugin-ui-sdk';
import { App } from './App';
import { formatTime, resetLocale } from './i18n';
import { blurToBody, chooseOption, findToast, focusOn, pressMenu, pressOutside, readOptions, toastTexts, valueOf } from './testing/ui';

// Layer proven here: the Copy tab's own logic against the SDK mock, in jsdom. Not proven: the
// real broker, the iframe sandbox, CSS layout at phone width, or a database. The browser check
// on a live CE covers those. The tab is a table of copies: New copy, in the page's one dots menu
// on the tab line, opens a sheet with the form; each row has its own dots menu. Radix draws
// menus, sheets and dialogs into document.body, so the tests look on the whole screen and press
// a dots menu button as a mouse does (testing/ui.ts).

type Copy = ReturnType<typeof createMockOpenldr>['imports']['copy'];

const PLUGIN = 'cdr-source';
const ms = { id: 'ms', name: 'Source SQL Server', type: 'microsoft-sql' };
const other = { id: 'ms2', name: 'Second source server', type: 'microsoft-sql' };
const GIB = 1024 * 1024 * 1024;

function copy(over: Partial<PluginCopyRun> = {}): PluginCopyRun {
  return {
    id: 'cp1', kind: 'copy', rev: 3, pluginId: PLUGIN, pluginVersion: '0.1.0', connectorId: 'ms', status: 'running',
    options: { dataDb: 'SrcData' }, pageSize: 500,
    sets: { requests: { keys: 1240500, rows: 6902113, bytes: Math.round(3.4 * GIB), skipped: 0, done: false } },
    setOrder: ['requests'], setSql: { requests: 'h1' }, waiting: null,
    startedAt: '2026-11-11T10:00:00.000Z', updatedAt: '2026-11-11T10:05:00.000Z', finishedAt: null, lastError: null, startedBy: 'admin',
    ...over,
  };
}

function setup(over: Partial<Copy> = {}, allowed = [ms]) {
  const o = createMockOpenldr({ pluginId: PLUGIN });
  Object.assign(o.imports, { allowed: async () => allowed });
  Object.assign(o.imports.copy, over);
  (window as unknown as { openldr: unknown }).openldr = o;
  return o;
}

const byId = (id: string) => screen.getByTestId(id);
const query = (id: string) => screen.queryByTestId(id);
const click = (id: string) => fireEvent.click(byId(id));
const type = (id: string, value: string) => fireEvent.input(byId(id), { target: { value } });
const disabled = (id: string) => (byId(id) as HTMLButtonElement).disabled;
const active = () => document.activeElement as HTMLElement | null;
const key = (k: string, shift = false) => fireEvent.keyDown(active() ?? document.body, { key: k, shiftKey: shift });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const menuItems = () => screen.queryAllByRole('menuitem').map((i) => i.getAttribute('data-testid'));

/** The page's one dots menu, on the tab line. */
const pageMenu = () => pressMenu(byId('page-actions'));
/** A copy row's own dots menu. */
const rowMenu = (id = 'cp1') => pressMenu(byId(`copy-menu-${id}`));
/** New copy, from the page menu: the sheet with the form. */
async function openNew() {
  // The tab publishes its items to the menu after it draws; wait for New copy to be there.
  await waitFor(() => expect(disabled('page-actions')).toBe(false));
  pageMenu();
  click('copy-new');
  await screen.findByTestId('copy-sheet');
}
/** The searchable connector choice in the sheet. */
function pickConnector(id: string) {
  click('copy-connector');
  click(`copy-connector-option-${id}`);
}
/** Start, from the sheet's own dots menu. */
function sheetStart() {
  pressMenu(byId('copy-sheet-actions'));
  click('copy-start');
}

/** Render the page and wait for the copy panel. */
async function openCopy() {
  render(<App pollMs={5} />);
  await screen.findByTestId('copy-panel');
}

beforeEach(() => {
  resetLocale();
  document.body.removeAttribute('data-openldr-ready');
});

describe('the page', () => {
  it('shows the page and starts a copy with the chosen connector and options', async () => {
    const started = copy({ status: 'queued', options: { dataDb: 'DataTwo', globalDb: 'GlobalTwo', dictDb: 'DictTwo' } });
    const start = vi.fn(async () => ({ run: started }));
    setup({ start, status: async () => started });
    await openCopy();
    // The studio's shell names the plugin; the page has no heading of its own.
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    await openNew();
    // With one free connector, it is chosen already.
    expect(byId('copy-connector').textContent).toContain('Source SQL Server');
    type('opt-dataDb', 'DataTwo');
    type('opt-globalDb', ' GlobalTwo ');
    type('opt-dictDb', 'DictTwo');
    pressMenu(byId('copy-sheet-actions'));
    expect(byId('copy-start').textContent).toBe('Start reading');
    click('copy-start');
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Queued/));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ connectorId: 'ms', options: { role: 'source', kind: 'lab-system', dataDb: 'DataTwo', globalDb: 'GlobalTwo', dictDb: 'DictTwo' } });
    // The sheet closes once the copy has started.
    await waitFor(() => expect(query('copy-sheet')).toBeNull());
  });

  it('lists each set with its requests, rows, size and state', async () => {
    const live = copy({
      sets: {
        requests: { keys: 1240500, rows: 6902113, bytes: Math.round(3.4 * GIB), skipped: 0, done: false },
        results: { keys: 0, rows: 0, bytes: 512, skipped: 0, done: false },
        older: { keys: 7, rows: 9, bytes: 1536, skipped: 0, done: true },
      },
      // The page shows sets in this order, not in the order of the object's keys.
      setOrder: ['older', 'requests', 'results'],
    });
    setup({ list: async () => [live], status: async () => live });
    await openCopy();
    rowMenu();
    click('copy-open');
    const rows = within(await screen.findByTestId('copy-sets')).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.getAttribute('data-set'))).toEqual(['older', 'requests', 'results']);
    const req = byId('copy-set-requests');
    expect(req.textContent).toContain('1,240,500');
    expect(req.textContent).toContain('6,902,113');
    expect(req.textContent).toContain('3.4 GiB');
    expect(req.textContent).toMatch(/Reading/);
    expect(byId('copy-set-older').textContent).toContain('1.5 KiB');
    expect(byId('copy-set-older').textContent).toMatch(/Done/);
    expect(byId('copy-set-results').textContent).toContain('512 B');
    expect(byId('copy-set-results').textContent).toMatch(/Not started/);
    // The row counts the requests set alone. The other sets are not added to it.
    expect(byId('copy-requests-cp1').textContent).toBe('1,240,500');
    // The sets table has the studio's pagination.
    expect(byId('copy-sets-pages-range').textContent).toBe('1 to 3 of 3');
    // I4: on a phone the sheet scrolls, not the table in it.
    const wrap = byId('copy-sets').parentElement!.className.split(/\s+/);
    expect(wrap).toContain('sm:max-h-[24rem]');
    expect(wrap).not.toContain('max-h-[24rem]');
  });

  it('shows when a live copy started, so a read of two days explains itself', async () => {
    const live = copy({ status: 'running', startedAt: '2026-11-18T07:22:00.000Z', sets: { requests: { keys: 10, rows: 40, bytes: 1, skipped: 0, done: false } } });
    const done = copy({ id: 'cp2', connectorId: 'ref', status: 'completed', startedAt: '2026-11-18T05:00:00.000Z' });
    setup({ list: async () => [live, done], status: async () => live });
    await openCopy();
    expect((await screen.findByTestId('copy-started-cp1')).textContent).toBe(`Started ${formatTime('2026-11-18T07:22:00.000Z')}`);
    // A finished copy has its last update; its start adds nothing to why it took long.
    expect(screen.queryByTestId('copy-started-cp2')).toBeNull();
    rowMenu();
    click('copy-open');
    expect((await screen.findByTestId('copy-started')).textContent).toBe(`Started ${formatTime('2026-11-18T07:22:00.000Z')}`);
  });

  it('shows how far a running copy is, the time left, and each set read of its count', async () => {
    const live = {
      ...copy({
        sets: {
          parameters: { keys: 1547, rows: 1547, bytes: 100, skipped: 0, done: true },
          requests: { keys: 1240500, rows: 6902113, bytes: Math.round(3.4 * GIB), skipped: 0, done: false },
        },
        setOrder: ['parameters', 'requests'],
      }),
      // As a CE that counts sends them. The SDK on CE main does not type them yet.
      estimate: { done: 1242047, total: 2327622, percent: (100 * 1242047) / 2327622, secondsLeft: 3 * 3600 + 5 * 60 },
    };
    (live.sets.requests as unknown as Record<string, unknown>).total = 2326075;
    setup({ list: async () => [live as PluginCopyRun], status: async () => live as PluginCopyRun });
    await openCopy();
    const row = await screen.findByTestId('copy-progress-cp1');
    expect(row.textContent).toBe('53% of 2,327,622 keys, about 3 h 5 min left');
    expect(within(row).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('53');
    rowMenu();
    click('copy-open');
    expect((await screen.findByTestId('copy-progress')).textContent).toBe('53% of 2,327,622 keys, about 3 h 5 min left');
    // A set still being read shows its keys of its count. A done set shows its keys alone.
    expect(byId('copy-set-keys-requests').textContent).toBe('1,240,500 of 2,326,075');
    expect(byId('copy-set-keys-parameters').textContent).toBe('1,547');
  });

  it('shows no time left for a stopped copy, and no progress for a completed one or a CE that does not count', async () => {
    const est = { done: 50, total: 200, percent: 25, secondsLeft: null };
    const stopped = { ...copy({ id: 'cp1', status: 'stopped' }), estimate: est };
    const completed = { ...copy({ id: 'cp2', status: 'completed', connectorId: 'ms2' }), estimate: { ...est, percent: 100 } };
    const old = copy({ id: 'cp3', connectorId: 'ms2' });
    const all = [stopped, completed, old] as PluginCopyRun[];
    setup({ list: async () => all, status: async (id: string) => all.find((c) => c.id === id)! } as Partial<Copy>, [ms, other]);
    await openCopy();
    expect((await screen.findByTestId('copy-progress-cp1')).textContent).toBe('25% of 200 keys');
    expect(query('copy-progress-cp2')).toBeNull();
    expect(query('copy-progress-cp3')).toBeNull();
  });

  it('says when the time left is not known yet', async () => {
    const live = { ...copy(), estimate: { done: 5, total: 10, percent: 50, secondsLeft: null } };
    setup({ list: async () => [live as PluginCopyRun], status: async () => live as PluginCopyRun });
    await openCopy();
    expect((await screen.findByTestId('copy-progress-cp1')).textContent).toBe('50% of 10 keys, time left not known yet');
  });

  it('counts requests from the requests set, not from the dictionaries', async () => {
    const done = copy({
      status: 'completed',
      sets: {
        parameters: { keys: 1547, rows: 1547, bytes: 100, skipped: 0, done: true },
        requests: { keys: 23000, rows: 400000, bytes: 4096, skipped: 0, done: true },
      },
      setOrder: ['parameters', 'requests'],
    });
    setup({ list: async () => [done], status: async () => done });
    await openCopy();
    expect(byId('copy-requests-cp1').textContent).toBe('23,000');
    expect(within(byId('copy-table')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(
      ['Connector', 'Role', 'Kind', 'Status', 'Requests', 'Rows', 'Size', 'Last update', 'Source or reference actions'],
    );
  });

  it('calls the total keys when the copy has no requests set', async () => {
    // Rewritten for the table: a copy with no requests set shows no request count, not its keys.
    const done = copy({
      status: 'completed',
      sets: { parameters: { keys: 1547, rows: 1547, bytes: 100, skipped: 0, done: true } },
      setOrder: ['parameters'],
    });
    setup({ list: async () => [done], status: async () => done });
    await openCopy();
    expect(byId('copy-requests-cp1').textContent).toBe('');
  });

  // demo.4 item 9: a copy cut by a crash carried on by itself, and only Audit showed the cut. CE
  // hands each run its interruptions; the row and the run's sheet now say so.
  it('says a copy was interrupted, on its row and in its sheet, and nothing for one never cut', async () => {
    const cut = copy({ interruptions: [{ id: 'i1', at: '2026-11-11T10:02:00.000Z', cause: 'server-restart', phase: null, resumedAt: '2026-11-11T10:04:00.000Z', resumedBy: 'self', continuedAs: null }] } as never);
    setup({ list: async () => [cut, copy({ id: 'cp2' })], status: async () => cut });
    await openCopy();
    expect(byId('copy-cuts-cp1').textContent).toBe('Interrupted once');
    expect(screen.queryByTestId('copy-cuts-cp2')).toBeNull();
    rowMenu();
    click('copy-open');
    expect((await screen.findByTestId('copy-cuts')).textContent).toBe('Interrupted once');
  });

  it('shows the waiting line with the try count and the last error', async () => {
    const waiting = copy({
      status: 'waiting',
      waiting: { since: '2026-11-11T10:04:00.000Z', attempt: 4, error: 'Connection lost - read ECONNRESET' },
    });
    setup({ list: async () => [waiting], status: async () => waiting });
    await openCopy();
    const status = byId('copy-status-cp1').textContent ?? '';
    expect(status).toMatch(/Waiting for the database/);
    expect(status).toMatch(/try again by itself/);
    const line = byId('copy-waiting-cp1').textContent ?? '';
    expect(line).toContain('4');
    expect(line).toContain(new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date('2026-11-11T10:04:00.000Z')));
    expect(byId('copy-last-error-cp1').textContent).toContain('Connection lost - read ECONNRESET');
    // The page is not given the wait length, so it shows no countdown.
    expect(screen.queryByText(/Next try/)).toBeNull();
    // A waiting copy is alive: its error is drawn quietly, not as an error, and its set is waiting.
    expect(byId('copy-last-error-cp1').getAttribute('data-tone')).toBe('muted');
    rowMenu();
    click('copy-open');
    expect((await screen.findByTestId('copy-set-requests')).textContent).toMatch(/Waiting/);
  });

  it('Stop calls stop; Delete is disabled while the copy is active', async () => {
    const live = copy();
    let current = live;
    const stop = vi.fn(async () => (current = { ...live, status: 'stopping' }));
    const remove = vi.fn();
    setup({ list: async () => [live], status: async () => current, stop, remove });
    await openCopy();
    rowMenu();
    // An item the server would refuse is not offered.
    expect(menuItems()).toEqual(['copy-open', 'copy-stop']);
    click('copy-stop');
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Stopping/));
    expect(stop).toHaveBeenCalledWith('cp1');
    // Stopping: nothing can be stopped again or deleted yet.
    rowMenu();
    expect(menuItems()).toEqual(['copy-open']);
    expect(remove).not.toHaveBeenCalled();
  });

  it('Delete asks for the plugin id and calls remove only when it matches', async () => {
    const done = copy({ status: 'completed', sets: { requests: { keys: 10, rows: 40, bytes: 2048, skipped: 0, done: true } } });
    let current: PluginCopyRun | null = done;
    const remove = vi.fn(async () => (current = { ...done, status: 'deleting' }));
    setup({ list: async () => [done], status: async () => current, remove });
    await openCopy();
    rowMenu();
    expect(menuItems()).toEqual(['copy-open', 'copy-readagain', 'copy-delete']);
    click('copy-delete');
    const dialog = byId('copy-delete-dialog');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.textContent).toContain(PLUGIN);
    expect(dialog.textContent).toContain('Rows: 40');
    // The step names the connector whose copy goes.
    expect(dialog.textContent).toContain('Source SQL Server');
    expect(disabled('copy-delete-confirm')).toBe(true);
    type('copy-delete-input', 'cdr');
    expect(disabled('copy-delete-confirm')).toBe(true);
    click('copy-delete-confirm');
    expect(remove).not.toHaveBeenCalled();
    type('copy-delete-input', PLUGIN);
    expect(disabled('copy-delete-confirm')).toBe(false);
    click('copy-delete-confirm');
    await waitFor(() => expect(remove).toHaveBeenCalledWith('cp1'));
    expect(query('copy-delete-dialog')).toBeNull();
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Removing/));
    // The server finishes the delete and the record goes. The page then says so.
    current = null;
    expect((await screen.findByTestId('copy-deleted')).textContent).toMatch(/was removed/);
    expect(query('copy-row-cp1')).toBeNull();
  });

  it('Cancel closes the delete step without calling remove', async () => {
    const done = copy({ status: 'stopped' });
    const remove = vi.fn();
    setup({ list: async () => [done], status: async () => done, remove });
    await openCopy();
    rowMenu();
    click('copy-delete');
    type('copy-delete-input', PLUGIN);
    click('copy-delete-cancel');
    expect(query('copy-delete-dialog')).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it('shows the stored options read-only while a copy is active', async () => {
    // Rewritten: Open shows a copy read-only; once stopped, Read again starts it with those options.
    const live = copy({ options: { dataDb: 'LabData', globalDb: 'LabGlobal', dictDb: 'LabDict' } });
    let current = live;
    const stop = vi.fn(async () => (current = { ...live, status: 'stopped' }));
    const start = vi.fn(async () => ({ run: { ...live, status: 'queued' as const } }));
    setup({ list: async () => [live], status: async () => current, stop, start });
    await openCopy();
    rowMenu();
    click('copy-open');
    const data = (await screen.findByTestId('opt-dataDb')) as HTMLInputElement;
    expect(data.value).toBe('LabData');
    expect(data.readOnly).toBe(true);
    expect((byId('opt-globalDb') as HTMLInputElement).value).toBe('LabGlobal');
    expect((byId('opt-dictDb') as HTMLInputElement).value).toBe('LabDict');
    expect((byId('opt-globalDb') as HTMLInputElement).readOnly).toBe(true);
    expect(byId('copy-locked').textContent).toMatch(/Stop it to change them/);
    key('Escape');
    await waitFor(() => expect(query('copy-sheet')).toBeNull());
    rowMenu();
    click('copy-stop');
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Stopped/));
    rowMenu();
    click('copy-readagain');
    await waitFor(() => expect(start).toHaveBeenCalledWith({ connectorId: 'ms', options: { dataDb: 'LabData', globalDb: 'LabGlobal', dictDb: 'LabDict' } }));
  });

  it('asks before reading a changed set again, and sends reread only on yes', async () => {
    const stopped = copy({ status: 'stopped', options: { dataDb: 'SrcData', dictDb: 'NewDict' } });
    let current = stopped;
    const start = vi.fn()
      .mockResolvedValueOnce({ changedSets: ['requests'] })
      .mockResolvedValueOnce({ changedSets: ['requests'] })
      .mockImplementationOnce(async () => ({ run: (current = copy({ status: 'queued', options: { dataDb: 'SrcData', dictDb: 'NewDict' } })) }));
    setup({ list: async () => [stopped], status: async () => current, start });
    await openCopy();
    rowMenu();
    click('copy-readagain');
    const dialog = await screen.findByTestId('copy-reread-dialog');
    expect(dialog.textContent).toContain('These will be read again from the start: requests');
    // No: nothing is sent again, and the copy is left as it was.
    click('copy-reread-no');
    expect(query('copy-reread-dialog')).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenLastCalledWith({ connectorId: 'ms', options: { dataDb: 'SrcData', dictDb: 'NewDict' } });
    expect(byId('copy-status-cp1').textContent).toMatch(/Stopped/);
    // Ask again, and say yes this time.
    rowMenu();
    click('copy-readagain');
    await screen.findByTestId('copy-reread-dialog');
    click('copy-reread-yes');
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Queued/));
    expect(start).toHaveBeenCalledTimes(3);
    expect(start.mock.calls[1]![0]).not.toHaveProperty('reread');
    expect(start).toHaveBeenLastCalledWith({ connectorId: 'ms', options: { dataDb: 'SrcData', dictDb: 'NewDict' }, reread: true });
  });

  it('warns when keys were skipped', async () => {
    const done = copy({
      status: 'completed',
      sets: {
        requests: { keys: 900, rows: 4000, bytes: 4096, skipped: 1234, done: true },
        other: { keys: 5, rows: 5, bytes: 10, skipped: 2, done: true },
      },
      setOrder: ['requests', 'other'],
    });
    setup({ list: async () => [done], status: async () => done });
    await openCopy();
    // Finished with keys left out is never shown as a clean finish.
    expect(byId('copy-status-cp1').textContent).toMatch(/left out/);
    rowMenu();
    click('copy-open');
    const warning = await screen.findByTestId('copy-skipped');
    expect(warning.textContent).toContain('1,236');
    expect(warning.getAttribute('role')).toBe('status');
  });

  it('reads right at a count of 1', async () => {
    const done = copy({ status: 'completed', sets: { requests: { keys: 1, rows: 1, bytes: 1, skipped: 1, done: true } } });
    setup({ list: async () => [done], status: async () => done });
    await openCopy();
    expect(byId('copy-requests-cp1').textContent).toBe('1');
    rowMenu();
    click('copy-open');
    expect((await screen.findByTestId('copy-skipped')).textContent).toMatch(/^Keys left out: 1\./);
    key('Escape');
    await waitFor(() => expect(query('copy-sheet')).toBeNull());
    rowMenu();
    click('copy-delete');
    expect(byId('copy-delete-dialog').textContent).toContain('Rows: 1.');
  });

  it('shows no warning when nothing was skipped', async () => {
    const done = copy({ status: 'completed', sets: { requests: { keys: 900, rows: 4000, bytes: 4096, skipped: 0, done: true } } });
    setup({ list: async () => [done], status: async () => done });
    await openCopy();
    rowMenu();
    click('copy-open');
    await screen.findByTestId('copy-sets');
    expect(query('copy-skipped')).toBeNull();
  });

  it('shows why a copy could not start', async () => {
    setup({ start: async () => { throw new Error('copy cp1 is being deleted'); } });
    await openCopy();
    await openNew();
    sheetStart();
    await findToast('copy cp1 is being deleted');
    expect(screen.queryByTestId('copy-start-error')).toBeNull();
    // The sheet stays open, so the form can be fixed.
    expect(byId('copy-sheet')).toBeTruthy();
  });
});

describe('reading the copy', () => {
  it('stops reading once the copy reaches a final status', async () => {
    let current = copy();
    const status = vi.fn(async () => current);
    setup({ list: async () => [current], status });
    await openCopy();
    await waitFor(() => expect(status).toHaveBeenCalled());
    current = copy({ status: 'completed' });
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Finished/));
    const calls = status.mock.calls.length;
    await act(() => pause(40));
    expect(status.mock.calls.length).toBe(calls);
  });

  it('drops an answer that was asked for before Stop was pressed', async () => {
    const live = copy();
    let release: (r: unknown) => void = () => {};
    const slow = new Promise((resolve) => { release = resolve; });
    // Later reads never answer, so nothing else can correct the status during the test.
    const status = vi.fn().mockReturnValueOnce(slow).mockReturnValue(new Promise(() => {}));
    setup({ list: async () => [live], status, stop: async () => ({ ...live, status: 'stopping' }) });
    await openCopy();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    rowMenu();
    click('copy-stop');
    await waitFor(() => expect(byId('copy-status-cp1').textContent).toMatch(/Stopping/));
    await act(async () => { release(live); await pause(30); }); // the old answer still says running
    expect(byId('copy-status-cp1').textContent).toMatch(/Stopping/);
  });

  it('shows the connectors even when the copy list cannot be read', async () => {
    setup({ list: async () => { throw new Error('copy store down'); } });
    await openCopy();
    await findToast('copy store down');
    expect(query('source-none')).toBeNull();
    await openNew();
    click('copy-connector');
    expect(byId('copy-connector-option-ms')).toBeTruthy();
  });
});

describe('R35: a yes to read again sends exactly what was asked', () => {
  it('locks the picker and the form while the start call is out and the step is open, and the yes resends the first values', async () => {
    let answer: (v: unknown) => void = () => {};
    const start = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
      .mockResolvedValueOnce({ run: copy({ status: 'queued', options: { dictDb: 'NewDict' } }) });
    setup({ start, status: async () => copy({ status: 'queued' }) }, [ms, other]);
    await openCopy();
    await openNew();
    pickConnector('ms');
    type('opt-dictDb', 'NewDict');
    sheetStart();
    // The call is out: the form and the picker do not take input.
    expect((byId('opt-dictDb') as HTMLInputElement).readOnly).toBe(true);
    type('opt-dictDb', 'OtherDict');
    expect(disabled('copy-connector')).toBe(true);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await act(async () => { answer({ changedSets: ['requests'] }); });
    await screen.findByTestId('copy-reread-dialog');
    // The step is open: the same holds.
    expect((byId('opt-dictDb') as HTMLInputElement).readOnly).toBe(true);
    expect(disabled('copy-connector')).toBe(true);
    type('opt-dictDb', 'OtherDict');
    click('copy-reread-yes');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith({ connectorId: 'ms', options: { role: 'source', kind: 'lab-system', dictDb: 'NewDict' }, reread: true });
  });
});

describe('two connectors', () => {
  // M4. Spec 9.2: to copy two databases, make two connectors. One live copy must not hide the other.
  it("while one copy is live, another connector can be picked to see or start its copy", async () => {
    // Rewritten for the table: both copies are rows, and the live one is read again.
    const live = copy();
    const second = copy({ id: 'cp2', connectorId: 'ms2', status: 'stopped', options: { dataDb: 'OtherData' } });
    const status = vi.fn(async (id: string) => (id === 'cp2' ? second : live));
    const start = vi.fn(async () => ({ run: { ...second, status: 'queued' as const } }));
    setup({ list: async () => [live, second], status, start }, [ms, other]);
    await openCopy();
    expect(byId('copy-status-cp1').textContent).toMatch(/Reading/);
    expect(byId('copy-status-cp2').textContent).toMatch(/Stopped/);
    await waitFor(() => expect(status).toHaveBeenCalledWith('cp1'));
    expect(status).not.toHaveBeenCalledWith('cp2');
    rowMenu('cp2');
    click('copy-readagain');
    await waitFor(() => expect(start).toHaveBeenCalledWith({ connectorId: 'ms2', options: { dataDb: 'OtherData' } }));
    await waitFor(() => expect(byId('copy-status-cp2').textContent).toMatch(/Queued/));
    expect(byId('copy-status-cp1').textContent).toMatch(/Reading/);
  });
});

describe('the dots menu and the sets table', () => {
  it('closes the dots menu when neither item can be used any more', async () => {
    // Rewritten: a row menu drops Stop once the copy is stopping elsewhere; Open stays.
    const live = copy();
    let current = live;
    setup({ list: async () => [live], status: async () => current });
    await openCopy();
    rowMenu();
    expect(menuItems()).toEqual(['copy-open', 'copy-stop']);
    // Another process asks the copy to stop: Stop can no longer be used.
    current = { ...live, status: 'stopping' };
    await waitFor(() => expect(menuItems()).toEqual(['copy-open']));
  });

  it('puts State second, so it is on screen on a phone', async () => {
    setup({ list: async () => [copy()], status: async () => copy() });
    await openCopy();
    rowMenu();
    click('copy-open');
    const heads = within(await screen.findByTestId('copy-sets')).getAllByRole('columnheader').map((th) => th.textContent);
    expect(heads[0]).toBe('Set');
    expect(heads[1]).toBe('State');
    const cells = within(byId('copy-set-requests')).getAllByRole('cell').map((td) => td.textContent);
    expect(cells[0]).toBe('requests');
    expect(cells[1]).toMatch(/Reading/);
    expect(cells[2]).toBe('1,240,500');
  });
});

describe('R36: a confirm step is modal', () => {
  it('the read-again step takes focus, keeps Tab inside, closes on Escape and gives focus back to the Start menu button', async () => {
    const stopped = copy({ status: 'stopped' });
    setup({ list: async () => [stopped], status: async () => stopped, start: async () => ({ changedSets: ['requests'] }) });
    await openCopy();
    rowMenu();
    click('copy-readagain');
    const dialog = await screen.findByTestId('copy-reread-dialog');
    await waitFor(() => expect(dialog.contains(active())).toBe(true));
    // Everything behind the step is out of reach.
    expect(byId('copy-main').hasAttribute('inert')).toBe(true);
    const no = byId('copy-reread-no');
    const yes = byId('copy-reread-yes');
    yes.focus();
    key('Tab');
    expect(active()).toBe(no);
    key('Tab', true);
    expect(active()).toBe(yes);
    key('Escape');
    await waitFor(() => expect(query('copy-reread-dialog')).toBeNull());
    expect(byId('copy-main').hasAttribute('inert')).toBe(false);
    // Back to the menu of the row it was asked from.
    await waitFor(() => expect(active()).toBe(byId('copy-menu-cp1')));
  });

  it('the delete step takes focus, keeps Tab inside, locks the picker, and gives focus back to the dots button', async () => {
    const done = copy({ status: 'completed', sets: { requests: { keys: 10, rows: 40, bytes: 2048, skipped: 0, done: true } } });
    const remove = vi.fn();
    setup({ list: async () => [done], status: async () => done, remove }, [ms, other]);
    await openCopy();
    rowMenu();
    click('copy-delete');
    const dialog = byId('copy-delete-dialog');
    await waitFor(() => expect(active()).toBe(byId('copy-delete-input')));
    expect(byId('copy-main').hasAttribute('inert')).toBe(true);
    // The confirm button is disabled, so the cancel button is the last stop. Tab wraps both ways.
    byId('copy-delete-cancel').focus();
    key('Tab');
    expect(active()).toBe(byId('copy-delete-input'));
    key('Tab', true);
    expect(active()).toBe(byId('copy-delete-cancel'));
    expect(dialog.contains(active())).toBe(true);
    // No New copy can start behind the step.
    expect(disabled('page-actions')).toBe(true);
    expect(byId('copy-delete-dialog').textContent).toContain('Source SQL Server');
    key('Escape');
    await waitFor(() => expect(query('copy-delete-dialog')).toBeNull());
    await waitFor(() => expect(active()).toBe(byId('copy-menu-cp1')));
    expect(remove).not.toHaveBeenCalled();
  });
});

// The page menu and a row menu are told apart by their names.
const PAGE_MENU = 'Page actions';
const ROW_MENU = 'Source or reference actions';
const menuNamed = (name: string) => screen.queryByRole('menu', { name });

describe('spec 4.6: Start copy sits in a dots menu', () => {
  // Rewritten for one menu on the tab line: New copy there, Start in the sheet's own menu.
  it('has no plain Start button; the menu button sits in the picker row and is off until a connector is picked', async () => {
    setup();
    await openCopy();
    expect(query('copy-start')).toBeNull();
    const button = byId('page-actions');
    expect(button.getAttribute('aria-label')).toBe(PAGE_MENU);
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // The menu sits on the tab line.
    expect(byId('tab-bar').contains(button)).toBe(true);
    pageMenu();
    // P6: one item on this tab.
    expect(within(menuNamed(PAGE_MENU)!).getAllByRole('menuitem').map((i) => i.getAttribute('data-testid'))).toEqual(['copy-new']);
    // Focus moves to the item.
    expect(active()).toBe(byId('copy-new'));
    click('copy-new');
    await screen.findByTestId('copy-sheet');
    // R3: no Start until the form is right; Check connection is there once a connector is picked.
    pressMenu(byId('copy-sheet-actions'));
    expect(menuItems()).toEqual(['diag-run', 'copy-start']);
  });

  it('names the item Continue copy when a copy exists and is not live', async () => {
    // Rewritten: a copy that exists and is not live offers Read again in its row's menu.
    const stopped = copy({ status: 'stopped' });
    setup({ list: async () => [stopped], status: async () => stopped });
    await openCopy();
    rowMenu();
    expect(byId('copy-readagain').textContent).toBe('Read again');
  });

  // K15: the tab's one item is always on. With every connector taken, the sheet says so in place
  // of the connector list, and nothing can be started. The sentence on the tab stays.
  it('keeps the page menu on while every connector holds a source or reference, and the item opens the sheet', async () => {
    setup({ list: async () => [copy()], status: async () => copy() });
    await openCopy();
    await waitFor(() => expect(byId('copy-all-taken').textContent).toMatch(/already holds a source or reference/));
    await waitFor(() => expect(disabled('page-actions')).toBe(false));
    pageMenu();
    expect(menuItems()).toEqual(['copy-new']);
    click('copy-new');
    const sheet = await screen.findByTestId('copy-sheet');
    expect(within(sheet).getByRole('heading').textContent).toBe('Add source or reference');
    // The picker's list is not there. The sentence is, whole.
    expect(query('copy-connector')).toBeNull();
    expect(byId('copy-no-free').textContent).toBe('Every allowed connector already holds a source or the reference. Remove one, or allow another connector: open Settings, then Connectors, and in its row menu choose Plugin access.');
    // Nothing else is asked, and nothing can be started.
    expect(query('opt-role')).toBeNull();
    expect(disabled('copy-sheet-actions')).toBe(true);
  });

  it('offers the connector list, not that sentence, while a connector is free', async () => {
    setup({ list: async () => [copy()], status: async () => copy() }, [ms, other]);
    await openCopy();
    await openNew();
    expect(query('copy-no-free')).toBeNull();
    expect(query('copy-connector')).toBeTruthy();
  });

  it('with no connector allowed at all, the sheet says what to do about that, not that all are taken', async () => {
    setup({}, []);
    await openCopy();
    await waitFor(() => expect(disabled('page-actions')).toBe(false));
    pageMenu();
    click('copy-new');
    await screen.findByTestId('copy-sheet');
    expect(byId('copy-no-free').textContent).toMatch(/^No connector is allowed for this plugin yet\./);
    expect(byId('copy-no-free').textContent).not.toMatch(/Every allowed connector/);
  });

  it('with the allowed list failing to load, the sheet shows the load error, not that every connector is taken', async () => {
    setup({}, []);
    (window as unknown as { openldr: { imports: { allowed: () => Promise<never> } } }).openldr.imports.allowed = async () => { throw new Error('allowed list refused'); };
    await openCopy();
    await findToast(/allowed list refused/);
    await waitFor(() => expect(disabled('page-actions')).toBe(false));
    pageMenu();
    click('copy-new');
    await screen.findByTestId('copy-sheet');
    expect(byId('copy-no-free').textContent).toMatch(/allowed list refused/);
    expect(byId('copy-no-free').textContent).not.toMatch(/Every allowed connector|No connector is allowed/);
  });

  it('says the no-free-connector sentence in French and Portuguese', async () => {
    const { bundles } = await import('./i18n');
    expect(bundles.fr['copy.noFreeConnector']).toMatch(/Chaque connecteur autorisé contient déjà une source ou la référence\..*Paramètres.*Connecteurs.*Accès des plugins/);
    expect(bundles.pt['copy.noFreeConnector']).toMatch(/Cada conector autorizado já contém uma origem ou a referência\..*Definições.*Conectores.*Acesso de plugins/);
  });

  it('R3: an open menu closes, and its button is off, once the item cannot be used', async () => {
    // Rewritten: in the sheet's menu, Start goes once the form is wrong; Check connection stays.
    setup();
    await openCopy();
    await openNew();
    pressMenu(byId('copy-sheet-actions'));
    expect(menuItems()).toEqual(['diag-run', 'copy-start']);
    type('opt-dataDb', 'not a name');
    await waitFor(() => expect(menuItems()).toEqual(['diag-run']));
  });

  it('R3: when focus is in a field as the menu closes, it stays in the field', async () => {
    setup();
    await openCopy();
    await openNew();
    pressMenu(byId('copy-sheet-actions'));
    const field = byId('opt-dataDb');
    focusOn(field);
    type('opt-dataDb', 'not a name');
    await waitFor(() => expect(menuNamed(PAGE_MENU)).toBeNull());
    expect(active()).toBe(field);
  });

  it('choosing the item calls start with the form, closes the menu and gives focus to its button', async () => {
    const start = vi.fn(async () => { throw new Error('no room on the disk'); });
    setup({ start });
    await openCopy();
    await openNew();
    const focus = vi.spyOn(byId('copy-sheet-actions'), 'focus');
    sheetStart();
    expect(screen.queryAllByRole('menu')).toHaveLength(0);
    expect(byId('copy-sheet-actions').getAttribute('aria-expanded')).toBe('false');
    expect(focus).toHaveBeenCalled();
    await findToast('The reading could not start');
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ connectorId: 'ms', options: { role: 'source', kind: 'lab-system' } });
  });

  it('says Starting… in a status line while the start call is out, and nothing once it settles', async () => {
    type Answer = { run?: PluginCopyRun; changedSets?: string[] };
    let settle = { resolve: (_v: Answer) => {}, reject: (_e: unknown) => {} };
    const start = vi.fn(() => new Promise<Answer>((resolve, reject) => { settle = { resolve, reject }; }));
    setup({ start, status: async () => copy({ status: 'queued' }) });
    await openCopy();
    await openNew();
    const line = () => byId('copy-starting');
    expect(line().getAttribute('role')).toBe('status');
    expect(line().textContent).toBe('');
    // A call that fails.
    sheetStart();
    expect(line().textContent).toBe('Starting…');
    // The list is read again first (P6 fix 1), so the call goes out a moment later.
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await act(async () => { settle.reject(new Error('no room on the disk')); });
    await findToast('The reading could not start');
    expect(line().textContent).toBe('');
    // A call that works: the sheet closes.
    sheetStart();
    expect(line().textContent).toBe('Starting…');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await act(async () => { settle.resolve({ run: copy({ status: 'queued' }) }); });
    await waitFor(() => expect(query('copy-sheet')).toBeNull());
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('Tab closes an open Start menu', async () => {
    setup();
    await openCopy();
    // The tab publishes its one item after it draws.
    await waitFor(() => expect(disabled('page-actions')).toBe(false));
    pageMenu();
    expect(active()).toBe(byId('copy-new'));
    // Not asserted: where Tab then moves focus. jsdom has no Tab default action; the browser moves it.
    key('Tab');
    expect(menuNamed(PAGE_MENU)).toBeNull();
    expect(byId('page-actions').getAttribute('aria-expanded')).toBe('false');
    pageMenu();
    key('Tab', true);
    expect(menuNamed(PAGE_MENU)).toBeNull();
  });

  it('Tab closes an open card menu', async () => {
    const stopped = copy({ status: 'stopped' });
    setup({ list: async () => [stopped], status: async () => stopped });
    await openCopy();
    rowMenu();
    expect(menuNamed(ROW_MENU)).toBeTruthy();
    key('Tab');
    expect(menuNamed(ROW_MENU)).toBeNull();
    expect(byId('copy-menu-cp1').getAttribute('aria-expanded')).toBe('false');
  });

  it('an open menu does not take the arrow keys or Escape from a field', async () => {
    setup();
    await openCopy();
    await openNew();
    pressMenu(byId('copy-sheet-actions'));
    const from = byId('opt-dictDb');
    focusOn(from);
    // fireEvent returns false when a listener called preventDefault. Escape here closes the sheet,
    // which is the sheet's own key, so only the arrows are checked.
    expect(fireEvent.keyDown(from, { key: 'ArrowDown' })).toBe(true);
    expect(active()).toBe(from);
    expect(fireEvent.keyDown(from, { key: 'ArrowUp' })).toBe(true);
    expect(active()).toBe(from);
  });

  it('Escape restores focus, and the arrow keys stay on the one item', async () => {
    // P6: the page menu holds one item on this tab, so the arrows loop back to it.
    setup();
    await openCopy();
    pageMenu();
    expect(active()).toBe(byId('copy-new'));
    key('ArrowDown');
    await waitFor(() => expect(active()).toBe(byId('copy-new')));
    key('ArrowUp');
    await waitFor(() => expect(active()).toBe(byId('copy-new')));
    key('Escape');
    expect(menuNamed(PAGE_MENU)).toBeNull();
    expect(active()).toBe(byId('page-actions'));
  });

  it('a click outside closes the menu', async () => {
    setup();
    await openCopy();
    pageMenu();
    expect(menuNamed(PAGE_MENU)).toBeTruthy();
    // Radix listens for a press outside from the tick after the menu opens.
    await act(() => pause(5));
    pressOutside(byId('copy-panel'));
    expect(menuNamed(PAGE_MENU)).toBeNull();
  });

  it('never has both menus open: opening one closes the other', async () => {
    const stopped = copy({ status: 'stopped' });
    setup({ list: async () => [stopped], status: async () => stopped }, [ms, other]);
    await openCopy();
    rowMenu();
    expect(menuNamed(ROW_MENU)).toBeTruthy();
    await act(() => pause(5));
    pageMenu();
    expect(menuNamed(ROW_MENU)).toBeNull();
    expect(byId('copy-menu-cp1').getAttribute('aria-expanded')).toBe('false');
    expect(menuNamed(PAGE_MENU)).toBeTruthy();
    await act(() => pause(5));
    rowMenu();
    expect(menuNamed(PAGE_MENU)).toBeNull();
    expect(byId('page-actions').getAttribute('aria-expanded')).toBe('false');
    expect(menuNamed(ROW_MENU)).toBeTruthy();
  });

  it('Escape closes an open menu while focus is on the page body, for both menus', async () => {
    const stopped = copy({ status: 'stopped' });
    setup({ list: async () => [stopped], status: async () => stopped }, [ms, other]);
    await openCopy();
    // The menu's button is on one render after the panel draws.
    await waitFor(() => expect(disabled('page-actions')).toBe(false));
    pageMenu();
    blurToBody();
    expect(active()).toBe(document.body);
    key('Escape');
    expect(menuNamed(PAGE_MENU)).toBeNull();
    expect(active()).toBe(byId('page-actions'));
    rowMenu();
    blurToBody();
    expect(active()).toBe(document.body);
    key('Escape');
    expect(menuNamed(ROW_MENU)).toBeNull();
    expect(active()).toBe(byId('copy-menu-cp1'));
  });
});

describe('R33: focus after a start call', () => {
  type Answer = { run?: PluginCopyRun; changedSets?: string[] };
  function pendingStart() {
    let settle = { resolve: (_v: Answer) => {}, reject: (_e: unknown) => {} };
    const start = vi.fn(() => new Promise<Answer>((resolve, reject) => { settle = { resolve, reject }; }));
    return { start, settle: () => settle };
  }

  it('a start that works: focus goes to the status line, because the Start menu button is off for the live copy', async () => {
    // Rewritten: the sheet closes and focus goes back to the page menu's button.
    const call = pendingStart();
    setup({ status: async () => copy({ status: 'queued' }), start: call.start }, [ms, other]);
    await openCopy();
    await openNew();
    pickConnector('ms');
    sheetStart();
    await waitFor(() => expect(call.start).toHaveBeenCalledTimes(1));
    await act(async () => { call.settle().resolve({ run: copy({ status: 'queued' }) }); });
    await waitFor(() => expect(query('copy-sheet')).toBeNull());
    await waitFor(() => expect(active()).toBe(byId('page-actions')));
  });

  it('a start that fails: focus goes back to the Start menu button', async () => {
    const call = pendingStart();
    setup({ start: call.start });
    await openCopy();
    await openNew();
    sheetStart();
    await waitFor(() => expect(call.start).toHaveBeenCalledTimes(1));
    await act(async () => { call.settle().reject(new Error('no room on the disk')); });
    await findToast('The reading could not start');
    await waitFor(() => expect(active()).toBe(byId('copy-sheet-actions')));
  });
});

describe('the three database names', () => {
  it('starts with all three empty and sends no option when none is filled in', async () => {
    const started = copy({ status: 'queued', options: {} });
    const start = vi.fn(async () => ({ run: started }));
    setup({ start, status: async () => started });
    await openCopy();
    await openNew();
    for (const id of ['opt-dataDb', 'opt-globalDb', 'opt-dictDb']) {
      expect((byId(id) as HTMLInputElement).value).toBe('');
    }
    sheetStart();
    // P6: role and kind are always sent; no database option is.
    await waitFor(() => expect(start).toHaveBeenCalledWith({ connectorId: 'ms', options: { role: 'source', kind: 'lab-system' } }));
  });

  it('names a bad database name under its field and keeps Start off until it is fixed', async () => {
    setup();
    await openCopy();
    await openNew();
    type('opt-globalDb', 'a b');
    expect(byId('problem-globalDb').textContent).toMatch(/letters, digits and _ only/);
    expect(byId('opt-globalDb').getAttribute('aria-invalid')).toBe('true');
    pressMenu(byId('copy-sheet-actions'));
    expect(menuItems()).toEqual(['diag-run']);
    key('Escape');
    type('opt-globalDb', 'Global_1');
    expect(query('problem-globalDb')).toBeNull();
    pressMenu(byId('copy-sheet-actions'));
    expect(menuItems()).toEqual(['diag-run', 'copy-start']);
  });

  it('marks the page ready once the first load settles', async () => {
    setup();
    await openCopy();
    await waitFor(() => expect(document.body.getAttribute('data-openldr-ready')).toBe('1'));
  });

  it('follows the host language: the title stays CDR source and the menu is named in French', async () => {
    // Rewritten: the page has no title of its own; the menu is named in French.
    const o = createMockOpenldr({ pluginId: PLUGIN, locale: 'fr' });
    Object.assign(o.imports, { allowed: async () => [ms] });
    (window as unknown as { openldr: unknown }).openldr = o;
    await openCopy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(byId('page-actions').getAttribute('aria-label')).toBe('Actions de la page');
  });
});

describe('the role of a source or reference', () => {
  it('is a source by default and sends role and kind', async () => {
    const start = vi.fn(async () => ({ run: copy({ status: 'queued', options: {} }) }));
    setup({ start, status: async () => copy({ status: 'queued', options: {} }) });
    await openCopy();
    await openNew();
    expect(valueOf(byId('opt-role'))).toBe('source');
    expect(query('opt-v1Db')).toBeNull();
    expect(query('opt-requestIdPrefix')).toBeNull();
    // P6: the role's choices are the two plain words; the line above the table says which is which.
    expect(readOptions(byId('opt-role')).map(([, text]) => text)).toEqual(['Source', 'Reference']);
    expect(byId('copy-sheet').textContent).not.toMatch(/Lab system, to import|OpenLDR v1, to compare|the old repository’s records/);
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledWith({ connectorId: 'ms', options: { role: 'source', kind: 'lab-system' } }));
  });

  it('a reference hides the three source names and sends role, kind, v1Db and the prefix', async () => {
    const start = vi.fn(async () => ({ run: copy({ status: 'queued', options: { role: 'reference', requestIdPrefix: 'TZDISA', v1Db: 'OldData' } }) }));
    setup({ start, status: async () => null });
    await openCopy();
    await openNew();
    type('opt-dataDb', 'Typed_before');
    chooseOption(byId('opt-role'), 'reference');
    for (const id of ['opt-dataDb', 'opt-globalDb', 'opt-dictDb']) expect(query(id)).toBeNull();
    // No prefix is fine (a v1 of bare lab numbers). A prefix that is not letters or digits is
    // refused, and Start is not offered until it is fixed.
    expect(query('problem-requestIdPrefix')).toBeNull();
    type('opt-requestIdPrefix', 'TZ-1');
    expect(byId('problem-requestIdPrefix').textContent).toMatch(/Up to 32 letters or digits/);
    pressMenu(byId('copy-sheet-actions'));
    expect(menuItems()).toEqual(['diag-run']);
    key('Escape');
    type('opt-requestIdPrefix', 'TZDISA');
    type('opt-v1Db', 'OldData');
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledWith({ connectorId: 'ms', options: { role: 'reference', kind: 'openldr-v1', requestIdPrefix: 'TZDISA', v1Db: 'OldData' } }));
  });

  it('shows a stored reference as one, read-only while it is live', async () => {
    const live = copy({ options: { role: 'reference', requestIdPrefix: 'TZDISA' }, sets: { twins: { keys: 812, rows: 900, bytes: 1, skipped: 0, done: false } }, setOrder: ['twins'] });
    setup({ list: async () => [live], status: async () => live });
    await openCopy();
    expect(byId('copy-role-cp1').textContent).toBe('Reference');
    expect(byId('copy-kind-cp1').textContent).toBe('OpenLDR v1');
    // A reference's requests are its twins.
    expect(byId('copy-requests-cp1').textContent).toBe('812');
    rowMenu();
    click('copy-open');
    expect(valueOf(await screen.findByTestId('opt-role'))).toBe('reference');
    expect((byId('opt-role') as HTMLButtonElement).disabled).toBe(true);
    expect((byId('opt-requestIdPrefix') as HTMLInputElement).value).toBe('TZDISA');
    expect((byId('opt-requestIdPrefix') as HTMLInputElement).readOnly).toBe(true);
    expect(query('opt-dataDb')).toBeNull();
  });
});

describe('the table of copies and the sheet (fix round 1)', () => {
  it('draws the empty state with what a source is, when there is none yet', async () => {
    setup();
    await openCopy();
    expect(byId('copy-empty').textContent).toMatch(/No source or reference yet.*own disk.*finished source/);
    expect(query('copy-table')).toBeNull();
    expect(query('copy-intro')).toBeNull();
  });

  it('forty connectors cost one row of the form, and can be searched', async () => {
    const forty = Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, name: `Lab server ${i}`, type: i === 7 ? 'postgres' : 'microsoft-sql' }));
    setup({}, forty);
    await openCopy();
    await openNew();
    // One control, not forty.
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(within(byId('copy-form')).getAllByTestId('copy-connector')).toHaveLength(1);
    click('copy-connector');
    expect(screen.queryAllByTestId(/^copy-connector-option-/)).toHaveLength(40);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search connectors' }), { target: { value: 'server 12' } });
    expect(screen.queryAllByTestId(/^copy-connector-option-/).map((o) => o.getAttribute('data-testid'))).toEqual(['copy-connector-option-c12']);
    // The type is searched too, and shown as secondary text.
    fireEvent.change(screen.getByRole('textbox', { name: 'Search connectors' }), { target: { value: 'postgres' } });
    const only = screen.getAllByTestId(/^copy-connector-option-/);
    expect(only.map((o) => o.getAttribute('data-testid'))).toEqual(['copy-connector-option-c7']);
    expect(only[0]!.textContent).toBe('Lab server 7postgres');
    click('copy-connector-option-c7');
    expect(byId('copy-connector').textContent).toContain('Lab server 7');
  });

  it('offers only connectors that hold no copy yet', async () => {
    setup({ list: async () => [copy({ status: 'completed' })], status: async () => copy({ status: 'completed' }) }, [ms, other]);
    await openCopy();
    await openNew();
    click('copy-connector');
    expect(screen.queryAllByTestId(/^copy-connector-option-/).map((o) => o.getAttribute('data-testid'))).toEqual(['copy-connector-option-ms2']);
  });

  it('holds exactly one dots menu outside sheets and rows, and no heading with the plugin name', async () => {
    const stopped = copy({ status: 'stopped' });
    setup({ list: async () => [stopped], status: async () => stopped }, [ms, other]);
    await openCopy();
    for (const tab of ['check', 'held', 'copy']) {
      fireEvent.click(byId(`tab-${tab}`));
      await screen.findByTestId(`${tab}-panel`);
    }
    const menus = [...document.querySelectorAll('[aria-haspopup="menu"]')]
      .filter((b) => !b.closest('[role="dialog"]') && !b.closest('tbody'));
    expect(menus.map((b) => b.getAttribute('data-testid'))).toEqual(['page-actions']);
    expect(screen.queryAllByRole('heading').filter((h) => /CDR source/.test(h.textContent ?? ''))).toHaveLength(0);
  });

  it('paginates the table of copies', async () => {
    const many = Array.from({ length: 30 }, (_, i) => copy({ id: `k${i}`, connectorId: `c${i}`, status: 'completed' }));
    const allowed = many.map((c) => ({ id: c.connectorId, name: `Lab ${c.connectorId}`, type: 'microsoft-sql' }));
    setup({ list: async () => many, status: async () => null }, allowed);
    await openCopy();
    expect(within(byId('copy-table')).getAllByRole('row').slice(1)).toHaveLength(25);
    expect(byId('copy-pages-range').textContent).toBe('1 to 25 of 30');
    click('copy-pages-next');
    expect(within(byId('copy-table')).getAllByRole('row').slice(1)).toHaveLength(5);
  });
});

// P6 removed Choose connector: the tab's one item is Add source or reference, and a row's own
// menu opens what a connector holds. The P6 block below pins the one item.

// P5: one pair of names on the whole page, said once where a person first meets them.
describe('Source and Reference on the Copy tab (P5)', () => {
  it('badges each row Source or Reference, under the line that says which is which', async () => {
    const src = copy({ status: 'completed' });
    const ref = copy({ id: 'cp2', connectorId: 'ms2', status: 'completed', options: { role: 'reference', requestIdPrefix: 'TZDISA' } });
    setup({ list: async () => [src, ref] }, [ms, other]);
    await openCopy();
    expect(byId('copy-role-cp1').textContent).toBe('Source');
    expect(byId('copy-role-cp2').textContent).toBe('Reference');
    // P6: the operator's model, said once.
    expect(byId('copy-intro').textContent).toBe('A source holds records that are imported, from a lab system or from OpenLDR v1. The reference holds OpenLDR v1’s records, which each lab-system source is compared with. A site has any number of sources and at most one reference. Each connector holds one.');
  });
});

// P6: the operator's model. One table of sources and the reference, one Add item in the page
// menu, and a sheet that asks for the connector, the role, the kind, then the kind's settings.
describe('sources and one reference (P6)', () => {
  const src = copy({ status: 'completed' });
  const refRow = copy({ id: 'cp2', connectorId: 'ms2', status: 'completed', options: { role: 'reference', requestIdPrefix: 'TZDISA' } });
  const third = { id: 'ms3', name: 'Third server', type: 'microsoft-sql' };
  const labels = () => [...byId('copy-form').querySelectorAll('label')].map((l) => l.textContent);
  const optionState = (trigger: string) => {
    fireEvent.click(byId(trigger));
    const out = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((o) => [o.getAttribute('data-value'), o.textContent, o.hasAttribute('data-disabled')]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    return out;
  };

  it('has the columns Connector, Role, Kind, Status, Requests, Rows, Size and Last update', async () => {
    setup({ list: async () => [src, refRow] }, [ms, other]);
    await openCopy();
    const heads = within(byId('copy-table')).getAllByRole('columnheader').map((h) => h.textContent);
    expect(heads).toEqual(['Connector', 'Role', 'Kind', 'Status', 'Requests', 'Rows', 'Size', 'Last update', 'Source or reference actions']);
  });

  it('shows a row made before kinds as Lab system for a source and OpenLDR v1 for a reference', async () => {
    setup({ list: async () => [src, refRow] }, [ms, other]);
    await openCopy();
    expect([byId('copy-role-cp1').textContent, byId('copy-kind-cp1').textContent]).toEqual(['Source', 'Lab system']);
    expect([byId('copy-role-cp2').textContent, byId('copy-kind-cp2').textContent]).toEqual(['Reference', 'OpenLDR v1']);
  });

  it('holds one item in the page menu, Add source or reference', async () => {
    setup({ list: async () => [src] }, [ms, other]);
    await openCopy();
    await waitFor(() => expect(disabled('page-actions')).toBe(false));
    pageMenu();
    expect(menuItems()).toEqual(['copy-new']);
    expect(screen.getByTestId('copy-new').textContent).toBe('Add source or reference');
  });

  it('asks for the connector, the role, the kind, then the kind’s settings, in that order', async () => {
    setup({}, [ms, other]);
    await openCopy();
    await openNew();
    expect(labels()).toEqual(['Connector']);
    pickConnector('ms');
    expect(labels()).toEqual(['Connector', 'Role', 'Kind', 'Data database', 'Global database', 'Dictionary database']);
    expect(within(byId('copy-sheet')).getByRole('heading').textContent).toBe('Add source or reference');
    chooseOption(byId('opt-role'), 'reference');
    expect(labels()).toEqual(['Connector', 'Role', 'Kind', 'Reference database', 'Request id prefix']);
  });

  it('offers a source Lab system and OpenLDR v1, both choosable on a site with no reference (P8)', async () => {
    setup();
    await openCopy();
    await openNew();
    pickConnector('ms');
    expect(valueOf(byId('opt-kind'))).toBe('lab-system');
    expect(optionState('opt-kind')).toEqual([['lab-system', 'Lab system', false], ['openldr-v1', 'OpenLDR v1', false]]);
    // Nothing says it is coming later, and no line says why: nothing is forbidden.
    expect(query('opt-kind-why')).toBeNull();
    expect(document.body.textContent).not.toMatch(/coming next/i);
    expect(optionState('opt-role')).toEqual([['source', 'Source', false], ['reference', 'Reference', false]]);
    expect(query('opt-role-why')).toBeNull();
    chooseOption(byId('opt-kind'), 'openldr-v1');
    expect(valueOf(byId('opt-kind'))).toBe('openldr-v1');
  });

  it('offers a reference OpenLDR v1 only', async () => {
    setup();
    await openCopy();
    await openNew();
    pickConnector('ms');
    chooseOption(byId('opt-role'), 'reference');
    expect(valueOf(byId('opt-kind'))).toBe('openldr-v1');
    expect(optionState('opt-kind')).toEqual([['openldr-v1', 'OpenLDR v1', false]]);
    expect(query('opt-kind-why')).toBeNull();
  });

  it('with a reference on the site, Reference is not choosable and the lines say why', async () => {
    setup({ list: async () => [src, refRow] }, [ms, other, third]);
    await openCopy();
    await openNew();
    pickConnector('ms3');
    expect(optionState('opt-role')).toEqual([['source', 'Source', false], ['reference', 'Reference', true]]);
    expect(byId('opt-role-why').textContent).toBe('There is already a reference. A site has at most one.');
    expect(byId('opt-kind-why').textContent).toBe('A reference exists, so a source cannot be OpenLDR v1.');
    // P8: shown and not choosable. A press on it changes nothing.
    expect(optionState('opt-kind')).toEqual([['lab-system', 'Lab system', false], ['openldr-v1', 'OpenLDR v1', true]]);
    fireEvent.click(byId('opt-kind'));
    const v1 = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.getAttribute('data-value') === 'openldr-v1')!;
    fireEvent.click(v1);
    expect(valueOf(byId('opt-kind'))).toBe('lab-system');
  });

  it('with an OpenLDR v1 source on the site, Reference is not choosable and the line says why', async () => {
    const v1Source = copy({ status: 'completed', options: { role: 'source', kind: 'openldr-v1' } });
    setup({ list: async () => [v1Source] }, [ms, other]);
    await openCopy();
    expect(byId('copy-kind-cp1').textContent).toBe('OpenLDR v1');
    await openNew();
    pickConnector('ms2');
    expect(optionState('opt-role')).toEqual([['source', 'Source', false], ['reference', 'Reference', true]]);
    expect(byId('opt-role-why').textContent).toBe('A source is OpenLDR v1, so the site can have no reference.');
  });

  it('sends role, kind, then the kind’s own options', async () => {
    const start = vi.fn(async () => ({ run: copy({ status: 'queued' }) }));
    setup({ start, status: async () => null });
    await openCopy();
    await openNew();
    pickConnector('ms');
    type('opt-dataDb', 'SrcData');
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const sent = (start.mock.calls[0] as unknown as [{ options: Record<string, string> }])[0].options;
    expect(Object.keys(sent)).toEqual(['role', 'kind', 'dataDb']);
    expect(sent).toEqual({ role: 'source', kind: 'lab-system', dataDb: 'SrcData' });
  });

  it('names a row’s actions Open, Read again, Stop and Remove, and its states as a source’s', async () => {
    const live = copy({ id: 'cp3', connectorId: 'ms2', status: 'running' });
    setup({ list: async () => [src, live], status: async () => live }, [ms, other]);
    await openCopy();
    rowMenu('cp1');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Open', 'Read again', 'Remove']);
    key('Escape');
    rowMenu('cp3');
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Open', 'Stop']);
    key('Escape');
    expect(byId('copy-status-cp1').textContent).toBe('Finished');
    expect(byId('copy-status-cp3').textContent).toBe('Reading');
  });

  it('opens a row in a sheet titled by its role and connector', async () => {
    setup({ list: async () => [src, refRow] }, [ms, other]);
    await openCopy();
    rowMenu('cp2');
    click('copy-open');
    const sheet = await screen.findByTestId('copy-sheet');
    expect(within(sheet).getByRole('heading').textContent).toBe('Reference: Second source server');
    expect(valueOf(byId('opt-kind'))).toBe('openldr-v1');
  });

  // P6 fix 1, I1: the rules are tested against a fresh list before a read starts.
  describe('the rules hold against a fresh list', () => {
    /** The list as the page first reads it, then the list a second tab has since made. */
    const staleThen = (first: PluginCopyRun[], later: PluginCopyRun[] | 'fails') => {
      let calls = 0;
      return vi.fn(async () => {
        calls += 1;
        if (calls === 1) return first;
        if (later === 'fails') throw new Error('LIST_DOWN');
        return later;
      });
    };
    async function startReferenceOn(list: ReturnType<typeof staleThen>) {
      const start = vi.fn(async () => ({ run: copy({ id: 'cp9', connectorId: 'ms3', status: 'queued', options: { role: 'reference', requestIdPrefix: 'X' } }) }));
      setup({ list, start, status: async () => null }, [ms, other, third]);
      await openCopy();
      await openNew();
      pickConnector('ms3');
      chooseOption(byId('opt-role'), 'reference');
      type('opt-requestIdPrefix', 'TZDISA');
      sheetStart();
      return start;
    }

    it('does not start a second reference that another tab added, says why, and refreshes the table', async () => {
      const start = await startReferenceOn(staleThen([src], [src, refRow]));
      await findToast('There is already a reference. A site has at most one.');
      expect(start).not.toHaveBeenCalled();
      // The table behind the sheet was read again.
      expect(byId('copy-row-cp2')).toBeTruthy();
    });

    it('does not start a reference beside an OpenLDR v1 source that another tab added', async () => {
      const v1Source = copy({ id: 'cp7', connectorId: 'ms2', status: 'completed', options: { role: 'source', kind: 'openldr-v1' } });
      const start = await startReferenceOn(staleThen([src], [src, v1Source]));
      await findToast('A source is OpenLDR v1, so the site can have no reference.');
      expect(start).not.toHaveBeenCalled();
    });

    it('does not start when the list cannot be read, and says so', async () => {
      const start = await startReferenceOn(staleThen([src], 'fails'));
      await findToast('The list of sources could not be read, so nothing was started. Try again.');
      expect(start).not.toHaveBeenCalled();
    });

    it('shows the could-not-read toast again on a second press that fails the same way', async () => {
      let calls = 0;
      // The list call takes a moment, as a real one does: the note is dropped, then set again ~100 ms later.
      const list = vi.fn(async () => { calls += 1; if (calls === 1) return [src]; await pause(100); throw new Error('LIST_DOWN'); });
      const start = await startReferenceOn(list as unknown as ReturnType<typeof staleThen>);
      const note = 'The list of sources could not be read, so nothing was started. Try again.';
      await findToast(note);
      await waitFor(() => expect(byId('copy-starting').textContent).toBe(''));
      sheetStart();
      await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
      // Long enough for sonner to remove the dismissed toast: it waits two frames, then 200 ms.
      // Short steps, so React draws between them; one long act would hold every draw to its end.
      for (let i = 0; i < 10; i++) await act(() => pause(100));
      expect(toastTexts().filter((t) => t.includes(note))).toHaveLength(1);
      expect(start).not.toHaveBeenCalled();
    });

    it('starts as before when the fresh list still allows it', async () => {
      const start = await startReferenceOn(staleThen([src], [src]));
      await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    });

    // M15: the refusal belongs to the sheet it was made in.
    it('drops the refused rule note when its sheet closes', async () => {
      await startReferenceOn(staleThen([src], [src, refRow]));
      await findToast('There is already a reference.');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByTestId('copy-sheet')).toBeNull());
      await waitFor(() => expect(toastTexts().filter((t) => t.includes('There is already a reference.'))).toHaveLength(0));
    });

    it('says the unreadable-list sentence in French and Portuguese', async () => {
      for (const [locale, text] of [['fr', /liste des sources/], ['pt', /lista de origens/]] as const) {
        const { bundles } = await import('./i18n');
        expect(bundles[locale]['copy.listUnreadable']).toMatch(text);
        expect(bundles[locale]['copy.listUnreadable']).not.toBe(bundles.en['copy.listUnreadable']);
      }
    });
  });

  // K12: the row menu is the last column, and stays in view when the table scrolls sideways.
  it('keeps the row menu in view: its header and cell stick to the right edge with a background', async () => {
    setup({ list: async () => [src, refRow] }, [ms, other]);
    await openCopy();
    const heads = within(byId('copy-table')).getAllByRole('columnheader');
    const lastHead = heads[heads.length - 1]!;
    const cell = byId('copy-menu-cp1').closest('td')!;
    for (const el of [lastHead, cell]) {
      expect(el.className).toMatch(/\bsticky\b/);
      expect(el.className).toMatch(/\bright-0\b/);
      expect(el.className).toMatch(/\bbg-background\b/);
    }
  });
});

// P8: OpenLDR v1 as a source kind. The sheet asks for its own three settings, and a read of it
// is tested against a fresh list as any other. Layer proven here: the page against the SDK mock
// in jsdom. Not proven: that the plugin accepts these options (the Rust tests do) or a real read.
describe('an OpenLDR v1 source (P8)', () => {
  const src = copy({ status: 'completed' });
  const refRow = copy({ id: 'cp2', connectorId: 'ms2', status: 'completed', options: { role: 'reference', requestIdPrefix: 'TZLAB' } });
  const labels = () => [...byId('copy-form').querySelectorAll('label')].map((l) => l.textContent);
  const optionState = (trigger: string) => {
    fireEvent.click(byId(trigger));
    const out = [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((o) => [o.getAttribute('data-value'), o.textContent, o.hasAttribute('data-disabled')]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    return out;
  };
  const checked = (id: string) => byId(id).getAttribute('aria-checked');
  async function pickV1() {
    await openCopy();
    await openNew();
    pickConnector('ms');
    chooseOption(byId('opt-kind'), 'openldr-v1');
  }
  const sentOptions = (start: ReturnType<typeof vi.fn>) => (start.mock.calls[0] as unknown as [{ connectorId: string; options: Record<string, unknown> }])[0];

  it('asks for Database and two switches, and none of the lab-system settings', async () => {
    setup();
    await pickV1();
    expect(labels()).toEqual(['Connector', 'Role', 'Kind', 'Database', 'Patients table', 'ASTResults table']);
    for (const gone of ['opt-dataDb', 'opt-globalDb', 'opt-dictDb', 'opt-v1Db', 'opt-requestIdPrefix']) expect(query(gone), gone).toBeNull();
  });

  it('draws Database as text with the placeholder OpenLDRData and its help', async () => {
    setup();
    await pickV1();
    const input = byId('opt-database') as HTMLInputElement;
    expect(input.tagName).toBe('INPUT');
    expect(input.type).toBe('text');
    expect(input.placeholder).toBe('OpenLDRData');
    expect(input.value).toBe('');
    expect(byId('copy-form').textContent).toContain('The name of the OpenLDR v1 database. Leave empty to use OpenLDRData.');
  });

  it('draws each table as a switch that is on, with its help', async () => {
    setup();
    await pickV1();
    for (const id of ['opt-hasPatients', 'opt-hasAst']) {
      expect(byId(id).getAttribute('role')).toBe('switch');
      expect(checked(id)).toBe('true');
    }
    const text = byId('copy-form').textContent ?? '';
    expect(text).toContain('Turn off when this database has no Patients table.');
    expect(text).toContain('Turn off when this database has no ASTResults table.');
    // The label names the switch.
    expect(byId('opt-hasPatients').id).toBe('copy-opt-hasPatients');
    expect(within(byId('copy-form')).getByLabelText('Patients table')).toBe(byId('opt-hasPatients'));
    expect(within(byId('copy-form')).getByLabelText('ASTResults table')).toBe(byId('opt-hasAst'));
  });

  it('puts the label left and the input right, as the rest of the sheet does', async () => {
    setup();
    await pickV1();
    expect(byId('copy-form').className).toMatch(/grid-cols-\[/);
    for (const [label, control] of [['Database', 'opt-database'], ['Patients table', 'opt-hasPatients'], ['ASTResults table', 'opt-hasAst']] as const) {
      const l = [...byId('copy-form').querySelectorAll('label')].find((x) => x.textContent === label)!;
      expect(l.nextElementSibling!.contains(byId(control)), label).toBe(true);
    }
  });

  it('starts with role, kind and both switches on, and no database when none is typed', async () => {
    const start = vi.fn(async () => ({ run: copy({ status: 'queued', options: { role: 'source', kind: 'openldr-v1' } }) }));
    setup({ start, status: async () => null });
    await pickV1();
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    const call = sentOptions(start);
    expect(call.options).toEqual({ role: 'source', kind: 'openldr-v1', hasPatients: 'true', hasAst: 'true' });
    expect(Object.keys(call.options)).toEqual(['role', 'kind', 'hasPatients', 'hasAst']);
  });

  const COMBOS: Array<[boolean, boolean]> = [[true, true], [true, false], [false, true], [false, false]];
  for (const database of ['', ' V1Data ']) {
    for (const [hasPatients, hasAst] of COMBOS) {
      it(`sends hasPatients ${hasPatients} and hasAst ${hasAst} ${database ? 'with' : 'without'} a database name`, async () => {
        const start = vi.fn(async () => ({ run: copy({ status: 'queued' }) }));
        setup({ start, status: async () => null });
        await pickV1();
        if (database) type('opt-database', database);
        if (!hasPatients) click('opt-hasPatients');
        if (!hasAst) click('opt-hasAst');
        expect(checked('opt-hasPatients')).toBe(String(hasPatients));
        expect(checked('opt-hasAst')).toBe(String(hasAst));
        sheetStart();
        await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
        expect(sentOptions(start)).toEqual({
          connectorId: 'ms',
          options: { role: 'source', kind: 'openldr-v1', ...(database ? { database: 'V1Data' } : {}), hasPatients: String(hasPatients), hasAst: String(hasAst) },
        });
      });
    }
  }

  it('sends only the lab-system options after Kind goes to OpenLDR v1 and back', async () => {
    const start = vi.fn(async () => ({ run: copy({ status: 'queued' }) }));
    setup({ start, status: async () => null });
    await pickV1();
    type('opt-database', 'V1Data');
    click('opt-hasAst');
    chooseOption(byId('opt-kind'), 'lab-system');
    type('opt-dataDb', 'SrcData');
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(sentOptions(start)).toEqual({ connectorId: 'ms', options: { role: 'source', kind: 'lab-system', dataDb: 'SrcData' } });
  });

  it('sends only the OpenLDR v1 options after Kind goes from lab system to OpenLDR v1', async () => {
    const start = vi.fn(async () => ({ run: copy({ status: 'queued' }) }));
    setup({ start, status: async () => null });
    await openCopy();
    await openNew();
    pickConnector('ms');
    type('opt-dataDb', 'SrcData');
    chooseOption(byId('opt-kind'), 'openldr-v1');
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(sentOptions(start)).toEqual({ connectorId: 'ms', options: { role: 'source', kind: 'openldr-v1', hasPatients: 'true', hasAst: 'true' } });
  });

  it('turns a switch back on with a second press', async () => {
    setup();
    await pickV1();
    click('opt-hasAst');
    expect(checked('opt-hasAst')).toBe('false');
    click('opt-hasAst');
    expect(checked('opt-hasAst')).toBe('true');
  });

  it('does not start on a database name the plugin would refuse', async () => {
    setup();
    await pickV1();
    type('opt-database', 'not a name');
    expect(byId('problem-database').textContent).toMatch(/letters, digits/i);
    pressMenu(byId('copy-sheet-actions'));
    expect(menuItems()).not.toContain('copy-start');
  });

  it('is not choosable with a reference on the site, with the sentence already there', async () => {
    setup({ list: async () => [src, refRow] }, [ms, other, { id: 'ms3', name: 'Third server', type: 'microsoft-sql' }]);
    await openCopy();
    await openNew();
    pickConnector('ms3');
    expect(optionState('opt-kind')).toEqual([['lab-system', 'Lab system', false], ['openldr-v1', 'OpenLDR v1', true]]);
    expect(byId('opt-kind-why').textContent).toBe('A reference exists, so a source cannot be OpenLDR v1.');
  });

  it('the rules still hold against a fresh list: a reference another tab added stops an OpenLDR v1 source', async () => {
    let calls = 0;
    const list = vi.fn(async () => { calls += 1; return calls === 1 ? [] : [refRow]; });
    const start = vi.fn(async () => ({ run: copy({ status: 'queued' }) }));
    setup({ list, start, status: async () => null }, [ms, other]);
    await pickV1();
    sheetStart();
    await findToast('A reference exists, so a source cannot be OpenLDR v1.');
    expect(start).not.toHaveBeenCalled();
    // The table behind the sheet was read again.
    expect(byId('copy-row-cp2')).toBeTruthy();
  });

  it('the rules still hold the other way: no reference can be added beside an OpenLDR v1 source another tab added', async () => {
    const v1Source = copy({ id: 'cp7', connectorId: 'ms2', status: 'completed', options: { role: 'source', kind: 'openldr-v1', hasPatients: 'true', hasAst: 'true' } as never });
    let calls = 0;
    const list = vi.fn(async () => { calls += 1; return calls === 1 ? [] : [v1Source]; });
    const start = vi.fn(async () => ({ run: copy({ status: 'queued' }) }));
    setup({ list, start, status: async () => null }, [ms, other]);
    await openCopy();
    await openNew();
    pickConnector('ms');
    chooseOption(byId('opt-role'), 'reference');
    type('opt-requestIdPrefix', 'TZLAB');
    sheetStart();
    await findToast('A source is OpenLDR v1, so the site can have no reference.');
    expect(start).not.toHaveBeenCalled();
  });

  it('reads the list again before it starts an OpenLDR v1 source, and starts when the list allows it', async () => {
    const list = vi.fn(async () => [src]);
    const start = vi.fn(async () => ({ run: copy({ id: 'cp9', connectorId: 'ms2', status: 'queued', options: { role: 'source', kind: 'openldr-v1' } }) }));
    setup({ list, start, status: async () => null }, [ms, other]);
    await openCopy();
    await openNew();
    pickConnector('ms2');
    chooseOption(byId('opt-kind'), 'openldr-v1');
    sheetStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(list.mock.invocationCallOrder[1]!).toBeLessThan(start.mock.invocationCallOrder[0]!);
  });

  it('shows Kind OpenLDR v1 in the Sources table for it, and Lab system for the other', async () => {
    const v1 = copy({ id: 'cp5', connectorId: 'ms2', status: 'completed', options: { role: 'source', kind: 'openldr-v1', hasPatients: 'false', hasAst: 'true' } as never });
    setup({ list: async () => [src, v1] }, [ms, other]);
    await openCopy();
    expect([byId('copy-role-cp5').textContent, byId('copy-kind-cp5').textContent]).toEqual(['Source', 'OpenLDR v1']);
    expect(byId('copy-kind-cp1').textContent).toBe('Lab system');
  });

  it('opens a stored OpenLDR v1 source read-only, with its database and its switches as stored', async () => {
    const v1 = copy({ id: 'cp5', connectorId: 'ms2', status: 'completed', options: { role: 'source', kind: 'openldr-v1', database: 'V1Data', hasPatients: 'false', hasAst: 'true' } as never });
    setup({ list: async () => [v1] }, [ms, other]);
    await openCopy();
    rowMenu('cp5');
    click('copy-open');
    await screen.findByTestId('copy-sheet');
    expect((byId('opt-database') as HTMLInputElement).value).toBe('V1Data');
    expect((byId('opt-database') as HTMLInputElement).readOnly).toBe(true);
    expect(checked('opt-hasPatients')).toBe('false');
    expect(checked('opt-hasAst')).toBe('true');
    // A locked form takes no press.
    expect(byId('opt-hasPatients').hasAttribute('disabled')).toBe(true);
    click('opt-hasPatients');
    expect(checked('opt-hasPatients')).toBe('false');
  });

  it('reads an OpenLDR v1 source again with the options it was stored with, switches as text', async () => {
    const stored = { role: 'source', kind: 'openldr-v1', database: 'V1Data', hasPatients: 'false', hasAst: 'true' };
    const v1 = copy({ id: 'cp5', connectorId: 'ms2', status: 'failed', options: stored as never });
    const start = vi.fn(async () => ({ run: copy({ id: 'cp5', connectorId: 'ms2', status: 'queued', options: stored as never }) }));
    setup({ list: async () => [v1], start, status: async () => null }, [ms, other]);
    await openCopy();
    rowMenu('cp5');
    click('copy-readagain');
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(sentOptions(start)).toEqual({ connectorId: 'ms2', options: stored });
  });

  describe('the hint after a failed read', () => {
    const HINT = 'If this database has no Patients or ASTResults table, remove this source and add it again with that switch off.';
    const hint = (id = 'cp5') => query(`copy-v1-hint-${id}`);

    it('shows under the status of an OpenLDR v1 source that failed, beside the error', async () => {
      const failed = copy({ id: 'cp5', connectorId: 'ms2', status: 'failed', lastError: 'Invalid object name Patients', options: { role: 'source', kind: 'openldr-v1' } });
      setup({ list: async () => [failed] }, [ms, other]);
      await openCopy();
      const cell = byId('copy-status-cp5').parentElement!;
      expect(byId('copy-last-error-cp5').textContent).toContain('Invalid object name Patients');
      expect(hint()!.textContent).toBe(HINT);
      expect(cell.contains(hint()!)).toBe(true);
    });

    it('shows while it waits to try again, as the error does', async () => {
      const waiting = copy({ id: 'cp5', connectorId: 'ms2', status: 'waiting', waiting: { since: '2026-11-11T10:00:00.000Z', attempt: 2, error: 'Invalid object name ASTResults' }, options: { role: 'source', kind: 'openldr-v1' } });
      setup({ list: async () => [waiting], status: async () => waiting }, [ms, other]);
      await openCopy();
      expect(hint()!.textContent).toBe(HINT);
    });

    it('does not show for a lab-system source that failed', async () => {
      const failed = copy({ status: 'failed', lastError: 'boom', options: { role: 'source', kind: 'lab-system' } });
      setup({ list: async () => [failed] });
      await openCopy();
      expect(byId('copy-last-error-cp1').textContent).toContain('boom');
      expect(hint('cp1')).toBeNull();
    });

    it('does not show for a source of no kind, or for the reference', async () => {
      const old = copy({ status: 'failed', lastError: 'boom' });
      const ref = copy({ id: 'cp2', connectorId: 'ms2', status: 'failed', lastError: 'boom', options: { role: 'reference', requestIdPrefix: 'TZ' } });
      setup({ list: async () => [old, ref] }, [ms, other]);
      await openCopy();
      expect(hint('cp1')).toBeNull();
      expect(hint('cp2')).toBeNull();
    });

    it('does not show for an OpenLDR v1 source that is reading or finished', async () => {
      const running = copy({ id: 'cp5', connectorId: 'ms2', status: 'running', options: { role: 'source', kind: 'openldr-v1' } });
      const done = copy({ status: 'completed', options: { role: 'source', kind: 'openldr-v1' } });
      setup({ list: async () => [done, running], status: async () => running }, [ms, other]);
      await openCopy();
      expect(hint('cp1')).toBeNull();
      expect(hint('cp5')).toBeNull();
    });

    it('says it in French and Portuguese', async () => {
      const { bundles } = await import('./i18n');
      expect(bundles.fr['copy.v1ReadHint']).toMatch(/Patients.*ASTResults.*supprimez.*interrupteur/);
      expect(bundles.pt['copy.v1ReadHint']).toMatch(/Patients.*ASTResults.*remova.*interruptor/);
    });
  });
});

describe('the Sources tab shows its errors as toasts', () => {
  it('says the tab could not load, in the empty state, when the list could not be read', async () => {
    setup({ list: async () => { throw new Error('copy store down'); } });
    await openCopy();
    expect(byId('copy-empty').textContent).toBe('This tab could not load.');
  });

  it('says the tab could not load, not that no connector is allowed, when the allowed list failed', async () => {
    setup({ list: async () => [] });
    Object.assign((window as unknown as { openldr: { imports: object } }).openldr.imports, {
      allowed: async () => { throw new Error('connector store down'); },
    });
    await openCopy();
    expect(query('source-none')).toBeNull();
    expect(byId('copy-empty').textContent).toBe('This tab could not load.');
    for (const c of ['-mx-4', '-mt-4']) expect(byId('copy-empty').className.split(' ')).toContain(c);
  });

  it('keeps its own empty text for a tab that loaded with no sources', async () => {
    setup({ list: async () => [] });
    await openCopy();
    expect(byId('copy-empty').textContent).not.toBe('This tab could not load.');
    expect(toastTexts()).toHaveLength(0);
  });

  it('raises a toast when the connection check cannot run', async () => {
    const o = setup();
    Object.assign(o.imports, { diagnose: async () => { throw new Error('broker away'); } });
    await openCopy();
    await openNew();
    pressMenu(byId('copy-sheet-actions'));
    click('diag-run');
    expect(await findToast('broker away')).toBe('The connection check could not run: broker away');
    await waitFor(() => expect(query('diag-running')).toBeNull());
    expect(query('diag-summary')).toBeNull();
  });

  it('raises a toast for each of two failed starts', async () => {
    setup({ start: async () => { throw new Error('no room'); } });
    await openCopy();
    await openNew();
    sheetStart();
    await findToast('no room');
    await waitFor(() => expect(byId('copy-starting').textContent).toBe(''));
    sheetStart();
    await waitFor(() => expect(toastTexts().filter((t) => t.includes('no room'))).toHaveLength(2));
  });
});

describe('an empty tab shows only its stripes, edge to edge', () => {
  it('hides the intro and the connector help, and bleeds the stripes, when there is no source yet', async () => {
    setup();
    await openCopy();
    expect(query('copy-intro')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Each connector holds one\./);
    const cls = byId('copy-empty').className;
    for (const c of ['-mx-4', '-mt-4']) expect(cls.split(' ')).toContain(c);
  });

  it('hides the intro and bleeds the stripes when there is no connector', async () => {
    setup({}, []);
    await openCopy();
    expect(query('copy-intro')).toBeNull();
    const cls = byId('source-none').className;
    for (const c of ['-mx-4', '-mt-4']) expect(cls.split(' ')).toContain(c);
  });

  it('shows the intro again once a source exists', async () => {
    setup({ list: async () => [copy({ status: 'completed' })] });
    await openCopy();
    expect(byId('copy-intro')).toBeTruthy();
    expect(query('copy-empty')).toBeNull();
  });
});
