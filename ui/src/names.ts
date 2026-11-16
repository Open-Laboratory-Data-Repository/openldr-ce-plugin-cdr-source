import { has, t } from './i18n';
import { POC_FORMATS, SITES } from './options';

// Plain names for the codes a check run and the plugin give: a run's status, a request's label,
// a finding's severity, the check's verdict and each compare status. A code the page does not
// know is shown as its own text: never hidden, never a crash.

export const CHECK_STATUSES = ['queued', 'running', 'waiting', 'stopping', 'stopped', 'completed', 'failed'] as const;
/** The labels the plugin gives, in the order the page lists them, then `other`, which CE counts past its cap. */
export const LABELS = ['passed', 'unchecked', 'held_rules', 'held_check', 'held_both', 'other'] as const;
export const SEVERITIES = ['error', 'warn', 'info'] as const;
export const VERDICTS = ['passed', 'failed', 'unchecked'] as const;
/** The compare statuses in the check's output form. The other side is `v1` in the data, "Reference" on the page. */
export const CMP_STATUSES = ['match', 'mismatch', 'only_source', 'only_v1'] as const;
/** The request fields the check compares (`src/check_request.rs`, `fields`), then a result's
 *  fields (`src/check_results.rs`, the field list). */
export const FIELD_NAMES = [
  'facility_code', 'facility_name', 'ward', 'panel_code', 'specimen_code', 'taken_at', 'collected_at', 'received_at',
  'priority', 'sex', 'icd10', 'therapy', 'clinical_info',
  'result', 'observation_desc', 'numeric_value', 'coded_value', 'text_value',
] as const;
/** The steps the dates rule compares (`src/audit.rs`, `text_step` and `time_step`). */
export const STEPS = ['specimen', 'received', 'registered', 'analysed', 'authorised'] as const;
/** Keys a finding names where it is that are not request fields (`src/audit.rs`). */
export const DETAIL_KEYS = ['panel_index', 'observation_code'] as const;

/** Every key the page builds from a code. The i18n test checks each is in every language. */
export const BUILT_KEYS: readonly string[] = [
  ...CHECK_STATUSES.map((s) => `check.status.${s}`),
  ...LABELS.map((l) => `label.${l}`),
  ...SEVERITIES.map((s) => `severity.${s}`),
  ...VERDICTS.map((s) => `verdict.${s}`),
  ...CMP_STATUSES.map((s) => `cmp.${s}`),
  ...FIELD_NAMES.map((f) => `field.${f}`),
  ...STEPS.map((s) => `step.${s}`),
  ...DETAIL_KEYS.map((k) => `detail.${k}`),
  ...SITES.map((s) => `check.site.${s}`),
  ...POC_FORMATS.map((p) => `check.poc.${p}`),
];

/** The string for `prefix.code` when there is one, else the code itself. */
const named = (prefix: string, code: string): string => (has(`${prefix}.${code}`) ? t(`${prefix}.${code}`) : code);

export const checkStatusName = (s: string) => named('check.status', s);
export const labelName = (l: string) => named('label', l);
export const severityName = (s: string) => named('severity', s);
export const verdictName = (s: string) => named('verdict', s);
export const cmpName = (s: string) => named('cmp', s);
export const fieldName = (f: string) => named('field', f);
export const stepName = (s: string) => named('step', s);
/** A key in a finding's values: a request field's name, else a detail's name, else the key. */
export const detailKeyName = (k: string) => (has(`field.${k}`) ? t(`field.${k}`) : named('detail', k));

/** The text of an error, in the page language when it is one of the page's own codes. */
export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  return message === 'NO_CHECK_OPS' ? t('check.noOps') : message;
}

/** Label counts in the page's order, then any label the page does not know, by name. */
export function orderedLabels(labels: Record<string, number>): Array<[string, number]> {
  const known = (LABELS as readonly string[]).filter((l) => l in labels);
  const rest = Object.keys(labels).filter((l) => !(LABELS as readonly string[]).includes(l)).sort();
  return [...known, ...rest].map((l) => [l, labels[l]!]);
}
