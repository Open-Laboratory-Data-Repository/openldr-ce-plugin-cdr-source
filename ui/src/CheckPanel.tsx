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
import { api, canRestartCheck, canStopCheck, checkApi, copyApi, filesApi, isCheckLive, isReferenceCopy, type AllowedConnector, type CheckRun, type CopyRun } from './api';
import { decodeProblems, fromDecodeOptions, POC_FORMATS, SITES, toDecodeOptions, type DecodeField, type DecodeForm } from './options';
import { formatNumber, formatTime, t } from './i18n';
import { checkStatusName, errorText } from './names';
import { DotsMenu, MenuItem, Dot, FieldCell, FieldLabel, FormGrid, Help, Note, Problem } from './parts';
import { usePageActions, type PageAction } from './menu';
import { LaboratoryBrowser } from './LaboratoryBrowser';
import { saveCsv, summaryHeader, summaryRows } from './exports';

const FIELDS: Array<{ key: DecodeField; label: string; help?: string; choices?: Array<{ value: string; name: string }> }> = [
  { key: 'site', label: 'check.opt.site', choices: SITES.map((s) => ({ value: s, name: `check.site.${s}` })) },
  { key: 'labCode', label: 'check.opt.labCode', help: 'check.opt.labCodeHelp' },
  { key: 'labName', label: 'check.opt.labName', help: 'check.opt.labNameHelp' },
  { key: 'tz', label: 'check.opt.tz', help: 'check.opt.tzHelp' },
  { key: 'requestIdPrefix', label: 'check.opt.requestIdPrefix', help: 'check.opt.requestIdPrefixHelp' },
  { key: 'pocFormat', label: 'check.opt.pocFormat', choices: POC_FORMATS.map((p) => ({ value: p, name: `check.poc.${p}` })) },
];



/** The reference select's value for "This site has no reference". A select item cannot be empty. */
export const NO_REFERENCE = '__none__';

/** How far a run has read: the whole percent, rounded down, so 100 only when every request is
 *  read. Null when the total is not known or is below the count read, which a total cannot be. */
export function percentRead(read: number, total: number | null | undefined): number | null {
  if (!total || total <= 0 || read > total) return null;
  return Math.floor((read * 100) / total);
}

/**
 * Pick a finished source copy and a finished reference copy, or none, fill the decode options,
 * and start, watch or stop a check run on it. One run per source copy. It follows CopyPanel: one
 * dots menu, the run re-read every `pollMs` while it is live, a read-only form while it runs.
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
  const [referenceId, setReferenceId] = useState<string>('');
  const [form, setForm] = useState<DecodeForm>(fromDecodeOptions({}));
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pollFailed, setPollFailed] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  // A field shows its problem only once the user has typed in it.
  const [touched, setTouched] = useState<ReadonlySet<DecodeField>>(new Set());

  const sources = copies.filter((c) => c.status === 'completed' && !isReferenceCopy(c));
  const references = copies.filter((c) => c.status === 'completed' && isReferenceCopy(c));
  const run = runs.find((r) => r.copyId === sourceId) ?? null;
  const live = run !== null && isCheckLive(run.status);
  const locked = live || starting;
  const valid = Object.keys(decodeProblems(form)).length === 0;
  const canStart = sourceId !== '' && run === null && !busy && !locked && valid;
  const canRestart = run !== null && canRestartCheck(run.status) && !busy && !locked && valid;
  const canStop = run !== null && canStopCheck(run.status) && !busy;

  const put = useCallback((next: CheckRun) => setRuns((list) => [next, ...list.filter((r) => r.id !== next.id)]), []);

  /** Show the run of this source copy, if there is one, with the copies and options it had. With
   *  no run, the reference starts on the first finished reference copy, when there is one. */
  function pickSource(id: string, list: CheckRun[], refs: CopyRun[]) {
    setSourceId(id);
    setStartError(null);
    setActionError(null);
    const existing = list.find((r) => r.copyId === id);
    if (existing) {
      setForm(fromDecodeOptions(existing.options ?? {}));
      setReferenceId(existing.referenceCopyId && refs.some((c) => c.id === existing.referenceCopyId) ? existing.referenceCopyId : '');
    } else if (refs[0]) {
      const first = refs[0];
      setReferenceId(first.id);
      // As a pick by hand: the prefix the reference copy was made with, never over what was typed.
      const prefix = first.options.requestIdPrefix;
      if (prefix) setForm((f) => (f.requestIdPrefix === '' ? { ...f, requestIdPrefix: prefix } : f));
    }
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
    if (runList.status === 'fulfilled') setRuns(rs);
    const srcs = cs.filter((c) => c.status === 'completed' && !isReferenceCopy(c));
    const refs = cs.filter((c) => c.status === 'completed' && isReferenceCopy(c));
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
    if (wasLive.current && !live && run) setForm(fromDecodeOptions(run.options ?? {}));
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

  async function start() {
    (settingsOpen ? settingsButton.current : menuButton?.current)?.focus();
    setBusy(true);
    setStarting(true);
    setStartError(null);
    setActionError(null);
    actions.current += 1;
    const copyId = sourceId;
    try {
      const next = await checkApi.start({ copyId, referenceCopyId: referenceId || null, options: toDecodeOptions(form) });
      actions.current += 1;
      put(next);
      setSettingsOpen(false);
    } catch (e) {
      setStartError(errorText(e));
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
    setActionError(null);
    actions.current += 1;
    try {
      const next = await checkApi.stop(id);
      actions.current += 1;
      put(next);
    } catch (e) {
      setActionError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function pickReference(value: string) {
    const id = value === NO_REFERENCE ? '' : value;
    setReferenceId(id);
    // The prefix is the one the reference copy was made with. Fill it in, but never over what was typed.
    const prefix = references.find((c) => c.id === id)?.options.requestIdPrefix;
    if (prefix && form.requestIdPrefix === '') setForm({ ...form, requestIdPrefix: prefix });
  }

  const nameOf = (connectorId: string) => connectors.find((c) => c.id === connectorId)?.name ?? connectorId;
  const nameOfCopy = (copyId: string) => {
    const c = copies.find((x) => x.id === copyId);
    return c ? nameOf(c.connectorId) : copyId;
  };

  async function exportSummary(of: CheckRun) {
    setExportFailed(false);
    try {
      await saveCsv('check-summary', summaryHeader(), summaryRows(of, nameOfCopy));
    } catch {
      // A fixed line: the error of a save could carry part of the file.
      setExportFailed(true);
    }
  }

  // Run actions appear only when the server accepts them. Settings remain available.
  const items: PageAction[] = [];
  if (loaded && sources.length > 0) {
    if (canStart) items.push({ id: 'check-start', label: t('check.start'), onSelect: () => { void start(); } });
    if (canRestart) items.push({ id: 'check-restart', label: t('check.restart'), onSelect: () => { void start(); } });
    if (canStop && run) items.push({ id: 'check-stop', label: t('check.stop'), onSelect: () => { void stop(run.id); } });
    if (run && filesApi()) {
      items.push({ id: 'check-export', label: t('export.summary'), separatorBefore: items.length > 0, onSelect: () => { void exportSummary(run); } });
    }
  }
  itemsRef.current = items;
  function openSettings() {
    if (run) {
      setForm(fromDecodeOptions(run.options ?? {}));
      setReferenceId(run.referenceCopyId ?? '');
    }
    setTouched(new Set());
    setSettingsOpen(true);
  }
  function closeSettings() {
    setSettingsOpen(false);
    setSettingsMenuOpen(false);
    if (run) {
      setForm(fromDecodeOptions(run.options ?? {}));
      setReferenceId(run.referenceCopyId ?? '');
    }
  }
  const pageItems: PageAction[] = loaded && sources.length > 0
    ? [{ id: 'check-settings', label: t('check.settings'), onSelect: openSettings }, ...(run ? [{ id: 'check-source-details', label: t('check.sourceDetails'), onSelect: () => setSourceDetailsOpen(true) }] : []), ...items]
    : items;
  const menuButton = usePageActions('check', pageItems, () => statusLine.current);

  if (!loaded) return <div data-testid="check-loading" className="min-h-[16rem]"><LoadingState label={t('loading')} className="min-h-[16rem]" /></div>;

  const formShown = live && run ? fromDecodeOptions(run.options ?? {}) : form;
  const problemsNow = locked ? {} : decodeProblems(form);
  const wrong: Partial<Record<DecodeField, string>> = Object.fromEntries(Object.entries(problemsNow).filter(([k]) => touched.has(k as DecodeField)));
  const counts = run?.counts ?? null;
  // How many requests the source copy holds, when its run says so.
  const sourceCopy = run ? copies.find((c) => c.id === run.copyId) : undefined;
  const total = sourceCopy?.sets?.requests?.keys;
  const read = counts?.read ?? 0;
  const percent = percentRead(read, total);
  const dot = !run ? 'skip' : run.status === 'failed' ? 'fail' : run.status === 'completed' ? 'pass' : 'warn';
  const waitingError = run?.status === 'waiting' ? run.waiting?.error ?? null : null;
  const referenceShown = (live && run ? run.referenceCopyId ?? '' : referenceId) || NO_REFERENCE;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="check-panel">
      <div className="flex shrink-0 flex-col gap-4 p-4">
        {loadError ? <Note tone="error" testId="check-load-error">{t('check.loadError', { error: loadError })}</Note> : null}

        {sources.length === 0 ? (
          <div data-testid="check-none" className="min-h-[16rem]"><StripedEmpty className="min-h-[16rem] p-4 text-center">{t('check.none')}</StripedEmpty></div>
        ) : (
          <>
            <FormGrid className="lg:grid-cols-[auto_1fr]" testId="check-source-form">
              <FieldLabel htmlFor="check-source">{t('check.source')}</FieldLabel>
              <FieldCell>
                <Select value={sourceId} disabled={starting} onValueChange={(v) => pickSource(v, runs, references)}>
                  <SelectTrigger id="check-source" data-testid="check-source" data-value={sourceId} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((c) => <SelectItem key={c.id} value={c.id} data-value={c.id}>{nameOf(c.connectorId)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FieldCell>
            </FormGrid>
            <div className="text-sm text-muted-foreground empty:hidden" role="status" data-testid="check-starting">{starting ? t('check.starting') : null}</div>
            {live ? <Note tone="muted" testId="check-locked">{t('check.locked')}</Note> : null}
          </>
        )}

        {startError ? <Note tone="error" testId="check-start-error">{t('check.startError', { error: startError })}</Note> : null}

        {sources.length > 0 ? <Divider /> : null}
        {!run && sources.length > 0 ? <StripedEmpty className="min-h-[16rem] p-4 text-center" data-testid="check-not-started">{t('check.notStarted')}</StripedEmpty> : null}
      </div>
      {run && sources.length > 0 ? (
        <section className="flex min-h-0 flex-1 flex-col" data-testid="check-run" data-check-status={run.status}>
          <div className="flex shrink-0 flex-col gap-4 px-4 pb-4">
            <div className="flex items-start gap-2">
              <Dot tone={dot} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium outline-none" data-testid="check-status" ref={statusLine} tabIndex={-1}>{checkStatusName(run.status)}</span>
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
            <dl className="hidden flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground md:flex" data-testid="check-run-context">
              {(['tz'] as const).map((key) => (
                <div key={key} className="flex flex-wrap gap-x-2">
                  <dt>{t(`check.opt.${key}`)}</dt>
                  <dd className="m-0 font-medium text-foreground [overflow-wrap:anywhere]">{run.options?.[key] || t('value.none')}</dd>
                </div>
              ))}
              <div className="flex min-w-0 flex-wrap gap-x-2">
                <dt>{t('check.reference')}</dt>
                <dd className="m-0 font-medium text-foreground [overflow-wrap:anywhere]">{run.referenceCopyId ? nameOfCopy(run.referenceCopyId) : t('check.noReference')}</dd>
              </div>
            </dl>
            {run.status === 'waiting' && run.waiting ? (
              <Note tone="muted" testId="check-waiting">{t('check.waiting', { n: formatNumber(run.waiting.attempt), since: formatTime(run.waiting.since) })}</Note>
            ) : null}
            {waitingError ? <Note tone="muted" testId="check-last-error">{t('copy.lastError', { error: waitingError })}</Note> : null}
            {!waitingError && run.lastError ? <Note tone="error" testId="check-last-error">{t('copy.lastError', { error: run.lastError })}</Note> : null}
            {actionError ? <Note tone="error" testId="check-action-error">{t('run.actionError', { error: actionError })}</Note> : null}
            {pollFailed ? <Note tone="muted" testId="check-poll-error">{t('run.pollError')}</Note> : null}

            {exportFailed ? <Note tone="error" testId="check-export-error">{t('export.failed')}</Note> : null}

          </div>
          <LaboratoryBrowser key={sourceId} run={run} shown={shown} />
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
              <FieldLabel htmlFor="check-reference">{t('check.reference')}</FieldLabel>
              <FieldCell>
                <Select value={referenceShown} disabled={locked} onValueChange={pickReference}>
                  <SelectTrigger id="check-reference" data-testid="check-reference" data-value={referenceShown} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_REFERENCE} data-value={NO_REFERENCE}>{t('check.noReference')}</SelectItem>
                    {references.map((c) => <SelectItem key={c.id} value={c.id} data-value={c.id}>{nameOf(c.connectorId)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FieldCell>
              {FIELDS.map((f) => {
                const problem = wrong[f.key];
                const id = `check-opt-${f.key}`;
                const set = (value: string) => {
                  if (locked) return;
                  setForm({ ...form, [f.key]: value });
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
            {startError ? <Note tone="error">{t('check.startError', { error: startError })}</Note> : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
