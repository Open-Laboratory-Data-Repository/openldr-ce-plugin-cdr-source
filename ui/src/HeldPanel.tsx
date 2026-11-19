import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { X } from 'lucide-react';
import { Bleed } from '@/components/ui/bleed';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { LoadingState } from '@/components/ui/spinner';
import { StripedEmpty } from '@/components/ui/striped-empty';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TablePagination } from '@/components/ui/table-pagination';
import { cn } from '@/lib/cn';
import { api, checkApi, copyApi, filesApi, isCheckLive, type AllowedConnector, type CheckRun, type CopyRun, type FieldChoice, type HeldItem, type HeldRow } from './api';
import { Combobox } from '@/components/ui/combobox';
import { formatNumber, formatTime, formatWallClock, t } from './i18n';
import { CorrectField, DATE_FIELDS } from './CorrectDateField';
import { cmpName, errorText, fieldName, severityName, verdictName } from './names';
import { checkOf, findingsOf, FILTERS, sideValue, whyOf, type Filter } from './held-data';
import { inert } from './CopyPanel';
import { DotsMenu, MenuItem, Note, STACK_CELL, STACK_TABLE, TABLE_BODY, TABLE_HEAD, TABLE_ROW, usePaged } from './parts';
import { usePageActions, type PageAction } from './menu';
import { toastError, useErrorToast } from './notify';
import { findingsHeader, listHeader, listRow, readByKey, requestRows, saveCsv, withLaboratory } from './exports';

const PAGE = 25;

/** The runs whose source is still on the list. A removed source's run is never offered (I2). */
const withSource = (runs: CheckRun[], copies: CopyRun[]): CheckRun[] => runs.filter((r) => copies.some((c) => c.id === r.copyId));
/** The held list is read this many at a time for an export. */
const LIST_BATCH = 100;
/** The batch read of held requests with their findings takes at most this many. */
const ITEMS_BATCH = 200;
/** Above this many requests, the full findings export asks first. */
export const BIG_EXPORT = 50_000;

type ExportKind = 'list' | 'page' | 'all';
/** The laboratory filter's value for every laboratory. A code never holds `*`
 *  (`src/decode.rs`, `laboratory`), so it cannot clash with one. */
export const ALL_LABS = '*';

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
  // A laboratory code from the source's last check, or ALL_LABS.
  const [labPick, setLab] = useState<string>(ALL_LABS);
  // A finding code, or ALL_LABS for every one (demo.4 item 10). The codes found, with counts; null
  // when CE gives none, so no Finding filter is drawn.
  const [findingPick, setFinding] = useState<string>(ALL_LABS);
  const [codes, setCodes] = useState<Array<{ code: string; count: number }> | null>(null);
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(PAGE);
  const [page, setPage] = useState<{ rows: HeldRow[]; total: number } | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [open, setOpen] = useState<HeldRow | null>(null);
  const [detail, setDetail] = useState<{ item: HeldItem | null } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  // An export under way: how far it has read. Each run takes its own number; Cancel moves the
  // number on, so a cancelled run, still reading, never shows progress or saves a file.
  const [exporting, setExporting] = useState<{ kind: ExportKind; n: number; total: number } | null>(null);
  const exportRun = useRef(0);
  // An export asked for while the check of this source runs: refused, with a sentence.
  const [exportRefused, setExportRefused] = useState(false);
  // The full findings export of more than BIG_EXPORT requests waits for a yes.
  const [askBig, setAskBig] = useState<number | null>(null);
  const [detailMenu, setDetailMenu] = useState(false);
  // Correcting the open request (CE design 2026-11-18-held-corrections): the form is shown, its
  // values, the reason, and what the last Save and check again found.
  const [correcting, setCorrecting] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  // The lists of values per field, per copy: read once, when a correction starts (demo.4 item 11).
  const [choices, setChoices] = useState<Record<string, FieldChoice[]>>({});
  const choicesOf = useRef<{ copyId: string; lists: Record<string, FieldChoice[]> } | null>(null);
  // The latest list asked for. An answer to an earlier ask, or for a sheet since closed, is dropped
  // (Codex review D11-R2).
  const choicesAsk = useRef(0);
  const [reason, setReason] = useState('');
  const [rechecking, setRechecking] = useState(false);
  const [correctResult, setCorrectResult] = useState<'saved' | 'held' | 'failed' | 'notChecked' | null>(null);
  const detailMenuButton = useRef<HTMLButtonElement>(null);
  const progressLine = useRef<HTMLParagraphElement>(null);
  // An empty tab has no progress line, so focus falls back to the panel itself.
  const panel = useRef<HTMLDivElement>(null);
  // Bumped to read the list again with the same copy, filter and page.
  const [reads, setReads] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  // The key of the row last opened: where focus goes back when the sheet closes.
  const lastKey = useRef<string | null>(null);
  // The laboratory in force: the one picked, while this source's last check still holds its code.
  // When the run's list no longer holds it (it was emptied, or the code is gone) the filter is All,
  // so the next request carries no laboratory and the control is not left behind.
  const shownLabs = withSource(runs, copies).find((r) => r.copyId === copyId)?.laboratories;
  const lab = labPick === ALL_LABS || (shownLabs?.some((l) => l.code === labPick) ?? false) ? labPick : ALL_LABS;
  useEffect(() => { if (lab !== labPick) { setLab(ALL_LABS); setOffset(0); } }, [lab, labPick]);
  // The code in force: the one picked, while the codes found still hold it.
  const finding = findingPick === ALL_LABS || (codes?.some((c) => c.code === findingPick) ?? false) ? findingPick : ALL_LABS;
  useEffect(() => { if (finding !== findingPick && codes !== null) { setFinding(ALL_LABS); setOffset(0); } }, [finding, findingPick, codes]);
  const copyRef = useRef(copyId);
  copyRef.current = copyId;

  /** Reads the connectors, the copies and the runs. Keeps the copy shown while it has a run and
   *  still exists. A run whose source is gone is not offered: the tab goes to the first source
   *  that has a run, or to its empty state. A list whose read failed keeps what it showed. */
  async function load(isCancelled: () => boolean) {
    const [allowed, copyList, runList] = await Promise.allSettled([
      api.allowed(), copyApi.list(), Promise.resolve().then(() => checkApi.list()),
    ]);
    if (isCancelled()) return;
    if (allowed.status === 'fulfilled') setConnectors(allowed.value);
    const cs = copyList.status === 'fulfilled' ? copyList.value : copiesRef.current;
    if (copyList.status === 'fulfilled') setCopies(cs);
    const failed = [allowed, copyList, runList].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    setLoadError(failed ? errorText(failed.reason) : null);
    const list = runList.status === 'fulfilled' ? runList.value : runsRef.current;
    if (runList.status === 'fulfilled') setRuns(list);
    const offered = withSource(list, cs);
    if (!offered.some((r) => r.copyId === copyRef.current)) {
      setCopyId(offered[0]?.copyId ?? '');
      setLab(ALL_LABS);
      setOffset(0);
      setPage(null);
      setListError(null);
      setExportRefused(false);
    }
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
    checkApi.held({ copyId, ...query, ...(lab === ALL_LABS ? {} : { laboratory: lab }), ...(finding === ALL_LABS ? {} : { finding }), offset, limit: pageSize })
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
      .catch((e) => {
        if (cancelled) return;
        setListError(errorText(e));
        // The source may have been removed meanwhile: read the lists, so the tab moves on.
        void load(() => cancelled);
      });
    return () => { cancelled = true; };
  }, [copyId, filter, lab, finding, offset, pageSize, visible, reads]);

  // The finding codes under the other filters, with counts (demo.4 item 10). Read again with the list.
  useEffect(() => {
    if (!copyId || !visible) return;
    let cancelled = false;
    const query = FILTERS.find((f) => f.value === filter)!.query;
    checkApi.heldCodes({ copyId, ...query, ...(lab === ALL_LABS ? {} : { laboratory: lab }) })
      .then((next) => { if (!cancelled) setCodes(next); })
      .catch(() => { if (!cancelled) setCodes(null); });
    return () => { cancelled = true; };
  }, [copyId, filter, lab, visible, reads]);

  // While the check of this copy is live, read its run and the page again, so new rows show.
  const run = withSource(runs, copies).find((r) => r.copyId === copyId) ?? null;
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
    setCorrecting(false);
    setCorrectResult(null);
    checkApi.heldItem({ copyId: open.copyId, key: open.key })
      .then((item) => { if (!cancelled) setDetail({ item }); })
      .catch((e) => { if (!cancelled) setDetailError(errorText(e)); });
    return () => { cancelled = true; };
  }, [open]);

  const rows = page?.rows ?? [];
  const total = page?.total ?? 0;
  const labChosen = lab === ALL_LABS ? null : lab;
  // The exports follow the filters on screen, the laboratory included.
  const query = { ...FILTERS.find((f) => f.value === filter)!.query, ...(labChosen === null ? {} : { laboratory: labChosen }), ...(finding === ALL_LABS ? {} : { finding }) };
  const files = filesApi();
  // The laboratory codes of this source's last check. Null on a CE that does not count by
  // laboratory: then neither the filter nor the column is drawn. A null code cannot be sent as a
  // filter, so it is not offered.
  const labCodes = run?.laboratories ? [...new Set(run.laboratories.flatMap((l) => (l.code === null ? [] : [l.code])))] : null;
  // An empty list of codes draws neither the filter nor the column (M2).
  const showLabs = labCodes !== null && labCodes.length > 0;

  /** Runs one export: reads with progress, then hands the file to the host. A failure shows a
   *  fixed line, since the error of a save could carry part of the file. */
  async function runExport(kind: ExportKind, build: (progress: (n: number, of: number) => void, cancelled: () => boolean) => Promise<{ name: string; header: string[]; rows: string[][] } | null>) {
    // Rows join and leave the list while a check runs, so no export reads it then (M5).
    setExportRefused(live);
    if (live) return;
    exportRun.current += 1;
    const mine = exportRun.current;
    const stale = () => exportRun.current !== mine;
    setExporting({ kind, n: 0, total: 0 });
    try {
      const out = await build((n, of) => { if (!stale()) setExporting({ kind, n, total: of }); }, stale);
      if (out && !stale()) await saveCsv(out.name, out.header, out.rows);
    } catch {
      if (!stale()) toastError(t('export.failed'));
    } finally {
      if (!stale()) setExporting(null);
    }
  }

  /** Reads the held requests of a source by key (design 11.2), `limit` at a time. */
  const byKey = (id: string, limit: number) => (after: string | null) => checkApi.heldItems({ copyId: id, ...query, offset: 0, limit, after });

  const exportList = (id: string) => runExport('list', async (progress, cancelled) => {
    const batches = await readByKey(byKey(id, LIST_BATCH), progress, cancelled, (list) => list.map(listRow));
    return batches ? { name: withLaboratory('held-requests', labChosen), header: listHeader(), rows: batches.flat() } : null;
  });

  const exportPage = (shownRows: HeldRow[]) => runExport('page', async (progress, cancelled) => {
    const pieces: string[][][] = [];
    for (let i = 0; i < shownRows.length; i += 1) {
      if (cancelled()) return null;
      const r = shownRows[i]!;
      const item = await checkApi.heldItem({ copyId: r.copyId, key: r.key });
      if (item) pieces.push(requestRows(item, true));
      progress(i + 1, shownRows.length);
    }
    return cancelled() ? null : { name: withLaboratory('held-findings', labChosen), header: findingsHeader(), rows: pieces.flat() };
  });

  const exportAll = (id: string) => runExport('all', async (progress, cancelled) => {
    // Each batch becomes its rows as it arrives; only the rows are kept, never the items read.
    const batches = await readByKey(byKey(id, ITEMS_BATCH), progress, cancelled, (items) => items.flatMap((item) => requestRows(item, true)));
    return batches ? { name: withLaboratory('held-findings-all', labChosen), header: findingsHeader(), rows: batches.flat() } : null;
  });

  async function exportRequest(item: HeldItem) {
    try {
      await saveCsv('held-request', findingsHeader(), requestRows(item, false));
    } catch {
      toastError(t('export.failed'));
    }
  }

  // The page menu's items on this tab.
  const checkedNow = run !== null && copyId !== '';
  const items: PageAction[] = [];
  if (loaded) {
    items.push({ id: 'held-refresh', label: t('held.refresh'), onSelect: () => { void load(() => false); setReads((n) => n + 1); } });
    if (exporting) {
      items.push({ id: 'held-export-cancel', label: t('export.cancel'), separatorBefore: true, onSelect: () => { exportRun.current += 1; setExporting(null); } });
    } else if (files && checkedNow) {
      const exports: PageAction[] = [];
      // The list and full exports read by key, which needs CE's batch read (design 11.2).
      const byBatch = checkApi.hasHeldItems();
      if (total > 0 && byBatch) exports.push({ id: 'held-export-list', label: t('export.list'), onSelect: () => { void exportList(copyId); } });
      if (rows.length > 0) exports.push({ id: 'held-export-page', label: t('export.page'), onSelect: () => { void exportPage(rows); } });
      if (total > 0 && byBatch) {
        exports.push({ id: 'held-export-all', label: t('export.all'), onSelect: () => { if (live) setExportRefused(true); else if (total > BIG_EXPORT) setAskBig(total); else void exportAll(copyId); } });
      }
      if (exports[0]) exports[0].separatorBefore = true;
      items.push(...exports);
    }
  }
  usePageActions('held', items, () => progressLine.current ?? panel.current);
  // Lasting errors: a toast that stays while the fault holds.
  useErrorToast('held-load', loadError ? t('check.loadError', { error: loadError }) : null);
  useErrorToast('held-list', listError ? t('check.loadError', { error: listError }) : null);
  useErrorToast('held-detail', detailError ? t('held.detailError', { error: detailError }) : null);

  if (!loaded) return <div data-testid="held-loading" className="min-h-[16rem]"><LoadingState label={t('loading')} className="min-h-[16rem]" /></div>;

  const nameOfCopy = (id: string) => {
    const c = copies.find((x) => x.id === id);
    return c ? connectors.find((x) => x.id === c.connectorId)?.name ?? c.connectorId : '';
  };
  // One run per source, so the sources that have held rows are the sources of the runs. Only
  // sources that exist are offered.
  const checked = [...new Set(withSource(runs, copies).map((r) => r.copyId))];
  const close = () => { setOpen(null); setDetailError(null); };

  /** The fields this request offers: those CE lets a person correct that the plugin sent a value for. */
  const offered = (item: HeldItem | null | undefined): string[] =>
    !item || !item.fields || !checkApi.canCorrect() ? [] : (item.correctable ?? []).filter((f) => Object.prototype.hasOwnProperty.call(item.fields, f));
  /** The value in force for a field: its latest correction, else the value as read (review H7). */
  const current = (item: HeldItem, f: string): string => {
    const c = [...(item.corrections ?? [])].reverse().find((x) => x.field === f);
    return c ? c.value ?? '' : item.fields?.[f] ?? '';
  };
  const startCorrecting = (item: HeldItem) => {
    const now: Record<string, string> = {};
    for (const f of offered(item)) now[f] = current(item, f);
    setDraft(now);
    setReason('');
    setCorrectResult(null);
    setCorrecting(true);
    choicesAsk.current += 1;
    const ask = choicesAsk.current;
    if (choicesOf.current?.copyId === item.copyId) { setChoices(choicesOf.current.lists); return; }
    setChoices({});
    // A list that cannot be read leaves the text boxes: the correction still works.
    checkApi.choices(item.copyId)
      .then((lists) => {
        choicesOf.current = { copyId: item.copyId, lists };
        if (ask === choicesAsk.current) setChoices(lists);
      })
      .catch(() => {});
  };
  /** The fields whose value differs from the value as read. An empty value clears the field. */
  const changedValues = (item: HeldItem): Record<string, string | null> => {
    const out: Record<string, string | null> = {};
    for (const f of offered(item)) {
      const was = current(item, f);
      const now = (draft[f] ?? '').trim();
      if (now !== was) out[f] = now === '' ? null : now;
    }
    return out;
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Saves the changes, checks the request again in its run, and waits for the run to end. */
  const saveAndCheck = async (item: HeldItem) => {
    const values = changedValues(item);
    if (Object.keys(values).length === 0 || reason.trim() === '') return;
    setRechecking(true);
    setCorrectResult(null);
    try {
      await checkApi.correct({ copyId: item.copyId, key: item.key, values, reason: reason.trim() });
    } catch (e) {
      toastError(errorText(e));
      setCorrectResult('failed');
      setRechecking(false);
      return;
    }
    // The correction is stored from here on. A failure now only means checking again did not finish (review H9).
    await checkAgain(item);
  };
  /** Checks the request again in the run that held it, with the corrections in force, and waits for
   *  the run to end. Also the menu's Check again, for corrections already saved (review H16). */
  const checkAgain = async (item: HeldItem) => {
    setRechecking(true);
    setCorrectResult(null);
    try {
      const run = await checkApi.recheck({ copyId: item.copyId, key: item.key });
      for (let i = 0; i < 600; i += 1) {
        const now = await checkApi.status(run.id);
        if (!now || !isCheckLive(now.status)) break;
        await sleep(pollMs);
      }
      const after = await checkApi.heldItem({ copyId: item.copyId, key: item.key });
      if (after) {
        setDetail({ item: after });
        setCorrectResult('held');
      } else {
        // Saved: the request is no longer held, so the sheet drops its held badge, findings and
        // actions and keeps only the Saved note (demo.4 item 5).
        setDetail({ item: null });
        setCorrectResult('saved');
        setCorrecting(false);
      }
      setReads((n) => n + 1);
    } catch (e) {
      toastError(errorText(e));
      setCorrectResult('notChecked');
    } finally {
      setRechecking(false);
    }
  };
  // The row's own button, found again by key in case the list was drawn again.
  const backToRow = (key: string) => {
    const button = [...document.querySelectorAll<HTMLElement>('button[data-held-key]')].find((b) => b.dataset.heldKey === key) ?? opener.current;
    button?.focus();
  };

  return (
    <div ref={panel} tabIndex={-1} className="flex min-h-0 flex-1 flex-col gap-3 outline-none" data-testid="held-panel">
      <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="held-main" {...inert(open !== null)}>
        {checked.length > 0 ? <Note tone="muted">{t('held.help')}</Note> : null}
        {checked.length === 0 ? (
          <div data-testid="held-none" className="-mx-4 -mt-4 flex min-h-[16rem] flex-1"><StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t(loadError ? 'page.loadFailed' : 'held.none')}</StripedEmpty></div>
        ) : (
          <>
            {/* A compact toolbar above the table, as the studio's Users page: the two filters at a
                fixed width, and the count of held requests at the right. */}
            <div className="flex flex-wrap items-center gap-2" data-testid="held-toolbar">
              <Select value={copyId} onValueChange={(v) => { setCopyId(v); setLab(ALL_LABS); setFinding(ALL_LABS); setOffset(0); setPage(null); setListError(null); setExportRefused(false); }}>
                <SelectTrigger id="held-copy" aria-label={t('held.copy')} data-testid="held-copy" data-value={copyId} className="h-8 w-56 max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {checked.map((id) => <SelectItem key={id} value={id} data-value={id}>{nameOfCopy(id)}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filter} onValueChange={(v) => { setFilter(v as Filter); setOffset(0); }}>
                <SelectTrigger id="held-filter" aria-label={t('held.filter')} data-testid="held-filter" data-value={filter} className="h-8 w-48 max-w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FILTERS.map((f) => <SelectItem key={f.value} value={f.value} data-value={f.value}>{t(f.name)}</SelectItem>)}
                </SelectContent>
              </Select>
              {showLabs ? (
                <Select value={lab} onValueChange={(v) => { setLab(v); setOffset(0); }}>
                  <SelectTrigger id="held-lab" aria-label={t('check.lab.label')} data-testid="held-lab" data-value={lab} className="h-8 w-48 max-w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_LABS} data-value={ALL_LABS}>{t('check.lab.all')}</SelectItem>
                    {labCodes!.map((code) => <SelectItem key={code} value={code} data-value={code}>{code}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null}
              {codes !== null && codes.length > 0 ? (
                <Select value={finding} onValueChange={(v) => { setFinding(v); setOffset(0); }}>
                  <SelectTrigger id="held-finding" aria-label={t('held.finding.label')} data-testid="held-finding" data-value={finding} className="h-8 w-56 max-w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_LABS} data-value={ALL_LABS}>{t('held.finding.all')}</SelectItem>
                    {codes.map((c) => <SelectItem key={c.code} value={c.code} data-value={c.code}>{`${c.code} (${formatNumber(c.count)})`}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : null}
              <span className="ml-auto text-sm text-muted-foreground tabular-nums" data-testid="held-count">
                {page !== null ? t('held.count', { n: formatNumber(total) }) : null}
              </span>
            </div>

            {exporting ? (
              <Note tone="muted" role="status" tabIndex={-1} ref={progressLine} testId="held-export-progress" className="outline-none">
                {t('export.reading', { n: formatNumber(exporting.n), total: formatNumber(exporting.total) })}
              </Note>
            ) : <span ref={progressLine as unknown as RefObject<HTMLSpanElement>} tabIndex={-1} className="outline-none" />}
            {exportRefused && live ? <Note tone="muted" testId="held-export-live">{t('export.liveRefused')}</Note> : null}

            {/* The table is drawn only with rows: on a phone an empty table's header scrolls sideways. */}
            {page === null && !listError ? (
              <div data-testid="held-list-loading" className="flex min-h-[16rem] flex-1"><LoadingState label={t('loading')} className="min-h-[16rem] flex-1" /></div>
            ) : null}
            {/* A list that failed to load says so here too, so the area is not blank once its toast is closed. */}
            {(page !== null && rows.length === 0) || (page === null && listError) ? (
              <div data-testid="held-empty" className="flex min-h-[16rem] flex-1">
                <StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t(page === null ? 'page.loadFailed' : filter === 'all' && labChosen === null ? 'held.empty' : 'held.emptyFiltered')}</StripedEmpty>
              </div>
            ) : null}
            {rows.length > 0 ? (
              <Bleed className="flex min-h-0 flex-1 flex-col border-t border-border">
                <Table data-testid="held-table" wrapperClassName="min-h-0 flex-1">
                  <TableHeader className={TABLE_HEAD}>
                    <TableRow>
                      <TableHead scope="col">{t('held.col.request')}</TableHead>
                      {showLabs ? <TableHead scope="col">{t('check.lab.label')}</TableHead> : null}
                      <TableHead scope="col">{t('held.col.why')}</TableHead>
                      <TableHead scope="col">{t('held.col.when')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className={TABLE_BODY}>
                    {rows.map((r) => (
                      <TableRow key={r.key} className={TABLE_ROW} data-key={r.key} data-testid={`held-row-${r.key}`}>
                        <TableCell>
                          <Button variant="ghost" size="sm" className="h-auto px-1 py-0.5 font-mono text-primary hover:text-primary" data-testid={`held-open-${r.key}`} data-held-key={r.key}
                            onClick={(e) => { opener.current = e.currentTarget; lastKey.current = r.key; setOpen(r); }}>
                            {r.key}
                          </Button>
                        </TableCell>
                        {showLabs ? <TableCell className="whitespace-nowrap font-mono text-xs" data-testid={`held-lab-${r.key}`}>{r.laboratory ?? ''}</TableCell> : null}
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
              <div className="flex shrink-0 items-center gap-1">
              {detail?.item && (files || offered(detail.item).length > 0) ? (
                <DotsMenu
                  testId="held-detail-actions"
                  label={t('page.actions')}
                  open={detailMenu}
                  onOpenChange={setDetailMenu}
                  disabled={false}
                  triggerRef={detailMenuButton}
                  fallback={() => detailMenuButton.current}
                >
                  {files ? <MenuItem data-testid="held-detail-export" onSelect={() => { if (detail.item) void exportRequest(detail.item); }}>{t('export.request')}</MenuItem> : null}
                  {offered(detail.item).length > 0 && !correcting ? (
                    <MenuItem data-testid="held-detail-correct" onSelect={() => { if (detail.item) startCorrecting(detail.item); }}>{t('held.correct.open')}</MenuItem>
                  ) : null}
                  {(detail.item.corrections ?? []).length > 0 && checkApi.canCorrect() ? (
                    <MenuItem data-testid="held-detail-check-again" disabled={rechecking} onSelect={() => { if (detail.item) void checkAgain(detail.item); }}>{t('held.correct.checkAgain')}</MenuItem>
                  ) : null}
                  {correcting ? (
                    <MenuItem
                      data-testid="held-detail-recheck"
                      disabled={rechecking || reason.trim() === '' || Object.keys(changedValues(detail.item)).length === 0}
                      onSelect={() => { if (detail.item) void saveAndCheck(detail.item); }}
                    >
                      {t('held.correct.save')}
                    </MenuItem>
                  ) : null}
                </DotsMenu>
              ) : null}
              <Button variant="ghost" size="icon" className="shrink-0" data-testid="held-detail-close" aria-label={t('held.close')} onClick={close}>
                <X className="h-4 w-4" />
              </Button>
              </div>
            </div>
            <SheetDescription data-testid="held-detail-why">{open && correctResult !== 'saved' ? whyOf(open) : ''}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4 text-sm">
            {open && !detail && !detailError ? (
              <div data-testid="held-detail-loading" className="min-h-[16rem]"><LoadingState label={t('held.detailLoading')} className="min-h-[16rem]" /></div>
            ) : null}
            {open && !detail && detailError ? (
              <div data-testid="held-detail-failed" className="min-h-[8rem]"><StripedEmpty className="min-h-[8rem] p-4 text-center">{t('page.loadFailed')}</StripedEmpty></div>
            ) : null}
            {detail && !detail.item && correctResult !== 'saved' ? (
              <div data-testid="held-gone" className="min-h-[8rem]"><StripedEmpty className="min-h-[8rem] p-4 text-center">{t('held.gone')}</StripedEmpty></div>
            ) : null}
            {correctResult ? (
              <Note tone={correctResult === 'saved' ? 'ok' : 'warn'} testId="held-correct-result">{t(CORRECT_RESULT[correctResult])}</Note>
            ) : null}
            {detail?.item && correcting ? (
              <CorrectForm
                fields={offered(detail.item)}
                asRead={detail.item.fields ?? {}}
                inForce={Object.fromEntries(offered(detail.item).map((f) => [f, current(detail.item!, f)]))}
                earlier={Object.fromEntries((detail.item.corrections ?? []).map((c) => [c.field, c.value ?? '']))}
                draft={draft}
                onDraft={(f, v) => setDraft((d) => ({ ...d, [f]: v }))}
                reason={reason}
                onReason={setReason}
                busy={rechecking}
                choices={choices}
              />
            ) : null}
            {detail?.item ? <Detail item={detail.item} /> : null}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={askBig !== null} onOpenChange={(o) => { if (!o) setAskBig(null); }}>
        <AlertDialogContent data-testid="held-export-big">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('export.bigTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{askBig !== null ? t('export.bigBody', { n: formatNumber(askBig) }) : null}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="held-export-big-no">{t('copy.cancel')}</AlertDialogCancel>
            <AlertDialogAction data-testid="held-export-big-yes" onClick={() => { setAskBig(null); void exportAll(copyId); }}>{t('export.bigYes')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** A checkbox above a table: show only the rows that differ. */
/** The page string of each field a person may correct. A field the page does not know shows its name. */
const CORRECT_FIELD: Record<string, string> = {
  dob_age: 'held.correct.field.dobAge', sex: 'held.correct.field.sex', specimen: 'held.correct.field.specimen',
  taken: 'held.correct.field.taken', collected: 'held.correct.field.collected', received_in_lab: 'held.correct.field.receivedInLab',
  registered: 'held.correct.field.registered', analysed: 'held.correct.field.analysed', authorised: 'held.correct.field.authorised',
};
const CORRECT_RESULT = {
  saved: 'held.correct.result.saved', held: 'held.correct.result.held', failed: 'held.correct.result.failed', notChecked: 'held.correct.result.notChecked',
} as const;

/** The correction form: one row a field, label and value as read on the left, the new value on the
 *  right, then the reason. The sheet's dots menu saves it. */
function CorrectForm({ fields, asRead, inForce, earlier, draft, onDraft, reason, onReason, busy, choices }: {
  fields: string[]; asRead: Record<string, string | null>; inForce: Record<string, string>; earlier: Record<string, string>; draft: Record<string, string>;
  onDraft: (field: string, value: string) => void; reason: string; onReason: (v: string) => void; busy: boolean;
  choices: Record<string, FieldChoice[]>;
}) {
  return (
    <section data-testid="held-correct" aria-label={t('held.correct.title')}>
      <h3 className={SUBHEAD}>{t('held.correct.title')}</h3>
      <div data-testid="held-correct-grid" className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3">
        {fields.map((f) => (
          <div key={f} className="contents">
            <Label htmlFor={`held-correct-${f}`}>{CORRECT_FIELD[f] ? t(CORRECT_FIELD[f]) : f}</Label>
            {choices[f] && choices[f]!.length > 0 ? (
              // A field with the source's own list is picked from it, searched by name or code.
              <Combobox
                testId={`held-correct-${f}`}
                // First the value as read, so a person can go back to it, an empty one included
                // (review H7, Codex review D11-R1). A value as read that is in the list is picked there.
                options={[
                  ...(choices[f]!.some((c) => c.code === (asRead[f] ?? ''))
                    ? []
                    : [{ value: asRead[f] ?? '', label: asRead[f] ? t('held.correct.asReadChoice', { value: asRead[f]! }) : t('held.correct.emptyChoice') }]),
                  ...choices[f]!.map((c) => ({ value: c.code, label: c.description || c.code, hint: c.code })),
                ]}
                value={draft[f] ?? ''}
                onChange={(v) => onDraft(f, v)}
                placeholder={t('held.correct.pick')}
                searchPlaceholder={t('held.correct.search')}
                disabled={busy}
              />
            ) : (
              <CorrectField
                id={`held-correct-${f}`} value={draft[f] ?? ''} asRead={asRead[f] ?? ''} date={DATE_FIELDS.has(f)} disabled={busy}
                changed={(draft[f] ?? '') !== (inForce[f] ?? '')} onChange={(v) => onDraft(f, v)}
              />
            )}
            {/* Across both columns, so a date shown in full does not squeeze the control. */}
            <p data-testid={`held-correct-${f}-asread`} className="col-span-2 -mt-2 text-xs text-muted-foreground">
              {t('held.correct.asRead', { value: asRead[f] ? formatWallClock(asRead[f]!) : t('held.correct.empty') })}
              {f in earlier ? <><br />{t('held.correct.earlier', { value: earlier[f] ? formatWallClock(earlier[f]!) : t('held.correct.empty') })}</> : null}
            </p>
          </div>
        ))}
        <Label htmlFor="held-correct-reason" className="flex flex-col gap-0.5">
          <span>{t('held.correct.reason')}</span>
          <span className="text-xs font-normal text-muted-foreground">{t('held.correct.reasonHint')}</span>
        </Label>
        <Input id="held-correct-reason" data-testid="held-correct-reason" value={reason} disabled={busy} onChange={(e) => onReason(e.target.value)} maxLength={500} />
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t('held.correct.note')}</p>
    </section>
  );
}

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
          <Table data-testid="held-findings" data-stack="" wrapperClassName="sm:max-h-[24rem]" className={STACK_TABLE}>
            <TableHeader className={TABLE_HEAD}>
              <TableRow>
                <TableHead scope="col">{H.severity}</TableHead>
                <TableHead scope="col">{H.message}</TableHead>
                <TableHead scope="col">{H.values}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className={TABLE_BODY}>
              {pagedFindings.shown.map((f, i) => (
                <TableRow key={i} className={TABLE_ROW} data-severity={f.severity}>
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
                  <Table data-testid="held-check-fields" data-stack="" wrapperClassName="sm:max-h-[24rem]" className={STACK_TABLE}>
                    <TableHeader className={TABLE_HEAD}>
                      <TableRow>
                        <TableHead scope="col">{H.field}</TableHead>
                        <TableHead scope="col">{H.source}</TableHead>
                        <TableHead scope="col">{H.reference}</TableHead>
                        <TableHead scope="col">{H.status}</TableHead>
                        <TableHead scope="col">{H.reason}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody className={TABLE_BODY}>
                      {pagedFields.shown.map((f, i) => (
                        <TableRow key={i} className={TABLE_ROW} data-status={f.status}>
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
                      <Table data-testid="held-results" data-stack="" wrapperClassName="sm:max-h-[24rem]" className={STACK_TABLE}>
                        <TableHeader className={TABLE_HEAD}>
                          <TableRow>
                            <TableHead scope="col">{H.result}</TableHead>
                            <TableHead scope="col">{H.field}</TableHead>
                            <TableHead scope="col">{H.source}</TableHead>
                            <TableHead scope="col">{H.reference}</TableHead>
                            <TableHead scope="col">{H.status}</TableHead>
                            <TableHead scope="col">{H.reason}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody className={TABLE_BODY}>
                          {pagedResults.shown.map((r, i) => (
                            <TableRow key={i} className={TABLE_ROW} data-status={r.status}>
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
