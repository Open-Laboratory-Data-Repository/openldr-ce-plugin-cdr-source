import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from './App';
import { resetLocale } from './i18n';
import type { HeldItem } from './api';
import { checkRun, copyRun, heldRow, setupFake, type FakeCheck } from './testing/fake';
import { pressMenu } from './testing/ui';

// Correcting a held request and checking it again (CE design 2026-11-18-held-corrections).
const copies = [copyRun({ id: 'cp1', connectorId: 'ms' })];
const runs = [checkRun({ status: 'completed' })];
const correctable = (over: Partial<HeldItem> & Record<string, unknown> = {}) => ({
  ...heldRow({ key: 'REQ0001', label: 'held_rules' }),
  findings: [{ class: 'dob_after_specimen_date', severity: 'error', message: 'The date of birth is after the specimen date.', details: {} }],
  check: null,
  fields: { dob_age: '2024-03-11', sex: 'F' },
  corrections: [],
  correctable: ['dob_age', 'sex', 'analysed'],
  ...over,
}) as unknown as HeldItem;
const byId = (id: string) => screen.getByTestId(id);

async function openItem(check: Partial<FakeCheck>) {
  setupFake({ copies, check: { list: async () => runs, status: async () => runs[0]!, held: async () => ({ rows: [heldRow({ key: 'REQ0001' })], total: 1 }), ...check } });
  render(<App pollMs={5} />);
  await screen.findByTestId('copy-panel');
  fireEvent.click(screen.getByTestId('tab-held'));
  await screen.findByTestId('held-panel');
  fireEvent.click(await within(byId('held-panel')).findByTestId('held-open-REQ0001'));
  await screen.findByTestId('held-findings');
}

beforeEach(() => resetLocale());

describe('correcting a held request', () => {
  it('offers Correct fields for a request with fields to correct, and only the fields it has', async () => {
    await openItem({ heldItem: async () => correctable(), correct: vi.fn(), recheck: vi.fn() });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    const form = await screen.findByTestId('held-correct');
    expect((within(form).getByTestId('held-correct-dob_age') as HTMLInputElement).value).toBe('2024-03-11');
    expect(within(form).getByText(/As read: 2024-03-11/)).toBeTruthy();
    // `analysed` is correctable in general, but this request has no such field.
    expect(within(form).queryByTestId('held-correct-analysed')).toBeNull();
  });

  it('keeps the input wide enough for a full date on a phone: the label column shrinks and wraps the value as read', async () => {
    await openItem({ heldItem: async () => correctable(), correct: vi.fn(), recheck: vi.fn() });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    const form = await screen.findByTestId('held-correct');
    // jsdom does not lay out, so this pins the classes; the phone-width screenshot is the real check.
    const grid = within(form).getByTestId('held-correct-grid');
    expect(grid.className).toContain('grid-cols-[minmax(0,auto)_minmax(13rem,1fr)]');
    expect(within(form).getByText(/As read: 2024-03-11/).className).toContain('[overflow-wrap:anywhere]');
  });

  it('has no Correct fields when the plugin or CE offers none', async () => {
    await openItem({ heldItem: async () => correctable({ correctable: [] }) });
    expect(screen.queryByTestId('held-detail-actions')).toBeNull();
  });

  it('saves the changed fields with the reason, checks again, and says it was saved when it leaves the held list', async () => {
    let gone = false;
    const correct = vi.fn(async () => ({ corrections: [] }));
    const recheck = vi.fn(async () => { gone = true; return checkRun({ status: 'queued' }); });
    await openItem({ heldItem: async () => (gone ? null : correctable()), correct, recheck });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    fireEvent.change(byId('held-correct-dob_age'), { target: { value: '2023-03-11' } });
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'Year typed wrong at the lab' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001', values: { dob_age: '2023-03-11' }, reason: 'Year typed wrong at the lab' }));
    await waitFor(() => expect(recheck).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001' }));
    expect((await screen.findByTestId('held-correct-result')).textContent).toMatch(/saved/i);
  });

  it('starts from an earlier correction, says so, and can go back to the value as read (review H7)', async () => {
    const correct = vi.fn(async () => ({ corrections: [] }));
    const earlier = [{ field: 'sex', value: 'M', original: 'F', reason: 'typed wrong', correctedBy: 'amina', correctedAt: '2026-11-18T09:00:00.000Z' }];
    await openItem({ heldItem: async () => correctable({ corrections: earlier }), correct, recheck: vi.fn(async () => checkRun({ status: 'queued' })) });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    expect((byId('held-correct-sex') as HTMLInputElement).value).toBe('M');
    expect(within(byId('held-correct')).getByText(/Corrected earlier: M/)).toBeTruthy();
    fireEvent.change(byId('held-correct-sex'), { target: { value: 'F' } });
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'Back to the source value' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001', values: { sex: 'F' }, reason: 'Back to the source value' }));
  });

  it('says the correction was saved when only checking again failed (review H9)', async () => {
    const recheck = vi.fn(async () => { throw new Error('check ck1 is running; wait for it to end'); });
    await openItem({ heldItem: async () => correctable(), correct: vi.fn(async () => ({ corrections: [] })), recheck });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    fireEvent.change(byId('held-correct-dob_age'), { target: { value: '2023-03-11' } });
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'typed wrong' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    const result = await screen.findByTestId('held-correct-result');
    expect(result.textContent).toMatch(/saved/i);
    expect(result.textContent).not.toMatch(/not saved/i);
  });

  it('offers Check again for a request with corrections, which checks it again without a change (review H16)', async () => {
    const recheck = vi.fn(async () => checkRun({ status: 'queued' }));
    const earlier = [{ field: 'sex', value: 'M', original: 'F', reason: 'typed wrong', correctedBy: 'amina', correctedAt: '2026-11-18T09:00:00.000Z' }];
    await openItem({ heldItem: async () => correctable({ corrections: earlier }), correct: vi.fn(), recheck });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-check-again'));
    await waitFor(() => expect(recheck).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001' }));
    expect(await screen.findByTestId('held-correct-result')).toBeTruthy();
  });

  it('keeps Save and check again off until a field changed and a reason is given', async () => {
    await openItem({ heldItem: async () => correctable(), correct: vi.fn(), recheck: vi.fn() });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    pressMenu(byId('held-detail-actions'));
    expect(byId('held-detail-recheck').getAttribute('data-disabled')).not.toBeNull();
  });
});

describe('a person who may only correct', () => {
  it('sees the Feedback and Guide tabs only, and opens on Feedback', async () => {
    setupFake({ copies, check: { list: async () => runs, held: async () => ({ rows: [], total: 0 }), access: async () => ({ full: false, correct: true }) } });
    render(<App pollMs={5} />);
    await screen.findByTestId('held-panel');
    expect(screen.queryByTestId('tab-copy')).toBeNull();
    expect(screen.queryByTestId('tab-check')).toBeNull();
    expect(screen.getByTestId('tab-held')).toBeTruthy();
    expect(screen.getByTestId('tab-guide')).toBeTruthy();
  });
});
