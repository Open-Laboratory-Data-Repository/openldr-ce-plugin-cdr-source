import { filesApi, type CheckRun, type HeldItem, type HeldRow } from './api';
import { fileName, toCsv } from './csv';
import { checkOf, findingsOf, sideValue, whyOf } from './held-data';
import { t } from './i18n';
import { checkStatusName, cmpName, fieldName, labelName, orderedLabels, severityName } from './names';

// What each export holds. These build rows of plain text; csv.ts turns them into a file. An
// export holds real patient values: they go into the rows and nowhere else.

const COUNT_KEYS = ['read', 'saved', 'held', 'failed'] as const;
/** The names the check form gives its options, by the option's key as the plugin reads it. */
const OPTION_NAMES: Record<string, string> = {
  site: 'check.opt.site', labCode: 'check.opt.labCode', labName: 'check.opt.labName', tz: 'check.opt.tz',
  requestIdPrefix: 'check.opt.requestIdPrefix', poc_format: 'check.opt.pocFormat',
};

export const summaryHeader = () => [t('export.col.item'), t('export.col.value')];

/** A run's counts, each label by its plain name, then its status, times, source, reference and
 *  options, then one row per laboratory when CE counts by laboratory. */
export function summaryRows(run: CheckRun, nameOfCopy: (copyId: string) => string): string[][] {
  const counts = run.counts ?? null;
  const rows: string[][] = COUNT_KEYS.map((k) => [t(`check.count.${k}`), String(counts?.[k] ?? 0)]);
  for (const [label, n] of orderedLabels(counts?.labels ?? {})) rows.push([labelName(label), String(n)]);
  rows.push([t('export.status'), checkStatusName(run.status)]);
  rows.push([t('export.started'), run.startedAt ?? '']);
  rows.push([t('export.finished'), run.finishedAt ?? '']);
  rows.push([t('export.sourceCopy'), nameOfCopy(run.copyId)]);
  rows.push([t('export.referenceCopy'), run.referenceCopyId ? nameOfCopy(run.referenceCopyId) : t('check.noReference')]);
  for (const [key, value] of Object.entries(run.options ?? {})) {
    rows.push([t('export.option', { name: OPTION_NAMES[key] ? t(OPTION_NAMES[key]!) : key }), String(value)]);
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
 * Reads a list a batch at a time until its total is reached, and turns each batch into what the
 * export keeps (`map`, such as its CSV rows) as it arrives, so the items read are not all held
 * at once. `onProgress` gets the count read so far. Returns the mapped batches, or null when
 * `cancelled` says stop. A batch that comes back empty before the total ends the read, so a
 * total that does not match never loops.
 */
export async function readAll<T, R>(
  read: (offset: number, limit: number) => Promise<{ items: T[]; total: number }>,
  limit: number,
  onProgress: (n: number, total: number) => void,
  cancelled: () => boolean,
  map: (items: T[]) => R[],
): Promise<R[][] | null> {
  const kept: R[][] = [];
  let offset = 0;
  let total = Infinity;
  while (offset < total) {
    if (cancelled()) return null;
    const next = await read(offset, limit);
    if (cancelled()) return null;
    total = next.total;
    if (next.items.length === 0) break;
    offset += next.items.length;
    kept.push(map(next.items));
    onProgress(Math.min(offset, total), total);
  }
  return kept;
}

/** Hands a CSV file to the host to save. Throws when this CE cannot save files. */
export async function saveCsv(kind: string, header: readonly string[], rows: ReadonlyArray<readonly string[]>): Promise<void> {
  const files = filesApi();
  if (!files) throw new Error('NO_FILES');
  await files.download({ filename: fileName(kind), mime: 'text/csv', text: toCsv(header, rows) });
}
