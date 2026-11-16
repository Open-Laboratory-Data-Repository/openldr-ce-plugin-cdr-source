import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadingState } from '@/components/ui/spinner';
import { StripedEmpty } from '@/components/ui/striped-empty';
import { cn } from '@/lib/cn';
import { api, canRestartCheck, canStopCheck, checkApi, copyApi, isCheckLive, isReferenceCopy, type AllowedConnector, type CheckRun, type CopyRun } from './api';
import { decodeProblems, fromDecodeOptions, POC_FORMATS, SITES, toDecodeOptions, type DecodeField, type DecodeForm } from './options';
import { formatNumber, formatTime, t } from './i18n';
import { checkStatusName, errorText, labelName, orderedLabels } from './names';
import { Dot, DotsMenu, FieldCell, FormGrid, Heading, Help, MenuItem, Note, Problem } from './parts';

const FIELDS: Array<{ key: DecodeField; label: string; help?: string; choices?: Array<{ value: string; name: string }> }> = [
  { key: 'site', label: 'check.opt.site', choices: SITES.map((s) => ({ value: s, name: `check.site.${s}` })) },
  { key: 'labCode', label: 'check.opt.labCode', help: 'check.opt.labCodeHelp' },
  { key: 'labName', label: 'check.opt.labName', help: 'check.opt.labNameHelp' },
  { key: 'tz', label: 'check.opt.tz', help: 'check.opt.tzHelp' },
  { key: 'requestIdPrefix', label: 'check.opt.requestIdPrefix', help: 'check.opt.requestIdPrefixHelp' },
  { key: 'pocFormat', label: 'check.opt.pocFormat', choices: POC_FORMATS.map((p) => ({ value: p, name: `check.poc.${p}` })) },
];

const COUNTS = [
  { key: 'read', name: 'check.count.read' },
  { key: 'saved', name: 'check.count.saved' },
  { key: 'held', name: 'check.count.held' },
  { key: 'failed', name: 'check.count.failed' },
] as const;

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
  const [openMenu, setOpenMenu] = useState<'check' | null>(null);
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
  const menuUsable = canStart || canRestart || canStop;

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

  const menuButton = useRef<HTMLButtonElement>(null);
  const statusLine = useRef<HTMLSpanElement>(null);
  // No menu stays open with nothing usable in it. Focus moves only if it was in the menu.
  useEffect(() => {
    if (openMenu !== 'check' || menuUsable) return;
    const hadFocus = document.activeElement?.closest('[role="menu"]') != null;
    setOpenMenu(null);
    if (hadFocus) statusLine.current?.focus();
  }, [openMenu, menuUsable]);

  // As CopyPanel's R33: the menu button is off while a start call is out, so a browser drops its
  // focus to the page body. When the call ends, focus on the body, on that button or on the
  // status line goes to the button if it is on, else to the status line.
  const wasStarting = useRef(starting);
  useEffect(() => {
    const ended = wasStarting.current && !starting;
    wasStarting.current = starting;
    if (!ended) return;
    const at = document.activeElement;
    const button = menuButton.current;
    if (at !== null && at !== document.body && at !== button && at !== statusLine.current) return;
    if (button && !button.disabled) button.focus();
    else statusLine.current?.focus();
  }, [starting]);

  async function start() {
    setOpenMenu(null);
    menuButton.current?.focus();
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
    setOpenMenu(null);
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

  if (!loaded) return <div data-testid="check-loading" className="min-h-[16rem]"><LoadingState label={t('loading')} className="min-h-[16rem]" /></div>;

  const nameOf = (connectorId: string) => connectors.find((c) => c.id === connectorId)?.name ?? connectorId;
  const formShown = live && run ? fromDecodeOptions(run.options ?? {}) : form;
  const problemsNow = locked ? {} : decodeProblems(form);
  const wrong: Partial<Record<DecodeField, string>> = Object.fromEntries(Object.entries(problemsNow).filter(([k]) => touched.has(k as DecodeField)));
  const counts = run?.counts ?? null;
  const labels = counts?.labels ?? {};
  // How many requests the source copy holds, when its run says so.
  const sourceCopy = run ? copies.find((c) => c.id === run.copyId) : undefined;
  const total = sourceCopy?.sets?.requests?.keys;
  const read = counts?.read ?? 0;
  const percent = percentRead(read, total);
  const dot = !run ? 'skip' : run.status === 'failed' ? 'fail' : run.status === 'completed' ? 'pass' : 'warn';
  const waitingError = run?.status === 'waiting' ? run.waiting?.error ?? null : null;
  const referenceShown = (live && run ? run.referenceCopyId ?? '' : referenceId) || NO_REFERENCE;

  return (
    <div className="flex flex-col gap-4" data-testid="check-panel">
      <Note tone="muted">{t('check.help')}</Note>
      {loadError ? <Note tone="error" testId="check-load-error">{t('check.loadError', { error: loadError })}</Note> : null}

      {sources.length === 0 ? (
        <div data-testid="check-none" className="min-h-[16rem]"><StripedEmpty className="min-h-[16rem] p-4 text-center">{t('check.none')}</StripedEmpty></div>
      ) : (
        <>
          {/* The first row: the two copies, and at its right end the dots menu. */}
          <div className="flex items-start gap-2">
            <section className="flex min-w-0 flex-1 flex-col gap-3">
              <Heading>{t('check.copiesHeading')}</Heading>
              <FormGrid>
                <Label htmlFor="check-source" className="whitespace-nowrap">{t('check.source')}</Label>
                <Select value={sourceId} disabled={starting} onValueChange={(v) => pickSource(v, runs, references)}>
                  <SelectTrigger id="check-source" data-testid="check-source" data-value={sourceId} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sources.map((c) => <SelectItem key={c.id} value={c.id} data-value={c.id}>{nameOf(c.connectorId)}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Label htmlFor="check-reference" className="whitespace-nowrap">{t('check.reference')}</Label>
                <Select value={referenceShown} disabled={locked} onValueChange={pickReference}>
                  <SelectTrigger id="check-reference" data-testid="check-reference" data-value={referenceShown} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_REFERENCE} data-value={NO_REFERENCE}>{t('check.noReference')}</SelectItem>
                    {references.map((c) => <SelectItem key={c.id} value={c.id} data-value={c.id}>{nameOf(c.connectorId)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FormGrid>
            </section>
            <DotsMenu
              testId="check-actions"
              label={t('check.actions')}
              open={openMenu === 'check'}
              onOpenChange={(o) => setOpenMenu(o ? 'check' : null)}
              disabled={!menuUsable}
              triggerRef={menuButton}
              fallback={() => statusLine.current}
            >
              {/* Each item is drawn only when the server would accept it. */}
              {canStart ? <MenuItem data-testid="check-start" onSelect={() => { void start(); }}>{t('check.start')}</MenuItem> : null}
              {canRestart ? <MenuItem data-testid="check-restart" onSelect={() => { void start(); }}>{t('check.restart')}</MenuItem> : null}
              {canStop && run ? <MenuItem data-testid="check-stop" onSelect={() => { void stop(run.id); }}>{t('check.stop')}</MenuItem> : null}
            </DotsMenu>
          </div>
          <div className="text-sm text-muted-foreground empty:hidden" role="status" data-testid="check-starting">{starting ? t('check.starting') : null}</div>

          <div className="flex flex-col gap-2">
            <section className="flex flex-col gap-3">
              <Heading>{t('check.optionsHeading')}</Heading>
              <FormGrid>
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
                      <Label htmlFor={id} className="whitespace-nowrap">{t(f.label)}</Label>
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
            </section>
            {live ? <Note tone="muted" testId="check-locked">{t('check.locked')}</Note> : null}
          </div>
        </>
      )}

      {startError ? <Note tone="error" testId="check-start-error">{t('check.startError', { error: startError })}</Note> : null}

      {run && sources.length > 0 ? (
        <section className="flex flex-col gap-2 border-t border-border pt-4" data-testid="check-run" data-check-status={run.status}>
          <div className="flex items-start gap-2">
            <Dot tone={dot} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm font-medium outline-none" data-testid="check-status" ref={statusLine} tabIndex={-1}>{checkStatusName(run.status)}</span>
              <span className="text-sm text-muted-foreground" id="check-progress-text" data-testid="check-progress">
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
          <Note tone="muted" testId="check-updated">{t('check.updated', { time: formatTime(run.updatedAt) })}</Note>
          {run.status === 'waiting' && run.waiting ? (
            <Note tone="muted" testId="check-waiting">{t('check.waiting', { n: formatNumber(run.waiting.attempt), since: formatTime(run.waiting.since) })}</Note>
          ) : null}
          {waitingError ? <Note tone="muted" testId="check-last-error">{t('copy.lastError', { error: waitingError })}</Note> : null}
          {!waitingError && run.lastError ? <Note tone="error" testId="check-last-error">{t('copy.lastError', { error: run.lastError })}</Note> : null}
          {actionError ? <Note tone="error" testId="check-action-error">{t('run.actionError', { error: actionError })}</Note> : null}
          {pollFailed ? <Note tone="muted" testId="check-poll-error">{t('run.pollError')}</Note> : null}

          <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {COUNTS.map((c) => (
              <div key={c.key} className="rounded-md border border-border bg-card px-3 py-2" data-testid={`check-count-${c.key}`}>
                <dt className="text-xs text-muted-foreground">{t(c.name)}</dt>
                <dd className="m-0 text-base font-semibold tabular-nums">{formatNumber(counts?.[c.key] ?? 0)}</dd>
              </div>
            ))}
          </dl>
          {Object.keys(labels).length > 0 ? (
            <>
              <h3 className="m-0 mt-2 text-sm font-semibold" data-testid="check-labels-heading">{t('check.labelsHeading')}</h3>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm" data-testid="check-labels">
                {orderedLabels(labels).map(([label, n]) => (
                  <li key={label} data-testid={`check-label-${label}`}>{t('check.labelCount', { name: labelName(label), n: formatNumber(n) })}</li>
                ))}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
