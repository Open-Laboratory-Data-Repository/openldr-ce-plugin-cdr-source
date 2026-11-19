import { filesApi, type CheckRun, type HeldItem, type HeldRow } from './api';
import { csvParts, fileName, partName } from './csv';
import { checkOf, findingsOf, sideValue, whyOf } from './held-data';
import { t } from './i18n';
import { checkStatusName, cmpName, fieldName, labelName, orderedLabels, severityName } from './names';
import { KIND_NAMES, type CopyKind } from './options';

// What each export holds. These build rows of plain text; csv.ts turns them into a file. An
// export holds real patient values: they go into the rows and nowhere else.

const COUNT_KEYS = ['read', 'saved', 'held', 'failed'] as const;
/** The names the check form gives its options, by the option's key as the plugin reads it. */
const OPTION_NAMES: Record<string, string> = {
  site: 'check.opt.site', labCode: 'check.opt.labCode', labName: 'check.opt.labName', tz: 'check.opt.tz',
  requestIdPrefix: 'check.opt.requestIdPrefix', poc_format: 'check.opt.pocFormat', kind: 'options.kind',
};
/** An option's value as the page names it: the kind by its name, anything else as it is. */
const optionValue = (key: string, value: string): string =>
  (key === 'kind' && value in KIND_NAMES ? t(KIND_NAMES[value as CopyKind]) : value);

export const summaryHeader = () => [t('export.col.item'), t('export.col.value')];

/** A run's counts, each label by its plain name, then its status, times, source, reference and
 *  options, then one row per laboratory when CE counts by laboratory. */
export function summaryRows(run: CheckRun, nameOfCopy: (copyId: string) => string): string[][] {
  const counts = run.counts ?? null;
  const rows: string[][] = COUNT_KEYS.map((k) => [t(`check.count.${k}`), String(counts?.[k] ?? 0)]);
  // A v1 source is never compared, so "Not compared" would only restate its size.
  const v1 = run.options?.kind === 'openldr-v1';
  for (const [label, n] of orderedLabels(counts?.labels ?? {})) {
    if (v1 && label === 'unchecked') continue;
    rows.push([labelName(label), String(n)]);
  }
  rows.push([t('export.status'), checkStatusName(run.status)]);
  rows.push([t('export.started'), run.startedAt ?? '']);
  rows.push([t('export.finished'), run.finishedAt ?? '']);
  rows.push([t('export.sourceCopy'), nameOfCopy(run.copyId)]);
  rows.push([t('export.referenceCopy'), run.referenceCopyId ? nameOfCopy(run.referenceCopyId) : t(v1 ? 'check.referenceNotApplicable' : 'check.noReference')]);
  for (const [key, value] of Object.entries(run.options ?? {})) {
    rows.push([t('export.option', { name: OPTION_NAMES[key] ? t(OPTION_NAMES[key]!) : key }), optionValue(key, String(value))]);
  }
  for (const lab of run.laboratories ?? []) {
    const c = lab.counts;
    rows.push([
      lab.code === null ? t('check.lab.unassigned') : t('export.laboratory', { code: lab.code }),
      t('export.laboratoryCounts', { read: c?.read ?? 0, saved: c?.saved ?? 0, held: c?.held ?? 0, failed: c?.failed ?? 0 }),
    ]);
  }
  return rows;
}

/** The kind of file, with the laboratory chosen after it. A laboratory code is not a patient
 *  value, so it may name a file. It is cut to letters and digits; one with none is left out. */
export function withLaboratory(kind: string, laboratory: string | null): string {
  const code = (laboratory ?? '').replace(/[^A-Za-z0-9]/g, '');
  return code ? `${kind}-${code}` : kind;
}

export const listHeader = () => [t('export.col.request'), t('check.lab.label'), t('export.col.why'), t('export.col.errorCode'), t('export.col.heldAt')];

export const listRow = (r: HeldRow): string[] => [r.key, r.laboratory ?? '', whyOf(r), r.error ?? '', r.heldAt];

export const findingsHeader = () => [
  t('export.col.request'), t('export.col.kind'), t('export.col.severity'), t('export.col.rule'),
  t('export.col.message'), t('export.col.source'), t('export.col.reference'),
];

/** One row per finding, and one per check field or result. With `differencesOnly`, a field or
 *  result that matches is left out. */
export function requestRows(item: HeldItem, differencesOnly: boolean): string[][] {
  const rows: string[][] = [];
  for (const f of findingsOf(item.findings)) {
    rows.push([item.key, t('export.kind.finding'), severityName(f.severity), f.rule, f.message, f.values.join('; '), '']);
  }
  const check = checkOf(item.check);
  if (!check) return rows;
  for (const f of check.fields) {
    if (differencesOnly && f.status === 'match') continue;
    rows.push([item.key, t('export.kind.field'), cmpName(f.status), fieldName(f.field), f.reason, sideValue(f.source), sideValue(f.reference)]);
  }
  for (const r of check.results) {
    if (differencesOnly && r.status === 'match') continue;
    const name = r.field ? `${r.name} / ${fieldName(r.field)}` : r.name;
    rows.push([item.key, t('export.kind.result'), cmpName(r.status), name, r.reason, r.field ? sideValue(r.source) : '', r.field ? sideValue(r.reference) : '']);
  }
  return rows;
}

/**
 * Reads held requests by key (design 11.2): from no key, then after the `next` each answer gives,
 * until `next` is null. Each batch becomes what the export keeps (`map`, such as its CSV rows) as
 * it arrives, so the items read are not all held at once. `onProgress` gets the count read so
 * far. Returns the mapped batches, or null when `cancelled` says stop. Throws, so no file is
 * saved, when CE does not page by key, when a key does not move on, and when the rows read differ
 * from the total.
 */
export async function readByKey<T, R>(
  read: (after: string | null) => Promise<{ items: T[]; total: number; next?: string | null }>,
  onProgress: (n: number, total: number) => void,
  cancelled: () => boolean,
  map: (items: T[]) => R[],
): Promise<R[][] | null> {
  const kept: R[][] = [];
  let after: string | null = null;
  let n = 0;
  let total = 0;
  for (;;) {
    if (cancelled()) return null;
    const page = await read(after);
    if (cancelled()) return null;
    if (page.next === undefined) throw new Error('NO_KEY_PAGING');
    total = page.total;
    n += page.items.length;
    if (page.items.length > 0) kept.push(map(page.items));
    onProgress(Math.min(n, total), total);
    if (page.next === null) break;
    if (page.items.length === 0 || page.next === after) throw new Error('KEY_PAGING_STUCK');
    after = page.next;
  }
  if (n !== total) throw new Error('EXPORT_COUNT');
  return kept;
}

/** CE allows one saved file a second, and holds at most two 64 MiB files until each is released
 *  10 seconds after its save. So parts go out a second apart, and from the third on, 11 seconds
 *  apart. */
const PART_GAP_MS = 1100;
const PART_RELEASE_MS = 11_000;

/** Hands a CSV file to the host to save, in parts when it is over CE's per-file limit. Throws
 *  when this CE cannot save files, and on the first part the host refuses. */
export async function saveCsv(kind: string, header: readonly string[], rows: ReadonlyArray<readonly string[]>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<string[]> {
  const files = filesApi();
  if (!files) throw new Error('NO_FILES');
  const name = fileName(kind);
  const parts = csvParts(header, rows);
  const saved: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) await wait(i >= 2 ? PART_RELEASE_MS : PART_GAP_MS);
    const filename = partName(name, i + 1, parts.length);
    await files.download({ filename, mime: 'text/csv', text: parts[i]! });
    saved.push(filename);
  }
  // The names saved, in order, so a caller can say what was saved.
  return saved;
}
