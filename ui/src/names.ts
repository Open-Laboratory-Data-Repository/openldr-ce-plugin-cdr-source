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

/** Every key the page builds from a code. The i18n test checks each is in every language. */
export const BUILT_KEYS: readonly string[] = [
  ...CHECK_STATUSES.map((s) => `check.status.${s}`),
  ...LABELS.map((l) => `label.${l}`),
  ...SEVERITIES.map((s) => `severity.${s}`),
  ...VERDICTS.map((s) => `verdict.${s}`),
  ...CMP_STATUSES.map((s) => `cmp.${s}`),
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

/** Label counts in the page's order, then any label the page does not know, by name. */
export function orderedLabels(labels: Record<string, number>): Array<[string, number]> {
  const known = (LABELS as readonly string[]).filter((l) => l in labels);
  const rest = Object.keys(labels).filter((l) => !(LABELS as readonly string[]).includes(l)).sort();
  return [...known, ...rest].map((l) => [l, labels[l]!]);
}
