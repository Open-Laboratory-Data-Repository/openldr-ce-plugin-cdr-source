import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
import { LaboratoryBrowser } from './LaboratoryBrowser';
import { resetLocale } from './i18n';
import { checkRun, copyRun, setupFake } from './testing/fake';

const counts = (read: number, saved: number, held: number, failed: number) => ({ read, saved, held, failed, resources: 0, labels: { passed: saved, held_rules: held } });
const grouped = () => ({
  ...checkRun({ status: 'completed', counts: counts(30, 22, 6, 2) }),
  laboratories: [
    { code: 'LAB-A', name: 'Alpha laboratory', counts: counts(12, 10, 1, 1) },
    { code: 'LAB-B', name: 'Beta laboratory', counts: counts(8, 7, 1, 0) },
    { code: null, name: null, counts: counts(10, 5, 4, 1) },
  ],
});

async function open(run = grouped()) {
  setupFake({ copies: [copyRun({ sets: { requests: { keys: 30, rows: 30, bytes: 1, skipped: 0, done: true } } })], check: { list: async () => [run] } });
  render(<App pollMs={5} />);
  await screen.findByTestId('copy-panel');
  fireEvent.click(screen.getByTestId('tab-check'));
  await screen.findByTestId('check-laboratory-browser');
}

async function choose(name: string) {
  fireEvent.click(screen.getByTestId('check-lab-picker'));
  const sheet = await screen.findByTestId('check-lab-sheet');
  fireEvent.click(within(sheet).getByRole('button', { name }));
  await waitFor(() => expect(screen.queryByTestId('check-lab-sheet')).toBeNull());
}

beforeEach(() => resetLocale());

describe('laboratory browser', () => {
  // P5: the operator asked to remove the notice about source-wide totals. With no per-laboratory
  // counts from the server, the picker has nothing to offer, so nothing of it is drawn.
  it('draws no picker and no notice when the server sends no per-laboratory counts, and never infers a lab from decode settings', async () => {
    await open(checkRun({ status: 'completed' }) as ReturnType<typeof grouped>);
    expect(screen.queryByTestId('check-lab-picker')).toBeNull();
    expect(screen.queryByTestId('check-lab-current')).toBeNull();
    expect(screen.queryByTestId('check-lab-unavailable')).toBeNull();
    expect(screen.getByTestId('check-laboratory-browser').textContent).not.toMatch(/source-wide totals|Individual laboratory|Laboratory/);
    expect(screen.queryByRole('button', { name: /Select TDS/ })).toBeNull();
    expect(screen.getByTestId('check-count-saved').textContent).toContain('17,204');
  });

  it('draws the picker when the server sends per-laboratory counts', async () => {
    await open();
    expect(screen.getByTestId('check-lab-picker')).toBeTruthy();
    expect(screen.queryByTestId('check-lab-unavailable')).toBeNull();
  });

  it('switches counts and outcome labels between laboratories and the source total', async () => {
    await open();
    // P6 fix 1, I4: the first view is All laboratories, with the run's own counts.
    expect(screen.getByTestId('check-lab-current').textContent).toBe('All laboratories');
    expect(screen.getByTestId('check-count-saved').textContent).toContain('22');
    await choose('Select Alpha laboratory · LAB-A');
    expect(screen.getByTestId('check-count-saved').textContent).toContain('10');
    await choose('Select Beta laboratory · LAB-B');
    expect(screen.getByTestId('check-lab-current').textContent).toContain('Beta laboratory');
    expect(screen.getByTestId('check-count-saved').textContent).toContain('7');
    expect(screen.getByTestId('check-label-passed').textContent).toBe('Passed: 7');
    await choose('Select All laboratories');
    expect(screen.getByTestId('check-count-read').textContent).toContain('30');
    expect(screen.getByTestId('check-count-saved').textContent).toContain('22');
  });

  it('searches in the picker sheet, selects a laboratory and restores picker focus', async () => {
    await open();
    const trigger = screen.getByTestId('check-lab-picker');
    fireEvent.click(trigger);
    const sheet = screen.getByTestId('check-lab-sheet');
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'lab-b' } });
    expect(within(sheet).queryByRole('button', { name: /Select Alpha/ })).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Select Beta laboratory · LAB-B' }));
    await waitFor(() => expect(screen.queryByTestId('check-lab-sheet')).toBeNull());
    expect(screen.getByTestId('check-count-saved').textContent).toContain('7');
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('keeps requests without a laboratory code in an explicit unassigned group', async () => {
    await open();
    await choose('Select Unassigned laboratory');
    expect(screen.getByTestId('check-lab-current').textContent).toBe('Unassigned laboratory');
    expect(screen.getByTestId('check-count-read').textContent).toContain('10');
    expect(screen.getByTestId('check-count-saved').textContent).toContain('5');
  });

  it('retains the chosen laboratory when a running check updates its counts', async () => {
    let run = { ...grouped(), status: 'running' as const };
    setupFake({ copies: [copyRun()], check: { list: async () => [run], status: async () => run } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await screen.findByTestId('check-laboratory-browser');
    await choose('Select Beta laboratory · LAB-B');
    run = { ...run, laboratories: run.laboratories.map(lab => lab.code === 'LAB-B' ? { ...lab, counts: counts(10, 9, 1, 0) } : lab) };
    await waitFor(() => expect(screen.getByTestId('check-count-saved').textContent).toContain('9'));
    expect(screen.getByTestId('check-lab-current').textContent).toContain('Beta laboratory');
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  });
  // P6: CE sends `laboratories` as `{ code, counts }`, with no name (design section 9.1).
  const bare = (code: string | null, read: number) => ({ code, counts: { read, saved: read, held: 0, failed: 0, labels: {} } });
  const withLabs = (labs: ReturnType<typeof bare>[]) => ({ ...checkRun({ status: 'completed', counts: counts(30, 22, 6, 2) }), laboratories: labs });

  it('draws one laboratory by its code, and counts it as one (P6)', async () => {
    await open(withLabs([bare('TDS', 30)]) as ReturnType<typeof grouped>);
    expect(screen.getByTestId('check-lab-current').textContent).toBe('All laboratories');
    await choose('Select TDS');
    expect(screen.getByTestId('check-lab-current').textContent).toBe('TDS');
    expect(screen.getByTestId('check-count-read').textContent).toContain('30');
    expect(screen.getByTestId('check-lab-footer').textContent).toContain('1 laboratory');
    expect(screen.getByTestId('check-lab-footer').textContent).not.toContain('1 laboratories');
  });

  it('lists many laboratories by code in the sheet, with All laboratories first (P6)', async () => {
    const codes = Array.from({ length: 14 }, (_, i) => `L${String(i).padStart(2, '0')}`);
    await open(withLabs(codes.map((c, i) => bare(c, i + 1))) as ReturnType<typeof grouped>);
    fireEvent.click(screen.getByTestId('check-lab-picker'));
    const sheet = await screen.findByTestId('check-lab-sheet');
    const names = within(sheet).getAllByRole('button').map((b) => b.getAttribute('aria-label')).filter((n) => n?.startsWith('Select '));
    expect(names).toEqual(['Select All laboratories', ...codes.map((c) => `Select ${c}`)]);
    expect(screen.getByTestId('check-lab-footer').textContent).toContain('14 laboratories');
  });

  it('draws a run whose only entry has no code as the unassigned laboratory (P6)', async () => {
    await open(withLabs([bare(null, 30)]) as ReturnType<typeof grouped>);
    await choose('Select Unassigned laboratory');
    expect(screen.getByTestId('check-lab-current').textContent).toBe('Unassigned laboratory');
    expect(screen.getByTestId('check-lab-footer').textContent).toContain('0 laboratories');
  });

  it('draws no picker for an empty list of laboratories (P6)', async () => {
    await open(withLabs([]) as ReturnType<typeof grouped>);
    expect(screen.queryByTestId('check-lab-picker')).toBeNull();
    expect(screen.getByTestId('check-count-read').textContent).toContain('30');
  });

  // P6 fix 1, I4: a chosen laboratory that leaves the run's list sends the picker back to All.
  it('goes back to All laboratories when the chosen code leaves the list', async () => {
    let run = { ...grouped(), status: 'running' as const };
    setupFake({ copies: [copyRun()], check: { list: async () => [run], status: async () => run } });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-check'));
    await screen.findByTestId('check-laboratory-browser');
    await choose('Select Beta laboratory · LAB-B');
    expect(screen.getByTestId('check-lab-current').textContent).toContain('Beta laboratory');
    run = { ...run, laboratories: run.laboratories.filter(lab => lab.code !== 'LAB-B') };
    await waitFor(() => expect(screen.getByTestId('check-lab-current').textContent).toBe('All laboratories'));
    expect(screen.getByTestId('check-count-read').textContent).toContain('30');
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  });

  it('says a v1 run is not compared only when the breakdown shows', () => {
    const withLabels = checkRun({ status: 'completed', counts: { ...counts(30, 22, 6, 2), labels: { unchecked: 24, held_rules: 6 } } });
    const { unmount } = render(<LaboratoryBrowser run={withLabels} v1 />);
    expect(screen.getByTestId('check-labels-v1').textContent).toBe('An OpenLDR v1 source is not compared.');
    unmount();
    const none = checkRun({ status: 'completed', counts: { ...counts(30, 22, 6, 2), labels: {} } });
    render(<LaboratoryBrowser run={none} v1 />);
    expect(screen.queryByTestId('check-labels-v1')).toBeNull();
  });

  it('on a v1 run shows the heading and sentence with no rows when only unchecked is left, and shows unchecked otherwise', () => {
    const only = checkRun({ status: 'completed', counts: { ...counts(30, 30, 0, 0), labels: { unchecked: 5 } } });
    const { unmount } = render(<LaboratoryBrowser run={only} v1 />);
    expect(screen.getByTestId('check-labels-heading')).toBeTruthy();
    expect(screen.getByTestId('check-labels-v1')).toBeTruthy();
    expect(screen.queryByTestId('check-label-unchecked')).toBeNull();
    unmount();
    render(<LaboratoryBrowser run={only} />);
    expect(screen.getByTestId('check-label-unchecked')).toBeTruthy();
  });
});
