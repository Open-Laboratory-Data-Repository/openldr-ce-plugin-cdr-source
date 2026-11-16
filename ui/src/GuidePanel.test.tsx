import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { GuidePanel } from './GuidePanel';
import { guides } from './guide';
import { resetLocale } from './i18n';
import { setupFake } from './testing/fake';

// Layer proven here: what the Guide tab draws, in jsdom. Not proven: the width of the text
// column or the two-column layout, which only a browser lays out.

beforeEach(() => resetLocale());

describe('GuidePanel', () => {
  it('draws the summary, a task list and each task with its numbered steps', () => {
    setupFake();
    render(<GuidePanel />);
    const g = guides.en;
    expect(screen.getByTestId('guide-summary').textContent).toBe(g.summary);
    const nav = screen.getByTestId('guide-tasks');
    expect(within(nav).getAllByRole('button').map((b) => b.textContent)).toEqual(g.sections.map((s) => s.title));
    for (const s of g.sections) {
      const section = screen.getByTestId(`guide-${s.id}`);
      expect(within(section).getByRole('heading', { level: 2 }).textContent).toBe(s.title);
      const steps = s.blocks.reduce((n, b) => n + ('steps' in b ? b.steps.length : 0), 0);
      expect(section.querySelectorAll('ol > li').length).toBe(steps);
    }
  });

  it('puts the task list before the text, so a phone shows it first', () => {
    setupFake();
    render(<GuidePanel />);
    const nav = screen.getByTestId('guide-tasks');
    const text = screen.getByTestId('guide-text');
    expect(nav.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The text column is held to about 80 characters.
    expect(text.className).toContain('max-w-[80ch]');
  });

  it('quotes the page strings for controls in bold', () => {
    setupFake();
    render(<GuidePanel />);
    const copy = screen.getByTestId('guide-copy-source');
    const bold = [...copy.querySelectorAll('strong')].map((b) => b.textContent);
    expect(bold).toContain('Add source or reference');
    expect(bold).toContain('Start reading');
  });

  it('jumps to a task from the task list and gives its heading focus', () => {
    setupFake();
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this); };
    render(<GuidePanel />);
    const nav = screen.getByTestId('guide-tasks');
    act(() => { fireEvent.click(within(nav).getByRole('button', { name: guides.en.sections.find((x) => x.id === 'stops')!.title })); });
    const heading = within(screen.getByTestId('guide-stops')).getByRole('heading', { level: 2 });
    expect(document.activeElement).toBe(heading);
    expect(scrolled).toContain(heading);
  });

  it('jumps to another task from a line that names it, inside the tab', () => {
    setupFake();
    Element.prototype.scrollIntoView = function scrollIntoView() {};
    render(<GuidePanel />);
    const stops = screen.getByTestId('guide-stops');
    const link = within(stops).getAllByTestId('guide-see')[0]!;
    expect(link.tagName).toBe('BUTTON');
    act(() => { fireEvent.click(link); });
    expect(document.activeElement).toBe(within(screen.getByTestId('guide-after-fix')).getByRole('heading', { level: 2 }));
  });

  it('draws the guide in French and Portuguese', () => {
    for (const locale of ['fr', 'pt'] as const) {
      resetLocale();
      setupFake({ locale });
      const view = render(<GuidePanel />);
      expect(screen.getByTestId('guide-summary').textContent).toBe(guides[locale].summary);
      expect(screen.getByTestId('guide-copy-source').querySelectorAll('strong')[1]?.textContent).toBe(locale === 'fr' ? 'Ajouter une source ou une référence' : 'Adicionar origem ou referência');
      view.unmount();
    }
  });
});
