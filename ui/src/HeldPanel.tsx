import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Bleed } from '@/components/ui/bleed';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { LoadingState } from '@/components/ui/spinner';
import { StripedEmpty } from '@/components/ui/striped-empty';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TablePagination } from '@/components/ui/table-pagination';
import { cn } from '@/lib/cn';
import { api, checkApi, copyApi, isCheckLive, type AllowedConnector, type CheckRun, type CopyRun, type HeldItem, type HeldRow } from './api';
import { formatNumber, formatTime, t } from './i18n';
import { cmpName, detailKeyName, errorText, fieldName, labelName, severityName, stepName, verdictName } from './names';
import { inert } from './CopyPanel';
import { FormGrid, Note, STACK_CELL, STACK_TABLE, usePaged } from './parts';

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
/** An empty list or an empty object: a key with this says nothing, so it is left out. */
const isEmpty = (v: unknown) => (Array.isArray(v) && v.length === 0) || (asObj(v) !== null && Object.keys(asObj(v)!).length === 0);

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
/** A value of one side: `(none)` when it is absent or empty, so its line always shows. */
const sideValue = (v: unknown): string => (v === '' ? t('value.none') : inline(v));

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

/** A list of details: one line per object when it holds only objects, else one line of values. */
const listLines = (v: unknown[]): string[] => (v.every((x) => asObj(x)) ? v.map((x) => objectLine(x as Obj)) : [inline(v)]);

/** The lines of a finding's values: where it is, then what it saw. Keys get plain names where
 *  the page knows them; a key with an empty value is left out. */
function valueLines(f: Obj): string[] {
  const out: string[] = [];
  for (const k of ['panel_code', 'panel_index', 'observation_code']) if (k in f) out.push(`${detailKeyName(k)}: ${inline(f[k])}`);
  if (Array.isArray(f.details)) {
    if (f.details.length > 0) out.push(...listLines(f.details));
    return out;
  }
  if (f.details !== undefined && f.details !== null && !asObj(f.details)) {
    out.push(inline(f.details));
    return out;
  }
  for (const [k, v] of Object.entries(asObj(f.details) ?? {})) {
    if (isEmpty(v)) continue;
    if (Array.isArray(v) && v.every((x) => asObj(x))) out.push(...listLines(v));
    else out.push(`${detailKeyName(k)}: ${inline(v)}`);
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
 * The requests a check held back, a page at a time, with a filter by why. A row opens a sheet
 * with its findings and its check. Close gives focus back to the row. While the check of the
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
  const [pageSize, setPageSize] = useState(PAGE);
  const [page, setPage] = useState<{ rows: HeldRow[]; total: number } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [open, setOpen] = useState<HeldRow | null>(null);
  const [detail, setDetail] = useState<{ item: HeldItem | null } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  // Bumped to read the list again with the same copy, filter and page.
  const [reads, setReads] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  // The key of the row last opened: where focus goes back when the sheet closes.
  const lastKey = useRef<string | null>(null);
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
  // A total of zero goes back to the first page. A move to the page already asked for shows what
  // came back, so a total that does not match the rows never leaves the list on Loading.
  useEffect(() => {
    if (!copyId || !visible) return;
    let cancelled = false;
    const query = FILTERS.find((f) => f.value === filter)!.query;
    checkApi.held({ copyId, ...query, offset, limit: pageSize })
      .then((next) => {
        if (cancelled) return;
        setListError(null);
        if (next.total === 0) {
          setOffset(0);
          setPage(next);
        } else if (next.rows.length === 0 && offset > 0) {
          const last = Math.floor((next.total - 1) / pageSize) * pageSize;
          if (last !== offset) setOffset(last);
          else setPage(next);
        } else {
          setPage(next);
        }
      })
      .catch((e) => { if (!cancelled) setListError(errorText(e)); });
    return () => { cancelled = true; };
  }, [copyId, filter, offset, pageSize, visible, reads]);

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

  if (!loaded) return <div data-testid="held-loading" className="min-h-[16rem]"><LoadingState label={t('loading')} className="min-h-[16rem]" /></div>;

  const nameOfCopy = (id: string) => {
    const c = copies.find((x) => x.id === id);
    return c ? connectors.find((x) => x.id === c.connectorId)?.name ?? c.connectorId : id;
  };
  // One run per source copy, so the copies that have held rows are the copies of the runs.
  const checked = [...new Set(runs.map((r) => r.copyId))];
  const rows = page?.rows ?? [];
  const total = page?.total ?? 0;
  const close = () => setOpen(null);
  // The row's own button, found again by key in case the list was drawn again.
  const backToRow = (key: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('button[data-held-key]')].find((b) => b.dataset.heldKey === key) ?? opener.current;
    button?.focus();
  };

  return (
    <div className="flex flex-col gap-4" data-testid="held-panel">
      <div className="flex flex-col gap-4" data-testid="held-main" {...inert(open !== null)}>
        <Note tone="muted">{t('held.help')}</Note>
        {loadError ? <Note tone="error" testId="held-load-error">{t('check.loadError', { error: loadError })}</Note> : null}
        {checked.length === 0 ? (
          <div data-testid="held-none" className="min-h-[16rem]"><StripedEmpty className="min-h-[16rem] p-4 text-center">{t('held.none')}</StripedEmpty></div>
        ) : (
          <>
            <FormGrid>
              <Label htmlFor="held-copy" className="whitespace-nowrap">{t('held.copy')}</Label>
              <Select value={copyId} onValueChange={(v) => { setCopyId(v); setOffset(0); setPage(null); }}>
                <SelectTrigger id="held-copy" data-testid="held-copy" data-value={copyId} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {checked.map((id) => <SelectItem key={id} value={id} data-value={id}>{nameOfCopy(id)}</SelectItem>)}
                </SelectContent>
              </Select>
              <Label htmlFor="held-filter" className="whitespace-nowrap">{t('held.filter')}</Label>
              <Select value={filter} onValueChange={(v) => { setFilter(v as Filter); setOffset(0); }}>
                <SelectTrigger id="held-filter" data-testid="held-filter" data-value={filter} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FILTERS.map((f) => <SelectItem key={f.value} value={f.value} data-value={f.value}>{t(f.name)}</SelectItem>)}
                </SelectContent>
              </Select>
            </FormGrid>

            {listError ? <Note tone="error" testId="held-list-error">{t('check.loadError', { error: listError })}</Note> : null}
            {/* The table is drawn only with rows: on a phone an empty table's header scrolls sideways. */}
            {page === null && !listError ? (
              <div data-testid="held-list-loading" className="min-h-[16rem]"><LoadingState label={t('loading')} className="min-h-[16rem]" /></div>
            ) : null}
            {page !== null && rows.length === 0 ? (
              <div data-testid="held-empty" className="min-h-[16rem]">
                <StripedEmpty className="min-h-[16rem] p-4 text-center">{t(filter === 'all' ? 'held.empty' : 'held.emptyFiltered')}</StripedEmpty>
              </div>
            ) : null}
            {rows.length > 0 ? (
              <Bleed className="flex min-h-[16rem] flex-col border-y border-border">
                <Table data-testid="held-table" wrapperClassName="min-h-0 flex-1">
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead scope="col">{t('held.col.request')}</TableHead>
                      <TableHead scope="col">{t('held.col.why')}</TableHead>
                      <TableHead scope="col">{t('held.col.when')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.key} data-key={r.key} data-testid={`held-row-${r.key}`}>
                        <TableCell>
                          <Button variant="ghost" size="sm" className="h-auto px-1 py-0.5 font-mono text-primary hover:text-primary" data-testid={`held-open-${r.key}`} data-held-key={r.key}
                            onClick={(e) => { opener.current = e.currentTarget; lastKey.current = r.key; setOpen(r); }}>
                            {r.key}
                          </Button>
                        </TableCell>
                        <TableCell>{whyOf(r)}</TableCell>
                        <TableCell className="whitespace-nowrap">{formatTime(r.heldAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <TablePagination
                  page={Math.floor(offset / pageSize)}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={(p) => setOffset(Math.max(0, p) * pageSize)}
                  onPageSizeChange={(n) => { setPageSize(n); setOffset(0); }}
                  testIdPrefix="held"
                />
              </Bleed>
            ) : null}
          </>
        )}
      </div>

      <Sheet open={open !== null} onOpenChange={(o) => { if (!o) close(); }}>
        <SheetContent
          hideClose
          className="flex w-full flex-col gap-0 p-0 sm:max-w-3xl"
          data-testid="held-detail"
          onCloseAutoFocus={(e) => { e.preventDefault(); if (lastKey.current !== null) backToRow(lastKey.current); }}
        >
          <SheetHeader className="border-b border-border px-6 py-4">
            <div className="flex items-start justify-between gap-2">
              <SheetTitle className="min-w-0 font-mono [overflow-wrap:anywhere]">{open?.key ?? ''}</SheetTitle>
              <Button variant="ghost" size="icon" className="shrink-0" data-testid="held-detail-close" aria-label={t('held.close')} onClick={close}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <SheetDescription data-testid="held-detail-why">{open ? whyOf(open) : ''}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4 text-sm">
            {detailError ? <Note tone="error" testId="held-detail-error">{t('held.detailError', { error: detailError })}</Note> : null}
            {open && !detail && !detailError ? (
              <div data-testid="held-detail-loading" className="min-h-[16rem]"><LoadingState label={t('held.detailLoading')} className="min-h-[16rem]" /></div>
            ) : null}
            {detail && !detail.item ? (
              <div data-testid="held-gone" className="min-h-[8rem]"><StripedEmpty className="min-h-[8rem] p-4 text-center">{t('held.gone')}</StripedEmpty></div>
            ) : null}
            {detail?.item ? <Detail item={detail.item} /> : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** A checkbox above a table: show only the rows that differ. */
function OnlyDiff({ id, on, onChange }: { id: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Label className="flex items-center gap-2 font-normal">
      <Checkbox data-testid={id} checked={on} onCheckedChange={(v) => onChange(v === true)} />
      {t('held.onlyDiff')}
    </Label>
  );
}

const statusTone = (s: string) => (s === 'match' ? undefined : 'text-warning');
const SUBHEAD = 'm-0 mt-2 text-sm font-semibold';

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
  const pagedFindings = usePaged(findings);
  const pagedFields = usePaged(fields);
  const pagedResults = usePaged(results);
  return (
    <>
      {item.reason === 'error' ? <Note tone="error" testId="held-error">{t('held.errorLine', { code: item.error ?? '' })}</Note> : null}

      <h3 className={SUBHEAD}>{t('held.findings')}</h3>
      {findings.length === 0 ? <Note tone="muted" testId="held-findings-none">{t('held.findingsNone')}</Note> : (
        // Each table is a stack of blocks on a phone: each cell names its column (parts.tsx).
        <div className="flex flex-col border-y border-border">
          <Table data-testid="held-findings" data-stack="" className={STACK_TABLE}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col">{H.severity}</TableHead>
                <TableHead scope="col">{H.message}</TableHead>
                <TableHead scope="col">{H.values}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pagedFindings.shown.map((f, i) => (
                <TableRow key={i} data-severity={f.severity}>
                  <TableCell data-label={H.severity} className={cn(STACK_CELL, 'font-medium', f.severity === 'error' ? 'text-destructive' : f.severity === 'warn' ? 'text-warning' : undefined)}>{severityName(f.severity)}</TableCell>
                  <TableCell data-label={H.message} className={STACK_CELL}>
                    {f.message}
                    {/* The rule's code: the message already says it in words. */}
                    {f.rule ? <span className="block font-mono text-xs text-muted-foreground" data-part="code">{f.rule}</span> : null}
                  </TableCell>
                  <TableCell data-label={H.values} className={STACK_CELL}>
                    {f.values.map((line, j) => <span key={j} className="block" data-part="line">{line}</span>)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {pagedFindings.bar()}
        </div>
      )}

      <h3 className={SUBHEAD}>{t('held.check')}</h3>
      {!check ? <Note tone="muted" testId="held-check-none">{t('held.checkNone')}</Note> : (
        <>
          <p className="m-0 font-medium" data-testid="held-check-status">{verdictName(check.status)}</p>
          {check.status === 'unchecked' ? <Note tone="muted" testId="held-check-unchecked">{t('held.checkUnchecked')}</Note> : null}
          {check.fields.length > 0 ? (
            <>
              <OnlyDiff id="held-check-diff" on={fieldsDiff} onChange={setFieldsDiff} />
              {fields.length === 0 ? <Note tone="muted" testId="held-check-same">{t('held.noDifferences')}</Note> : (
                <div className="flex flex-col border-y border-border">
                  <Table data-testid="held-check-fields" data-stack="" className={STACK_TABLE}>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead scope="col">{H.field}</TableHead>
                        <TableHead scope="col">{H.source}</TableHead>
                        <TableHead scope="col">{H.reference}</TableHead>
                        <TableHead scope="col">{H.status}</TableHead>
                        <TableHead scope="col">{H.reason}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pagedFields.shown.map((f, i) => (
                        <TableRow key={i} data-status={f.status}>
                          <TableCell data-label={H.field} className={cn(STACK_CELL, 'font-medium')}>{fieldName(f.field)}</TableCell>
                          <TableCell data-label={H.source} className={STACK_CELL}>{sideValue(f.source)}</TableCell>
                          <TableCell data-label={H.reference} className={STACK_CELL}>{sideValue(f.reference)}</TableCell>
                          <TableCell data-label={H.status} className={cn(STACK_CELL, statusTone(f.status))}>{cmpName(f.status)}</TableCell>
                          <TableCell data-label={H.reason} className={STACK_CELL}>{f.reason}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {pagedFields.bar()}
                </div>
              )}
            </>
          ) : null}

          {check.hasResults ? (
            <>
              <h3 className={SUBHEAD}>{t('held.results')}</h3>
              {check.summary ? (
                <Note tone="muted" testId="held-results-summary">
                  {t('held.resultsSummary', {
                    total: formatNumber(check.summary.total), match: formatNumber(check.summary.match), mismatch: formatNumber(check.summary.mismatch),
                    onlySource: formatNumber(check.summary.onlySource), onlyReference: formatNumber(check.summary.onlyReference),
                  })}
                </Note>
              ) : null}
              {check.results.length === 0 ? <Note tone="muted" testId="held-results-none">{t('held.resultsNone')}</Note> : (
                <>
                  <OnlyDiff id="held-results-diff" on={resultsDiff} onChange={setResultsDiff} />
                  {results.length === 0 ? <Note tone="muted" testId="held-results-same">{t('held.noDifferences')}</Note> : (
                    <div className="flex flex-col border-y border-border">
                      <Table data-testid="held-results" data-stack="" className={STACK_TABLE}>
                        <TableHeader>
                          <TableRow className="hover:bg-transparent">
                            <TableHead scope="col">{H.result}</TableHead>
                            <TableHead scope="col">{H.field}</TableHead>
                            <TableHead scope="col">{H.source}</TableHead>
                            <TableHead scope="col">{H.reference}</TableHead>
                            <TableHead scope="col">{H.status}</TableHead>
                            <TableHead scope="col">{H.reason}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {pagedResults.shown.map((r, i) => (
                            <TableRow key={i} data-status={r.status}>
                              <TableCell data-label={H.result} className={cn(STACK_CELL, 'font-medium')}>{r.name}</TableCell>
                              <TableCell data-label={H.field} className={STACK_CELL}>{r.field ? fieldName(r.field) : ''}</TableCell>
                              <TableCell data-label={H.source} className={STACK_CELL}>{r.field ? sideValue(r.source) : ''}</TableCell>
                              <TableCell data-label={H.reference} className={STACK_CELL}>{r.field ? sideValue(r.reference) : ''}</TableCell>
                              <TableCell data-label={H.status} className={cn(STACK_CELL, statusTone(r.status))}>{cmpName(r.status)}</TableCell>
                              <TableCell data-label={H.reason} className={STACK_CELL}>{r.reason}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                      {pagedResults.bar()}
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
