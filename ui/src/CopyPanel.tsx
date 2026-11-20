import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Bleed } from '@/components/ui/bleed';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { LoadingState } from '@/components/ui/spinner';
import { cn } from '@/lib/cn';
import { StripedEmpty } from '@/components/ui/striped-empty';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, canStopCopy, copyApi, isCopyLive, isReferenceCopy, type AllowedConnector, type CopyRun, type CopyStatus } from './api';
import { addRules, fromOptions, KIND_NAMES, kindOf, problems, ruleFailure, toOptions, type OptionMap, type OptionsForm } from './options';
import { formatBytes, formatNumber, formatTime, t } from './i18n';
import { ConnectorRow, DiagnoseView, NoConnector, OptionsStep, useDiagnose } from './steps';
import { DotsMenu, FieldCell, FieldLabel, MenuItem, Note, STICKY_END, TABLE_BODY, TABLE_HEAD, TABLE_ROW, usePaged } from './parts';
import { usePageActions, type PageAction } from './menu';
import { toastError, useErrorToast } from './notify';
import { InterruptionBadge, cutsOf } from '@/components/ui/interruption-badge';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The sets in the order the plugin named them, then any the order does not name. */
function setNames(run: CopyRun): string[] {
  const named = run.setOrder.filter((n) => n in run.sets);
  return [...named, ...Object.keys(run.sets).filter((n) => !named.includes(n))];
}

function totals(run: CopyRun) {
  const out = { keys: 0, rows: 0, bytes: 0, skipped: 0 };
  for (const p of Object.values(run.sets)) {
    out.keys += p.keys;
    out.rows += p.rows;
    out.bytes += p.bytes;
    out.skipped += p.skipped;
  }
  return out;
}

/** How many requests a copy holds: the keys of `requests` for a source copy, of `twins` for a
 *  reference copy. Dictionary keys are not requests. Null when the copy has no such set yet. */
export function requestCount(run: CopyRun): number | null {
  const set = run.sets[isReferenceCopy(run) ? 'twins' : 'requests'];
  return set ? set.keys : null;
}

/** Every copy status, so a status added to the SDK fails to compile here until it has a label. */
const STATUSES: Record<CopyStatus, true> = {
  queued: true, running: true, waiting: true, stopping: true, stopped: true, completed: true, failed: true, deleting: true,
};
/** Every status key the page can build. The i18n test checks each has a label in every language. */
export const COPY_STATUS_KEYS: readonly string[] = [
  ...Object.keys(STATUSES).map((s) => `copy.status.${s}`), 'copy.status.completedSkipped',
];
/** Every state a set can show. `setState` returns one of these, so the list stays whole. */
export const SET_STATES = ['deleting', 'reread', 'done', 'copying', 'waiting', 'partial', 'notStarted'] as const;
type SetState = (typeof SET_STATES)[number];

/** What one set is doing. The copy reads sets in order, so the first set not done is the one being read. */
function setState(run: CopyRun, name: string, current: string | undefined): SetState {
  const p = run.sets[name]!;
  if (run.status === 'deleting') return 'deleting';
  if (p.empty) return 'reread';
  if (p.done) return 'done';
  if (name === current && (run.status === 'running' || run.status === 'stopping')) return 'copying';
  if (name === current && run.status === 'waiting') return 'waiting';
  return p.keys > 0 ? 'partial' : 'notStarted';
}

/** A source of kind OpenLDR v1. The reference is OpenLDR v1 too, but it has no switches to turn off. */
const isV1Source = (run: CopyRun) => !isReferenceCopy(run) && kindOf(run.options) === 'openldr-v1';

/** Time left in the page language, or that it is not known yet. */
export function timeLeftText(seconds: number | null): string {
  if (seconds === null) return t('copy.left.unknown');
  if (seconds < 60) return t('copy.left.minute');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('copy.left.minutes', { m: formatNumber(minutes) });
  return t('copy.left.hours', { h: formatNumber(Math.floor(minutes / 60)), m: formatNumber(minutes % 60) });
}

/** How far a copy that has not completed got, with the time left while it runs. Null for a
 *  completed or deleting copy, and for one with no total: a CE that does not count, or a count
 *  that failed. The share is rounded down, so a copy short of its end never shows 100. */
export function copyProgress(run: CopyRun): { percent: number; text: string } | null {
  const e = run.estimate;
  if (run.status === 'completed' || run.status === 'deleting' || !e || e.total === null || e.percent === null) return null;
  const head = t('copy.progress', { percent: formatNumber(Math.floor(e.percent)), total: formatNumber(e.total) });
  return { percent: e.percent, text: run.status === 'running' ? `${head}, ${timeLeftText(e.secondsLeft)}` : head };
}

function CopyProgress({ run, testId }: { run: CopyRun; testId: string }) {
  const p = copyProgress(run);
  if (!p) return null;
  return (
    <span className="mt-1 block" data-testid={testId}>
      <Progress value={p.percent} aria-label={p.text} className="max-w-[16rem]" />
      <span className="mt-0.5 block text-xs text-muted-foreground">{p.text}</span>
    </span>
  );
}

const isFinal = (s: CopyStatus) => s === 'stopped' || s === 'completed' || s === 'failed';

/** When a live copy started. A read can take days over a slow link; the start says why the bar is
 *  where it is. A finished copy shows none: its last update says enough. */
function CopyStarted({ run, testId }: { run: CopyRun; testId: string }) {
  if (isFinal(run.status) || run.status === 'deleting' || !run.startedAt) return null;
  return <span className="block text-xs text-muted-foreground" data-testid={testId}>{t('copy.started', { time: formatTime(run.startedAt) })}</span>;
}
const statusText = (run: CopyRun) => t(run.status === 'completed' && totals(run).skipped > 0 ? 'copy.status.completedSkipped' : `copy.status.${run.status}`);

/** The request a start call sent, kept with the sets it named, so a yes resends exactly that (R35). */
interface Asked { connectorId: string; options: OptionMap; changedSets: string[] }

/** Where focus goes when a step closes: its opener, or the fallback when the opener is disabled. */
export function focusBack(opener: HTMLElement | null, fallback: HTMLElement | null) {
  const target = opener && !(opener as HTMLButtonElement).disabled ? opener : fallback;
  target?.focus();
}

/** The `inert` attribute: React 18 knows no such prop, so it goes on as a plain attribute. */
export const inert = (on: boolean) => (on ? ({ inert: '' } as Record<string, string>) : {});

/** The sheet: the form for a new source or reference, or one of them read-only. */
type SheetState = { mode: 'new' } | { mode: 'open'; copyId: string } | null;

/**
 * The sources and the reference, one row per connector, as a studio table. Add source or
 * reference (the page menu) opens a sheet with the form. Each row's own menu opens it read-only,
 * reads it again, stops or removes it. Internal names still say copy: CE's operation is a copy.
 */
export function CopyPanel({ pollMs, shown = true }: { pollMs: number; shown?: boolean }) {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Set when the allowed connectors could not be read, so the sheet does not say none is allowed.
  const [allowedError, setAllowedError] = useState<string | null>(null);
  const [connectors, setConnectors] = useState<AllowedConnector[]>([]);
  // One copy per plugin and connector.
  const [copies, setCopies] = useState<CopyRun[]>([]);
  const [sheet, setSheet] = useState<SheetState>(null);
  const [connectorId, setConnectorId] = useState<string | null>(null);
  const [form, setForm] = useState<OptionsForm>(fromOptions({}));
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  // A rule the fresh list breaks, or the list unreadable: the sentence, shown as it is.
  const [ruleNote, setRuleNote] = useState<string | null>(null);
  const [pollFailed, setPollFailed] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  // The copy the delete step is for, fixed when the step opens.
  const [deleting, setDeleting] = useState<CopyRun | null>(null);
  const [deleteText, setDeleteText] = useState('');
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [sheetMenu, setSheetMenu] = useState(false);

  const stepOpen = asked !== null || deleting !== null;
  const taken = new Set(copies.map((c) => c.connectorId));
  const free = connectors.filter((c) => !taken.has(c.id));
  // The form takes no input while a start call is out or the read-again question is open (R35).
  const formLocked = starting || asked !== null;
  const canStart = sheet?.mode === 'new' && connectorId !== null && !busy && !formLocked && Object.keys(problems(form)).length === 0
    && ruleFailure(copies, toOptions(form)) === null;

  const put = useCallback((next: CopyRun) => setCopies((list) => {
    const at = list.findIndex((c) => c.id === next.id);
    return at < 0 ? [next, ...list] : list.map((c, i) => (i === at ? next : c));
  }), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Each list loads on its own, so one failed call does not blank the other.
        const [allowed, list] = await Promise.allSettled([api.allowed(), copyApi.list()]);
        if (cancelled) return;
        if (allowed.status === 'fulfilled') setConnectors(allowed.value);
        else setAllowedError(errorText(allowed.reason));
        const failed = [allowed, list].find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed) setLoadError(errorText(failed.reason));
        if (list.status === 'fulfilled') setCopies(list.value);
      } finally {
        if (!cancelled) {
          setLoaded(true);
          document.body.setAttribute('data-openldr-ready', '1');
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Counts presses. A progress read asked for before a press can answer after it, with the older
  // status; such an answer is dropped.
  const actions = useRef(0);
  // Another tab is in front: the panel stops reading, as the v1 plugin's page does.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const liveIds = copies.filter((c) => isCopyLive(c.status)).map((c) => c.id).join(' ');

  // Every live copy is read again each `pollMs`, one read per copy at a time.
  useEffect(() => {
    if (liveIds === '') return;
    const ids = liveIds.split(' ');
    let cancelled = false;
    const inFlight = new Set<string>();
    const timer = setInterval(() => {
      if (!shownRef.current || document.visibilityState === 'hidden') return;
      for (const id of ids) {
        if (inFlight.has(id)) continue;
        inFlight.add(id);
        const at = actions.current;
        copyApi.status(id)
          .then((next) => {
            if (cancelled || at !== actions.current) return;
            setPollFailed(false);
            if (next) {
              put(next);
            } else {
              // The record is gone: the server finished a delete.
              setCopies((list) => list.filter((c) => c.id !== id));
              setDeleted(true);
            }
          })
          .catch(() => { if (!cancelled && at === actions.current) setPollFailed(true); })
          .finally(() => { inFlight.delete(id); });
      }
    }, pollMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [liveIds, pollMs, put]);

  const intro = useRef<HTMLParagraphElement>(null);
  // An empty tab shows no intro, so focus falls back to the panel itself.
  const panel = useRef<HTMLDivElement>(null);
  // The copy whose row a closing step gives focus back to.
  const returnRow = useRef<string | null>(null);
  // One stable ref per row's menu button, so Escape can give focus back to it.
  const rowRefs = useRef(new Map<string, { current: HTMLButtonElement | null }>());
  const refFor = (id: string) => {
    let ref = rowRefs.current.get(id);
    if (!ref) { ref = { current: null }; rowRefs.current.set(id, ref); }
    return ref;
  };
  const sheetMenuRef = useRef<HTMLButtonElement>(null);
  const diagnose = useDiagnose(sheet?.mode === 'new' ? connectorId : null);

  function openNew() {
    returnRow.current = null;
    setRuleNote(null);
    setDeleted(false);
    setConnectorId(free.length === 1 ? free[0]!.id : null);
    setForm(fromOptions({}));
    setSheet({ mode: 'new' });
  }

  async function start(request: { connectorId: string; options: OptionMap }, reread: boolean) {
    setBusy(true);
    setStarting(true);
    setDeleted(false);
    setRuleNote(null);
    actions.current += 1;
    try {
      // The rules are tested against a list read now, not the one read at mount: another tab or
      // the CLI may have added a reference since. The row being read again is not its own neighbour.
      let fresh: CopyRun[];
      try {
        fresh = await copyApi.list();
      } catch {
        setRuleNote(t('copy.listUnreadable'));
        return;
      }
      actions.current += 1;
      setCopies(fresh);
      const broken = ruleFailure(fresh.filter((c) => c.connectorId !== request.connectorId), request.options);
      if (broken) {
        setRuleNote(t(broken));
        return;
      }
      const out = await copyApi.start({ ...request, ...(reread ? { reread: true } : {}) });
      actions.current += 1;
      if (!reread && out.changedSets && out.changedSets.length > 0) {
        setAsked({ ...request, changedSets: out.changedSets });
      } else if (out.run) {
        put(out.run);
        setSheet((s) => (s?.mode === 'new' ? null : s));
      }
    } catch (e) {
      toastError(sheet?.mode === 'new' ? t('copy.startError', { error: errorText(e) }) : t('run.actionError', { error: errorText(e) }));
    } finally {
      setBusy(false);
      setStarting(false);
    }
  }

  async function act(copyId: string, call: (id: string) => Promise<CopyRun>) {
    setBusy(true);
    actions.current += 1;
    try {
      const next = await call(copyId);
      // Count again, so a read asked for while the press was in flight is dropped too.
      actions.current += 1;
      put(next);
    } catch (e) {
      toastError(t('run.actionError', { error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  }

  const openRun = sheet?.mode === 'open' ? copies.find((c) => c.id === sheet.copyId) ?? null : null;
  const openSets = openRun ? setNames(openRun) : [];
  const pagedSets = usePaged(openSets);
  const pagedCopies = usePaged(copies);

  // The tab's one item is always on. With every connector taken, its sheet says so and starts nothing.
  const items: PageAction[] = [];
  if (loaded && !starting && !stepOpen) items.push({ id: 'copy-new', label: t('copy.new'), onSelect: openNew });
  const rules = addRules(copies);
  const menuButton = usePageActions('copy', items, () => intro.current ?? panel.current);
  // Lasting errors: a toast that stays while the fault holds.
  useErrorToast('copy-load', loadError ? t('loadError', { error: loadError }) : null);
  useErrorToast('copy-rule', ruleNote);

  const rowButton = (id: string) => document.querySelector<HTMLElement>(`[data-testid="copy-menu-${id}"]`);
  const nameOf = (id: string) => connectors.find((c) => c.id === id)?.name ?? id;
  const typeOf = (id: string) => connectors.find((c) => c.id === id)?.type ?? null;

  if (!loaded) return <div data-testid="copy-loading" className="flex min-h-[16rem] flex-1"><LoadingState label={t('loading')} className="min-h-[16rem] flex-1" /></div>;

  // The stripes of an empty tab cancel the pane's padding, up to the tab bar when no note sits above them.
  const flush = cn('-mx-4', !pollFailed && !deleted && '-mt-4');
  const deleteSize = deleting ? totals(deleting) : null;
  const closeDelete = () => { setDeleting(null); setDeleteText(''); };
  const deleteMatches = deleting !== null && deleteText.trim() === deleting.pluginId;

  return (
    <div ref={panel} tabIndex={-1} className="flex min-h-0 flex-1 flex-col gap-3 outline-none" data-testid="copy-panel">
      <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="copy-main" {...inert(stepOpen)}>
        {/* An empty tab shows only its stripes. An allowed list that failed to load says so, not that none is allowed. */}
        {copies.length > 0 ? <Note tone="muted" ref={intro} tabIndex={-1} className="outline-none" testId="copy-intro">{t('copy.intro')}</Note> : null}
        {pollFailed ? <Note tone="muted" testId="copy-poll-error">{t('run.pollError')}</Note> : null}
        {deleted ? <Note tone="ok" testId="copy-deleted">{t('copy.deleted')}</Note> : null}
        {copies.length === 0 ? null : connectors.length > 0 && free.length === 0 ? <Note tone="muted" testId="copy-all-taken">{t('copy.allTaken')}</Note> : <Note tone="muted">{t('copy.connectorHelp')}</Note>}

        {allowedError === null && connectors.length === 0 && copies.length === 0 ? <NoConnector className={flush} /> : copies.length === 0 ? (
          <div data-testid="copy-empty" className={cn('flex min-h-[16rem] flex-1', flush)}>
            <StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t(loadError ? 'page.loadFailed' : 'copy.empty')}</StripedEmpty>
          </div>
        ) : (
          <Bleed className="flex min-h-0 flex-1 flex-col border-t border-border">
            {/* Only the rows scroll: the header stays in view and the pagination stays under them. */}
            <Table data-testid="copy-table" wrapperClassName="min-h-0 flex-1">
              <TableHeader className={TABLE_HEAD}>
                <TableRow>
                  <TableHead scope="col">{t('copy.col.connector')}</TableHead>
                  <TableHead scope="col">{t('copy.col.role')}</TableHead>
                  <TableHead scope="col">{t('copy.col.kind')}</TableHead>
                  <TableHead scope="col">{t('copy.col.status')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('copy.col.requests')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('copy.col.rows')}</TableHead>
                  <TableHead scope="col" className="text-right">{t('copy.col.bytes')}</TableHead>
                  <TableHead scope="col">{t('copy.col.updated')}</TableHead>
                  <TableHead scope="col" className={`w-12 ${STICKY_END}`}><span className="sr-only">{t('copy.menu')}</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className={TABLE_BODY}>
                {pagedCopies.shown.map((run) => {
                  const sum = totals(run);
                  const requests = requestCount(run);
                  const canStop = !busy && canStopCopy(run.status);
                  const canEnd = !busy && isFinal(run.status);
                  // While waiting, the error is why it waits, not a fault: it shows quietly.
                  const waitingError = run.status === 'waiting' ? run.waiting?.error ?? null : null;
                  return (
                    <TableRow key={run.id} className={TABLE_ROW} data-testid={`copy-row-${run.id}`} data-copy-status={run.status}>
                      <TableCell>
                        <span className="block font-medium [overflow-wrap:anywhere]">{nameOf(run.connectorId)}</span>
                        {typeOf(run.connectorId) ? <span className="block text-xs text-muted-foreground">{typeOf(run.connectorId)}</span> : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant={isReferenceCopy(run) ? 'outline' : 'secondary'} data-testid={`copy-role-${run.id}`}>
                          {t(isReferenceCopy(run) ? 'check.reference' : 'check.source')}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap" data-testid={`copy-kind-${run.id}`}>{t(KIND_NAMES[kindOf(run.options)])}</TableCell>
                      <TableCell className="min-w-[12rem]">
                        <span className="block" data-testid={`copy-status-${run.id}`}>{statusText(run)}</span>
                        {/* A cut by a restart or crash, and how it came back (demo.4 item 9). */}
                        <InterruptionBadge interruptions={cutsOf(run)} testId={`copy-cuts-${run.id}`} />
                        <CopyProgress run={run} testId={`copy-progress-${run.id}`} />
                        <CopyStarted run={run} testId={`copy-started-${run.id}`} />
                        {run.status === 'waiting' && run.waiting ? (
                          <span className="block text-xs text-muted-foreground" data-testid={`copy-waiting-${run.id}`}>
                            {t('copy.waiting', { n: formatNumber(run.waiting.attempt), since: formatTime(run.waiting.since) })}
                          </span>
                        ) : null}
                        {waitingError ? (
                          <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]" data-tone="muted" data-testid={`copy-last-error-${run.id}`}>{t('copy.lastError', { error: waitingError })}</span>
                        ) : run.lastError ? (
                          <span className="block text-xs text-destructive [overflow-wrap:anywhere]" data-tone="error" data-testid={`copy-last-error-${run.id}`}>{t('copy.lastError', { error: run.lastError })}</span>
                        ) : null}
                        {/* A read of an OpenLDR v1 source that fails may be a missing table: say which switch to turn off. */}
                        {isV1Source(run) && (run.status === 'failed' || waitingError) ? (
                          <span className="block text-xs text-muted-foreground" data-testid={`copy-v1-hint-${run.id}`}>{t('copy.v1ReadHint')}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums" data-testid={`copy-requests-${run.id}`}>{requests === null ? '' : formatNumber(requests)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(sum.rows)}</TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">{formatBytes(sum.bytes)}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{formatTime(run.updatedAt)}</TableCell>
                      <TableCell className={`text-right ${STICKY_END}`}>
                        <DotsMenu
                          testId={`copy-menu-${run.id}`}
                          label={t('copy.menu')}
                          open={rowMenu === run.id}
                          onOpenChange={(o) => setRowMenu(o ? run.id : (m) => (m === run.id ? null : m))}
                          disabled={false}
                          triggerRef={refFor(run.id)}
                          fallback={() => intro.current ?? panel.current}
                        >
                          <MenuItem data-testid="copy-open" onSelect={() => { returnRow.current = run.id; setSheet({ mode: 'open', copyId: run.id }); }}>{t('copy.open')}</MenuItem>
                          {/* Each item is offered only when the server would accept it. */}
                          {canEnd ? (
                            <MenuItem data-testid="copy-readagain" onSelect={() => { returnRow.current = run.id; void start({ connectorId: run.connectorId, options: run.options }, false); }}>{t('copy.readAgain')}</MenuItem>
                          ) : null}
                          {canStop ? <MenuItem data-testid="copy-stop" onSelect={() => { void act(run.id, copyApi.stop); }}>{t('copy.stop')}</MenuItem> : null}
                          {canEnd ? (
                            <MenuItem data-testid="copy-delete" className="text-destructive focus:text-destructive" onSelect={() => { returnRow.current = run.id; setDeleteText(''); setDeleting(run); }}>{t('copy.delete')}</MenuItem>
                          ) : null}
                        </DotsMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {pagedCopies.bar('copy-pages')}
          </Bleed>
        )}
      </div>

      <Sheet open={sheet !== null} onOpenChange={(o) => { if (!o) { setSheet(null); setSheetMenu(false); setRuleNote(null); } }}>
        <SheetContent
          className="flex h-dvh w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
          data-testid="copy-sheet"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            focusBack(returnRow.current ? rowButton(returnRow.current) : menuButton?.current ?? null, intro.current ?? panel.current);
          }}
        >
          <SheetHeader className="border-b border-border px-6 py-4">
            <div className="flex items-center justify-between gap-2 pr-6">
              <SheetTitle className="min-w-0 [overflow-wrap:anywhere]">
                {openRun ? t('copy.openTitle', { role: t(isReferenceCopy(openRun) ? 'check.reference' : 'check.source'), connector: nameOf(openRun.connectorId) }) : t('copy.new')}
              </SheetTitle>
              {sheet?.mode === 'new' ? (
                <DotsMenu
                  testId="copy-sheet-actions"
                  label={t('page.actions')}
                  open={sheetMenu}
                  onOpenChange={setSheetMenu}
                  disabled={!canStart && (connectorId === null || diagnose.running)}
                  triggerRef={sheetMenuRef}
                  fallback={() => null}
                >
                  {connectorId && !diagnose.running ? (
                    <MenuItem data-testid="diag-run" onSelect={() => { void diagnose.check(connectorId); }}>{t('source.check')}</MenuItem>
                  ) : null}
                  {canStart && connectorId ? (
                    <MenuItem
                      data-testid="copy-start"
                      onSelect={() => { sheetMenuRef.current?.focus(); void start({ connectorId, options: toOptions(form) }, false); }}
                    >
                      {t('copy.start')}
                    </MenuItem>
                  ) : null}
                </DotsMenu>
              ) : null}
            </div>
            <SheetDescription>{t('copy.help')}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4 text-sm">
            {sheet?.mode === 'new' ? (
              <>
                <OptionsStep
                  form={form}
                  readOnly={formLocked}
                  idPrefix="copy-opt"
                  onChange={setForm}
                  fields={connectorId !== null}
                  className="lg:grid-cols-[auto_1fr]"
                  rules={rules}
                  lead={<ConnectorRow connectors={free} noneFree={free.length === 0 ? (connectors.length === 0 && allowedError !== null ? t('loadError', { error: allowedError }) : t(connectors.length === 0 ? 'source.none' : 'copy.noFreeConnector')) : undefined} connectorId={connectorId} onPick={(id) => { if (!formLocked) { setConnectorId(id); } }} disabled={formLocked} />}
                />
                {/* The menu offers no Start while a start call is out, so this line says it is under way. */}
                <div className="text-sm text-muted-foreground empty:hidden" role="status" data-testid="copy-starting">{starting ? t('copy.starting') : null}</div>
                <DiagnoseView diag={diagnose.diag} running={diagnose.running} />
                <Note tone="muted">{t('copy.connectorAccess')}</Note>
              </>
            ) : null}
            {openRun ? (
              <>
                <OptionsStep
                  form={fromOptions(openRun.options)}
                  readOnly
                  idPrefix="copy-opt"
                  onChange={() => {}}
                  className="lg:grid-cols-[auto_1fr]"
                  lead={(
                    <>
                      <FieldLabel htmlFor="copy-open-connector">{t('source.label')}</FieldLabel>
                      <FieldCell><span id="copy-open-connector" className="flex h-9 items-center font-medium">{nameOf(openRun.connectorId)}</span></FieldCell>
                    </>
                  )}
                />
                {isCopyLive(openRun.status) ? (
                  <Note tone="muted" testId="copy-locked">
                    {t(openRun.status === 'stopping' ? 'copy.lockedStopping' : openRun.status === 'deleting' ? 'copy.lockedDeleting' : 'copy.locked')}
                  </Note>
                ) : null}
                <div>
                  <p className="m-0 flex flex-wrap items-center gap-2 font-medium"><span data-testid="copy-status">{statusText(openRun)}</span><InterruptionBadge interruptions={cutsOf(openRun)} testId="copy-cuts" /></p>
                  <CopyProgress run={openRun} testId="copy-progress" />
                  <CopyStarted run={openRun} testId="copy-started" />
                </div>
                <div className="flex flex-col border-y border-border">
                  <Table data-testid="copy-sets" wrapperClassName="sm:max-h-[24rem]">
                    <TableHeader className={TABLE_HEAD}>
                      <TableRow>
                        <TableHead scope="col">{t('copy.col.set')}</TableHead>
                        {/* State second, so it is on screen at phone width. */}
                        <TableHead scope="col">{t('copy.col.state')}</TableHead>
                        <TableHead scope="col" className="text-right">{t('copy.col.keys')}</TableHead>
                        <TableHead scope="col" className="text-right">{t('copy.col.rows')}</TableHead>
                        <TableHead scope="col" className="text-right">{t('copy.col.bytes')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className={TABLE_BODY}>
                      {pagedSets.shown.map((name) => {
                        const p = openRun.sets[name]!;
                        const current = openSets.find((n) => !openRun.sets[n]!.done);
                        return (
                          <TableRow key={name} className={TABLE_ROW} data-set={name} data-testid={`copy-set-${name}`}>
                            <TableCell className="font-mono text-xs">{name}</TableCell>
                            <TableCell className="whitespace-nowrap">{t(`copy.set.${setState(openRun, name, current)}`)}</TableCell>
                            <TableCell className="whitespace-nowrap text-right tabular-nums" data-testid={`copy-set-keys-${name}`}>
                              {/* Keys read of the source's count, while the set is still being read. */}
                              {!p.done && typeof p.total === 'number' ? t('copy.keysOf', { n: formatNumber(p.keys), total: formatNumber(p.total) }) : formatNumber(p.keys)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{formatNumber(p.rows)}</TableCell>
                            <TableCell className="whitespace-nowrap text-right tabular-nums">{formatBytes(p.bytes)}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  {pagedSets.bar('copy-sets-pages')}
                </div>
                {totals(openRun).skipped > 0 ? (
                  // role="status", not "alert": the count can rise on every read during a run.
                  <Note tone="warn" role="status" testId="copy-skipped">{t('copy.skipped', { n: formatNumber(totals(openRun).skipped) })}</Note>
                ) : null}
                <Note tone="muted" testId="copy-updated">{t('copy.updated', { time: formatTime(openRun.updatedAt) })}</Note>
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={asked !== null} onOpenChange={(o) => { if (!o) setAsked(null); }}>
        <AlertDialogContent
          data-testid="copy-reread-dialog"
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(sheet?.mode === 'new' ? sheetMenuRef.current : returnRow.current ? rowButton(returnRow.current) : menuButton?.current ?? null, intro.current ?? panel.current); }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('copy.rereadTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{asked ? t('copy.rereadBody', { sets: asked.changedSets.join(', ') }) : null}</AlertDialogDescription>
          </AlertDialogHeader>
          <Note tone="muted">{t('copy.rereadHelp')}</Note>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="copy-reread-no">{t('copy.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              data-testid="copy-reread-yes"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (!asked) return;
                // Exactly what the server answered about, never the form as it stands now (R35).
                const { changedSets: _named, ...request } = asked;
                setAsked(null);
                void start(request, true);
              }}
            >
              {t('copy.rereadYes')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* A dialog, not a sheet: it is the type-to-confirm step before a delete (AGENTS.md, section 5). */}
      <Dialog open={deleting !== null} onOpenChange={(o) => { if (!o) closeDelete(); }}>
        <DialogContent
          className="w-full max-w-md"
          data-testid="copy-delete-dialog"
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(returnRow.current ? rowButton(returnRow.current) : null, intro.current ?? panel.current); }}
        >
          <DialogHeader>
            <DialogTitle>{t('copy.deleteTitle')}</DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {deleting && deleteSize ? t('copy.deleteBody', { connector: nameOf(deleting.connectorId), rows: formatNumber(deleteSize.rows), size: formatBytes(deleteSize.bytes) }) : null}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 pt-2">
            <Label htmlFor="copy-delete-input" className="text-xs font-normal text-muted-foreground">{deleting ? t('copy.deleteType', { id: deleting.pluginId }) : null}</Label>
            <Input
              id="copy-delete-input"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={deleteText}
              data-testid="copy-delete-input"
              onChange={(e) => setDeleteText(e.currentTarget.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" data-testid="copy-delete-cancel" onClick={closeDelete}>{t('copy.cancel')}</Button>
            <Button
              data-testid="copy-delete-confirm"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={!deleteMatches}
              onClick={() => {
                if (!deleting || !deleteMatches) return;
                const target = deleting;
                closeDelete();
                void act(target.id, copyApi.remove);
              }}
            >
              {t('copy.deleteConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
