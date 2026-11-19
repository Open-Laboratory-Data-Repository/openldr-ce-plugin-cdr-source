import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Divider } from '@/components/ui/bleed';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadingState } from '@/components/ui/spinner';
import { StripedEmpty } from '@/components/ui/striped-empty';
import { cn } from '@/lib/cn';
import { api, canContinueCheck, canRestartCheck, canStopCheck, checkApi, copyApi, filesApi, isCheckLive, isReferenceCopy, type AllowedConnector, type CheckRun, type CopyRun, type CopyStatus } from './api';
import { decodeFieldsOf, decodeProblems, fromDecodeOptions, kindOf, POC_FORMATS, SITES, toDecodeOptions, type DecodeField, type DecodeForm } from './options';
import { formatNumber, formatTime, t } from './i18n';
import { checkStatusName, errorText } from './names';
import { toastError, toastSuccess, useErrorToast } from './notify';
import { DotsMenu, MenuItem, Dot, FieldCell, FieldLabel, FormGrid, Help, Note, Problem } from './parts';
import { usePageActions, type PageAction } from './menu';
import { LaboratoryBrowser } from './LaboratoryBrowser';
import { saveCsv, summaryHeader, summaryRows } from './exports';
import { InterruptionBadge, cutsOf } from '@/components/ui/interruption-badge';

/** What is true of a reference that is not completed. The waiting line is for one that is reading;
 *  a reference that stopped, failed or is being removed will not finish by itself. */
const REFERENCE_NOT_READY: Partial<Record<CopyStatus, string>> = {
  stopped: 'check.referenceStopped', stopping: 'check.referenceStopped', failed: 'check.referenceFailed', deleting: 'check.referenceRemoving',
};

const FIELDS: Array<{ key: DecodeField; label: string; help?: string; choices?: Array<{ value: string; name: string }> }> = [
  { key: 'site', label: 'check.opt.site', choices: SITES.map((s) => ({ value: s, name: `check.site.${s}` })) },
  { key: 'labCode', label: 'check.opt.labCode', help: 'check.opt.labCodeHelp' },
  { key: 'labName', label: 'check.opt.labName', help: 'check.opt.labNameHelp' },
  { key: 'tz', label: 'check.opt.tz', help: 'check.opt.tzHelp' },
  { key: 'requestIdPrefix', label: 'check.opt.requestIdPrefix', help: 'check.opt.requestIdPrefixHelp' },
  { key: 'pocFormat', label: 'check.opt.pocFormat', choices: POC_FORMATS.map((p) => ({ value: p, name: `check.poc.${p}` })) },
];



/** How far a run has read: the whole percent, rounded down, so 100 only when every request is
 *  read. Null when the total is not known or is below the count read, which a total cannot be. */
/** How a press starts a check: a first start, carry on, begin again at the first request on a
 *  stopped or failed run (`fromStart`), or start again on a finished one. */
type StartHow = 'start' | 'continue' | 'fromFirst' | 'restart';

export function percentRead(read: number, total: number | null | undefined): number | null {
  if (!total || total <= 0 || read > total) return null;
  return Math.floor((read * 100) / total);
}

/**
 * Pick a finished source, fill the decode options, and start, watch or stop a check run on it.
 * One run per source. The check uses the site's one reference, or none: nobody picks it per
 * check. With more than one reference, made before that rule, the tab does not guess and offers
 * no start. It follows CopyPanel: one dots menu, the run re-read every `pollMs` while it is
 * live, a read-only form while it runs. Source stays choosable while a check runs.
 */
export function CheckPanel({ pollMs, shown = true }: { pollMs: number; shown?: boolean }) {
  const [sourceDetailsOpen, setSourceDetailsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectors, setConnectors] = useState<AllowedConnector[]>([]);
  const [copies, setCopies] = useState<CopyRun[]>([]);
  const [runs, setRuns] = useState<CheckRun[]>([]);
  const [sourceId, setSourceId] = useState<string>('');
  // The check's options for each source, by its id (I1). A source with a run starts from that
  // run's options; one with no run starts empty, never from another source's.
  const [forms, setForms] = useState<Record<string, DecodeForm>>({});
  const form = forms[sourceId] ?? fromDecodeOptions({});
  const setFormOf = (id: string, next: DecodeForm) => setForms((all) => ({ ...all, [id]: next }));
  // Whether the run list has been read once: until then the tab cannot say no check has started.
  const [runsRead, setRunsRead] = useState(false);
  // After a start on a run that had one: whether CE carried it on or began at the first request.
  const [outcome, setOutcome] = useState<'carriedOn' | 'beganAtFirst' | null>(null);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [pollFailed, setPollFailed] = useState(false);
  // A field shows its problem only once the user has typed in it.
  const [touched, setTouched] = useState<ReadonlySet<DecodeField>>(new Set());

  const sources = copies.filter((c) => c.status === 'completed' && !isReferenceCopy(c));
  const references = copies.filter(isReferenceCopy);
  const siteReference = references.length === 1 ? references[0]! : null;
  const manyReferences = references.length > 1;
  // A check starts with the one reference once it has finished, or with none.
  // An OpenLDR v1 source is not compared: it needs no reference, and asks for the time zone only.
  const kind = kindOf(copies.find((c) => c.id === sourceId)?.options ?? {});
  const v1 = kind === 'openldr-v1';
  const referenceReady = v1 || (!manyReferences && (siteReference === null || siteReference.status === 'completed'));
  const run = runs.find((r) => r.copyId === sourceId) ?? null;
  const live = run !== null && isCheckLive(run.status);
  const locked = live || starting;
  const valid = Object.keys(decodeProblems(form, kind)).length === 0;
  // Start is offered with an option still empty: it then opens Check settings (I1).
  const startReady = sourceId !== '' && run === null && !busy && !locked && referenceReady;
  const canStart = startReady && valid;
  const canContinue = run !== null && canContinueCheck(run.status) && !busy && !locked && valid && referenceReady;
  const canRestart = run !== null && canRestartCheck(run.status) && !busy && !locked && valid && referenceReady;
  const canStop = run !== null && canStopCheck(run.status) && !busy;

  const put = useCallback((next: CheckRun) => setRuns((list) => [next, ...list.filter((r) => r.id !== next.id)]), []);

  /** Show the run of this source, if there is one, with the options it had. A source with no
   *  run keeps what was typed for it, or starts empty. Its prefix is the one the site's reference
   *  was read with, never over what was typed. */
  function pickSource(id: string, list: CheckRun[], refs: CopyRun[]) {
    setSourceId(id);
    setOutcome(null);
    const existing = list.find((r) => r.copyId === id);
    if (existing) {
      setFormOf(id, fromDecodeOptions(existing.options ?? {}));
      return;
    }
    const prefix = refs.length === 1 ? refs[0]!.options.requestIdPrefix : undefined;
    setForms((all) => {
      const f = all[id] ?? fromDecodeOptions({});
      return { ...all, [id]: prefix && f.requestIdPrefix === '' ? { ...f, requestIdPrefix: prefix } : f };
    });
  }

  // The picked source copy, read inside a load that started before a later pick.
  const sourceRef = useRef(sourceId);
  sourceRef.current = sourceId;
  // Counts presses. A read asked for before a press can answer after it, with an older state.
  const actions = useRef(0);
  const busyRef = useRef(busy || starting);
  busyRef.current = busy || starting;

  /** Reads the connectors, the copies and the runs. The first time, it opens on a run that is
   *  still going, else on the newest run, else on the first copy. Later it keeps the copy picked,
   *  while that copy is still offered. A list whose read failed keeps what it showed. A read that
   *  a press overtook leaves the lists alone, so a run just started stays. */
  async function load(isCancelled: () => boolean) {
    const at = actions.current;
    // Each list loads on its own, so one failed call does not blank the others.
    const [allowed, copyList, runList] = await Promise.allSettled([
      api.allowed(), copyApi.list(), Promise.resolve().then(() => checkApi.list()),
    ]);
    if (isCancelled()) return;
    if (allowed.status === 'fulfilled') setConnectors(allowed.value);
    const failed = [allowed, copyList, runList].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    setLoadError(failed ? errorText(failed.reason) : null);
    if (at !== actions.current || busyRef.current) return;
    const cs = copyList.status === 'fulfilled' ? copyList.value : copiesRef.current;
    const rs = runList.status === 'fulfilled' ? runList.value : runsRef.current;
    if (copyList.status === 'fulfilled') setCopies(cs);
    if (runList.status === 'fulfilled') { setRuns(rs); setRunsRead(true); }
    const srcs = cs.filter((c) => c.status === 'completed' && !isReferenceCopy(c));
    const refs = cs.filter(isReferenceCopy);
    if (sourceRef.current && srcs.some((c) => c.id === sourceRef.current)) return;
    const open = rs.find((r) => isCheckLive(r.status) && srcs.some((c) => c.id === r.copyId))
      ?? rs.find((r) => srcs.some((c) => c.id === r.copyId));
    const first = open?.copyId ?? srcs[0]?.id;
    if (first) pickSource(first, rs, refs);
    else setSourceId('');
  }
  const copiesRef = useRef(copies);
  copiesRef.current = copies;
  const runsRef = useRef(runs);
  runsRef.current = runs;

  useEffect(() => {
    let cancelled = false;
    load(() => cancelled).finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // The panel stays in the page once opened. When its tab comes back to the front, the lists are
  // read again, so a copy that finished meanwhile is offered. Not while a press is under way.
  const wasShown = useRef(shown);
  useEffect(() => {
    const back = shown && !wasShown.current;
    wasShown.current = shown;
    if (!back || busyRef.current) return;
    let cancelled = false;
    void load(() => cancelled);
    return () => { cancelled = true; };
  }, [shown]);

  const liveRef = useRef(live);
  liveRef.current = live;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const runId = run?.id ?? null;

  useEffect(() => {
    if (runId === null || !live) return;
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || !liveRef.current || !shownRef.current || document.visibilityState === 'hidden') return;
      inFlight = true;
      const at = actions.current;
      checkApi.status(runId)
        .then((next) => {
          if (cancelled || at !== actions.current) return;
          setPollFailed(false);
          if (next) put(next);
          else setRuns((list) => list.filter((r) => r.id !== runId));
        })
        .catch(() => { if (!cancelled && at === actions.current) setPollFailed(true); })
        .finally(() => { inFlight = false; });
    }, pollMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [runId, live, pollMs, put]);

  // When a run stops, fails or finishes, the form opens again with the options it had.
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live && run) setFormOf(run.copyId, fromDecodeOptions(run.options ?? {}));
    wasLive.current = live;
  }, [live, run]);

  const statusLine = useRef<HTMLSpanElement>(null);
  const itemsRef = useRef<PageAction[]>([]);

  // As CopyPanel's R33: the menu button is off while a start call is out, so a browser drops its
  // focus to the page body. When the call ends, focus on the body, on that button or on the
  // status line goes to the button if it is on, else to the status line.
  const wasStarting = useRef(starting);
  useEffect(() => {
    const ended = wasStarting.current && !starting;
    wasStarting.current = starting;
    if (!ended) return;
    const at = document.activeElement;
    const button = menuButton?.current ?? null;
    if (at !== null && at !== document.body && at !== button && at !== statusLine.current) return;
    // The tab's own items say whether the button is on: the menu learns of them one render later.
    if (button && itemsRef.current.length > 0) button.focus();
    else statusLine.current?.focus();
  }, [starting]);

  /** Start from the page menu with an option still wrong opens Check settings, with each problem
   *  shown, and starts nothing (I1). */
  function startOrAsk(how: StartHow) {
    if (!valid) {
      openSettings();
      setTouched(new Set(decodeFieldsOf(kind)));
      return;
    }
    void start(how);
  }

  async function start(how: StartHow) {
    (settingsOpen ? settingsButton.current : menuButton?.current)?.focus();
    setBusy(true);
    setStarting(true);
    setOutcome(null);
    actions.current += 1;
    const copyId = sourceId;
    const hadRun = run !== null;
    try {
      // The reference is read from a list read now, not the one shown: another browser or the CLI
      // may have added one (P6 M3). A list that cannot be read leaves the one shown.
      let referenceCopyId = v1 ? null : siteReference?.id ?? null;
      if (!v1) {
        let fresh: CopyRun[] | null = null;
        try { fresh = await copyApi.list(); } catch { fresh = null; }
        if (fresh) {
          actions.current += 1;
          setCopies(fresh);
          const refs = fresh.filter(isReferenceCopy);
          // The tab now says why: more than one reference, or one not finished.
          if (refs.length > 1 || (refs[0] && refs[0].status !== 'completed')) return;
          referenceCopyId = refs[0]?.id ?? null;
        }
      }
      const next = await checkApi.start({
        copyId, referenceCopyId, options: toDecodeOptions(form, kind), ...(how === 'fromFirst' ? { fromStart: true } : {}),
      });
      actions.current += 1;
      put(next);
      // A run that carried on has requests already read (design 11.1).
      if (hadRun) setOutcome((next.counts?.read ?? 0) > 0 ? 'carriedOn' : 'beganAtFirst');
      setSettingsOpen(false);
    } catch (e) {
      toastError(t('check.startError', { error: errorText(e) }));
      // A run may exist that this page has not seen, made from the CLI or another session.
      // Read the runs once, so it shows.
      try {
        const found = (await checkApi.list()).find((r) => r.copyId === copyId);
        if (found) put(found);
      } catch {
        // The start error is already shown.
      }
    } finally {
      setBusy(false);
      setStarting(false);
    }
  }

  async function stop(id: string) {
    setBusy(true);
    setOutcome(null);
    actions.current += 1;
    try {
      const next = await checkApi.stop(id);
      actions.current += 1;
      put(next);
    } catch (e) {
      toastError(t('run.actionError', { error: errorText(e) }));
    } finally {
      setBusy(false);
    }
  }

  const nameOf = (connectorId: string) => connectors.find((c) => c.id === connectorId)?.name ?? connectorId;
  const nameOfCopy = (copyId: string) => {
    const c = copies.find((x) => x.id === copyId);
    return c ? nameOf(c.connectorId) : copyId;
  };

  async function exportSummary(of: CheckRun) {
    try {
      const saved = await saveCsv('check-summary', summaryHeader(), summaryRows(of, nameOfCopy));
      // The download gives no sign by itself, so say what was saved (demo.4 item 4).
      toastSuccess(t('export.saved', { name: saved.join(', ') }));
    } catch {
      // A fixed line: the error of a save could carry part of the file.
      toastError(t('export.failed'));
    }
  }

  // Run actions appear only when the server accepts them. Settings remain available.
  const items: PageAction[] = [];
  if (loaded && sources.length > 0) {
    if (canStart) items.push({ id: 'check-start', label: t('check.start'), onSelect: () => { void start('start'); } });
    if (canContinue) items.push({ id: 'check-continue', label: t('check.continue'), onSelect: () => { void start('continue'); } });
    if (canRestart) {
      // A stopped or failed run would carry on, so this one asks CE to begin at the first request.
      const fromFirst = canContinueCheck(run!.status);
      items.push({ id: 'check-restart', label: t(fromFirst ? 'check.restartFromFirst' : 'check.restart'), onSelect: () => { void start(fromFirst ? 'fromFirst' : 'restart'); } });
    }
    if (canStop && run) items.push({ id: 'check-stop', label: t('check.stop'), onSelect: () => { void stop(run.id); } });
    if (run && filesApi()) {
      items.push({ id: 'check-export', label: t('export.summary'), separatorBefore: items.length > 0, onSelect: () => { void exportSummary(run); } });
    }
  }
  itemsRef.current = items;
  function openSettings() {
    if (run) setFormOf(run.copyId, fromDecodeOptions(run.options ?? {}));
    setTouched(new Set());
    setSettingsOpen(true);
  }
  function closeSettings() {
    setSettingsOpen(false);
    setSettingsMenuOpen(false);
    if (run) setFormOf(run.copyId, fromDecodeOptions(run.options ?? {}));
  }
  // The page menu offers Start with an option still wrong; the sheet's own menu does not.
  const startAsk: PageAction[] = startReady && !valid ? [{ id: 'check-start', label: t('check.start'), onSelect: () => startOrAsk('start') }] : [];
  const pageItems: PageAction[] = loaded && sources.length > 0
    ? [{ id: 'check-settings', label: t('check.settings'), onSelect: openSettings }, ...(run ? [{ id: 'check-source-details', label: t('check.sourceDetails'), onSelect: () => setSourceDetailsOpen(true) }] : []), ...startAsk, ...items]
    : items;
  const menuButton = usePageActions('check', pageItems, () => statusLine.current);
  const waitingError = run?.status === 'waiting' ? run.waiting?.error ?? null : null;
  // Lasting errors: a toast that stays while the fault holds. A waiting run's error is not a fault: it stays quiet, inline.
  useErrorToast('check-load', loadError ? t('check.loadError', { error: loadError }) : null);
  useErrorToast('check-last', !waitingError && run?.lastError ? t('copy.lastError', { error: run.lastError }) : null);

  if (!loaded) return <div data-testid="check-loading" className="flex min-h-[16rem] flex-1"><LoadingState label={t('loading')} className="min-h-[16rem] flex-1" /></div>;

  const formShown = live && run ? fromDecodeOptions(run.options ?? {}) : form;
  const problemsNow = locked ? {} : decodeProblems(form, kind);
  const wrong: Partial<Record<DecodeField, string>> = Object.fromEntries(Object.entries(problemsNow).filter(([k]) => touched.has(k as DecodeField)));
  const counts = run?.counts ?? null;
  // How many requests the source copy holds, when its run says so.
  const sourceCopy = run ? copies.find((c) => c.id === run.copyId) : undefined;
  const total = sourceCopy?.sets?.requests?.keys;
  const read = counts?.read ?? 0;
  const percent = percentRead(read, total);
  const dot = !run ? 'skip' : run.status === 'failed' ? 'fail' : run.status === 'completed' ? 'pass' : 'warn';

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="check-panel">
      {/* With no run shown this block is the whole tab, so it grows and its empty state fills the
          rest. A run's table below needs that space, so with a run the block keeps its own height.
          It never shrinks below its content: no min-h-0 here. */}
      <div className={cn('flex flex-col gap-4 p-4', run && sources.length > 0 ? 'shrink-0' : 'flex-1')}>

        {sources.length === 0 ? (
          <div data-testid="check-none" className="-m-4 flex min-h-[16rem] flex-1"><StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t(loadError ? 'page.loadFailed' : 'check.none')}</StripedEmpty></div>
        ) : (
          <>
            <FormGrid className="lg:grid-cols-[auto_1fr]" testId="check-source-form">
              <FieldLabel htmlFor="check-source">{t('check.source')}</FieldLabel>
              <FieldCell>
                <Select value={sourceId} onValueChange={(v) => pickSource(v, runs, references)}>
                  <SelectTrigger id="check-source" data-testid="check-source" data-value={sourceId} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((c) => <SelectItem key={c.id} value={c.id} data-value={c.id}>{nameOf(c.connectorId)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FieldCell>
              {/* The site's one reference, read only: the check uses it, nobody picks it. An OpenLDR v1 source is not compared, so a disabled select reading Not applicable takes its place. */}
              {v1 ? (
                <>
                  <FieldLabel htmlFor="check-reference-na">{t('check.reference')}</FieldLabel>
                  <FieldCell>
                    <Select value="na" disabled>
                      <SelectTrigger id="check-reference-na" data-testid="check-reference-na" disabled className="w-full min-w-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="na">{t('check.referenceNotApplicable')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </FieldCell>
                </>
              ) : (
                <>
                  <FieldLabel htmlFor="check-reference-line">{t('check.reference')}</FieldLabel>
                  <FieldCell>
                    <span id="check-reference-line" data-testid="check-reference-line" className="flex min-h-9 items-center [overflow-wrap:anywhere]">
                      {manyReferences
                        ? <span className="text-warning" data-testid="check-references-many">{t('check.referencesMany')}</span>
                        : siteReference ? <span className="font-medium">{nameOf(siteReference.connectorId)}</span> : <span className="text-muted-foreground">{t('check.referenceNone')}</span>}
                    </span>
                    {siteReference && siteReference.status !== 'completed' ? <Help><span data-testid="check-reference-waiting">{t(REFERENCE_NOT_READY[siteReference.status] ?? 'check.referenceWaiting')}</span></Help> : null}
                  </FieldCell>
                </>
              )}
            </FormGrid>
            <div className="text-sm text-muted-foreground empty:hidden" role="status" data-testid="check-starting">{starting ? t('check.starting') : null}</div>
            {live ? <Note tone="muted" testId="check-locked">{t('check.locked')}</Note> : null}
          </>
        )}


        {sources.length > 0 ? <Divider /> : null}
        {/* Stripes say no check has started only when the runs were read (M9). */}
        {/* The runs could not be read: say so, so the tab is not blank once the toast is closed. */}
        {!run && sources.length > 0 && !runsRead && loadError ? <div data-testid="check-load-failed" className="-mx-4 -mb-4 -mt-4 flex min-h-[16rem] flex-1"><StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t('page.loadFailed')}</StripedEmpty></div> : null}
        {!run && sources.length > 0 && runsRead ? <div data-testid="check-not-started" className="-mx-4 -mb-4 -mt-4 flex min-h-[16rem] flex-1"><StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t('check.notStarted')}</StripedEmpty></div> : null}
      </div>
      {run && sources.length > 0 ? (
        <section className="flex min-h-0 flex-1 flex-col" data-testid="check-run" data-check-status={run.status}>
          <div className="flex shrink-0 flex-col gap-4 px-4 pb-4">
            <div className="flex items-start gap-2">
              <Dot tone={dot} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium outline-none" data-testid="check-status" ref={statusLine} tabIndex={-1}>{checkStatusName(run.status)}</span>
                  <InterruptionBadge interruptions={cutsOf(run)} testId="check-cuts" />
                </span>
                <span className="text-sm text-muted-foreground" id="check-progress-text" data-testid="check-progress">
                  {t('check.sourceProgress')}{' · '}
                  {percent !== null && total
                    ? t('check.progress', { read: formatNumber(read), total: formatNumber(total), percent: formatNumber(percent) })
                    : t('check.progressUnknown', { read: formatNumber(read) })}
                </span>
              </span>
            </div>
            {percent !== null && total ? (
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted" data-testid="check-bar" data-percent={percent} role="progressbar"
                aria-labelledby="check-progress-text" aria-valuemin={0} aria-valuemax={total} aria-valuenow={read}>
                <span className="block h-full bg-primary" style={{ width: `${percent}%` }} />
              </div>
            ) : null}
            {/* The options a person most needs to see are shown on a phone too (I1). */}
            <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground" data-testid="check-run-context">
              <div className="flex flex-wrap gap-x-2">
                <dt>{t('options.kind')}</dt>
                <dd className="m-0 font-medium text-foreground [overflow-wrap:anywhere]">{t(v1 ? 'options.kind.openldrV1' : 'options.kind.labSystem')}</dd>
              </div>
              {(v1 ? (['tz'] as const) : (['labCode', 'tz'] as const)).map((key) => (
                <div key={key} className="flex flex-wrap gap-x-2">
                  <dt>{t(`check.opt.${key}`)}</dt>
                  <dd className="m-0 font-medium text-foreground [overflow-wrap:anywhere]">{run.options?.[key] || t('value.none')}</dd>
                </div>
              ))}
            </dl>
            {run.status === 'waiting' && run.waiting ? (
              <Note tone="muted" testId="check-waiting">{t('check.waiting', { n: formatNumber(run.waiting.attempt), since: formatTime(run.waiting.since) })}</Note>
            ) : null}
            {waitingError ? <Note tone="muted" testId="check-last-error">{t('copy.lastError', { error: waitingError })}</Note> : null}
            {outcome ? <Note tone="muted" testId="check-start-outcome">{t(outcome === 'carriedOn' ? 'check.carriedOn' : 'check.beganAtFirst')}</Note> : null}
            {pollFailed ? <Note tone="muted" testId="check-poll-error">{t('run.pollError')}</Note> : null}


          </div>
          <LaboratoryBrowser key={sourceId} run={run} shown={shown} v1={v1} />
        </section>
      ) : null}
      <Sheet open={sourceDetailsOpen && shown} onOpenChange={setSourceDetailsOpen}>
        <SheetContent hideClose className="flex h-dvh w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl" data-testid="check-source-details-sheet"
          onCloseAutoFocus={event => { event.preventDefault(); if (shown) menuButton?.current?.focus(); }}>
          <SheetHeader className="border-b border-border px-4 py-3">
            <div className="flex items-center justify-between gap-3"><SheetTitle>{t('check.sourceDetails')}</SheetTitle><SheetClose asChild><Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={t('check.closeDetails')}><X className="h-4 w-4" /></Button></SheetClose></div>
            <SheetDescription>{nameOfCopy(sourceId)}</SheetDescription>
          </SheetHeader>
          <dl className="m-0 grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] content-start sm:grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-4 overflow-y-auto p-4 text-sm">
            <dt className="text-muted-foreground">{t('check.source')}</dt><dd className="m-0 [overflow-wrap:anywhere]">{nameOfCopy(sourceId)}</dd>
            <dt className="text-muted-foreground">{t('check.reference')}</dt><dd className="m-0 [overflow-wrap:anywhere]">{run?.referenceCopyId ? nameOfCopy(run.referenceCopyId) : t('check.noReference')}</dd>
            <dt className="text-muted-foreground">{t('check.opt.tz')}</dt><dd className="m-0">{run?.options?.tz || t('value.none')}</dd>
            <dt className="text-muted-foreground">{t('check.lab.title')}</dt><dd className="m-0">{run?.laboratories ? formatNumber(run.laboratories.filter(lab => lab.code !== null).length) : t('value.none')}</dd>
            {run ? <><dt className="text-muted-foreground">{t('check.lastChecked')}</dt><dd className="m-0">{formatTime(run.updatedAt)}</dd></> : null}
          </dl>
        </SheetContent>
      </Sheet>
      <Sheet open={settingsOpen && shown} onOpenChange={(open) => { if (!open) closeSettings(); }}>
        <SheetContent
          className="flex h-dvh w-full max-w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
          data-testid="check-settings-sheet"
          onCloseAutoFocus={(e) => { e.preventDefault(); menuButton?.current?.focus(); }}
        >
          <SheetHeader className="border-b border-border px-6 py-4">
            <div className="flex items-center justify-between gap-2 pr-6">
              <SheetTitle>{t('check.settings')}</SheetTitle>
              <DotsMenu testId="check-settings-actions" label={t('page.actions')} open={settingsMenuOpen} onOpenChange={setSettingsMenuOpen}
                disabled={items.length === 0} triggerRef={settingsButton} fallback={() => null}>
                {items.map((item) => (
                  <Fragment key={item.id}>
                    {item.separatorBefore ? <DropdownMenuSeparator /> : null}
                    <MenuItem data-testid={item.id} onSelect={item.onSelect}>{item.label}</MenuItem>
                  </Fragment>
                ))}
              </DotsMenu>
            </div>
            <SheetDescription>{nameOfCopy(sourceId)}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4 text-sm">
            <Note tone="muted">{t('check.help')}</Note>
            <Note tone="muted">{t(live ? 'check.locked' : 'check.settingsHelp')}</Note>
            <FormGrid testId="check-form" className="lg:grid-cols-[auto_1fr]">
              {FIELDS.filter((f) => decodeFieldsOf(kind).includes(f.key)).map((f) => {
                const problem = wrong[f.key];
                const id = `check-opt-${f.key}`;
                const set = (value: string) => {
                  if (locked) return;
                  setFormOf(sourceId, { ...form, [f.key]: value });
                  setTouched((was) => (was.has(f.key) ? was : new Set([...was, f.key])));
                };
                return (
                  <Fragment key={f.key}>
                    <FieldLabel htmlFor={id}>{t(f.label)}</FieldLabel>
                    <FieldCell>
                      {f.choices ? (
                        <Select value={formShown[f.key]} disabled={locked} onValueChange={set}>
                          <SelectTrigger id={id} data-testid={id} data-value={formShown[f.key]} aria-invalid={problem !== undefined} className="w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {f.choices.map((c) => <SelectItem key={c.value} value={c.value} data-value={c.value}>{t(c.name)}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input id={id} type="text" data-testid={id} value={formShown[f.key]} readOnly={locked} aria-invalid={problem !== undefined}
                          autoComplete="off" spellCheck={false} className={cn(locked && 'bg-muted', problem && 'border-destructive')}
                          onChange={(e) => set(e.currentTarget.value)} />
                      )}
                      {problem ? <Problem testId={`check-problem-${f.key}`}>{t(problem)}</Problem> : null}
                      {f.help ? <Help>{t(f.help)}</Help> : null}
                    </FieldCell>
                  </Fragment>
                );
              })}
            </FormGrid>
            <div role="status" className="text-sm text-muted-foreground empty:hidden">{starting ? t('check.starting') : null}</div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
