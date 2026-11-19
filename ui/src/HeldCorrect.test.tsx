import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { vi } from 'vitest';
import { App } from './App';
import { resetLocale } from './i18n';
import type { HeldItem } from './api';
import { checkRun, copyRun, heldRow, setupFake, type FakeCheck } from './testing/fake';
import { chooseOption, pressMenu } from './testing/ui';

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
/** Open a date field's calendar and pick a day of the month it shows. */
function pickDay(field: string, isoDay: string) {
  fireEvent.click(byId(`held-correct-${field}`));
  const day = byId(`held-correct-${field}-calendar`).querySelector(`[data-day="${isoDay}"] button`);
  if (!day) throw new Error(`no day ${isoDay} in the calendar`);
  fireEvent.click(day);
}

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
    // A date is a calendar button showing the day, and the value as read is shown as a date.
    expect(within(form).getByTestId('held-correct-dob_age').textContent).toMatch(/Mar 11, 2024/);
    expect(within(form).getByTestId('held-correct-dob_age-asread').textContent).toBe('As read: Mar 11, 2024');
    // A code stays a text box.
    expect((within(form).getByTestId('held-correct-sex') as HTMLInputElement).value).toBe('F');
    // `analysed` is correctable in general, but this request has no such field.
    expect(within(form).queryByTestId('held-correct-analysed')).toBeNull();
  });

  // demo.4 item 11: the specimen was free text, so a person had to know the source's codes. With the
  // source's list from the plugin, it is a picker searched by name or code, and the code is saved.
  it('offers the specimen as a pick from the source list, and saves the code picked', async () => {
    const correct = vi.fn(async () => ({ corrections: [] }));
    const choices = vi.fn(async () => ({ specimen: [{ code: 'BM', description: 'Bone marrow' }, { code: 'FNA', description: 'Fine needle aspirate' }] }));
    await openItem({
      heldItem: async () => correctable({ fields: { specimen: null }, correctable: ['specimen'] }),
      correct, recheck: vi.fn(async () => checkRun({ status: 'queued' })), choices,
    });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    await waitFor(() => expect(choices).toHaveBeenCalledWith({ copyId: 'cp1' }));
    fireEvent.click(await screen.findByTestId('held-correct-specimen'));
    fireEvent.change(screen.getByPlaceholderText('Search by name or code'), { target: { value: 'needle' } });
    expect(screen.queryByTestId('held-correct-specimen-option-BM')).toBeNull();
    fireEvent.click(byId('held-correct-specimen-option-FNA'));
    expect(byId('held-correct-specimen').textContent).toContain('Fine needle aspirate');
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'Specimen left off the form' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001', values: { specimen: 'FNA' }, reason: 'Specimen left off the form' }));
  });

  // Codex review D11-R1: with a picker, a person must still be able to go back to the value as read,
  // even when it was empty (review H7).
  it('lets the picker go back to the value as read, an empty one included', async () => {
    const correct = vi.fn(async () => ({ corrections: [] }));
    const earlier = [{ field: 'specimen', value: 'BM', original: null, reason: 'guessed', correctedBy: 'amina', correctedAt: '2026-11-18T09:00:00.000Z' }];
    const choices = vi.fn(async () => ({ specimen: [{ code: 'BM', description: 'Bone marrow' }, { code: 'FNA', description: 'Fine needle aspirate' }] }));
    await openItem({
      heldItem: async () => correctable({ fields: { specimen: null }, correctable: ['specimen'], corrections: earlier }),
      correct, recheck: vi.fn(async () => checkRun({ status: 'queued' })), choices,
    });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await waitFor(() => expect(choices).toHaveBeenCalled());
    expect((await screen.findByTestId('held-correct-specimen')).textContent).toContain('Bone marrow');
    fireEvent.click(byId('held-correct-specimen'));
    fireEvent.click(await screen.findByTestId('held-correct-specimen-option-'));
    expect(byId('held-correct-specimen').textContent).toContain('Empty, as read');
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'Back to the source value' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001', values: { specimen: null }, reason: 'Back to the source value' }));
  });

  // Codex review D11-R2: a late answer for one source must not replace another source's list.
  it('keeps the list of the source open now when an answer for another source comes late', async () => {
    let release!: () => void;
    const late = new Promise<void>((r) => { release = r; });
    const choices = vi.fn(async ({ copyId }: { copyId: string }) => {
      if (copyId === 'cp1') { await late; return { specimen: [{ code: 'AAA', description: 'Source one specimen' }] }; }
      return { specimen: [{ code: 'ZZZ', description: 'Source three specimen' }] };
    });
    const one = checkRun({ status: 'completed' });
    const three = checkRun({ id: 'ck3', copyId: 'cp3', status: 'completed' });
    setupFake({
      copies: [...copies, copyRun({ id: 'cp3', connectorId: 'ms' })],
      check: {
        list: async () => [one, three], status: async (id) => (id === 'ck3' ? three : one),
        held: async (q) => ({ rows: [heldRow({ key: 'REQ0001', copyId: q.copyId })], total: 1 }),
        heldItem: async (q) => ({ ...correctable({ fields: { specimen: null }, correctable: ['specimen'] }), copyId: q.copyId }) as HeldItem,
        correct: vi.fn(), recheck: vi.fn(), choices,
      },
    });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(screen.getByTestId('tab-held'));
    await screen.findByTestId('held-panel');
    fireEvent.click(await within(byId('held-panel')).findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await waitFor(() => expect(choices).toHaveBeenCalledWith({ copyId: 'cp1' }));
    fireEvent.click(byId('held-detail-close'));
    await waitFor(() => expect(screen.queryByTestId('held-findings')).toBeNull());
    chooseOption(byId('held-copy'), 'cp3');
    fireEvent.click(await within(byId('held-panel')).findByTestId('held-open-REQ0001'));
    await screen.findByTestId('held-findings');
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await waitFor(() => expect(choices).toHaveBeenCalledWith({ copyId: 'cp3' }));
    fireEvent.click(await screen.findByTestId('held-correct-specimen'));
    await screen.findByTestId('held-correct-specimen-option-ZZZ');
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('held-correct-specimen-option-AAA')).toBeNull();
    expect(screen.getByTestId('held-correct-specimen-option-ZZZ')).toBeTruthy();
  });

  it('keeps the specimen a text box on a CE that gives no list', async () => {
    await openItem({ heldItem: async () => correctable({ fields: { specimen: 'XX' }, correctable: ['specimen'] }), correct: vi.fn(), recheck: vi.fn() });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    expect((byId('held-correct-specimen') as HTMLInputElement).value).toBe('XX');
  });

  it('keeps the control wide enough on a phone: the value as read has its own line across the form', async () => {
    await openItem({ heldItem: async () => correctable(), correct: vi.fn(), recheck: vi.fn() });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    const form = await screen.findByTestId('held-correct');
    // jsdom does not lay out, so this pins the classes; the phone-width screenshot is the real check.
    const grid = within(form).getByTestId('held-correct-grid');
    expect(grid.className).toContain('grid-cols-[auto_minmax(0,1fr)]');
    // The value as read is a line across both columns, not under the label.
    expect(within(form).getByTestId('held-correct-dob_age-asread').className).toContain('col-span-2');
  });

  it('writes a v1 time back in v1 form after a day and a time are picked', async () => {
    const correct = vi.fn(async () => ({ corrections: [] }));
    await openItem({ heldItem: async () => correctable({ fields: { analysed: '2016-03-22T16:33:02.000' } }), correct, recheck: vi.fn(async () => checkRun({ status: 'queued' })) });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    expect(byId('held-correct-analysed-asread').textContent).toBe('As read: Mar 22, 2016, 4:33 PM');
    pickDay('analysed', '2016-03-23');
    fireEvent.change(byId('held-correct-analysed-time'), { target: { value: '21:00:05' } });
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'typed wrong' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith(expect.objectContaining({ values: { analysed: '2016-03-23T21:00:05.000' } })));
  });

  it('writes a lab system date back month first, keeping the time as read', async () => {
    const correct = vi.fn(async () => ({ corrections: [] }));
    await openItem({ heldItem: async () => correctable({ fields: { collected: '03/23/2016 20:08' }, correctable: ['collected'] }), correct, recheck: vi.fn(async () => checkRun({ status: 'queued' })) });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    pickDay('collected', '2016-03-21');
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'typed wrong' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith(expect.objectContaining({ values: { collected: '03/21/2016 20:08' } })));
  });

  it('keeps a text box for a value that is not a date it can write back, such as an age', async () => {
    await openItem({ heldItem: async () => correctable({ fields: { dob_age: '34Y', sex: 'F' } }), correct: vi.fn(), recheck: vi.fn() });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-correct'));
    await screen.findByTestId('held-correct');
    expect((byId('held-correct-dob_age') as HTMLInputElement).value).toBe('34Y');
    expect(byId('held-correct-dob_age-asread').textContent).toBe('As read: 34Y');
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
    pickDay('dob_age', '2024-03-12');
    fireEvent.change(byId('held-correct-reason'), { target: { value: 'Year typed wrong at the lab' } });
    pressMenu(byId('held-detail-actions'));
    fireEvent.click(byId('held-detail-recheck'));
    await waitFor(() => expect(correct).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001', values: { dob_age: '2024-03-12' }, reason: 'Year typed wrong at the lab' }));
    await waitFor(() => expect(recheck).toHaveBeenCalledWith({ copyId: 'cp1', key: 'REQ0001' }));
    expect((await screen.findByTestId('held-correct-result')).textContent).toMatch(/saved/i);
    // demo.4 item 5: the open sheet kept the old held badge and findings until it was closed. Once
    // the request is saved, nothing of the held request is left on the sheet.
    expect(byId('held-detail-why').textContent).toBe('');
    expect(screen.queryByTestId('held-findings')).toBeNull();
    expect(screen.queryByTestId('held-findings-none')).toBeNull();
    expect(screen.queryByTestId('held-correct')).toBeNull();
    expect(screen.queryByTestId('held-detail-actions')).toBeNull();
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
    pickDay('dob_age', '2024-03-12');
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
