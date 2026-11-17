import { useRef, useState } from 'react';
import { ChevronsUpDown, X } from 'lucide-react';
import { Divider } from '@/components/ui/bleed';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/cn';
import type { CheckCounts, CheckLaboratory, CheckRun } from './api';
import { formatNumber, formatTime, t } from './i18n';
import { labelName, orderedLabels } from './names';
import { Note } from './parts';

const COUNTS = [
  { key: 'read', name: 'check.count.read' },
  { key: 'saved', name: 'check.count.saved' },
  { key: 'held', name: 'check.count.held' },
  { key: 'failed', name: 'check.count.failed' },
] as const;
const EMPTY_COUNTS: CheckCounts = { read: 0, saved: 0, held: 0, failed: 0, resources: 0, labels: {} };
const keyOf = (laboratory: CheckLaboratory) => JSON.stringify(laboratory.code);
const nameOf = (laboratory: CheckLaboratory) => laboratory.code === null
  ? t('check.lab.unassigned')
  : laboratory.name && laboratory.name !== laboratory.code ? `${laboratory.name} · ${laboratory.code}` : laboratory.code;

/** "1 laboratory", else "{n} laboratories". */
const labCount = (n: number) => (n === 1 ? t('check.lab.countOne') : t('check.lab.count', { n: formatNumber(n) }));

/** Uses reported laboratory groups only. Decode settings cannot identify a request's laboratory. */
export function LaboratoryBrowser({ run, shown = true, v1 = false }: { run: CheckRun; shown?: boolean; v1?: boolean }) {
  // Opens on All laboratories: the run's own counts. A laboratory is chosen from there.
  const [selected, setSelected] = useState<string | null>(null);
  const [sheetQuery, setSheetQuery] = useState('');
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const laboratories = run.laboratories ?? [];
  // A chosen code that has left the run's list goes back to All.
  const current = selected === null ? null : laboratories.find(lab => keyOf(lab) === selected) ?? null;
  const name = current ? nameOf(current) : t('check.lab.all');
  const counts = current?.counts ?? run.counts ?? EMPTY_COUNTS;
  // On a v1 run "Not compared" always equals Saved, so its row is not drawn. The heading and sentence stay while the run has any label.
  const labels = orderedLabels(counts.labels ?? {}).filter(([label]) => !(v1 && label === 'unchecked'));
  const hasLabels = labels.length > 0 || (v1 && Object.keys(counts.labels ?? {}).length > 0);

  function choose(laboratory: CheckLaboratory | null) {
    setSelected(laboratory ? keyOf(laboratory) : null);
    setOpen(false);
  }
  function choices(search: string) {
    const term = search.trim().toLocaleLowerCase();
    const filtered = laboratories.filter(lab => nameOf(lab).toLocaleLowerCase().includes(term));
    const allMatches = t('check.lab.all').toLocaleLowerCase().includes(term);
    return (
      <div className="flex flex-col gap-1" data-testid="check-lab-list">
        {allMatches ? (
          <Button variant="ghost" aria-label={t('check.lab.select', { name: t('check.lab.all') })} aria-pressed={current === null}
            className={cn('h-auto min-h-14 w-full flex-col items-start justify-center gap-1 whitespace-normal rounded-none border-l-2 px-3 py-3 text-left font-normal', current === null ? 'border-primary bg-muted' : 'border-transparent')}
            onClick={() => choose(null)}>
            <span className="font-medium">{t('check.lab.all')}</span>
            <span className="text-xs text-muted-foreground">{t('check.lab.read', { n: formatNumber(run.counts?.read ?? 0) })}</span>
          </Button>
        ) : null}
        {filtered.map(lab => (
          <Button key={keyOf(lab)} variant="ghost" aria-label={t('check.lab.select', { name: nameOf(lab) })} aria-pressed={current !== null && keyOf(current) === keyOf(lab)}
            className={cn('h-auto min-h-14 w-full flex-col items-start justify-center gap-1 whitespace-normal rounded-none border-l-2 px-3 py-3 text-left font-normal', current !== null && keyOf(current) === keyOf(lab) ? 'border-primary bg-muted' : 'border-transparent')}
            onClick={() => choose(lab)}>
            <span className="break-words font-medium [overflow-wrap:anywhere]">{nameOf(lab)}</span>
            <span className="text-xs text-muted-foreground">{t('check.lab.held', { n: formatNumber(lab.counts.held) })}</span>
          </Button>
        ))}
        {!allMatches && filtered.length === 0 ? <Note tone="muted" className="px-3 py-4">{t('check.lab.noMatches')}</Note> : null}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="check-laboratory-browser">
      {/* With no per-laboratory counts from the server, the picker has nothing to offer: not drawn. */}
      {laboratories.length > 0 ? (
      <div className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-4 border-y border-border p-4">
        <Label id="check-lab-label" htmlFor="check-lab-picker" className="text-sm font-normal text-muted-foreground">{t('check.lab.label')}</Label>
        <Button ref={trigger} id="check-lab-picker" variant="outline" aria-labelledby="check-lab-label check-lab-current" aria-haspopup="dialog" aria-expanded={open} className="h-auto min-h-12 justify-between gap-3 whitespace-normal text-left font-medium"
          data-testid="check-lab-picker" onClick={() => { setSheetQuery(''); setOpen(true); }}>
          <span className="min-w-0 break-words [overflow-wrap:anywhere]" id="check-lab-current" data-testid="check-lab-current">{name}</span><ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        </Button>
      </div>
      ) : <div aria-hidden="true" className="shrink-0 border-t border-border" />}
      <div role="region" aria-label={t('check.lab.results', { name })} aria-live="polite" className="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-4 md:px-6">
        <dl className="m-0 grid shrink-0 grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4 sm:[&>div+div]:border-l sm:[&>div+div]:border-border sm:[&>div+div]:pl-4" data-testid="check-tiles">
          {COUNTS.map(item => (
            <div key={item.key} className="min-w-0" data-testid={`check-count-${item.key}`}>
              <dt className="text-xs text-muted-foreground">{t(item.name)}</dt>
              <dd className="m-0 mt-1 break-words text-2xl font-semibold tabular-nums">{formatNumber(counts[item.key])}</dd>
            </div>
          ))}
        </dl>
        {hasLabels ? (
          <>
          <Divider className="shrink-0 md:-mx-6" />
          <section className="flex shrink-0 flex-col gap-4">
            <h3 className="text-sm font-medium" data-testid="check-labels-heading">{t('check.labelsHeading')}</h3>
            {v1 ? <p className="m-0 text-sm text-muted-foreground" data-testid="check-labels-v1">{t('check.v1NotCompared')}</p> : null}
            {labels.length > 0 ? (
            <ul className="m-0 flex list-none flex-col gap-4 p-0" data-testid="check-labels">
              {labels.map(([label, value]) => (
                <li key={label} data-testid={`check-label-${label}`} className="flex flex-col gap-1.5 text-sm">
                  <span className="flex items-baseline justify-between gap-4"><span>{t('check.labelCount', { name: labelName(label), n: '' })}</span><span className="shrink-0 tabular-nums">{formatNumber(value)}</span></span>
                  <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-muted">
                    <span className="block h-full bg-primary" style={{ width: `${counts.read > 0 ? Math.min(100, Math.max(0, value / counts.read * 100)) : 0}%` }} />
                  </div>
                </li>
              ))}
            </ul>
            ) : null}
          </section>
          </>
        ) : null}
      </div>
      <footer className="flex min-h-[53px] shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground" data-testid="check-lab-footer">
        <div className="flex min-w-0 flex-col gap-1"><span>{current ? t('check.lab.scope', { name }) : t('check.lab.sourceScope')}</span><span data-testid="check-updated">{t('check.updated', { time: formatTime(run.updatedAt) })}</span></div>
        {laboratories.length > 0 ? <span>{labCount(laboratories.filter(lab => lab.code !== null).length)}</span> : null}
      </footer>
      <Sheet open={open && shown} onOpenChange={setOpen}>
        <SheetContent hideClose className="flex h-dvh w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-md" data-testid="check-lab-sheet"
          onCloseAutoFocus={event => { event.preventDefault(); if (shown) trigger.current?.focus(); }}>
          <SheetHeader className="border-b border-border px-4 py-3">
            <div className="flex items-center justify-between gap-3"><SheetTitle>{t('check.lab.title')}</SheetTitle><SheetClose asChild><Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={t('check.lab.close')}><X className="h-4 w-4" /></Button></SheetClose></div>
            <SheetDescription>{t('check.lab.choose')}</SheetDescription>
          </SheetHeader>
          <div className="p-4"><Input type="search" className="h-11 text-base" value={sheetQuery} onChange={event => setSheetQuery(event.target.value)} placeholder={t('check.lab.search')} aria-label={t('check.lab.search')} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-4">{choices(sheetQuery)}</div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
