import { Fragment } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { api, canRestartCheck, canStopCheck, checkApi, copyApi, isCheckLive, isReferenceCopy, type AllowedConnector, type CheckRun, type CopyRun } from './api';
import { decodeProblems, fromDecodeOptions, POC_FORMATS, SITES, toDecodeOptions, type DecodeField, type DecodeForm } from './options';
import { formatNumber, formatTime, t } from './i18n';
import { checkStatusName, errorText, labelName, orderedLabels } from './names';
import { useMenu } from './CopyPanel';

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

  /** Show the run of this source copy, if there is one, with the copies and options it had. */
  function pickSource(id: string, list: CheckRun[], refs: CopyRun[]) {
    setSourceId(id);
    setStartError(null);
    setActionError(null);
    const existing = list.find((r) => r.copyId === id);
    if (existing) {
      setForm(fromDecodeOptions(existing.options ?? {}));
      setReferenceId(existing.referenceCopyId && refs.some((c) => c.id === existing.referenceCopyId) ? existing.referenceCopyId : '');
    }
  }

  // The picked source copy, read inside a load that started before a later pick.
  const sourceRef = useRef(sourceId);
  sourceRef.current = sourceId;

  /** Reads the connectors, the copies and the runs. The first time, it opens on a run that is
   *  still going, else on the newest run, else on the first copy. Later it keeps the copy picked,
   *  while that copy is still offered. */
  async function load(isCancelled: () => boolean) {
    // Each list loads on its own, so one failed call does not blank the others.
    const [allowed, copyList, runList] = await Promise.allSettled([
      api.allowed(), copyApi.list(), Promise.resolve().then(() => checkApi.list()),
    ]);
    if (isCancelled()) return;
    if (allowed.status === 'fulfilled') setConnectors(allowed.value);
    const failed = [allowed, copyList, runList].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    setLoadError(failed ? errorText(failed.reason) : null);
    const cs = copyList.status === 'fulfilled' ? copyList.value : [];
    const rs = runList.status === 'fulfilled' ? runList.value : [];
    setCopies(cs);
    setRuns(rs);
    const srcs = cs.filter((c) => c.status === 'completed' && !isReferenceCopy(c));
    const refs = cs.filter((c) => c.status === 'completed' && isReferenceCopy(c));
    if (sourceRef.current && srcs.some((c) => c.id === sourceRef.current)) return;
    const open = rs.find((r) => isCheckLive(r.status) && srcs.some((c) => c.id === r.copyId))
      ?? rs.find((r) => srcs.some((c) => c.id === r.copyId));
    const first = open?.copyId ?? srcs[0]?.id;
    if (first) pickSource(first, rs, refs);
    else setSourceId('');
  }

  useEffect(() => {
    let cancelled = false;
    load(() => cancelled).finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // The panel stays in the page once opened. When its tab comes back to the front, the lists are
  // read again, so a copy that finished meanwhile is offered. Not while a press is under way.
  const wasShown = useRef(shown);
  const busyRef = useRef(busy || starting);
  busyRef.current = busy || starting;
  useEffect(() => {
    const back = shown && !wasShown.current;
    wasShown.current = shown;
    if (!back || busyRef.current) return;
    let cancelled = false;
    void load(() => cancelled);
    return () => { cancelled = true; };
  }, [shown]);

  // As CopyPanel: a read asked for before a press can answer after it, with the older status.
  const actions = useRef(0);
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

  const menuRef = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const statusLine = useRef<HTMLSpanElement>(null);
  useMenu('check', openMenu === 'check', setOpenMenu, menuRef, menuButton);
  // No menu stays open with nothing usable in it. Focus moves only if it was in the menu.
  useEffect(() => {
    if (openMenu !== 'check' || menuUsable) return;
    const hadFocus = menuRef.current?.contains(document.activeElement) ?? false;
    setOpenMenu(null);
    if (hadFocus) statusLine.current?.focus();
  }, [openMenu, menuUsable]);

  // As CopyPanel's R33: the menu button is off while a start call is out, so a browser drops its
  // focus to the page body. When the call ends, focus on the body or on that button goes to the
  // button if it is on, else to the status line.
  const wasStarting = useRef(starting);
  useEffect(() => {
    const ended = wasStarting.current && !starting;
    wasStarting.current = starting;
    if (!ended) return;
    const at = document.activeElement;
    const button = menuButton.current;
    if (at !== null && at !== document.body && at !== button) return;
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

  function pickReference(id: string) {
    setReferenceId(id);
    // The prefix is the one the reference copy was made with. Fill it in, but never over what was typed.
    const prefix = references.find((c) => c.id === id)?.options.requestIdPrefix;
    if (prefix && form.requestIdPrefix === '') setForm({ ...form, requestIdPrefix: prefix });
  }

  if (!loaded) return <p class="cs-status" data-testid="check-loading">{t('loading')}</p>;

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
  const dot = !run ? 'skip' : run.status === 'failed' ? 'fail' : run.status === 'completed' ? 'pass' : 'warn';
  const waitingError = run?.status === 'waiting' ? run.waiting?.error ?? null : null;

  return (
    <div class="cs-copy" data-testid="check-panel">
      <p class="cs-help">{t('check.help')}</p>
      {loadError ? <p class="cs-error cs-wrap" data-testid="check-load-error">{t('check.loadError', { error: loadError })}</p> : null}

      {sources.length === 0 ? <p class="cs-empty" data-testid="check-none">{t('check.none')}</p> : (
        <>
          {/* The first row: the two copies, and at its right end the dots menu. */}
          <div class="cs-source-row">
            <section class="cs-section cs-source-main">
              <h2>{t('check.copiesHeading')}</h2>
              <div class="cs-form">
                <label for="check-source">{t('check.source')}</label>
                <div class="cs-field">
                  <select
                    id="check-source"
                    class="cs-input"
                    data-testid="check-source"
                    value={sourceId}
                    disabled={starting}
                    onChange={(e) => pickSource((e.currentTarget as HTMLSelectElement).value, runs, references)}
                  >
                    {sources.map((c) => <option key={c.id} value={c.id}>{nameOf(c.connectorId)}</option>)}
                  </select>
                </div>
                <label for="check-reference">{t('check.reference')}</label>
                <div class="cs-field">
                  <select
                    id="check-reference"
                    class="cs-input"
                    data-testid="check-reference"
                    value={live && run ? run.referenceCopyId ?? '' : referenceId}
                    disabled={locked}
                    onChange={(e) => pickReference((e.currentTarget as HTMLSelectElement).value)}
                  >
                    <option value="">{t('check.noReference')}</option>
                    {references.map((c) => <option key={c.id} value={c.id}>{nameOf(c.connectorId)}</option>)}
                  </select>
                </div>
              </div>
            </section>
            <div class="cs-menu" ref={menuRef}>
              <button
                ref={menuButton}
                type="button"
                class="cs-btn cs-btn-plain cs-btn-icon"
                data-testid="check-actions"
                aria-label={t('check.actions')}
                aria-haspopup="menu"
                aria-expanded={openMenu === 'check'}
                disabled={!menuUsable}
                onClick={() => { if (menuUsable) setOpenMenu((o) => (o === 'check' ? null : 'check')); }}
              >
                <span aria-hidden="true">⋯</span>
              </button>
              {openMenu === 'check' ? (
                <div class="cs-menu-list" role="menu" aria-label={t('check.actions')}>
                  {/* Each item is drawn only when the server would accept it. */}
                  {canStart ? (
                    <button type="button" role="menuitem" class="cs-menu-item" data-testid="check-start" onClick={() => { void start(); }}>{t('check.start')}</button>
                  ) : null}
                  {canRestart ? (
                    <button type="button" role="menuitem" class="cs-menu-item" data-testid="check-restart" onClick={() => { void start(); }}>{t('check.restart')}</button>
                  ) : null}
                  {canStop && run ? (
                    <button type="button" role="menuitem" class="cs-menu-item" data-testid="check-stop" onClick={() => { void stop(run.id); }}>{t('check.stop')}</button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div class="cs-muted cs-start-status" role="status" data-testid="check-starting">{starting ? t('check.starting') : null}</div>

          <div class="cs-block">
            <section class="cs-section">
              <h2>{t('check.optionsHeading')}</h2>
              <div class="cs-form">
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
                      <label for={id}>{t(f.label)}</label>
                      <div class="cs-field">
                        {f.choices ? (
                          <select id={id} class="cs-input" data-testid={id} value={formShown[f.key]} disabled={locked} aria-invalid={problem !== undefined}
                            onChange={(e) => set((e.currentTarget as HTMLSelectElement).value)}>
                            {f.choices.map((c) => <option key={c.value} value={c.value}>{t(c.name)}</option>)}
                          </select>
                        ) : (
                          <input id={id} class="cs-input" type="text" data-testid={id} value={formShown[f.key]} readOnly={locked} aria-invalid={problem !== undefined}
                            autocomplete="off" spellcheck={false} onInput={(e) => set((e.currentTarget as HTMLInputElement).value)} />
                        )}
                        {problem ? <span class="cs-problem" data-testid={`check-problem-${f.key}`}>{t(problem)}</span> : null}
                        {f.help ? <span class="cs-muted">{t(f.help)}</span> : null}
                      </div>
                    </Fragment>
                  );
                })}
              </div>
            </section>
            {live ? <p class="cs-muted" data-testid="check-locked">{t('check.locked')}</p> : null}
          </div>
        </>
      )}

      {startError ? <p class="cs-error cs-wrap" data-testid="check-start-error">{t('check.startError', { error: startError })}</p> : null}

      {run && sources.length > 0 ? (
        <div class="cs-run" data-testid="check-run" data-check-status={run.status}>
          <div class="cs-run-head">
            <span class={`cs-dot cs-dot-${dot}`} aria-hidden="true" />
            <span class="cs-row-main">
              <span class="cs-status-line" data-testid="check-status" ref={statusLine} tabIndex={-1}>{checkStatusName(run.status)}</span>
              <span class="cs-muted" id="check-progress-text" data-testid="check-progress">
                {total && total > 0
                  ? t('check.progress', { read: formatNumber(read), total: formatNumber(total) })
                  : t('check.progressUnknown', { read: formatNumber(read) })}
              </span>
            </span>
          </div>
          {total && total > 0 ? (
            <div class="cs-bar" data-testid="check-bar" role="progressbar" aria-labelledby="check-progress-text"
              aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(read, total)}>
              <span style={{ width: `${Math.min(100, (read / total) * 100)}%` }} />
            </div>
          ) : null}
          <p class="cs-muted" data-testid="check-updated">{t('check.updated', { time: formatTime(run.updatedAt) })}</p>
          {run.status === 'waiting' && run.waiting ? (
            <p class="cs-muted" data-testid="check-waiting">{t('check.waiting', { n: formatNumber(run.waiting.attempt), since: formatTime(run.waiting.since) })}</p>
          ) : null}
          {waitingError ? <p class="cs-muted cs-wrap" data-testid="check-last-error">{t('copy.lastError', { error: waitingError })}</p> : null}
          {!waitingError && run.lastError ? <p class="cs-error cs-wrap" data-testid="check-last-error">{t('copy.lastError', { error: run.lastError })}</p> : null}
          {actionError ? <p class="cs-error cs-wrap" data-testid="check-action-error">{t('run.actionError', { error: actionError })}</p> : null}
          {pollFailed ? <p class="cs-muted" data-testid="check-poll-error">{t('run.pollError')}</p> : null}

          <dl class="cs-counts">
            {COUNTS.map((c) => (
              <div key={c.key} class="cs-count" data-testid={`check-count-${c.key}`}>
                <dt class="cs-muted">{t(c.name)}</dt>
                <dd class="cs-num">{formatNumber(counts?.[c.key] ?? 0)}</dd>
              </div>
            ))}
          </dl>
          {Object.keys(labels).length > 0 ? (
            <>
              <h3 class="cs-subhead" data-testid="check-labels-heading">{t('check.labelsHeading')}</h3>
              <ul class="cs-labels" data-testid="check-labels">
                {orderedLabels(labels).map(([label, n]) => (
                  <li key={label} data-testid={`check-label-${label}`}>{t('check.labelCount', { name: labelName(label), n: formatNumber(n) })}</li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
