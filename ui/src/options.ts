// The options the cdr-source plugin accepts: the names of three databases it makes. The plugin
// checks them again; these checks only stop an obviously wrong form early.
export interface OptionsForm { dataDb: string; globalDb: string; dictDb: string }

export type OptionsField = keyof OptionsForm;

const DB_NAME = /^[A-Za-z0-9_]{1,64}$/;

/** A bad field, with the message key to show under it. An empty field is fine: the plugin has a default. */
export function problems(form: OptionsForm): Partial<Record<OptionsField, string>> {
  const out: Partial<Record<OptionsField, string>> = {};
  for (const [k, raw] of Object.entries(form) as Array<[OptionsField, string]>) {
    const value = raw.trim();
    if (value && !DB_NAME.test(value)) out[k] = 'problem.dbName';
  }
  return out;
}

/** Only the options that were filled in, trimmed. An empty option is left out, not sent blank. */
export function toOptions(form: OptionsForm): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(form) as Array<[OptionsField, string]>) {
    const value = raw.trim();
    if (value) out[k] = value;
  }
  return out;
}

export function fromOptions(options: Record<string, string>): OptionsForm {
  return { dataDb: options.dataDb ?? '', globalDb: options.globalDb ?? '', dictDb: options.dictDb ?? '' };
}
