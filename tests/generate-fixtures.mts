// Generates the golden files in ./fixtures from the toolchain's TypeScript decoder.
//
// The Rust decode in this crate is a port of that TypeScript. tests/golden.rs asserts that the
// Rust output equals these files, so the two cannot drift without a test failing.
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
// Every name, number and code below is made up. No real patient data goes into a fixture.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MARKER_TABLE, refuseConnection } from './fixture-guard.mts';

const CONNECTION = process.env.CDR_FIXTURE_DB ?? '';
const refused = refuseConnection(CONNECTION);
if (refused !== null) {
  console.error(refused);
  process.exit(2);
}
if (process.env.TZ !== 'UTC') throw new Error('run with TZ=UTC');

const TOOLCHAIN = '/home/fredrick/Projects/Repositories/cdr-toolchain';
const { REGDAT4, SpecimenRecpt, getPool } = await import(join(TOOLCHAIN, 'packages/disalab/dist/index.js'));
const { WardDictResolver } = await import(join(TOOLCHAIN, 'apps/cli/src/compare/warddict-resolver.ts'));

const MASTER = CONNECTION.replace(/Database=[^;]*/i, 'Database=master');

const here = dirname(fileURLToPath(import.meta.url));
const crate = dirname(here);
const outDir = join(here, 'fixtures');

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
/** A test record: 80 header bytes (made-up initials at 77), the slots, NUL to 680 bytes. */
function testRecord(slots: (Slot | null)[]): Buffer {
  const payload: Bytes = [];
  for (const s of slots) payload.push(...(s === null ? new Array(12).fill(0) : slotBytes(s)));
  return rec(680, [[0, [7, 0, 1]], [77, ascii('ZZT')], [80, payload]]);
}
/** A 96-byte text record. The value starts at 16. */
const textRecord = (value: Bytes | string): Buffer =>
  rec(96, [[0, ascii('ZZPRE')], [15, ascii('R')], [16, typeof value === 'string' ? ascii(value) : value]]);
/** A 66-byte audit record: code at 19, user at 24, data at 36. */
const auditRecord = (code: string, user: string, data: string): Buffer =>
  rec(66, [[19, ascii(code)], [24, ascii(user)], [36, ascii(data)]]);
/** A 2017-byte parameter record. */
function parmRecord(code: string, description: string, context: number): Buffer {
  return rec(2017, [
    [4, pad(code, 7)], [12, ascii(description)], [43, ascii(code)], [121, [context]],
    [126, ascii('zzunits')], [214, ascii('0 - 1 made up')],
  ]);
}
/** A ward record with the description as a length byte at 14 and the text after it. */
const wardRecord = (description: string): Buffer =>
  rec(15 + description.length + 4, [[14, [description.length]], [15, ascii(description)]]);

// ---- SQL ----

type Cell = string | number | null | Buffer | { dt: string };
const dt = (s: string) => ({ dt: s });
function lit(v: Cell): string {
  if (v === null) return 'NULL';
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

// ---- made-up requests ----

interface Case {
  name: string;
  lab: string;
  reg: Reg;
  tests?: { code: string; index: number; datestamp?: string | null; slots: (Slot | null)[] }[];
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
];

// ---- run ----

const sqlOut = execFileSync('cargo', ['run', '-q', '--example', 'copy_sql'], { cwd: crate, encoding: 'utf8' });
const copy = JSON.parse(sqlOut) as { sets: { name: string; keyQuery: { sql: string }; detailQueries: { name: string; sql: string }[] }[] };

const master = await getPool(MASTER);
const DATABASES = ['DisalabData', 'DisaGlobal', 'DisalabDict'];
// Check all three before dropping any: a database this script did not make is never dropped.
for (const db of DATABASES) {
  const found = (await master.request().query(
    `SELECT DB_ID('${db}') AS [db], OBJECT_ID('[${db}].[dbo].[${MARKER_TABLE}]') AS [marker]`,
  )).recordset[0] as { db: number | null; marker: number | null };
  if (found.db !== null && found.marker === null) {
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
  for (const t of c.tests ?? []) await q('TESTDATA', { DATESTAMP: t.datestamp === undefined || t.datestamp === null ? null : dt(t.datestamp), LABNO: c.lab, TESTCODE: t.code, TESTINDEX: t.index, TESTDATA_STATUS: testRecord(t.slots) });
  for (const t of c.texts ?? []) await q('TXT1DATA', { DATESTAMP: DS, LABNO: c.lab, TESTCODE: t.code, TESTINDEX: t.index, FRAMEREF: t.frame, TXT1DATA_STATUS: textRecord(t.value) });
  for (const a of c.audit ?? []) await q('AUDTDATA', { DATESTAMP: a.datestamp === null ? null : dt(a.datestamp), LABNO: c.lab, AUDDateTime: dt(a.at), OCCURS: a.occurs, WS: a.ws, AUDTDATA_STATUS: auditRecord(a.code, a.user, a.data) });
  for (const b of c.births ?? []) await q('RDOBIDX4', { DOBDATE: dt(b), LABNO: c.lab });
  for (const t of c.taken ?? []) await q('RTKNIDX5', { TAKENDATE: dt(t), INVOICENO: c.lab });
}

/** A row as CE hands it to a plugin: binary as base64, datetime as text with no zone. */
function asPluginRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (Buffer.isBuffer(v)) out[k] = v.toString('base64');
    else if (v instanceof Date) out[k] = v.toISOString().slice(0, -1);
    else out[k] = v;
  }
  return out;
}
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const fill = (sql: string, t: { limit?: number; after?: string; keys?: string[] }) =>
  sql
    .replace('{{limit}}', String(t.limit ?? 0))
    .replace('{{after}}', quote(t.after ?? ''))
    .replace('{{keys}}', (t.keys ?? []).map(quote).join(', '));
const run = async (sql: string) => ((await master.request().query(sql)).recordset as Record<string, unknown>[]).map(asPluginRow);

const dictionaries: Record<string, unknown[]> = {};
for (const set of copy.sets.filter((s) => s.name !== 'requests')) {
  dictionaries[set.name] = await run(fill(set.keyQuery.sql, { limit: 1000, after: '' }));
}
const requests = copy.sets.find((s) => s.name === 'requests')!;
const allKeys = (await run(fill(requests.keyQuery.sql, { limit: 1000, after: '' }))).map((r) => r.LabNo as string);
if (allKeys.length !== cases.length) throw new Error(`expected ${cases.length} keys, got ${allKeys.length}`);

mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (f.endsWith('.json')) rmSync(join(outDir, f));

const server = { config: { database: { driver: 'mssql', connection_string: CONNECTION } } };
for (const c of cases) {
  const rows: Record<string, unknown[]> = {};
  for (const d of requests.detailQueries) rows[d.name] = await run(fill(d.sql, { keys: [c.lab] }));

  const regs = await REGDAT4.All(`WHERE [LabNo] = ${quote(c.lab)}`, server);
  const recpt = await SpecimenRecpt.Fetch(regs[0], server);
  const WardClinicResolved = await new WardDictResolver().resolve(recpt.Facility?.Code, recpt.WardClinic, server);
  const expected = JSON.parse(JSON.stringify({ ...recpt, WardClinicResolved }));

  const fixture = { input: { key: c.lab, rows, dictionaries }, expected };
  writeFileSync(join(outDir, `${c.name}.json`), JSON.stringify(fixture, null, 1) + '\n');
  console.log(`${c.name}: ${Object.entries(rows).map(([k, v]) => `${k}=${v.length}`).join(' ')}`);
}
process.exit(0);
