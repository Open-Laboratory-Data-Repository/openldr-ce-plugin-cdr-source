import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { App } from './App';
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
  it('labels legacy totals as all laboratories instead of inferring a lab from decode settings', async () => {
    await open(checkRun({ status: 'completed' }) as ReturnType<typeof grouped>);
    expect(screen.getByTestId('check-lab-current').textContent).toBe('All laboratories');
    expect(screen.getByTestId('check-lab-unavailable').textContent).toContain('source-wide totals');
    expect(screen.queryByRole('button', { name: /Select TDS/ })).toBeNull();
    expect(screen.getByTestId('check-count-saved').textContent).toContain('17,204');
  });

  it('switches counts and outcome labels between laboratories and the source total', async () => {
    await open();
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
});
