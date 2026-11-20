import { addRules, decodeProblems, fromDecodeOptions, fromOptions, KINDS, kindOf, problems, toDecodeOptions, toOptions, withRole, type DecodeForm, type OptionsForm } from './options';

const empty: OptionsForm = { role: 'source', kind: 'lab-system', dataDb: '', globalDb: '', dictDb: '', v1Db: '', requestIdPrefix: '', database: '', hasPatients: true, hasAst: true };
const ref = (over: Partial<OptionsForm> = {}): OptionsForm => ({ ...empty, role: 'reference', kind: 'openldr-v1', ...over });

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

  it('sends only the fields that were filled in, trimmed, after role and kind (P6)', () => {
    expect(toOptions({ ...empty, dataDb: ' D1 ', globalDb: '', dictDb: 'K' })).toEqual({ role: 'source', kind: 'lab-system', dataDb: 'D1', dictDb: 'K' });
    expect(toOptions(empty)).toEqual({ role: 'source', kind: 'lab-system' });
  });

  it('reads a stored run back into the form and ignores keys it does not know', () => {
    expect(fromOptions({ dataDb: 'D1', other: 'x' })).toEqual({ ...empty, dataDb: 'D1' });
    expect(fromOptions({})).toEqual(empty);
  });

  it('leaves an empty field out', () => expect(toOptions({ ...empty, globalDb: 'G1' })).toEqual({ role: 'source', kind: 'lab-system', globalDb: 'G1' }));
  it('reports a name with a space', () => expect(problems({ ...empty, dataDb: 'a b' })).toEqual({ dataDb: 'problem.dbName' }));
});

describe('the role of a source or reference', () => {
  it('a source ignores the reference fields', () => {
    expect(toOptions({ ...empty, v1Db: 'V1', requestIdPrefix: 'TZ' })).toEqual({ role: 'source', kind: 'lab-system' });
    expect(problems({ ...empty, v1Db: 'a-b' })).toEqual({});
  });

  it('a reference sends role, kind, the prefix and v1Db when filled, and none of the source names', () => {
    expect(toOptions(ref({ requestIdPrefix: 'TZDISA', v1Db: ' OpenLDRData ', dataDb: 'D1' })))
      .toEqual({ role: 'reference', kind: 'openldr-v1', requestIdPrefix: 'TZDISA', v1Db: 'OpenLDRData' });
    expect(toOptions(ref({ requestIdPrefix: 'TZDISA' }))).toEqual({ role: 'reference', kind: 'openldr-v1', requestIdPrefix: 'TZDISA' });
  });

  it('a reference prefix is empty or up to 32 letters or digits, as the plugin takes it', () => {
    // Empty: a site whose v1 stored bare lab numbers. Every v1 request is read.
    expect(problems(ref())).toEqual({});
    expect(toOptions(ref())).toEqual({ role: 'reference', kind: 'openldr-v1' });
    expect(problems(ref({ requestIdPrefix: 'TZ-1' }))).toEqual({ requestIdPrefix: 'problem.refPrefix' });
    expect(problems(ref({ requestIdPrefix: 'a'.repeat(33) }))).toEqual({ requestIdPrefix: 'problem.refPrefix' });
    expect(problems(ref({ requestIdPrefix: 'a'.repeat(32) }))).toEqual({});
    // The source names are not checked for a reference: they are not sent.
    expect(problems(ref({ requestIdPrefix: 'TZ', dataDb: 'a b' }))).toEqual({});
    expect(problems(ref({ requestIdPrefix: 'TZ', v1Db: 'a b' }))).toEqual({ v1Db: 'problem.dbName' });
  });

  it('reads a stored reference back, and any other role as a source', () => {
    expect(fromOptions({ role: 'reference', requestIdPrefix: 'TZ', v1Db: 'V1' })).toEqual(ref({ requestIdPrefix: 'TZ', v1Db: 'V1' }));
    expect(fromOptions({ role: 'x' }).role).toBe('source');
  });
});

// P6: the operator's model. A connector is a source or the reference, each of a kind. The page
// sends role, kind, then the kind's own options. The rules for what can be added follow the
// sources and the reference already on the site.
describe('sources and one reference (P6)', () => {
  it('sends role and kind first, then the filled fields, for a source and for the reference', () => {
    const source = toOptions({ ...empty, dataDb: ' D1 ' });
    expect(source).toEqual({ role: 'source', kind: 'lab-system', dataDb: 'D1' });
    expect(Object.keys(source)).toEqual(['role', 'kind', 'dataDb']);
    expect(toOptions(empty)).toEqual({ role: 'source', kind: 'lab-system' });
    const reference = toOptions(ref({ requestIdPrefix: 'TZDISA', v1Db: 'Old' }));
    expect(Object.keys(reference)).toEqual(['role', 'kind', 'v1Db', 'requestIdPrefix']);
    expect(reference).toEqual({ role: 'reference', kind: 'openldr-v1', v1Db: 'Old', requestIdPrefix: 'TZDISA' });
  });

  it('reads a row made before kinds existed as Lab system for a source and OpenLDR v1 for a reference', () => {
    expect(kindOf({ dataDb: 'D1' })).toBe('lab-system');
    expect(kindOf({ role: 'source' })).toBe('lab-system');
    expect(kindOf({ role: 'reference', requestIdPrefix: 'TZ' })).toBe('openldr-v1');
    expect(kindOf({ role: 'source', kind: 'openldr-v1' })).toBe('openldr-v1');
    expect(kindOf({ role: 'reference', kind: 'nonsense' })).toBe('openldr-v1');
    expect(fromOptions({}).kind).toBe('lab-system');
    expect(fromOptions({ role: 'reference', requestIdPrefix: 'TZ' }).kind).toBe('openldr-v1');
  });

  it('offers a source both kinds and a reference OpenLDR v1 only', () => {
    expect(KINDS.source).toEqual(['lab-system', 'openldr-v1']);
    expect(KINDS.reference).toEqual(['openldr-v1']);
  });

  it('on an empty site, allows a reference and an OpenLDR v1 source (P8)', () => {
    expect(addRules([])).toEqual({ reference: null, v1Source: null });
    // A lab-system source on the site does not stop an OpenLDR v1 one.
    expect(addRules([{ options: { role: 'source', kind: 'lab-system' } }]).v1Source).toBeNull();
  });

  it('with a reference, refuses a second one and an OpenLDR v1 source, and says why', () => {
    const rows: Array<{ options: Record<string, string> }> = [{ options: { dataDb: 'D1' } }, { options: { role: 'reference', requestIdPrefix: 'TZ' } }];
    expect(addRules(rows)).toEqual({ reference: 'options.why.hasReference', v1Source: 'options.why.referenceExists' });
  });

  it('with an OpenLDR v1 source, refuses a reference and says why', () => {
    expect(addRules([{ options: { role: 'source', kind: 'openldr-v1' } }]).reference).toBe('options.why.v1Source');
    // A source of no kind is a lab system, so it refuses nothing.
    expect(addRules([{ options: { role: 'source' } }]).reference).toBeNull();
  });
});

// P8: OpenLDR v1 as a source kind. CE accepts a read's options as text only, so a switch goes as
// "true" or "false", never as a boolean (`src/options.rs`, `switch`).
describe('an OpenLDR v1 source (P8)', () => {
  const v1 = (over: Partial<OptionsForm> = {}): OptionsForm => ({ ...empty, kind: 'openldr-v1', ...over });

  it('sends role, kind, the database only when filled, then both switches as text', () => {
    const sent = toOptions(v1({ database: ' V1Data ' }));
    expect(sent).toEqual({ role: 'source', kind: 'openldr-v1', database: 'V1Data', hasPatients: 'true', hasAst: 'true' });
    expect(Object.keys(sent)).toEqual(['role', 'kind', 'database', 'hasPatients', 'hasAst']);
    expect(Object.keys(toOptions(v1()))).toEqual(['role', 'kind', 'hasPatients', 'hasAst']);
  });

  it('sends each of the four switch combinations, with and without a database name', () => {
    for (const database of ['', 'V1Data']) {
      for (const hasPatients of [true, false]) {
        for (const hasAst of [true, false]) {
          expect(toOptions(v1({ database, hasPatients, hasAst }))).toEqual({
            role: 'source', kind: 'openldr-v1', ...(database ? { database } : {}), hasPatients: String(hasPatients), hasAst: String(hasAst),
          });
          for (const v of Object.values(toOptions(v1({ database, hasPatients, hasAst })))) expect(typeof v).toBe('string');
        }
      }
    }
  });

  it('sends none of the lab-system names or the reference fields', () => {
    expect(toOptions(v1({ dataDb: 'D', globalDb: 'G', dictDb: 'K', v1Db: 'V', requestIdPrefix: 'TZ' }))).toEqual({ role: 'source', kind: 'openldr-v1', hasPatients: 'true', hasAst: 'true' });
  });

  it('sends none of the OpenLDR v1 fields for a lab system', () => {
    expect(toOptions({ ...empty, database: 'V1Data', hasPatients: false, hasAst: false })).toEqual({ role: 'source', kind: 'lab-system' });
  });

  it('checks the database name as the plugin does, and checks nothing else for this kind', () => {
    expect(problems(v1())).toEqual({});
    expect(problems(v1({ database: 'OpenLDR_Data1' }))).toEqual({});
    expect(problems(v1({ database: 'a b' }))).toEqual({ database: 'problem.dbName' });
    expect(problems(v1({ database: 'a'.repeat(65) }))).toEqual({ database: 'problem.dbName' });
    expect(problems(v1({ dataDb: 'a b' }))).toEqual({});
  });

  it('reads a stored source back, with both switches on unless they are false', () => {
    expect(fromOptions({ role: 'source', kind: 'openldr-v1', database: 'V1Data', hasPatients: false } as never))
      .toEqual(v1({ database: 'V1Data', hasPatients: false }));
    expect(fromOptions({ role: 'source', kind: 'openldr-v1' })).toEqual(v1());
    // A host that keeps option values as text gives the same form.
    expect(fromOptions({ role: 'source', kind: 'openldr-v1', hasAst: 'false', hasPatients: 'true' })).toEqual(v1({ hasAst: false }));
    // What the page sent comes back the same.
    const form = v1({ database: 'V1Data', hasPatients: false });
    expect(fromOptions(toOptions(form))).toEqual(form);
  });

  it('a change to the role or the kind keeps what was typed for the other', () => {
    expect(withRole(v1({ database: 'V1Data' }), 'reference').database).toBe('V1Data');
  });

  it('sends the time zone only, with the kind, for a check on it', () => {
    expect(toDecodeOptions(good, 'openldr-v1')).toEqual({ kind: 'openldr-v1', tz: '+03:00' });
    expect(Object.keys(toDecodeOptions(good, 'openldr-v1'))).toEqual(['kind', 'tz']);
    // A lab-system source sends what it did, and no kind.
    expect(toDecodeOptions(good, 'lab-system')).toEqual(toDecodeOptions(good));
    expect(toDecodeOptions(good)).not.toHaveProperty('kind');
  });

  it('checks only the time zone for a check on it', () => {
    const bare: DecodeForm = { site: 'nowhere', labCode: '', labName: '', tz: '+03:00', requestIdPrefix: 'é', pocFormat: 'x' };
    expect(decodeProblems(bare, 'openldr-v1')).toEqual({});
    expect(decodeProblems({ ...bare, tz: '' }, 'openldr-v1')).toEqual({ tz: 'problem.tz' });
    expect(Object.keys(decodeProblems(bare))).toEqual(['site', 'labCode', 'requestIdPrefix', 'pocFormat']);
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
