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

  describe('the current task', () => {
    // jsdom lays nothing out, so each heading's top is set by hand: `tops[id]` is where the task's
    // heading sits relative to the top of the scrolling pane, as a reader scrolls.
    const tops: Record<string, number> = {};
    const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
    function renderInPane() {
      Element.prototype.scrollIntoView = function scrollIntoView() {};
      const ids = guides.en.sections.map((s) => s.id);
      ids.forEach((id, i) => { tops[id] = 100 + i * 400; });
      const view = render(<div data-testid="pane" style={{ overflowY: 'auto' }}><GuidePanel /></div>);
      const pane = screen.getByTestId('pane');
      pane.getBoundingClientRect = () => ({ top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
      for (const id of ids) {
        const h = document.getElementById(`guide-${id}-title`)!;
        h.getBoundingClientRect = () => ({ top: tops[id]!, bottom: tops[id]! + 20, left: 0, right: 800, width: 800, height: 20, x: 0, y: tops[id]!, toJSON: () => ({}) });
      }
      return { view, pane, ids };
    }
    const current = () => within(screen.getByTestId('guide-tasks')).getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'location').map((b) => b.textContent);
    const titleOf = (id: string) => guides.en.sections.find((s) => s.id === id)!.title;

    it('marks the first task before the reader scrolls', async () => {
      setupFake();
      const { pane, ids } = renderInPane();
      fireEvent.scroll(pane);
      await nextFrame();
      expect(current()).toEqual([titleOf(ids[0]!)]);
    });

    it('marks the task whose heading has scrolled past the top of the pane, and keeps it marked', async () => {
      setupFake();
      const { pane, ids } = renderInPane();
      // The reader scrolls the third task's heading to the top.
      ids.forEach((id, i) => { tops[id] = 100 + (i - 2) * 400 - 90; });
      fireEvent.scroll(pane);
      await nextFrame();
      expect(current()).toEqual([titleOf(ids[2]!)]);
      // The mark is not a hover style: the mouse leaving the list does not clear it.
      fireEvent.mouseLeave(screen.getByTestId('guide-tasks'));
      expect(current()).toEqual([titleOf(ids[2]!)]);
    });

    it('marks a task as soon as it is chosen from the list', () => {
      setupFake();
      renderInPane();
      const nav = screen.getByTestId('guide-tasks');
      act(() => { fireEvent.click(within(nav).getByRole('button', { name: titleOf('stops') })); });
      expect(current()).toEqual([titleOf('stops')]);
    });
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
