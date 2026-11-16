import { useEffect, useRef, useState } from 'preact/hooks';
import { api, checkApi, copyApi, type AllowedConnector, type CheckRun, type CopyRun, type HeldItem, type HeldRow } from './api';
import { formatNumber, formatTime, t } from './i18n';
import { cmpName, labelName, severityName, verdictName } from './names';
import { Confirm } from './CopyPanel';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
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
const text = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** A value of one side: `(none)` when it is absent. */
const shown = (v: unknown): string => (v === null || v === undefined ? t('value.none') : text(v));

interface Finding { severity: string; rule: string; message: string; values: string }
function findingsOf(raw: unknown): Finding[] {
  return asList(raw).map((x) => {
    const f = asObj(x) ?? {};
    const values: string[] = [];
    // Where the finding is, then what it saw.
    for (const k of ['panel_code', 'panel_index', 'observation_code']) if (k in f) values.push(`${k}: ${text(f[k])}`);
    for (const [k, v] of Object.entries(asObj(f.details) ?? {})) values.push(`${k}: ${text(v)}`);
    return { severity: text(f.severity), rule: text(f.class), message: text(f.message), values: values.join(' · ') };
  });
}

interface FieldRow { field: string; source: unknown; reference: unknown; status: string; reason: string }
function fieldsOf(raw: unknown): FieldRow[] {
  return asList(raw).map((x) => {
    const f = asObj(x) ?? {};
    return { field: text(f.field), source: f.source, reference: f.v1, status: text(f.status), reason: text(f.reason) };
  });
}

/** The check: its verdict, the request's fields, and the results that are not the same. */
function checkOf(raw: unknown) {
  const c = asObj(raw);
  if (!c) return null;
  const status = text(c.status);
  const fields = fieldsOf(c.fields);
  const res = asObj(c.results);
  const rows = asList(res?.rows).map((x) => {
    const r = asObj(x) ?? {};
    return { name: `${text(r.panel_code)} / ${text(r.param_code)}`, status: text(r.status), fields: fieldsOf(r.fields) };
  });
  const n = (k: string) => (typeof res?.[k] === 'number' ? (res[k] as number) : null);
  const summary = res && n('total') !== null
    ? { total: n('total') ?? 0, match: n('match') ?? 0, mismatch: n('mismatch') ?? 0, onlySource: n('only_source') ?? 0, onlyReference: n('only_v1') ?? 0 }
    : null;
  return { status, fields, rows, summary, hasResults: res !== null };
}

const whyOf = (r: HeldRow): string => (r.reason === 'error'
  ? t('held.why.error', { code: r.error ?? '' })
  : r.label ? labelName(r.label) : t('held.why.held'));

/**
 * The requests a check held back, 25 a page, with a filter by why. A row opens a panel over the
 * page with its findings and its check. Close gives focus back to the row.
 */
export function HeldPanel({ shown: visible = true }: { shown?: boolean }) {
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
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [allowed, copyList, runList] = await Promise.allSettled([
          api.allowed(), copyApi.list(), Promise.resolve().then(() => checkApi.list()),
        ]);
        if (cancelled) return;
        if (allowed.status === 'fulfilled') setConnectors(allowed.value);
        if (copyList.status === 'fulfilled') setCopies(copyList.value);
        const failed = [allowed, copyList, runList].find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed) setLoadError(errorText(failed.reason));
        if (runList.status === 'fulfilled') {
          setRuns(runList.value);
          if (runList.value[0]) setCopyId(runList.value[0].copyId);
        }
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // The list is read again each time the tab comes to the front, so a running check's new rows show.
  useEffect(() => {
    if (!copyId || !visible) return;
    let cancelled = false;
    const query = FILTERS.find((f) => f.value === filter)!.query;
    setListError(null);
    checkApi.held({ copyId, ...query, offset, limit: PAGE })
      .then((next) => { if (!cancelled) setPage(next); })
      .catch((e) => { if (!cancelled) setListError(errorText(e)); });
    return () => { cancelled = true; };
  }, [copyId, filter, offset, visible]);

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

function Detail({ item }: { item: HeldItem }) {
  const findings = findingsOf(item.findings);
  const check = checkOf(item.check);
  return (
    <>
      {item.reason === 'error' ? <p class="cs-error cs-wrap" data-testid="held-error">{t('held.errorLine', { code: item.error ?? '' })}</p> : null}

      <h3 class="cs-subhead">{t('held.findings')}</h3>
      {findings.length === 0 ? <p class="cs-muted" data-testid="held-findings-none">{t('held.findingsNone')}</p> : (
        <div class="cs-table-wrap">
          <table class="cs-table" data-testid="held-findings">
            <thead>
              <tr>
                <th scope="col">{t('held.col.severity')}</th>
                <th scope="col">{t('held.col.rule')}</th>
                <th scope="col">{t('held.col.message')}</th>
                <th scope="col">{t('held.col.values')}</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f, i) => (
                <tr key={i} data-severity={f.severity}>
                  <td class={f.severity === 'error' ? 'cs-sev-error' : f.severity === 'warn' ? 'cs-sev-warn' : undefined}>{severityName(f.severity)}</td>
                  <td>{f.rule}</td>
                  <td class="cs-cell-wrap">{f.message}</td>
                  <td class="cs-cell-wrap">{f.values}</td>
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
            <div class="cs-table-wrap">
              <table class="cs-table" data-testid="held-check-fields">
                <thead>
                  <tr>
                    <th scope="col">{t('held.col.field')}</th>
                    <th scope="col">{t('held.col.source')}</th>
                    <th scope="col">{t('held.col.reference')}</th>
                    <th scope="col">{t('held.col.status')}</th>
                    <th scope="col">{t('held.col.reason')}</th>
                  </tr>
                </thead>
                <tbody>
                  {check.fields.map((f, i) => (
                    <tr key={i} data-status={f.status}>
                      <td>{f.field}</td>
                      <td class="cs-cell-wrap">{shown(f.source)}</td>
                      <td class="cs-cell-wrap">{shown(f.reference)}</td>
                      <td class={f.status === 'match' ? undefined : 'cs-sev-warn'}>{cmpName(f.status)}</td>
                      <td class="cs-cell-wrap">{f.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
              {check.rows.length === 0 ? <p class="cs-muted" data-testid="held-results-none">{t('held.resultsNone')}</p> : (
                <div class="cs-table-wrap">
                  <table class="cs-table" data-testid="held-results">
                    <thead>
                      <tr>
                        <th scope="col">{t('held.col.result')}</th>
                        <th scope="col">{t('held.col.field')}</th>
                        <th scope="col">{t('held.col.source')}</th>
                        <th scope="col">{t('held.col.reference')}</th>
                        <th scope="col">{t('held.col.status')}</th>
                        <th scope="col">{t('held.col.reason')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {check.rows.flatMap((r, i) => (r.fields.length === 0
                        ? [<tr key={`${i}`} data-status={r.status}><td>{r.name}</td><td /><td /><td /><td>{cmpName(r.status)}</td><td /></tr>]
                        : r.fields.map((f, j) => (
                          <tr key={`${i}-${j}`} data-status={f.status}>
                            <td>{r.name}</td>
                            <td>{f.field}</td>
                            <td class="cs-cell-wrap">{shown(f.source)}</td>
                            <td class="cs-cell-wrap">{shown(f.reference)}</td>
                            <td class={f.status === 'match' ? undefined : 'cs-sev-warn'}>{cmpName(f.status)}</td>
                            <td class="cs-cell-wrap">{f.reason}</td>
                          </tr>
                        ))))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ) : null}
        </>
      )}
    </>
  );
}
