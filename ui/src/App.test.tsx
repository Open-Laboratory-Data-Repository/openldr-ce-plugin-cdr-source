import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from './App';
import { resetLocale } from './i18n';
import { copyRun, setupFake } from './testing/fake';

// Layer proven here: the tabs of the page against the SDK mock, in jsdom. Not proven: layout.
// Radix moves focus between tabs a tick after the key, so the key steps wait for it.

const tab = (name: string) => screen.getByTestId(`tab-${name}`);
const panelOf = (id: string) => screen.getByTestId(id).closest('[role="tabpanel"]') as HTMLElement;

beforeEach(() => resetLocale());

describe('tabs', () => {
  it('opens on Copy and switches to Check and Held back, keeping each panel once opened', async () => {
    setupFake({ copies: [copyRun()] });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Sources', 'Processing', 'Feedback', 'Guide']);
    expect(tab('copy').getAttribute('aria-selected')).toBe('true');
    // A panel is not in the page until its tab is first opened.
    expect(screen.queryByTestId('check-panel')).toBeNull();
    expect(tab('check').hasAttribute('aria-controls')).toBe(false);

    fireEvent.click(tab('check'));
    await screen.findByTestId('check-panel');
    expect(tab('check').getAttribute('aria-selected')).toBe('true');
    expect(tab('check').getAttribute('aria-controls')).toBe('panel-check');
    expect(panelOf('copy-panel').hidden).toBe(true);
    expect(panelOf('check-panel').hidden).toBe(false);

    fireEvent.click(tab('held'));
    await screen.findByTestId('held-panel');
    expect(panelOf('check-panel').hidden).toBe(true);
    expect(panelOf('held-panel').hidden).toBe(false);

    fireEvent.click(tab('copy'));
    expect(panelOf('copy-panel').hidden).toBe(false);
    expect(panelOf('held-panel').hidden).toBe(true);
  });

  it('moves between tabs with the arrow keys, Home and End', async () => {
    setupFake();
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    act(() => tab('copy').focus());
    const step = async (from: string, key: string, to: string) => {
      // Radix moves focus a tick later, outside the key's own act.
      await act(async () => { fireEvent.keyDown(tab(from), { key }); await new Promise((r) => setTimeout(r, 0)); });
      await waitFor(() => expect(tab(to).getAttribute('aria-selected')).toBe('true'));
      expect(document.activeElement).toBe(tab(to));
    };
    await step('copy', 'ArrowRight', 'check');
    await step('check', 'End', 'guide');
    await step('guide', 'ArrowRight', 'copy');
    await step('copy', 'ArrowLeft', 'guide');
    await step('guide', 'ArrowLeft', 'held');
    await step('held', 'Home', 'copy');
    // Only the tab in front is in the Tab order.
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('names the tabs in French and Portuguese', async () => {
    for (const [locale, names] of [['fr', ['Sources', 'Traitement', 'Retours', 'Guide']], ['pt', ['Origens', 'Processamento', 'Feedback', 'Guia']]] as const) {
      resetLocale();
      setupFake({ locale });
      const view = render(<App pollMs={5} />);
      await screen.findByTestId('copy-panel');
      expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(names);
      view.unmount();
    }
  });
});

describe('the Guide tab', () => {
  it('opens the guide, draws no dots menu there and keeps its place in the tab bar', async () => {
    setupFake({ copies: [copyRun()] });
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    expect(screen.getByTestId('page-actions')).toBeTruthy();
    fireEvent.click(tab('guide'));
    await screen.findByTestId('guide-panel');
    expect(tab('guide').getAttribute('aria-selected')).toBe('true');
    expect(panelOf('guide-panel').hidden).toBe(false);
    expect(panelOf('copy-panel').hidden).toBe(true);
    // The menu has no items on the Guide tab, so it is not drawn. A box of the same size holds its place.
    expect(screen.queryByTestId('page-actions')).toBeNull();
    const spacer = screen.getByTestId('page-actions-spacer');
    expect(spacer.getAttribute('aria-hidden')).toBe('true');
    expect(spacer.className).toContain('h-8');
    expect(spacer.className).toContain('w-8');
    expect(spacer.className).toContain('shrink-0');
    // Back on Copy, the menu is drawn again with its items.
    fireEvent.click(tab('copy'));
    expect(screen.getByTestId('page-actions')).toBeTruthy();
    expect(screen.queryByTestId('page-actions-spacer')).toBeNull();
  });

  it('lets the guide scroll as a whole', async () => {
    setupFake();
    render(<App pollMs={5} />);
    await screen.findByTestId('copy-panel');
    fireEvent.click(tab('guide'));
    await screen.findByTestId('guide-panel');
    expect(panelOf('guide-panel').className).toContain('overflow-y-auto');
  });
});
