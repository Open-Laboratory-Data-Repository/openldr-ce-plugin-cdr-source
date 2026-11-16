import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Bleed } from '@/components/ui/bleed';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadingState } from '@/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, canStopCopy, copyApi, isCopyLive, type AllowedConnector, type CopyRun, type CopyStatus } from './api';
import { fromOptions, problems, toOptions, type OptionsForm } from './options';
import { formatBytes, formatNumber, formatTime, t } from './i18n';
import { OptionsStep, SourceStep } from './steps';
import { Dot, DotsMenu, MenuItem, Note, usePaged } from './parts';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The sets in the order the plugin named them, then any the order does not name. */
function setNames(run: CopyRun): string[] {
  const named = run.setOrder.filter((n) => n in run.sets);
  return [...named, ...Object.keys(run.sets).filter((n) => !named.includes(n))];
}

function totals(run: CopyRun) {
  const out = { keys: 0, rows: 0, bytes: 0, skipped: 0, requests: 0, hasRequests: false };
  for (const p of Object.values(run.sets)) {
    out.keys += p.keys;
    out.rows += p.rows;
    out.bytes += p.bytes;
    out.skipped += p.skipped;
  }
  // Requests are the keys of the `requests` set alone. Dictionary keys are not requests.
  const requests = run.sets['requests'];
  if (requests) {
    out.requests = requests.keys;
    out.hasRequests = true;
  }
  return out;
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

/** The request a start call sent, kept with the sets it named, so a yes resends exactly that (R35). */
interface Asked { connectorId: string; options: Record<string, string>; changedSets: string[] }

/** The page's two dots menus: Start at the top, Stop and Delete on the copy card. One is open at most. */
type MenuName = 'start' | 'card';

/** Where focus goes when a step closes: its opener, or the fallback when the opener is disabled. */
export function focusBack(opener: HTMLElement | null, fallback: HTMLElement | null) {
  const target = opener && !(opener as HTMLButtonElement).disabled ? opener : fallback;
  target?.focus();
}

/** The `inert` attribute: React 18 knows no such prop, so it goes on as a plain attribute. */
export const inert = (on: boolean) => (on ? ({ inert: '' } as Record<string, string>) : {});

/**
 * Pick a connector and the database names, start a copy, and watch, stop or delete it.
 */
export function CopyPanel({ pollMs, shown = true }: { pollMs: number; shown?: boolean }) {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectors, setConnectors] = useState<AllowedConnector[]>([]);
  // One copy per plugin and connector, so the picked connector names the copy shown.
  const [copies, setCopies] = useState<CopyRun[]>([]);
  const [connectorId, setConnectorId] = useState<string | null>(null);
  const [form, setForm] = useState<OptionsForm>(fromOptions({}));
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pollFailed, setPollFailed] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [openMenu, setOpenMenu] = useState<MenuName | null>(null);
  const menuOpen = openMenu === 'card';
  const startMenuOpen = openMenu === 'start';
  const [asked, setAsked] = useState<Asked | null>(null);
  // The copy the delete step is for, fixed when the step opens.
  const [deleting, setDeleting] = useState<CopyRun | null>(null);
  const [deleteText, setDeleteText] = useState('');

  const run = copies.find((c) => c.connectorId === connectorId) ?? null;
  const live = run !== null && isCopyLive(run.status);
  const stepOpen = asked !== null || deleting !== null;
  // The picker takes no input while a start call is out or a step is open (R35). A live copy does
  // not lock it: with two connectors, the other one's copy can be seen or started.
  const pickerLocked = starting || stepOpen;
  // The form also takes no input while the copy shown is live.
  const locked = live || pickerLocked;
  // The dots menu holds Stop and Delete. When neither can be used any more, it closes.
  const menuUsable = run !== null && !busy
    && (canStopCopy(run.status) || run.status === 'stopped' || run.status === 'completed' || run.status === 'failed');
  // The Start menu's one item. Its button is off when this is false (R3).
  const canStart = connectorId !== null && !busy && !locked && Object.keys(problems(form)).length === 0;

  const put = useCallback((next: CopyRun) => setCopies((list) => [next, ...list.filter((c) => c.id !== next.id)]), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Each list loads on its own, so one failed call does not blank the other.
        const [allowed, list] = await Promise.allSettled([api.allowed(), copyApi.list()]);
        if (cancelled) return;
        if (allowed.status === 'fulfilled') setConnectors(allowed.value);
        const failed = [allowed, list].find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed) setLoadError(errorText(failed.reason));
        if (list.status === 'fulfilled') {
          setCopies(list.value);
          // Copies come newest first. Open on one that is still going, else on the newest.
          const open = list.value.find((c) => isCopyLive(c.status)) ?? list.value[0];
          if (open) {
            setConnectorId(open.connectorId);
            setForm(fromOptions(open.options));
          }
        }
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
  // The interval can fire once between the render that ends the copy and the effect's cleanup.
  const liveRef = useRef(live);
  liveRef.current = live;
  // Another tab is in front: the panel stops reading the copy, as the v1 plugin's page does.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const runId = run?.id ?? null;

  useEffect(() => {
    if (runId === null || !live) return;
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      // Nobody is looking: the browser tab is hidden.
      if (inFlight || !liveRef.current || !shownRef.current || document.visibilityState === 'hidden') return;
      inFlight = true;
      const at = actions.current;
      copyApi.status(runId)
        .then((next) => {
          if (cancelled || at !== actions.current) return;
          setPollFailed(false);
          if (next) {
            put(next);
          } else {
            // The record is gone: the server finished a delete.
            setCopies((list) => list.filter((c) => c.id !== runId));
            setDeleted(true);
          }
        })
        .catch(() => { if (!cancelled && at === actions.current) setPollFailed(true); })
        .finally(() => { inFlight = false; });
    }, pollMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [runId, live, pollMs, put]);

  // When a copy stops, fails or finishes, the form opens again with the options it had.
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live && run) setForm(fromOptions(run.options));
    wasLive.current = live;
  }, [live, run]);

  const menuButton = useRef<HTMLButtonElement>(null);
  const startMenuButton = useRef<HTMLButtonElement>(null);
  const statusLine = useRef<HTMLSpanElement>(null);
  const focusInMenu = () => document.activeElement?.closest('[role="menu"]') != null;
  // The dots button is disabled once nothing in the menu can be used, so focus goes to the status line.
  useEffect(() => {
    if (!menuOpen || menuUsable) return;
    setOpenMenu((o) => (o === 'card' ? null : o));
    statusLine.current?.focus();
  }, [menuOpen, menuUsable]);
  // R3, the same for the Start menu. Focus moves only if it was in the menu, which is going.
  useEffect(() => {
    if (!startMenuOpen || canStart) return;
    const hadFocus = focusInMenu();
    setOpenMenu((o) => (o === 'start' ? null : o));
    if (hadFocus) statusLine.current?.focus();
  }, [startMenuOpen, canStart]);

  // R33: the Start menu button is off while a start call is out, so a browser drops its focus to
  // the page body, and the closing menu then sends it to the status line. When the call ends,
  // focus that is on the body, that button or the status line goes to the button if it is on,
  // else to the copy card's status line. Focus a step took is left alone.
  const wasStarting = useRef(starting);
  useEffect(() => {
    const ended = wasStarting.current && !starting;
    wasStarting.current = starting;
    if (!ended) return;
    const at = document.activeElement;
    const button = startMenuButton.current;
    if (at !== null && at !== document.body && at !== button && at !== statusLine.current) return;
    if (button && !button.disabled) button.focus();
    else statusLine.current?.focus();
  }, [starting]);

  function pick(id: string) {
    if (id === connectorId || pickerLocked) return;
    setConnectorId(id);
    setStartError(null);
    setActionError(null);
    setDeleted(false);
    setAsked(null);
    setDeleting(null);
    const existing = copies.find((c) => c.connectorId === id);
    if (existing) setForm(fromOptions(existing.options));
  }

  async function start(request: { connectorId: string; options: Record<string, string> }, reread: boolean) {
    setBusy(true);
    setStarting(true);
    setStartError(null);
    setActionError(null);
    setDeleted(false);
    actions.current += 1;
    try {
      const out = await copyApi.start({ ...request, ...(reread ? { reread: true } : {}) });
      actions.current += 1;
      if (!reread && out.changedSets && out.changedSets.length > 0) setAsked({ ...request, changedSets: out.changedSets });
      else if (out.run) put(out.run);
    } catch (e) {
      setStartError(errorText(e));
    } finally {
      setBusy(false);
      setStarting(false);
    }
  }

  async function act(copyId: string, call: (id: string) => Promise<CopyRun>) {
    setOpenMenu(null);
    setBusy(true);
    setActionError(null);
    actions.current += 1;
    try {
      const next = await call(copyId);
      // Count again, so a read asked for while the press was in flight is dropped too.
      actions.current += 1;
      put(next);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const sets = run ? setNames(run) : [];
  const pagedSets = usePaged(sets);

  if (!loaded) return <div data-testid="copy-loading" className="min-h-[16rem]"><LoadingState label={t('loading')} className="min-h-[16rem]" /></div>;

  const formShown = live && run ? fromOptions(run.options) : form;
  const sum = run ? totals(run) : null;
  const current = run ? sets.find((n) => !run.sets[n]!.done) : undefined;
  const canStop = run !== null && !busy && canStopCopy(run.status);
  const canDelete = run !== null && !busy && (run.status === 'stopped' || run.status === 'completed' || run.status === 'failed');
  const statusText = run
    ? t(run.status === 'completed' && sum!.skipped > 0 ? 'copy.status.completedSkipped' : `copy.status.${run.status}`)
    : '';
  const dot = !run ? 'skip'
    : run.status === 'failed' ? 'fail'
      : run.status === 'completed' && sum!.skipped === 0 ? 'pass' : 'warn';
  // While waiting, the error is why it waits, not a fault: it shows quietly. A failed copy shows it as an error.
  const waitingError = run?.status === 'waiting' ? run.waiting?.error ?? null : null;
  const lockedNote = !live || !run ? null
    : run.status === 'stopping' ? 'copy.lockedStopping'
      : run.status === 'deleting' ? 'copy.lockedDeleting' : 'copy.locked';
  const nameOf = (id: string) => connectors.find((c) => c.id === id)?.name ?? id;
  const deleteSize = deleting ? totals(deleting) : null;
  const closeDelete = () => { setDeleting(null); setDeleteText(''); };
  const deleteMatches = deleting !== null && deleteText.trim() === deleting.pluginId;

  return (
    <div className="flex flex-col gap-4" data-testid="copy-panel">
      <div className="flex flex-col gap-4" data-testid="copy-main" {...inert(stepOpen)}>
        <Note tone="muted">{t('copy.help')}</Note>
        {loadError ? <Note tone="error" testId="copy-load-error">{t('loadError', { error: loadError })}</Note> : null}

        {/* The first row: the connector picker, and at its right end the dots menu that holds Start. */}
        <div className="flex items-start gap-2" data-testid="copy-source-row">
          <div className="min-w-0 flex-1">
            <SourceStep connectors={connectors} connectorId={connectorId} onPick={pick} disabled={pickerLocked} />
          </div>
          <DotsMenu
            testId="copy-actions"
            label={t('copy.actions')}
            open={startMenuOpen}
            onOpenChange={(o) => setOpenMenu(o ? 'start' : (m) => (m === 'start' ? null : m))}
            // R3: no menu that opens with nothing usable in it, as the copy card's menu.
            disabled={!canStart}
            triggerRef={startMenuButton}
            fallback={() => statusLine.current}
          >
            <MenuItem
              data-testid="copy-start"
              disabled={!canStart}
              onSelect={() => {
                if (!canStart || !connectorId) return;
                setOpenMenu(null);
                startMenuButton.current?.focus();
                void start({ connectorId, options: toOptions(form) }, false);
              }}
            >
              {run && !live ? t('copy.continue') : t('copy.start')}
            </MenuItem>
          </DotsMenu>
        </div>
        {/* The menu cannot open while a start call is out, so this line says it is under way. It is
            always in the page, so a screen reader hears the text arrive. Empty, it takes no room. */}
        <div className="text-sm text-muted-foreground empty:hidden" role="status" data-testid="copy-starting">{starting ? t('copy.starting') : null}</div>

        {connectorId ? (
          <div className="flex flex-col gap-2">
            <OptionsStep
              form={formShown}
              heading={t('copy.optionsHeading')}
              readOnly={locked}
              idPrefix="copy-opt"
              onChange={setForm}
            />
            {lockedNote ? <Note tone="muted" testId="copy-locked">{t(lockedNote)}</Note> : null}
          </div>
        ) : null}

        {startError ? <Note tone="error" testId="copy-start-error">{t('copy.startError', { error: startError })}</Note> : null}
        {deleted ? <Note tone="ok" testId="copy-deleted">{t('copy.deleted')}</Note> : null}

        {run && sum ? (
          <section className="flex flex-col gap-2 border-t border-border pt-4" data-testid="copy-run" data-copy-status={run.status}>
            <div className="flex items-start gap-2">
              <Dot tone={dot} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium outline-none" data-testid="copy-status" ref={statusLine} tabIndex={-1}>{statusText}</span>
                <span className="text-sm text-muted-foreground" data-testid="copy-summary">
                  {sum.hasRequests
                    ? t(run.status === 'completed' ? 'copy.summaryDone' : 'copy.summary', { n: formatNumber(sum.requests) })
                    : t('copy.summaryKeys', { n: formatNumber(sum.keys) })}
                </span>
              </span>
              <DotsMenu
                testId="copy-menu"
                label={t('copy.menu')}
                open={menuOpen}
                onOpenChange={(o) => setOpenMenu(o ? 'card' : (m) => (m === 'card' ? null : m))}
                // R37: no menu that opens with nothing usable in it.
                disabled={!canStop && !canDelete}
                triggerRef={menuButton}
                fallback={() => statusLine.current}
              >
                {/* disabled marks the item aria-disabled, so the keyboard can still find it. */}
                <MenuItem data-testid="copy-stop" disabled={!canStop} onSelect={() => { if (canStop) void act(run.id, copyApi.stop); }}>
                  {t('copy.stop')}
                </MenuItem>
                <MenuItem
                  data-testid="copy-delete"
                  disabled={!canDelete}
                  className="text-destructive"
                  onSelect={() => {
                    if (!canDelete) return;
                    setOpenMenu(null);
                    setDeleteText('');
                    setDeleting(run);
                  }}
                >
                  {t('copy.delete')}
                </MenuItem>
              </DotsMenu>
            </div>

            {run.status === 'waiting' && run.waiting ? (
              <Note tone="muted" testId="copy-waiting">{t('copy.waiting', { n: formatNumber(run.waiting.attempt), since: formatTime(run.waiting.since) })}</Note>
            ) : null}
            {waitingError ? <Note tone="muted" testId="copy-last-error">{t('copy.lastError', { error: waitingError })}</Note> : null}
            {!waitingError && run.lastError ? <Note tone="error" testId="copy-last-error">{t('copy.lastError', { error: run.lastError })}</Note> : null}
            {actionError ? <Note tone="error" testId="copy-action-error">{t('run.actionError', { error: actionError })}</Note> : null}
            {pollFailed ? <Note tone="muted" testId="copy-poll-error">{t('run.pollError')}</Note> : null}

            <Bleed className="flex flex-col border-y border-border">
              <Table data-testid="copy-sets" wrapperClassName="min-h-0 flex-1">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead scope="col">{t('copy.col.set')}</TableHead>
                    {/* State second, so it is on screen at phone width. */}
                    <TableHead scope="col">{t('copy.col.state')}</TableHead>
                    <TableHead scope="col" className="text-right">{t('copy.col.keys')}</TableHead>
                    <TableHead scope="col" className="text-right">{t('copy.col.rows')}</TableHead>
                    <TableHead scope="col" className="text-right">{t('copy.col.bytes')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedSets.shown.map((name) => {
                    const p = run.sets[name]!;
                    return (
                      <TableRow key={name} data-set={name} data-testid={`copy-set-${name}`}>
                        <TableCell className="font-mono text-xs">{name}</TableCell>
                        <TableCell className="whitespace-nowrap">{t(`copy.set.${setState(run, name, current)}`)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(p.keys)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(p.rows)}</TableCell>
                        <TableCell className="whitespace-nowrap text-right tabular-nums">{formatBytes(p.bytes)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {pagedSets.bar('copy-sets-pages')}
            </Bleed>
            {sum.skipped > 0 ? (
              // role="status", not "alert": the count can rise on every read during a run.
              <Note tone="warn" role="status" testId="copy-skipped">{t('copy.skipped', { n: formatNumber(sum.skipped) })}</Note>
            ) : null}
            <Note tone="muted" testId="copy-updated">{t('copy.updated', { time: formatTime(run.updatedAt) })}</Note>
          </section>
        ) : null}
      </div>

      <AlertDialog open={asked !== null} onOpenChange={(o) => { if (!o) setAsked(null); }}>
        <AlertDialogContent
          data-testid="copy-reread-dialog"
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(startMenuButton.current, statusLine.current); }}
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
          onCloseAutoFocus={(e) => { e.preventDefault(); focusBack(menuButton.current, statusLine.current); }}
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
