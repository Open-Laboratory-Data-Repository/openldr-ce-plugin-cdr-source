import { decodeProblems, fromDecodeOptions, fromOptions, problems, toDecodeOptions, toOptions, type DecodeForm, type OptionsForm } from './options';

const empty: OptionsForm = { role: 'source', dataDb: '', globalDb: '', dictDb: '', v1Db: '', requestIdPrefix: '' };
const ref = (over: Partial<OptionsForm> = {}): OptionsForm => ({ ...empty, role: 'reference', ...over });

describe('database name options', () => {
  it('accepts empty fields and plain names', () => {
    expect(problems(empty)).toEqual({});
    expect(problems({ ...empty, dataDb: 'Data_1', globalDb: 'G', dictDb: 'a'.repeat(64) })).toEqual({});
  });

  it('names each wrong field with its message key', () => {
    expect(problems({ ...empty, dataDb: 'a-b', globalDb: 'ok', dictDb: 'a'.repeat(65) }))
      .toEqual({ dataDb: 'problem.dbName', dictDb: 'problem.dbName' });
    expect(problems({ ...empty, globalDb: "x'; DROP" })).toEqual({ globalDb: 'problem.dbName' });
  });

  it('sends only the fields that were filled in, trimmed', () => {
    expect(toOptions({ ...empty, dataDb: ' D1 ', globalDb: '', dictDb: 'K' })).toEqual({ dataDb: 'D1', dictDb: 'K' });
    expect(toOptions(empty)).toEqual({});
  });

  it('reads a stored run back into the form and ignores keys it does not know', () => {
    expect(fromOptions({ dataDb: 'D1', other: 'x' })).toEqual({ ...empty, dataDb: 'D1' });
    expect(fromOptions({})).toEqual(empty);
  });

  it('leaves an empty field out', () => expect(toOptions({ ...empty, globalDb: 'G1' })).toEqual({ globalDb: 'G1' }));
  it('reports a name with a space', () => expect(problems({ ...empty, dataDb: 'a b' })).toEqual({ dataDb: 'problem.dbName' }));
});

describe('what this copy is', () => {
  it('a source copy never sends a role, and ignores the reference fields', () => {
    expect(toOptions({ ...empty, v1Db: 'V1', requestIdPrefix: 'TZ' })).toEqual({});
    expect(problems({ ...empty, v1Db: 'a-b' })).toEqual({});
  });

  it('a reference copy sends role, the prefix and v1Db when filled, and none of the source names', () => {
    expect(toOptions(ref({ requestIdPrefix: 'TZDISA', v1Db: ' OpenLDRData ', dataDb: 'D1' })))
      .toEqual({ role: 'reference', requestIdPrefix: 'TZDISA', v1Db: 'OpenLDRData' });
    expect(toOptions(ref({ requestIdPrefix: 'TZDISA' }))).toEqual({ role: 'reference', requestIdPrefix: 'TZDISA' });
  });

  it('a reference copy needs a prefix of 1 to 32 letters or digits, as the plugin does', () => {
    expect(problems(ref())).toEqual({ requestIdPrefix: 'problem.refPrefix' });
    expect(problems(ref({ requestIdPrefix: 'TZ-1' }))).toEqual({ requestIdPrefix: 'problem.refPrefix' });
    expect(problems(ref({ requestIdPrefix: 'a'.repeat(33) }))).toEqual({ requestIdPrefix: 'problem.refPrefix' });
    expect(problems(ref({ requestIdPrefix: 'a'.repeat(32) }))).toEqual({});
    // The source names are not checked for a reference copy: they are not sent.
    expect(problems(ref({ requestIdPrefix: 'TZ', dataDb: 'a b' }))).toEqual({});
    expect(problems(ref({ requestIdPrefix: 'TZ', v1Db: 'a b' }))).toEqual({ v1Db: 'problem.dbName' });
  });

  it('reads a stored reference copy back, and any other role as a source copy', () => {
    expect(fromOptions({ role: 'reference', requestIdPrefix: 'TZ', v1Db: 'V1' })).toEqual(ref({ requestIdPrefix: 'TZ', v1Db: 'V1' }));
    expect(fromOptions({ role: 'x' }).role).toBe('source');
  });
});

const good: DecodeForm = { site: 'tanzania', labCode: 'TDS', labName: '', tz: '+03:00', requestIdPrefix: 'TZDISA', pocFormat: 'facility_ward' };

describe('decode options for a check', () => {
  it('sends the names the plugin reads, trimmed, and labName only when filled', () => {
    expect(toDecodeOptions({ ...good, labCode: ' TDS ' }))
      .toEqual({ site: 'tanzania', labCode: 'TDS', tz: '+03:00', requestIdPrefix: 'TZDISA', poc_format: 'facility_ward' });
    expect(toDecodeOptions({ ...good, labName: ' Main lab ' }).labName).toBe('Main lab');
  });

  it('accepts what the plugin accepts', () => {
    expect(decodeProblems(good)).toEqual({});
    expect(decodeProblems({ ...good, tz: 'Z', requestIdPrefix: '', pocFormat: 'district_facility_ward' })).toEqual({});
    expect(decodeProblems({ ...good, labCode: 'a'.repeat(64), requestIdPrefix: 'a b'.padEnd(32, 'x') })).toEqual({});
  });

  it('refuses what the plugin refuses, each under its own field', () => {
    expect(decodeProblems({ ...good, site: 'nowhere' })).toEqual({ site: 'problem.site' });
    expect(decodeProblems({ ...good, labCode: '  ' })).toEqual({ labCode: 'problem.labCode' });
    expect(decodeProblems({ ...good, labCode: 'a'.repeat(65) })).toEqual({ labCode: 'problem.labCode' });
    for (const tz of ['', '+3:00', '03:00', 'EAT', '+03:00 ']) {
      expect(decodeProblems({ ...good, tz })).toEqual({ tz: 'problem.tz' });
    }
    expect(decodeProblems({ ...good, requestIdPrefix: 'a'.repeat(33) })).toEqual({ requestIdPrefix: 'problem.decodePrefix' });
    expect(decodeProblems({ ...good, requestIdPrefix: 'é' })).toEqual({ requestIdPrefix: 'problem.decodePrefix' });
    expect(decodeProblems({ ...good, pocFormat: 'x' })).toEqual({ pocFormat: 'problem.pocFormat' });
  });

  it('reads a stored run back, with the defaults for what it does not name', () => {
    expect(fromDecodeOptions({ labCode: 'TDS', tz: 'Z', poc_format: 'district_facility_ward', other: 'x' }))
      .toEqual({ site: 'tanzania', labCode: 'TDS', labName: '', tz: 'Z', requestIdPrefix: '', pocFormat: 'district_facility_ward' });
  });
});
