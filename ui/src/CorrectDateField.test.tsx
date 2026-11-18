import { fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import { CorrectField } from './CorrectDateField';
import { resetLocale } from './i18n';
import { setupFake } from './testing/fake';

// The date field of a held correction (Codex review of 0.1.4, D2-D5).
function field(over: Partial<Parameters<typeof CorrectField>[0]> = {}) {
  const onChange = vi.fn();
  const props = { id: 'f', value: '03/23/2016 20:08', asRead: '03/23/2016 20:08', date: true, changed: false, disabled: false, onChange, ...over };
  const view = render(<div className="grid"><CorrectField {...props} /></div>);
  return { onChange, view, props };
}

beforeEach(() => { resetLocale(); setupFake({}); });

describe('a date field in a held correction', () => {
  it('keeps the time it has when the time box is cleared, instead of writing midnight (D2)', () => {
    const { onChange } = field();
    fireEvent.change(screen.getByTestId('f-time'), { target: { value: '' } });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('lets no day or Clear be picked from an open calendar while saving (D3)', () => {
    const { onChange, view, props } = field();
    fireEvent.click(screen.getByTestId('f'));
    view.rerender(<div className="grid"><CorrectField {...props} disabled /></div>);
    const day = screen.getByTestId('f-calendar').querySelector('[data-day="2016-03-24"] button') as HTMLButtonElement;
    fireEvent.click(day);
    fireEvent.click(screen.getByTestId('f-clear'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('names the months and days in the page language (D4)', () => {
    resetLocale();
    setupFake({ locale: 'fr' });
    field();
    fireEvent.click(screen.getByTestId('f'));
    const text = screen.getByTestId('f-calendar').textContent ?? '';
    expect(text).toMatch(/mars/i);
    expect(text).not.toMatch(/March/);
  });

  it('stays a text box for a field that is not a date, whatever its value looks like (D5)', () => {
    field({ value: '2024-03-11', asRead: '2024-03-11', date: false });
    expect((screen.getByTestId('f') as HTMLElement).tagName).toBe('INPUT');
  });
});
