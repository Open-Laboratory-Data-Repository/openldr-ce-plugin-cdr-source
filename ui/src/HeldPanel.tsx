import { useEffect, useRef, useState } from 'preact/hooks';
import { api, checkApi, copyApi, isCheckLive, type AllowedConnector, type CheckRun, type CopyRun, type HeldItem, type HeldRow } from './api';
import { formatNumber, formatTime, t } from './i18n';
import { cmpName, errorText, fieldName, labelName, severityName, stepName, verdictName } from './names';
import { Confirm } from './CopyPanel';

const PAGE = 25;

/** The filter by why. Each sends what CE's held list takes: a label, or the reason `error`. */
const FILTERS = [
  { value: 'all', name: 'held.filter.all', query: {} },
  { value: 'held_rules', name: 'label.held_rules', query: { label: 'held_rules' } },
  { value: 'held_check', name: 'label.held_check', query: { label: 'held_check' } },
  { value: 'held_both', name: 'label.held_both', query: { label: 'held_both' } },
  { value: 'error', name: 'held.filter.error', query: { reason: 'error' } },
] as const;
type Filter = (typeof FILTERS)[number]['value'];

// The plugin's own output is read with care: any part may be missing or of another shape, and a
// row must still draw. The check's output form (`src/check.rs`, `to_json`) names the two sides
// `source` and `v1`. Those names are data only: the page says Source and Reference.
type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isPlain = (v: unknown) => v === null || v === undefined || typeof v !== 'object';

/** Any value as plain words: no braces, brackets or quotes. A list joins with commas, an object
 *  gives `key: value` parts. */
function inline(v: unknown): string {
  if (v === null || v === undefined) return t('value.none');
  if (Array.isArray(v)) return v.map(inline).join(', ');
  const o = asObj(v);
  if (o) return Object.entries(o).map(([k, x]) => `${k}: ${inline(x)}`).join(' · ');
  return String(v);
}
const text = (v: unknown): string => (v === null || v === undefined ? '' : inline(v));
/** A value of one side: `(none)` when it is absent. */
const sideValue = (v: unknown): string => inline(v);

/** One object in a list of details: a pair of dates as a sentence, else its parts. */
function objectLine(o: Obj): string {
  if (typeof o.earlier === 'string' && typeof o.later === 'string') {
    const test = o.test_code === undefined || o.test_code === null ? '' : ` (${inline(o.test_code)})`;
    return t('finding.pair', {
      earlier: stepName(o.earlier), earlierValue: inline(o.earlier_value), later: stepName(o.later), laterValue: inline(o.later_value), test,
    });
  }
  return inline(o);
}

/** The lines of a finding's values: where it is, then what it saw. A list of objects gives one line each. */
function valueLines(f: Obj): string[] {
  const out: string[] = [];
  for (const k of ['panel_code', 'panel_index', 'observation_code']) if (k in f) out.push(`${k}: ${inline(f[k])}`);
  for (const [k, v] of Object.entries(asObj(f.details) ?? {})) {
    if (Array.isArray(v) && v.length > 0 && v.every((x) => asObj(x))) out.push(...v.map((x) => objectLine(x as Obj)));
    else out.push(`${k}: ${inline(v)}`);
  }
  return out;
}

interface Finding { severity: string; rule: string; message: string; values: string[] }
function findingsOf(raw: unknown): Finding[] {
  return asList(raw).map((x) => {
    const f = asObj(x) ?? {};
    return { severity: text(f.severity), rule: text(f.class), message: text(f.message), values: valueLines(f) };
  });
}

interface FieldRow { field: string; source: unknown; reference: unknown; status: string; reason: string }
function fieldsOf(raw: unknown): FieldRow[] {
  return asList(raw).map((x) => {
    const f = asObj(x) ?? {};
    return { field: isPlain(f.field) ? text(f.field) : '', source: f.source, reference: f.v1, status: text(f.status), reason: text(f.reason) };
  });
}

/** Rows that differ first, each group in its own order. */
const differencesFirst = <T extends { status: string }>(list: T[]): T[] => [...list.filter((r) => r.status !== 'match'), ...list.filter((r) => r.status === 'match')];

/** The check: its verdict, the request's fields, and the results that are not the same. */
function checkOf(raw: unknown) {
  const c = asObj(raw);
  if (!c) return null;
  const status = text(c.status);
  const fields = differencesFirst(fieldsOf(c.fields));
  const res = asObj(c.results);
  // One table row per field of each result. The result's name is on each of its rows.
  const results = differencesFirst(asList(res?.rows).flatMap((x) => {
    const r = asObj(x) ?? {};
    const name = `${text(r.panel_code)} / ${text(r.param_code)}`;
    const fs = fieldsOf(r.fields);
    return fs.length === 0
      ? [{ name, field: '', source: undefined, reference: undefined, status: text(r.status), reason: '' }]
      : fs.map((f) => ({ ...f, name }));
  }));
  const n = (k: string) => (typeof res?.[k] === 'number' ? (res[k] as number) : null);
  const summary = res && n('total') !== null
    ? { total: n('total') ?? 0, match: n('match') ?? 0, mismatch: n('mismatch') ?? 0, onlySource: n('only_source') ?? 0, onlyReference: n('only_v1') ?? 0 }
    : null;
  return { status, fields, results, summary, hasResults: res !== null };
}

const whyOf = (r: HeldRow): string => (r.reason === 'error'
  ? t('held.why.error', { code: r.error ?? '' })
  : r.label ? labelName(r.label) : t('held.why.held'));

/**
 * The requests a check held back, 25 a page, with a filter by why. A row opens a panel over the
 * page with its findings and its check. Close gives focus back to the row. While the check of the
 * copy shown is live, the list is read again every `pollMs`.
 */
export function HeldPanel({ shown: visible = true, pollMs = 2000 }: { shown?: boolean; pollMs?: number }) {
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [connectors, setConnectors] = useState<AllowedConnector[]>([]);
  const [copies, setCopies] = useState<CopyRun[]>([]);
  const [runs, setRuns] = useState<CheckRun[]>([]);
  const [copyId, setCopyId] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ rows: HeldRow[]; total: number } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [open, setOpen] = useState<HeldRow | null>(null);
  const [detail, setDetail] = useState<{ item: HeldItem | null } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  // Bumped to read the list again with the same copy, filter and page.
  const [reads, setReads] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const copyRef = useRef(copyId);
  copyRef.current = copyId;

  /** Reads the connectors, the copies and the runs. Keeps the copy shown while it has a run. */
  async function load(isCancelled: () => boolean) {
    const [allowed, copyList, runList] = await Promise.allSettled([
      api.allowed(), copyApi.list(), Promise.resolve().then(() => checkApi.list()),
    ]);
    if (isCancelled()) return;
    if (allowed.status === 'fulfilled') setConnectors(allowed.value);
    if (copyList.status === 'fulfilled') setCopies(copyList.value);
    const failed = [allowed, copyList, runList].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    setLoadError(failed ? errorText(failed.reason) : null);
    if (runList.status === 'fulfilled') {
      const list = runList.value;
      setRuns(list);
      if (!list.some((r) => r.copyId === copyRef.current)) {
        setCopyId(list[0]?.copyId ?? '');
        setOffset(0);
        setPage(null);
      }
    }
  }

  useEffect(() => {
    let cancelled = false;
    load(() => cancelled).finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, []);

  // The panel stays in the page once opened. When its tab comes back to the front, the runs are
  // read again, so a check started meanwhile shows. The list effect below reads its page again.
  const wasShown = useRef(visible);
  useEffect(() => {
    const back = visible && !wasShown.current;
    wasShown.current = visible;
    if (!back) return;
    let cancelled = false;
    void load(() => cancelled);
    return () => { cancelled = true; };
  }, [visible]);

  // The page of rows. A page past the end, after rows left the store, moves to the last page.
  useEffect(() => {
    if (!copyId || !visible) return;
    let cancelled = false;
    const query = FILTERS.find((f) => f.value === filter)!.query;
    checkApi.held({ copyId, ...query, offset, limit: PAGE })
      .then((next) => {
        if (cancelled) return;
        setListError(null);
        if (next.rows.length === 0 && next.total > 0 && offset > 0) setOffset(Math.floor((next.total - 1) / PAGE) * PAGE);
        else setPage(next);
      })
      .catch((e) => { if (!cancelled) setListError(errorText(e)); });
    return () => { cancelled = true; };
  }, [copyId, filter, offset, visible, reads]);

  // While the check of this copy is live, read its run and the page again, so new rows show.
  const run = runs.find((r) => r.copyId === copyId) ?? null;
  const live = run !== null && isCheckLive(run.status);
  const runId = run?.id ?? null;
  useEffect(() => {
    if (!runId || !live || !visible) return;
    let cancelled = false;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      checkApi.status(runId)
        .then((next) => {
          if (cancelled) return;
          if (next) setRuns((list) => list.map((r) => (r.id === next.id ? next : r)));
          setReads((n) => n + 1);
        })
        .catch(() => { if (!cancelled) setReads((n) => n + 1); })
        .finally(() => { inFlight = false; });
    }, pollMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [runId, live, visible, pollMs]);

  // The detail of the row that is open. An answer for a row closed since is dropped.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setDetail(null);
    setDetailError(null);
    checkApi.heldItem({ copyId: open.copyId, key: open.key })
      .then((item) => { if (!cancelled) setDetail({ item }); })
      .catch((e) => { if (!cancelled) setDetailError(errorText(e)); });
    return () => { cancelled = true; };
  }, [open]);

  if (!loaded) return <p class="cs-status" data-testid="held-loading">{t('loading')}</p>;

  const nameOfCopy = (id: string) => {
    const c = copies.find((x) => x.id === id);
    return c ? connectors.find((x) => x.id === c.connectorId)?.name ?? c.connectorId : id;
  };
  // One run per source copy, so the copies that have held rows are the copies of the runs.
  const checked = [...new Set(runs.map((r) => r.copyId))];
  const rows = page?.rows ?? [];
  const total = page?.total ?? 0;
  const close = () => setOpen(null);

  return (
    <div class="cs-copy" data-testid="held-panel">
      <div data-testid="held-main" inert={open !== null || undefined}>
        <p class="cs-help">{t('held.help')}</p>
        {loadError ? <p class="cs-error cs-wrap" data-testid="held-load-error">{t('check.loadError', { error: loadError })}</p> : null}
        {checked.length === 0 ? <p class="cs-empty" data-testid="held-none">{t('held.none')}</p> : (
          <>
            <div class="cs-form">
              <label for="held-copy">{t('held.copy')}</label>
              <div class="cs-field">
                <select id="held-copy" class="cs-input" data-testid="held-copy" value={copyId}
                  onChange={(e) => { setCopyId((e.currentTarget as HTMLSelectElement).value); setOffset(0); setPage(null); }}>
                  {checked.map((id) => <option key={id} value={id}>{nameOfCopy(id)}</option>)}
                </select>
              </div>
              <label for="held-filter">{t('held.filter')}</label>
              <div class="cs-field">
                <select id="held-filter" class="cs-input" data-testid="held-filter" value={filter}
                  onChange={(e) => { setFilter((e.currentTarget as HTMLSelectElement).value as Filter); setOffset(0); }}>
                  {FILTERS.map((f) => <option key={f.value} value={f.value}>{t(f.name)}</option>)}
                </select>
              </div>
            </div>

            {listError ? <p class="cs-error cs-wrap" data-testid="held-list-error">{t('check.loadError', { error: listError })}</p> : null}
            {page === null && !listError ? <p class="cs-status" data-testid="held-list-loading">{t('loading')}</p> : null}
            {page !== null && rows.length === 0 ? (
              <p class="cs-empty cs-block" data-testid="held-empty">{t(filter === 'all' ? 'held.empty' : 'held.emptyFiltered')}</p>
            ) : null}
            {rows.length > 0 ? (
              <>
                <div class="cs-table-wrap">
                  <table class="cs-table" data-testid="held-table">
                    <thead>
                      <tr>
                        <th scope="col">{t('held.col.request')}</th>
                        <th scope="col">{t('held.col.why')}</th>
                        <th scope="col">{t('held.col.when')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.key} data-key={r.key} data-testid={`held-row-${r.key}`}>
                          <td>
                            <button type="button" class="cs-link" data-testid={`held-open-${r.key}`} data-held-key={r.key}
                              onClick={(e) => { opener.current = e.currentTarget as HTMLElement; setOpen(r); }}>
                              {r.key}
                            </button>
                          </td>
                          <td>{whyOf(r)}</td>
                          <td>{formatTime(r.heldAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <nav class="cs-pager" aria-label={t('held.pages')}>
                  <span class="cs-muted" data-testid="held-range">
                    {t('held.range', { from: formatNumber(offset + 1), to: formatNumber(offset + rows.length), total: formatNumber(total) })}
                  </span>
                  <button type="button" class="cs-btn cs-btn-plain" data-testid="held-prev" disabled={offset === 0}
                    onClick={() => { if (offset > 0) setOffset(Math.max(0, offset - PAGE)); }}>{t('held.prev')}</button>
                  <button type="button" class="cs-btn cs-btn-plain" data-testid="held-next" disabled={offset + rows.length >= total}
                    onClick={() => { if (offset + rows.length < total) setOffset(offset + PAGE); }}>{t('held.next')}</button>
                </nav>
              </>
            ) : null}
          </>
        )}
      </div>

      {open ? (
        <Confirm
          id="held-detail"
          title={open.key}
          sheet
          onCancel={close}
          // The row's own button, found again by key in case the list was drawn again.
          returnTo={() => [...document.querySelectorAll<HTMLElement>('button[data-held-key]')].find((b) => b.dataset.heldKey === open.key) ?? opener.current}
          head={<button type="button" class="cs-btn cs-btn-plain" data-testid="held-detail-close" onClick={close}>{t('held.close')}</button>}
        >
          <p class="cs-muted" data-testid="held-detail-why">{whyOf(open)}</p>
          {detailError ? <p class="cs-error cs-wrap" data-testid="held-detail-error">{t('held.detailError', { error: detailError })}</p> : null}
          {!detail && !detailError ? <p class="cs-status" data-testid="held-detail-loading">{t('held.detailLoading')}</p> : null}
          {detail && !detail.item ? <p class="cs-empty" data-testid="held-gone">{t('held.gone')}</p> : null}
          {detail?.item ? <Detail item={detail.item} /> : null}
        </Confirm>
      ) : null}
    </div>
  );
}

/** A checkbox above a table: show only the rows that differ. */
function OnlyDiff({ id, on, onChange }: { id: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label class="cs-check">
      <input type="checkbox" data-testid={id} checked={on} onChange={(e) => onChange((e.currentTarget as HTMLInputElement).checked)} />
      {t('held.onlyDiff')}
    </label>
  );
}

function Detail({ item }: { item: HeldItem }) {
  const findings = findingsOf(item.findings);
  const check = checkOf(item.check);
  const [fieldsDiff, setFieldsDiff] = useState(false);
  const [resultsDiff, setResultsDiff] = useState(false);
  const H = {
    severity: t('held.col.severity'), message: t('held.col.message'), values: t('held.col.values'),
    field: t('held.col.field'), source: t('held.col.source'), reference: t('held.col.reference'),
    status: t('held.col.status'), reason: t('held.col.reason'), result: t('held.col.result'),
  };
  const fields = check ? check.fields.filter((f) => !fieldsDiff || f.status !== 'match') : [];
  const results = check ? check.results.filter((r) => !resultsDiff || r.status !== 'match') : [];
  const statusClass = (s: string) => (s === 'match' ? undefined : 'cs-sev-warn');
  return (
    <>
      {item.reason === 'error' ? <p class="cs-error cs-wrap" data-testid="held-error">{t('held.errorLine', { code: item.error ?? '' })}</p> : null}

      <h3 class="cs-subhead">{t('held.findings')}</h3>
      {findings.length === 0 ? <p class="cs-muted" data-testid="held-findings-none">{t('held.findingsNone')}</p> : (
        // Each table is a stack of blocks below 640 pixels: each cell names its column (styles.css).
        <div class="cs-table-wrap cs-stack-wrap">
          <table class="cs-table cs-stack" data-testid="held-findings">
            <thead>
              <tr>
                <th scope="col">{H.severity}</th>
                <th scope="col">{H.message}</th>
                <th scope="col">{H.values}</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f, i) => (
                <tr key={i} data-severity={f.severity}>
                  <td data-label={H.severity} data-head class={f.severity === 'error' ? 'cs-sev-error' : f.severity === 'warn' ? 'cs-sev-warn' : undefined}>{severityName(f.severity)}</td>
                  <td data-label={H.message} class="cs-cell-wrap">
                    {f.message}
                    {/* The rule's code: the message already says it in words. */}
                    {f.rule ? <span class="cs-code">{f.rule}</span> : null}
                  </td>
                  <td data-label={H.values} class="cs-cell-wrap">
                    {f.values.map((line, j) => <span key={j} class="cs-line">{line}</span>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 class="cs-subhead">{t('held.check')}</h3>
      {!check ? <p class="cs-muted" data-testid="held-check-none">{t('held.checkNone')}</p> : (
        <>
          <p data-testid="held-check-status" class="cs-row-title">{verdictName(check.status)}</p>
          {check.status === 'unchecked' ? <p class="cs-muted" data-testid="held-check-unchecked">{t('held.checkUnchecked')}</p> : null}
          {check.fields.length > 0 ? (
            <>
              <OnlyDiff id="held-check-diff" on={fieldsDiff} onChange={setFieldsDiff} />
              {fields.length === 0 ? <p class="cs-muted" data-testid="held-check-same">{t('held.noDifferences')}</p> : (
                <div class="cs-table-wrap cs-stack-wrap">
                  <table class="cs-table cs-stack" data-testid="held-check-fields">
                    <thead>
                      <tr>
                        <th scope="col">{H.field}</th>
                        <th scope="col">{H.source}</th>
                        <th scope="col">{H.reference}</th>
                        <th scope="col">{H.status}</th>
                        <th scope="col">{H.reason}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fields.map((f, i) => (
                        <tr key={i} data-status={f.status}>
                          <td data-label={H.field} data-head class="cs-cell-name">{fieldName(f.field)}</td>
                          <td data-label={H.source} data-labelled class="cs-cell-wrap">{sideValue(f.source)}</td>
                          <td data-label={H.reference} data-labelled class="cs-cell-wrap">{sideValue(f.reference)}</td>
                          <td data-label={H.status} data-head class={statusClass(f.status)}>{cmpName(f.status)}</td>
                          <td data-label={H.reason} class="cs-cell-wrap cs-cell-reason">{f.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}

          {check.hasResults ? (
            <>
              <h3 class="cs-subhead">{t('held.results')}</h3>
              {check.summary ? (
                <p class="cs-muted" data-testid="held-results-summary">
                  {t('held.resultsSummary', {
                    total: formatNumber(check.summary.total), match: formatNumber(check.summary.match), mismatch: formatNumber(check.summary.mismatch),
                    onlySource: formatNumber(check.summary.onlySource), onlyReference: formatNumber(check.summary.onlyReference),
                  })}
                </p>
              ) : null}
              {check.results.length === 0 ? <p class="cs-muted" data-testid="held-results-none">{t('held.resultsNone')}</p> : (
                <>
                  <OnlyDiff id="held-results-diff" on={resultsDiff} onChange={setResultsDiff} />
                  {results.length === 0 ? <p class="cs-muted" data-testid="held-results-same">{t('held.noDifferences')}</p> : (
                    <div class="cs-table-wrap cs-stack-wrap">
                      <table class="cs-table cs-stack" data-testid="held-results">
                        <thead>
                          <tr>
                            <th scope="col">{H.result}</th>
                            <th scope="col">{H.field}</th>
                            <th scope="col">{H.source}</th>
                            <th scope="col">{H.reference}</th>
                            <th scope="col">{H.status}</th>
                            <th scope="col">{H.reason}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {results.map((r, i) => (
                            <tr key={i} data-status={r.status}>
                              <td data-label={H.result} data-head class="cs-cell-name">{r.name}</td>
                              <td data-label={H.field} data-labelled>{r.field ? fieldName(r.field) : ''}</td>
                              <td data-label={H.source} data-labelled class="cs-cell-wrap">{r.field ? sideValue(r.source) : ''}</td>
                              <td data-label={H.reference} data-labelled class="cs-cell-wrap">{r.field ? sideValue(r.reference) : ''}</td>
                              <td data-label={H.status} data-head class={statusClass(r.status)}>{cmpName(r.status)}</td>
                              <td data-label={H.reason} class="cs-cell-wrap cs-cell-reason">{r.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </>
          ) : null}
        </>
      )}
    </>
  );
}
