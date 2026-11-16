// Run with: node --test tools/real-data-check/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { writeRunFile } from './outputs.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const program = join(here, 'compare.py');

const temps = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cdr-compare-'));
  temps.push(d);
  return d;
};
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

const NOW = '2026-01-01T00:00:00.000Z';
const OPTIONS = { site: 'tanzania' };

/** A made-up run of one request on which both sides agree. `run` is what run.json holds, or null for none. */
function folder(run) {
  const d = temp();
  const stages = { request: { a: 1 }, observations: { kept: [] }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } };
  const line = JSON.stringify({ key: 'ZZFIX00001', stages }) + '\n';
  writeFileSync(join(d, 'ts.ndjson'), line);
  writeFileSync(join(d, 'rs.ndjson'), line);
  if (run !== null) writeFileSync(join(d, 'run.json'), JSON.stringify(run) + '\n');
  return d;
}

const compare = (d) => spawnSync('python3', [program, d], { encoding: 'utf8' });

test('a run where the toolchain failed on no request passes', () => {
  const r = compare(folder({ now: NOW, options: OPTIONS, failed: 0 }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /failed in the toolchain: 0/);
  assert.match(r.stdout, /result: pass/);
});

test('a run where the toolchain failed on a request fails', () => {
  const r = compare(folder({ now: NOW, options: OPTIONS, failed: 2 }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /failed in the toolchain: 2/);
  assert.match(r.stdout, /result: FAIL/);
});

test('a run.json with no failed count fails', () => {
  for (const run of [{ now: NOW, options: OPTIONS }, { now: NOW, options: OPTIONS, failed: 'none' }, { now: NOW, options: OPTIONS, failed: -1 }]) {
    const r = compare(folder(run));
    assert.equal(r.status, 1, JSON.stringify(run));
    assert.match(r.stdout, /run\.json has no failed count/);
  }
});

test('a missing or unreadable run.json fails', () => {
  assert.equal(compare(folder(null)).status, 1);
  const d = folder(null);
  writeFileSync(join(d, 'run.json'), 'not json');
  const r = compare(d);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /run\.json has no failed count/);
});

test('writeRunFile writes the clock, the options and the failed count', () => {
  const path = join(temp(), 'run.json');
  writeRunFile(path, { now: NOW, options: OPTIONS, failed: 3 });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { now: NOW, options: OPTIONS, failed: 3 });
});

/**
 * A made-up run. `requests` is a list of { key, ts, rs, births } where `ts` and `rs` are the
 * payload stage and request stage values for that request, and `births` the number of birth rows.
 */
function runOf(requests, { stage = 'payload' } = {}) {
  const d = temp();
  const base = { request: { a: 1 }, observations: { kept: [] }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } };
  const lines = (side) =>
    requests.map((r) => JSON.stringify({ key: r.key, stages: { ...base, [stage]: r[side] } }) + '\n').join('');
  writeFileSync(join(d, 'ts.ndjson'), lines('ts'));
  writeFileSync(join(d, 'rs.ndjson'), lines('rs'));
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  const raw = requests.map((r) => JSON.stringify({ key: r.key, rows: { births: Array(r.births ?? 0).fill({}) } }) + '\n').join('');
  writeFileSync(join(d, 'raw.ndjson'), raw);
  return d;
}

const allowedFile = (entries) => {
  const f = join(temp(), 'allowed-differences.json');
  writeFileSync(f, JSON.stringify(entries));
  return f;
};

const compareWith = (d, allowed) => spawnSync('python3', [program, d, ...(allowed ? ['--allowed', allowed] : [])], { encoding: 'utf8' });

test('a difference listed in the allowed file whose rule holds counts as allowed and the run passes', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { t: 'bacteria' }, rs: { t: 'fungus' } }]);
  const r = compareWith(d, allowedFile([{ fault: 'organism-stems', stage: 'payload', paths: ['.t'] }]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed organism-stems: requests 1, fields 1/);
  assert.match(r.stdout, /result: pass/);
});

test('a request that also differs at a path that is not allowed is different', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { t: 'bacteria', q: 1 }, rs: { t: 'fungus', q: 2 } }]);
  const r = compareWith(d, allowedFile([{ fault: 'organism-stems', stage: 'payload', paths: ['.t'] }]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed organism-stems: requests 0, fields 0/);
  assert.match(r.stdout, /fields different: 2/);
  assert.match(r.stdout, /differs 1 of 1  \.q /);
  assert.match(r.stdout, /result: FAIL/);
});

test('with no allowed file the same difference fails', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { t: 'bacteria' }, rs: { t: 'fungus' } }]);
  const r = compareWith(d, null);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /allowed /);
  assert.match(r.stdout, /result: FAIL/);
});

test('a list index in a differing path matches the generic path in the allowed file', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { l: [{ v: 'bacteria' }, { v: 'bacteria' }] }, rs: { l: [{ v: 'bacteria' }, { v: 'parasite' }] } }]);
  const r = compareWith(d, allowedFile([{ fault: 'organism-stems', stage: 'payload', paths: ['.l[].v'] }]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed organism-stems: requests 1, fields 1/);
});

test('a list that gains an item differs at its [#len] and [] paths, not at its own path', () => {
  const fhir = (given) => ({ resources: [{ resourceType: 'Patient', name: [{ family: 'F', given }] }] });
  const d = runOf([{ key: 'ZZFIX00001', ts: fhir(['A']), rs: fhir(['A', 'B']) }], { stage: 'fhir' });
  const list = '.resources[].name[].given';
  const ok = compareWith(d, allowedFile([{ fault: 'middle-name', stage: 'fhir', paths: [`${list}[#len]`, `${list}[]`] }]));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed middle-name: requests 1, fields 2/);
  const own = compareWith(d, allowedFile([{ fault: 'middle-name', stage: 'fhir', paths: [list] }]));
  assert.equal(own.status, 1, own.stdout + own.stderr);
  assert.match(own.stdout, /allowed middle-name: requests 0, fields 0/);
  assert.match(own.stdout, /result: FAIL/);
});

test('an allowed entry for another stage does not apply', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { t: 'bacteria' }, rs: { t: 'fungus' } }]);
  const r = compareWith(d, allowedFile([{ fault: 'organism-stems', stage: 'audit', paths: ['.t'] }]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test('an allowed file that is not a list of entries is an error', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x' }, rs: { p: 'x' } }]);
  for (const bad of [{}, [{ fault: 'x' }], [{ fault: 'x', stage: 'payload', paths: 'p' }], [{ fault: 1, stage: 'payload', paths: [] }]]) {
    const r = compareWith(d, allowedFile(bad));
    assert.equal(r.status, 2, JSON.stringify(bad) + r.stdout + r.stderr);
  }
  assert.equal(compareWith(d, join(temp(), 'missing.json')).status, 2);
  const f = join(temp(), 'a.json');
  writeFileSync(f, 'not json');
  assert.equal(compareWith(d, f).status, 2);
});

test('the known two-birth-rows case is counted apart and the other request still fails the run', () => {
  const d = runOf(
    [
      { key: 'ZZFIX00001', ts: { DobAge: 1 }, rs: { DobAge: 2 }, births: 2 },
      { key: 'ZZFIX00002', ts: { DobAge: 1 }, rs: { DobAge: 2 }, births: 1 },
    ],
    { stage: 'request' },
  );
  const r = compareWith(d, null);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /requests known, two birth rows: 1/);
  assert.match(r.stdout, /fields different: 1/);
});

// ---- the value rule of each fault ----

/** The branch's own allowed file. */
const ownAllowed = join(here, 'allowed-differences.json');

/**
 * Writes a made-up <dir>/dict.json. One parameter row per { code, context }: a 122-byte record
 * with the code at bytes 4 to 10, NUL after it, and the context at byte 121.
 */
function writeDict(d, params) {
  const parameters = params.map(({ code, context }) => {
    const record = Buffer.alloc(122);
    record.write(code, 4, 'latin1');
    record[121] = context;
    return { CODE: code, PARMDICT_STATUS: record.toString('base64') };
  });
  writeFileSync(join(d, 'dict.json'), JSON.stringify({ parameters }));
}

/** runOf, with a dict.json that holds FXC10 at context 10 and FXN01 at context 0. */
function runWithDict(requests, options) {
  const d = runOf(requests, options);
  writeDict(d, [{ code: 'FXC10', context: 10 }, { code: 'FXN01', context: 0 }]);
  return d;
}

test('the review evidence: a result value that changed for no fault fails with the own allowed file', () => {
  const result = (value, number) => ({ lab_results: [{ observation_code: { concept_code: 'FXN01' }, result_value: value, numeric_value: number }] });
  const d = runWithDict([{ key: 'ZZFIX00001', ts: result('4.5', null), rs: result('999', 999) }]);
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed context-9-to-13: requests 0, fields 0/);
  assert.match(r.stdout, /allowed exponent-zeros: requests 0, fields 0/);
  assert.match(r.stdout, /fields different: 2/);
  assert.match(r.stdout, /differs 1 of 1  \.lab_results\[\]\.result_value /);
  assert.match(r.stdout, /result: FAIL/);
});

test('exponent-zeros: the plugin text with the exponent zeros removed is the tool text', () => {
  const obs = (v) => ({ all: [{ valueStr: v }], kept: [{ valueStr: v }] });
  const d = runWithDict([{ key: 'ZZFIX00001', ts: obs('1.0000000150474662e+3'), rs: obs('1.0000000150474662e+30') }], { stage: 'observations' });
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed exponent-zeros: requests 1, fields 2/);
  const bad = runWithDict([{ key: 'ZZFIX00001', ts: obs('1.5e+1'), rs: obs('1.5e+20') }], { stage: 'observations' });
  assert.equal(compareWith(bad, ownAllowed).status, 1);
});

const LONG = 'Sun May 06 1990 00:00:00 GMT+0000 (Coordinated Universal Time)';
const UNSET_OLD = 'outside plausible range — likely uninitialised-float garbage from a misdecoded DISA blob slot.';
const UNSET_NEW = 'outside the plausible range. The source record likely holds an unset number here.';

test('neutral-messages: one old clause becomes its new clause, with the exponent fix in the same message', () => {
  const audit = (m) => ({ anomalies: [{ message: m }] });
  const ts = audit(`Numeric observation "FXN01" has value 1.5e+1 ${UNSET_OLD}`);
  const rs = audit(`Numeric observation "FXN01" has value 1.5e+10 ${UNSET_NEW}`);
  const r = compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs }], { stage: 'audit' }), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed neutral-messages: requests 1, fields 1/);
  const other = audit(`Numeric observation "FXN02" has value 1.5e+10 ${UNSET_NEW}`);
  const bad = compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs: other }], { stage: 'audit' }), ownAllowed);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /allowed neutral-messages: requests 0, fields 0/);
});

test('birth-index-date: the request date is the same calendar date, on a request with a birth row', () => {
  const run = (rs, births) => compareWith(runWithDict([{ key: 'ZZFIX00001', ts: { DobAge: '1990-05-06T00:00:00.000Z' }, rs: { DobAge: rs }, births }], { stage: 'request' }), ownAllowed);
  const ok = run('05/06/1990', 1);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed birth-index-date: requests 1, fields 1/);
  assert.equal(run('05/07/1990', 1).status, 1);
  assert.equal(run('05/06/1990', 0).status, 1);
  const two = run('05/07/1990', 2);
  assert.equal(two.status, 0, two.stdout + two.stderr);
  assert.match(two.stdout, /requests known, two birth rows: 1/);
  assert.match(two.stdout, /allowed birth-index-date: requests 0, fields 0/);
});

test('birth-index-date: in the payload the long text becomes MM/DD/YYYY and the derived values were null or absent', () => {
  const ts = {
    patient: { date_of_birth: null, patient_data: { dob_or_age_raw: LONG } },
    isolates: [{ patient_age_days: null }],
    data_quality: { anomalies: [{ message: `Patient DOB "${LONG}" is in the future.`, details: { dob_raw: LONG } }] },
  };
  const rs = {
    patient: { date_of_birth: '1990-05-06', patient_data: { age_years_at_received: 28 } },
    isolates: [{ patient_age_days: 10373 }],
    data_quality: { anomalies: [{ message: 'Patient DOB "05/06/1990" is in the future.', details: { dob_raw: '05/06/1990' } }] },
  };
  const r = compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, births: 1 }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed birth-index-date: requests 1, fields 6/);
  const known = { ...ts, patient: { ...ts.patient, date_of_birth: '1990-05-05' } };
  const bad = compareWith(runWithDict([{ key: 'ZZFIX00001', ts: known, rs, births: 1 }]), ownAllowed);
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /differs 1 of 1  \.patient\.date_of_birth /);
});

test('middle-name: the tool had no middle name and the plugin has one that is not blank', () => {
  const run = (a, b) => compareWith(runWithDict([{ key: 'ZZFIX00001', ts: { patient: { middlename: a } }, rs: { patient: { middlename: b } } }]), ownAllowed);
  const ok = run(null, 'MID');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed middle-name: requests 1, fields 1/);
  assert.equal(run('A', 'B').status, 1);
  assert.equal(run(null, '  ').status, 1);
});

test('organism-stems: only bacteria may become fungus or parasite', () => {
  const run = (a, b) => compareWith(runWithDict([{ key: 'ZZFIX00001', ts: { isolates: [{ organism_type: a }] }, rs: { isolates: [{ organism_type: b }] } }]), ownAllowed);
  const ok = run('bacteria', 'parasite');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed organism-stems: requests 1, fields 1/);
  assert.equal(run('fungus', 'parasite').status, 1);
  assert.equal(run('bacteria', 'virus').status, 1);
});

/** One coded result per stage, as each stage writes it, with its parameter code and its value. */
const CODED = {
  request: (code, v) => ({ TestResults: [{ ORDER: { ORDERS: [{ Code: code, Value: v }] } }] }),
  observations: (code, v) => ({ all: [{ paramCode: code, value: v, valueStr: v }], kept: [{ paramCode: code, value: v, valueStr: v }] }),
  payload: (code, v, raw) => ({ lab_results: [{ observation_code: { concept_code: code }, result_value: v, numeric_value: null, raw_result: { disa_type_code: 3, ...(raw ? { raw_value: raw } : {}) } }] }),
  fhir: (code, v) => ({ resources: [{ resourceType: 'Observation', code: { coding: [{ code }] }, valueCodeableConcept: { coding: [{ code: 'POS', display: v }], text: v } }] }),
};
const CODED_FIELDS = { request: 1, observations: 4, payload: 2, fhir: 2 };

test('context-9-to-13: a value may change only for a parameter whose record is at context 9 to 13', () => {
  for (const stage of Object.keys(CODED)) {
    const make = CODED[stage];
    const run = (code) =>
      compareWith(runWithDict([{ key: 'ZZFIX00001', ts: make(code, 'POS'), rs: make(code, 'Made up ten positive', 'POS') }], { stage }), ownAllowed);
    const ok = run('FXC10');
    assert.equal(ok.status, 0, stage + ok.stdout + ok.stderr);
    assert.match(ok.stdout, new RegExp(`allowed context-9-to-13: requests 1, fields ${CODED_FIELDS[stage]}`), stage);
    const bad = run('FXN01');
    assert.equal(bad.status, 1, stage + bad.stdout + bad.stderr);
    assert.match(bad.stdout, /allowed context-9-to-13: requests 0, fields 0/, stage);
  }
});

test('context-9-to-13: the result code is compared upper-cased and right-trimmed', () => {
  const make = CODED.request;
  const d = runWithDict([{ key: 'ZZFIX00001', ts: make('fxc10  ', 'POS'), rs: make('fxc10  ', 'Made up ten positive') }], { stage: 'request' });
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed context-9-to-13: requests 1, fields 1/);
});

test('an allowed file naming context-9-to-13 with no dict.json is an error', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x' }, rs: { p: 'x' } }]);
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /dict\.json/);
});

test('an allowed entry whose fault has no rule is an error', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x' }, rs: { p: 'y' } }]);
  const r = compareWith(d, allowedFile([{ fault: 'x', stage: 'payload', paths: ['.p'] }]));
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /no rule .*x/);
});

test('a fault that matches nothing still prints its line with requests 0', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { t: 'bacteria' }, rs: { t: 'fungus' } }]);
  const r = compareWith(d, allowedFile([{ fault: 'organism-stems', stage: 'payload', paths: ['.t'] }, { fault: 'middle-name', stage: 'payload', paths: ['.m'] }]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed organism-stems: requests 1, fields 1/);
  assert.match(r.stdout, /allowed middle-name: requests 0, fields 0/);
});

test('a field is counted under the first entry in file order whose rule holds', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { t: 'bacteria' }, rs: { t: 'fungus' } }]);
  const r = compareWith(
    d,
    allowedFile([
      { fault: 'middle-name', stage: 'payload', paths: ['.t'] },
      { fault: 'organism-stems', stage: 'payload', paths: ['.t'] },
      { fault: 'organism-stems', stage: 'payload', paths: ['.t'] },
    ]),
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed middle-name: requests 0, fields 0/);
  assert.match(r.stdout, /allowed organism-stems: requests 1, fields 1/);
});
