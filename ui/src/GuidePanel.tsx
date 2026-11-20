import { Fragment, useEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { guides, quote } from './guide';
import type { Block, Line, Part } from './guide/types';
import { resolveLocale } from './i18n';

// The Guide tab: the plugin's own user guide, in the page language. The words are in guide/,
// one module per language. A control is quoted from the page's own strings, so the guide names
// it as the page shows it. The page loads nothing, so the guide has no picture and no link out.
// A line that names another task jumps to it inside the tab.

const titleId = (id: string) => `guide-${id}-title`;

/** Brings a task's heading into view and gives it focus, so a keyboard user lands there too. */
function jump(id: string) {
  const heading = document.getElementById(titleId(id));
  if (!heading) return;
  heading.scrollIntoView?.({ block: 'start' });
  heading.focus({ preventScroll: true });
}

/** The nearest ancestor that scrolls the guide: the tab's pane in the page, else the document. */
function scrollPane(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === 'auto' || y === 'scroll') return p;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

/** The task the reader is in: the last one whose heading has scrolled past the pane's top, or the
 *  last task once the pane is scrolled to its end (a short last task never reaches the top). A task
 *  chosen from the list stays current until the reader scrolls by wheel, touch or key. The studio's
 *  docs page marks its "On this page" list the same way. */
function useCurrentTask(root: RefObject<HTMLDivElement | null>, ids: string[]) {
  const [current, setCurrent] = useState<string | null>(ids[0] ?? null);
  const held = useRef(false);
  useEffect(() => {
    const el = root.current;
    if (!el || ids.length === 0) return;
    const pane = scrollPane(el);
    const target: HTMLElement | Window = pane === document.scrollingElement || pane === document.documentElement ? window : pane;
    let frame = 0;
    const update = () => {
      frame = 0;
      if (held.current) return;
      const top = (target === window ? 0 : pane.getBoundingClientRect().top) + 24;
      let id = ids[0]!;
      for (const x of ids) {
        const h = document.getElementById(titleId(x));
        if (h && h.getBoundingClientRect().top <= top) id = x;
      }
      if (pane.clientHeight > 0 && pane.scrollHeight > pane.clientHeight
        && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) id = ids[ids.length - 1]!;
      setCurrent(id);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    const release = () => { held.current = false; };
    update();
    target.addEventListener('scroll', onScroll, { passive: true });
    for (const type of ['wheel', 'touchstart', 'keydown'] as const) target.addEventListener(type, release, { passive: true });
    return () => {
      target.removeEventListener('scroll', onScroll);
      for (const type of ['wheel', 'touchstart', 'keydown'] as const) target.removeEventListener(type, release);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [root, ids]);
  const choose = (id: string) => { held.current = true; setCurrent(id); };
  return [current, choose] as const;
}

function PartView({ part }: { part: Part }) {
  const locale = resolveLocale();
  if (typeof part === 'string') return <>{part}</>;
  if ('ui' in part) return <strong className="font-semibold">{quote(locale, part.ui)}</strong>;
  if ('studio' in part) return <strong className="font-semibold">{part.studio}</strong>;
  if ('code' in part) return <code className="rounded bg-muted px-1 font-mono text-xs">{part.code}</code>;
  return (
    <Button
      variant="ghost"
      size="sm"
      data-testid="guide-see"
      className="h-auto p-0 align-baseline text-sm font-normal text-primary underline underline-offset-2 hover:bg-transparent hover:text-primary"
      onClick={() => jump(part.see)}
    >
      {part.text}
    </Button>
  );
}

const LineView = ({ line }: { line: Line }) => <>{line.map((p, i) => <PartView key={i} part={p} />)}</>;

function BlockView({ block, resultLabel }: { block: Block; resultLabel: string }) {
  if ('steps' in block) {
    return (
      <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5">
        {block.steps.map((s, i) => <li key={i} className="pl-1"><LineView line={s} /></li>)}
      </ol>
    );
  }
  if ('terms' in block) {
    return (
      <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,14rem)_1fr] sm:gap-y-2">
        {block.terms.map((x, i) => (
          <Fragment key={i}>
            <dt className="font-semibold [overflow-wrap:anywhere] max-sm:mt-1"><LineView line={x.term} /></dt>
            <dd className="m-0"><LineView line={x.text} /></dd>
          </Fragment>
        ))}
      </dl>
    );
  }
  if ('para' in block) return <p className="m-0"><LineView line={block.para} /></p>;
  return <p className="m-0"><strong className="font-semibold">{resultLabel}</strong> <LineView line={block.result} /></p>;
}

/** The guide: on a wide frame a list of the tasks beside a text column of about 80 characters;
 *  on a phone one column, the task list first. */
export function GuidePanel() {
  const g = guides[resolveLocale()];
  const root = useRef<HTMLDivElement>(null);
  const [ids] = useState(() => g.sections.map((s) => s.id));
  const [current, choose] = useCurrentTask(root, ids);
  return (
    <div ref={root} className="flex flex-col gap-6 lg:flex-row lg:items-start lg:gap-10" data-testid="guide-panel">
      <nav aria-label={g.tasksLabel} className="flex flex-col gap-1 lg:sticky lg:top-0 lg:w-60 lg:shrink-0" data-testid="guide-tasks">
        <h2 className="m-0 px-2 text-xs font-semibold text-muted-foreground" id="guide-tasks-title">{g.tasksLabel}</h2>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-labelledby="guide-tasks-title">
          {g.sections.map((s) => (
            <li key={s.id}>
              <Button
                variant="ghost"
                size="sm"
                aria-current={s.id === current ? 'location' : undefined}
                className={cn('h-auto w-full justify-start whitespace-normal px-2 py-1 text-left font-normal', s.id === current && 'bg-accent text-primary')}
                onClick={() => { choose(s.id); jump(s.id); }}
              >
                {s.title}
              </Button>
            </li>
          ))}
        </ul>
      </nav>
      <article className="flex min-w-0 max-w-[80ch] flex-1 flex-col gap-8 text-sm leading-relaxed text-foreground" data-testid="guide-text">
        <header className="flex flex-col gap-2">
          <h1 className="m-0 text-base font-semibold">{g.title}</h1>
          <p className="m-0 text-muted-foreground" data-testid="guide-summary">{g.summary}</p>
        </header>
        {g.sections.map((s) => (
          <section key={s.id} id={`guide-${s.id}`} data-testid={`guide-${s.id}`} aria-labelledby={titleId(s.id)} className="flex flex-col gap-3">
            <h2 id={titleId(s.id)} tabIndex={-1} className="m-0 scroll-mt-4 text-base font-semibold outline-none">{s.title}</h2>
            {s.lead ? <p className="m-0 text-muted-foreground">{s.lead}</p> : null}
            {s.blocks.map((b, i) => <BlockView key={i} block={b} resultLabel={g.resultLabel} />)}
          </section>
        ))}
      </article>
    </div>
  );
}
