// The options the cdr-source plugin accepts. The plugin checks them again; these checks only stop
// an obviously wrong form early. The rules copy `src/options.rs` and `src/twin.rs`.

/** What a connector is: a source, whose rows are imported, or the reference they are compared with. */
export type CopyRole = 'source' | 'reference';
/** What a source or reference holds (`src/options.rs`, `check_kind`). */
export type CopyKind = 'lab-system' | 'openldr-v1';

/** What a start call sends. CE accepts option values as text only, so the two OpenLDR v1 switches
 *  go as "true" or "false" (`src/options.rs`, `switch`). */
export type OptionMap = Record<string, string>;

/** A lab-system source names three databases. An OpenLDR v1 source names one, and has two
 *  switches. The reference names one, and the request id prefix. */
export interface OptionsForm {
  role: CopyRole; kind: CopyKind; dataDb: string; globalDb: string; dictDb: string; v1Db: string; requestIdPrefix: string;
  database: string; hasPatients: boolean; hasAst: boolean;
}

/** The text fields. The two switches are `SWITCH_FIELDS`. */
export type OptionsField = 'dataDb' | 'globalDb' | 'dictDb' | 'v1Db' | 'requestIdPrefix' | 'database';
export type SwitchField = 'hasPatients' | 'hasAst';
export const SWITCH_FIELDS: readonly SwitchField[] = ['hasPatients', 'hasAst'];

/** The text fields a role and kind show and send, in the order the form draws them. */
export function fieldsOf(role: CopyRole, kind: CopyKind): OptionsField[] {
  if (role === 'reference') return ['v1Db', 'requestIdPrefix'];
  return kind === 'openldr-v1' ? ['database'] : ['dataDb', 'globalDb', 'dictDb'];
}

/** The switches a role and kind show and send. Only an OpenLDR v1 source has any. */
export const switchesOf = (role: CopyRole, kind: CopyKind): readonly SwitchField[] => (role === 'source' && kind === 'openldr-v1' ? SWITCH_FIELDS : []);

/** The kinds each role offers, in the order the form lists them. A reference is OpenLDR v1 only. */
export const KINDS: Record<CopyRole, readonly CopyKind[]> = { source: ['lab-system', 'openldr-v1'], reference: ['openldr-v1'] };
export const KIND_NAMES: Record<CopyKind, string> = { 'lab-system': 'options.kind.labSystem', 'openldr-v1': 'options.kind.openldrV1' };
const defaultKind = (role: CopyRole): CopyKind => (role === 'reference' ? 'openldr-v1' : 'lab-system');

/** The kind of a stored source or reference. A row made before kinds existed has none: a source
 *  is then a lab system and a reference OpenLDR v1, as the plugin reads it. */
export function kindOf(options: Readonly<Record<string, unknown>>): CopyKind {
  if (options.role === 'reference') return 'openldr-v1';
  return options.kind === 'openldr-v1' ? 'openldr-v1' : 'lab-system';
}

/** Why a choice cannot be made on this site, as a message key, or null when it can.
 *  `reference`: a second reference, or a reference beside an OpenLDR v1 source.
 *  `v1Source`: an OpenLDR v1 source beside a reference. With no reference it can be chosen. */
export interface AddRules { reference: string | null; v1Source: string | null }

type Held = ReadonlyArray<{ options: Readonly<Record<string, unknown>> }>;

export function addRules(existing: Held): AddRules {
  const hasReference = existing.some((c) => c.options.role === 'reference');
  const hasV1Source = existing.some((c) => c.options.role !== 'reference' && kindOf(c.options) === 'openldr-v1');
  return {
    reference: hasReference ? 'options.why.hasReference' : hasV1Source ? 'options.why.v1Source' : null,
    v1Source: hasReference ? 'options.why.referenceExists' : null,
  };
}

/** The message key of the rule a new source or reference would break against this list, or null.
 *  The three rules: at most one reference; no reference while a source is OpenLDR v1; no OpenLDR v1
 *  source while a reference exists. `existing` must be a fresh list without the connector's own row. */
export function ruleFailure(existing: Held, options: Readonly<Record<string, unknown>>): string | null {
  const rules = addRules(existing);
  if (options.role === 'reference') return rules.reference;
  if (kindOf(options) === 'openldr-v1' && existing.some((c) => c.options.role === 'reference')) return 'options.why.referenceExists';
  return null;
}

const DB_NAME = /^[A-Za-z0-9_]{1,64}$/;
/** `reference_options`: letters and digits only, so the plugin can put it in its SQL as typed. */
// Empty is allowed: a site whose v1 stored bare lab numbers reads every v1 request.
const REF_PREFIX = /^[A-Za-z0-9]{0,32}$/;

/** A bad field, with the message key to show under it. An empty name is fine: the plugin has a default. */
export function problems(form: OptionsForm): Partial<Record<OptionsField, string>> {
  const out: Partial<Record<OptionsField, string>> = {};
  for (const k of fieldsOf(form.role, form.kind)) {
    const value = form[k].trim();
    if (k === 'requestIdPrefix') {
      if (!REF_PREFIX.test(value)) out[k] = 'problem.refPrefix';
    } else if (value && !DB_NAME.test(value)) {
      out[k] = 'problem.dbName';
    }
  }
  return out;
}

/** `role`, `kind`, then only the options that were filled in, trimmed. An empty option is left
 *  out, not sent blank. */
export function toOptions(form: OptionsForm): OptionMap {
  const out: OptionMap = { role: form.role, kind: form.kind };
  for (const k of fieldsOf(form.role, form.kind)) {
    const value = form[k].trim();
    if (value) out[k] = value;
  }
  // The switches go as text, after the database name.
  for (const k of switchesOf(form.role, form.kind)) out[k] = form[k] ? 'true' : 'false';
  return out;
}

/** A stored switch is on unless it is false, as the plugin reads it. The host keeps it as text. */
const switchOn = (v: unknown): boolean => v !== false && v !== 'false';
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

export function fromOptions(options: Readonly<Record<string, unknown>>): OptionsForm {
  const role: CopyRole = options.role === 'reference' ? 'reference' : 'source';
  return {
    role, kind: kindOf(options),
    dataDb: text(options.dataDb), globalDb: text(options.globalDb), dictDb: text(options.dictDb),
    v1Db: text(options.v1Db), requestIdPrefix: text(options.requestIdPrefix),
    database: text(options.database), hasPatients: switchOn(options.hasPatients), hasAst: switchOn(options.hasAst),
  };
}

/** The form after a change of role: the kind follows the role. */
export const withRole = (form: OptionsForm, role: CopyRole): OptionsForm => ({ ...form, role, kind: defaultKind(role) });

// The decode options a check run sends, as `parse_decode_options` reads them.

/** The sites the plugin knows (`src/site.rs`, `site`). */
export const SITES = ['tanzania'] as const;
/** How the reference's point-of-care text splits (`src/twin.rs`, `parse_poc_format`). The first is the default. */
export const POC_FORMATS = ['facility_ward', 'district_facility_ward'] as const;

export interface DecodeForm { site: string; labCode: string; labName: string; tz: string; requestIdPrefix: string; pocFormat: string }
export type DecodeField = keyof DecodeForm;

const TZ = /^(Z|[+-]\d\d:\d\d)$/;
const PRINTABLE = /^[\x20-\x7e]{0,32}$/;

/** A check on an OpenLDR v1 source asks for the time zone only: it is not compared, and it has no site profile. */
export function decodeFieldsOf(kind: CopyKind): readonly DecodeField[] {
  return kind === 'openldr-v1' ? ['tz'] : ['site', 'labCode', 'labName', 'tz', 'requestIdPrefix', 'pocFormat'];
}

export function decodeProblems(form: DecodeForm, kind: CopyKind = 'lab-system'): Partial<Record<DecodeField, string>> {
  const out: Partial<Record<DecodeField, string>> = {};
  if (kind === 'openldr-v1') {
    if (!TZ.test(form.tz)) out.tz = 'problem.tz';
    return out;
  }
  if (!(SITES as readonly string[]).includes(form.site)) out.site = 'problem.site';
  const lab = [...form.labCode.trim()].length;
  if (lab < 1 || lab > 64) out.labCode = 'problem.labCode';
  if (!TZ.test(form.tz)) out.tz = 'problem.tz';
  if (!PRINTABLE.test(form.requestIdPrefix)) out.requestIdPrefix = 'problem.decodePrefix';
  if (!(POC_FORMATS as readonly string[]).includes(form.pocFormat)) out.pocFormat = 'problem.pocFormat';
  return out;
}

/** The plugin's names. The prefix and the time zone go as typed: the plugin does not trim them. */
export function toDecodeOptions(form: DecodeForm, kind: CopyKind = 'lab-system'): Record<string, string> {
  if (kind === 'openldr-v1') return { kind, tz: form.tz };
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
