// Made-up OpenLDR v1 twins for the check fixtures in tests/check-fixtures.
//
// Each case names a source request (a fixture of tests/generate-fixtures.mts) and the v1 rows
// its twin is made of. The generator runs the toolchain's check on the pair (tests/check-stages.mts)
// and writes the answer as the case's fixture. Nothing here says what the answer is.
//
// The v1 data is two tables, as a copy hands them to the plugin. A request row has columns of the
// real `Requests` table: the 36 the toolchain selects (openldr.ts:110-125). A result row has the
// columns of the real `LabResults` table, without the four stamp columns. It has no panel code:
// the toolchain gets that from the request row with the same OBRSetID, through the join in its
// query (openldr.ts:280-292). tests/check-stages.mts does that join for the toolchain's side.
// The column lists come from the toolchain's snapshot of the real tables,
// apps/cli/src/compare/v1-schema.json.
//
// A v1 row is written once, the way the SQL Server driver hands it to the toolchain: a datetime is
// a Date whose UTC fields hold the stored wall clock.
//
// The result type letters are the ones the real column holds: V, R, T, C, D, Y. The check reads
// only whether the trimmed, upper-cased value is exactly T (result-mapping.ts:435-439).
//
// Most cases change one thing in a twin that matches the source `check-full-request` on all 13
// request fields and all three results. Every name, number and code is made up.

export type PocFormat = 'facility_ward' | 'district_facility_ward';
export type Row = Record<string, unknown>;

export interface CheckCase {
  name: string;
  /** The fixture whose source request is checked. */
  source: string;
  pocFormat: PocFormat;
  /** Rows of the v1 `Requests` table. */
  requests: Row[];
  /** Rows of the v1 `LabResults` table. */
  results: Row[];
}

/** Every column of the real v1 `Requests` table (v1-schema.json). */
const REQUESTS_TABLE = [
  'DateTimeStamp', 'Versionstamp', 'LIMSDateTimeStamp', 'LIMSVersionstamp', 'RequestID', 'OBRSetID', 'LOINCPanelCode',
  'LIMSPanelCode', 'LIMSPanelDesc', 'HL7PriorityCode', 'SpecimenDateTime', 'RegisteredDateTime', 'ReceivedDateTime',
  'AnalysisDateTime', 'AuthorisedDateTime', 'AdmitAttendDateTime', 'CollectionVolume', 'RequestingFacilityCode',
  'ReceivingFacilityCode', 'LIMSPointOfCareDesc', 'RequestTypeCode', 'ICD10ClinicalInfoCodes', 'ClinicalInfo',
  'HL7SpecimenSourceCode', 'LIMSSpecimenSourceCode', 'LIMSSpecimenSourceDesc', 'HL7SpecimenSiteCode', 'LIMSSpecimenSiteCode',
  'LIMSSpecimenSiteDesc', 'WorkUnits', 'CostUnits', 'HL7SectionCode', 'HL7ResultStatusCode', 'RegisteredBy', 'TestedBy',
  'AuthorisedBy', 'OrderingNotes', 'EncryptedPatientID', 'AgeInYears', 'AgeInDays', 'HL7SexCode', 'HL7EthnicGroupCode',
  'Deceased', 'Newborn', 'HL7PatientClassCode', 'AttendingDoctor', 'TestingFacilityCode', 'ReferringRequestID', 'Therapy',
  'LIMSAnalyzerCode', 'TargetTimeDays', 'TargetTimeMins', 'LIMSRejectionCode', 'LIMSRejectionDesc', 'LIMSFacilityCode',
  'Repeated', 'LIMSPreReg_RegistrationDateTime', 'LIMSPreReg_ReceivedDateTime', 'LIMSPreReg_RegistrationFacilityCode',
  'LIMSVendorCode',
] as const;

/** The 36 request columns the toolchain selects (openldr.ts:110-125). A request row has these. */
export const REQUEST_COLUMNS = [
  'RequestID', 'RequestingFacilityCode', 'TestingFacilityCode', 'LIMSPointOfCareDesc',
  'LIMSPanelCode', 'LIMSPanelDesc', 'LIMSSpecimenSourceCode', 'LIMSSpecimenSourceDesc',
  'SpecimenDateTime', 'ReceivedDateTime', 'RegisteredDateTime', 'AnalysisDateTime', 'AuthorisedDateTime',
  'ClinicalInfo', 'ICD10ClinicalInfoCodes', 'Therapy', 'HL7PriorityCode', 'HL7SexCode', 'HL7PatientClassCode',
  'HL7SectionCode', 'HL7ResultStatusCode', 'AgeInYears', 'AgeInDays', 'AttendingDoctor', 'TestedBy', 'AuthorisedBy',
  'OBRSetID', 'RequestTypeCode', 'LIMSFacilityCode', 'RegisteredBy', 'OrderingNotes', 'LIMSAnalyzerCode',
  'LIMSVendorCode', 'CollectionVolume', 'LIMSRejectionCode', 'LIMSRejectionDesc',
] as const;

/** The columns of the real v1 `LabResults` table, without the four stamp columns (v1-schema.json). */
export const RESULT_COLUMNS = [
  'RequestID', 'OBRSetID', 'OBXSetID', 'OBXSubID', 'LOINCCode', 'HL7ResultTypeCode', 'SIValue', 'SIUnits',
  'SILoRange', 'SIHiRange', 'HL7AbnormalFlagCodes', 'DateTimeValue', 'CodedValue', 'ResultSemiquantitive', 'Note',
  'LIMSObservationCode', 'LIMSObservationDesc', 'LIMSRptResult', 'LIMSRptUnits', 'LIMSRptFlag', 'LIMSRptRange',
  'LIMSCodedValue', 'WorkUnits', 'CostUnits',
] as const;

/** The lab number of every source a case uses. The generator checks each against its fixture. */
export const SOURCE_LABS: Record<string, string> = {
  'check-full-request': 'ZZFIX00047',
  'check-bare-request': 'ZZFIX00048',
  'check-two-panels': 'ZZFIX00049',
  'check-viral-load': 'ZZFIX00050',
  'check-viral-load-other-triggers': 'ZZFIX00051',
  'no-test-rows': 'ZZFIX00008',
  'taken-from-index': 'ZZFIX00013',
  'location-not-found': 'ZZFIX00018',
  'no-ordered-panels': 'ZZFIX00035',
  'panel-codes-case-and-hyphen': 'ZZFIX00036',
  'collected-date-all-ff': 'ZZFIX00044',
};

/**
 * Inputs for tests/data/twin-key-golden.json: the toolchain's normalizeLabNumber on each
 * (lab-number.ts:10-29). The check fixtures all hold one key shape, so this file holds the rest.
 */
export const TWIN_KEY_INPUTS: { input: string; prefix: string }[] = [
  { input: 'ZZFIX00047', prefix: 'TZDISA' },
  { input: 'TZDISAZZFIX00047', prefix: 'TZDISA' },
  { input: 'tzdisaZZFIX00047', prefix: 'TZDISA' },
  { input: 'TzDiSaZZFIX00047', prefix: 'TZDISA' },
  { input: '  ZZFIX00047  ', prefix: 'TZDISA' },
  { input: '\tZZFIX00047\n', prefix: 'TZDISA' },
  { input: ' ZZFIX00047﻿', prefix: 'TZDISA' },
  { input: 'ZZFIX00047\u0085', prefix: 'TZDISA' },
  { input: '  TZDISAZZFIX00047  ', prefix: 'TZDISA' },
  { input: '', prefix: 'TZDISA' },
  { input: '   ', prefix: 'TZDISA' },
  { input: '', prefix: '' },
  { input: 'ZZFIX00047', prefix: '' },
  { input: '  ZZFIX00047 ', prefix: '' },
  // A lab number whose own first letters equal the prefix (map 7.9), whole and in part.
  { input: 'TZDISA0001', prefix: 'TZDISA' },
  { input: 'TZDIS00001', prefix: 'TZDISA' },
  { input: 'TZDISA', prefix: 'TZDISA' },
  // Non-ASCII letters. U+0131 (dotless i) upper-cases to I, so this one starts with the prefix
  // under toUpperCase. U+00DF upper-cases to two letters.
  { input: 'ZZFÉX0001', prefix: 'TZDISA' },
  { input: 'tzdısaZZ0001', prefix: 'TZDISA' },
  { input: 'tzdißaZZ0001', prefix: 'TZDISA' },
  { input: 'éZZ0001', prefix: '' },
];

const PREFIX = 'TZDISA';
const id = (source: string) => PREFIX + SOURCE_LABS[source]!;

/** A stored wall clock as the driver gives it: a Date whose UTC fields hold it. */
const wall = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi));

// ---- request rows ----

/** A twin request row that matches `check-full-request` on all 13 request fields. */
function fullRequest(source: string, over: Row = {}): Row {
  return {
    RequestID: id(source),
    RequestingFacilityCode: 'FX001',
    TestingFacilityCode: 'TDS',
    LIMSPointOfCareDesc: 'Fake clinic one~Fake ward two direct',
    LIMSPanelCode: 'FXP01',
    LIMSPanelDesc: 'Fake panel one',
    LIMSSpecimenSourceCode: 'FXS01',
    LIMSSpecimenSourceDesc: 'Made up specimen',
    SpecimenDateTime: wall(2019, 3, 4, 7, 0),
    ReceivedDateTime: wall(2019, 3, 5, 9, 20),
    RegisteredDateTime: wall(2019, 3, 5, 8, 15),
    AnalysisDateTime: wall(2019, 3, 6, 10, 11),
    AuthorisedDateTime: wall(2019, 3, 6, 14, 30),
    ClinicalInfo: 'ZZNOT',
    ICD10ClinicalInfoCodes: 'Z99.9',
    Therapy: 'ZZTH',
    HL7PriorityCode: 'R',
    HL7SexCode: 'F',
    HL7PatientClassCode: 'O',
    HL7SectionCode: 'ZZ',
    HL7ResultStatusCode: 'F',
    AgeInYears: 30,
    AgeInDays: 10957,
    AttendingDoctor: 'DR TESTCASE',
    TestedBy: 'ZQT',
    AuthorisedBy: 'ZQR',
    OBRSetID: 1,
    RequestTypeCode: 'D',
    LIMSFacilityCode: 'FX001',
    RegisteredBy: 'ZZA',
    OrderingNotes: '17',
    LIMSAnalyzerCode: null,
    LIMSVendorCode: null,
    CollectionVolume: 0,
    LIMSRejectionCode: null,
    LIMSRejectionDesc: null,
    ...over,
  };
}

/** The full twin with no ICD-10 code: the base registration has none. */
const plainRequest = (source: string, over: Row = {}) => fullRequest(source, { ICD10ClinicalInfoCodes: null, ...over });

/** A twin request row that matches `check-bare-request`: facility, panel and nothing else. */
const bareRequest = (over: Row = {}) => fullRequest('check-bare-request', {
  LIMSPointOfCareDesc: 'Fake clinic one', LIMSSpecimenSourceCode: null, LIMSSpecimenSourceDesc: null,
  SpecimenDateTime: null, ReceivedDateTime: null, ClinicalInfo: null, ICD10ClinicalInfoCodes: null, Therapy: null,
  HL7PriorityCode: null, HL7SexCode: null, ...over,
});

/** A twin request row that matches `check-two-panels`. It has no taken time, so v1 holds the collected one. */
const twoPanelsRequest = (over: Row = {}) =>
  plainRequest('check-two-panels', { SpecimenDateTime: wall(2019, 3, 4, 7, 5), ...over });

/** A twin request row that matches `check-viral-load`. */
const viralRequest = (over: Row = {}) => plainRequest('check-viral-load', { LIMSPanelCode: 'FXPVL', LIMSPanelDesc: 'Made up viral load', ...over });

// ---- result rows ----

/** One twin result row. `over` sets the columns that differ from an empty row. */
function result(source: string, over: Row): Row {
  return {
    RequestID: id(source),
    OBRSetID: 1,
    OBXSetID: 1,
    OBXSubID: 1,
    LOINCCode: null,
    HL7ResultTypeCode: null,
    SIValue: null,
    SIUnits: null,
    SILoRange: 0,
    SIHiRange: 0,
    HL7AbnormalFlagCodes: null,
    DateTimeValue: null,
    CodedValue: null,
    ResultSemiquantitive: null,
    Note: null,
    LIMSObservationCode: null,
    LIMSObservationDesc: null,
    LIMSRptResult: null,
    LIMSRptUnits: null,
    LIMSRptFlag: null,
    LIMSRptRange: null,
    LIMSCodedValue: null,
    WorkUnits: null,
    CostUnits: null,
    ...over,
  };
}

const FULL = 'check-full-request';

/**
 * The three results of `check-full-request`, each matching, all under order row 1. `over` changes
 * one result by its parameter code; `null` drops it. `extra` adds rows after them.
 */
function fullResults(over: Record<string, Row | null> = {}, extra: Row[] = []): Row[] {
  const rows: Record<string, Row> = {
    FXN01: { OBXSetID: 1, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '12.5', HL7ResultTypeCode: 'V', SIValue: 12.5, SIUnits: 'zzunits', LIMSRptUnits: 'zzunits', LIMSRptRange: '0 - 1 made up', HL7AbnormalFlagCodes: 'H', LIMSRptFlag: 'H', SIHiRange: 1 },
    FXC01: { OBXSetID: 2, LIMSObservationCode: 'FXC01', LIMSObservationDesc: 'Made up coded', LIMSRptResult: 'Made up rod bacterium', LIMSCodedValue: 'FXECO', HL7ResultTypeCode: 'C', CodedValue: 'FXECO', ResultSemiquantitive: -1 },
    FXT01: { OBXSetID: 3, LIMSObservationCode: 'FXT01', LIMSObservationDesc: 'Made up text', LIMSRptResult: "ab'cd", HL7ResultTypeCode: 'R' },
  };
  const out: Row[] = [];
  for (const [code, row] of Object.entries(rows)) {
    const o = over[code];
    if (o === null) continue;
    out.push(result(FULL, { ...row, ...(o ?? {}) }));
  }
  return [...out, ...extra.map((e) => result(FULL, e))];
}

const TWO = 'check-two-panels';
/**
 * The four results of `check-two-panels`, each matching, keyed `<panel>/<code>/<OBX>`. FXP01 is
 * order row 1 and FXPCS order row 2, so each result's OBRSetID names its panel.
 */
function twoPanelsResults(over: Record<string, Row> = {}): Row[] {
  const rows: Record<string, Row> = {
    'FXP01/FXN01/1': { OBXSetID: 1, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '2.5', HL7ResultTypeCode: 'V' },
    'FXP01/FXN01/2': { OBXSetID: 2, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '-2.5', HL7ResultTypeCode: 'V' },
    'FXPCS/FXN02/1': { OBRSetID: 2, OBXSetID: 1, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: '0.006', HL7ResultTypeCode: 'V' },
    'FXPCS/FXN01/2': { OBRSetID: 2, OBXSetID: 2, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '-10.5', HL7ResultTypeCode: 'V' },
  };
  return Object.entries(rows).map(([k, row]) => result(TWO, { ...row, ...(over[k] ?? {}) }));
}
/** Both order rows of `check-two-panels`, one per panel. */
const twoPanelsRequests = (over: Row = {}) => [
  twoPanelsRequest(over),
  twoPanelsRequest({ OBRSetID: 2, LIMSPanelCode: 'FXPCS', LIMSPanelDesc: 'Made up upper case panel', ...over }),
];

const VIRAL = 'check-viral-load';
const vl = (over: Row) => result(VIRAL, over);
/**
 * The comment and the text result of `check-viral-load`, each matching. The text row is typed R,
 * a letter that is not T, so the check does not trust its bound-shaped text `< 40` as text.
 */
const viralBase = (text: Row = {}) => [
  vl({ OBXSetID: 1, LIMSObservationCode: 'SCOM', LIMSObservationDesc: 'Made up comment', LIMSRptResult: 'Taqman log interpretation', LIMSCodedValue: 'TLINT', HL7ResultTypeCode: 'C', CodedValue: 'TLINT' }),
  vl({ OBXSetID: 6, LIMSObservationCode: 'FXT01', LIMSObservationDesc: 'Made up text', LIMSRptResult: '< 40', HL7ResultTypeCode: 'R', ...text }),
];

// ---- the cases ----

const cases: CheckCase[] = [];
const add = (name: string, source: string, requests: Row[], results: Row[], pocFormat: PocFormat = 'facility_ward') =>
  cases.push({ name, source, pocFormat, requests, results });
/** A case on `check-full-request` whose twin request row changes `over`, with all three results matching. */
const full = (name: string, over: Row) => add(name, FULL, [fullRequest(FULL, over)], fullResults());
/** A case on `check-bare-request`, whose twin has `over` set and no results. */
const bare = (name: string, over: Row) => add(name, 'check-bare-request', [bareRequest(over)], []);

// Twin.
add('no-twin', FULL, [], []);
// The rows' RequestID differs from the computed key in letter case and trailing spaces. Its
// `found: true` is the plugin's rule, not an answer the toolchain computed: the toolchain's code
// leaves the lookup to SQL Server (openldr.ts:145). The rule comes from the databases' collation,
// Latin1_General_CI_AS on all three key columns (read from the real databases on 2026-11-16), and
// from SQL Server ignoring trailing spaces when it compares text. The script is handed the rows,
// so the check runs on them as found.
add('twin-key-other-case-and-spaces', FULL,
  [fullRequest(FULL, { RequestID: `TzDisa${SOURCE_LABS[FULL]!.toLowerCase()}  ` })],
  fullResults({}).map((r) => ({ ...r, RequestID: `TzDisa${SOURCE_LABS[FULL]!.toLowerCase()}  ` })));
// Given highest first: the check must still take OBRSetID 1, and gather panel codes from both.
add('two-order-rows-lowest-wins', FULL, [
  fullRequest(FULL, { OBRSetID: 2, LIMSPanelCode: 'FXP01', RequestingFacilityCode: 'FX009', LIMSSpecimenSourceCode: 'FXS09' }),
  fullRequest(FULL, { OBRSetID: 1, LIMSPanelCode: ' FXQ01 ', LIMSPanelDesc: 'Made up other panel' }),
], fullResults({ FXN01: { OBRSetID: 2 }, FXC01: { OBRSetID: 2 }, FXT01: { OBRSetID: 2 } }));
// The results sit under order row 2, whose panel is FXP01.
add('order-rows-panel-codes-deduplicated', FULL, [
  fullRequest(FULL, { OBRSetID: 1, LIMSPanelCode: 'FXQ01' }),
  fullRequest(FULL, { OBRSetID: 2, LIMSPanelCode: 'FXP01' }),
  fullRequest(FULL, { OBRSetID: 3, LIMSPanelCode: ' FXP01 ' }),
  fullRequest(FULL, { OBRSetID: 4, LIMSPanelCode: null }),
  fullRequest(FULL, { OBRSetID: 5, LIMSPanelCode: '   ' }),
], fullResults({ FXN01: { OBRSetID: 2 }, FXC01: { OBRSetID: 2 }, FXT01: { OBRSetID: 2 } }));

// Each request field: match, mismatch, only in the source, only in v1.
full('facility_code-match', {});
full('facility_code-mismatch', { RequestingFacilityCode: 'FX002' });
full('facility_code-only-source', { RequestingFacilityCode: null });
// no-test-rows has an empty location, so no facility and no ward.
add('facility_code-only-v1', 'no-test-rows', [plainRequest('no-test-rows', { LIMSPointOfCareDesc: null })], []);

full('facility_name-match', {});
full('facility_name-mismatch', { LIMSPointOfCareDesc: 'Other place~Fake ward two direct' });
// facility_name-only-source: the comparator forgives it. See facility-name-v1-dropped.
// location-not-found names a facility code the dictionary lacks, so no facility name.
add('facility_name-only-v1', 'location-not-found', [plainRequest('location-not-found', { RequestingFacilityCode: 'FX999', LIMSPointOfCareDesc: 'Fake clinic one~FW09' })], []);

full('ward-match', {});
full('ward-mismatch', { LIMSPointOfCareDesc: 'Fake clinic one~Other room' });
// ward-only-source: the comparator forgives it. See ward-v1-dropped.
bare('ward-only-v1', { LIMSPointOfCareDesc: 'Fake clinic one~Fake ward two direct' });

full('panel_code-match', {});
// The results join to this order row, so they take its panel code too.
full('panel_code-mismatch', { LIMSPanelCode: 'FXQ09' });
full('panel_code-only-source', { LIMSPanelCode: null });
add('panel_code-only-v1', 'no-ordered-panels', [plainRequest('no-ordered-panels')],
  [result('no-ordered-panels', { LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '2', HL7ResultTypeCode: 'V' })]);

full('specimen_code-match', {});
full('specimen_code-mismatch', { LIMSSpecimenSourceCode: 'FXS02' });
full('specimen_code-only-source', { LIMSSpecimenSourceCode: null });
bare('specimen_code-only-v1', { LIMSSpecimenSourceCode: 'FXS01' });

full('taken_at-match', {});
full('taken_at-mismatch', { SpecimenDateTime: wall(2019, 3, 4, 11, 30) });
full('taken_at-only-source', { SpecimenDateTime: null });
bare('taken_at-only-v1', { SpecimenDateTime: wall(2019, 3, 4, 7, 0) });

full('collected_at-match', { SpecimenDateTime: wall(2019, 3, 4, 7, 5) });
full('collected_at-mismatch', { SpecimenDateTime: wall(2019, 3, 4, 11, 30) });
full('collected_at-only-source', { SpecimenDateTime: null });
bare('collected_at-only-v1', { SpecimenDateTime: wall(2019, 3, 4, 7, 5) });

full('received_at-match', {});
full('received_at-mismatch', { ReceivedDateTime: wall(2019, 3, 7, 10, 0) });
full('received_at-only-source', { ReceivedDateTime: null });
// received_at-only-v1: cannot happen. An empty first candidate turns only_v1 into a match
// (diff.ts:84-93). See received-at-no-source-value.

full('priority-match', {});
full('priority-mismatch', { HL7PriorityCode: 'S' });
full('priority-only-source', { HL7PriorityCode: null });
bare('priority-only-v1', { HL7PriorityCode: 'R' });

full('sex-match', {});
full('sex-mismatch', { HL7SexCode: 'M' });
full('sex-only-source', { HL7SexCode: null });
bare('sex-only-v1', { HL7SexCode: 'F' });

full('icd10-match', {});
full('icd10-mismatch', { ICD10ClinicalInfoCodes: 'A00.0' });
// icd10-only-source: the comparator forgives it. See icd10-v1-dropped.
bare('icd10-only-v1', { ICD10ClinicalInfoCodes: 'Z99.9' });

full('therapy-match', {});
full('therapy-mismatch', { Therapy: 'ZZXX' });
full('therapy-only-source', { Therapy: null });
bare('therapy-only-v1', { Therapy: 'ZZTH' });

full('clinical_info-match', {});
full('clinical_info-mismatch', { ClinicalInfo: 'unrelated words' });
full('clinical_info-only-source', { ClinicalInfo: null });
bare('clinical_info-only-v1', { ClinicalInfo: 'ZZNOT' });

// Forgiven at the request level (map table 5.3).
full('ward-v1-dropped', { LIMSPointOfCareDesc: 'Fake clinic one' });
full('facility-name-v1-dropped', { LIMSPointOfCareDesc: '~Fake ward two direct' });
full('icd10-v1-dropped', { ICD10ClinicalInfoCodes: null });
full('ward-substring', { LIMSPointOfCareDesc: 'Fake clinic one~ward two' });
full('clinical-info-substring', { ClinicalInfo: '[ZZNOT]' });
full('taken-at-v1-midnight', { SpecimenDateTime: wall(2019, 3, 4) });
// taken-from-index has a taken date with no time.
add('taken-at-source-date-only', 'taken-from-index', [plainRequest('taken-from-index', { SpecimenDateTime: wall(2019, 3, 4, 9, 45) })], []);
bare('received-at-no-source-value', { ReceivedDateTime: wall(2013, 2, 6) });
full('facility-code-v1-prefixed', { RequestingFacilityCode: ' disaFX001 ' });

// Second candidates.
full('taken-at-from-collected', { SpecimenDateTime: wall(2019, 3, 4, 7, 5) });
full('received-at-from-registered', { ReceivedDateTime: wall(2019, 3, 5, 8, 15) });
full('clinical-info-from-diagnosis', { ClinicalInfo: 'ZZDIA' });
full('therapy-from-therapy-text', { Therapy: 'MADE UP THERAPY TEXT' });
// Map 7.2: Taken is empty and the collected time differs, so the pair (0,0) says only_v1 and the
// mismatch of the second candidate never shows.
add('taken-at-later-mismatch-hidden', TWO, twoPanelsRequests({ SpecimenDateTime: wall(2019, 3, 4, 11, 30) }), twoPanelsResults());
// collected-date-all-ff has the collected text `11/10/65556 15:15`, a five-digit year, which takes
// the Date.parse path of toWallClock (comparators.ts:231-240). V8 accepts it. v1 matches neither
// source time, so the answer for that text is the one reported. The answer depends on TZ=UTC;
// the generator refuses to run without it.
add('collected-at-five-digit-year', 'collected-date-all-ff', [plainRequest('collected-date-all-ff', { SpecimenDateTime: wall(2019, 3, 4, 11, 30) })], []);

// Point of care.
full('poc-one-part', { LIMSPointOfCareDesc: 'Fake clinic one' });
full('poc-facility-ward', { LIMSPointOfCareDesc: 'Fake clinic one~Fake ward two direct' });
add('poc-district-facility-ward', FULL, [fullRequest(FULL, { LIMSPointOfCareDesc: 'Fake district~Fake clinic one~Fake ward two direct' })], fullResults(), 'district_facility_ward');
add('poc-district-two-parts', FULL, [fullRequest(FULL, { LIMSPointOfCareDesc: 'Fake district~Fake clinic one' })], fullResults(), 'district_facility_ward');
full('poc-control-byte-06', { LIMSPointOfCareDesc: '\x06Fake clinic one~Fake ward\x06 two direct\x06' });
full('poc-extra-tilde', { LIMSPointOfCareDesc: 'Fake clinic one~Fake ward two~direct' });

// Results.
const fullWith = (name: string, over: Record<string, Row | null>, extra: Row[] = []) =>
  add(name, FULL, [fullRequest(FULL)], fullResults(over, extra));
fullWith('results-all-match', {});
fullWith('result-number-within-half-percent', { FXN01: { LIMSRptResult: '12.46', SIValue: 12.46 } });
add('result-number-rounds-to-same-hundredth', TWO, twoPanelsRequests(), twoPanelsResults({ 'FXPCS/FXN02/1': { LIMSRptResult: '0.014' } }));
fullWith('result-number-rounds-to-same-whole', { FXN01: { LIMSRptResult: '12.9', SIValue: 12.9 } });
fullWith('result-number-too-far', { FXN01: { LIMSRptResult: '13.9', SIValue: 13.9 } });
// 2.5 against "3" fails the whole-number rule's 10% gap (0.5/3 is 16.7%). -2.5 against "-2"
// matches only because "-2" is a substring of "-2.5". So this case cannot show how .5 rounds.
add('result-half-needs-ten-percent-gap', TWO, twoPanelsRequests(), twoPanelsResults({ 'FXP01/FXN01/1': { LIMSRptResult: '3' }, 'FXP01/FXN01/2': { LIMSRptResult: '-2' } }));
// -10.5 and -10 round to the same whole number in JavaScript and are within a tenth of each other.
// "-10.0" is not a substring of "-10.5", so only the number rule can match.
add('result-half-rounds-up-within-a-tenth', TWO, twoPanelsRequests(), twoPanelsResults({ 'FXPCS/FXN01/2': { LIMSRptResult: '-10.0' } }));
fullWith('result-source-inside-v1-bound', { FXN01: { LIMSRptResult: '< 40', SIValue: null } });
add('result-v1-inside-source-bound', VIRAL, [viralRequest()], viralBase({ LIMSRptResult: '20', HL7ResultTypeCode: 'T' }));
// The text_value rule (result-mapping.ts:430-440) by type letter and value shape.
add('result-text-v1-number-typed-v', VIRAL, [viralRequest()], viralBase({ LIMSRptResult: '20', HL7ResultTypeCode: 'V' }));
add('result-text-v1-bound-typed-t', VIRAL, [viralRequest()], viralBase({ LIMSRptResult: '< 40', HL7ResultTypeCode: 'T' }));
add('result-text-v1-type-lower-case', VIRAL, [viralRequest()], viralBase({ LIMSRptResult: '< 40', HL7ResultTypeCode: ' t ' }));
fullWith('result-coded-description-match', { FXC01: { LIMSRptResult: 'MADE UP ROD BACTERIUM', LIMSCodedValue: 'ZZOTH' } });
fullWith('result-coded-raw-code-match', { FXC01: { LIMSRptResult: 'fxeco', LIMSCodedValue: 'fxeco' } });
fullWith('result-text-match', { FXT01: { LIMSRptResult: "AB'CD" } });
fullWith('result-text-mismatch', { FXT01: { LIMSRptResult: 'other words' } });
// Map 7.11: the source value 1 against v1 "10".
const pcs = 'panel-codes-case-and-hyphen';
add('result-one-matches-ten', pcs, [
  plainRequest(pcs, { LIMSPanelCode: 'FXPCS', LIMSPanelDesc: 'Made up upper case panel' }),
  plainRequest(pcs, { OBRSetID: 2, LIMSPanelCode: 'fxpcs', LIMSPanelDesc: 'Made up lower case panel' }),
  plainRequest(pcs, { OBRSetID: 3, LIMSPanelCode: 'FX-P1', LIMSPanelDesc: 'Made up hyphen panel' }),
], [
  result(pcs, { OBRSetID: 1, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '10', HL7ResultTypeCode: 'V' }),
  result(pcs, { OBRSetID: 2, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '2', HL7ResultTypeCode: 'V' }),
  result(pcs, { OBRSetID: 3, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: '3', HL7ResultTypeCode: 'V' }),
]);
// Map 7.10: v1 holds the parameter's description as its result.
fullWith('result-description-as-result', { FXN01: { LIMSRptResult: 'Made up count', SIValue: null } });
fullWith('result-backtick-apostrophe', { FXT01: { LIMSRptResult: 'ab`cd' } });
fullWith('result-only-in-source', { FXT01: null });
fullWith('result-only-in-v1', {}, [{ OBXSetID: 4, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: '7', SIValue: 7, HL7ResultTypeCode: 'V' }]);
// Map 7.12: two more v1 rows for the numeric parameter, both wrong.
fullWith('result-v1-overflow-rows', {}, [
  { OBXSetID: 1, OBXSubID: 2, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '99', HL7ResultTypeCode: 'V' },
  { OBXSetID: 1, OBXSubID: 3, LIMSObservationCode: 'FXN01', LIMSObservationDesc: 'Made up count', LIMSRptResult: '98', HL7ResultTypeCode: 'V' },
]);
// Map 4.3 step 4: the source's 2.5 is paired with v1's second row, the one that matches.
add('result-repeated-parameter-best-match', TWO, twoPanelsRequests(), twoPanelsResults({ 'FXP01/FXN01/1': { LIMSRptResult: '9' }, 'FXP01/FXN01/2': { LIMSRptResult: '2.5' } }));
// v1 rows flattenV1 drops (result-mapping.ts:733-777), one cause each.
fullWith('result-v1-blank-row-dropped', {}, [
  { OBXSetID: 4, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: '  ', HL7ResultTypeCode: 'V' },
]);
fullWith('result-v1-implausible-si-only-row-dropped', {}, [
  { OBXSetID: 4, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: null, LIMSCodedValue: '', SIValue: 2e-7 },
]);
fullWith('result-v1-row-without-code-dropped', {}, [
  { OBXSetID: 4, LIMSObservationCode: '  ', LIMSObservationDesc: 'Made up nothing', LIMSRptResult: '5', HL7ResultTypeCode: 'V' },
]);
fullWith('result-v1-zero-row-dropped', {}, [
  { OBXSetID: 4, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: '0.00', SIValue: 0, HL7ResultTypeCode: 'V' },
]);
fullWith('result-si-value-implausible', { FXN01: { LIMSRptResult: null, SIValue: 1.5e217 } });
fullWith('result-si-value-only', { FXN01: { LIMSRptResult: null, SIValue: 12.5 } });
// The plausibility window's edges (result-mapping.ts:726-731): both are inside, so the row is kept.
fullWith('result-si-value-at-lower-edge', { FXN01: { LIMSRptResult: null, SIValue: 1e-6 } });
fullWith('result-si-value-at-upper-edge', { FXN01: { LIMSRptResult: null, SIValue: 1e12 } });
// Map 7.14: bucket keys are case-sensitive. The numeric result sits under an order row whose
// panel code is the source's in lower case.
add('result-panel-code-other-case', FULL, [fullRequest(FULL), fullRequest(FULL, { OBRSetID: 2, LIMSPanelCode: 'fxp01' })],
  fullResults({ FXN01: { OBRSetID: 2 } }));
// A result whose OBRSetID has no order row: the toolchain's inner join drops it (map 7.17).
fullWith('result-row-with-no-order-row', {}, [
  { OBRSetID: 9, OBXSetID: 1, LIMSObservationCode: 'FXN02', LIMSObservationDesc: 'Made up ratio', LIMSRptResult: '7', SIValue: 7, HL7ResultTypeCode: 'V' },
]);
// Two order rows with different panels, given in reverse, and results under each in mixed order.
// FXN01 is under both panels, so each result must take the panel of its own order row.
add('result-takes-panel-of-its-own-order-row', TWO, [...twoPanelsRequests()].reverse(), (() => {
  const r = twoPanelsResults();
  return [r[3]!, r[0]!, r[2]!, r[1]!];
})());
add('twin-with-no-results', FULL, [fullRequest(FULL)], []);

// Below detection (result-diff.ts:287-334). check-viral-load has SCOM = TLINT, HIVVQ, HIVVM and
// HIVTM not entered, and HIVTL entered as zero.
const hiv = (source: string, obx: number, code: string, rpt: string, over: Row = {}) =>
  result(source, { OBXSetID: obx, LIMSObservationCode: code, LIMSObservationDesc: `Made up ${code.toLowerCase()}`, LIMSRptResult: rpt, HL7ResultTypeCode: 'V', ...over });
add('below-detection-v1-synthesised', VIRAL, [viralRequest()], [
  ...viralBase(), hiv(VIRAL, 2, 'HIVVQ', '< 40'), hiv(VIRAL, 3, 'HIVVM', '< 20'), hiv(VIRAL, 5, 'HIVTM', '< 20'),
]);
add('below-detection-source-zero', VIRAL, [viralRequest()], viralBase());
// No source panel has the comment, so the rule must not fire.
add('below-detection-no-comment', FULL, [fullRequest(FULL)], fullResults({}, [
  { OBXSetID: 4, LIMSObservationCode: 'HIVVQ', LIMSObservationDesc: 'Made up hivvq', LIMSRptResult: '< 40', HL7ResultTypeCode: 'V' },
]));
// The comment is on FXPVL, the v1 row on order row 2, panel FXP01: the rule must not fire for it.
add('below-detection-other-panel', VIRAL, [viralRequest(), viralRequest({ OBRSetID: 2, LIMSPanelCode: 'FXP01', LIMSPanelDesc: 'Fake panel one' })], [
  ...viralBase(), hiv(VIRAL, 1, 'HIVVQ', '< 40', { OBRSetID: 2 }),
]);
// check-viral-load-other-triggers has four panels, one per order row: FXPVL (VCOM = TLINT),
// FXP01 (VCOM = tlint), FXPCS (VCOM = TLINX) and FX-P1 (XCOM = TLINT). Every case gives v1 the
// four comment rows and one v1-only "< 40" row under one panel, for a parameter that panel does
// not hold in the source. The panel decides whether the rule forgives it.
// Two shapes of the rule have no case. A comment whose value starts "taqman log" without the
// code TLINT needs a dictionary description: a result slot holds 5 bytes, and only a parameter
// dictionary row lets a comment description or a text row replace it (orderitem.ts:117-150). A
// new dictionary row would change every existing fixture. And a comment that is present but not
// resulted cannot be stored for a coded result: for a coded type the decoder calls a result
// resulted when its value is not empty (orderitem.ts:57), so a raw code is always resulted.
const VLT = 'check-viral-load-other-triggers';
const vltRequests = () => [
  plainRequest(VLT, { LIMSPanelCode: 'FXPVL', LIMSPanelDesc: 'Made up viral load' }),
  plainRequest(VLT, { OBRSetID: 2 }),
  plainRequest(VLT, { OBRSetID: 3, LIMSPanelCode: 'FXPCS', LIMSPanelDesc: 'Made up upper case panel' }),
  plainRequest(VLT, { OBRSetID: 4, LIMSPanelCode: 'FX-P1', LIMSPanelDesc: 'Made up hyphen panel' }),
];
const vltComment = (obr: number, code: string, coded: string) => result(VLT, {
  OBRSetID: obr, OBXSetID: 1, LIMSObservationCode: code, LIMSObservationDesc: 'Made up comment', LIMSRptResult: coded,
  LIMSCodedValue: coded, CodedValue: coded, HL7ResultTypeCode: 'C',
});
const vltCase = (name: string, obr: number, param: string) => add(name, VLT, vltRequests(), [
  vltComment(1, 'VCOM', 'TLINT'),
  vltComment(2, 'VCOM', 'tlint'),
  vltComment(3, 'VCOM', 'TLINX'),
  vltComment(4, 'XCOM', 'TLINT'),
  hiv(VLT, 2, param, '< 40', { OBRSetID: obr }),
]);
// VCOM with raw TLINT is a trigger, as SCOM is.
vltCase('below-detection-vcom', 1, 'HIVVQ');
// The raw code is trimmed and upper-cased, so tlint is the trigger too.
vltCase('below-detection-raw-code-lower-case', 2, 'HIVVQ');
// A raw code that is not TLINT: the rule must not fire.
vltCase('below-detection-raw-code-not-tlint', 3, 'HIVVQ');
// TLINT under a comment code other than SCOM or VCOM: the rule must not fire.
vltCase('below-detection-other-comment-code', 4, 'HIVVM');

// Odd text: JavaScript's trim strips U+00A0 and U+FEFF but not U+0085, and toLowerCase is full
// Unicode lower-casing. The source's diagnosis text ends in U+00E9.
full('text-nbsp-and-feff-ends', { HL7SexCode: ' F﻿' });
full('text-u0085-end', { HL7SexCode: 'F\u0085' });
full('text-unicode-case', { ClinicalInfo: 'MADE UP DIAGNOSIS É' });

/**
 * Throws unless every request row has exactly the 36 selected columns, all real `Requests`
 * columns, every result row exactly the `LabResults` columns, and every name is new.
 */
function validate(list: CheckCase[]): CheckCase[] {
  const names = new Set<string>();
  const same = (row: Row, cols: readonly string[]) =>
    Object.keys(row).length === cols.length && cols.every((c) => c in row);
  if (!REQUEST_COLUMNS.every((c) => (REQUESTS_TABLE as readonly string[]).includes(c))) throw new Error('a selected column is not in Requests');
  if (REQUEST_COLUMNS.length !== 36 || RESULT_COLUMNS.length !== 24) throw new Error('the column lists are not 36 and 24');
  for (const c of list) {
    if (names.has(c.name)) throw new Error(`two cases are named ${c.name}`);
    names.add(c.name);
    if (!(c.source in SOURCE_LABS)) throw new Error(`${c.name}: no lab for source ${c.source}`);
    for (const r of c.requests) if (!same(r, REQUEST_COLUMNS)) throw new Error(`${c.name}: a request row lacks a column or has an extra one`);
    for (const r of c.results) if (!same(r, RESULT_COLUMNS)) throw new Error(`${c.name}: a result row lacks a column or has an extra one`);
  }
  return list;
}

export const checkCases: CheckCase[] = validate(cases);
