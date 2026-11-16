// Generates the golden files in ./fixtures from the toolchain's TypeScript.
//
// The Rust stages in this crate are a port of that TypeScript. tests/golden.rs asserts that the
// Rust output equals these files, so the two cannot drift without a test failing. Each file holds
// the rows CE hands the plugin, the site options and the pinned clock (`input`), and the
// toolchain's value for every stage (`expected`), from tests/stages.mts.
//
// It also writes one file per case of tests/check-cases.mts to ./check-fixtures: the toolchain's
// check of a source request against a made-up OpenLDR v1 twin (tests/check-stages.mts). And it
// writes tests/data/twin-key-golden.json: the toolchain's twin key rule over a list of inputs.
//
// It also writes tests/data/classify-golden.json: the toolchain's organism classifier over the
// toolchain's own list of organism names, plus a few edge cases.
//
// It needs a scratch SQL Server that holds nothing else. It drops and creates the three source
// databases there, inserts made-up rows, reads them back with the plugin's own copy statements,
// and runs the toolchain over the same rows.
//
// It refuses, before it opens any connection, unless CDR_FIXTURE_DB names a port from 14331 to
// 14339 as `Server=host,port` or `Data Source=host,port`. A string with no port, one that
// names the server twice, or one with a separate `Port=` key, is refused. The checks are in fixture-guard.mts, tested by
// `node --test tests/fixture-guard.test.mts`.
// It then refuses, before it drops anything, if any of the three databases already exists without
// the marker table [dbo].[cdr_source_fixture_marker] that it creates in each database it makes.
//
// Run from the toolchain's CLI folder, so tsx resolves:
//
//   cd <cdr-toolchain>/apps/cli
//   CDR_FIXTURE_DB='Server=127.0.0.1,14331;Database=DisalabData;User Id=sa;Password=...;Encrypt=false;TrustServerCertificate=true' \
//     TZ=UTC node --import tsx <cdr-source>/tests/generate-fixtures.mts
//
// With CDR_FIXTURE_V1_DB set to a database name, it also makes that database on the same server:
// a made-up OpenLDR v1 with the real tables' columns, `Requests` and `LabResults`, holding one
// twin for each source request the check cases use (TWIN_CASES below). It is for the twin run of
// the real-data check (tools/real-data-check/README.md), proven on made-up data. It is made the
// same way as the source databases, with the marker table. Without the variable no such database
// is made, and the files written are the same either way.
//
// Every name, number and code below is made up. No real patient data goes into a fixture.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARKER_TABLE, mayDrop, refuseConnection } from './fixture-guard.mts';
import { asPluginRow, fetchRecpt, fill, loadToolchain } from './plugin-rows.mts';
import { FIXTURE_NOW, TANZANIA, loadStageContext, loadStageFunctions, refuseUnlessUtc, stages } from './stages.mts';
import { RESULT_COLUMNS, SOURCE_LABS, TWIN_KEY_INPUTS, checkCases } from './check-cases.mts';
import { checkStages, twinKey } from './check-stages.mts';

const CONNECTION = process.env.CDR_FIXTURE_DB ?? '';
const refused = refuseConnection(CONNECTION);
if (refused !== null) {
  console.error(refused);
  process.exit(2);
}
const V1_DB = process.env.CDR_FIXTURE_V1_DB ?? null;
if (V1_DB !== null && (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(V1_DB) || ['disalabdata', 'disaglobal', 'disalabdict', 'master', 'model', 'msdb', 'tempdb'].includes(V1_DB.toLowerCase()))) {
  console.error('refused: CDR_FIXTURE_V1_DB must be a plain database name other than the source ones');
  process.exit(2);
}
refuseUnlessUtc();

const tc = await loadToolchain();
const { getPool } = tc;

const TOOLCHAIN_DIR = '/home/fredrick/Projects/Repositories/cdr-toolchain';
const MASTER = CONNECTION.replace(/Database=[^;]*/i, 'Database=master');

const here = dirname(fileURLToPath(import.meta.url));
const crate = dirname(here);
const outDir = join(here, 'fixtures');
const dataDir = join(here, 'data');
const checkDir = join(here, 'check-fixtures');

// ---- bytes ----

type Bytes = number[];
const ascii = (s: string): Bytes => Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const pad = (s: string, n: number): Bytes => ascii(s.padEnd(n, ' ').slice(0, n));
/** A zero-filled record with each piece placed at its offset. */
function rec(len: number, parts: [number, Bytes][]): Buffer {
  const b = Buffer.alloc(len);
  for (const [at, bytes] of parts) bytes.forEach((v, i) => (b[at + i] = v));
  return b;
}
const f32 = (x: number): Bytes => Array.from(new Uint8Array(new Float32Array([x]).buffer));
/** Day, month, then the year as a little-endian 16-bit number. */
const longDate = (y: number, m: number, d: number): Bytes => [d, m, y & 0xff, y >> 8];
/** Minute, then hour. */
const longTime = (h: number, mi: number): Bytes => [mi, h];
/** MS-DOS packed time then date, both little-endian. */
function dosDateTime(y: number, m: number, d: number, h: number, mi: number, s: number): Bytes {
  const t = (h << 11) | (mi << 5) | (s >> 1);
  const dt = ((y - 1980) << 9) | (m << 5) | d;
  return [t & 0xff, t >> 8, dt & 0xff, dt >> 8];
}

// ---- records ----

interface Reg {
  inner?: string; unique?: string; reference?: string; receivedBy?: string; modifiedBy?: string;
  specimen?: string; notes?: string; priority?: string; panels?: string[]; diagnosis?: string;
  therapy?: string; name?: string; nid?: string; years?: number; days?: number; hours?: number;
  sex?: string; location?: string; folder?: string; ward?: string; paidBy?: string;
  doctorCode?: string; doctor?: string; condition?: string; receipt?: string;
  registered?: Bytes; registeredTime?: Bytes; receivedInLab?: Bytes; receivedInLabTime?: Bytes;
  collected?: Bytes; collectedTime?: Bytes; taken?: Bytes;
  /** More bytes placed at their offsets, after every field above. */
  extra?: [number, Bytes][];
}

/** A 670-byte registration record. */
function regRecord(r: Reg): Buffer {
  const p: [number, Bytes][] = [];
  const text = (at: number, v: string | undefined) => v !== undefined && p.push([at, ascii(v)]);
  const raw = (at: number, v: Bytes | undefined) => v !== undefined && p.push([at, v]);
  text(12, r.inner); text(32, r.unique); text(66, r.reference); text(135, r.receivedBy);
  text(139, r.modifiedBy); text(148, r.specimen); text(174, r.notes); text(186, r.priority);
  (r.panels ?? []).forEach((code, i) => p.push([187 + i * 7, pad(code, 5)]));
  text(334, r.diagnosis); text(340, r.therapy); text(348, r.name); text(393, r.nid);
  raw(414, r.years !== undefined ? [r.years] : undefined);
  raw(416, r.days !== undefined ? [r.days] : undefined);
  raw(418, r.hours !== undefined ? [r.hours] : undefined);
  text(420, r.sex); text(421, r.location); text(427, r.folder); text(442, r.ward);
  text(482, r.paidBy); text(507, r.doctorCode); text(513, r.doctor); text(548, r.condition);
  text(653, r.receipt);
  raw(126, r.registered); raw(132, r.registeredTime);
  raw(666, r.receivedInLab); raw(154, r.receivedInLabTime);
  raw(159, r.collected); raw(163, r.collectedTime);
  raw(615, r.taken);
  p.push(...(r.extra ?? []));
  return rec(670, p);
}

/** One 12-byte result slot: five code bytes, type, entered flag, five result bytes. */
interface Slot { code: Bytes | string; type: number; entered: boolean; result: Bytes | string }
function slotBytes(s: Slot): Bytes {
  const code = typeof s.code === 'string' ? pad(s.code, 5) : s.code;
  const result = typeof s.result === 'string' ? ascii(s.result) : s.result;
  const r5 = [...result, 0, 0, 0, 0, 0].slice(0, 5);
  return [...code, s.type, s.entered ? 1 : 0, ...r5];
}
/**
 * A test record: 80 header bytes, the slots, NUL to 680 bytes. The header holds made-up
 * initials at 77 unless `header` is given, which then replaces them.
 */
function testRecord(slots: (Slot | null)[], header?: [number, Bytes][]): Buffer {
  const payload: Bytes = [];
  for (const s of slots) payload.push(...(s === null ? new Array(12).fill(0) : slotBytes(s)));
  return rec(680, [[0, [7, 0, 1]], ...(header ?? [[77, ascii('ZZT')]] as [number, Bytes][]), [80, payload]]);
}
/** A header date and time: day, month, the year as a little-endian 16-bit number, minute, hour. */
const longDateTime = (y: number, m: number, d: number, h: number, mi: number): Bytes => [...longDate(y, m, d), mi, h];
/** A 96-byte text record. The value starts at 16. */
const textRecord = (value: Bytes | string): Buffer =>
  rec(96, [[0, ascii('ZZPRE')], [15, ascii('R')], [16, typeof value === 'string' ? ascii(value) : value]]);
/** A 66-byte audit record: code at 19, user at 24, data at 36. */
const auditRecord = (code: string, user: string, data: string): Buffer =>
  rec(66, [[19, ascii(code)], [24, ascii(user)], [36, ascii(data)]]);
/**
 * A 2017-byte parameter record. Units default to made-up ones. The reporting limits are 4-byte
 * floats at 103 (high) and 107 (low), the Tanzania offsets.
 */
function parmRecord(code: string, description: string, context: number, o: { units?: string; high?: number; low?: number } = {}): Buffer {
  const parts: [number, Bytes][] = [
    [4, pad(code, 7)], [12, ascii(description)], [43, ascii(code)], [121, [context]],
    [126, ascii(o.units ?? 'zzunits')], [214, ascii('0 - 1 made up')],
  ];
  if (o.high !== undefined) parts.push([103, f32(o.high)]);
  if (o.low !== undefined) parts.push([107, f32(o.low)]);
  return rec(2017, parts);
}
/** A ward record with the description as a length byte at 14 and the text after it. */
const wardRecord = (description: string): Buffer =>
  rec(15 + description.length + 4, [[14, [description.length]], [15, ascii(description)]]);

// ---- SQL ----

type Cell = string | number | null | Buffer | Date | { dt: string };
const dt = (s: string) => ({ dt: s });
function lit(v: Cell): string {
  if (v === null) return 'NULL';
  // A v1 row's datetime: a Date whose UTC fields hold the wall clock.
  if (v instanceof Date) return `'${v.toISOString().slice(0, -1)}'`;
  if (typeof v === 'number') return String(v);
  if (Buffer.isBuffer(v)) return v.length === 0 ? '0x' : `0x${v.toString('hex').toUpperCase()}`;
  if (typeof v === 'object') return `'${v.dt}'`;
  return `'${v.replace(/'/g, "''")}'`;
}
function insert(db: string, table: string, row: Record<string, Cell>): string {
  const cols = Object.keys(row);
  return `INSERT INTO [${db}].[dbo].[${table}] (${cols.map((c) => `[${c}]`).join(', ')}) VALUES (${cols.map((c) => lit(row[c]!)).join(', ')})`;
}

// The source tables, as read from a restored source database (column names, order, types).
const TABLES: Record<string, string[]> = {
  DisalabData: [
    "CREATE TABLE [dbo].[REGDAT4] ([LabNo] varchar(10) NOT NULL, [Reg_Status] varchar(30), [UniqueID] varchar(20), [Original_Labno] varchar(50), [Name] varchar(50), [IDNumber] varchar(50), [PatientType] varchar(10), [IDPresented] varchar(10), [RefNo] varchar(50), [TrialCode] varchar(10), [Received_Date_Time] datetime, [Rcvd_In_Lab_Date_Time] datetime, [Printed_Date_Time] datetime, [Registered_By] varchar(10), [Checked_By] varchar(10), [Checked_Date_Time] datetime, [Specimen] varchar(10), [Taken_Date_Time] datetime, [Note] varchar(10), [Infectious] varchar(10), [Priority] varchar(10), [SpecCondition] varchar(10), [Diag_Clin] varchar(10), [Therapy] varchar(10), [Birth_Date] datetime, [Age_Years] int, [Age_Months] int, [Age_Days] int, [Age_in_days] int, [Sex] varchar(10), [Location] varchar(10), [Patient_ID] varchar(50), [Ward] varchar(10), [Admission_Date] datetime, [VisitNo] int, [RefDrCode] varchar(10), [RefDr] varchar(50), [SpecialInterest] varchar(10), [Phlebotomist] varchar(10), [AuthNo] varchar(20), [REGDAT4_STATUS] image, [RegType] tinyint)",
    'CREATE UNIQUE CLUSTERED INDEX [REGDAT4_IDX0] ON [dbo].[REGDAT4] ([LabNo])',
    'CREATE TABLE [dbo].[TESTDATA] ([DATESTAMP] datetime, [LABNO] varchar(10) NOT NULL, [TESTCODE] char(5) NOT NULL, [TESTINDEX] decimal(5,0) NOT NULL, [TESTEDDATE] datetime, [REVIEWEDDATE] datetime, [WORKSHEETCODE] char(5), [WORKSHEETNO] decimal(18,0), [WORKAREA] char(5), [WORKGROUP] char(1), [INSTRUMENT] char(5), [TESTERINIT] char(3), [REVIEWINIT] char(3), [TESTINGLABPREFIX] char(3), [TESTDATA_STATUS] image)',
    'CREATE UNIQUE CLUSTERED INDEX [TESTDATA_IDX0] ON [dbo].[TESTDATA] ([LABNO], [TESTCODE], [TESTINDEX])',
    'CREATE TABLE [dbo].[TXT1DATA] ([DATESTAMP] datetime, [LABNO] varchar(10) NOT NULL, [TESTCODE] char(5) NOT NULL, [TESTINDEX] decimal(5,0) NOT NULL, [FRAMEREF] decimal(5,0) NOT NULL, [TXT1DATA_STATUS] image)',
    'CREATE UNIQUE CLUSTERED INDEX [TXT1DATA_IDX0] ON [dbo].[TXT1DATA] ([LABNO], [TESTCODE], [TESTINDEX], [FRAMEREF])',
    'CREATE TABLE [dbo].[AUDTDATA] ([DATESTAMP] datetime, [LABNO] varchar(10) NOT NULL, [AUDDateTime] datetime NOT NULL, [OCCURS] decimal(5,0) NOT NULL, [WS] decimal(5,0) NOT NULL, [AUDTDATA_STATUS] image)',
    'CREATE UNIQUE CLUSTERED INDEX [AUDTDATA_1_IDX0] ON [dbo].[AUDTDATA] ([LABNO], [AUDDateTime], [OCCURS], [WS])',
    'CREATE TABLE [dbo].[RDOBIDX4] ([DOBDATE] datetime NOT NULL, [LABNO] varchar(10) NOT NULL)',
    'CREATE UNIQUE CLUSTERED INDEX [RDOBIDX4_IDX0] ON [dbo].[RDOBIDX4] ([DOBDATE], [LABNO])',
    'CREATE TABLE [dbo].[RTKNIDX5] ([TAKENDATE] datetime NOT NULL, [INVOICENO] char(12) NOT NULL)',
    'CREATE UNIQUE CLUSTERED INDEX [RTKNIDX5_IDX0] ON [dbo].[RTKNIDX5] ([TAKENDATE], [INVOICENO])',
  ],
  DisaGlobal: [
    'CREATE TABLE [dbo].[PARMDICT] ([DATESTAMP] datetime, [CODE] char(5), [DESCRIPTION] varchar(41), [ABBREV] varchar(21), [ACTIVE] char(1), [PARMDICT_STATUS] image)',
    'CREATE TABLE [dbo].[TESTDICT] ([DATESTAMP] datetime, [CODE] char(5), [DESCRIPTION] varchar(41), [ABBREV] varchar(21), [SECTION] char(5), [TESTDICT_STATUS] image)',
    'CREATE TABLE [dbo].[COMMDICT] ([DATESTAMP] datetime, [CONTEXT] int, [CODE] varchar(10), [DESCRIPTION] varchar(41), [ACTIVE] char(1), [COMMDICT_STATUS] image)',
    'CREATE TABLE [dbo].[LOCNDIC4] ([DATESTAMP] datetime, [CODE] char(5), [DESCRIPTION] varchar(41), [ABBREV] varchar(21), [TELEPHONE] varchar(31), [NAME] varchar(41), [POSTAL_ADDRESS1] varchar(41), [POSTAL_ADDRESS2] varchar(41), [POSTAL_ADDRESS3] varchar(41), [POSTAL_ADDRESS4] varchar(41), [POST_CODE] decimal(5,0), [ORGANISATION] char(1), [ACTIVE] char(1), [District] int, [FacilityType] int, [FacilityArrangement] int, [LOCNDIC4_STATUS] image)',
    'CREATE TABLE [dbo].[WARDDICT] ([DATESTAMP] datetime, [CODE1] char(5), [CODE2] char(5), [DESCRIPTION] varchar(41), [ABBREV] varchar(21), [WARDDICT_STATUS] image)',
  ],
  DisalabDict: [
    'CREATE TABLE [dbo].[USERDIC6] ([DATESTAMP] datetime, [CODE] char(5), [LOGIN] varchar(21), [DESCRIPTION] varchar(41), [USERDIC6_STATUS] image)',
  ],
};

// ---- made-up dictionaries, shared by every case ----

// The toolchain throws on a dictionary row whose status column is null, so every row has one.
const DS = dt('2018-01-02T03:04:05');
const dictionaryRows: [string, string, Record<string, Cell>][] = [];
const g = (table: string, row: Record<string, Cell>) => dictionaryRows.push(['DisaGlobal', table, row]);

for (const [code, description, context] of [
  ['FXN01', 'Made up count', 0],
  ['FXN02', 'Made up ratio', 0],
  ['FXC01', 'Made up coded', 50],
  ['FXC10', 'Made up coded ten', 10],
  ['FXT01', 'Made up text', 0],
  ['FXD01', 'Made up date', 0],
  ['FXZ01', 'Made up zero', 0],
] as [string, string, number][]) {
  g('PARMDICT', { DATESTAMP: DS, CODE: code, DESCRIPTION: 'ZZ COLUMN NOT USED', ABBREV: code, ACTIVE: 'Y', PARMDICT_STATUS: parmRecord(code, description, context) });
}
// Stored in lower case, four characters, so char(5) pads it. The result slot says FXLC.
g('PARMDICT', { DATESTAMP: DS, CODE: 'fxlc', DESCRIPTION: null, ABBREV: null, ACTIVE: 'Y', PARMDICT_STATUS: parmRecord('fxlc', 'Made up lower case', 51) });

g('COMMDICT', { DATESTAMP: DS, CONTEXT: 50, CODE: 'POS', DESCRIPTION: 'Made up positive', ACTIVE: 'Y', COMMDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });
g('COMMDICT', { DATESTAMP: DS, CONTEXT: 50, CODE: 'BLANK', DESCRIPTION: '  ', ACTIVE: 'Y', COMMDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });
g('COMMDICT', { DATESTAMP: DS, CONTEXT: 10, CODE: 'POS', DESCRIPTION: 'Made up ten positive', ACTIVE: 'Y', COMMDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });
g('COMMDICT', { DATESTAMP: DS, CONTEXT: 51, CODE: ' neg  ', DESCRIPTION: 'Made up negative', ACTIVE: 'Y', COMMDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });

g('LOCNDIC4', { DATESTAMP: DS, CODE: 'FX001', DESCRIPTION: 'Fake clinic one', ABBREV: 'FC1', TELEPHONE: null, NAME: null, POSTAL_ADDRESS1: '1 Fake Street', POSTAL_ADDRESS2: 'Box 0', POSTAL_ADDRESS3: 'Fake district', POSTAL_ADDRESS4: 'Fake region', POST_CODE: 0, ORGANISATION: null, ACTIVE: 'Y', District: 1, FacilityType: 2, FacilityArrangement: 3, LOCNDIC4_STATUS: rec(64, [[0, ascii('ZZ')]]) });
g('LOCNDIC4', { DATESTAMP: DS, CODE: 'FX03', DESCRIPTION: 'Fake clinic three', ABBREV: null, TELEPHONE: null, NAME: null, POSTAL_ADDRESS1: null, POSTAL_ADDRESS2: null, POSTAL_ADDRESS3: 'Fake district three', POSTAL_ADDRESS4: null, POST_CODE: null, ORGANISATION: null, ACTIVE: 'Y', District: null, FacilityType: null, FacilityArrangement: null, LOCNDIC4_STATUS: rec(64, [[0, ascii('ZZ')]]) });

g('WARDDICT', { DATESTAMP: DS, CODE1: 'FX001', CODE2: 'FW02', DESCRIPTION: 'Fake ward two direct', ABBREV: null, WARDDICT_STATUS: rec(20, []) });
g('WARDDICT', { DATESTAMP: DS, CODE1: '@@@@@', CODE2: 'FW02', DESCRIPTION: 'Fake ward two any', ABBREV: null, WARDDICT_STATUS: rec(20, []) });
g('WARDDICT', { DATESTAMP: DS, CODE1: '@@@@@', CODE2: 'FW01', DESCRIPTION: 'Fake ward one any', ABBREV: null, WARDDICT_STATUS: rec(20, []) });
g('WARDDICT', { DATESTAMP: DS, CODE1: 'fx03', CODE2: 'FW3', DESCRIPTION: null, ABBREV: null, WARDDICT_STATUS: wardRecord('Fake ward three blob') });

g('TESTDICT', { DATESTAMP: DS, CODE: 'FXP01', DESCRIPTION: 'Fake panel one', ABBREV: 'FP1', SECTION: 'FXS', TESTDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });
dictionaryRows.push(['DisalabDict', 'USERDIC6', { DATESTAMP: DS, CODE: 'ZZA', LOGIN: 'zzuser', DESCRIPTION: 'Fake user', USERDIC6_STATUS: rec(64, [[0, ascii('ZZ')]]) }]);

// Rows the later stages read through the toolchain's code book. A parameter's context byte says
// what it is: 79 an antibiotic, 60 a TB antibiotic, 50 the organism parameter (code ORGS), 77 a
// questionnaire item. Comment rows in context 50 are organisms and in context 97 specimens.
for (const [code, description, context, o] of [
  ['ORGS', 'Made up organism', 50, {}],
  ['FXAB1', 'Made up antibiotic disk', 79, { units: 'mm' }],
  ['FXAB2', 'Made up antibiotic dilution', 79, { units: 'mg/L' }],
  ['FXTB1', 'Made up tb drug', 60, {}],
  ['FXQ01', 'Made up question', 77, {}],
  ['FXLM1', 'Made up limited high', 0, { units: 'copies/mL', high: 99.9, low: 0.14 }],
  ['FXLM2', 'Made up limited low', 0, { units: 'copies/mL', high: 99.9, low: 0.14 }],
  ['FXUN1', 'Made up concentration', 0, { units: 'g/L' }],
  ['FXWBC', 'Made up leucocytes', 0, {}],
  ['FXINV', 'Made up coded check', 52, {}],
  ['RJREA', 'Made up rejection reason', 53, {}],
  ['RJREM', 'Made up rejection memo', 0, {}],
] as [string, string, number, { units?: string; high?: number; low?: number }][]) {
  g('PARMDICT', { DATESTAMP: DS, CODE: code, DESCRIPTION: 'ZZ COLUMN NOT USED', ABBREV: code, ACTIVE: 'Y', PARMDICT_STATUS: parmRecord(code, description, context, o) });
}
for (const [context, code, description] of [
  [50, 'FXECO', 'Made up rod bacterium'],
  [50, 'NBG', 'No bacterial growth'],
  [79, 'S', 'Susceptible'],
  [79, 'R', 'Resistant'],
  [60, 'S', 'Susceptible'],
  [52, 'INV', 'Invalid'],
  [53, 'FXRJ', 'Made up unsuitable sample'],
  [97, 'FXSBL', 'Made up blood sample'],
  [97, 'FXSUR', 'Made up urine sample'],
  [97, 'FXSVG', 'Made up container'],
] as [number, string, string][]) {
  g('COMMDICT', { DATESTAMP: DS, CONTEXT: context, CODE: code, DESCRIPTION: description, ACTIVE: 'Y', COMMDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });
}
// A panel's kind of specimen comes from words in its description: "blood", "urine".
for (const [code, description, section] of [
  ['FXPBL', 'Made up blood culture', 'M'],
  ['FXPUR', 'Made up urine culture', 'M'],
  ['FXPMI', 'Made up microscopy', 'M'],
  ['FXPVL', 'Made up viral load', 'V'],
  ['ARTID', 'Made up treatment form', 'L'],
  ['FXPCS', 'Made up upper case panel', 'C'],
  ['fxpcs', 'Made up lower case panel', 'H'],
  ['FX-P1', 'Made up hyphen panel', 'S'],
] as [string, string, string][]) {
  g('TESTDICT', { DATESTAMP: DS, CODE: code, DESCRIPTION: description, ABBREV: code, SECTION: section, TESTDICT_STATUS: rec(64, [[0, ascii('ZZ')]]) });
}
for (const [code, description] of [['ZQR', 'Made up reviewer'], ['ZQT', 'Made up tester']]) {
  dictionaryRows.push(['DisalabDict', 'USERDIC6', { DATESTAMP: DS, CODE: code, LOGIN: 'zzlogin', DESCRIPTION: description, USERDIC6_STATUS: rec(64, [[0, ascii('ZZ')]]) }]);
}

// ---- made-up requests ----

interface Case {
  name: string;
  lab: string;
  reg: Reg;
  tests?: { code: string; index: number; datestamp?: string | null; header?: [number, Bytes][]; slots: (Slot | null)[] }[];
  texts?: { code: string; index: number; frame: number; value: Bytes | string }[];
  audit?: { at: string; occurs: number; ws: number; datestamp: string | null; code: string; user: string; data: string }[];
  births?: string[];
  taken?: string[];
}

/** A registration with the usual fields filled, so a case only states what it changes. */
const base = (over: Reg): Reg => ({
  inner: 'ZZIN000001', unique: 'ZZU000001', reference: 'ZZREF0001', receivedBy: 'ZZA', modifiedBy: 'ZZB',
  specimen: 'FXS01', notes: 'ZZNOT', priority: 'R', panels: ['FXP01'], diagnosis: 'ZZDIA', therapy: 'ZZTH',
  name: 'TESTCASE,,ALPHA', nid: 'NIDFAKE001', sex: 'F', location: 'FX001', folder: 'FOLD0001', ward: 'FW02',
  paidBy: 'ZZ PAYER', doctorCode: 'ZD01', doctor: 'DR TESTCASE', condition: 'FXC1', receipt: 'ZZRCPT00001',
  registered: longDate(2019, 3, 5), registeredTime: longTime(8, 15),
  receivedInLab: longDate(2019, 3, 5), receivedInLabTime: longTime(9, 20),
  collected: longDate(2019, 3, 4), collectedTime: longTime(7, 5),
  taken: dosDateTime(2019, 3, 4, 7, 0, 10),
  ...over,
});
const num = (code: string, x: number, type = 1): Slot => ({ code, type, entered: true, result: f32(x) });
const coded = (code: string, value: string): Slot => ({ code, type: 3, entered: true, result: value });
const text = (code: string, value: Bytes | string): Slot => ({ code, type: 5, entered: true, result: value });
const RUN = '2019-03-06T10:11:12';

const cases: Case[] = [
  {
    name: 'plain-numeric', lab: 'ZZFIX00001', reg: base({}),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      num('FXN01', 12.5),
      { code: 'FXN02', type: 2, entered: true, result: [0, 0, 0xc0, 0x7f, 0] }, // NaN
      num('FXUNK', 3), // no parameter row: no description
    ] }],
    taken: ['2019-01-01T00:00:00'], // the registration's own taken time wins
  },
  {
    name: 'coded-comment', lab: 'ZZFIX00002', reg: base({ name: 'TESTCASE,,BRAVO' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      { code: 'FXC01', type: 3, entered: true, result: 'POS' },
      { code: 'FXC01', type: 3, entered: true, result: 'BLANK' }, // description is blank: not applied
      { code: 'FXC01', type: 3, entered: true, result: 'ZZZ' }, // no comment row
    ] }],
  },
  {
    name: 'coded-context-ten', lab: 'ZZFIX00003', reg: base({ name: 'TESTCASE,,CHARLIE' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      { code: 'FXC10', type: 3, entered: true, result: 'POS' },
    ] }],
  },
  {
    name: 'text-replaces-text', lab: 'ZZFIX00004', reg: base({ name: 'TESTCASE,,DELTA' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      { code: 'FXT01', type: 5, entered: true, result: 'ab' },
      { code: 'FXC01', type: 3, entered: true, result: 'POS' }, // its text row is blank: the comment applies
    ] }],
    texts: [
      { code: 'FXP01', index: 1, frame: 2, value: [...ascii('Made up long text'), 0xba, ...ascii('after')] },
      { code: 'FXP01', index: 1, frame: 3, value: '' },
      { code: 'FXP01', index: 1, frame: 4, value: 'No slot here' },
    ],
  },
  {
    name: 'text-replaces-numeric', lab: 'ZZFIX00005', reg: base({ name: 'TESTCASE,,ECHO' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      num('FXN01', 7),
      { code: 'FXN01', type: 1, entered: false, result: [0, 0, 0, 0, 0] },
    ] }],
    texts: [
      { code: 'FXP01', index: 1, frame: 2, value: '4.25 made up units' },
      { code: 'FXP01', index: 1, frame: 3, value: '   ' },
    ],
  },
  {
    name: 'date-result', lab: 'ZZFIX00006', reg: base({ name: 'TESTCASE,,FOXTROT' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      { code: 'FXD01', type: 7, entered: true, result: [10, 12, 0xe3, 0x07, 0] }, // day 10 is a line feed
      { code: 'FXD01', type: 7, entered: true, result: [13, 9, 0xe4, 0x07, 0] }, // CR and tab
      { code: 'FXD01', type: 7, entered: false, result: [0, 0, 0, 0, 0] },
    ] }],
  },
  {
    name: 'numeric-zero-entered', lab: 'ZZFIX00007', reg: base({ name: 'TESTCASE,,GOLF' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      { code: 'FXZ01', type: 1, entered: true, result: [0, 0, 0, 0, 0] },
      { code: 'FXZ01', type: 2, entered: false, result: [0, 0, 0, 0, 0] },
    ] }],
  },
  {
    name: 'no-test-rows', lab: 'ZZFIX00008', reg: base({ name: 'TESTCASE,,HOTEL', panels: ['FXP01', 'FXP02'], location: '', ward: '' }),
  },
  {
    name: 'two-runs', lab: 'ZZFIX00009', reg: base({ name: 'TESTCASE,,INDIA' }),
    tests: [
      { code: 'FXP01', index: 1, datestamp: null, slots: [{ code: 'FXT01', type: 5, entered: true, result: 'run1' }] },
      { code: 'FXP01', index: 2, datestamp: '2019-03-07T10:11:12', slots: [{ code: 'FXT01', type: 5, entered: true, result: 'run2' }] },
    ],
    texts: [{ code: 'FXP01', index: 2, frame: 2, value: 'Second run made up text' }],
  },
  {
    name: 'audit-corrected-name', lab: 'ZZFIX00010', reg: base({ name: 'TESTCASE,,BEFORE' }),
    audit: [
      { at: '2019-03-04T08:00:00', occurs: 1, ws: 1, datestamp: null, code: 'WS203', user: 'ZZA', data: 'NULLCASE,,NOTME' },
      { at: '2019-03-05T08:00:00', occurs: 1, ws: 1, datestamp: '2019-03-05T08:00:00', code: 'WS203', user: 'ZZA', data: 'OLDCASE,,FIRST' },
      { at: '2019-03-06T09:00:00', occurs: 1, ws: 1, datestamp: '2019-03-06T09:00:00', code: 'WS203', user: 'ZZA', data: 'TESTCASE,MID,CORRECTED' },
      { at: '2019-03-07T10:00:00', occurs: 1, ws: 1, datestamp: '2019-03-07T10:00:00', code: 'WS100', user: 'ZZB', data: 'OTHERCASE,,NOPE' },
      { at: '2019-03-08T11:00:00', occurs: 1, ws: 1, datestamp: '2019-03-08T11:00:00', code: 'WS203', user: 'ZZB', data: '' },
    ],
  },
  {
    name: 'audit-same-time', lab: 'ZZFIX00011', reg: base({ name: 'TESTCASE,,BEFORE' }),
    audit: [
      { at: '2019-04-01T11:00:00', occurs: 1, ws: 1, datestamp: '2019-04-01T09:00:00', code: 'WS203', user: 'ZZA', data: 'OLDERCASE,,ZERO' },
      { at: '2019-04-01T12:00:00', occurs: 1, ws: 1, datestamp: '2019-04-01T12:00:00', code: 'WS203', user: 'ZZA', data: 'TIEFIRST,,ONE' },
      { at: '2019-04-01T12:00:00', occurs: 2, ws: 1, datestamp: '2019-04-01T12:00:00', code: 'WS203', user: 'ZZA', data: 'TIESECOND,,TWO' },
      { at: '2019-04-01T12:30:00', occurs: 1, ws: 1, datestamp: '2019-04-01T12:00:00', code: 'WS203', user: 'ZZA', data: 'TIETHIRD' },
    ],
  },
  {
    name: 'birth-row', lab: 'ZZFIX00012', reg: base({ name: 'TESTCASE,,JULIET', years: 30 }),
    births: ['1991-01-01T00:00:00', '1990-05-06T00:00:00'],
  },
  {
    name: 'taken-from-index', lab: 'ZZFIX00013', reg: base({ name: 'TESTCASE,,KILO', taken: [0, 0, 0, 0] }),
    taken: ['2019-03-09T00:00:00', '2019-03-04T00:00:00'],
  },
  {
    name: 'ward-any-facility', lab: 'ZZFIX00014', reg: base({ name: 'TESTCASE,,LIMA', ward: 'FW01' }),
  },
  {
    name: 'codes-case-and-padding', lab: 'ZZFIX00015', reg: base({ name: 'TESTCASE,,MIKE', location: 'fx03', ward: 'fw3', panels: ['fxp03'] }),
    tests: [{ code: 'fxp03', index: 1, datestamp: '2019-03-06T10:11:12', slots: [
      { code: 'FXLC', type: 3, entered: true, result: 'NEG' },
      { code: 'fxt01', type: 5, entered: true, result: 'cd' },
    ] }],
    // The text row's test code is upper case. SQL Server calls it equal to the test row's.
    texts: [{ code: 'FXP03', index: 1, frame: 3, value: 'Made up upper text' }],
  },
  {
    name: 'dates-day-ten-minute-32', lab: 'ZZFIX00016',
    reg: base({
      name: 'TESTCASE,,NOVEMBER',
      registered: longDate(2019, 3, 10), registeredTime: longTime(8, 32),
      receivedInLab: longDate(2019, 9, 13), receivedInLabTime: longTime(13, 9),
      collected: longDate(2019, 10, 12), collectedTime: longTime(10, 11),
      taken: dosDateTime(2019, 10, 12, 9, 32, 20),
      years: 2, days: 10, hours: 12,
    }),
  },
  {
    name: 'registration-text-rows', lab: 'ZZFIX00017', reg: base({ name: 'TESTCASE,,OSCAR' }),
    texts: [
      { code: '.....', index: 0, frame: 1, value: 'Made up specimen info' },
      { code: '.....', index: 0, frame: 11, value: 'Z99.9' },
      { code: '.....', index: 0, frame: 12, value: 'Made up diagnosis text' },
      { code: '.....', index: 0, frame: 21, value: 'Made up therapy text' },
      { code: '.....', index: 0, frame: 31, value: 'Made up notes text' },
      { code: '.....', index: 0, frame: 46, value: '  1 Fake Road  ' },
      { code: '.....', index: 0, frame: 47, value: 'Fake Town' },
      { code: '.....', index: 0, frame: 48, value: 'Fake Area 48' },
      { code: '.....', index: 0, frame: 49, value: 'Fake Area 49' },
      { code: '.....', index: 0, frame: 52, value: 'a|b| 000 111 |c|000 222' },
      { code: '.....', index: 0, frame: 53, value: 'a|b|000 333| zz@example.invalid ' },
      { code: '.....', index: 0, frame: 61, value: '000 444 | ' },
      { code: '.....', index: 0, frame: 63, value: 'ZZCOL|ZZTAK|ZZREC' },
      // Not "....." but frame 63 still counts, and it comes later, so it wins.
      { code: 'FXP01', index: 1, frame: 63, value: ' ZZC2 | ZZT2 ' },
      // Not "....." and frame 46: ignored.
      { code: 'FXP01', index: 1, frame: 46, value: 'Ignored road' },
    ],
  },
  {
    name: 'location-not-found', lab: 'ZZFIX00018', reg: base({ name: 'TESTCASEONLY', location: 'FX999', ward: 'FW09', receivedBy: '' }),
  },
  {
    name: 'organism-two-antibiotics', lab: 'ZZFIX00019', reg: base({ name: 'TESTCASE,,PAPA', specimen: 'FXSBL', panels: ['FXPBL'] }),
    tests: [{ code: 'FXPBL', index: 1, datestamp: RUN, slots: [
      coded('ORGS', 'FXECO'),
      coded('FXAB1', 'S'), // units mm
      coded('FXAB2', 'R'), // units mg/L
    ] }],
  },
  {
    name: 'organism-no-growth', lab: 'ZZFIX00020', reg: base({ name: 'TESTCASE,,QUEBEC', specimen: 'FXSBL', panels: ['FXPBL'] }),
    tests: [{ code: 'FXPBL', index: 1, datestamp: RUN, slots: [coded('ORGS', 'NBG')] }],
  },
  {
    name: 'result-above-and-below-limits', lab: 'ZZFIX00021', reg: base({ name: 'TESTCASE,,ROMEO' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [
      num('FXLM1', 150), // high limit 99.9
      num('FXLM2', 0.1), // low limit 0.14
    ] }],
  },
  {
    name: 'documentation-panel-beside-real-panel', lab: 'ZZFIX00022', reg: base({ name: 'TESTCASE,,SIERRA', specimen: 'FXSBL', panels: ['ARTID', 'FXP01'] }),
    tests: [
      { code: 'ARTID', index: 1, datestamp: RUN, slots: [text('FXT01', 'yes')] },
      { code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 4), text('FXQ01', 'no')] },
    ],
  },
  {
    name: 'rejected-request', lab: 'ZZFIX00023', reg: base({ name: 'TESTCASE,,TANGO' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [coded('RJREA', 'FXRJ'), text('RJREM', 'memo')] }],
  },
  {
    name: 'panel-ordered-twice-two-runs', lab: 'ZZFIX00024', reg: base({ name: 'TESTCASE,,UNIFORM', panels: ['FXP01', 'FXP01'] }),
    tests: [
      { code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 1)] },
      { code: 'FXP01', index: 2, datestamp: '2019-03-07T10:11:12', slots: [num('FXN01', 2)] },
    ],
  },
  {
    name: 'panel-run-index-101', lab: 'ZZFIX00025', reg: base({ name: 'TESTCASE,,VICTOR' }),
    tests: [
      { code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 1)] },
      { code: 'FXP01', index: 101, datestamp: '2019-03-07T10:11:12', slots: [num('FXN01', 5)] },
    ],
  },
  {
    name: 'ordered-panels-no-results', lab: 'ZZFIX00026', reg: base({ name: 'TESTCASE,,WHISKEY', specimen: 'FXSBL', panels: ['FXPBL', 'FXP01'] }),
  },
  {
    name: 'specimen-kind-mismatch-with-results', lab: 'ZZFIX00027', reg: base({ name: 'TESTCASE,,XRAY', specimen: 'FXSUR', panels: ['FXPBL'] }),
    tests: [{ code: 'FXPBL', index: 1, datestamp: RUN, slots: [num('FXN01', 3)] }],
  },
  {
    name: 'specimen-kind-mismatch-no-results', lab: 'ZZFIX00028', reg: base({ name: 'TESTCASE,,YANKEE', specimen: 'FXSUR', panels: ['FXPBL'] }),
  },
  {
    name: 'birth-after-specimen-date', lab: 'ZZFIX00029', reg: base({ name: 'TESTCASE,,ZULU' }),
    births: ['2020-06-01T00:00:00'],
  },
  {
    name: 'sex-code-x', lab: 'ZZFIX00030', reg: base({ name: 'TESTCASE,,ALEF', sex: 'X' }),
  },
  {
    name: 'numeric-1e13', lab: 'ZZFIX00031', reg: base({ name: 'TESTCASE,,BET' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 1e13)] }],
  },
  {
    name: 'text-control-byte', lab: 'ZZFIX00032', reg: base({ name: 'TESTCASE,,GIMEL' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [text('FXT01', [0x5a, 0x01, 0x5a])] }],
  },
  {
    // A parameter with units g/L, and a text row "5.2 g/L" over its numeric slot. The toolchain
    // reads the first four bytes of that text as a float (orderitem.ts:58-60), so the value is a
    // number and the units-inline rule cannot fire. A non-finite number is dropped as empty
    // (result-mapping.ts:83), so no numeric value ever holds letters. This case pins what happens.
    name: 'text-with-units-over-numeric-slot', lab: 'ZZFIX00033', reg: base({ name: 'TESTCASE,,DALET' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXUN1', 5)] }],
    texts: [{ code: 'FXP01', index: 1, frame: 2, value: '5.2 g/L' }],
  },
  {
    name: 'reviewed-run-header', lab: 'ZZFIX00034', reg: base({ name: 'TESTCASE,,HE', panels: ['FXP01', 'FXPVL'] }),
    tests: [
      { code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 6)], header: [
        [15, longDateTime(2019, 3, 6, 10, 5)], // analysis time
        [21, longDateTime(2019, 3, 6, 14, 30)], // reviewed time
        [56, ascii('FXAN1')], // analyser
        [74, ascii('ZQT')], // tester
        [77, ascii('ZQR')], // reviewer
      ] },
      // No initials in the header: not reviewed.
      { code: 'FXPVL', index: 1, datestamp: RUN, slots: [num('FXN02', 7)], header: [] },
    ],
  },
  {
    // The only result is on a panel that was never ordered.
    name: 'no-ordered-panels', lab: 'ZZFIX00035', reg: base({ name: 'TESTCASE,,VAV', panels: [] }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 2)] }],
  },
  {
    name: 'panel-codes-case-and-hyphen', lab: 'ZZFIX00036', reg: base({ name: 'TESTCASE,,ZAYIN', panels: ['FXPCS', 'fxpcs', 'FX-P1'] }),
    tests: [
      { code: 'FXPCS', index: 1, datestamp: RUN, slots: [num('FXN01', 1)] },
      { code: 'fxpcs', index: 2, datestamp: RUN, slots: [num('FXN01', 2)] },
      { code: 'FX-P1', index: 1, datestamp: RUN, slots: [num('FXN02', 3)] },
    ],
  },
  {
    // Added so the vague-specimen rule fires: the specimen's description names no kind.
    name: 'specimen-description-vague', lab: 'ZZFIX00037', reg: base({ name: 'TESTCASE,,HET', specimen: 'FXSVG', panels: ['FXPBL'] }),
    tests: [{ code: 'FXPBL', index: 1, datestamp: RUN, slots: [num('FXN01', 2)] }],
  },
  {
    // Added so the wrong-panel and microscopy-count rules fire, and to use a TB antibiotic.
    name: 'antibiotic-on-microscopy-panel', lab: 'ZZFIX00038', reg: base({ name: 'TESTCASE,,TET', panels: ['FXPMI'] }),
    tests: [{ code: 'FXPMI', index: 1, datestamp: RUN, slots: [
      coded('FXAB1', 'S'),
      coded('FXTB1', 'S'),
      text('FXWBC', 'lots'),
    ] }],
  },
  {
    // Added so the cross-panel duplicate rule fires: one parameter under a blood and a urine panel.
    name: 'same-parameter-two-specimen-kinds', lab: 'ZZFIX00039', reg: base({ name: 'TESTCASE,,YOD', specimen: 'FXSBL', panels: ['FXPBL', 'FXPUR'] }),
    tests: [
      { code: 'FXPBL', index: 1, datestamp: RUN, slots: [num('FXN01', 1)] },
      { code: 'FXPUR', index: 1, datestamp: RUN, slots: [num('FXN01', 2)] },
    ],
  },
  {
    // Added so the invalid-decoded rule fires: a coded value whose comment reads "Invalid".
    name: 'coded-value-invalid', lab: 'ZZFIX00040', reg: base({ name: 'TESTCASE,,KAF' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [coded('FXINV', 'INV')] }],
  },
  {
    // Added so the future birth date rule fires against the pinned clock.
    name: 'birth-date-in-future', lab: 'ZZFIX00041', reg: base({ name: 'TESTCASE,,LAMED' }),
    births: ['2027-02-01T00:00:00'],
  },
  {
    // Added for the registration bytes the payload reads: request type 8, the newborn bit, age in days.
    name: 'registration-request-facts', lab: 'ZZFIX00042', reg: base({ name: 'TESTCASE,,MEM', extra: [[333, [8]], [409, [2]], [417, [0x2c, 0x01]]] }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 2)] }],
  },
  {
    // The float 578.46 widened to a double is exactly 578.46002197265625. Two shortest texts read
    // back to it, ...562 and ...563, and are equally close. JavaScript takes the even one.
    name: 'numeric-tie-in-printing', lab: 'ZZFIX00043', reg: base({ name: 'TESTCASE,,NUN' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 578.46)] }],
  },
  {
    // An unset date field filled with FF. The collected text is `11/10/65556 15:15`, a year of
    // five digits, and the birth date worked out from it is in the same year.
    name: 'collected-date-all-ff', lab: 'ZZFIX00044',
    reg: base({ name: 'TESTCASE,,SAMEKH', collected: [0xff, 0xff, 0xff, 0xff], collectedTime: [0xff, 0xff] }),
  },
  {
    // A collected year of 219, printed with no padding: `06/15/219 10:30`.
    name: 'collected-year-219', lab: 'ZZFIX00045',
    reg: base({ name: 'TESTCASE,,AYIN', collected: [0x0f, 0x06, 0xdb, 0x00], collectedTime: [0x1e, 0x0a] }),
    births: ['1990-05-05T00:00:00'],
  },
  {
    // A numeric result whose four value bytes are the float Infinity.
    name: 'numeric-infinite', lab: 'ZZFIX00046', reg: base({ name: 'TESTCASE,,PE' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [{ code: 'FXN01', type: 1, entered: true, result: [0, 0, 0x80, 0x7f, 0] }] }],
  },
  // The next four are sources for the check fixtures (tests/check-cases.mts). They keep clear of
  // the six faults the plugin fixes: no parameter at context 9 to 13 or 160, no birth row, no
  // middle name, no number whose exponent ends in 0.
  {
    // Every request field the check reads is set, and one result of each kind.
    name: 'check-full-request', lab: 'ZZFIX00047', reg: base({ name: 'TESTCASE,,CHECKFULL' }),
    tests: [{ code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 12.5), coded('FXC01', 'FXECO'), text('FXT01', "ab'cd")] }],
    texts: [
      { code: '.....', index: 0, frame: 11, value: 'Z99.9' },
      { code: '.....', index: 0, frame: 12, value: [...ascii('Made up diagnosis '), 0xe9] },
      { code: '.....', index: 0, frame: 21, value: 'Made up therapy text' },
      { code: '.....', index: 0, frame: 31, value: 'Made up notes text' },
    ],
  },
  {
    // The fewest fields a registration can have: a facility, a panel and the registered time.
    name: 'check-bare-request', lab: 'ZZFIX00048',
    reg: { inner: 'ZZIN000048', unique: 'ZZU000048', name: 'TESTCASE,,CHECKBARE', location: 'FX001', panels: ['FXP01'], registered: longDate(2019, 3, 5), registeredTime: longTime(8, 15) },
  },
  {
    // Two panels with two results each, one parameter twice in a panel. No taken time.
    name: 'check-two-panels', lab: 'ZZFIX00049', reg: base({ name: 'TESTCASE,,CHECKTWO', panels: ['FXP01', 'FXPCS'], taken: [0, 0, 0, 0] }),
    tests: [
      { code: 'FXP01', index: 1, datestamp: RUN, slots: [num('FXN01', 2.5), num('FXN01', -2.5)] },
      { code: 'FXPCS', index: 1, datestamp: RUN, slots: [num('FXN02', 0.006), num('FXN01', -10.5)] },
    ],
  },
  {
    // A resulted comment SCOM = TLINT. HIVVQ, HIVVM and HIVTM are not entered; HIVTL is entered as
    // zero, so the check's below-detection rule has a zero to forgive.
    name: 'check-viral-load', lab: 'ZZFIX00050', reg: base({ name: 'TESTCASE,,CHECKVL', panels: ['FXPVL'] }),
    tests: [{ code: 'FXPVL', index: 1, datestamp: RUN, slots: [
      coded('SCOM', 'TLINT'),
      { code: 'HIVVQ', type: 1, entered: false, result: [0, 0, 0, 0, 0] },
      { code: 'HIVVM', type: 1, entered: false, result: [0, 0, 0, 0, 0] },
      num('HIVTL', 0),
      { code: 'HIVTM', type: 1, entered: false, result: [0, 0, 0, 0, 0] },
      text('FXT01', '< 40'),
    ] }],
  },
  {
    // The below-detection rule's other trigger shapes (result-diff.ts:287-299), one panel each,
    // two where it fires and two where it must not. Each panel has its own viral-load parameter
    // entered as zero, so no parameter repeats across panels.
    //   FXPVL: VCOM coded TLINT. HIVTL 0.
    //   FXP01: VCOM coded tlint, in lower case. HIVTM 0.
    //   FXPCS: VCOM coded TLINX, not the trigger code. HIVVM 0.
    //   FX-P1: XCOM coded TLINT, a comment code the rule does not read. HIVVQ 0.
    // A value starting "taqman log" cannot be built here: a 5-byte slot cannot hold it, and only
    // a parameter dictionary row lets a text row or a comment description replace the slot
    // (orderitem.ts:117-150). A new dictionary row would change every fixture's input.
    name: 'check-viral-load-other-triggers', lab: 'ZZFIX00051', reg: base({ name: 'TESTCASE,,CHECKVLT', panels: ['FXPVL', 'FXP01', 'FXPCS', 'FX-P1'] }),
    tests: [
      { code: 'FXPVL', index: 1, datestamp: RUN, slots: [coded('VCOM', 'TLINT'), num('HIVTL', 0)] },
      { code: 'FXP01', index: 1, datestamp: RUN, slots: [coded('VCOM', 'tlint'), num('HIVTM', 0)] },
      { code: 'FXPCS', index: 1, datestamp: RUN, slots: [coded('VCOM', 'TLINX'), num('HIVVM', 0)] },
      { code: 'FX-P1', index: 1, datestamp: RUN, slots: [coded('XCOM', 'TLINT'), num('HIVVQ', 0)] },
    ],
  },
];

// ---- the made-up v1 database, for the twin run ----

/**
 * The real v1 tables' columns in their order (the toolchain's apps/cli/src/compare/v1-schema.json),
 * with a type for each. The snapshot gives no types, so these are chosen to give the values the
 * check cases hold the driver types the toolchain expects: text as varchar, datetimes as
 * datetime, set ids and ages as int, measures as float. The real tables may differ in width.
 */
const V1_TABLES: Record<string, [string, string][]> = {
  Requests: [
    ['DateTimeStamp', 'datetime'], ['Versionstamp', 'varchar(30)'], ['LIMSDateTimeStamp', 'datetime'], ['LIMSVersionstamp', 'varchar(30)'],
    ['RequestID', 'varchar(26) NOT NULL'], ['OBRSetID', 'int NOT NULL'], ['LOINCPanelCode', 'varchar(10)'], ['LIMSPanelCode', 'varchar(10)'],
    ['LIMSPanelDesc', 'varchar(250)'], ['HL7PriorityCode', 'varchar(1)'], ['SpecimenDateTime', 'datetime'], ['RegisteredDateTime', 'datetime'],
    ['ReceivedDateTime', 'datetime'], ['AnalysisDateTime', 'datetime'], ['AuthorisedDateTime', 'datetime'], ['AdmitAttendDateTime', 'datetime'],
    ['CollectionVolume', 'float'], ['RequestingFacilityCode', 'varchar(15)'], ['ReceivingFacilityCode', 'varchar(15)'],
    ['LIMSPointOfCareDesc', 'varchar(50)'], ['RequestTypeCode', 'varchar(3)'], ['ICD10ClinicalInfoCodes', 'varchar(50)'],
    ['ClinicalInfo', 'varchar(250)'], ['HL7SpecimenSourceCode', 'varchar(10)'], ['LIMSSpecimenSourceCode', 'varchar(10)'],
    ['LIMSSpecimenSourceDesc', 'varchar(50)'], ['HL7SpecimenSiteCode', 'varchar(10)'], ['LIMSSpecimenSiteCode', 'varchar(10)'],
    ['LIMSSpecimenSiteDesc', 'varchar(50)'], ['WorkUnits', 'float'], ['CostUnits', 'float'], ['HL7SectionCode', 'varchar(15)'],
    ['HL7ResultStatusCode', 'varchar(1)'], ['RegisteredBy', 'varchar(250)'], ['TestedBy', 'varchar(250)'], ['AuthorisedBy', 'varchar(250)'],
    ['OrderingNotes', 'varchar(250)'], ['EncryptedPatientID', 'varchar(20)'], ['AgeInYears', 'int'], ['AgeInDays', 'int'],
    ['HL7SexCode', 'varchar(1)'], ['HL7EthnicGroupCode', 'varchar(3)'], ['Deceased', 'bit'], ['Newborn', 'bit'],
    ['HL7PatientClassCode', 'varchar(1)'], ['AttendingDoctor', 'varchar(50)'], ['TestingFacilityCode', 'varchar(15)'],
    ['ReferringRequestID', 'varchar(25)'], ['Therapy', 'varchar(250)'], ['LIMSAnalyzerCode', 'varchar(20)'], ['TargetTimeDays', 'int'],
    ['TargetTimeMins', 'int'], ['LIMSRejectionCode', 'varchar(10)'], ['LIMSRejectionDesc', 'varchar(250)'], ['LIMSFacilityCode', 'varchar(15)'],
    ['Repeated', 'tinyint'], ['LIMSPreReg_RegistrationDateTime', 'datetime'], ['LIMSPreReg_ReceivedDateTime', 'datetime'],
    ['LIMSPreReg_RegistrationFacilityCode', 'varchar(15)'], ['LIMSVendorCode', 'varchar(4)'],
  ],
  LabResults: [
    ['DateTimeStamp', 'datetime'], ['Versionstamp', 'varchar(30)'], ['LIMSDateTimeStamp', 'datetime'], ['LIMSVersionStamp', 'varchar(30)'],
    ['RequestID', 'varchar(26) NOT NULL'], ['OBRSetID', 'int NOT NULL'], ['OBXSetID', 'int NOT NULL'], ['OBXSubID', 'int NOT NULL'],
    ['LOINCCode', 'varchar(30)'], ['HL7ResultTypeCode', 'varchar(2)'], ['SIValue', 'float'], ['SIUnits', 'varchar(25)'],
    ['SILoRange', 'float'], ['SIHiRange', 'float'], ['HL7AbnormalFlagCodes', 'varchar(5)'], ['DateTimeValue', 'datetime'],
    ['CodedValue', 'varchar(250)'], ['ResultSemiquantitive', 'int'], ['Note', 'bit'], ['LIMSObservationCode', 'varchar(10)'],
    ['LIMSObservationDesc', 'varchar(250)'], ['LIMSRptResult', 'varchar(250)'], ['LIMSRptUnits', 'varchar(25)'],
    ['LIMSRptFlag', 'varchar(5)'], ['LIMSRptRange', 'varchar(50)'], ['LIMSCodedValue', 'varchar(250)'], ['WorkUnits', 'float'],
    ['CostUnits', 'float'],
  ],
};

/**
 * The check case whose twin each source request gets in the made-up v1. v1 holds one twin per
 * request, so each source has one case, picked for what its twin exercises. None holds a character
 * a varchar cannot keep.
 */
const TWIN_CASES: Record<string, string> = {
  // The twin's RequestID differs in case and trailing spaces: SQL Server still finds it.
  'check-full-request': 'twin-key-other-case-and-spaces',
  'check-bare-request': 'ward-only-v1',
  'check-two-panels': 'result-takes-panel-of-its-own-order-row',
  'check-viral-load': 'below-detection-v1-synthesised',
  'check-viral-load-other-triggers': 'below-detection-vcom',
  'no-test-rows': 'facility_code-only-v1',
  'taken-from-index': 'taken-at-source-date-only',
  'location-not-found': 'facility_name-only-v1',
  'no-ordered-panels': 'panel_code-only-v1',
  'panel-codes-case-and-hyphen': 'result-one-matches-ten',
  'collected-date-all-ff': 'collected-at-five-digit-year',
};

/** Drops and makes the made-up v1 database, then puts in the twin of each TWIN_CASES source. */
async function makeV1(master: { request(): { query(sql: string): Promise<unknown> } }, db: string) {
  const q = (sql: string) => master.request().query(sql);
  await q(`IF DB_ID('${db}') IS NOT NULL BEGIN ALTER DATABASE [${db}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${db}] END`);
  await q(`CREATE DATABASE [${db}] COLLATE Latin1_General_CI_AS`);
  await q(`CREATE TABLE [${db}].[dbo].[${MARKER_TABLE}] ([made_by] varchar(40) NOT NULL)`);
  for (const [table, cols] of Object.entries(V1_TABLES)) {
    await q(`CREATE TABLE [${db}].[dbo].[${table}] (${cols.map(([c, t]) => `[${c}] ${t}`).join(', ')})`);
  }
  // The real Requests table has a unique index on (RequestID, OBRSetID).
  await q(`CREATE UNIQUE CLUSTERED INDEX [Requests_IDX0] ON [${db}].[dbo].[Requests] ([RequestID], [OBRSetID])`);
  await q(`CREATE CLUSTERED INDEX [LabResults_IDX0] ON [${db}].[dbo].[LabResults] ([RequestID], [OBRSetID], [OBXSetID], [OBXSubID])`);
  for (const [source, name] of Object.entries(TWIN_CASES)) {
    const k = checkCases.find((c) => c.name === name);
    if (!k || k.source !== source) throw new Error(`twin case ${name} is not a case of ${source}`);
    for (const r of k.requests) await q(insert(db, 'Requests', r as Record<string, Cell>));
    for (const r of k.results) await q(insert(db, 'LabResults', r as Record<string, Cell>));
  }
  if (RESULT_COLUMNS.some((c) => !V1_TABLES.LabResults!.some(([n]) => n === c))) throw new Error('a result column is not in LabResults');
  const sources = new Set(checkCases.map((c) => c.source));
  if (sources.size !== Object.keys(TWIN_CASES).length || [...sources].some((s) => !(s in TWIN_CASES))) {
    throw new Error('every source of a check case needs one twin case');
  }
}

// ---- run ----

const sqlOut = execFileSync('cargo', ['run', '-q', '--example', 'copy_sql'], { cwd: crate, encoding: 'utf8' });
const copy = JSON.parse(sqlOut) as { sets: { name: string; keyQuery: { sql: string }; detailQueries: { name: string; sql: string }[] }[] };

const master = await getPool(MASTER);
const DATABASES = ['DisalabData', 'DisaGlobal', 'DisalabDict'];
// Check every one before dropping any: a database this script did not make is never dropped.
for (const db of V1_DB === null ? DATABASES : [...DATABASES, V1_DB]) {
  const found = (await master.request().query(
    `SELECT DB_ID('${db}') AS [db], OBJECT_ID('[${db}].[dbo].[${MARKER_TABLE}]') AS [marker]`,
  )).recordset[0] as { db?: unknown; marker?: unknown };
  if (!mayDrop(found)) {
    console.error(`refused: database ${db} exists and has no [dbo].[${MARKER_TABLE}], so this script did not make it`);
    process.exit(2);
  }
}
for (const db of DATABASES) {
  await master.request().query(`IF DB_ID('${db}') IS NOT NULL BEGIN ALTER DATABASE [${db}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${db}] END`);
  await master.request().query(`CREATE DATABASE [${db}] COLLATE Latin1_General_CI_AS`);
  await master.request().query(`CREATE TABLE [${db}].[dbo].[${MARKER_TABLE}] ([made_by] varchar(40) NOT NULL)`);
  for (const stmt of TABLES[db]!) await master.request().query(stmt.replace(/\[dbo\]\./g, `[${db}].[dbo].`));
}
for (const [db, table, row] of dictionaryRows) await master.request().query(insert(db, table, row));
for (const c of cases) {
  const q = (table: string, row: Record<string, Cell>) => master.request().query(insert('DisalabData', table, row));
  await q('REGDAT4', { LabNo: c.lab, Name: 'ZZ COLUMN NOT USED', REGDAT4_STATUS: regRecord(c.reg) });
  for (const t of c.tests ?? []) await q('TESTDATA', { DATESTAMP: t.datestamp === undefined || t.datestamp === null ? null : dt(t.datestamp), LABNO: c.lab, TESTCODE: t.code, TESTINDEX: t.index, TESTDATA_STATUS: testRecord(t.slots, t.header) });
  for (const t of c.texts ?? []) await q('TXT1DATA', { DATESTAMP: DS, LABNO: c.lab, TESTCODE: t.code, TESTINDEX: t.index, FRAMEREF: t.frame, TXT1DATA_STATUS: textRecord(t.value) });
  for (const a of c.audit ?? []) await q('AUDTDATA', { DATESTAMP: a.datestamp === null ? null : dt(a.datestamp), LABNO: c.lab, AUDDateTime: dt(a.at), OCCURS: a.occurs, WS: a.ws, AUDTDATA_STATUS: auditRecord(a.code, a.user, a.data) });
  for (const b of c.births ?? []) await q('RDOBIDX4', { DOBDATE: dt(b), LABNO: c.lab });
  for (const t of c.taken ?? []) await q('RTKNIDX5', { TAKENDATE: dt(t), INVOICENO: c.lab });
}
if (V1_DB !== null) await makeV1(master, V1_DB);

const run = async (sql: string) => ((await master.request().query(sql)).recordset as Record<string, unknown>[]).map(asPluginRow);

const dictionaries: Record<string, unknown[]> = {};
for (const set of copy.sets.filter((s) => s.name !== 'requests')) {
  dictionaries[set.name] = await run(fill(set.keyQuery.sql, { limit: 1000, after: '' }));
}
const requests = copy.sets.find((s) => s.name === 'requests')!;
const allKeys = (await run(fill(requests.keyQuery.sql, { limit: 1000, after: '' }))).map((r) => r.LabNo as string);
if (allKeys.length !== cases.length) throw new Error(`expected ${cases.length} keys, got ${allKeys.length}`);

const server = { config: { database: { driver: 'mssql', connection_string: CONNECTION } } };
// Once, now that every dictionary row is in place.
const ctx = await loadStageContext(server, FIXTURE_NOW);

const written: { name: string; fixture: unknown }[] = [];
const checkWritten: { name: string; fixture: unknown }[] = [];
for (const c of cases) {
  const rows: Record<string, unknown[]> = {};
  for (const d of requests.detailQueries) rows[d.name] = await run(fill(d.sql, { keys: [c.lab] }));

  const expected = stages(await fetchRecpt(tc, c.lab, server), ctx);
  // The pinned clock must have taken, or the expected values hold this machine's time.
  const dq = (expected.payload as { data_quality?: { audited_at?: string } }).data_quality;
  if ((expected.audit as { elapsed_ms: number }).elapsed_ms !== 0 || (dq !== undefined && dq.audited_at !== FIXTURE_NOW)) {
    throw new Error(`${c.name}: the clock was not pinned`);
  }

  written.push({ name: c.name, fixture: { input: { key: c.lab, rows, dictionaries, options: TANZANIA, now: FIXTURE_NOW }, expected } });
  console.log(`${c.name}: ${Object.entries(rows).map(([k, v]) => `${k}=${v.length}`).join(' ')}`);

  // The check fixtures of this source. The check runs on a fresh live object, so nothing the
  // stages above did to theirs can reach it.
  for (const k of checkCases.filter((k) => k.source === c.name)) {
    if (SOURCE_LABS[c.name] !== c.lab) throw new Error(`${k.name}: source ${c.name} has lab ${c.lab}, not ${SOURCE_LABS[c.name]}`);
    const live = await fetchRecpt(tc, c.lab, server);
    const checked = checkStages(live, k.requests, k.results, { key: c.lab, prefix: TANZANIA.requestIdPrefix, pocFormat: k.pocFormat });
    const twin = (r: Record<string, unknown>) => ({ ...asPluginRow(r), __key: r.RequestID });
    checkWritten.push({
      name: k.name,
      fixture: {
        input: {
          key: c.lab, rows, dictionaries, options: { ...TANZANIA, poc_format: k.pocFormat }, now: FIXTURE_NOW,
          twins: { requests: k.requests.map(twin), results: k.results.map(twin) },
        },
        expected: checked,
      },
    });
  }
}
const lost = checkCases.filter((k) => !checkWritten.some((w) => w.name === k.name));
if (lost.length > 0) throw new Error(`check cases with no source fixture: ${lost.map((k) => k.name).join(', ')}`);

// Written only when every case has run, so a failed run leaves the old files in place.
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f.endsWith('.json')) rmSync(join(outDir, f));
for (const { name, fixture } of written) writeFileSync(join(outDir, `${name}.json`), JSON.stringify(fixture, null, 1) + '\n');
mkdirSync(checkDir, { recursive: true });
for (const f of readdirSync(checkDir)) if (f.endsWith('.json')) rmSync(join(checkDir, f));
for (const { name, fixture } of checkWritten) writeFileSync(join(checkDir, `${name}.json`), JSON.stringify(fixture, null, 1) + '\n');

// The organism classifier over the toolchain's own list of organism names (no patient data),
// then the edge cases by hand.
const { classify } = await loadStageFunctions();
const names = JSON.parse(readFileSync(join(TOOLCHAIN_DIR, 'apps/cli/src/export/__fixtures__/commdict-context50.json'), 'utf8')) as { description: string }[];
const edges = ['', 'No growth', 'NOGROWTH after 48h', 'Normal flora', 'sterile', 'Gram negative bacilli', 'HIV negative',
  'Candida albicans', 'yeast cells', 'Giardia lamblia', 'Plasmodium falciparum', 'Nocardia'];
const classified = [...names.map((n) => n.description), ...edges].map((description) => ({ description, category: classify(description) }));
mkdirSync(dataDir, { recursive: true });
writeFileSync(join(dataDir, 'classify-golden.json'), JSON.stringify(classified, null, 1) + '\n');
// The toolchain's twin key rule over inputs the check fixtures do not hold (tests/check-cases.mts).
const twinKeys = TWIN_KEY_INPUTS.map((k) => twinKey(k.input, k.prefix));
writeFileSync(join(dataDir, 'twin-key-golden.json'), JSON.stringify(twinKeys, null, 1) + '\n');
console.log(`fixtures: ${written.length}, check fixtures: ${checkWritten.length}, classifier cases: ${classified.length}, twin keys: ${twinKeys.length}`);
if (V1_DB !== null) console.log(`made-up v1 database: twins of ${Object.keys(TWIN_CASES).length} source requests`);
process.exit(0);
