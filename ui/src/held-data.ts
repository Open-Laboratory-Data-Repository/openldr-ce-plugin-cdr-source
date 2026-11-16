import type { HeldRow } from './api';
import { formatWallClock, t } from './i18n';
import { detailKeyName, labelName, stepName } from './names';

// Reading the plugin's own output for a held request: its findings and its check. The Held back
// tab draws these, and the exports write them, from the same functions, so a file says what the
// sheet says.

/** The filter by why. Each sends what CE's held list takes: a label, or the reason `error`. */
export const FILTERS = [
  { value: 'all', name: 'held.filter.all', query: {} },
  { value: 'held_rules', name: 'label.held_rules', query: { label: 'held_rules' } },
  { value: 'held_check', name: 'label.held_check', query: { label: 'held_check' } },
  { value: 'held_both', name: 'label.held_both', query: { label: 'held_both' } },
  { value: 'error', name: 'held.filter.error', query: { reason: 'error' } },
] as const;
export type Filter = (typeof FILTERS)[number]['value'];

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
export function inline(v: unknown): string {
  if (v === null || v === undefined) return t('value.none');
  if (Array.isArray(v)) return v.map(inline).join(', ');
  const o = asObj(v);
  if (o) return Object.entries(o).map(([k, x]) => `${k}: ${inline(x)}`).join(' · ');
  return String(v);
}
export const text = (v: unknown): string => (v === null || v === undefined ? '' : inline(v));
/** A value of one side: `(none)` when it is absent or empty, so its line always shows. */
export const sideValue = (v: unknown): string => (v === '' ? t('value.none') : inline(v));

/** A date of a pair, shown as the page shows other dates. */
const dateValue = (v: unknown): string => (typeof v === 'string' ? formatWallClock(v) : inline(v));

/** One object in a list of details: a pair of dates as a sentence, else its parts. */
function objectLine(o: Obj): string {
  if (typeof o.earlier === 'string' && typeof o.later === 'string') {
    const test = o.test_code === undefined || o.test_code === null ? '' : ` (${inline(o.test_code)})`;
    return t('finding.pair', {
      earlier: stepName(o.earlier), earlierValue: dateValue(o.earlier_value), later: stepName(o.later), laterValue: dateValue(o.later_value), test,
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

export interface Finding { severity: string; rule: string; message: string; values: string[] }
export function findingsOf(raw: unknown): Finding[] {
  return asList(raw).map((x) => {
    const f = asObj(x) ?? {};
    return { severity: text(f.severity), rule: text(f.class), message: text(f.message), values: valueLines(f) };
  });
}

export interface FieldRow { field: string; source: unknown; reference: unknown; status: string; reason: string }
function fieldsOf(raw: unknown): FieldRow[] {
  return asList(raw).map((x) => {
    const f = asObj(x) ?? {};
    return { field: isPlain(f.field) ? text(f.field) : '', source: f.source, reference: f.v1, status: text(f.status), reason: text(f.reason) };
  });
}

/** Rows that differ first, each group in its own order. */
export const differencesFirst = <T extends { status: string }>(list: T[]): T[] => [...list.filter((r) => r.status !== 'match'), ...list.filter((r) => r.status === 'match')];

/** The check: its verdict, the request's fields, and the results that are not the same. */
export function checkOf(raw: unknown) {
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

export const whyOf = (r: HeldRow): string => (r.reason === 'error'
  ? t('held.why.error', { code: r.error ?? '' })
  : r.label ? labelName(r.label) : t('held.why.held'));

