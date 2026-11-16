// The options the cdr-source plugin accepts. The plugin checks them again; these checks only stop
// an obviously wrong form early. The rules copy `src/options.rs` and `src/twin.rs`.

/** What a copy is: the source rows, or the reference rows a check compares them with. */
export type CopyRole = 'source' | 'reference';

/** A source copy names three databases. A reference copy names one, and the request id prefix. */
export interface OptionsForm { role: CopyRole; dataDb: string; globalDb: string; dictDb: string; v1Db: string; requestIdPrefix: string }

export type OptionsField = Exclude<keyof OptionsForm, 'role'>;

/** The fields each kind of copy shows and sends, in the order the form draws them. */
export const ROLE_FIELDS: Record<CopyRole, OptionsField[]> = {
  source: ['dataDb', 'globalDb', 'dictDb'],
  reference: ['v1Db', 'requestIdPrefix'],
};

const DB_NAME = /^[A-Za-z0-9_]{1,64}$/;
/** `reference_options`: letters and digits only, so the plugin can put it in its SQL as typed. */
const REF_PREFIX = /^[A-Za-z0-9]{1,32}$/;

/** A bad field, with the message key to show under it. An empty name is fine: the plugin has a default. */
export function problems(form: OptionsForm): Partial<Record<OptionsField, string>> {
  const out: Partial<Record<OptionsField, string>> = {};
  for (const k of ROLE_FIELDS[form.role]) {
    const value = form[k].trim();
    if (k === 'requestIdPrefix') {
      if (!REF_PREFIX.test(value)) out[k] = 'problem.refPrefix';
    } else if (value && !DB_NAME.test(value)) {
      out[k] = 'problem.dbName';
    }
  }
  return out;
}

/** Only the options that were filled in, trimmed. An empty option is left out, not sent blank.
 *  A reference copy also sends `role`. A source copy sends no role, as before roles existed. */
export function toOptions(form: OptionsForm): Record<string, string> {
  const out: Record<string, string> = form.role === 'reference' ? { role: 'reference' } : {};
  for (const k of ROLE_FIELDS[form.role]) {
    const value = form[k].trim();
    if (value) out[k] = value;
  }
  return out;
}

export function fromOptions(options: Record<string, string>): OptionsForm {
  return {
    role: options.role === 'reference' ? 'reference' : 'source',
    dataDb: options.dataDb ?? '', globalDb: options.globalDb ?? '', dictDb: options.dictDb ?? '',
    v1Db: options.v1Db ?? '', requestIdPrefix: options.requestIdPrefix ?? '',
  };
}

// The decode options a check run sends, as `parse_decode_options` reads them.

/** The sites the plugin knows (`src/site.rs`, `site`). */
export const SITES = ['tanzania'] as const;
/** How the reference's point-of-care text splits (`src/twin.rs`, `parse_poc_format`). The first is the default. */
export const POC_FORMATS = ['facility_ward', 'district_facility_ward'] as const;

export interface DecodeForm { site: string; labCode: string; labName: string; tz: string; requestIdPrefix: string; pocFormat: string }
export type DecodeField = keyof DecodeForm;

const TZ = /^(Z|[+-]\d\d:\d\d)$/;
const PRINTABLE = /^[\x20-\x7e]{0,32}$/;

export function decodeProblems(form: DecodeForm): Partial<Record<DecodeField, string>> {
  const out: Partial<Record<DecodeField, string>> = {};
  if (!(SITES as readonly string[]).includes(form.site)) out.site = 'problem.site';
  const lab = [...form.labCode.trim()].length;
  if (lab < 1 || lab > 64) out.labCode = 'problem.labCode';
  if (!TZ.test(form.tz)) out.tz = 'problem.tz';
  if (!PRINTABLE.test(form.requestIdPrefix)) out.requestIdPrefix = 'problem.decodePrefix';
  if (!(POC_FORMATS as readonly string[]).includes(form.pocFormat)) out.pocFormat = 'problem.pocFormat';
  return out;
}

/** The plugin's names. The prefix and the time zone go as typed: the plugin does not trim them. */
export function toDecodeOptions(form: DecodeForm): Record<string, string> {
  const out: Record<string, string> = { site: form.site, labCode: form.labCode.trim(), tz: form.tz, requestIdPrefix: form.requestIdPrefix, poc_format: form.pocFormat };
  const labName = form.labName.trim();
  if (labName) out.labName = labName;
  return out;
}

export function fromDecodeOptions(options: Record<string, string>): DecodeForm {
  return {
    site: options.site ?? SITES[0],
    labCode: options.labCode ?? '',
    labName: options.labName ?? '',
    tz: options.tz ?? '',
    requestIdPrefix: options.requestIdPrefix ?? '',
    pocFormat: options.poc_format ?? POC_FORMATS[0],
  };
}
