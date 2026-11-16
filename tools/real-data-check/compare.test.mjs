// Run with: node --test tools/real-data-check/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const OPTIONS = { site: 'tanzania', tz: '+03:00' };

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
 * A made-up run. `requests` is a list of { key, ts, rs, births, reg } where `ts` and `rs` are the
 * payload stage and request stage values for that request, `births` the number of birth rows (or
 * the rows themselves), `taken` the taken rows when given, `tests` the test rows when given,
 * `texts` the text rows when given, and
 * `reg` the registration record, a Buffer, or undefined for no registration row. `req` and `pay`,
 * when given, are the request and payload stages of both sides, under the compared stage. `also`,
 * when given, is { stage: { ts, rs } }, one more stage per side, under the compared stage.
 */
function runOf(requests, { stage = 'payload' } = {}) {
  const d = temp();
  const base = { request: { a: 1 }, observations: { kept: [] }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } };
  // `also`, when given, is { stage: { ts, rs } }: another stage that differs between the sides.
  const others = (r, side) => Object.fromEntries(Object.entries(r.also ?? {}).map(([name, sides]) => [name, sides[side]]));
  const lines = (side) =>
    requests
      .map((r) => JSON.stringify({ key: r.key, stages: { ...base, ...(r.req ? { request: r.req } : {}), ...(r.pay ? { payload: r.pay } : {}), ...others(r, side), [stage]: r[side] } }) + '\n')
      .join('');
  writeFileSync(join(d, 'ts.ndjson'), lines('ts'));
  writeFileSync(join(d, 'rs.ndjson'), lines('rs'));
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  const registration = (r) => (r.reg ? { registration: [{ REGDAT4_STATUS: r.reg.toString('base64') }] } : {});
  const births = (r) => (Array.isArray(r.births) ? r.births : Array(r.births ?? 0).fill({}));
  const taken = (r) => (r.taken ? { taken: r.taken } : {});
  const tests = (r) => (r.tests ? { tests: r.tests } : {});
  const texts = (r) => (r.texts ? { texts: r.texts } : {});
  const raw = requests.map((r) => JSON.stringify({ key: r.key, rows: { births: births(r), ...taken(r), ...tests(r), ...texts(r), ...registration(r) } }) + '\n').join('');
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

test('no known case: a request with two birth rows that differs only in its date of birth fails', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { DobAge: 1 }, rs: { DobAge: 2 }, births: 2 }], { stage: 'request' });
  const r = compareWith(d, null);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /known/);
  assert.match(r.stdout, /requests compared: 1\nrequests identical: 0\n/);
  assert.match(r.stdout, /fields different: 1/);
});

// ---- the value rule of each fault ----

/** The branch's own allowed file. */
const ownAllowed = join(here, 'allowed-differences.json');

/**
 * Writes a made-up <dir>/dict.json. One parameter row per { code, context }: a 122-byte record
 * with the code at bytes 4 to 10, NUL after it, and the context at byte 121.
 */
/**
 * A dict.json of `params`, each { code, context, description, units } at bytes 4, 121, 12 and 126
 * of its record, and `comments`, each [context, code, description].
 */
function writeDict(d, params, comments = []) {
  const parameters = params.map(({ code, context, description = '', units = '' }) => {
    const record = Buffer.alloc(140);
    record.write(code, 4, 'latin1');
    record.write(description, 12, 'latin1');
    record[121] = context;
    record.write(units, 126, 'latin1');
    return { CODE: code, PARMDICT_STATUS: record.toString('base64') };
  });
  const rows = comments.map(([context, code, description]) => ({ CONTEXT: context, CODE: code, DESCRIPTION: description }));
  writeFileSync(join(d, 'dict.json'), JSON.stringify({ parameters, comments: rows }));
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

// ---- the two check blocks of a twin run ----

/** A check answer in the tool's form, with one request field. */
const verdict = (passed, ward = 'match') => ({
  twin_key: 'TZDISAZZFIX00001',
  v1: { found: true },
  request: { fields: [{ field: 'facility_code', status: 'match' }, { field: 'ward', status: ward }], summary: { match: ward === 'match' ? 2 : 1 } },
  results: { observations: [], summary: {} },
  passed,
});

/**
 * A made-up twin run. Each request is { key, ts, rs, alone }: the `check` stage of the tool's
 * line, of the plugin's line and the `check_alone` stage of the check's line. A side that is
 * undefined leaves its stage out of that line; `alone: null` leaves the line out.
 */
function twinRun(requests, { rsCheck = true } = {}) {
  const d = temp();
  const base = { request: { a: 1 }, observations: { kept: [] }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } };
  const line = (key, stages) => JSON.stringify({ key, stages }) + '\n';
  const withCheck = (name, v) => (v === undefined ? base : { ...base, [name]: v });
  writeFileSync(join(d, 'ts.ndjson'), requests.map((r) => line(r.key, withCheck('check', r.ts))).join(''));
  writeFileSync(join(d, 'rs.ndjson'), requests.map((r) => line(r.key, withCheck('check', r.rs))).join(''));
  if (rsCheck) {
    const alone = requests.filter((r) => r.alone !== null).map((r) => line(r.key, r.alone === undefined ? {} : { check_alone: r.alone }));
    writeFileSync(join(d, 'rs-check.ndjson'), alone.join(''));
  }
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  return d;
}

test('a twin run where the check alone and the whole plugin agree with the tool passes', () => {
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
    { key: 'ZZFIX00002', ts: verdict(false, 'mismatch'), rs: verdict(false, 'mismatch'), alone: verdict(false, 'mismatch') },
  ]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /== stage check_alone ==\nthe check alone, on the tool's own inputs \(rs-check\.ndjson\)\nrequests compared: 2\nrequests identical: 2/);
  assert.match(r.stdout, /== stage check ==\nthe whole plugin \(rs\.ndjson\)\nrequests compared: 2\nrequests identical: 2/);
  assert.match(r.stdout, /verdict passed in both: 1\nverdict failed in both: 1\nverdict passed in the tool, failed in the plugin: 0\nverdict failed in the tool, passed in the plugin: 0\n  by request field that went from not a match to a match:\n    none\nverdict missing on a side: 0/);
  assert.match(r.stdout, /requests whose verdict differs, by differing field:\n  none\n/);
  assert.match(r.stdout, /result: pass/);
});

test('the check alone differing from the tool fails the run, whatever --allowed says', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(false, 'mismatch') }]);
  for (const allowed of [null, ownAllowed]) {
    writeDict(d, []);
    const r = compareWith(d, allowed);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /== stage check_alone ==[\s\S]*requests identical: 0[\s\S]*differs 1 of 1  \.passed /);
    assert.match(r.stdout, /result: FAIL/);
  }
});

test('a request whose check line is missing, or lacks check_alone, fails the run', () => {
  for (const alone of [null, undefined]) {
    const r = compare(twinRun([
      { key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
      { key: 'ZZFIX00002', ts: verdict(true), rs: verdict(true), alone },
    ]));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /result: FAIL/);
  }
});

test('a twin run with no rs-check.ndjson fails: the check alone was not produced', () => {
  const r = compare(twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }], { rsCheck: false }));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /check_alone: not produced by the Rust side/);
  assert.match(r.stdout, /result: FAIL/);
});

test('an rs-check.ndjson line that is an error fails the run', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  writeFileSync(join(d, 'rs-check.ndjson'), readFileSync(join(d, 'rs-check.ndjson'), 'utf8') + JSON.stringify({ key: 'ZZFIX00009', error: 'BAD_LINE' }) + '\n');
  const r = compare(d);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /rs-check\.ndjson error or bad-line entries: 1/);
});

test('a tool line with no check, in a twin run, fails the run', () => {
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
    { key: 'ZZFIX00002', ts: undefined, rs: verdict(true), alone: verdict(true) },
  ]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /requests missing in the toolchain output: 1/);
});

test('a verdict the whole plugin changes is reported by field, and passed to failed fails the run', () => {
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: verdict(false, 'mismatch'), rs: verdict(true), alone: verdict(false, 'mismatch') },
    { key: 'ZZFIX00002', ts: verdict(true), rs: verdict(false, 'mismatch'), alone: verdict(true) },
    { key: 'ZZFIX00003', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
  ]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /layer 3 fails: 1 requests passed in the tool and failed in the plugin\n/);
  assert.match(r.stdout, /result: FAIL/);
  assert.match(r.stdout, /== stage check ==\nthe whole plugin \(rs\.ndjson\)\nrequests compared: 3\nrequests identical: 1/);
  assert.match(r.stdout, /verdict passed in both: 1\nverdict failed in both: 0\nverdict passed in the tool, failed in the plugin: 1\nverdict failed in the tool, passed in the plugin: 1\n  by request field that went from not a match to a match:\n    ward: 1\nverdict missing on a side: 0/);
  assert.match(r.stdout, /requests whose verdict differs, by differing field:\n  passed: 2\n  request\.summary\.match: 2\n  request\.ward: 2\n/);
  assert.doesNotMatch(r.stdout, /ZZFIX/);
});

test('M4: a request the tool failed and the plugin passed does not fail the run', () => {
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: verdict(false, 'mismatch'), rs: verdict(true), alone: verdict(false, 'mismatch') },
    { key: 'ZZFIX00003', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
  ]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /layer 3 fails/);
  assert.match(r.stdout, /result: pass/);
});

test('M4: a verdict missing on a side fails the run, and its line names the count', () => {
  const unchecked = { twin_key: 'TZDISAZZFIX00001', v1: { found: false } };
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: verdict(true), rs: unchecked, alone: verdict(true) },
    { key: 'ZZFIX00002', ts: verdict(true), rs: { ...verdict(true), passed: null }, alone: verdict(true) },
    { key: 'ZZFIX00003', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
  ]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /verdict missing on a side: 2\n/);
  assert.match(r.stdout, /layer 3 fails: 2 requests have a verdict on one side only\n/);
  assert.doesNotMatch(r.stdout, /passed in the tool and failed in the plugin\n/);
  assert.match(r.stdout, /result: FAIL/);
});

test('a request missing from the whole plugin\'s check fails the run', () => {
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
    { key: 'ZZFIX00002', ts: verdict(true), rs: undefined, alone: verdict(true) },
  ]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /== stage check ==\nthe whole plugin \(rs\.ndjson\)\nrequests compared: 1\n[\s\S]*requests whose Rust line lacks this stage: 1/);
  assert.match(r.stdout, /result: FAIL/);
  const none = compare(twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: undefined, alone: verdict(true) }]));
  assert.equal(none.status, 1, none.stdout + none.stderr);
  assert.match(none.stdout, /== stage check ==\nthe whole plugin \(rs\.ndjson\)\ncheck: not produced by the Rust side/);
});

test('an --allowed entry naming either check stage is an error', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  for (const stage of ['check', 'check_alone']) {
    const r = compareWith(d, allowedFile([{ fault: 'organism-stems', stage, paths: ['.passed'] }]));
    assert.equal(r.status, 2, stage + r.stdout + r.stderr);
    assert.match(r.stderr, /check stages cannot be allowed/);
  }
});

test('a run with no check stage on either side compares the five stages only, as before', () => {
  const r = compare(folder({ now: NOW, options: OPTIONS, failed: 0 }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /stage check/);
});

test('a twin run prints the prefixed count from run.json, and a run without it prints none', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0, prefixed: 7 }) + '\n');
  const r = compare(d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /lab numbers that already start with the prefix: 7 \(outside the sample\)/);
  const plain = compare(folder({ now: NOW, options: OPTIONS, failed: 0 }));
  assert.doesNotMatch(plain.stdout, /start with the prefix/);
});

test('layer 3 counts, over the requests the tool failed, each request field not a match and the result findings', () => {
  const failed = (fields, obs) => ({
    twin_key: 'TZDISAZZFIX00001',
    v1: { found: true },
    request: { fields: fields.map(([field, status]) => ({ field, status, disa: 'ZZ made up', openldr_v1: 'ZZ other' })), summary: {} },
    results: { observations: obs.map((status) => ({ panel_code: 'FXP01', param_code: 'FXN01', status })), summary: {} },
    passed: false,
  });
  const a = failed([['facility_code', 'match'], ['ward', 'only_v1'], ['sex', 'mismatch']], ['match', 'mismatch', 'mismatch']);
  const b = failed([['ward', 'only_v1'], ['sex', 'match']], ['only_v1']);
  const c = failed([['ward', 'match']], ['only_disa']);
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: a, rs: a, alone: a },
    { key: 'ZZFIX00002', ts: b, rs: b, alone: b },
    { key: 'ZZFIX00003', ts: c, rs: verdict(true), alone: c },
    { key: 'ZZFIX00004', ts: verdict(true), rs: verdict(true), alone: verdict(true) },
  ]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /requests the tool failed: 3\n  by request field that is not a match:\n    ward only_v1: 2\n    sex mismatch: 1\n  with a result mismatch: 1\n  with a result only in v1: 1\n/);
  assert.doesNotMatch(r.stdout, /ZZ made up|ZZ other|FXN01|ZZFIX/);
  const none = compare(twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]));
  assert.match(none.stdout, /requests the tool failed: 0\n  by request field that is not a match:\n    none\n  with a result mismatch: 0\n  with a result only in v1: 0/);
});

test('layer 3 counts, under the requests the tool failed and the plugin passed, each field that became a match', () => {
  const failed = (fields) => ({ ...verdict(false), request: { fields: fields.map(([field, status]) => ({ field, status })), summary: {} } });
  const passed = (fields) => ({ ...verdict(true), request: { fields: fields.map((field) => ({ field, status: 'match' })), summary: {} } });
  const all = ['collected_at', 'taken_at', 'ward'];
  const a = failed([['collected_at', 'only_v1'], ['taken_at', 'only_v1'], ['ward', 'match']]);
  const b = failed([['collected_at', 'mismatch'], ['taken_at', 'match'], ['ward', 'match']]);
  const r = compare(twinRun([
    { key: 'ZZFIX00001', ts: a, rs: passed(all), alone: a },
    { key: 'ZZFIX00002', ts: b, rs: passed(all), alone: b },
    { key: 'ZZFIX00003', ts: a, rs: a, alone: a },
  ]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /verdict failed in the tool, passed in the plugin: 2\n  by request field that went from not a match to a match:\n    collected_at: 2\n    taken_at: 1\nverdict missing on a side: 0/);
  assert.doesNotMatch(r.stdout, /ZZFIX/);
});

// ---- the two date fixes ----

/** A made-up 670-byte registration record with each piece placed at its offset. */
function regRecord(parts) {
  const b = Buffer.alloc(670);
  for (const [at, bytes] of parts) bytes.forEach((v, i) => (b[at + i] = v));
  return b;
}
/** 4 and 5 March 2019 as the record stores a date: day, month, year low byte, year high byte. */
const MARCH_4 = [4, 3, 0xe3, 0x07];
const MARCH_5 = [5, 3, 0xe3, 0x07];
/** A time of day, minute then hour. */
const TIMED = [5, 7];
/** The three long dates: the request field, the date's offset, the time's offset. */
const LONG_DATES = [['CollectedDateTime', 159, 163], ['ReceivedInLabDateTime', 666, 154], ['RegisteredDateTime', 126, 132]];

/**
 * `req` is the request stage of both sides: the plugin's own dates and date of birth, which a
 * finding is worked out from. `also`, when given, is another stage of both sides.
 */
const one = (ts, rs, reg, stage, births, req, also) =>
  compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg, births, req, also }], stage ? { stage } : undefined), ownAllowed);
/**
 * `one` in the audit stage, with the payload's block holding the same findings on each side, as
 * the plugin writes them. Where the birth rows give a date, the probe holds the findings of both.
 */
const audited = (ts, rs, reg, births, req) => one(ts, rs, reg, 'audit', births, req, bothFindingStages('audit', ts, rs, { p: 'x' }));
/**
 * The mark the plugin adds where the date of birth comes from the age (birth-date-estimated), and
 * a lab request's source payload that holds only it. The plugin side of a payload in that gate
 * carries it on every lab request.
 */
const MARK = { code: 'birth-date-estimated', valueBoolean: true };
const MARKED = { source_payload: { request_facts: { attributes: [MARK] } } };
/** A payload with the mark on every lab request. */
const marked = (payload) => ({ ...payload, lab_requests: payload.lab_requests.map((lr) => ({ ...lr, ...MARKED })) });
/** A request stage with the four values the audit reads. */
const asked = (dob, taken, collected, received) => ({ DobAge: dob ?? null, TakenDateTime: taken ?? null, CollectedDateTime: collected ?? null, ReceivedInLabDateTime: received ?? null });

test('date-with-no-time: a request date is the field\'s own zero-time date with no time', () => {
  for (const [field, dateAt] of LONG_DATES) {
    const ok = one({ [field]: null }, { [field]: '03/04/2019' }, regRecord([[dateAt, MARCH_4]]), 'request');
    assert.equal(ok.status, 0, field + ok.stdout + ok.stderr);
    assert.match(ok.stdout, /allowed date-with-no-time: requests 1, fields 1/);
    // The same date at 00:00, as the plugin wrote it before, now fails.
    assert.equal(one({ [field]: null }, { [field]: '03/04/2019 00:00' }, regRecord([[dateAt, MARCH_4]]), 'request').status, 1, field);
  }
  const reg = regRecord([[159, MARCH_4]]);
  const run = (ts, rs, r = reg) => one({ CollectedDateTime: ts }, { CollectedDateTime: rs }, r, 'request').status;
  // The review's case: a different date, with the tool at another date or at none.
  assert.equal(run('03/04/2019 07:05', '09/12/2031'), 1);
  assert.equal(run(null, '09/12/2031'), 1);
  // The right date, but the tool had a date in a field that has no fallback.
  assert.equal(run('03/04/2019 07:05', '03/04/2019'), 1);
  // The right date with a time of day.
  assert.equal(run(null, '03/04/2019 07:05'), 1);
  // A record with no zero-time date: its collected date has a time.
  assert.equal(run(null, '03/04/2019', regRecord([[159, MARCH_4], [163, TIMED]])), 1);
  // Another field has the zero time; the collected date's own bytes have a time.
  assert.equal(run(null, '03/04/2019', regRecord([[159, MARCH_4], [163, TIMED], [666, MARCH_4]])), 1);
  // A date of NUL and space only, and no registration row.
  assert.equal(run(null, '03/04/2019', regRecord([[159, [0, 0x20, 0, 0]]])), 1);
  assert.equal(run(null, '03/04/2019', null), 1);
});

test('date-with-no-time: a field with a fallback takes a zero-time date from a field that can reach it', () => {
  const received = (v) => ({ lab_requests: [{ received_at: v }] });
  const run = (ts, rs, reg) => one(received(ts), received(rs), reg);
  // Received in lab with no time replaces the registered time the tool fell back to.
  const ok = run('2019-03-05T08:15:00', '2019-03-05', regRecord([[159, MARCH_4], [163, TIMED], [666, MARCH_5]]));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed date-with-no-time: requests 1, fields 1/);
  assert.equal(run('2019-03-05T08:15:00', '2019-03-05T00:00:00', regRecord([[159, MARCH_4], [163, TIMED], [666, MARCH_5]])).status, 1);
  // No received date; the registered date with no time is the fallback the tool did not read.
  assert.equal(run(null, '2019-03-05', regRecord([[126, MARCH_5]])).status, 0);
  assert.equal(run(null, '2019-03-05T00:00:00', regRecord([[126, MARCH_5]])).status, 1);
  // Another date.
  assert.equal(run('2019-03-05T08:15:00', '2019-03-06', regRecord([[666, MARCH_5]])).status, 1);
  // Only the collected date has the zero time, and it cannot reach received_at.
  assert.equal(run(null, '2019-03-04', regRecord([[159, MARCH_4]])).status, 1);
  // An Observation's time takes the collected date, not the received one.
  const effective = (v) => ({ resources: [{ resourceType: 'Observation', effectiveDateTime: v }] });
  const fhir = (rs, reg) => one(effective('2019-03-04T07:00:00+03:00'), effective(rs), reg, 'fhir').status;
  assert.equal(fhir('2019-03-04', regRecord([[159, MARCH_4]])), 0);
  assert.equal(fhir('2019-03-04T00:00:00+03:00', regRecord([[159, MARCH_4]])), 1);
  assert.equal(fhir('2019-03-05', regRecord([[159, MARCH_4], [163, TIMED], [666, MARCH_5]])), 1);
});

test('date-with-no-time: a date of birth is gained only as the collected date minus the stored age', () => {
  const reg = (age) => regRecord([[159, MARCH_4], ...age]);
  const run = (rs, r, births) => one({ DobAge: null }, { DobAge: rs }, r, 'request', births).status;
  const ok = one({ DobAge: null }, { DobAge: '03/04/1989' }, reg([[414, [30]]]), 'request');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed date-with-no-time: requests 1, fields 1/);
  // Days 0 + 12 x 256 = 3,072 at bytes 417 and 418 are the whole age: 4 March 2019 less 3,072
  // days is 5 October 2010. The years at 414 and byte 416 are not taken off as well, so the old
  // reading (less 30 years, 10 days and 12 hours: 22 February 1989) fails.
  const days3072 = reg([[414, [30]], [416, [10]], [417, [0, 12]]]);
  assert.equal(run('10/05/2010', days3072), 0);
  assert.equal(run('02/22/1989', days3072), 1);
  assert.equal(run('10/04/2010', days3072), 1);
  // Byte 418 alone is 5 x 256 = 1,280 days, not 5 hours: 1 September 2015.
  assert.equal(run('09/01/2015', reg([[418, [5]]])), 0);
  assert.equal(run('03/04/2019', reg([[418, [5]]])), 1);
  // The review's case: a date of birth that is not the age's.
  assert.equal(run('01/01/1900', reg([[414, [30]]])), 1);
  // A birth row that holds a date wins over the age.
  assert.equal(run('03/04/1989', reg([[414, [30]]]), [{ DOBDATE: '1990-01-01T00:00:00.000' }]), 1);
  // No stored age, and a collected date with a time.
  assert.equal(run('03/04/2019', reg([])), 1);
  assert.equal(run('03/04/1989', regRecord([[159, MARCH_4], [163, TIMED], [414, [30]]])), 1);
});

test('date-with-no-time: an age follows a gained date of birth or a date that moved, never alone', () => {
  const r = regRecord([[159, MARCH_4], [666, MARCH_5], [414, [30]]]);
  const ts = { patient: { date_of_birth: null, patient_data: {} }, lab_requests: [{ received_at: null }], isolates: [{ patient_age_days: null }] };
  const rs = { patient: { date_of_birth: '1989-03-04', patient_data: { age_years_at_received: 30 } }, lab_requests: [{ received_at: '2019-03-05', ...MARKED }], isolates: [{ patient_age_days: 10958 }] };
  const ok = one(ts, rs, r);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed date-with-no-time: requests 1, fields 5/);
  // An age that changes with no date of birth gained and no date moved.
  const age = (n) => ({ patient: { date_of_birth: '1989-03-04', patient_data: { age_years_at_received: n } } });
  assert.equal(one(age(30), age(31), r).status, 1);
  // An age in days that changes because the received date moved off the registered date, a day
  // before it. The age is the plugin's own date of birth to its own received date.
  const days = (n, at) => ({ patient: { date_of_birth: '1989-03-04', patient_data: {} }, lab_requests: [{ received_at: at }], isolates: [{ patient_age_days: n }] });
  const moved = regRecord([[159, MARCH_4], [163, TIMED], [666, MARCH_5], [126, MARCH_4], [132, TIMED]]);
  assert.equal(one(days(10957, '2019-03-04T07:05:00'), days(10958, '2019-03-05'), moved).status, 0);
  assert.equal(one(days(10957, '2019-03-04T07:05:00'), days(2, '2019-03-05'), moved).status, 1);
  // The same right age beside a received date at 00:00 fails at the date.
  assert.equal(one(days(10957, '2019-03-04T07:05:00'), days(10958, '2019-03-05T00:00:00'), moved).status, 1);
  assert.equal(one(days(1, '2019-03-05T08:15:00'), days(2, '2019-03-05T08:15:00'), regRecord([[666, MARCH_5]])).status, 1);
});

/** A finding as the audit writes it. */
const finding = (cls, severity = 'error') => ({ class: cls, severity, message: `made up ${cls}`, details: { dob_raw: '03/04/2019' } });
const OTHER = finding('orphan_ordered_panel', 'warn');

test('date-with-no-time: a finding that reads the date of birth may appear, with the worst severity', () => {
  const audit = (list, worst) => ({ anomalies: list, max_severity: worst });
  // A stored age, so only this fault's gate holds. The date of birth is a birth row's, and the
  // received date with no time is now an event it comes after.
  const r = regRecord([[666, MARCH_5], [414, [30]]]);
  const born = [{ DOBDATE: '2019-03-10T00:00:00.000' }];
  const appeared = {
    class: 'dob_after_specimen_date',
    severity: 'error',
    message: 'Patient DOB "03/10/2019" is after the earliest specimen-event date.',
    details: { dob_raw: '03/10/2019', taken_at_raw: null, collected_at_raw: null, received_at_raw: '03/05/2019' },
  };
  const ask = asked('03/10/2019', null, null, '03/05/2019');
  const ok = audited(audit([OTHER], 'warn'), audit([OTHER, appeared], 'error'), r, born, ask);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed date-with-no-time: requests 1, fields 9\n  findings that appear or go: 1 requests/);
  // The received date at 00:00, as before, fails.
  const midnight = { ...appeared, details: { ...appeared.details, received_at_raw: '03/05/2019 00:00' } };
  assert.equal(audited(audit([OTHER], 'warn'), audit([OTHER, midnight], 'error'), r, born, asked('03/10/2019', null, null, '03/05/2019 00:00')).status, 1);
  // A finding of another class appears.
  assert.equal(one(audit([OTHER], 'warn'), audit([OTHER, finding('sex_code_invalid')], 'error'), r, 'audit', undefined, ask).status, 1);
  // The worst severity is not the worst of the plugin's list.
  assert.equal(audited(audit([OTHER], 'warn'), audit([OTHER, appeared], 'info'), r, born, ask).status, 1);
  // A record with no zero-time date (and a stored age, so the other gate does not hold either).
  assert.equal(audited(audit([OTHER], 'warn'), audit([OTHER, appeared], 'error'), regRecord([[666, MARCH_5], [154, TIMED], [414, [30]]]), born, ask).status, 1);
});

/** A record with a timed collected date and no stored age: 414, 417 and 418 are 0. */
const NO_AGE = regRecord([[159, MARCH_4], [163, TIMED]]);

test('no-age-no-birth-date: the date of birth the tool took from its own collected date is gone', () => {
  const ts = { CollectedDateTime: '03/04/2019 07:05', DobAge: '03/04/2019' };
  const run = (tool, reg, births) => one(tool, { ...tool, DobAge: null }, reg, 'request', births);
  const ok = run(ts, NO_AGE);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed no-age-no-birth-date: requests 1, fields 1/);
  // A date of birth that is not the collected date.
  assert.equal(run({ ...ts, DobAge: '03/04/1989' }, NO_AGE).status, 1);
  // A birth row that holds a date; a birth row whose date is null does not count.
  assert.equal(run(ts, NO_AGE, [{ DOBDATE: '1990-01-01T00:00:00.000' }]).status, 1);
  assert.equal(run(ts, NO_AGE, [{ DOBDATE: null }]).status, 0);
  // A stored age in any of the three bytes; byte 416 is not one of them.
  for (const at of [414, 417, 418]) assert.equal(run(ts, regRecord([[159, MARCH_4], [163, TIMED], [at, [2]]])).status, 1, String(at));
  assert.equal(run(ts, regRecord([[159, MARCH_4], [163, TIMED], [416, [2]]])).status, 0);
  // A record too short to hold byte 418 holds no stored age, whatever byte 414 says.
  assert.equal(run(ts, regRecord([[159, MARCH_4], [163, TIMED], [414, [2]]]).subarray(0, 418)).status, 0);
  // No registration row.
  assert.equal(run(ts, null).status, 1);
});

test('no-age-no-birth-date: the payload values from that date are gone, and so are the findings that read it', () => {
  const ts = {
    patient: { date_of_birth: '2019-03-04', patient_data: { age_years_at_received: 0 } },
    lab_requests: [{ collected_datetime: '2019-03-04T07:05:00' }],
    isolates: [{ patient_age_days: 1 }],
    data_quality: { max_severity: 'error', anomalies: [OTHER, finding('dob_future_dated'), finding('dob_after_specimen_date')] },
  };
  const rs = { ...ts, patient: { date_of_birth: null, patient_data: {} }, isolates: [{ patient_age_days: null }], data_quality: { max_severity: 'warn', anomalies: [OTHER] } };
  const ok = one(ts, rs, NO_AGE);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed no-age-no-birth-date: requests 1, fields 14\n  findings that appear or go: 1 requests/);
  // A finding that does not read the date of birth goes too.
  const lost = { ...rs, data_quality: { max_severity: null, anomalies: [] } };
  assert.equal(one(ts, lost, NO_AGE).status, 1);
  // The plugin has a date of birth.
  assert.equal(one(ts, { ...rs, patient: { date_of_birth: '2019-03-05', patient_data: {} } }, NO_AGE).status, 1);
  // An age that goes while the date of birth stays.
  const kept = { ...ts, patient: { date_of_birth: '2019-03-04', patient_data: {} } };
  assert.equal(one(ts, kept, NO_AGE).status, 1);
});

// ---- I3: each value the two date rules allow is checked ----
//
// One test per row of the final review's table. Each runs a wrong plugin value, which must fail,
// and the right value beside it, which must pass. Every date, age and code is made up.

const RECEIVED_TIMED = [[666, MARCH_5], [154, TIMED]];
const COLLECTED_TIMED = [[159, MARCH_4], [163, TIMED]];
const AGE_30 = [[414, [30]]];
const audit = (list, worst) => ({ anomalies: list, ...(worst === undefined ? {} : { max_severity: worst }) });
/** A dob_after_specimen_date finding as the audit writes it. */
const afterSpecimen = (dob, collected, message = `Patient DOB "${dob}" is after the earliest specimen-event date.`) => ({
  class: 'dob_after_specimen_date',
  severity: 'error',
  message,
  details: { dob_raw: dob, taken_at_raw: null, collected_at_raw: collected, received_at_raw: null },
});
const future = (dob, message = `Patient DOB "${dob}" is in the future.`) => ({ class: 'dob_future_dated', severity: 'error', message, details: { dob_raw: dob } });
/** A birth row whose date reaches the date of birth. */
/** A collected date of 4 March 2060 with no time and an age of 30: the gained date of birth, 03/04/2030, is after the test clock. */
const FUTURE_REG = regRecord([[159, [4, 3, 0x0c, 0x08]], ...AGE_30]);
const FUTURE_REQ = asked('03/04/2030', null, '03/04/2060');
const BORN_2027 = [{ DOBDATE: '2027-01-01T00:00:00.000' }];

test('I3 A1: a finding may appear only as the zero-time date and the date of birth give it', () => {
  const right = afterSpecimen('03/10/2019', '03/04/2019');
  const born = [{ DOBDATE: '2019-03-10T00:00:00.000' }];
  // The collected date has a zero time: the finding appears at that date, with its own message.
  const ok = audited(audit([], null), audit([right], 'error'), regRecord([[159, MARCH_4], ...AGE_30]), born, asked('03/10/2019', null, '03/04/2019'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // The collected date at 00:00, as before, fails.
  assert.equal(audited(audit([], null), audit([afterSpecimen('03/10/2019', '03/04/2019 00:00')], 'error'), regRecord([[159, MARCH_4], ...AGE_30]), born, asked('03/10/2019', null, '03/04/2019 00:00')).status, 1);
  // Only the registered date has a zero time: no finding can appear.
  const regOnly = regRecord([...COLLECTED_TIMED, [126, MARCH_5], ...AGE_30]);
  assert.equal(audited(audit([], null), audit([right], 'error'), regOnly, born, asked('03/10/2019', null, '03/04/2019')).status, 1);
  // Any message, and a date of birth that is not a date.
  const zero = regRecord([[159, MARCH_4], ...AGE_30]);
  assert.equal(audited(audit([], null), audit([afterSpecimen('03/10/2019', '03/04/2019', 'ANY WRONG TEXT')], 'error'), zero, born, asked('03/10/2019', null, '03/04/2019')).status, 1);
  assert.equal(audited(audit([], null), audit([afterSpecimen('not a date', '03/04/2019')], 'error'), zero, born, asked('not a date', null, '03/04/2019')).status, 1);
  // A date of birth less than two days after the zero-time date, or an event that is not it.
  assert.equal(audited(audit([], null), audit([afterSpecimen('03/05/2019', '03/04/2019')], 'error'), zero, born, asked('03/05/2019', null, '03/04/2019')).status, 1);
  assert.equal(audited(audit([], null), audit([afterSpecimen('03/10/2019', '03/03/2019')], 'error'), zero, born, asked('03/10/2019', null, '03/03/2019')).status, 1);
  // A gained date of birth may give a finding: here, one in the future.
  assert.equal(one(audit([], null), audit([future('03/04/2030')], 'error'), FUTURE_REG, 'audit', undefined, FUTURE_REQ).status, 0);
  assert.equal(one(audit([], null), audit([future('03/04/2029')], 'error'), FUTURE_REG, 'audit', undefined, asked('03/04/2029', null, '03/04/2060')).status, 1);
});

test('a finding that appears holds the birth row\'s own date, the plugin\'s own message and its own keys', () => {
  const zero = regRecord([[159, MARCH_4], ...AGE_30]);
  const born = [{ DOBDATE: '2019-03-10T00:00:00.000' }];
  const run = (found, rows = born) => audited(audit([], null), audit([found], 'error'), zero, rows, asked('03/10/2019', null, '03/04/2019'));
  const right = afterSpecimen('03/10/2019', '03/04/2019');
  const ok = run(right);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // A later date, two days or more after the zero-time date, that is not the birth row's.
  assert.equal(run(afterSpecimen('03/12/2019', '03/04/2019')).status, 1);
  // The same date with no birth row dated, or another birth row date.
  assert.equal(run(right, [{ DOBDATE: null }]).status, 1);
  assert.equal(run(right, [{ DOBDATE: '2019-03-11T00:00:00.000' }]).status, 1);
  // Extra text in the message, before or after.
  assert.equal(run(afterSpecimen('03/10/2019', '03/04/2019', `${right.message} Extra.`)).status, 1);
  assert.equal(run(afterSpecimen('03/10/2019', '03/04/2019', `Note. ${right.message}`)).status, 1);
  // Another key in the details, or one the plugin writes missing, or another key on the finding.
  assert.equal(run({ ...right, details: { ...right.details, extra: 'x' } }).status, 1);
  const { taken_at_raw, ...short } = right.details;
  assert.equal(run({ ...right, details: short }).status, 1);
  assert.equal(run({ ...right, panel_code: 'X' }).status, 1);
  // A future-dated finding that appears: its own message and one key only.
  const f = future('03/04/2030');
  const gone = (found) => one(audit([], null), audit([found], 'error'), FUTURE_REG, 'audit', undefined, FUTURE_REQ).status;
  assert.equal(gone(f), 0);
  assert.equal(gone({ ...f, message: `${f.message} Extra.` }), 1);
  assert.equal(gone({ ...f, details: { dob_raw: '03/04/2030', extra: 'x' } }), 1);
  // A gained date of birth with an after-specimen finding: the same shape is required.
  const early = asked('03/04/1989', '01/01/1980 07:00', '03/04/2019');
  const after = { ...afterSpecimen('03/04/1989', '03/04/2019'), details: { dob_raw: '03/04/1989', taken_at_raw: '01/01/1980 07:00', collected_at_raw: '03/04/2019', received_at_raw: null } };
  const gainedRun = (found) => one(audit([], null), audit([found], 'error'), regRecord([[159, MARCH_4], [414, [30]]]), 'audit', undefined, early).status;
  assert.equal(gainedRun(after), 0);
  assert.equal(gainedRun({ ...after, message: 'ANY' }), 1);
  assert.equal(gainedRun({ ...after, details: { ...after.details, extra: 'x' } }), 1);
});

test('a finding that appears is the one the plugin\'s own rule gives for its own dates', () => {
  const zero = regRecord([[159, MARCH_4], ...AGE_30]);
  const born = [{ DOBDATE: '2019-03-10T00:00:00.000' }];
  const gained = regRecord([[159, MARCH_4], [414, [30]]]);
  const both = (right, wrong, reg, rows, req) => {
    const run = (found) => audited(audit([], null), audit([found], 'error'), reg, rows, req);
    return [run(right), (w) => run(w)];
  };
  // A birth-row date: the right finding passes. Each of the three event dates must be the request's own.
  const req = asked('03/10/2019', '03/03/2019 07:00', '03/04/2019', '03/05/2019 09:00');
  const full = (d) => ({ ...afterSpecimen('03/10/2019', '03/04/2019'), details: { dob_raw: '03/10/2019', taken_at_raw: '03/03/2019 07:00', collected_at_raw: '03/04/2019', received_at_raw: '03/05/2019 09:00', ...d } });
  const [ok, wrongOf] = both(full({}), null, zero, born, req);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(wrongOf(full({ received_at_raw: '01/01/2000 00:00' })).status, 1);
  assert.equal(wrongOf(full({ taken_at_raw: 'zzz' })).status, 1);
  assert.equal(wrongOf(full({ taken_at_raw: null })).status, 1);
  assert.equal(wrongOf(full({ collected_at_raw: '03/03/2019' })).status, 1);
  // The date of birth is not after any of the three dates: no finding exists.
  const before = asked('03/10/2019', '03/20/2019', '03/21/2019', '03/22/2019');
  assert.equal(audited(audit([], null), audit([full({ taken_at_raw: '03/20/2019', collected_at_raw: '03/21/2019', received_at_raw: '03/22/2019' })], 'error'), zero, born, before).status, 1);
  // A gained date of birth, 03/04/1989: the right finding passes, with the request's own dates.
  const own = asked('03/04/1989', null, '03/04/2019', null);
  const mine = (d) => ({ ...afterSpecimen('03/04/1989', '03/04/2019'), details: { dob_raw: '03/04/1989', taken_at_raw: null, collected_at_raw: '03/04/2019', received_at_raw: null, ...d } });
  // The birth is 30 years after no event in the request: it is before the collected date, so no finding exists. Give it an earlier taken date.
  const early = asked('03/04/1989', '01/01/1980 07:00', '03/04/2019', null);
  const earlyFound = mine({ taken_at_raw: '01/01/1980 07:00' });
  const okGained = one(audit([], null), audit([earlyFound], 'error'), gained, 'audit', undefined, early);
  assert.equal(okGained.status, 0, okGained.stdout + okGained.stderr);
  const bad = (d, r = early) => one(audit([], null), audit([mine({ taken_at_raw: '01/01/1980 07:00', ...d })], 'error'), gained, 'audit', undefined, r).status;
  assert.equal(bad({ collected_at_raw: '03/03/2019' }), 1);
  assert.equal(bad({ taken_at_raw: null, collected_at_raw: null, received_at_raw: null }), 1);
  assert.equal(bad({ taken_at_raw: 'junk', collected_at_raw: 'junk', received_at_raw: 'junk' }), 1);
  assert.equal(bad({ received_at_raw: '03/05/2019' }), 1);
  // No finding exists when the date of birth is not after the earliest event.
  assert.equal(one(audit([], null), audit([mine({})], 'error'), gained, 'audit', undefined, own).status, 1);
});

test('I3 A2: under no stored age a date-of-birth finding may only go', () => {
  const wrong = one(audit([], null), audit([afterSpecimen('03/04/2019', '03/04/2019 07:05')], 'error'), NO_AGE, 'audit');
  assert.equal(wrong.status, 1, wrong.stdout + wrong.stderr);
  const ok = one(audit([afterSpecimen('03/04/2019', '03/04/2019 07:05')], 'error'), audit([], null), NO_AGE, 'audit');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // The finding that goes must hold the collected date as its date of birth.
  assert.equal(one(audit([afterSpecimen('03/05/2019', '03/04/2019 07:05')], 'error'), audit([], null), NO_AGE, 'audit').status, 1);
});

const A3_REQ = asked('01/01/2027', null, '03/04/2019');
test('I3 A3: a finding on both sides stays the same when another appears', () => {
  const zero = regRecord([[159, MARCH_4], ...AGE_30]);
  const tool = audit([future('01/01/2027')], 'error');
  const ok = audited(tool, audit([future('01/01/2027'), afterSpecimen('01/01/2027', '03/04/2019')], 'error'), zero, BORN_2027, A3_REQ);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const wrong = audited(tool, audit([future('01/01/2027', 'CHANGED'), afterSpecimen('01/01/2027', '03/04/2019')], 'error'), zero, BORN_2027, A3_REQ);
  assert.equal(wrong.status, 1, wrong.stdout + wrong.stderr);
});

test('I3 B1: received_at stops at the first date of its chain, and a timed one leaves it as it was', () => {
  const received = (v) => ({ lab_requests: [{ received_at: v }] });
  // Received in lab has a time and registered has a zero time: the received time stays.
  const reg = regRecord([...RECEIVED_TIMED, [126, MARCH_4]]);
  assert.equal(one(received('2019-03-05T07:05:00'), received('2019-03-04'), reg).status, 1);
  // Received in lab has a zero time and registered a time: the received date with no time.
  const ok = one(received('2019-03-04T07:05:00'), received('2019-03-05'), regRecord([[666, MARCH_5], [126, MARCH_4], [132, TIMED]]));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(one(received('2019-03-04T07:05:00'), received('2019-03-05T00:00:00'), regRecord([[666, MARCH_5], [126, MARCH_4], [132, TIMED]])).status, 1);
});

test('I3 B2: authored stops at the first date of its chain', () => {
  const authored = (v) => ({ resources: [{ resourceType: 'DocumentReference', authored: v }] });
  // Received in lab has a time and collected has a zero time.
  const reg = regRecord([...RECEIVED_TIMED, [159, MARCH_4]]);
  assert.equal(one(authored('2019-03-05T07:05:00+03:00'), authored('2019-03-04'), reg, 'fhir').status, 1);
  // No received or registered date: the collected date with no time and no zone.
  const ok = one(authored(null), authored('2019-03-04'), regRecord([[159, MARCH_4]]), 'fhir');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(one(authored(null), authored('2019-03-04T00:00:00+03:00'), regRecord([[159, MARCH_4]]), 'fhir').status, 1);
});

test('I3 C: an age is the plugin\'s own date of birth to its own reference date', () => {
  // Received in lab has a zero time, registered and collected a time, a stored age of 30.
  const reg = regRecord([[666, MARCH_5], [126, MARCH_4], [132, TIMED], ...COLLECTED_TIMED, ...AGE_30]);
  const side = (receivedAt, years, days) => ({
    patient: { date_of_birth: '1989-03-04', patient_data: { age_years_at_received: years } },
    lab_requests: [{ received_at: receivedAt, collected_datetime: '2019-03-04T07:05:00' }],
    isolates: [{ patient_age_days: days }],
  });
  const tool = side('2019-03-04T07:05:00', 30, 10957);
  const ok = one(tool, marked(side('2019-03-05', 30, 10958)), reg);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(one(tool, marked(side('2019-03-05', 999, -5)), reg).status, 1);
  assert.equal(one(tool, marked(side('2019-03-05', 30, 10957 + 2)), reg).status, 1);
  assert.equal(one(tool, marked(side('2019-03-05', 31, 10958)), reg).status, 1);
  // The right ages beside a received date at 00:00 fail at the date.
  assert.equal(one(tool, marked(side('2019-03-05T00:00:00', 30, 10958)), reg).status, 1);
  // A birth after the reference date gives no age.
  const late = (years, days) => ({ ...side('2019-03-05', years, days), patient: { date_of_birth: '2019-03-06', patient_data: { age_years_at_received: years } } });
  const lateTool = { ...late(null, null), lab_requests: [{ received_at: '2019-03-04T07:05:00', collected_datetime: '2019-03-04T07:05:00' }] };
  assert.equal(one(lateTool, marked(late(null, null)), reg).status, 0);
  assert.equal(one(lateTool, marked(late(0, 0)), reg).status, 1);
});

test('I3 D: a gained date of birth is a whole date and nothing else', () => {
  const reg = regRecord([[159, MARCH_4], ...AGE_30]);
  assert.equal(one({ DobAge: null }, { DobAge: '03/04/1989 and anything after' }, reg, 'request').status, 1);
  assert.equal(one({ DobAge: null }, { DobAge: '03/04/1989' }, reg, 'request').status, 0);
  const payload = (v) => ({ patient: { date_of_birth: v, patient_data: {} } });
  assert.equal(one(payload(null), payload('1989-03-04T00:00:00'), reg).status, 1);
  assert.equal(one(payload(null), payload('1989-03-04'), reg).status, 0);
});

test('I3 E: a date with no time has no time and no zone in any stage', () => {
  const reg = regRecord([[159, MARCH_4]]);
  const specimen = { resources: [{ resourceType: 'Specimen' }] };
  const fhir = (v) => ({ resources: [{ resourceType: 'Specimen', collection: { collectedDateTime: v } }] });
  for (const wrong of ['2019-03-04T00:00:00-11:00', '2019-03-04T00:00:00', '2019-03-04T00:00:00+03:00', '2019-03-04+03:00', '2019-03-05']) {
    assert.equal(one(specimen, fhir(wrong), reg, 'fhir').status, 1, wrong);
  }
  const ok = one(specimen, fhir('2019-03-04'), reg, 'fhir');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const payload = (v) => ({ lab_requests: [{ collected_datetime: v }] });
  for (const wrong of ['2019-03-04T00:00:00+03:00', '2019-03-04T00:00:00', '2019-03-04+03:00', '03/04/2019', '2019-03-05']) {
    assert.equal(one(payload(null), payload(wrong), reg).status, 1, wrong);
  }
  assert.equal(one(payload(null), payload('2019-03-04'), reg).status, 0);
  const request = (v) => ({ CollectedDateTime: v });
  for (const wrong of ['03/04/2019 00:00+03:00', '03/04/2019 00:00', '2019-03-04', '03/05/2019']) {
    assert.equal(one(request(null), request(wrong), reg, 'request').status, 1, wrong);
  }
  assert.equal(one(request(null), request('03/04/2019'), reg, 'request').status, 0);
});

test('date-with-no-time: each date path takes the date only, not its 00:00, and not another date', () => {
  // Registered 5 March 2019 with no time, and nothing else dated, so every chain reaches it.
  const reg = regRecord([[126, MARCH_5]]);
  const cases = [
    ['payload', (v) => ({ lab_requests: [{ registered_at: v }] }), '2019-03-05', '2019-03-05T00:00:00', '2019-03-06'],
    ['fhir', (v) => ({ resources: [{ resourceType: 'ServiceRequest', authoredOn: v }] }), '2019-03-05', '2019-03-05T00:00:00+03:00', '2019-03-06'],
    ['fhir', (v) => ({ resources: [{ resourceType: 'Specimen', receivedTime: v }] }), '2019-03-05', '2019-03-05T00:00:00+03:00', '2019-03-06'],
  ];
  for (const [stage, side, right, midnight, other] of cases) {
    const run = (v) => one(side(null), side(v), reg, stage).status;
    assert.equal(run(right), 0, `${stage} ${right}`);
    assert.equal(run(midnight), 1, `${stage} ${midnight}`);
    assert.equal(run(other), 1, `${stage} ${other}`);
  }
  // A payload finding's received date, on a finding that appears with a birth row's date.
  const born = [{ DOBDATE: '2019-03-10T00:00:00.000' }];
  const found = (received) => ({ ...afterSpecimen('03/10/2019', null), details: { dob_raw: '03/10/2019', taken_at_raw: null, collected_at_raw: null, received_at_raw: received } });
  const block = (list) => ({ p: 'x', data_quality: { max_severity: 'error', audited_at: NOW, anomalies: list } });
  const recv = regRecord([[666, MARCH_5], ...AGE_30]);
  const rq = (received) => asked('03/10/2019', null, null, received);
  // The audit holds the same findings as each side's block.
  const paid = (rs, req) => one({ p: 'x' }, rs, recv, 'payload', born, req, bothFindingStages('payload', { p: 'x' }, rs));
  const ok = paid(block([found('03/05/2019')]), rq('03/05/2019'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(paid(block([found('03/05/2019 00:00')]), rq('03/05/2019 00:00')).status, 1);
  assert.equal(paid(block([found('03/06/2019')]), rq('03/06/2019')).status, 1);
});

test('I3 F: the data_quality block may go with its only finding, or come with its first', () => {
  const block = (list, worst, at = NOW) => ({ p: 'x', data_quality: { max_severity: worst, audited_at: at, anomalies: list } });
  const none = { p: 'x' };
  const gone = afterSpecimen('03/04/2019', '03/04/2019 07:05');
  const ok = one(block([gone], 'error'), none, NO_AGE);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed no-age-no-birth-date: requests 1, fields 10\n  findings that appear or go: 1 requests/);
  // Another clock, or a worst severity that is not the worst of its list.
  assert.equal(one(block([gone], 'error', '2025-01-01T00:00:00.000Z'), none, NO_AGE).status, 1);
  assert.equal(one(block([gone], 'warn'), none, NO_AGE).status, 1);
  // A finding that does not read the date of birth cannot take the block with it.
  assert.equal(one(block([OTHER], 'warn'), none, NO_AGE).status, 1);
  // The block comes with the first finding, under date-with-no-time.
  const zero = regRecord([[159, MARCH_4], ...AGE_30]);
  const born = [{ DOBDATE: '2019-03-10T00:00:00.000' }];
  const rqF = asked('03/10/2019', null, '03/04/2019');
  // The audit holds the same findings as each side's block.
  const paid = (rs) => one(none, rs, zero, 'payload', born, rqF, bothFindingStages('payload', none, rs));
  const came = paid(block([afterSpecimen('03/10/2019', '03/04/2019')], 'error'));
  assert.equal(came.status, 0, came.stdout + came.stderr);
  assert.equal(paid(block([afterSpecimen('03/10/2019', '03/04/2019', 'ANY WRONG TEXT')], 'error')).status, 1);
});

// ---- dates-out-of-order ----

/** The four request dates, as the plugin's request stage holds them. */
const datesReq = (taken, collected, received, registered) => ({ TakenDateTime: taken, CollectedDateTime: collected, ReceivedInLabDateTime: received, RegisteredDateTime: registered });
/** A payload with one lab request per [code, analysis_at, authorised_at]. */
const rows = (...list) => ({ lab_requests: list.map(([code, analysis, authorised]) => ({ panel_code: { concept_code: code }, analysis_at: analysis, authorised_at: authorised })) });
const pairOf = (earlier, later, earlierValue, laterValue, code) => ({ earlier, later, earlier_value: earlierValue, later_value: laterValue, ...(code ? { test_code: code } : {}) });
const datesFinding = (pairs, message = `${pairs.length} pair(s) of dates are out of order.`) => ({ class: 'dates_out_of_order', severity: 'warn', message, details: { pairs } });
const OTHER_INFO = { class: 'orphan_ordered_panel', severity: 'info', message: 'Panel "FXP01" was ordered but has no observations.', panel_code: 'FXP01', details: { panel_description: 'Fake panel one' } };
/** Received 03/05/2019 09:20, registered an hour before it; collected the day before; one order row analysed before the collected date. */
const OUT_REQ = datesReq('03/04/2019 07:00', '03/04/2019 07:05', '03/05/2019 09:20', '03/05/2019 08:15');
const OUT_PAY = rows(['FXP01', '2019-03-03T10:05:00', null]);
const OUT_PAIRS = [
  pairOf('received', 'registered', '03/05/2019 09:20', '03/05/2019 08:15'),
  pairOf('specimen', 'analysed', '03/04/2019 07:05', '2019-03-03T10:05:00', 'FXP01'),
  pairOf('received', 'analysed', '03/05/2019 09:20', '2019-03-03T10:05:00', 'FXP01'),
  pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-03T10:05:00', 'FXP01'),
];
const auditOf = (list, worst) => ({ anomalies: list, max_severity: worst });
/** The payload's data quality block for an audit stage: none when its list is empty. */
const blockOf = (audit) => (audit.anomalies.length ? { data_quality: { max_severity: audit.max_severity, audited_at: NOW, anomalies: audit.anomalies } } : {});
/** The audit stage a payload's data quality block gives. */
const auditFrom = (payload) => auditOf(payload.data_quality?.anomalies ?? [], payload.data_quality?.max_severity ?? null);
/**
 * Both finding stages hold the same findings, as the plugin writes them: the compared one is `ts`
 * and `rs`, and the other is worked out from it. The compare checks a missing finding on both.
 */
const bothFindingStages = (stage, ts, rs, pay) =>
  stage === 'audit'
    ? { payload: { ts: { ...pay, ...blockOf(ts) }, rs: { ...pay, ...blockOf(rs) } } }
    : { audit: { ts: auditFrom(ts), rs: auditFrom(rs) } };
const datesRun = (ts, rs, { stage = 'audit', req = OUT_REQ, pay = OUT_PAY } = {}) =>
  compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, req, pay, also: bothFindingStages(stage, ts, rs, pay) }], { stage }), ownAllowed);

test('dates-out-of-order: the finding the plugin\'s own dates give may appear, with the worst severity', () => {
  const ok = datesRun(auditOf([], null), auditOf([datesFinding(OUT_PAIRS)], 'warn'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed dates-out-of-order: requests 1, fields 25\n  findings that appear or go: 1 requests/);
  // Beside another finding, which stays as it is and in its place.
  const beside = datesRun(auditOf([OTHER_INFO], 'info'), auditOf([OTHER_INFO, datesFinding(OUT_PAIRS)], 'warn'));
  assert.equal(beside.status, 0, beside.stdout + beside.stderr);
  // A request date with no time, compared by day: the received date on the registered date's day is in order.
  const byDay = datesReq(null, '03/04/2019 07:05', '03/05/2019', '03/05/2019 08:15');
  const dayPay = rows(['FXP01', '2019-03-06T10:05:00', '2019-03-06T09:00:00']);
  const dayPairs = [pairOf('analysed', 'authorised', '2019-03-06T10:05:00', '2019-03-06T09:00:00', 'FXP01')];
  const day = datesRun(auditOf([], null), auditOf([datesFinding(dayPairs)], 'warn'), { req: byDay, pay: dayPay });
  assert.equal(day.status, 0, day.stdout + day.stderr);
});

test('dates-out-of-order: a pair missing or extra, a wrong value, name or count fails the run', () => {
  const run = (finding, worst = 'warn') => datesRun(auditOf([], null), auditOf([finding], worst)).status;
  const pairs = (i, change) => OUT_PAIRS.map((p, j) => (j === i ? { ...p, ...change } : p));
  assert.equal(run(datesFinding(OUT_PAIRS.slice(1))), 1, 'a pair missing');
  assert.equal(run(datesFinding([...OUT_PAIRS, pairOf('specimen', 'registered', '03/04/2019 07:05', '03/05/2019 08:15')])), 1, 'an extra pair');
  assert.equal(run(datesFinding(pairs(0, { earlier_value: '03/05/2019 09:21' }))), 1, 'a wrong earlier_value');
  assert.equal(run(datesFinding(pairs(0, { later_value: '03/05/2019 08:16' }))), 1, 'a wrong later_value');
  assert.equal(run(datesFinding(pairs(0, { earlier: 'specimen' }))), 1, 'a wrong earlier step');
  assert.equal(run(datesFinding(pairs(1, { later: 'authorised' }))), 1, 'a wrong later step');
  assert.equal(run(datesFinding(pairs(1, { test_code: 'FXP02' }))), 1, 'a wrong test code');
  assert.equal(run(datesFinding(pairs(0, { test_code: 'FXP01' }))), 1, 'a test code on a request pair');
  assert.equal(run(datesFinding(OUT_PAIRS, '3 pair(s) of dates are out of order.')), 1, 'a wrong count in the message');
  assert.equal(run({ ...datesFinding(OUT_PAIRS), severity: 'error' }, 'error'), 1, 'another severity');
  assert.equal(run({ ...datesFinding(OUT_PAIRS), class: 'dates_out_of_orderX' }), 1, 'another class');
  assert.equal(run({ ...datesFinding(OUT_PAIRS), panel_code: 'FXP01' }), 1, 'another key on the finding');
  assert.equal(run(datesFinding(OUT_PAIRS), 'error'), 1, 'a worst severity that is not the worst of the list');
  // Two dates findings.
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(OUT_PAIRS), datesFinding(OUT_PAIRS)], 'warn')).status, 1, 'two findings');
});

test('dates-out-of-order: a finding on a request whose dates are in order fails the run', () => {
  const inOrder = datesReq('03/04/2019 07:00', '03/04/2019 07:05', '03/05/2019 09:20', '03/05/2019 09:30');
  const r = datesRun(auditOf([], null), auditOf([datesFinding(OUT_PAIRS)], 'warn'), { req: inOrder, pay: rows(['FXP01', '2019-03-06T10:05:00', null]) });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // The plugin's request or payload stage missing: nothing to work it out from.
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(OUT_PAIRS)], 'warn'), { pay: { p: 'x' } }).status, 1);
});

test('dates-out-of-order: the right finding with another finding\'s content changed fails the run', () => {
  const changed = { ...OTHER_INFO, message: 'CHANGED' };
  const r = datesRun(auditOf([OTHER_INFO], 'info'), auditOf([changed, datesFinding(OUT_PAIRS)], 'warn'));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // The other finding moved after the new one.
  assert.equal(datesRun(auditOf([OTHER_INFO], 'info'), auditOf([datesFinding(OUT_PAIRS), OTHER_INFO], 'warn')).status, 1);
});

test('dates-out-of-order: the payload\'s data quality block may come with the finding, or grow by it', () => {
  const block = (list, worst, at = NOW) => ({ ...OUT_PAY, data_quality: { max_severity: worst, audited_at: at, anomalies: list } });
  const run = (ts, rs) => datesRun(ts, rs, { stage: 'payload' }).status;
  assert.equal(run(OUT_PAY, block([datesFinding(OUT_PAIRS)], 'warn')), 0, 'the block comes');
  assert.equal(run(OUT_PAY, block([datesFinding(OUT_PAIRS)], 'warn', '2025-01-01T00:00:00.000Z')), 1, 'another clock');
  assert.equal(run(OUT_PAY, block([datesFinding(OUT_PAIRS)], 'info')), 1, 'a worst severity that is not the worst');
  assert.equal(run(block([OTHER_INFO], 'info'), block([OTHER_INFO, datesFinding(OUT_PAIRS)], 'warn')), 0, 'the block grows');
  assert.equal(run(block([OTHER_INFO], 'info'), block([OTHER_INFO, datesFinding(OUT_PAIRS)], 'info')), 1, 'the worst severity does not rise');
  assert.equal(run(block([OTHER_INFO], 'info', '2025-01-01T00:00:00.000Z'), block([OTHER_INFO, datesFinding(OUT_PAIRS)], 'warn')), 1, 'audited_at changed on a block that was there');
  assert.equal(run(OUT_PAY, block([datesFinding(OUT_PAIRS.slice(1))], 'warn')), 1, 'a pair missing in the block');
  const wrongValue = OUT_PAIRS.map((p, i) => (i === 1 ? { ...p, later_value: '2019-03-03T10:06:00' } : p));
  assert.equal(run(OUT_PAY, block([datesFinding(wrongValue)], 'warn')), 1, 'a wrong value in the block');
  assert.equal(run(OUT_PAY, block([{ ...datesFinding(OUT_PAIRS), message: 'ANY' }], 'warn')), 1, 'a wrong message in the block');
});

test('dates-out-of-order: the finding may appear where a date-of-birth finding goes, and must still be its own', () => {
  const gone = afterSpecimen('03/04/2019', '03/04/2019 07:05');
  const run = (ts, rs, stage = 'audit') =>
    compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg: NO_AGE, req: OUT_REQ, pay: OUT_PAY, also: bothFindingStages(stage, ts, rs, OUT_PAY) }], { stage }), ownAllowed);
  const ok = run(auditOf([OTHER_INFO, gone], 'error'), auditOf([OTHER_INFO, datesFinding(OUT_PAIRS)], 'warn'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(run(auditOf([OTHER_INFO, gone], 'error'), auditOf([OTHER_INFO, datesFinding(OUT_PAIRS.slice(1))], 'warn')).status, 1, 'a pair missing');
  assert.equal(run(auditOf([OTHER_INFO, gone], 'error'), auditOf([OTHER_INFO, datesFinding(OUT_PAIRS)], 'error')).status, 1, 'the worst severity');
  // In the payload, where the block stays and the finding takes the place of the one that went.
  const block = (list, worst) => ({ ...OUT_PAY, data_quality: { max_severity: worst, audited_at: NOW, anomalies: list } });
  const pay = run(block([OTHER_INFO, gone], 'error'), block([OTHER_INFO, datesFinding(OUT_PAIRS)], 'warn'), 'payload');
  assert.equal(pay.status, 0, pay.stdout + pay.stderr);
  const wrong = OUT_PAIRS.map((p, i) => (i === 0 ? { ...p, earlier_value: '03/05/2019 09:21' } : p));
  assert.equal(run(block([OTHER_INFO, gone], 'error'), block([OTHER_INFO, datesFinding(wrong)], 'warn'), 'payload').status, 1, 'a wrong value');
});

// ---- dates-out-of-order: ten minutes allowed, five panels skipped ----

/** Registered at 08:15 on 03/05/2019, nothing else on the request. */
const REG_ONLY = datesReq(null, null, null, '03/05/2019 08:15');
/** The five panel codes the dates rule gives no pair (`doc_panels` and `info_panels` in `src/site.rs`). */
const SKIPPED = ['ARTID', 'EIDID', 'VLID', 'TBCOL', 'COL'];

test('dates-out-of-order: two timed steps more than 10 minutes apart give a pair, 10 or fewer give none', () => {
  // Analysed 11 minutes before registration: the one pair.
  const eleven = rows(['FXP01', '2019-03-05T08:04:00', null]);
  const elevenPairs = [pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-05T08:04:00', 'FXP01')];
  const ok = datesRun(auditOf([], null), auditOf([datesFinding(elevenPairs)], 'warn'), { req: REG_ONLY, pay: eleven });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // The same finding missing its pair 11 minutes apart: the finding of the remaining pairs fails.
  const elevenAndDay = rows(['FXP01', '2019-03-05T08:04:00', null], ['FXP02', '2019-03-04T08:15:00', null]);
  const both = [...elevenPairs, pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-04T08:15:00', 'FXP02')];
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(both)], 'warn'), { req: REG_ONLY, pay: elevenAndDay }).status, 0);
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(both.slice(1))], 'warn'), { req: REG_ONLY, pay: elevenAndDay }).status, 1, 'the 11-minute pair missing');
  // Analysed 5 or 10 minutes before registration: in order, so a finding that holds the pair fails.
  for (const at of ['2019-03-05T08:10:00', '2019-03-05T08:05:00']) {
    const pay = rows(['FXP01', at, null]);
    const r = datesRun(auditOf([], null), auditOf([datesFinding([pairOf('registered', 'analysed', '03/05/2019 08:15', at, 'FXP01')])], 'warn'), { req: REG_ONLY, pay });
    assert.equal(r.status, 1, at + r.stdout);
    // And no finding there passes.
    const none = datesRun(auditOf([], null), auditOf([], null), { req: REG_ONLY, pay });
    assert.equal(none.status, 0, at + none.stdout + none.stderr);
  }
  // A step with no time is still compared by day: received 03/05/2019 against an analysis at
  // 23:59 the day before is a pair, though 00:00 is only one minute after it.
  const byDay = datesReq(null, null, '03/05/2019', null);
  const lateNight = rows(['FXP01', '2019-03-04T23:59:00', null]);
  const dayPair = [pairOf('received', 'analysed', '03/05/2019', '2019-03-04T23:59:00', 'FXP01')];
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(dayPair)], 'warn'), { req: byDay, pay: lateNight }).status, 0);
  assert.equal(datesRun(auditOf([], null), auditOf([], null), { req: byDay, pay: lateNight }).status, 1, 'the by-day pair missing');
});

test('dates-out-of-order: an order row on a form or collection information panel gives no pair', () => {
  for (const code of SKIPPED) {
    // Analysed two days before registration, and authorised before analysed.
    const pay = rows([code, '2019-03-03T08:15:00', '2019-03-03T07:00:00']);
    const held = [
      pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-03T08:15:00', code),
      pairOf('registered', 'authorised', '03/05/2019 08:15', '2019-03-03T07:00:00', code),
      pairOf('analysed', 'authorised', '2019-03-03T08:15:00', '2019-03-03T07:00:00', code),
    ];
    const r = datesRun(auditOf([], null), auditOf([datesFinding(held)], 'warn'), { req: REG_ONLY, pay });
    assert.equal(r.status, 1, code + r.stdout);
    // Its only pairs are on that panel: no finding is expected, and none passes.
    const none = datesRun(auditOf([], null), auditOf([], null), { req: REG_ONLY, pay });
    assert.equal(none.status, 0, code + none.stdout + none.stderr);
    assert.match(none.stdout, /dates_out_of_order missing: 0 requests/);
  }
  // The code is matched exactly, as the plugin matches it.
  const lower = rows(['col', '2019-03-03T08:15:00', null]);
  const lowerPair = [pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-03T08:15:00', 'col')];
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(lowerPair)], 'warn'), { req: REG_ONLY, pay: lower }).status, 0);
});

test('dates-out-of-order: a skipped panel does not hide another row\'s pair', () => {
  const pay = rows(['TBCOL', '2019-03-03T08:15:00', null], ['FXP01', '2019-03-03T08:15:00', null], ['VLID', '2019-03-03T08:15:00', null]);
  const real = [pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-03T08:15:00', 'FXP01')];
  const ok = datesRun(auditOf([], null), auditOf([datesFinding(real)], 'warn'), { req: REG_ONLY, pay });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // With a skipped row's pair added, or with the real row's pair taken out, it fails.
  const extra = [pairOf('registered', 'analysed', '03/05/2019 08:15', '2019-03-03T08:15:00', 'TBCOL'), ...real];
  assert.equal(datesRun(auditOf([], null), auditOf([datesFinding(extra)], 'warn'), { req: REG_ONLY, pay }).status, 1);
  assert.equal(datesRun(auditOf([], null), auditOf([], null), { req: REG_ONLY, pay }).status, 1);
});

// ---- I1: a finding or a fix that stops appearing fails the run ----

test('I1: a request whose own dates are out of order and that has no finding fails the run', () => {
  // The review's `miss` folder: received 03/05/2019 09:20, registered 08:15, one row analysed
  // 2019-03-03, and no finding on either side.
  const r = datesRun(auditOf([], null), auditOf([], null));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /== stage audit ==[\s\S]*dates_out_of_order missing: 1 requests/);
  assert.match(r.stdout, /== stage payload ==[\s\S]*dates_out_of_order missing: 1 requests/);
  assert.match(r.stdout, /result: FAIL/);
  // Missing from the payload's block only.
  const payOnly = compareWith(
    runWithDict([{ key: 'ZZFIX00001', ts: auditOf([], null), rs: auditOf([datesFinding(OUT_PAIRS)], 'warn'), req: OUT_REQ, pay: OUT_PAY }], { stage: 'audit' }),
    ownAllowed,
  );
  assert.equal(payOnly.status, 1, payOnly.stdout);
  assert.match(payOnly.stdout, /== stage payload ==[\s\S]*dates_out_of_order missing: 1 requests/);
  // Dates in order and no finding still passes.
  const inOrder = datesReq('03/04/2019 07:00', '03/04/2019 07:05', '03/05/2019 09:20', '03/05/2019 09:30');
  const ok = datesRun(auditOf([], null), auditOf([], null), { req: inOrder, pay: rows(['FXP01', '2019-03-06T10:05:00', null]) });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /dates_out_of_order missing: 0 requests/);
});

test('I1: a zero-time date the plugin no longer writes as a date fails the run', () => {
  // The review's `drop` folder: a collected date of 4 March 2019 with a zero time, and a null
  // CollectedDateTime on both sides.
  const nulls = { TakenDateTime: null, CollectedDateTime: null, ReceivedInLabDateTime: null, RegisteredDateTime: null, DobAge: null };
  const r = one(nulls, nulls, regRecord([[159, MARCH_4]]), 'request');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /zero-time date missing: 1 requests/);
  for (const [field, dateAt] of LONG_DATES) {
    const reg = regRecord([[dateAt, MARCH_4]]);
    // The date with its 00:00 on both sides, as the plugin wrote it before the fix, fails.
    const midnight = { ...nulls, [field]: '03/04/2019 00:00' };
    assert.equal(one(midnight, midnight, reg, 'request').status, 1, field);
    // The date only, against the tool's null, passes.
    const ok = one(nulls, { ...nulls, [field]: '03/04/2019' }, reg, 'request');
    assert.equal(ok.status, 0, field + ok.stdout + ok.stderr);
    assert.match(ok.stdout, /zero-time date missing: 0 requests/);
  }
  // A timed date is not checked: its value is the tool's own.
  const timed = { ...nulls, CollectedDateTime: '03/04/2019 07:05' };
  assert.equal(one(timed, timed, regRecord([[159, MARCH_4], [163, TIMED]]), 'request').status, 0);
});

// ---- age-in-days: the date of birth is the collected day minus the days at 417 and 418 ----
//
// The record: collected 4 March 2019 07:05, and 0 + 12 x 256 = 3,072 days at bytes 417 and 418.
// The plugin's date of birth is 4 March 2019 less 3,072 days: 5 October 2010. The tool read byte
// 418 as 12 hours: 07:05 less 12 hours is 3 March 2019 19:05, so its date was 03/03/2019.

const AGE_DAYS = [[417, [0, 12]]];
const AGE_REG = regRecord([...COLLECTED_TIMED, ...AGE_DAYS]);
const AGE_BORN = '10/05/2010';
const AGE_TOOL = '03/03/2019';
const ageNotHeld = (n) => new RegExp(`date of birth from the age days not held: ${n} requests`);
/**
 * `one` for a request in the age-in-days gate, compared at `stage`: the request stage of both sides
 * holds the age's date of birth, as the plugin writes it, so the request stage's own probe holds.
 */
const AGE_REQ = { DobAge: AGE_BORN };
const aged = (ts, rs, reg, stage, births) => one(ts, rs, reg, stage, births, AGE_REQ);

test('age-in-days: the request date of birth is the collected day minus the days', () => {
  const run = (tool, plugin, reg = AGE_REG, births) => one({ DobAge: tool }, { DobAge: plugin }, reg, 'request', births);
  const ok = run(AGE_TOOL, AGE_BORN);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed age-in-days: requests 1, fields 1/);
  assert.match(ok.stdout, ageNotHeld(0));
  // A date one day off either way.
  assert.equal(run(AGE_TOOL, '10/04/2010').status, 1);
  assert.equal(run(AGE_TOOL, '10/06/2010').status, 1);
  // The date with a time, and the date in another form.
  assert.equal(run(AGE_TOOL, '10/05/2010 07:05').status, 1);
  assert.equal(run(AGE_TOOL, '2010-10-05').status, 1);
  // The old tool's value in the plugin's output: no field differs, and the run still fails.
  const old = run(AGE_TOOL, AGE_TOOL);
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, ageNotHeld(1));
  // No date of birth at all.
  assert.equal(run(AGE_TOOL, null).status, 1);
  // The years at 414 do not count where days are stored: 30 years and the same days give the same date.
  assert.equal(run(AGE_TOOL, AGE_BORN, regRecord([...COLLECTED_TIMED, ...AGE_DAYS, [414, [30]], [416, [9]]])).status, 0);
  // A collected date with no time: the tool had none, and the plugin's date is the same.
  const zero = regRecord([[159, MARCH_4], ...AGE_DAYS]);
  assert.equal(run(null, AGE_BORN, zero).status, 0);
  assert.equal(run(null, '10/04/2010', zero).status, 1);
});

test('age-in-days: a request outside the gate with a differing date of birth fails', () => {
  const run = (reg, births) => one({ DobAge: AGE_TOOL }, { DobAge: AGE_BORN }, reg, 'request', births);
  // A birth row that holds a date: the date of birth is the row's, not the age's.
  assert.equal(run(AGE_REG, [{ DOBDATE: '2010-10-05T00:00:00.000' }]).status, 1);
  // A birth row with no date leaves the age's date, so that one passes.
  assert.equal(run(AGE_REG, [{ DOBDATE: null }]).status, 0);
  // No days stored: years only, or the 12 at byte 416, which is not part of the age.
  assert.equal(run(regRecord([...COLLECTED_TIMED, [414, [8]]])).status, 1);
  assert.equal(run(regRecord([...COLLECTED_TIMED, [416, [12]]])).status, 1);
  // No collected date, a record too short to hold byte 418, and no registration row.
  assert.equal(run(regRecord(AGE_DAYS)).status, 1);
  assert.equal(run(AGE_REG.subarray(0, 418)).status, 1);
  assert.equal(run(null).status, 1);
});

test('age-in-days: the payload date of birth and the ages from it', () => {
  const lab = [{ received_at: '2019-03-05T09:20:00' }];
  // The tool: born 3 March 2019, 0 years and 2 days at the received date. The plugin: born 5
  // October 2010, 8 years (March is before October) and 3,072 + 1 = 3,073 whole days.
  const ts = { patient: { date_of_birth: '2019-03-03', patient_data: { age_years_at_received: 0 } }, lab_requests: lab, isolates: [{ patient_age_days: 2 }] };
  const rs = { patient: { date_of_birth: '2010-10-05', patient_data: { age_years_at_received: 8 } }, lab_requests: [{ ...lab[0], ...MARKED }], isolates: [{ patient_age_days: 3073 }] };
  const ok = aged(ts, rs, AGE_REG);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed age-in-days: requests 1, fields 3/);
  assert.match(ok.stdout, ageNotHeld(0));
  // A wrong value at each path.
  const born = (d) => ({ ...rs, patient: { ...rs.patient, date_of_birth: d } });
  assert.equal(aged(ts, born('2010-10-04'), AGE_REG).status, 1);
  assert.equal(aged(ts, born('10/05/2010'), AGE_REG).status, 1);
  assert.equal(aged(ts, { ...rs, patient: { ...rs.patient, patient_data: { age_years_at_received: 9 } } }, AGE_REG).status, 1);
  assert.equal(aged(ts, { ...rs, isolates: [{ patient_age_days: 3072 }] }, AGE_REG).status, 1);
  // The raw text is kept only for a date that does not read; this one does.
  assert.equal(aged(ts, { ...rs, patient: { ...rs.patient, patient_data: { age_years_at_received: 8, dob_or_age_raw: AGE_BORN } } }, AGE_REG).status, 1);
  // The tool's values left in the plugin's output: no field differs, and the run still fails.
  const old = aged(ts, ts, AGE_REG);
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, ageNotHeld(1));
  // An age the tool's values left while the date of birth moved.
  assert.equal(aged(ts, { ...rs, isolates: [{ patient_age_days: 2 }] }, AGE_REG).status, 1);
  // The same right values outside the gate, with no mark: a birth row that holds a date.
  assert.equal(aged(ts, { ...rs, lab_requests: lab }, AGE_REG, 'payload', [{ DOBDATE: '2010-10-05T00:00:00.000' }]).status, 1);
});

test('age-in-days: the FHIR birth date', () => {
  const patient = (d) => ({ resources: [{ resourceType: 'Patient', birthDate: d }] });
  const ok = aged(patient('2019-03-03'), patient('2010-10-05'), AGE_REG, 'fhir');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed age-in-days: requests 1, fields 1/);
  assert.equal(aged(patient('2019-03-03'), patient('2010-10-06'), AGE_REG, 'fhir').status, 1);
  assert.equal(aged(patient('2019-03-03'), patient('2010-10-05T00:00:00+03:00'), AGE_REG, 'fhir').status, 1);
  const old = aged(patient('2019-03-03'), patient('2019-03-03'), AGE_REG, 'fhir');
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, ageNotHeld(1));
  // Outside the gate: no days stored.
  assert.equal(aged(patient('2019-03-03'), patient('2010-10-05'), regRecord([...COLLECTED_TIMED, [414, [8]]]), 'fhir').status, 1);
});

test('age-in-days: a finding that reads the date of birth is the plugin\'s own', () => {
  // The tool's date, 03/03/2019, is after a taken date of 1 February 2019, so the tool has the
  // finding. The plugin's, 10/05/2010, is not, so the finding goes.
  const events = ['02/01/2019 10:00', '03/04/2019 07:05'];
  const req = asked(AGE_BORN, ...events);
  const toolFinding = { ...afterSpecimen(AGE_TOOL, events[1]), details: { dob_raw: AGE_TOOL, taken_at_raw: events[0], collected_at_raw: events[1], received_at_raw: null } };
  const run = (ts, rs, stage = 'audit', r = req, reg = AGE_REG) => one(ts, rs, reg, stage, undefined, r);
  const ok = run(audit([OTHER, toolFinding], 'error'), audit([OTHER], 'warn'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed age-in-days: requests 1, fields \d+\n  findings that appear or go: 1 requests/);
  // The tool's finding kept in the plugin's output: no field differs, and the run still fails.
  const kept = run(audit([OTHER, toolFinding], 'error'), audit([OTHER, toolFinding], 'error'));
  assert.equal(kept.status, 1, kept.stdout);
  assert.match(kept.stdout, ageNotHeld(1));
  // A finding of the plugin's date that its own dates do not give.
  assert.equal(run(audit([OTHER, toolFinding], 'error'), audit([OTHER, { ...toolFinding, message: `Patient DOB "${AGE_BORN}" is after the earliest specimen-event date.`, details: { ...toolFinding.details, dob_raw: AGE_BORN } }], 'error')).status, 1);
  // Another finding goes with it, or the worst severity is not the plugin's own.
  assert.equal(run(audit([OTHER, toolFinding], 'error'), audit([], null)).status, 1);
  assert.equal(run(audit([OTHER, toolFinding], 'error'), audit([OTHER], 'error')).status, 1);
  // The plugin's own request stage holds another date of birth.
  assert.equal(run(audit([OTHER, toolFinding], 'error'), audit([OTHER], 'warn'), 'audit', asked('10/04/2010', ...events)).status, 1);

  // 40 days stored: the plugin's date, 23 January 2019, is after a taken date of 1 January 2019,
  // so the finding stays and holds the new date. The tool had no age (all three of its bytes 0)
  // and took the collected date.
  const reg40 = regRecord([...COLLECTED_TIMED, [417, [40]]]);
  const early = ['01/01/2019 10:00', '03/04/2019 07:05'];
  const at = (dob) => ({ ...afterSpecimen(dob, early[1]), details: { dob_raw: dob, taken_at_raw: early[0], collected_at_raw: early[1], received_at_raw: null } });
  // The payload's block holds the same findings as the audit.
  const block = (list) => (list.length ? { p: 'x', data_quality: { max_severity: 'error', audited_at: NOW, anomalies: list } } : { p: 'x' });
  const both = (toolDob, pluginDob, payloadDob = pluginDob) =>
    compareWith(
      runWithDict([{
        key: 'ZZFIX00001', ts: audit([at(toolDob)], 'error'), rs: audit([at(pluginDob)], 'error'), reg: reg40, req: asked('01/23/2019', ...early),
        also: { payload: { ts: block([at(toolDob)]), rs: block([at(payloadDob)]) } },
      }], { stage: 'audit' }),
      ownAllowed,
    );
  const changed = both('03/04/2019', '01/23/2019');
  assert.equal(changed.status, 0, changed.stdout + changed.stderr);
  assert.equal(both('03/04/2019', '01/22/2019').status, 1);
  // The payload's finding left at the tool's date.
  const stale = both('03/04/2019', '01/23/2019', '03/04/2019');
  assert.equal(stale.status, 1, stale.stdout);
  assert.match(stale.stdout, /== stage payload ==[\s\S]*date of birth from the age days not held: 1 requests/);
  // The payload's block goes with its only finding.
  const gone = run(block([toolFinding]), block([]), 'payload');
  assert.equal(gone.status, 0, gone.stdout + gone.stderr);
  const stays = run(block([toolFinding]), block([toolFinding]), 'payload');
  assert.equal(stays.status, 1, stays.stdout);
  assert.match(stays.stdout, ageNotHeld(1));
});

// ---- birth-date-estimated: a date of birth from the age carries a mark ----
//
// Where no birth row gives a date and the stored age gives one, the plugin adds one request
// attribute, `birth-date-estimated` with value true, last in each lab request's attributes and so
// last in each ServiceRequest's extensions. The tool has no such attribute.

const markExt = (code, value) => ({
  url: 'urn:openldr:ext:request-attribute',
  extension: [{ url: 'code', valueCoding: { system: 'urn:openldr:cs:request-attribute', code } }, { url: 'value', ...value }],
});
const MARK_EXT = markExt('birth-date-estimated', { valueBoolean: true });
const THERAPY = { code: 'therapy', valueString: 'T' };
const THERAPY_EXT = markExt('therapy', { valueString: 'T' });
/** A payload whose lab requests hold `attributes` each, beside a made-up registered-by fact. */
const facts = (...lists) => ({ lab_requests: lists.map((attributes) => ({ source_payload: { request_facts: { registered_by: 'Fake user', ...(attributes ? { attributes } : {}) } } })) });
/** A FHIR output with one ServiceRequest per list of extensions. */
const requests = (...lists) => ({ resources: [{ resourceType: 'Patient' }, ...lists.map((extension) => ({ resourceType: 'ServiceRequest', ...(extension ? { extension } : {}) }))] });
const markNotHeld = (n) => new RegExp(`mark of a date of birth from the age not held: ${n} requests`);
/** Years only: 30 years at 414, no days, collected 4 March 2019 07:05. */
const YEARS_REG = regRecord([...COLLECTED_TIMED, [414, [30]]]);

test('birth-date-estimated: the mark added last where the date of birth comes from the age passes', () => {
  for (const [label, reg] of [['days', AGE_REG], ['years only', YEARS_REG], ['collected with no time', regRecord([[159, MARCH_4], ...AGE_DAYS])]]) {
    const pay = aged(facts([THERAPY]), facts([THERAPY, MARK]), reg);
    assert.equal(pay.status, 0, label + pay.stdout + pay.stderr);
    assert.match(pay.stdout, /allowed birth-date-estimated: requests 1, fields 3/);
    assert.match(pay.stdout, markNotHeld(0));
    const fhir = aged(requests([THERAPY_EXT]), requests([THERAPY_EXT, MARK_EXT]), reg, 'fhir');
    assert.equal(fhir.status, 0, label + fhir.stdout + fhir.stderr);
    assert.match(fhir.stdout, /allowed birth-date-estimated: requests 1, fields 8/);
  }
  // A birth row whose date cannot be read leaves the age's date, and so the mark.
  assert.equal(aged(facts([THERAPY]), facts([THERAPY, MARK]), AGE_REG, 'payload', [{ DOBDATE: null }]).status, 0);
  // The mark as the only attribute, the only extension, and the first request fact.
  assert.equal(aged(facts(null), facts([MARK]), AGE_REG).status, 0);
  assert.equal(aged(requests(null), requests([MARK_EXT]), AGE_REG, 'fhir').status, 0);
  const empty = { lab_requests: [{ source_payload: { request_facts: {} } }] };
  const first = aged(empty, { lab_requests: [{ source_payload: { request_facts: { attributes: [MARK] } } }] }, AGE_REG);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  // Every lab request and every ServiceRequest carries it.
  assert.equal(aged(facts([THERAPY], null), facts([THERAPY, MARK], [MARK]), AGE_REG).status, 0);
  assert.equal(aged(requests([THERAPY_EXT], null), requests([THERAPY_EXT, MARK_EXT], [MARK_EXT]), AGE_REG, 'fhir').status, 0);
});

test('birth-date-estimated: a mark missing where it should be fails', () => {
  // Neither side has it: no field differs, and the run still fails.
  const pay = aged(facts([THERAPY]), facts([THERAPY]), AGE_REG);
  assert.equal(pay.status, 1, pay.stdout);
  assert.match(pay.stdout, markNotHeld(1));
  const years = aged(facts([THERAPY]), facts([THERAPY]), YEARS_REG);
  assert.equal(years.status, 1, years.stdout);
  assert.match(years.stdout, markNotHeld(1));
  const fhir = aged(requests([THERAPY_EXT]), requests([THERAPY_EXT]), AGE_REG, 'fhir');
  assert.equal(fhir.status, 1, fhir.stdout);
  assert.match(fhir.stdout, markNotHeld(1));
  assert.equal(aged(requests(null), requests(null), AGE_REG, 'fhir').status, 1);
  // One lab request or one ServiceRequest of two without it.
  assert.equal(aged(facts([THERAPY], null), facts([THERAPY, MARK], null), AGE_REG).status, 1);
  assert.equal(aged(requests([THERAPY_EXT], null), requests([THERAPY_EXT, MARK_EXT], null), AGE_REG, 'fhir').status, 1);
});

test('birth-date-estimated: a mark where the date of birth does not come from the age fails', () => {
  const run = (reg, births, stage = 'payload') =>
    stage === 'payload' ? aged(facts([THERAPY]), facts([THERAPY, MARK]), reg, stage, births) : aged(requests([THERAPY_EXT]), requests([THERAPY_EXT, MARK_EXT]), reg, stage, births);
  for (const stage of ['payload', 'fhir']) {
    // A birth row that holds a date.
    assert.equal(run(AGE_REG, [{ DOBDATE: '2010-10-05T00:00:00.000' }], stage).status, 1, stage);
    // No stored age (414, 417 and 418 are 0; 416 is not part of it), no collected date, a record
    // too short to hold byte 418, and no registration row.
    assert.equal(run(regRecord(COLLECTED_TIMED), undefined, stage).status, 1, stage);
    assert.equal(run(regRecord([...COLLECTED_TIMED, [416, [12]]]), undefined, stage).status, 1, stage);
    assert.equal(run(regRecord(AGE_DAYS), undefined, stage).status, 1, stage);
    assert.equal(run(AGE_REG.subarray(0, 418), undefined, stage).status, 1, stage);
    assert.equal(run(null, undefined, stage).status, 1, stage);
  }
});

test('birth-date-estimated: a mark of another value, code, shape or place fails', () => {
  const pay = (attributes) => aged(facts([THERAPY]), facts(attributes), AGE_REG).status;
  for (const value of [false, 'true', 1, null]) assert.equal(pay([THERAPY, { ...MARK, valueBoolean: value }]), 1, String(value));
  assert.equal(pay([THERAPY, { code: 'birth-date-estimated', valueString: 'true' }]), 1);
  assert.equal(pay([THERAPY, { ...MARK, code: 'newborn' }]), 1);
  assert.equal(pay([THERAPY, { ...MARK, extra: 1 }]), 1);
  // Not last, twice, or in place of the tool's attribute.
  assert.equal(pay([MARK, THERAPY]), 1);
  assert.equal(pay([THERAPY, MARK, MARK]), 1);
  assert.equal(pay([MARK]), 1);
  // Another fact changed beside it.
  assert.equal(aged(facts([THERAPY]), { lab_requests: [{ source_payload: { request_facts: { registered_by: 'Other user', attributes: [THERAPY, MARK] } } }] }, AGE_REG).status, 1);

  const fhir = (extension, resourceType = 'ServiceRequest') =>
    aged(requests([THERAPY_EXT]), { resources: [{ resourceType: 'Patient' }, { resourceType, extension }] }, AGE_REG, 'fhir').status;
  for (const value of [{ valueBoolean: false }, { valueBoolean: 'true' }, { valueString: 'true' }]) {
    assert.equal(fhir([THERAPY_EXT, markExt('birth-date-estimated', value)]), 1, JSON.stringify(value));
  }
  assert.equal(fhir([THERAPY_EXT, { ...MARK_EXT, url: 'urn:openldr:ext:other' }]), 1);
  assert.equal(fhir([THERAPY_EXT, { ...MARK_EXT, extension: [{ ...MARK_EXT.extension[0], valueCoding: { system: 'urn:other', code: 'birth-date-estimated' } }, MARK_EXT.extension[1]] }]), 1);
  assert.equal(fhir([MARK_EXT, THERAPY_EXT]), 1);
  assert.equal(fhir([THERAPY_EXT, MARK_EXT, MARK_EXT]), 1);
  assert.equal(fhir([THERAPY_EXT, { ...MARK_EXT, extension: [...MARK_EXT.extension, { url: 'note', valueString: 'x' }] }]), 1);
  // On a resource that is not a ServiceRequest.
  assert.equal(fhir([THERAPY_EXT, MARK_EXT], 'DiagnosticReport'), 1);
  // A request facts object the tool has empty gains the mark and another attribute.
  const empty = { lab_requests: [{ source_payload: { request_facts: {} } }] };
  assert.equal(aged(empty, { lab_requests: [{ source_payload: { request_facts: { attributes: [THERAPY, MARK] } } }] }, AGE_REG).status, 1);
});

// ---- birth-date-by-age: two birth dates are settled by the stored age ----
//
// The record: collected 4 March 2019 07:05, and 300 days at bytes 417 and 418 (0x2C, 0x01).
// 4 March 2019 less 300 days is 8 May 2018 (day 63 of 2019, 63 - 300 = -237, day 365 - 237 = 128
// of 2018). The tool took the first birth row, 1 January 2017, and wrote it in its ISO form.

const DAYS_300 = [[417, [0x2c, 0x01]]];
const BIRTHS_REG = regRecord([...COLLECTED_TIMED, ...DAYS_300]);
const born = (...dates) => dates.map((d) => ({ DOBDATE: `${d}T00:00:00.000` }));
const SETTLED = born('2017-01-01', '2018-05-08');
const UNSETTLED = born('2017-01-01', '2018-06-01');
const birthsNotHeld = (n) => new RegExp(`date of birth from the birth rows not held: ${n} requests`);
const disagree = (dates, ageDays) => ({
  class: 'birth_dates_disagree', severity: 'warn',
  message: 'The request has more than one date of birth and its stored age confirms none of them.',
  details: { dates, age_days: ageDays },
});
/** `finding` alone in an audit stage, and in a payload's block. */
const auditWith = (finding) => (finding ? audit([finding], 'warn') : audit([], null));
const blockWith = (finding) => (finding ? { p: 'x', data_quality: { max_severity: 'warn', audited_at: NOW, anomalies: [finding] } } : { p: 'x' });
/**
 * One request with birth rows, compared at `stage`, through the branch's own allowed file. Where
 * the rows give a `birth_dates_disagree` finding, `noted`, the plugin's audit and payload block
 * hold it alone in the stages not compared, as the plugin writes them.
 */
const birthsRun = (ts, rs, { stage = 'request', births = SETTLED, reg = BIRTHS_REG, req, noted } = {}) => {
  const also = {};
  if (stage !== 'audit') also.audit = { ts: auditWith(null), rs: auditWith(noted) };
  if (stage !== 'payload') also.payload = { ts: blockWith(null), rs: blockWith(noted) };
  return compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg, births, req, also }], { stage }), ownAllowed);
};

test('birth-date-by-age: the request date of birth is the birth date the stored age confirms', () => {
  const run = (tool, plugin, births = SETTLED, reg = BIRTHS_REG, noted) => birthsRun({ DobAge: tool }, { DobAge: plugin }, { births, reg, noted });
  const ok = run('2017-01-01T00:00:00.000Z', '05/08/2018');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed birth-date-by-age: requests 1, fields 1/);
  assert.match(ok.stdout, birthsNotHeld(0));
  // The rows in the other order, and a damaged row beside them, give the same.
  assert.equal(run('2018-05-08T00:00:00.000Z', '05/08/2018', born('2018-05-08', '2017-01-01')).status, 0);
  assert.equal(run('2017-01-01T00:00:00.000Z', '05/08/2018', [{ DOBDATE: null }, ...SETTLED]).status, 0);
  // A date one day off, the other row's date, or the date in another form.
  assert.equal(run('2017-01-01T00:00:00.000Z', '05/09/2018').status, 1);
  assert.equal(run('2018-05-08T00:00:00.000Z', '01/01/2017').status, 1);
  assert.equal(run('2017-01-01T00:00:00.000Z', '2018-05-08').status, 1);
  // The plugin's old first-row date, the tool's own date in the plugin's form: no rule allows it now.
  const old = run('2017-01-01T00:00:00.000Z', '01/01/2017');
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, birthsNotHeld(1));
  // None confirmed: the earliest, noted. Nothing to confirm with (no days stored): the same.
  const unsettled = disagree(['2017-01-01', '2018-06-01'], 300);
  assert.equal(run('2018-06-01T00:00:00.000Z', '01/01/2017', UNSETTLED, BIRTHS_REG, unsettled).status, 0);
  assert.equal(run('2018-06-01T00:00:00.000Z', '06/01/2018', UNSETTLED, BIRTHS_REG, unsettled).status, 1);
  const noDays = disagree(['2017-01-01', '2018-05-08'], null);
  assert.equal(run('2018-05-08T00:00:00.000Z', '01/01/2017', born('2018-05-08', '2017-01-01'), regRecord(COLLECTED_TIMED), noDays).status, 0);
  // A year below 1000 is padded to four digits.
  const early = disagree(['0999-01-01', '2017-01-01'], null);
  assert.equal(run('0999-01-01T00:00:00.000Z', '01/01/0999', born('2017-01-01', '0999-01-01'), regRecord(COLLECTED_TIMED), early).status, 0);
  assert.equal(run('0999-01-01T00:00:00.000Z', '01/01/999', born('2017-01-01', '0999-01-01'), regRecord(COLLECTED_TIMED), early).status, 1);
});

test('birth-date-by-age: a request outside the gate with a differing date of birth fails', () => {
  const patient = (d) => ({ resources: [{ resourceType: 'Patient', birthDate: d }] });
  const run = (births, reg = BIRTHS_REG) => birthsRun(patient('2017-01-01'), patient('2018-05-08'), { stage: 'fhir', births, reg, req: { DobAge: '05/08/2018' } });
  assert.equal(run(SETTLED).status, 0);
  // One distinct date: two rows on one day, outside the rule's gate; or one good row beside a
  // damaged one, in the gate, where 8 May 2018 is not the good row's date.
  for (const births of [born('2017-01-01', '2017-01-01'), [{ DOBDATE: '2017-01-01T00:00:00.000' }, { DOBDATE: '2018-13-08T00:00:00.000' }]]) {
    const r = run(births);
    assert.equal(r.status, 1, JSON.stringify(births) + r.stdout);
    assert.match(r.stdout, /allowed birth-date-by-age: requests 0, fields 0/);
  }
  // No registration row.
  assert.equal(run(SETTLED, null).status, 1);
});

test('birth-date-by-age: the payload date of birth and the ages from it, and the FHIR birth date', () => {
  const lab = [{ received_at: '2019-03-05T09:20:00' }];
  // Born 8 May 2018: 0 years at 5 March 2019, and 300 + 1 = 301 whole days.
  const ts = { patient: { date_of_birth: null, patient_data: { dob_or_age_raw: 'Sun Jan 01 2017 00:00:00 GMT+0000 (Coordinated Universal Time)' } }, lab_requests: lab, isolates: [{ patient_age_days: null }] };
  const rs = { patient: { date_of_birth: '2018-05-08', patient_data: { age_years_at_received: 0 } }, lab_requests: lab, isolates: [{ patient_age_days: 301 }] };
  const run = (plugin) => birthsRun(ts, plugin, { stage: 'payload', req: { DobAge: '05/08/2018' } });
  const ok = run(rs);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, birthsNotHeld(0));
  // A wrong value at each path. Neither birth-index-date nor this rule allows it, and the probe
  // counts each.
  for (const bad of [
    { ...rs, patient: { ...rs.patient, date_of_birth: '2017-01-01' } },
    { ...rs, patient: { ...rs.patient, patient_data: { age_years_at_received: 2 } } },
    { ...rs, isolates: [{ patient_age_days: 793 }] },
    { ...rs, patient: { ...rs.patient, patient_data: { age_years_at_received: 0, dob_or_age_raw: '05/08/2018' } } },
  ]) {
    const r = run(bad);
    assert.equal(r.status, 1, JSON.stringify(bad) + r.stdout);
    assert.match(r.stdout, birthsNotHeld(1));
  }
  const patient = (d) => ({ resources: [{ resourceType: 'Patient', ...(d ? { birthDate: d } : {}) }] });
  const fhir = (tool, plugin, o = {}) => birthsRun(patient(tool), patient(plugin), { stage: 'fhir', req: { DobAge: '05/08/2018' }, ...o });
  const okFhir = fhir(null, '2018-05-08');
  assert.equal(okFhir.status, 0, okFhir.stdout + okFhir.stderr);
  assert.match(okFhir.stdout, /allowed birth-index-date: requests 1, fields 1/);
  assert.equal(fhir(null, '2017-01-01').status, 1);
  const kept = fhir('2017-01-01', '2017-01-01');
  assert.equal(kept.status, 1, kept.stdout);
  assert.match(kept.stdout, birthsNotHeld(1));
  // FHIR keeps a real date only: 31 February 2017, the earliest, is no birth date there.
  const feb = { births: born('2017-03-01', '2017-02-31'), reg: regRecord(COLLECTED_TIMED), req: { DobAge: '02/31/2017' }, noted: disagree(['2017-02-31', '2017-03-01'], null) };
  const febOk = fhir(null, null, feb);
  assert.equal(febOk.status, 0, febOk.stdout + febOk.stderr);
  assert.equal(fhir(null, '2017-03-01', feb).status, 1);
  assert.equal(fhir(null, '2017-02-31', feb).status, 1);
});

test('birth-date-by-age: the finding of two birth dates the age does not confirm', () => {
  const req = asked('01/01/2017', null, '03/04/2019 07:05');
  const run = (ts, rs, { births = UNSETTLED, reg = BIRTHS_REG, r = req } = {}) =>
    compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg, births, req: r, also: bothFindingStages('audit', ts, rs, { p: 'x' }) }], { stage: 'audit' }), ownAllowed);
  const finding = disagree(['2017-01-01', '2018-06-01'], 300);
  const ok = run(audit([OTHER], 'warn'), audit([OTHER, finding], 'warn'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed birth-date-by-age: requests 1, fields 8\n  findings that appear or go: 1 requests/);
  assert.match(ok.stdout, birthsNotHeld(0));
  // The worst severity rises to warn with it.
  assert.equal(run(audit([], null), audit([finding], 'warn')).status, 0);
  assert.equal(run(audit([], null), audit([finding], null)).status, 1, 'the worst severity');
  // Nothing to confirm with: no days stored, or no collected date. The days are null, or stored.
  assert.equal(run(audit([OTHER], 'warn'), audit([OTHER, disagree(['2017-01-01', '2018-06-01'], null)], 'warn'), { reg: regRecord(COLLECTED_TIMED) }).status, 0);
  assert.equal(run(audit([OTHER], 'warn'), audit([OTHER, finding], 'warn'), { reg: regRecord(DAYS_300), r: asked('01/01/2017') }).status, 0);
  // A wrong date, order, count, day count, class, severity, message, or an extra key.
  for (const bad of [
    disagree(['2017-01-02', '2018-06-01'], 300),
    disagree(['2018-06-01', '2017-01-01'], 300),
    disagree(['2017-01-01'], 300),
    disagree(['2017-01-01', '2018-06-01'], 301),
    disagree(['2017-01-01', '2018-06-01'], null),
    { ...finding, class: 'birth_dates_disagreeX' },
    { ...finding, severity: 'error' },
    { ...finding, message: 'ANY' },
    { ...finding, panel_code: 'FXP01' },
  ]) {
    assert.equal(run(audit([OTHER], 'warn'), audit([OTHER, bad], bad.severity === 'error' ? 'error' : 'warn')).status, 1, JSON.stringify(bad));
  }
  // Not last, twice, or in place of another finding.
  assert.equal(run(audit([OTHER], 'warn'), audit([finding, OTHER], 'warn')).status, 1);
  assert.equal(run(audit([OTHER], 'warn'), audit([OTHER, finding, finding], 'warn')).status, 1);
  assert.equal(run(audit([OTHER], 'warn'), audit([finding], 'warn')).status, 1);
  // Missing where the rows give it: no field differs, and the run still fails.
  const missing = run(audit([OTHER], 'warn'), audit([OTHER], 'warn'));
  assert.equal(missing.status, 1, missing.stdout);
  assert.match(missing.stdout, /== stage audit ==[\s\S]*birth rows not held: 1 requests[\s\S]*== stage payload ==[\s\S]*birth rows not held: 1 requests/);
  // Where the stored age confirms a date there is no finding.
  const settled = { births: SETTLED, r: asked('05/08/2018', null, '03/04/2019 07:05') };
  assert.equal(run(audit([OTHER], 'warn'), audit([OTHER, disagree(['2017-01-01', '2018-05-08'], 300)], 'warn'), settled).status, 1);
  assert.equal(run(audit([OTHER], 'warn'), audit([OTHER], 'warn'), settled).status, 0);
  // The plugin's own request stage holds another date of birth.
  assert.equal(run(audit([OTHER], 'warn'), audit([OTHER, finding], 'warn'), { r: asked('06/01/2018', null, '03/04/2019 07:05') }).status, 1);
});

test('birth-date-by-age: the finding comes after the dates finding, and with the payload block', () => {
  const req = { ...OUT_REQ, DobAge: '01/01/2017' };
  const finding = disagree(['2017-01-01', '2018-06-01'], 300);
  const run = (ts, rs, stage = 'audit') =>
    compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg: BIRTHS_REG, births: UNSETTLED, req, pay: OUT_PAY, also: bothFindingStages(stage, ts, rs, OUT_PAY) }], { stage }), ownAllowed);
  const ok = run(auditOf([OTHER_INFO], 'info'), auditOf([OTHER_INFO, datesFinding(OUT_PAIRS), finding], 'warn'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed dates-out-of-order: requests 1/);
  assert.match(ok.stdout, /allowed birth-date-by-age: requests 1/);
  // In the other order, or the dates finding wrong beside it.
  assert.equal(run(auditOf([OTHER_INFO], 'info'), auditOf([OTHER_INFO, finding, datesFinding(OUT_PAIRS)], 'warn')).status, 1);
  assert.equal(run(auditOf([OTHER_INFO], 'info'), auditOf([OTHER_INFO, datesFinding(OUT_PAIRS.slice(1)), finding], 'warn')).status, 1);
  // The payload's block comes with the two, or grows by them.
  const block = (list, worst) => ({ ...OUT_PAY, ...(list.length ? { data_quality: { max_severity: worst, audited_at: NOW, anomalies: list } } : {}) });
  const comes = run(block([], null), block([datesFinding(OUT_PAIRS), finding], 'warn'), 'payload');
  assert.equal(comes.status, 0, comes.stdout + comes.stderr);
  assert.equal(run(block([OTHER_INFO], 'info'), block([OTHER_INFO, datesFinding(OUT_PAIRS), finding], 'warn'), 'payload').status, 0);
  assert.equal(run(block([OTHER_INFO], 'info'), block([OTHER_INFO, datesFinding(OUT_PAIRS), { ...finding, message: 'ANY' }], 'warn'), 'payload').status, 1);
});

test('birth-date-by-age: a finding that reads the date of birth is the plugin\'s own', () => {
  // The tool took 1 January 2020, after the collected date, so it has the finding. The plugin's
  // date, 8 May 2018 (confirmed by the 300 days), is not, so the finding goes.
  const births = born('2020-01-01', '2018-05-08');
  const toolFinding = afterSpecimen('01/01/2020', '03/04/2019 07:05');
  const req = asked('05/08/2018', null, '03/04/2019 07:05');
  const run = (ts, rs, r = req) => one(ts, rs, BIRTHS_REG, 'audit', births, r);
  const ok = run(audit([OTHER, toolFinding], 'error'), audit([OTHER], 'warn'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed birth-date-by-age: requests 1, fields \d+\n  findings that appear or go: 1 requests/);
  // The tool's finding kept: no field differs, and the run still fails.
  const kept = run(audit([OTHER, toolFinding], 'error'), audit([OTHER, toolFinding], 'error'));
  assert.equal(kept.status, 1, kept.stdout);
  assert.match(kept.stdout, birthsNotHeld(1));
  // Another finding goes with it.
  assert.equal(run(audit([OTHER, toolFinding], 'error'), audit([], null)).status, 1);
});

// ---- every request whose birth rows give a date: one distinct day or more ----
//
// The probe of birth-date-by-age runs for every request whose birth rows give a date, so a date of
// birth from one row, or from two rows on one day, is held too. Born 6 May 1990: at the received
// date, 5 March 2019, that is 28 years (May comes after March) and 10,530 whole days (6 May 1990 to
// 6 May 2019 is 29 x 365 days and the 7 leap days of 1992 to 2016, 10,592; 5 March to 6 May 2019
// is 26 + 30 + 6 = 62 days).

const ONE_BORN = born('1990-05-06');
const SAME_DAY = [{ DOBDATE: '1990-05-06T08:00:00.000' }, { DOBDATE: '1990-05-06T13:00:00.000' }];
const BORN_REQ = { DobAge: '05/06/1990' };

test('birth rows: the request date of birth from one row or from two rows on one day is held', () => {
  const run = (plugin, births, tool = '1990-05-06T08:00:00.000Z') => birthsRun({ DobAge: tool }, { DobAge: plugin }, { births });
  for (const births of [ONE_BORN, SAME_DAY]) {
    const ok = run('05/06/1990', births);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /allowed birth-index-date: requests 1, fields 1/);
    assert.match(ok.stdout, birthsNotHeld(0));
    // A wrong date, a day off, or none: the probe counts it.
    for (const bad of ['01/01/2000', '05/07/1990', null]) {
      const r = run(bad, births);
      assert.equal(r.status, 1, JSON.stringify(bad) + r.stdout);
      assert.match(r.stdout, birthsNotHeld(1));
    }
    // The same wrong date on both sides: no field differs, and the run still fails.
    const both = run('01/01/2000', births, '01/01/2000');
    assert.equal(both.status, 1, both.stdout);
    assert.match(both.stdout, birthsNotHeld(1));
  }
  // No birth row at all: birth-index-date allows nothing.
  assert.equal(run('05/06/1990', []).status, 1);
});

test('birth rows: the payload date of birth and the ages from one row, and the FHIR birth date', () => {
  const lab = [{ received_at: '2019-03-05T09:20:00' }];
  const ts = { patient: { date_of_birth: null, patient_data: { dob_or_age_raw: LONG } }, lab_requests: lab, isolates: [{ patient_age_days: null }] };
  const rs = { patient: { date_of_birth: '1990-05-06', patient_data: { age_years_at_received: 28 } }, lab_requests: lab, isolates: [{ patient_age_days: 10530 }] };
  const run = (plugin, births = ONE_BORN) => birthsRun(ts, plugin, { stage: 'payload', births, req: BORN_REQ });
  for (const births of [ONE_BORN, SAME_DAY]) {
    const ok = run(rs, births);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /allowed birth-index-date: requests 1, fields 4/);
    assert.match(ok.stdout, birthsNotHeld(0));
  }
  // A wrong value at each path, or the date of birth lost. birth-index-date allowed any of them
  // where the tool had none; now each must be the value the row gives.
  for (const bad of [
    { ...rs, patient: { ...rs.patient, date_of_birth: '1999-09-09' } },
    { ...rs, patient: { ...rs.patient, date_of_birth: '1990-05-07' } },
    { ...rs, patient: { ...rs.patient, date_of_birth: null } },
    { ...rs, patient: { ...rs.patient, patient_data: { age_years_at_received: 29 } } },
    { ...rs, isolates: [{ patient_age_days: 10531 }] },
    { ...rs, patient: { ...rs.patient, patient_data: { age_years_at_received: 28, dob_or_age_raw: '05/06/1990' } } },
  ]) {
    const r = run(bad);
    assert.equal(r.status, 1, JSON.stringify(bad) + r.stdout);
    assert.match(r.stdout, birthsNotHeld(1));
  }
  assert.equal(run({ ...rs, patient: { ...rs.patient, date_of_birth: '1999-09-09' } }, SAME_DAY).status, 1);
  // Neither side's patient holds a date of birth at all: the probe still holds the field.
  const unborn = (side) => ({ ...side, patient: { patient_data: side.patient.patient_data } });
  const none = birthsRun(unborn(ts), unborn(rs), { stage: 'payload', births: ONE_BORN, req: BORN_REQ });
  assert.equal(none.status, 1, none.stdout);
  assert.match(none.stdout, birthsNotHeld(1));
  const patient = (d) => ({ resources: [{ resourceType: 'Patient', ...(d ? { birthDate: d } : {}) }] });
  const fhir = (tool, plugin) => birthsRun(patient(tool), patient(plugin), { stage: 'fhir', births: ONE_BORN, req: BORN_REQ });
  const okFhir = fhir(null, '1990-05-06');
  assert.equal(okFhir.status, 0, okFhir.stdout + okFhir.stderr);
  assert.match(okFhir.stdout, /allowed birth-index-date: requests 1, fields 1/);
  assert.equal(fhir(null, '1990-05-07').status, 1);
  // Lost on both sides: no field differs, and the run still fails.
  const lost = fhir(null, null);
  assert.equal(lost.status, 1, lost.stdout);
  assert.match(lost.stdout, birthsNotHeld(1));
});

test('birth rows: a damaged row beside a good one no longer hides it', () => {
  const damagedFirst = [{ DOBDATE: null }, { DOBDATE: '1990-01-01T00:00:00.000' }];
  // The tool read the damaged row first and, with no stored age, took the collected date as the
  // date of birth. The plugin skips that row and takes the good one, 1 January 1990.
  const lost = { CollectedDateTime: '03/04/2019 07:05', DobAge: '03/04/2019' };
  const run = (dob) => one(lost, { ...lost, DobAge: dob }, NO_AGE, 'request', damagedFirst);
  const ok = run('01/01/1990');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed birth-date-by-age: requests 1, fields 1/);
  assert.match(ok.stdout, birthsNotHeld(0));
  // The date lost, a day off, or the tool's collected date left in place.
  for (const bad of [null, '01/02/1990', '03/04/2019']) {
    const r = run(bad);
    assert.equal(r.status, 1, JSON.stringify(bad) + r.stdout);
    assert.match(r.stdout, birthsNotHeld(1));
    assert.match(r.stdout, /allowed no-age-no-birth-date: requests 0, fields 0/);
  }
  // no-age-no-birth-date: one damaged row alone gives no date, so the date of birth is lost.
  const oneRow = one(lost, { ...lost, DobAge: null }, NO_AGE, 'request', [{ DOBDATE: null }]);
  assert.equal(oneRow.status, 0, oneRow.stdout);
  assert.match(oneRow.stdout, /allowed no-age-no-birth-date: requests 1, fields 1/);
  // age-in-days: the date of birth is the row's, not the age's.
  const patient = (d) => ({ resources: [{ resourceType: 'Patient', birthDate: d }] });
  assert.equal(one(patient('2019-03-03'), patient('2010-10-05'), AGE_REG, 'fhir', [{ DOBDATE: null }], { DobAge: AGE_BORN }).status, 0);
  const ageSecond = one(patient('2019-03-03'), patient('2010-10-05'), AGE_REG, 'fhir', damagedFirst, { DobAge: '01/01/1990' });
  assert.equal(ageSecond.status, 1, ageSecond.stdout);
  assert.match(ageSecond.stdout, /allowed age-in-days: requests 0, fields 0/);
  assert.equal(one(patient('2019-03-03'), patient('1990-01-01'), AGE_REG, 'fhir', damagedFirst, { DobAge: '01/01/1990' }).status, 0);
  // birth-date-estimated: no mark.
  assert.equal(one(facts([THERAPY]), facts([THERAPY, MARK]), AGE_REG, 'payload', damagedFirst, { DobAge: '01/01/1990' }).status, 1);
  assert.equal(one(facts([THERAPY]), facts([THERAPY]), AGE_REG, 'payload', damagedFirst, { DobAge: '01/01/1990' }).status, 0);
});

test('birth_date: a finding that appears holds the date the birth rows give, not the first row', () => {
  // date-with-no-time, with no collected date and no days stored: of 12 and 10 March 2019 the
  // plugin keeps the earliest, 10 March, and notes the two. The first row, 12 March, is not it.
  const r = regRecord([[666, MARCH_5], [414, [30]]]);
  const births = born('2019-03-12', '2019-03-10');
  const appeared = (dob) => ({
    class: 'dob_after_specimen_date', severity: 'error',
    message: `Patient DOB "${dob}" is after the earliest specimen-event date.`,
    details: { dob_raw: dob, taken_at_raw: null, collected_at_raw: null, received_at_raw: '03/05/2019' },
  });
  const noted = disagree(['2019-03-10', '2019-03-12'], null);
  const run = (dob) => {
    const ts = audit([OTHER], 'warn');
    const rs = audit([OTHER, appeared(dob), noted], 'error');
    return compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg: r, births, req: asked(dob, null, null, '03/05/2019'), also: bothFindingStages('audit', ts, rs, { p: 'x' }) }], { stage: 'audit' }), ownAllowed);
  };
  const ok = run('03/10/2019');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed date-with-no-time: requests 1/);
  assert.equal(run('03/12/2019').status, 1);
});

// ---- taken-date-by-collected: two taken dates are settled by the collected day ----
//
// The record: collected 4 March 2019 07:05 and no taken date of its own (bytes 615 to 618 are 0).
// The tool took the first taken row, 9 March 2019. The plugin takes the row on the collected day.

const TAKEN_REG = regRecord(COLLECTED_TIMED);
const takenRows = (...dates) => dates.map((d) => ({ TAKENDATE: `${d}T00:00:00.000` }));
const TWO_TAKEN = takenRows('2019-03-09', '2019-03-04');
const takenNotHeld = (n) => new RegExp(`taken date from two or more taken dates not held: ${n} requests`);
/**
 * One request with taken rows, compared at `stage`. `also` is another stage of both sides. `req`
 * is the request stage of both sides when another stage is compared.
 */
const takenRun = (ts, rs, { stage = 'request', taken = TWO_TAKEN, reg = TAKEN_REG, also, req } = {}) =>
  compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg, taken, req, also }], { stage }), ownAllowed);
/** The request stage of a plugin that takes 4 March 2019 from TWO_TAKEN, with or without a collected date. */
const TAKEN_REQ = { TakenDateTime: '2019-03-04' };

test('taken-date-by-collected: the request taken date is the taken row on the collected day', () => {
  const run = (tool, plugin, o) => takenRun({ TakenDateTime: tool }, { TakenDateTime: plugin }, o);
  const ok = run('2019-03-09', '2019-03-04');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed taken-date-by-collected: requests 1, fields 1/);
  assert.match(ok.stdout, takenNotHeld(0));
  // In any order, with a damaged row beside them, or with a time of day on the row.
  assert.equal(run('2019-03-04', '2019-03-04', { taken: takenRows('2019-03-04', '2019-03-09') }).status, 0);
  assert.equal(run('2019-03-09', '2019-03-04', { taken: [{ TAKENDATE: 'x' }, ...TWO_TAKEN] }).status, 0);
  assert.equal(run('2019-03-09', '2019-03-04', { taken: [{ TAKENDATE: '2019-03-09T00:00:00.000' }, { TAKENDATE: '2019-03-04T23:30:00.000' }] }).status, 0);
  // None on the collected day: the earliest, by number. As text, 2019 comes before 999.
  assert.equal(run('2019-03-09', '2019-03-06', { taken: takenRows('2019-03-09', '2019-03-06') }).status, 0);
  assert.equal(run('2019-03-06', '999-03-09', { taken: takenRows('2019-03-06', '0999-03-09') }).status, 0);
  assert.equal(run('999-03-09', '2019-03-06', { taken: takenRows('0999-03-09', '2019-03-06') }).status, 1);
  // No collected date: the earliest.
  assert.equal(run('2019-03-09', '2019-03-04', { reg: regRecord([]) }).status, 0);
  // A wrong date, the other row, or another form.
  assert.equal(run('2019-03-09', '2019-03-05').status, 1);
  assert.equal(run('2019-03-04', '2019-03-09').status, 1);
  assert.equal(run('2019-03-09', '03/04/2019').status, 1);
  // The old first row on both sides: no field differs, and the run still fails.
  const old = run('2019-03-09', '2019-03-09');
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, takenNotHeld(1));
});

test('taken-date-by-collected: a request outside the gate with a differing taken date fails', () => {
  const run = (o) => takenRun({ TakenDateTime: '2019-03-09' }, { TakenDateTime: '2019-03-04' }, o).status;
  // The registration's own taken date (MS-DOS 4 March 2019 07:00:10) wins, so the rows are not read.
  assert.equal(run({ reg: regRecord([...COLLECTED_TIMED, [615, [0x05, 0x38, 0x64, 0x4e]]]) }), 1);
  // One distinct day: two rows on one day, or one good row and one damaged.
  assert.equal(run({ taken: [{ TAKENDATE: '2019-03-09T08:00:00.000' }, { TAKENDATE: '2019-03-09T09:00:00.000' }] }), 1);
  assert.equal(run({ taken: [{ TAKENDATE: '2019-03-09T00:00:00.000' }, { TAKENDATE: '2019-3-04' }] }), 1);
  // No registration row.
  assert.equal(run({ reg: null }), 1);
});

test('taken-date-by-collected: every lab request holds the taken date', () => {
  const lab = (...dates) => ({ lab_requests: dates.map((d) => ({ taken_datetime: d })) });
  const run = (ts, rs) => takenRun(ts, rs, { stage: 'payload', req: TAKEN_REQ });
  const ok = run(lab('2019-03-09', '2019-03-09'), lab('2019-03-04', '2019-03-04'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed taken-date-by-collected: requests 1, fields 2/);
  assert.equal(run(lab('2019-03-09', '2019-03-09'), lab('2019-03-04', '2019-03-05')).status, 1);
  assert.equal(run(lab('2019-03-09'), lab('2019-03-04T00:00:00')).status, 1);
  const kept = run(lab('2019-03-09', '2019-03-09'), lab('2019-03-04', '2019-03-09'));
  assert.equal(kept.status, 1, kept.stdout);
  assert.match(kept.stdout, takenNotHeld(1));
});

// The taken date also reaches the audit's dob_after_specimen_date, ages and FHIR times. Each is
// worked out again from the plugin's own values.

/** dob_after_specimen_date as `patient` in `src/audit.rs` writes it. */
const afterEvents = (dob, taken, collected, received = null) => ({
  class: 'dob_after_specimen_date', severity: 'error',
  message: `Patient DOB "${dob}" is after the earliest specimen-event date.`,
  details: { dob_raw: dob, taken_at_raw: taken, collected_at_raw: collected, received_at_raw: received },
});
/**
 * One request with taken rows, compared in the audit stage, its payload block the same findings.
 * `req` is the plugin's own request stage, on both sides.
 */
const takenAudit = (ts, rs, { taken = TWO_TAKEN, reg = TAKEN_REG, req } = {}) =>
  compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg, taken, req, also: bothFindingStages('audit', ts, rs, { p: 'x' }) }], { stage: 'audit' }), ownAllowed);

test('taken-date-by-collected: the finding that reads the taken date holds the plugin\'s own taken date', () => {
  // Collected 4 March 2019 07:05. The tool took 1 February 2019, the first row; the plugin takes
  // 4 March, the row on the collected day. A date of birth of 10 March is after both, so the
  // finding is on both sides and only its taken_at_raw moves.
  const taken = takenRows('2019-02-01', '2019-03-04');
  const req = asked('03/10/2019', '2019-03-04', '03/04/2019 07:05');
  const tool = afterEvents('03/10/2019', '2019-02-01', '03/04/2019 07:05');
  const own = afterEvents('03/10/2019', '2019-03-04', '03/04/2019 07:05');
  const ok = takenAudit(audit([OTHER, tool], 'error'), audit([OTHER, own], 'error'), { taken, req });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /== stage audit ==[\s\S]*allowed taken-date-by-collected: requests 1, fields 1\n  findings that appear or go: 1 requests/);
  assert.match(ok.stdout, takenNotHeld(0));
  // A wrong taken_at_raw: another date, or the tool's own left in place, which is no difference.
  const wrong = takenAudit(audit([OTHER, tool], 'error'), audit([OTHER, afterEvents('03/10/2019', '2019-03-05', '03/04/2019 07:05')], 'error'), { taken, req });
  assert.equal(wrong.status, 1, wrong.stdout);
  const kept = takenAudit(audit([OTHER, tool], 'error'), audit([OTHER, tool], 'error'), { taken, req });
  assert.equal(kept.status, 1, kept.stdout);
  assert.match(kept.stdout, /== stage audit ==[\s\S]*taken date from two or more taken dates not held: 1 requests/);
  // The plugin's own request stage holds another taken date.
  assert.equal(takenAudit(audit([OTHER, tool], 'error'), audit([OTHER, own], 'error'), { taken, req: { ...req, TakenDateTime: '2019-02-01' } }).status, 1);
  // Another finding changed beside it.
  assert.equal(takenAudit(audit([OTHER, tool], 'error'), audit([{ ...OTHER, message: 'CHANGED' }, own], 'error'), { taken, req }).status, 1);
});

test('taken-date-by-collected: the finding appears or goes as the plugin\'s own taken date gives it', () => {
  // No collected date: the plugin takes the earliest row, 4 March; the tool took 9 March. A date of
  // birth of 6 March is two days after the plugin's earliest event and before the tool's, so the
  // finding appears.
  const noCollected = regRecord([]);
  const req = asked('03/06/2019', '2019-03-04', null);
  const appeared = afterEvents('03/06/2019', '2019-03-04', null);
  const ok = takenAudit(audit([OTHER], 'warn'), audit([OTHER, appeared], 'error'), { reg: noCollected, req });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed taken-date-by-collected: requests 1, fields \d+\n  findings that appear or go: 1 requests/);
  // Missing where it belongs: no field differs, and the run still fails.
  const missing = takenAudit(audit([OTHER], 'warn'), audit([OTHER], 'warn'), { reg: noCollected, req });
  assert.equal(missing.status, 1, missing.stdout);
  assert.match(missing.stdout, /== stage audit ==[\s\S]*taken date from two or more taken dates not held: 1 requests/);
  // With the wrong worst severity.
  assert.equal(takenAudit(audit([OTHER], 'warn'), audit([OTHER, appeared], 'warn'), { reg: noCollected, req }).status, 1);

  // Collected 4 March. The tool took 1 March, the first row; the plugin takes 4 March. A date of
  // birth of 3 March is two days after the tool's 1 March and before the plugin's 4 March, so the
  // finding goes.
  const taken = takenRows('2019-03-01', '2019-03-04');
  const goneReq = asked('03/03/2019', '2019-03-04', '03/04/2019 07:05');
  const toolFinding = afterEvents('03/03/2019', '2019-03-01', '03/04/2019 07:05');
  const gone = takenAudit(audit([OTHER, toolFinding], 'error'), audit([OTHER], 'warn'), { taken, req: goneReq });
  assert.equal(gone.status, 0, gone.stdout + gone.stderr);
  // Left where it should have gone: no field differs, and the run still fails.
  const stays = takenAudit(audit([OTHER, toolFinding], 'error'), audit([OTHER, toolFinding], 'error'), { taken, req: goneReq });
  assert.equal(stays.status, 1, stays.stdout);
  assert.match(stays.stdout, /== stage audit ==[\s\S]*taken date from two or more taken dates not held: 1 requests/);
  // The same lists outside the gate: the registration's own taken date wins, so nothing moves.
  const own = regRecord([...COLLECTED_TIMED, [615, [0x05, 0x38, 0x64, 0x4e]]]);
  assert.equal(takenAudit(audit([OTHER, toolFinding], 'error'), audit([OTHER], 'warn'), { taken, reg: own, req: goneReq }).status, 1);
});

test('taken-date-by-collected: an age whose reference is the taken date', () => {
  // No received, registered or collected date: the reference is the taken date. Born 1 January
  // 2019: 62 days to 4 March (31 + 28 + 3), 67 to the tool's 9 March, and 0 years either way.
  const lab = (taken) => [{ taken_datetime: taken, collected_datetime: null, received_at: null }];
  const pay = (taken, days) => ({ patient: { date_of_birth: '2019-01-01', patient_data: { age_years_at_received: 0 } }, lab_requests: lab(taken), isolates: [{ patient_age_days: days }] });
  const run = (ts, rs, reg = regRecord([])) => takenRun(ts, rs, { stage: 'payload', reg, req: TAKEN_REQ });
  const ok = run(pay('2019-03-09', 67), pay('2019-03-04', 62));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed taken-date-by-collected: requests 1, fields 2/);
  assert.equal(run(pay('2019-03-09', 67), pay('2019-03-04', 63)).status, 1);
  const old = run(pay('2019-03-09', 67), { ...pay('2019-03-04', 67) });
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, takenNotHeld(1));
  // With a received date the reference is not the taken date, so the age may not move.
  const received = (taken, days) => ({ ...pay(taken, days), lab_requests: [{ ...lab(taken)[0], received_at: '2019-03-05' }] });
  assert.equal(run(received('2019-03-09', 67), received('2019-03-04', 62)).status, 1);
});

test('taken-date-by-collected: a FHIR time that falls back to the taken date', () => {
  // No collected or received date: a report's and an observation's effectiveDateTime, and a form's
  // authored, are the taken date as a date. The plugin's payload says so.
  const resources = (d) => ({ resources: [{ resourceType: 'DiagnosticReport', effectiveDateTime: d }, { resourceType: 'Observation', effectiveDateTime: d }, { resourceType: 'QuestionnaireResponse', authored: d }] });
  const lab = (taken, collected = null) => ({ lab_requests: [{ taken_datetime: taken, collected_datetime: collected, received_at: null }] });
  const run = (ts, rs, { payTool = lab('2019-03-09'), payPlugin = lab('2019-03-04') } = {}) =>
    takenRun(ts, rs, { stage: 'fhir', reg: regRecord([]), req: TAKEN_REQ, also: { payload: { ts: payTool, rs: payPlugin } } });
  const ok = run(resources('2019-03-09'), resources('2019-03-04'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /== stage fhir ==[\s\S]*allowed taken-date-by-collected: requests 1, fields 3/);
  assert.equal(run(resources('2019-03-09'), resources('2019-03-05')).status, 1);
  assert.equal(run(resources('2019-03-09'), resources('2019-03-04T00:00:00+03:00')).status, 1);
  const old = run(resources('2019-03-09'), resources('2019-03-09'));
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, /== stage fhir ==[\s\S]*taken date from two or more taken dates not held: 1 requests/);
  // On another resource type, or where the plugin's payload holds a collected date, it may not move.
  assert.equal(run({ resources: [{ resourceType: 'Specimen', effectiveDateTime: '2019-03-09' }] }, { resources: [{ resourceType: 'Specimen', effectiveDateTime: '2019-03-04' }] }).status, 1);
  const collected = lab('2019-03-04', '2019-03-04T07:05:00');
  assert.equal(run(resources('2019-03-09'), resources('2019-03-04'), { payTool: lab('2019-03-09', '2019-03-04T07:05:00'), payPlugin: collected }).status, 1);
});

test('taken-date-by-collected: the plugin\'s own check reads the taken date as its source', () => {
  const row = (disa, note) => ({ field: 'taken_at', status: 'match', disa, openldr_v1: '2019-03-04T09:45:00.000Z', ...(note ? { note } : {}) });
  const check = (r) => ({ twin_key: 'TZDISAZZFIX00001', v1: { found: true }, request: { fields: [r], summary: {} }, results: { observations: [], summary: {} }, passed: true });
  const tool = check(row('2019-03-09', 'matched via DISA fallback candidate'));
  // A twin run: the check alone is the tool's, the whole plugin's check is compared apart.
  const run = (plugin, req = { TakenDateTime: '2019-03-04', CollectedDateTime: '03/04/2019 07:05' }) => {
    const d = runWithDict([{ key: 'ZZFIX00001', ts: { ...req, TakenDateTime: '2019-03-09' }, rs: req, reg: TAKEN_REG, taken: TWO_TAKEN, also: { check: { ts: tool, rs: plugin } } }], { stage: 'request' });
    writeFileSync(join(d, 'rs-check.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: { check_alone: tool } }) + '\n');
    return compareWith(d, ownAllowed);
  };
  const ok = run(check(row('2019-03-04')));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, takenNotHeld(0));
  // A source fallback: the collected date was the source that matched.
  assert.equal(run(check(row('03/04/2019 07:05', 'matched via DISA fallback candidate'))).status, 0);
  assert.equal(run(check(row('2019-03-04', 'matched via DISA fallback candidate'))).status, 1);
  // The old first row as the source, or no taken_at row.
  const old = run(check(row('2019-03-09')));
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, takenNotHeld(1));
  assert.equal(run({ ...check(row('2019-03-04')), request: { fields: [], summary: {} } }).status, 1);
});

// ---- runs-per-order ----
//
// Made-up requests with one test code, FXP01, ordered once or twice on the registration (bytes 187
// and 194), and runs at indexes 1 to 3, a day apart, each with one count FXN01 equal to its index.
// The tool kept the latest run of the code across its orders; the plugin keeps each order's own
// latest run, and a spare run joins the last order. `runsSide` writes one side's four stages for
// a list of kept and dropped runs, each order's run fields and each result as [run, order]. Each
// test row's header holds the reviewer's initials ZZT at bytes 77 to 79 unless given others, so an
// order with a result is reviewed (F) and authorised by ZZT. No user is in the dictionary, so the
// initials are the name.

const RUN_DAYS = ['2019-03-06T10:11:12.000Z', '2019-03-07T10:11:12.000Z', '2019-03-08T10:11:12.000Z'];
const runObs = (index) => ({
  panelCode: 'FXP01', panelIndex: index, datestamp: RUN_DAYS[index - 1], orderIndex: 0, paramCode: 'FXN01',
  paramDesc: 'Made up count', value: index, valueStr: String(index), rawValue: 'r', type: '\u0001', isResulted: true,
});
const droppedRun = (index, by) => ({ panelCode: 'FXP01', panelIndex: index, supersededBy: by, observationCount: 1 });
const droppedFinding = (index, by) => ({
  class: 'panel_iterations_superseded',
  severity: 'info',
  message: `Panel "FXP01" iteration ${index} (1 observation) was superseded by iteration ${by}.`,
  panel_code: 'FXP01',
  panel_index: index,
  details: { superseded_by_panel_index: by, observation_count: 1, panel_description: 'Fake panel one' },
});
const ordersReg = (n) => regRecord(Array.from({ length: n }, (_, i) => [187 + i * 7, [...Buffer.from('FXP01')]]));
/** A test row's 80 header bytes: reviewer initials at 77, tester initials at 74. */
function runHeader({ reviewer = 'ZZT', tester = '' } = {}) {
  const b = Buffer.alloc(80);
  b.write(reviewer, 77, 'latin1');
  b.write(tester, 74, 'latin1');
  return b.toString('base64');
}
/** The test rows of runs `indexes`, dated as the runs, each header as `headers[index]` gives it. */
const testRows = (indexes, headers = {}) =>
  indexes.map((i) => ({ TESTCODE: 'FXP01', TESTINDEX: i, DATESTAMP: RUN_DAYS[i - 1].slice(0, -1), TESTDATA_STATUS: runHeader(headers[i]) }));
const EFFECTIVE = '2019-03-04T07:05:00+03:00';
const labResult = (index, obr) => ({
  source_test_code: 'FXP01', obr_set_id: obr, obx_set_id: 1, observation_code: { concept_code: 'FXN01' },
  result_value: String(index), numeric_value: index, isolate_index: null, raw_result: { disa_type_code: 1, raw_value: 'r' },
});
const obsResource = (n, index, obr) => ({
  resourceType: 'Observation', id: `R-obs-${n}`, status: 'final', code: { coding: [{ code: 'FXN01' }] },
  identifier: [{ system: 'urn:openldr:obx-set-id', value: '1' }], basedOn: [{ reference: `ServiceRequest/R-obr${obr}` }],
  effectiveDateTime: EFFECTIVE, valueQuantity: { value: index },
});

/** An order's run fields: a status alone, or { status, by, tester, rejection: [code, reason] }. */
const orderOf = (o) => ({ by: 'ZZT', tester: null, rejection: null, ...(typeof o === 'string' ? { status: o } : o) });
const REPORT = { I: 'partial', F: 'final', R: 'registered', X: 'cancelled' };
const EXT = 'urn:openldr:ext:';
/** A coded rejection reason in run `index`: the decoder drops it from the kept list. */
const rejectionObs = (index) => ({
  panelCode: 'FXP01', panelIndex: index, datestamp: RUN_DAYS[index - 1], orderIndex: 1, paramCode: 'RJREA',
  paramDesc: 'Made up rejection reason', value: 'Made up unsuitable', valueStr: 'Made up unsuitable', rawValue: 'FXRJ', type: '\u0003', isResulted: true,
});

function runsSide({ all, kept, dropped, statuses, results, extra = [] }) {
  const found = dropped.map(([i, by]) => droppedFinding(i, by));
  const worst = found.length ? 'info' : null;
  const orders = statuses.map(orderOf);
  const resources = [{ resourceType: 'Patient', id: 'P' }];
  orders.forEach((o, i) => {
    const obr = i + 1;
    const mine = results.map(([, r], n) => [r, n + 1]).filter(([r]) => r === obr).map(([, n]) => ({ reference: `Observation/R-obs-${n}` }));
    const extension = [
      ...(o.tester ? [{ url: EXT + 'tested-by', valueString: o.tester }] : []),
      ...(o.rejection ? [{ url: EXT + 'rejection', extension: [{ url: 'code', valueCode: o.rejection[0] }, { url: 'reason', valueString: o.rejection[1] }] }] : []),
    ];
    resources.push({ resourceType: 'ServiceRequest', id: `R-obr${obr}`, status: o.status === 'X' ? 'revoked' : 'completed', ...(extension.length ? { extension } : {}) });
    resources.push({
      resourceType: 'DiagnosticReport', id: `R-obr${obr}`, status: REPORT[o.status], effectiveDateTime: EFFECTIVE,
      ...(o.by ? { resultsInterpreter: [{ display: o.by }] } : {}), ...(mine.length ? { result: mine } : {}),
    });
  });
  results.forEach(([index, obr], n) => resources.push(obsResource(n + 1, index, obr)));
  const labRequest = (o, i) => ({
    obr_set_id: i + 1, panel_code: { concept_code: 'FXP01' }, analysis_at: null, authorised_at: null, result_status: o.status,
    tested_by: o.tester, authorised_by: o.by,
    source_payload: { request_facts: { registered_by: 'Fake user', ...(o.rejection ? { rejection_code: o.rejection[0], rejection_reason: o.rejection[1] } : {}) } },
  });
  return {
    observations: { kept: kept.map(runObs), superseded: dropped.map(([i, by]) => droppedRun(i, by)), all: [...all.map(runObs), ...extra] },
    audit: { scanned_observations: kept.length, anomalies: found, max_severity: worst },
    payload: {
      lab_requests: orders.map(labRequest),
      lab_results: results.map(([index, obr]) => labResult(index, obr)),
      ...(found.length ? { data_quality: { max_severity: worst, audited_at: NOW, anomalies: found } } : {}),
    },
    fhir: { resources },
  };
}

// Ordered twice, runs 1 and 2: each order keeps its run.
const TWICE = {
  tool: runsSide({ all: [1, 2], kept: [2], dropped: [[1, 2]], statuses: ['I', 'F'], results: [[2, 2]] }),
  plugin: runsSide({ all: [1, 2], kept: [1, 2], dropped: [], statuses: ['F', 'F'], results: [[1, 1], [2, 2]] }),
};
// Ordered twice, runs 1 to 3: run 3 is a spare run, so it joins order 2 and drops run 2. The tool
// kept run 3 only, and linked it to no order.
const SPARE = {
  tool: runsSide({ all: [1, 2, 3], kept: [3], dropped: [[1, 3], [2, 3]], statuses: ['I', 'I'], results: [] }),
  plugin: runsSide({ all: [1, 2, 3], kept: [1, 3], dropped: [[2, 3]], statuses: ['F', 'F'], results: [[1, 1], [3, 2]] }),
  tests: testRows([1, 2, 3]),
};
// Ordered twice, runs 1 to 3, run 1 with no result: it still holds order 1, so runs 2 and 3 share
// order 2. The kept runs are the tool's; run 3's result now links to order 2.
const EMPTY_FIRST = {
  tool: runsSide({ all: [2, 3], kept: [3], dropped: [[2, 3]], statuses: ['I', 'I'], results: [] }),
  plugin: runsSide({ all: [2, 3], kept: [3], dropped: [[2, 3]], statuses: ['I', 'F'], results: [[3, 2]] }),
  tests: testRows([1, 2, 3]),
};
// Ordered once, runs 1 and 2: run 2 is a spare run of the one order, and its result now links to it.
const ONCE = {
  tool: runsSide({ all: [1, 2], kept: [2], dropped: [[1, 2]], statuses: ['I'], results: [] }),
  plugin: runsSide({ all: [1, 2], kept: [2], dropped: [[1, 2]], statuses: ['F'], results: [[2, 1]] }),
  reg: ordersReg(1),
};
// Ordered once, runs 1 and 2, run 2 with no result and another reviewer and a tester in its header.
// The kept runs are the tool's, but run 2 now joins the order and is its latest run, so the order's
// reviewer and tester are run 2's.
const HEADER_ONLY = {
  tool: runsSide({ all: [1], kept: [1], dropped: [], statuses: ['F'], results: [[1, 1]] }),
  plugin: runsSide({ all: [1], kept: [1], dropped: [], statuses: [{ status: 'F', by: 'ZZR', tester: 'TT1' }], results: [[1, 1]] }),
  reg: ordersReg(1),
  tests: testRows([1, 2], { 2: { reviewer: 'ZZR', tester: 'TT1' } }),
};
// Ordered once, runs 1 and 2, run 2 with only a coded rejection: run 2 now joins the order, so the
// order is rejected.
const REJECTED = {
  tool: runsSide({ all: [1], kept: [1], dropped: [], statuses: ['F'], results: [[1, 1]], extra: [rejectionObs(2)] }),
  plugin: runsSide({ all: [1], kept: [1], dropped: [], statuses: [{ status: 'X', rejection: ['FXRJ', 'Made up unsuitable'] }], results: [[1, 1]], extra: [rejectionObs(2)] }),
  reg: ordersReg(1),
};
// Ordered twice, runs 1 and 2, run 1 with no result: the order numbers fit the orders, so nothing
// moves.
const STILL = {
  tool: runsSide({ all: [2], kept: [2], dropped: [], statuses: ['I', 'F'], results: [[2, 2]] }),
  plugin: runsSide({ all: [2], kept: [2], dropped: [], statuses: ['I', 'F'], results: [[2, 2]] }),
};

const RUNS_STAGES = ['observations', 'audit', 'payload', 'fhir'];
/**
 * One request of `c`, its plugin side changed by `edit`, compared with the own allowed file.
 * `dict`, when given, is the dictionary's { params, comments } (`writeDict`).
 */
function runsRun(c, edit = () => {}, { reg = c.reg ?? ordersReg(2), tests = c.tests ?? testRows([1, 2]), dict = c.dict } = {}) {
  const plugin = structuredClone(c.plugin);
  edit(plugin);
  const also = Object.fromEntries(RUNS_STAGES.slice(1).map((s) => [s, { ts: c.tool[s], rs: plugin[s] }]));
  const d = runWithDict([{ key: 'ZZFIX00001', ts: c.tool.observations, rs: plugin.observations, reg, tests, also }], { stage: 'observations' });
  if (dict) writeDict(d, dict.params, dict.comments);
  return compareWith(d, ownAllowed);
}
const stageBlock = (out, stage) => out.split('== stage ').find((b) => b.startsWith(`${stage} ==`)) ?? '';
const runsNotHeld = (n) => new RegExp(`kept runs of each order not held: ${n} requests`);
/** The run fails, and the rule's own count says so in `stage`. */
function failsAt(r, stage) {
  assert.equal(r.status, 1, r.stdout);
  assert.match(stageBlock(r.stdout, stage), runsNotHeld(1), stage);
}

test('runs-per-order: each order keeps its own latest run, in every stage', () => {
  for (const [name, c] of Object.entries({ TWICE, SPARE, EMPTY_FIRST, ONCE })) {
    const r = runsRun(c);
    assert.equal(r.status, 0, name + '\n' + r.stdout + r.stderr);
    for (const stage of RUNS_STAGES) assert.match(stageBlock(r.stdout, stage), runsNotHeld(0), `${name} ${stage}`);
  }
  const r = runsRun(TWICE);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(r.stdout, stage), /allowed runs-per-order: requests 1, fields [1-9]/, stage);
  // The dropped-run finding goes in the audit and in the payload's block.
  assert.match(stageBlock(r.stdout, 'audit'), /allowed runs-per-order: requests 1, fields \d+\n {2}findings that appear or go: 1 requests/);
});

test('runs-per-order: a kept run too many fails', () => {
  // Ordered once: runs 1 and 2 are one order, so keeping both is one too many.
  failsAt(runsRun(TWICE, () => {}, { reg: ordersReg(1) }), 'observations');
  // Ordered twice with a spare run: run 2 is dropped by run 3.
  failsAt(runsRun(SPARE, (p) => {
    p.observations.kept = [1, 2, 3].map(runObs);
    p.observations.superseded = [];
  }), 'observations');
});

test('runs-per-order: a kept run too few fails', () => {
  failsAt(runsRun(TWICE, (p) => {
    p.observations.kept = [runObs(2)];
  }), 'observations');
  failsAt(runsRun(SPARE, (p) => {
    p.observations.kept = [runObs(1)];
  }), 'observations');
});

test('runs-per-order: a dropped run named, counted or ordered wrongly fails', () => {
  failsAt(runsRun(SPARE, (p) => {
    p.observations.superseded = [droppedRun(2, 1)];
  }), 'observations');
  failsAt(runsRun(SPARE, (p) => {
    p.observations.superseded = [{ ...droppedRun(2, 3), observationCount: 2 }];
  }), 'observations');
  failsAt(runsRun(SPARE, (p) => {
    p.observations.superseded = [droppedRun(1, 3), droppedRun(2, 3)];
  }), 'observations');
  // A run with no result still holds its order: keeping runs 2 and 3 apart is wrong.
  failsAt(runsRun(EMPTY_FIRST, (p) => {
    p.observations.kept = [2, 3].map(runObs);
    p.observations.superseded = [];
  }), 'observations');
});

test('runs-per-order: the dropped-run findings are worked out again', () => {
  // The tool's findings kept, a wrong message or count, or the run 1 finding left in the payload.
  failsAt(runsRun(SPARE, (p) => {
    p.audit.anomalies = [droppedFinding(1, 3), droppedFinding(2, 3)];
  }), 'audit');
  failsAt(runsRun(SPARE, (p) => {
    p.audit.anomalies = [{ ...droppedFinding(2, 3), message: 'Panel "FXP01" iteration 2 (1 observation) was superseded by iteration 9.' }];
  }), 'audit');
  failsAt(runsRun(TWICE, (p) => {
    p.audit.scanned_observations = 1;
  }), 'audit');
  failsAt(runsRun(SPARE, (p) => {
    p.payload.data_quality.anomalies = [droppedFinding(1, 3), droppedFinding(2, 3)];
  }), 'payload');
  // The block goes with its last finding; a block left with none fails.
  failsAt(runsRun(TWICE, (p) => {
    p.payload.data_quality = { max_severity: null, audited_at: NOW, anomalies: [] };
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.audit.max_severity = 'info';
  }), 'audit');
});

test('runs-per-order: a result of a dropped run in the payload fails', () => {
  failsAt(runsRun(SPARE, (p) => {
    p.payload.lab_results.push({ ...labResult(2, 2), obx_set_id: 2 });
  }), 'payload');
  failsAt(runsRun(SPARE, (p) => {
    p.payload.lab_results[1] = labResult(2, 2);
  }), 'payload');
  // A result missing, of the wrong value, or on the wrong order.
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_results.shift();
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_results[0].result_value = '9';
  }), 'payload');
  failsAt(runsRun(ONCE, (p) => {
    p.payload.lab_results[0].obr_set_id = 2;
  }), 'payload');
  // A moved order with a result is reviewed or not, never in progress; an order that did not move
  // keeps its status.
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[0].result_status = 'I';
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[1].result_status = 'R';
  }), 'payload');
  // Order 1's winner header holds reviewer initials, so it is F: an R there fails, in the payload
  // and in the report that follows it.
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[0].result_status = 'R';
    p.fhir.resources[2].status = 'registered';
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[0].result_status = 'R';
    p.fhir.resources[2].status = 'registered';
  }), 'fhir');
  // With no reviewer initials in run 1's header, R is right and F is wrong.
  const unreviewed = {
    tool: runsSide({ all: [1, 2], kept: [2], dropped: [[1, 2]], statuses: [{ status: 'I', by: null }, 'F'], results: [[2, 2]] }),
    plugin: runsSide({ all: [1, 2], kept: [1, 2], dropped: [], statuses: [{ status: 'R', by: null }, 'F'], results: [[1, 1], [2, 2]] }),
    tests: testRows([1, 2], { 1: { reviewer: '' } }),
  };
  const r = runsRun(unreviewed);
  assert.equal(r.status, 0, r.stdout);
  failsAt(runsRun(unreviewed, (p) => {
    p.payload.lab_requests[0].result_status = 'F';
    p.fhir.resources[2].status = 'final';
  }), 'payload');
});

test('runs-per-order: an order\'s header facts are worked out again', () => {
  // The authoriser or the tester of an order that moved, wrong in the payload or in FHIR.
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[0].authorised_by = 'ZZX';
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[0].tested_by = 'TT9';
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.payload.lab_requests[0].analysis_at = '2019-03-06T10:00:00';
  }), 'payload');
  failsAt(runsRun(TWICE, (p) => {
    p.fhir.resources[2].resultsInterpreter = [{ display: 'ZZX' }];
  }), 'fhir');
  failsAt(runsRun(HEADER_ONLY, (p) => {
    p.fhir.resources[1].extension[0].valueString = 'TT9';
  }), 'fhir');
});

test('runs-per-order: a spare run with no result that changes its order\'s header', () => {
  const ok = runsRun(HEADER_ONLY);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  assert.match(stageBlock(ok.stdout, 'payload'), /allowed runs-per-order: requests 1, fields 2/);
  // The tool's header facts, kept by the plugin: the guard counts it in the payload and FHIR.
  const old = runsRun(HEADER_ONLY, (p) => Object.assign(p, structuredClone(HEADER_ONLY.tool)));
  assert.equal(old.status, 1, old.stdout);
  for (const stage of ['payload', 'fhir']) assert.match(stageBlock(old.stdout, stage), runsNotHeld(1), stage);
  // The new reviewer without the new tester fails.
  failsAt(runsRun(HEADER_ONLY, (p) => {
    p.payload.lab_requests[0].tested_by = null;
  }), 'payload');
});

test('runs-per-order: a rejection a spare run brings is worked out again', () => {
  const ok = runsRun(REJECTED);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  const old = runsRun(REJECTED, (p) => Object.assign(p, structuredClone(REJECTED.tool)));
  assert.equal(old.status, 1, old.stdout);
  for (const stage of ['payload', 'fhir']) assert.match(stageBlock(old.stdout, stage), runsNotHeld(1), stage);
  // A wrong reason, no rejection code, or a ServiceRequest that is not revoked.
  failsAt(runsRun(REJECTED, (p) => {
    p.payload.lab_requests[0].source_payload.request_facts.rejection_reason = 'Another reason';
  }), 'payload');
  failsAt(runsRun(REJECTED, (p) => {
    delete p.payload.lab_requests[0].source_payload.request_facts.rejection_code;
  }), 'payload');
  failsAt(runsRun(REJECTED, (p) => {
    p.fhir.resources[1].status = 'completed';
  }), 'fhir');
});

// Ordered twice, runs 1 and 2, each with one organism FXECO: each order keeps its run, so there are
// now two isolates, one per order, numbered by run.
const ORGANISM = 'Made up rod bacterium';
const orgObs = (index) => ({ ...runObs(index), paramCode: 'ORGS', paramDesc: 'Made up organism', value: ORGANISM, valueStr: ORGANISM, rawValue: 'FXECO', type: '\u0003' });
/** One side of the organism request: the kept runs, each order's status, each isolate as [run, order]. */
function orgSide(kept, statuses, isolates) {
  const side = runsSide({ all: [1, 2], kept: [], dropped: kept.length === 1 ? [[1, 2]] : [], statuses, results: [] });
  side.observations.all = [1, 2].map(orgObs);
  side.observations.kept = kept.map(orgObs);
  side.audit.scanned_observations = kept.length;
  side.payload.lab_results = isolates.map(([run, obr], n) => ({
    source_test_code: 'FXP01', obr_set_id: obr, obx_set_id: 1, observation_code: { concept_code: 'ORGS' }, result_value: ORGANISM,
    numeric_value: null, coded_value: 'FXECO', isolate_index: n + 1, raw_result: { disa_type_code: 3, raw_value: 'FXECO' },
  }));
  side.payload.isolates = isolates.map(([run, obr], n) => ({
    isolate_index: n + 1, obr_set_id: obr, source_test_code: 'FXP01',
    organism_code: { system_id: 'DEFAULT_ORG', concept_code: 'FXECO', display_name: ORGANISM, concept_class: 'organism', datatype: 'coded' },
    organism_type: 'bacteria', isolate_number: String(n + 1), serotype: null, patient_age_days: null, patient_sex: null, ward: null,
    ward_type: null, origin: null, beta_lactamase: null, esbl: null, carbapenemase: null, mrsa_screen: null, inducible_clinda: null,
    custom_fields: null, raw_result: { panel_index: run, order_index: 0 },
  }));
  const results = isolates.map(([run, obr], n) => ({
    resourceType: 'Observation', id: `R-obs-${n + 1}`, status: 'final', code: { coding: [{ code: 'ORGS' }] },
    identifier: [{ system: 'urn:openldr:obx-set-id', value: '1' }], basedOn: [{ reference: `ServiceRequest/R-obr${obr}` }],
    effectiveDateTime: EFFECTIVE, valueCodeableConcept: { coding: [{ code: 'FXECO', display: ORGANISM }], text: ORGANISM },
  }));
  const isos = isolates.map(([, obr], n) => ({
    resourceType: 'Observation', id: `R-iso-${n + 1}`, status: 'final',
    code: { coding: [{ system: 'http://loinc.org', code: '634-6', display: 'Bacteria identified' }, { system: 'urn:openldr:default_test', code: 'FXP01' }], text: 'Bacteria identified' },
    basedOn: [{ reference: `ServiceRequest/R-obr${obr}` }], effectiveDateTime: EFFECTIVE,
    valueCodeableConcept: { coding: [{ system: 'urn:openldr:default_org', code: 'FXECO', display: ORGANISM }], text: ORGANISM },
  }));
  const head = side.fhir.resources;
  head.filter((x) => x.resourceType === 'DiagnosticReport').forEach((dr) => {
    const refs = [...results, ...isos].filter((x) => x.basedOn[0].reference === `ServiceRequest/${dr.id}`).map((x) => ({ reference: `Observation/${x.id}` }));
    if (refs.length) dr.result = refs;
  });
  side.fhir.resources = [...head, ...results, ...isos];
  return side;
}
const ISOLATES = { tool: orgSide([2], ['I', 'F'], [[2, 2]]), plugin: orgSide([1, 2], ['F', 'F'], [[1, 1], [2, 2]]) };

test('runs-per-order: the isolates are worked out again', () => {
  const ok = runsRun(ISOLATES);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  // The tool's single isolate kept, a wrong isolate on a result, a wrong order or type on an
  // isolate, or a FHIR isolate on the wrong order.
  const old = runsRun(ISOLATES, (p) => {
    p.payload.isolates = structuredClone(ISOLATES.tool.payload.isolates);
  });
  failsAt(old, 'payload');
  failsAt(runsRun(ISOLATES, (p) => {
    p.payload.lab_results[1].isolate_index = 1;
  }), 'payload');
  failsAt(runsRun(ISOLATES, (p) => {
    p.payload.isolates[0].obr_set_id = 2;
  }), 'payload');
  // Inside the gate the class is the plugin's own of the description: a bacterium shown as a
  // fungus or as no growth fails, though organism-stems lets bacteria become a fungus.
  failsAt(runsRun(ISOLATES, (p) => {
    p.payload.isolates[0].organism_type = 'fungus';
  }), 'payload');
  failsAt(runsRun(ISOLATES, (p) => {
    p.payload.isolates[0].organism_type = 'none';
  }), 'payload');
  // A description the tool read as a bacterium and the plugin, whose stem need not end a word, as
  // a fungus: the plugin's fungus passes, and a parasite fails.
  const stem = { params: [{ code: 'FXN01', context: 0 }], comments: [[50, 'FXECO', 'Made up candidas']] };
  const fungus = (p) => p.payload.isolates.forEach((x) => {
    x.organism_type = 'fungus';
  });
  const right = runsRun(ISOLATES, fungus, { dict: stem });
  assert.equal(right.status, 0, right.stdout + right.stderr);
  assert.match(stageBlock(right.stdout, 'payload'), runsNotHeld(0));
  failsAt(runsRun(ISOLATES, (p) => {
    fungus(p);
    p.payload.isolates[1].organism_type = 'parasite';
  }, { dict: stem }), 'payload');
  failsAt(runsRun(ISOLATES, (p) => {
    p.fhir.resources[7].basedOn = [{ reference: 'ServiceRequest/R-obr2' }];
  }), 'fhir');
});

test('runs-per-order: a gated request where nothing moved and that equals the tool passes', () => {
  const r = runsRun(STILL);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(r.stdout, stage), runsNotHeld(0), stage);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(r.stdout, stage), /requests identical: 1/, stage);
});

test('runs-per-order: FHIR reports and observations follow the results', () => {
  failsAt(runsRun(TWICE, (p) => {
    p.fhir.resources[2].status = 'partial';
  }), 'fhir');
  failsAt(runsRun(TWICE, (p) => {
    p.fhir.resources[5].valueQuantity.value = 9;
  }), 'fhir');
  failsAt(runsRun(TWICE, (p) => {
    p.fhir.resources[4].result = [{ reference: 'Observation/R-obs-1' }];
  }), 'fhir');
  failsAt(runsRun(TWICE, (p) => {
    p.fhir.resources.pop();
  }), 'fhir');
  failsAt(runsRun(ONCE, (p) => {
    p.fhir.resources[3].basedOn = [{ reference: 'ServiceRequest/R-obr2' }];
  }), 'fhir');
  // A ServiceRequest is revoked only for a rejected order.
  failsAt(runsRun(TWICE, (p) => {
    p.fhir.resources[1].status = 'revoked';
  }), 'fhir');
  // A ServiceRequest field the runs do not give is not this fault's: the checks hold, and the
  // request still differs there.
  const r = runsRun(TWICE, (p) => {
    p.fhir.resources[1].priority = 'stat';
  });
  assert.equal(r.status, 1, r.stdout);
  assert.match(stageBlock(r.stdout, 'fhir'), runsNotHeld(0));
  assert.match(stageBlock(r.stdout, 'fhir'), /allowed runs-per-order: requests 0/);
  assert.match(stageBlock(r.stdout, 'fhir'), /differs 1 of 1 {2}\.resources\[\]\.priority/);
});

test('runs-per-order: a gated request that equals the tool fails', () => {
  for (const c of [TWICE, SPARE, EMPTY_FIRST, ONCE]) {
    const r = runsRun(c, (p) => Object.assign(p, structuredClone(c.tool)));
    assert.equal(r.status, 1, r.stdout);
    // Every stage the recompute moves says so: the observations where the kept runs moved, the
    // payload and FHIR where a result moved.
    const moved = c === EMPTY_FIRST || c === ONCE ? ['payload', 'fhir'] : RUNS_STAGES;
    for (const stage of moved) assert.match(stageBlock(r.stdout, stage), runsNotHeld(1), stage);
  }
});

test('runs-per-order: a request outside the gate with a differing kept list fails', () => {
  const outside = (o) => {
    const r = runsRun(TWICE, () => {}, o);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageBlock(r.stdout, 'observations'), /allowed runs-per-order: requests 0, fields 0/);
    assert.match(stageBlock(r.stdout, 'observations'), runsNotHeld(0));
  };
  // No test rows, so no order number; one order number only; the code not on the registration.
  outside({ tests: [] });
  outside({ tests: testRows([1]).concat(testRows([1]).map((row) => ({ ...row, TESTINDEX: 101 }))) });
  outside({ reg: regRecord([[187, [...Buffer.from('FXP02')]]]) });
  // No registration row at all.
  outside({ reg: null });
});

test('runs-per-order: a wrong authorised time on a moved order fails', () => {
  // Run 1's header holds a reviewed time at byte 21: 6 March 2019 (day, month, year low byte, year
  // high byte), then 30 minutes and 11 hours. Order 1 now keeps run 1, which holds reviewer
  // initials, so it is authorised at 2019-03-06T11:30:00, and its report is issued then, in the
  // site's zone. Run 2's header holds no time, so order 2 and the tool's orders have none.
  const header = Buffer.from(runHeader(), 'base64');
  header.set([6, 3, 0xe3, 0x07, 30, 11], 21);
  const tests = testRows([1, 2]).map((row) => (row.TESTINDEX === 1 ? { ...row, TESTDATA_STATUS: header.toString('base64') } : row));
  const timed = (p) => {
    p.payload.lab_requests[0].authorised_at = '2019-03-06T11:30:00';
    p.fhir.resources[2].issued = '2019-03-06T11:30:00+03:00';
  };
  const run = (edit = () => {}) => runsRun(TWICE, (p) => {
    timed(p);
    edit(p);
  }, { tests });
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  // A minute off, none, or the time on the other order; the report issued at another time.
  failsAt(run((p) => {
    p.payload.lab_requests[0].authorised_at = '2019-03-06T11:31:00';
  }), 'payload');
  failsAt(run((p) => {
    p.payload.lab_requests[0].authorised_at = null;
  }), 'payload');
  failsAt(run((p) => {
    p.payload.lab_requests[1].authorised_at = '2019-03-06T11:30:00';
  }), 'payload');
  failsAt(run((p) => {
    p.fhir.resources[2].issued = '2019-03-06T11:30:00Z';
  }), 'fhir');
  // The tool's lab request fields where the header gives a time: the guard counts it.
  failsAt(runsRun(TWICE, () => {}, { tests }), 'payload');
});

test('runs-per-order with an estimated date of birth: the mark and the runs facts are each held', () => {
  // Ordered once, collected 4 March 2019 07:05, 30 years at byte 414 and no days: the date of
  // birth is worked out from the age, so the plugin marks it. Run 2 brings a coded rejection to
  // the order (REJECTED). The mark's rule leaves out the request facts and extensions the runs
  // give, which runs-per-order works out again (`runs_vouch`).
  const reg = regRecord([...COLLECTED_TIMED, [414, [30]], [187, [...Buffer.from('FXP01')]]]);
  const mark = (p) => {
    for (const lr of p.payload.lab_requests) (lr.source_payload.request_facts.attributes ??= []).push(MARK);
    for (const x of p.fhir.resources) if (x.resourceType === 'ServiceRequest') (x.extension ??= []).push(MARK_EXT);
  };
  const run = (edit = () => {}) => runsRun(REJECTED, (p) => {
    mark(p);
    edit(p);
  }, { reg });
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  for (const stage of ['payload', 'fhir']) {
    assert.match(stageBlock(ok.stdout, stage), markNotHeld(0), stage);
    assert.match(stageBlock(ok.stdout, stage), /allowed birth-date-estimated: requests 1, fields [1-9]/, stage);
    assert.match(stageBlock(ok.stdout, stage), /allowed runs-per-order: requests 1, fields [1-9]/, stage);
  }
  // One runs fact wrong beside the mark: the rejection's reason in the payload, or in FHIR.
  failsAt(run((p) => {
    p.payload.lab_requests[0].source_payload.request_facts.rejection_reason = 'Another reason';
  }), 'payload');
  failsAt(run((p) => {
    p.fhir.resources[1].extension[0].extension[1].valueString = 'Another reason';
  }), 'fhir');
  // The mark missing, or not last.
  const noMark = runsRun(REJECTED, () => {}, { reg });
  assert.equal(noMark.status, 1, noMark.stdout);
  for (const stage of ['payload', 'fhir']) assert.match(stageBlock(noMark.stdout, stage), markNotHeld(1), stage);
  const first = run((p) => {
    p.fhir.resources[1].extension.reverse();
  });
  assert.equal(first.status, 1, first.stdout);
  assert.match(stageBlock(first.stdout, 'fhir'), /not held: 1 requests/);
});

// ---- runs-per-order beside the rules of other faults ----
//
// The shapes of the real-data check where the runs rule did not hold and the plugin was right
// (`runs-real-report.md`), rebuilt with made-up values. In each a request in the runs gate also
// holds a value another fault's fix moves, or a part its moved runs change that the rule now works
// out again: a finding that counts the kept results, the documentation, a susceptibility test, an
// isolate of a code the tool showed none of. Each passes when the plugin is right and fails when
// one value is wrong.

/** The dictionary of these cases: parameters with their context, description and units, and one organism. */
const RUNS_DICT = {
  params: [
    { code: 'FXC10', context: 10 }, { code: 'FXN01', context: 0, description: 'Made up count' },
    { code: 'FXQ01', context: 77, description: 'Made up question' }, { code: 'FXAB1', context: 79, description: 'Made up antibiotic disk', units: 'mm' },
    { code: 'ORGS', context: 50, description: 'Made up organism' },
  ],
  comments: [[50, 'FXECO', 'Made up rod bacterium'], [10, 'POS', 'Made up ten positive']],
};
const SEVERITIES = ['info', 'warn', 'error'];
/** `side` with `extra` findings after its own, or before them with `first`, in the audit and the payload's block. */
function withFindings(side, extra, first = false) {
  const s = structuredClone(side);
  const list = first ? [...extra, ...s.audit.anomalies] : [...s.audit.anomalies, ...extra];
  const worst = list.map((a) => a.severity).sort((a, b) => SEVERITIES.indexOf(b) - SEVERITIES.indexOf(a))[0] ?? null;
  s.audit.anomalies = list;
  s.audit.max_severity = worst;
  s.payload.data_quality = { max_severity: worst, audited_at: NOW, anomalies: structuredClone(list) };
  return s;
}

// A finding about run 2, which both sides keep, in the tool's old wording and the plugin's neutral
// one (neutral-messages). The tool also lists run 1 as dropped.
const numericFinding = (clause) => ({
  class: 'result_unrealistic_numeric', severity: 'warn', message: `Numeric observation "FXN01" has value 2 ${clause}`, panel_code: 'FXP01',
  observation_code: 'FXN01', details: { value: '2', numeric_value: 2, param_description: 'Made up count', param_units: 'zzunits' },
});
const OLD_NUMERIC = 'outside plausible range \u2014 likely uninitialised-float garbage from a misdecoded DISA blob slot.';
const NEW_NUMERIC = 'outside the plausible range. The source record likely holds an unset number here.';
const WORDED = { tool: withFindings(TWICE.tool, [numericFinding(OLD_NUMERIC)]), plugin: withFindings(TWICE.plugin, [numericFinding(NEW_NUMERIC)]) };

test('runs-per-order: a finding the neutral wording changes is decided by that rule', () => {
  const ok = runsRun(WORDED);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  // One word more in the audit, or another value in the payload's block.
  failsAt(runsRun(WORDED, (p) => {
    p.audit.anomalies[0].message += ' Made up.';
  }), 'audit');
  failsAt(runsRun(WORDED, (p) => {
    p.payload.data_quality.anomalies[0].details.value = '3';
  }), 'payload');
});

// The panel says blood and the specimen urine, so the panel's finding counts its kept results:
// 1 on the tool's side, 2 on the plugin's, which keeps both runs, each in its own wording.
const mismatch = (count, words) => ({
  class: 'panel_specimen_mismatch', severity: 'warn',
  message: `Panel "Made up blood culture" implies blood but the recorded specimen "Made up urine sample" is urine; the panel has ${count} resulted observation(s), so the test was performed${words}`,
  panel_code: 'FXP01',
  details: {
    panel_description: 'Made up blood culture', panel_kinds: ['blood'], specimen_code: 'FXSUR', specimen_description: 'Made up urine sample',
    specimen_kinds: ['urine'], corroborated: true, observation_count: count,
  },
});
const TOOL_WORDS = ' \u2014 likely DISA\'s single-specimen-per-request limitation. Migrating with the recorded specimen.';
const PLUGIN_WORDS = '. The source system records one specimen per request. Migrating with the recorded specimen.';
const COUNTED = { tool: withFindings(TWICE.tool, [mismatch(1, TOOL_WORDS)], true), plugin: withFindings(TWICE.plugin, [mismatch(2, PLUGIN_WORDS)], true) };

test('runs-per-order: a finding that counts the kept results is counted again', () => {
  const ok = runsRun(COUNTED);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  // One result too many, the tool's count kept, or the count right and the message not.
  failsAt(runsRun(COUNTED, (p) => {
    p.audit.anomalies[0].details.observation_count = 3;
  }), 'audit');
  failsAt(runsRun(COUNTED, (p) => {
    p.payload.data_quality.anomalies[0] = mismatch(1, PLUGIN_WORDS);
  }), 'payload');
  failsAt(runsRun(COUNTED, (p) => {
    p.audit.anomalies[0].message = mismatch(1, PLUGIN_WORDS).message;
  }), 'audit');
});

// A question (FXQ01, context 77) answered in each run: documentation, so no lab result, and the
// form's answers in FHIR. The plugin keeps both runs, so its form answers both.
const ANSWERS = { 1: 'yes', 2: 'no' };
const questionObs = (index) => ({ ...runObs(index), paramCode: 'FXQ01', paramDesc: 'Made up question', value: ANSWERS[index], valueStr: ANSWERS[index], rawValue: '', type: '\u0005' });
/**
 * One side of the question request: the kept runs, the dropped ones, each order's status, the
 * form's `authored`, and the runs that hold an answer.
 */
function formSide(kept, dropped, statuses, authored = '2019-03-05T09:20:00+03:00', all = [1, 2]) {
  const side = runsSide({ all, kept: [], dropped, statuses, results: [] });
  side.observations.all = all.map(questionObs);
  side.observations.kept = kept.map(questionObs);
  side.audit.scanned_observations = kept.length;
  side.payload.patient = { patient_guid: 'R' };
  for (const lr of side.payload.lab_requests) lr.request_id = 'R';
  side.fhir.resources.push(
    { resourceType: 'Questionnaire', id: 'FXP01', url: 'urn:openldr:form:FXP01', name: 'FXP01', status: 'active' },
    {
      resourceType: 'QuestionnaireResponse', id: 'R-FXP01', status: 'completed', questionnaire: 'urn:openldr:form:FXP01', subject: { reference: 'Patient/R' },
      authored, basedOn: [{ reference: 'ServiceRequest/R-obr1' }],
      item: kept.map((i) => ({ linkId: 'FXQ01', text: 'Made up question', answer: [{ valueString: ANSWERS[i] }] })),
    },
  );
  return side;
}
const FORM = { tool: formSide([2], [[1, 2]], ['I', 'F']), plugin: formSide([1, 2], [], ['F', 'F']), dict: RUNS_DICT };

test('runs-per-order: the documentation of a moved run is worked out again', () => {
  const ok = runsRun(FORM);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  const response = (p) => p.fhir.resources.find((x) => x.resourceType === 'QuestionnaireResponse');
  // Run 1's answer wrong or missing, or the tool's form kept.
  failsAt(runsRun(FORM, (p) => {
    response(p).item[0].answer[0].valueString = 'maybe';
  }), 'fhir');
  failsAt(runsRun(FORM, (p) => {
    response(p).item.shift();
  }), 'fhir');
  failsAt(runsRun(FORM, (p) => {
    response(p).item = structuredClone(response(FORM.tool).item);
  }), 'fhir');
  // The tool's own form not what its kept runs give.
  failsAt(runsRun({ ...FORM, tool: formSide([2], [[1, 2]], ['I', 'F'], '2019-03-05T09:21:00+03:00') }), 'fhir');
});

// Nothing moves: run 1 has no result. The received date has no time (00:00), so the form's
// `authored` is that date with no time, where the tool fell back to the registered time
// (date-with-no-time).
const RECEIVED_ZERO = regRecord([[187, [...Buffer.from('FXP01')]], [194, [...Buffer.from('FXP01')]], [666, MARCH_5], [154, [0, 0]], [126, MARCH_5], [132, [30, 9]]]);
const FORM_DATE = {
  tool: formSide([2], [], ['I', 'F'], '2019-03-05T09:30:00+03:00', [2]), plugin: formSide([2], [], ['I', 'F'], '2019-03-05', [2]), dict: RUNS_DICT, reg: RECEIVED_ZERO,
};

test('runs-per-order: a date of the documentation is decided by the rule of dates with no time', () => {
  const ok = runsRun(FORM_DATE);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  assert.match(stageBlock(ok.stdout, 'fhir'), /allowed date-with-no-time: requests 1, fields 1/);
  failsAt(runsRun(FORM_DATE, (p) => {
    p.fhir.resources.find((x) => x.resourceType === 'QuestionnaireResponse').authored = '2019-03-06';
  }), 'fhir');
});

// An organism and an antibiotic read S in each run. The plugin keeps both runs, so run 1 brings
// its own isolate and its own susceptibility test.
const susceptible = (index) => ({ ...runObs(index), orderIndex: 1, paramCode: 'FXAB1', paramDesc: 'Made up antibiotic disk', value: 'Susceptible', valueStr: 'Susceptible', rawValue: 'S', type: '\u0003' });
const INTERPRETATION = 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation';
/**
 * One side of a request with an organism in the runs `organisms` and an antibiotic in each run
 * when `antibiotic`. `linked` is each kept run as [run, order], `dropped` and `statuses` as runsSide.
 */
function microSide({ linked, dropped, statuses, organisms = [1, 2], antibiotic = true }) {
  const side = runsSide({ all: [1, 2], kept: [], dropped, statuses, results: [] });
  const run = (i) => [organisms.includes(i) ? orgObs(i) : runObs(i), ...(antibiotic ? [susceptible(i)] : [])];
  side.observations.all = [1, 2].flatMap(run);
  side.observations.kept = linked.flatMap(([i]) => run(i));
  side.audit.scanned_observations = side.observations.kept.length;
  const isolates = linked.filter(([i]) => organisms.includes(i)).map(([i, obr], n) => ({
    isolate_index: n + 1, obr_set_id: obr, source_test_code: 'FXP01',
    organism_code: { system_id: 'DEFAULT_ORG', concept_code: 'FXECO', display_name: ORGANISM, concept_class: 'organism', datatype: 'coded' },
    organism_type: 'bacteria', isolate_number: String(n + 1), serotype: null, patient_age_days: null, patient_sex: null, ward: null,
    ward_type: null, origin: null, beta_lactamase: null, esbl: null, carbapenemase: null, mrsa_screen: null, inducible_clinda: null,
    custom_fields: null, raw_result: { panel_index: i, order_index: 0 },
  }));
  const near = (i) => isolates.length ? isolates.reduce((a, b) => (Math.abs(b.raw_result.panel_index - i) < Math.abs(a.raw_result.panel_index - i) ? b : a)).isolate_index : null;
  const own = (i) => isolates.find((x) => x.raw_result.panel_index === i)?.isolate_index ?? null;
  const results = linked.flatMap(([i, obr]) => [
    organisms.includes(i)
      ? { source_test_code: 'FXP01', obr_set_id: obr, obx_set_id: 1, observation_code: { concept_code: 'ORGS' }, result_value: ORGANISM, numeric_value: null, coded_value: 'FXECO', isolate_index: own(i), raw_result: { disa_type_code: 3, raw_value: 'FXECO' } }
      : { ...labResult(i, obr) },
    ...(antibiotic ? [{ source_test_code: 'FXP01', obr_set_id: obr, obx_set_id: 2, observation_code: { concept_code: 'FXAB1' }, result_value: 'Susceptible', numeric_value: null, coded_value: 'S', isolate_index: near(i), raw_result: { disa_type_code: 3, raw_value: 'S' } }] : []),
  ]);
  const tests = antibiotic ? linked.map(([i, obr]) => ({
    isolate_index: near(i), obr_set_id: obr, source_test_code: 'FXP01',
    antibiotic_code: { system_id: 'DEFAULT_ABX', concept_code: 'FXAB1', display_name: 'Made up antibiotic disk', concept_class: 'antibiotic', datatype: 'coded' },
    test_method: 'DISK', disk_potency: null, result_raw: 'Susceptible', result_numeric: null, susceptibility_value: 'S', quantitative_value: null,
    guideline: 'CLSI', guideline_version: null, raw_result: { units: 'mm', panel_index: i, decoded_value: 'Susceptible' },
  })) : [];
  Object.assign(side.payload, { lab_results: results, isolates, susceptibility_tests: tests });
  const value = (x) => (x.coded_value ? { valueCodeableConcept: { coding: [{ code: x.coded_value, display: x.result_value }], text: x.result_value } } : { valueQuantity: { value: x.numeric_value } });
  const obs = results.map((x, n) => ({
    resourceType: 'Observation', id: `R-obs-${n + 1}`, status: 'final', code: { coding: [{ code: x.observation_code.concept_code }] },
    identifier: [{ system: 'urn:openldr:obx-set-id', value: String(x.obx_set_id) }], basedOn: [{ reference: `ServiceRequest/R-obr${x.obr_set_id}` }],
    effectiveDateTime: EFFECTIVE, ...value(x),
  }));
  const asts = tests.map((t, n) => ({
    resourceType: 'Observation', id: `R-ast-${n + 1}`, status: 'final',
    code: { coding: [{ system: 'urn:openldr:default_abx', code: 'FXAB1', display: 'Made up antibiotic disk' }], text: 'Made up antibiotic disk' },
    basedOn: [{ reference: `ServiceRequest/R-obr${t.obr_set_id}` }], effectiveDateTime: EFFECTIVE,
    interpretation: [{ coding: [{ system: INTERPRETATION, code: 'S' }] }], valueString: 'Susceptible', method: { text: 'DISK' }, note: [{ text: 'CLSI' }],
  }));
  const isos = isolates.map((iso) => {
    const members = tests.map((t, n) => [t, n]).filter(([t]) => t.isolate_index === iso.isolate_index).map(([, n]) => ({ reference: `Observation/R-ast-${n + 1}` }));
    return {
      resourceType: 'Observation', id: `R-iso-${iso.isolate_index}`, status: 'final',
      code: { coding: [{ system: 'http://loinc.org', code: '634-6', display: 'Bacteria identified' }, { system: 'urn:openldr:default_test', code: 'FXP01' }], text: 'Bacteria identified' },
      basedOn: [{ reference: `ServiceRequest/R-obr${iso.obr_set_id}` }], effectiveDateTime: EFFECTIVE,
      valueCodeableConcept: { coding: [{ system: 'urn:openldr:default_org', code: 'FXECO', display: ORGANISM }], text: ORGANISM },
      ...(members.length ? { hasMember: members } : {}),
    };
  });
  const head = side.fhir.resources;
  for (const dr of head.filter((x) => x.resourceType === 'DiagnosticReport')) {
    const refs = [...obs, ...isos].filter((x) => x.basedOn[0].reference === `ServiceRequest/${dr.id}`).map((x) => ({ reference: `Observation/${x.id}` }));
    if (refs.length) dr.result = refs;
  }
  side.fhir.resources = [...head, ...obs, ...isos, ...asts];
  return side;
}
const TESTED = {
  tool: microSide({ linked: [[2, 2]], dropped: [[1, 2]], statuses: ['I', 'F'] }), plugin: microSide({ linked: [[1, 1], [2, 2]], dropped: [], statuses: ['F', 'F'] }), dict: RUNS_DICT,
};
TESTED.tool.observations.superseded[0].observationCount = 2;
TESTED.tool.audit.anomalies[0] = { ...droppedFinding(1, 2), message: 'Panel "FXP01" iteration 1 (2 observations) was superseded by iteration 2.', details: { ...droppedFinding(1, 2).details, observation_count: 2 } };
TESTED.tool.payload.data_quality.anomalies = structuredClone(TESTED.tool.audit.anomalies);

test('runs-per-order: a susceptibility test a moved run brings is worked out again', () => {
  const ok = runsRun(TESTED);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  assert.match(stageBlock(ok.stdout, 'payload'), /allowed runs-per-order: requests 1/);
  const ast = (p) => p.fhir.resources.find((x) => x.id === 'R-ast-1');
  // Run 1's test reads R, names the other isolate or order, or is missing; its FHIR resource
  // reads otherwise.
  failsAt(runsRun(TESTED, (p) => {
    p.payload.susceptibility_tests[0].susceptibility_value = 'R';
  }), 'payload');
  failsAt(runsRun(TESTED, (p) => {
    p.payload.susceptibility_tests[0].isolate_index = 2;
  }), 'payload');
  failsAt(runsRun(TESTED, (p) => {
    p.payload.susceptibility_tests[0].obr_set_id = 2;
  }), 'payload');
  failsAt(runsRun(TESTED, (p) => {
    p.payload.susceptibility_tests.shift();
  }), 'payload');
  failsAt(runsRun(TESTED, (p) => {
    ast(p).valueString = 'Resistant';
  }), 'fhir');
  // The tool's own tests not what its kept runs give.
  failsAt(runsRun({ ...TESTED, tool: { ...TESTED.tool, payload: { ...TESTED.tool.payload, susceptibility_tests: [] } } }), 'payload');
});

// The organism is in run 1 only, so the tool, which kept run 2, shows no isolate of its code. The
// plugin keeps run 1, so its isolate's description and type come from the dictionary.
const NEW_CODE = {
  tool: microSide({ linked: [[2, 2]], dropped: [[1, 2]], statuses: ['I', 'F'], organisms: [1], antibiotic: false }),
  plugin: microSide({ linked: [[1, 1], [2, 2]], dropped: [], statuses: ['F', 'F'], organisms: [1], antibiotic: false }),
  dict: RUNS_DICT,
};

test('runs-per-order: an isolate of a code the tool showed none of is worked out from the dictionary', () => {
  const ok = runsRun(NEW_CODE);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
  // Another type the tool's classes never give this description, another organism, or no isolate.
  failsAt(runsRun(NEW_CODE, (p) => {
    p.payload.isolates[0].organism_type = 'none';
  }), 'payload');
  failsAt(runsRun(NEW_CODE, (p) => {
    p.payload.isolates[0].organism_code.display_name = 'Made up other organism';
  }), 'payload');
  failsAt(runsRun(NEW_CODE, (p) => {
    p.payload.isolates = [];
  }), 'payload');
  // The type is the plugin's class of the dictionary's description: a yeast is a fungus, so a
  // bacterium fails and a fungus passes.
  const yeast = { ...NEW_CODE, dict: { ...RUNS_DICT, comments: [[50, 'FXECO', 'Made up yeast']] } };
  failsAt(runsRun(yeast), 'payload');
  const right = runsRun(yeast, (p) => {
    p.payload.isolates[0].organism_type = 'fungus';
  });
  assert.equal(right.status, 0, right.stdout + right.stderr);
});

// ---- the request-stage guards of the three date probes ----

test('a request in a gate whose plugin request stage lacks the date fails', () => {
  // Neither side's request stage holds the key: no field differs there, and the probe counts it.
  const births = birthsRun({ a: 1 }, { a: 1 }, { births: ONE_BORN });
  assert.equal(births.status, 1, births.stdout);
  assert.match(stageBlock(births.stdout, 'request'), birthsNotHeld(1));
  const age = one({ a: 1 }, { a: 1 }, AGE_REG, 'request');
  assert.equal(age.status, 1, age.stdout);
  assert.match(stageBlock(age.stdout, 'request'), ageNotHeld(1));
  const taken = takenRun({ a: 1 }, { a: 1 });
  assert.equal(taken.status, 1, taken.stdout);
  assert.match(stageBlock(taken.stdout, 'request'), takenNotHeld(1));
  // With the right value on both sides each passes.
  assert.equal(birthsRun(BORN_REQ, BORN_REQ, { births: ONE_BORN }).status, 0);
  assert.equal(one({ DobAge: AGE_BORN }, { DobAge: AGE_BORN }, AGE_REG, 'request').status, 0);
  assert.equal(takenRun({ TakenDateTime: '2019-03-04' }, { TakenDateTime: '2019-03-04' }).status, 0);
});

test('taken-date-by-collected: a request with no twin is not held to a check source', () => {
  // `decode_file` writes a check stage for every request; with no twin it is unchecked.
  const run = (check) => takenRun({ TakenDateTime: '2019-03-09' }, { TakenDateTime: '2019-03-04' }, { also: { check: { rs: check } } });
  const ok = run({ request: null, v1: { found: false } });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, takenNotHeld(0));
  // With a twin, the source value of the taken_at row is still held.
  const row = (disa) => ({ field: 'taken_at', status: 'match', disa, openldr_v1: '2019-03-04T09:45:00.000Z' });
  const twin = (disa) => ({ twin_key: 'TZDISAZZFIX00001', v1: { found: true }, request: { fields: [row(disa)], summary: {} }, results: { observations: [], summary: {} }, passed: true });
  assert.equal(run(twin('2019-03-04')).status, 0);
  const wrong = run(twin('2019-03-09'));
  assert.equal(wrong.status, 1, wrong.stdout);
  assert.match(wrong.stdout, takenNotHeld(1));
  // A twin found and no taken_at row still fails.
  assert.equal(run({ ...twin('2019-03-04'), request: { fields: [], summary: {} } }).status, 1);
});

// ---- --explain ----
//
// With --explain <file>, compare.py writes one JSON line per request, stage and rule that did not
// hold, and a summary line last. A line names the request by a running number, never by its key,
// and holds no value of the request. The made-up values below are distinctive so a test can show
// that none of them reaches the file.

/**
 * Runs compare.py on `d` without --explain and with it, and reads the explain file. The stage block
 * lists paths with an equal count in the order of a Python set, which changes from run to run, so
 * both runs use one hash seed: then the two outputs can be compared byte for byte.
 */
function explained(d, allowed = ownAllowed, { first = false } = {}) {
  const file = join(temp(), 'explain.ndjson');
  const env = { ...process.env, PYTHONHASHSEED: '0' };
  const plain = spawnSync('python3', ['-B', program, d, '--allowed', allowed], { encoding: 'utf8', env });
  const args = first ? ['--explain', file, '--allowed', allowed] : ['--allowed', allowed, '--explain', file];
  const r = spawnSync('python3', ['-B', program, d, ...args], { encoding: 'utf8', env });
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { plain, r, text, rows: lines.filter((l) => !('summary' in l)), last: lines.at(-1) };
}

/** The run with --explain printed and exited exactly as the run without it. */
function sameAsPlain({ plain, r }) {
  assert.equal(r.stdout, plain.stdout);
  assert.equal(r.stderr, plain.stderr);
  assert.equal(r.status, plain.status);
}

/**
 * One folder of `runs` cases, each { key, c, reg, tests, request }, as runsRun writes one. The
 * dictionary is the first case's `c.dict` where it has one.
 */
function runsFolder(cases) {
  const requests = cases.map(({ key, c, reg = c.reg ?? ordersReg(2), tests = c.tests ?? testRows([1, 2]), request }) => ({
    key, ts: c.tool.observations, rs: c.plugin.observations, reg, tests,
    also: { ...Object.fromEntries(RUNS_STAGES.slice(1).map((s) => [s, { ts: c.tool[s], rs: c.plugin[s] }])), ...(request ? { request } : {}) },
  }));
  const d = runWithDict(requests, { stage: 'observations' });
  const dict = cases[0]?.c.dict;
  if (dict) writeDict(d, dict.params, dict.comments);
  return d;
}

const SECRET_KEY = 'ZQXV-LAB-77';
const SECRET_VALUE = { 1: 'ZQXV-VALUE-1', 2: 987654.321 };
/** A runs side with every value made distinctive, and the patient's made-up names. */
function disguised(side) {
  const s = structuredClone(side);
  const hide = (o) => ({ ...o, value: SECRET_VALUE[o.panelIndex], valueStr: String(SECRET_VALUE[o.panelIndex]), rawValue: `ZQXV-RAW-${o.panelIndex}` });
  s.observations.all = s.observations.all.map(hide);
  s.observations.kept = s.observations.kept.map(hide);
  s.payload.lab_results = s.payload.lab_results.map((x) => {
    const v = SECRET_VALUE[x.numeric_value];
    return { ...x, result_value: String(v), numeric_value: typeof v === 'number' ? v : null, raw_result: { disa_type_code: 1, raw_value: `ZQXV-RAW-${x.numeric_value}` } };
  });
  s.payload.patient = { surname: 'Zqxvname', given_name: 'Zqxvgiven' };
  for (const res of s.fhir.resources) {
    if (res.resourceType === 'Patient') res.name = [{ family: 'Zqxvname', given: ['Zqxvgiven'] }];
    if (res.resourceType === 'Observation') {
      const v = SECRET_VALUE[res.valueQuantity.value];
      if (typeof v === 'number') res.valueQuantity.value = v;
      else {
        delete res.valueQuantity;
        res.valueString = v;
      }
    }
  }
  return s;
}
const secretRequest = (middle) => ({ LabNumber: SECRET_KEY, Surname: 'Zqxvname', FirstName: 'Zqxvgiven', MiddleName: middle });
/** No made-up value, name or key of the secret case is in `text`. */
function holdsNoSecret(text) {
  assert.doesNotMatch(text, /zqxv/i);
  assert.doesNotMatch(text, /987654/);
}

test('explain: a request where the runs rule fails is explained by shape, with no value, name or key', () => {
  // Ordered once, so the plugin's two kept runs are one too many; run 1's value differs in case
  // only in `all`, where no rule allows it; and the middle name changed, which middle-name refuses.
  const plugin = disguised(ONCE.plugin);
  plugin.observations.kept = disguised({ ...ONCE.plugin, observations: { ...ONCE.plugin.observations, kept: [1, 2].map(runObs) } }).observations.kept;
  plugin.observations.superseded = [];
  plugin.observations.all[0].value = 'zqxv-value-1';
  // A difference no rule lists, holding a name: it gets a line with no rule.
  plugin.payload.patient.surname = 'Zqxvnamf';
  const c = { tool: disguised(ONCE.tool), plugin, reg: ordersReg(1) };
  const d = runsFolder([{ key: SECRET_KEY, c, request: { ts: secretRequest('Zqxvmiddle'), rs: secretRequest('Zqxvother') } }]);
  const out = explained(d);
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  holdsNoSecret(out.text);
  holdsNoSecret(out.r.stdout);
  // The option order does not matter.
  const swapped = explained(d, ownAllowed, { first: true });
  sameAsPlain(swapped);
  assert.equal(swapped.text, out.text);

  // One request, so one number, on every line of every stage.
  assert.deepEqual([...new Set(out.rows.map((l) => l.n))], [1]);
  // The runs rule fails in the observations only: the audit and the payload hold the right runs.
  // Other rules that list a differing path and refuse it get their own line: in the request only
  // middle-name, in the observations the context, exponent and number rules, which list the value
  // paths, and information-missing-kept, which lists the kept list's paths.
  assert.deepEqual(out.rows.filter((l) => l.rule === 'runs-per-order').map((l) => l.stage), ['observations']);
  assert.deepEqual(out.rows.filter((l) => l.stage === 'request').map((l) => l.rule), ['middle-name']);
  assert.deepEqual(out.rows.filter((l) => l.stage === 'observations').map((l) => l.rule),
    ['context-9-to-13', 'exponent-zeros', 'runs-per-order', 'number-not-comment', 'information-missing-kept']);
  // The payload's runs hold, and its one difference no rule allows is listed by no rule: one line
  // with no rule. Its other paths are the results the runs rule allows.
  const pay = out.rows.filter((l) => l.stage === 'payload');
  assert.deepEqual(pay.map((l) => [l.n, l.rule]), [[1, null]]);
  assert.deepEqual(pay[0].paths.filter((p) => p.allowed_by !== 'runs-per-order'), [{ path: '.patient.surname', types: 'string vs string', count: 1, allowed_by: null }]);
  const at = (stage, rule) => out.rows.find((l) => l.stage === stage && l.rule === rule);
  assert.deepEqual(at('request', 'middle-name').paths, [{ path: '.MiddleName', types: 'string vs string', count: 1, allowed_by: null }]);
  const obs = at('observations', 'runs-per-order');
  assert.deepEqual(obs.paths, at('observations', 'context-9-to-13').paths);
  assert.deepEqual(obs.paths.find((p) => p.path === '.all[].value'), {
    path: '.all[].value', types: 'string vs string', count: 1, allowed_by: null,
    type_code: 1, length_differs: false, case_only: true, classes: ['mixed', 'mixed'],
  });
  assert.deepEqual(obs.paths.find((p) => p.path === '.kept[#len]'), { path: '.kept[#len]', types: 'number vs number', count: 1, allowed_by: null });
  // The tool's kept[0] is run 2, a number; the plugin's is run 1, a text.
  assert.ok(obs.paths.some((p) => p.path === '.kept[].value' && p.types === 'number vs string'), JSON.stringify(obs.paths));

  const runs = obs.runs;
  assert.deepEqual(runs.orders, ['FXP01']);
  const run = (index, position, toolPosition, stamp) => ({
    index, rows: 1, has_result: true, tool_all: 1, plugin_all: 1, rejected: false, position, tool_position: toolPosition,
    stamp_rank: stamp, row_stamp_rank: stamp, header: { reviewer: true, tester: false, analyzer: false, analysis_at: false, reviewed_at: false },
  });
  // Run 2 is a spare run of the one order: it joins it under the plugin's rule, and no order under the tool's.
  assert.deepEqual(runs.codes, { FXP01: [run(1, 0, 0, 0), run(2, 0, null, 1)] });
  assert.deepEqual(runs.expected, { kept: [{ code: 'FXP01', index: 2 }], dropped: [{ code: 'FXP01', index: 1, superseded_by: 2, count: 1 }] });
  assert.deepEqual(runs.plugin, { kept: [{ code: 'FXP01', index: 1 }, { code: 'FXP01', index: 2 }], dropped: [] });
  assert.deepEqual(runs.tool, { kept: [{ code: 'FXP01', index: 2 }], dropped: [{ code: 'FXP01', index: 1, superseded_by: 2, count: 1 }] });
  assert.equal(runs.checks.gate, true);
  assert.equal(runs.checks.tool_lists, 'reproduced');
  assert.equal(runs.checks.stage_holds, false);
  assert.equal(runs.checks.kept_runs_match, false);
  assert.equal(runs.checks.dropped_match, false);
  assert.deepEqual(runs.checks.kept_unmatched, [0, 1]);
  assert.deepEqual(runs.checks.moved_orders, [1]);
  // Other rules carry no runs shape.
  assert.equal(at('request', 'middle-name').runs, undefined);
  // The summary counts the lines per stage and rule, and apart the requests no rule explains.
  const lines = {};
  for (const l of out.rows.filter((x) => x.rule !== null)) (lines[l.stage] ??= {})[l.rule] = (lines[l.stage][l.rule] ?? 0) + 1;
  assert.deepEqual(out.last, { summary: { requests: 1, lines, unlisted: { payload: 1 } } });
});

test('explain: a request where every rule holds writes no line', () => {
  const out = explained(runsFolder([{ key: 'ZZFIX00001', c: TWICE }]));
  sameAsPlain(out);
  assert.equal(out.r.status, 0, out.r.stdout);
  assert.deepEqual(out.rows, []);
  assert.deepEqual(out.last, { summary: { requests: 0, lines: {}, unlisted: {} } });
});

test('explain: each request keeps one number across its stages, and two requests get two', () => {
  const out = explained(runsFolder([{ key: 'ZZFIX00001', c: TWICE, reg: ordersReg(1) }, { key: 'ZZFIX00002', c: TWICE, reg: ordersReg(1) }]));
  sameAsPlain(out);
  for (const stage of RUNS_STAGES) {
    assert.deepEqual(out.rows.filter((l) => l.stage === stage && l.rule === 'runs-per-order').map((l) => l.n), [1, 2], stage);
  }
  assert.doesNotMatch(out.text, /ZZFIX/);
  assert.equal(out.last.summary.requests, 2);
});

test('explain: a text against a text at a value path gives its classes, never the text', () => {
  const item = (value) => ({ panelCode: 'FXP01', panelIndex: 1, paramCode: 'FXN01', type: '\u0001', value, valueStr: value });
  const side = (...values) => ({ all: values.map(item), kept: [] });
  const d = runWithDict([{ key: 'ZZFIX00001', ts: side('ZQXVTEXT', '  ', 'Zqxvword'), rs: side('123456', '', 'ZQXVWORD') }], { stage: 'observations' });
  const out = explained(d);
  sameAsPlain(out);
  holdsNoSecret(out.text);
  assert.doesNotMatch(out.text, /123456/);
  // context-9-to-13 and number-not-comment list both paths and exponent-zeros the valueStr, and
  // none holds.
  assert.deepEqual(out.rows.map((l) => `${l.stage} ${l.rule}`), ['observations context-9-to-13', 'observations exponent-zeros', 'observations number-not-comment']);
  const entry = (path, lengthDiffers, caseOnly, classes) => ({
    path, types: 'string vs string', count: 1, allowed_by: null, type_code: 1, length_differs: lengthDiffers, case_only: caseOnly, classes,
  });
  const want = ['.all[].value', '.all[].valueStr'].flatMap((p) => [
    entry(p, true, false, ['letters', 'digits']),
    entry(p, true, false, ['space', 'empty']),
    entry(p, false, true, ['letters', 'letters']),
  ]);
  const key = (e) => JSON.stringify(e);
  assert.deepEqual(out.rows[0].paths.map(key).sort(), want.map(key).sort());
});

// The cause the explain option was for, on a made-up case: a request in the runs gate where
// nothing moved, whose coded result the context fix (context-9-to-13) decodes to its description.
// The runs rule works the kept list and the results out again from the tool's own values, and the
// context rule decides the decoded value on those, as it does outside the gate. `code` is the
// result's parameter: FXC10 is at context 10 in the test dictionary, FXN01 at context 0.
const decodedAs = (side, value, code = 'FXC10', raw = 'POS') => {
  const s = structuredClone(side);
  const coded = (o) => ({ ...o, paramCode: code, type: '\u0003', value, valueStr: value, rawValue: raw });
  s.observations.all = s.observations.all.map(coded);
  s.observations.kept = s.observations.kept.map(coded);
  s.payload.lab_results = s.payload.lab_results.map((x) => ({
    ...x, observation_code: { concept_code: code }, result_value: value, numeric_value: null, coded_value: 'POS',
    raw_result: { disa_type_code: 3, ...(value === raw ? {} : { raw_value: raw }) },
  }));
  for (const x of s.fhir.resources.filter((r) => r.resourceType === 'Observation')) {
    delete x.valueQuantity;
    x.code = { coding: [{ code }] };
    x.valueCodeableConcept = { coding: [{ code: 'POS', display: value }], text: value };
  }
  return s;
};
// The dictionary holds the comment POS of context 10, so the decoder writes its description.
const STILL_DECODED = { tool: decodedAs(STILL.tool, 'POS'), plugin: decodedAs(STILL.plugin, 'Made up ten positive'), dict: RUNS_DICT };
const TWICE_DECODED = { tool: decodedAs(TWICE.tool, 'POS'), plugin: decodedAs(TWICE.plugin, 'Made up ten positive'), dict: RUNS_DICT };

test('runs-per-order: a context fix on a request in the runs gate is decided by the context rule', () => {
  // Outside the gate (one order number) and inside it, the same change is allowed.
  const outside = explained(runsFolder([{ key: 'ZZFIX00001', c: STILL_DECODED, tests: testRows([2]) }]));
  sameAsPlain(outside);
  assert.equal(outside.r.status, 0, outside.r.stdout);
  assert.match(stageBlock(outside.r.stdout, 'observations'), /allowed context-9-to-13: requests 1, fields 4/);
  assert.deepEqual(outside.rows, []);
  for (const c of [STILL_DECODED, TWICE_DECODED]) {
    const inside = explained(runsFolder([{ key: 'ZZFIX00001', c }]));
    sameAsPlain(inside);
    assert.equal(inside.r.status, 0, inside.r.stdout);
    for (const stage of RUNS_STAGES) assert.match(stageBlock(inside.r.stdout, stage), runsNotHeld(0), stage);
    assert.deepEqual(inside.rows, []);
  }
  assert.match(stageBlock(explained(runsFolder([{ key: 'ZZFIX00001', c: STILL_DECODED }])).r.stdout, 'observations'), /allowed context-9-to-13: requests 1, fields 4/);
  // The same values on a parameter that is not at context 9 to 13: no rule allows them, so the
  // runs rule, which works them out again, fails where they are.
  const wrong = { tool: decodedAs(STILL.tool, 'POS', 'FXN01'), plugin: decodedAs(STILL.plugin, 'Made up ten positive', 'FXN01') };
  for (const stage of ['observations', 'payload', 'fhir']) failsAt(runsRun(wrong), stage);
  const moved = { tool: decodedAs(TWICE.tool, 'POS', 'FXN01'), plugin: decodedAs(TWICE.plugin, 'Made up ten positive', 'FXN01') };
  for (const stage of ['observations', 'payload']) failsAt(runsRun(moved), stage);
  // A field the context rule does not list, on a result of an order that did not move, and
  // another parameter code on the kept item: each still fails where it is.
  failsAt(runsRun(STILL_DECODED, (p) => {
    p.payload.lab_results[0].text_value = 'Made up ten positive';
  }), 'payload');
  failsAt(runsRun(STILL_DECODED, (p) => {
    p.observations.kept[0].paramCode = 'FXN01';
  }), 'observations');
  // Inside the gate the decoded value is worked out again from the dictionary: a value that is
  // not the comment's description fails in each stage, on a run that moved or not.
  const coded = (p) => p.fhir.resources.find((x) => x.resourceType === 'Observation' && x.code.coding[0].code === 'FXC10');
  for (const c of [STILL_DECODED, TWICE_DECODED]) {
    failsAt(runsRun(c, (p) => {
      p.observations.kept.find((o) => o.paramCode === 'FXC10').valueStr = 'Made up wrong';
    }), 'observations');
    failsAt(runsRun(c, (p) => {
      p.payload.lab_results.find((x) => x.observation_code.concept_code === 'FXC10').result_value = 'Made up wrong';
    }), 'payload');
  }
  failsAt(runsRun(STILL_DECODED, (p) => {
    coded(p).valueCodeableConcept.coding[0].display = 'Made up wrong';
  }), 'fhir');
  failsAt(runsRun(STILL_DECODED, (p) => {
    coded(p).valueCodeableConcept.text = 'Made up wrong';
  }), 'fhir');
  failsAt(runsRun(STILL_DECODED, (p) => {
    p.payload.lab_results[0].raw_result.raw_value = 'NEG';
  }), 'payload');
  // With no comment for the code in the dictionary, the decoder keeps the code: a description fails.
  for (const stage of ['observations', 'payload', 'fhir']) failsAt(runsRun({ ...STILL_DECODED, dict: { ...RUNS_DICT, comments: [] } }), stage);
});

test('runs-per-order: a coded result padded in its slot is decoded as the trimmed code', () => {
  // The slot holds POS and two spaces, so both sides keep the raw text beside the value text,
  // and the tool's value text is the trimmed code. Nothing moves, or run 1 moves.
  const padded = (c) => ({
    tool: decodedAs(c.tool, 'POS', 'FXC10', 'POS  '), plugin: decodedAs(c.plugin, 'Made up ten positive', 'FXC10', 'POS  '), dict: RUNS_DICT,
  });
  for (const c of [padded(STILL), padded(TWICE)]) {
    const ok = runsRun(c);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    for (const stage of RUNS_STAGES) assert.match(stageBlock(ok.stdout, stage), runsNotHeld(0), stage);
    // A text that is not the description, the raw text without its padding, or a number.
    failsAt(runsRun(c, (p) => {
      p.payload.lab_results.find((x) => x.observation_code.concept_code === 'FXC10').result_value = 'Made up wrong';
    }), 'payload');
    failsAt(runsRun(c, (p) => {
      p.payload.lab_results.find((x) => x.observation_code.concept_code === 'FXC10').raw_result.raw_value = 'POS';
    }), 'payload');
  }
  failsAt(runsRun(padded(STILL), (p) => {
    p.payload.lab_results[0].numeric_value = 5;
  }), 'payload');
});

test('explain: a request that fails at a difference no rule lists is counted, with its paths and no rule', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { q: 1, t: 'bacteria' }, rs: { q: 2, t: 'fungus' } }, { key: 'ZZFIX00002', ts: { q: 1 }, rs: { q: 1 } }]);
  const out = explained(d, allowedFile([{ fault: 'organism-stems', stage: 'payload', paths: ['.t'] }]));
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  assert.deepEqual(out.rows, [{
    n: 1, stage: 'payload', rule: null,
    paths: [{ path: '.t', types: 'string vs string', count: 1, allowed_by: 'organism-stems' }, { path: '.q', types: 'number vs number', count: 1, allowed_by: null }],
  }]);
  assert.deepEqual(out.last, { summary: { requests: 1, lines: {}, unlisted: { payload: 1 } } });
});

test('explain: a test code of an unusual shape is written as its shape, and two stay two', () => {
  // The code is ordered twice, in the registration's 5 bytes, and is each run's TESTCODE. A second
  // code, never ordered, is long free text. Neither may reach the file.
  const ODD = 'Q#Z!V';
  const LONG = 'ZQXV-FREE-TEXT-CODE-LONG';
  const odd = (side) => JSON.parse(JSON.stringify(side).replaceAll('FXP01', ODD));
  const reg = regRecord([0, 1].map((i) => [187 + i * 7, [...Buffer.from(ODD, 'latin1')]]));
  const tests = [...testRows([1, 2]).map((row) => ({ ...row, TESTCODE: ODD })), { ...testRows([1])[0], TESTCODE: LONG }];
  // The plugin equals the tool, so the runs rule fails in every stage.
  const out = explained(runsFolder([{ key: 'ZZFIX00001', c: { tool: odd(TWICE.tool), plugin: odd(TWICE.tool) }, reg, tests }]));
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  assert.ok(!out.text.includes(ODD), out.text);
  holdsNoSecret(out.text);
  const runsLines = out.rows.filter((l) => l.rule === 'runs-per-order');
  assert.deepEqual(runsLines.map((l) => l.stage), RUNS_STAGES);
  const first = 'unusual_code#1:mixed:1-8';
  const second = 'unusual_code#2:mixed:9+';
  for (const l of runsLines) {
    assert.deepEqual(l.runs.orders, [first, first], l.stage);
    assert.deepEqual(Object.keys(l.runs.codes), [first, second], l.stage);
    assert.deepEqual(l.runs.codes[second].map((r) => r.index), [1]);
    assert.deepEqual(l.runs.expected.kept, [{ code: first, index: 1 }, { code: first, index: 2 }]);
    assert.deepEqual(l.runs.tool.kept, [{ code: first, index: 2 }]);
    assert.deepEqual(l.runs.tool.dropped, [{ code: first, index: 1, superseded_by: 2, count: 1 }]);
  }
});

test('explain: a number that is not finite is written as its kind, and the file is strict JSON', () => {
  // Python reads NaN in a JSON line. A type code of NaN must not reach the file as NaN.
  const d = runWithDict([{ key: 'ZZFIX00001', ts: { all: [] }, rs: { all: [] } }], { stage: 'observations' });
  const item = (value) => `{"panelCode": "FXP01", "panelIndex": 1, "paramCode": "FXN01", "type": NaN, "value": "${value}", "valueStr": "x"}`;
  const line = (value) => `{"key": "ZZFIX00001", "stages": {"request": {"a": 1}, "observations": {"all": [${item(value)}], "kept": []}, "audit": {"anomalies": []}, "payload": {"p": "x"}, "fhir": {"resources": []}}}\n`;
  writeFileSync(join(d, 'ts.ndjson'), line('ABC'));
  writeFileSync(join(d, 'rs.ndjson'), line('DEF'));
  const out = explained(d);
  sameAsPlain(out);
  assert.doesNotMatch(out.text, /NaN|Infinity/);
  assert.equal(out.rows[0].paths.find((p) => p.path === '.all[].value').type_code, 'number');
});

// ---- frame-11-clinical-info ----
//
// Made-up requests with registration text rows. A text row is 96 bytes: 16 bytes of key (a
// made-up prefix, NULs, and the letter R at byte 15), then the text, NUL-padded. The plugin reads
// a frame 11 text that is not blank and not code-shaped as clinical information: the request's
// `ICD10` is null and its `ClinicalDiagnosisText` is the frame 11 text, `; `, the frame 12 text, or
// the frame 11 text alone when frame 12 is blank. The tool filed the frame 11 text as `ICD10`.

/** A frameless text row of `frame` holding `text`, NUL-padded to 96 bytes. */
function textRow(frame, text, code = '.....') {
  const b = Buffer.alloc(96);
  b.write('ZZPRE', 0, 'latin1');
  b[15] = 0x52;
  b.write(text, 16, 'latin1');
  return { TESTCODE: code, TESTINDEX: 0, FRAMEREF: frame, TXT1DATA_STATUS: b.toString('base64') };
}
const FEVER = [textRow(11, 'Fever and cough')];
const frameNotHeld = (n) => new RegExp(`clinical text of frame 11 not held: ${n} requests`);
/** A request stage with the four texts the check reads and the frame 11 and 12 keys. */
const clinical = (icd10, text, more = {}) => ({ ICD10: icd10, ClinicalDiagnosisText: text, Notes: 'ZZNOT', NotesText: null, ClinicalDiagnosis: null, ...more });
const TOOL_FEVER = clinical('Fever and cough', null);
const PLUGIN_FEVER = clinical(null, 'Fever and cough');
/** One request with text rows, compared at `stage`. `also` is { stage: { ts, rs } } for other stages. */
const frameRun = (ts, rs, { stage = 'request', texts = FEVER, also } = {}) =>
  compareWith(runWithDict([{ key: 'ZZFIX00001', ts, rs, reg: regRecord([]), texts, also }], { stage }), ownAllowed);

test('frame-11-clinical-info: a clinical text in frame 11 is the diagnosis text and no code', () => {
  const ok = frameRun(TOOL_FEVER, PLUGIN_FEVER);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed frame-11-clinical-info: requests 1, fields 2/);
  assert.match(ok.stdout, frameNotHeld(0));
  // A wrong text: another text, another case, the code kept, an empty code, the text missing.
  for (const plugin of [clinical(null, 'Fever and coug'), clinical(null, 'fever and cough'), clinical('Fever and cough', 'Fever and cough'),
    clinical('', 'Fever and cough'), clinical(null, null)]) {
    assert.equal(frameRun(TOOL_FEVER, plugin).status, 1, JSON.stringify(plugin));
  }
  // A text with a code-shaped word in it is clinical information.
  const word = [textRow(11, 'A09 fever')];
  assert.equal(frameRun(clinical('A09 fever', null), clinical(null, 'A09 fever'), { texts: word }).status, 0);
  // The tool's side is the rows' own reading: frame 11 its ICD10, frame 12 its diagnosis text.
  assert.equal(frameRun(clinical('Fever', null), PLUGIN_FEVER).status, 1);
  assert.equal(frameRun(clinical('Fever and cough', 'Made up'), PLUGIN_FEVER).status, 1);
});

test('frame-11-clinical-info: frame 11 comes first, joined by a semicolon, and a blank frame 12 is left out', () => {
  const both = [textRow(11, 'Cough'), textRow(12, 'Pneumonia')];
  const ok = frameRun(clinical('Cough', 'Pneumonia'), clinical(null, 'Cough; Pneumonia'), { texts: both });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  for (const text of ['Pneumonia; Cough', 'Cough;Pneumonia', 'Cough Pneumonia', 'Pneumonia', 'Cough']) {
    assert.equal(frameRun(clinical('Cough', 'Pneumonia'), clinical(null, text), { texts: both }).status, 1, text);
  }
  // A frame 12 row of spaces and NULs: the tool's diagnosis text is empty, and frame 11 stands alone.
  const blank12 = [textRow(11, 'Cough'), textRow(12, ' \0 ')];
  assert.equal(frameRun(clinical('Cough', ''), clinical(null, 'Cough'), { texts: blank12 }).status, 0);
  assert.equal(frameRun(clinical('Cough', ''), clinical(null, '; Cough'), { texts: blank12 }).status, 1);
});

test('frame-11-clinical-info: a blank frame 11 moves nothing, and a move there fails', () => {
  // Spaces and NULs: the tool and the plugin print the empty text as the ICD-10 code.
  for (const texts of [[textRow(11, '  \0 \0  '), textRow(12, 'Pneumonia')], [textRow(11, '  \0 \0  ')]]) {
    const text = texts.length > 1 ? 'Pneumonia' : null;
    const same = frameRun(clinical('', text), clinical('', text), { texts });
    assert.equal(same.status, 0, same.stdout + same.stderr);
    assert.match(same.stdout, /allowed frame-11-clinical-info: requests 0, fields 0/);
    assert.match(same.stdout, frameNotHeld(0));
    // The empty code printed as null is a move this fault does not make.
    const moved = frameRun(clinical('', text), clinical(null, text), { texts });
    assert.equal(moved.status, 1, moved.stdout);
    assert.match(moved.stdout, /differs 1 of 1  \.ICD10 /);
    assert.equal(frameRun(clinical('', text), clinical('', 'Made up'), { texts }).status, 1);
  }
});

test('frame-11-clinical-info: a gated request that did not move fails', () => {
  const r = frameRun(TOOL_FEVER, TOOL_FEVER);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, frameNotHeld(1));
  // A plugin request stage that lacks the keys fails too.
  assert.equal(frameRun({ a: 1 }, { a: 1 }).status, 1);
});

test('frame-11-clinical-info: a code-shaped frame 11, or a row the plugin does not read, is outside the gate', () => {
  const code = (text, texts) => [frameRun(clinical(text, null), clinical(null, text), { texts }).status, frameRun(clinical(text, null), clinical(text, null), { texts }).status];
  // Code-shaped, as `is_icd10_shaped` in `src/text.rs` is tested: nothing moves, so a move fails
  // and no move passes. Not code-shaped: in the gate, so the move passes and no move fails.
  for (const text of ['A09', 'a09', 'b20.1', 'B20.12', 'A09;B20', 'A09, B20.1', 'A09/B20 C99.9']) {
    assert.deepEqual(code(text, [textRow(11, text)]), [1, 0], text);
  }
  for (const text of ['A9', 'A091', 'B20.', 'B20.123', 'AB1', 'A09 fever', '09A', 'B20.12/C1', 'A09\tB20']) {
    assert.deepEqual(code(text, [textRow(11, text)]), [0, 1], text);
  }
  // Another test code, a frame given as text, another frame, or no text row: not read.
  for (const texts of [[textRow(11, 'Fever and cough', 'FXP01')], [{ ...textRow(11, 'Fever and cough'), FRAMEREF: '11' }], [textRow(12, 'Fever and cough')], []]) {
    assert.equal(frameRun(TOOL_FEVER, PLUGIN_FEVER, { texts }).status, 1, JSON.stringify(texts));
  }
  // A later row for the frame wins.
  assert.equal(frameRun(TOOL_FEVER, PLUGIN_FEVER, { texts: [textRow(11, 'A09'), ...FEVER] }).status, 0);
  assert.equal(frameRun(clinical('A09', null), clinical(null, 'A09'), { texts: [...FEVER, textRow(11, 'A09')] }).status, 1);
});

/** A payload whose lab requests hold `[clinical_info, icd10_codes]` each. */
const labs = (...rows) => ({ lab_requests: rows.map(([info, code]) => ({ clinical_info: info, icd10_codes: code })) });
const FEVER_REQ = { request: { ts: TOOL_FEVER, rs: PLUGIN_FEVER } };

test('frame-11-clinical-info: each lab request holds the clinical text and no code', () => {
  const run = (ts, rs, o = {}) => frameRun(ts, rs, { stage: 'payload', also: FEVER_REQ, ...o });
  const tool = labs([null, 'Fever and cough'], [null, 'Fever and cough']);
  const ok = run(tool, labs(['Fever and cough', null], ['Fever and cough', null]));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed frame-11-clinical-info: requests 1, fields 4/);
  // A wrong text, a code kept, or one lab request that did not move.
  assert.equal(run(tool, labs(['Fever and cough', null], ['Fever', null])).status, 1);
  assert.equal(run(tool, labs(['Fever and cough', null], ['Fever and cough', 'Fever and cough'])).status, 1);
  const still = run(tool, labs(['Fever and cough', null], [null, 'Fever and cough']));
  assert.equal(still.status, 1, still.stdout);
  assert.match(still.stdout, frameNotHeld(1));
  // The tool's clinical diagnosis from the registration gives way to the frame 11 text.
  const diag = { request: { ts: clinical('Fever and cough', null, { ClinicalDiagnosis: 'ZZDIA' }), rs: clinical(null, 'Fever and cough', { ClinicalDiagnosis: 'ZZDIA' }) } };
  assert.equal(run(labs(['ZZDIA', 'Fever and cough']), labs(['Fever and cough', null]), { also: diag }).status, 0);
  assert.equal(run(labs(['ZZDIA', 'Fever and cough']), labs(['ZZDIA', null]), { also: diag }).status, 1);
});

/** A FHIR stage of a Patient and one ServiceRequest per note given, `null` for none. */
const notes = (...list) => ({ resources: [{ resourceType: 'Patient' }, ...list.map((n) => ({ resourceType: 'ServiceRequest', ...(n === null ? {} : { note: [{ text: n }] }) }))] });

test('frame-11-clinical-info: each order\'s note is the clinical text', () => {
  const pay = { payload: { ts: labs([null, 'Fever and cough'], [null, 'Fever and cough']), rs: labs(['Fever and cough', null], ['Fever and cough', null]) } };
  const run = (ts, rs) => frameRun(ts, rs, { stage: 'fhir', also: { ...FEVER_REQ, ...pay } });
  const ok = run(notes(null, null), notes('Fever and cough', 'Fever and cough'));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed frame-11-clinical-info: requests 1, fields 4/);
  assert.equal(run(notes(null, null), notes('Fever and cough', 'Fever')).status, 1);
  const twice = notes('Fever and cough', 'Fever and cough');
  twice.resources[2].note.push({ text: 'Fever and cough' });
  assert.equal(run(notes(null, null), twice).status, 1);
  const still = run(notes(null, null), notes('Fever and cough', null));
  assert.equal(still.status, 1, still.stdout);
  assert.match(still.stdout, frameNotHeld(1));
  // A note on another resource is not one this fault gives.
  const other = (n) => ({ resources: [{ resourceType: 'Patient', ...(n ? { note: [{ text: n }] } : {}) }, ...notes('Fever and cough').resources.slice(1)] });
  assert.equal(run(other(null), other('Fever and cough')).status, 1);
  // A note replaced: the tool's from frame 12 alone, the plugin's from both frames, frame 11 first.
  const both = [textRow(11, 'Cough'), textRow(12, 'Pneumonia')];
  const req = { request: { ts: clinical('Cough', 'Pneumonia'), rs: clinical(null, 'Cough; Pneumonia') } };
  const payBoth = { payload: { ts: labs(['Pneumonia', 'Cough']), rs: labs(['Cough; Pneumonia', null]) } };
  const replaced = frameRun(notes('Pneumonia'), notes('Cough; Pneumonia'), { stage: 'fhir', texts: both, also: { ...req, ...payBoth } });
  assert.equal(replaced.status, 0, replaced.stdout + replaced.stderr);
  assert.equal(frameRun(notes('Pneumonia'), notes('Pneumonia'), { stage: 'fhir', texts: both, also: { ...req, ...payBoth } }).status, 1);
});

test('frame-11-clinical-info: the plugin\'s own check reads its own request stage', () => {
  const row = (field, disa, note) => ({ field, status: 'match', disa, openldr_v1: field === 'icd10' ? null : 'Fever and cough', ...(note ? { note } : {}) });
  const check = (...rows) => ({ twin_key: 'TZDISAZZFIX00001', v1: { found: true }, request: { fields: rows, summary: {} }, results: { observations: [], summary: {} }, passed: true });
  const tool = check(row('icd10', 'Fever and cough'), row('clinical_info', 'ZZNOT'));
  const run = (plugin) => {
    const d = runWithDict([{ key: 'ZZFIX00001', ts: TOOL_FEVER, rs: PLUGIN_FEVER, reg: regRecord([]), texts: FEVER, also: { check: { ts: tool, rs: plugin } } }], { stage: 'request' });
    writeFileSync(join(d, 'rs-check.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: { check_alone: tool } }) + '\n');
    return compareWith(d, ownAllowed);
  };
  const fallback = 'matched via DISA fallback candidate';
  const ok = run(check(row('icd10', null), row('clinical_info', 'Fever and cough', fallback)));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, frameNotHeld(0));
  // The first candidate, the request's notes, with no fallback: no substring of v1's text either
  // way, so the check's loose rule gives a mismatch.
  const differs = { status: 'mismatch', reason: 'string differs (no substring overlap)' };
  assert.equal(run(check(row('icd10', null), { ...row('clinical_info', 'ZZNOT'), ...differs })).status, 0);
  // A status the loose rule does not give on the row's own two values fails: a match on two texts
  // that differ, a mismatch on two that are equal, or one side only on two filled values.
  for (const wrong of [
    row('clinical_info', 'ZZNOT'),
    { ...row('clinical_info', 'Fever and cough', fallback), ...differs },
    { ...row('clinical_info', 'Fever and cough', fallback), status: 'only_disa' },
  ]) {
    const r = run(check(row('icd10', null), wrong));
    assert.equal(r.status, 1, JSON.stringify(wrong));
    assert.match(r.stdout, frameNotHeld(1));
  }
  // The old code as the icd10 source, a source that is not the candidate named, or a row missing.
  const old = run(check(row('icd10', 'Fever and cough'), row('clinical_info', 'Fever and cough', fallback)));
  assert.equal(old.status, 1, old.stdout);
  assert.match(old.stdout, frameNotHeld(1));
  assert.equal(run(check(row('icd10', null), row('clinical_info', 'Fever and cough'))).status, 1);
  assert.equal(run(check(row('icd10', null), row('clinical_info', 'ZZNOT', fallback))).status, 1);
  assert.equal(run(check(row('icd10', null), row('clinical_info', 'Fever', fallback))).status, 1);
  assert.equal(run(check(row('clinical_info', 'ZZNOT'))).status, 1);
  assert.equal(run(check(row('icd10', null))).status, 1);
  // A check with no twin, as `decode_file` writes for every request with none, has no row to read.
  const alone = (rs) => frameRun(TOOL_FEVER, PLUGIN_FEVER, { also: { check: { rs } } });
  const none = alone({ request: null, v1: { found: false } });
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.match(none.stdout, frameNotHeld(0));
  assert.equal(alone(check(row('icd10', 'Fever and cough'), row('clinical_info', 'ZZNOT'))).status, 1);
});

test('frame-11-clinical-info: with both frames filled, the plugin\'s check may match on either frame\'s own text', () => {
  // v1 holds frame 11's text, a space, then frame 12's: the joined text is not inside it, and the
  // plugin's check matches on the frame 11 text on its own, a `registration text` fallback.
  const both = [textRow(11, 'Cough'), textRow(12, 'Pneumonia')];
  const tool = clinical('Cough', 'Pneumonia');
  const plugin = clinical(null, 'Cough; Pneumonia');
  const row = (field, disa, note, v1 = 'Cough Pneumonia') => ({ field, status: 'match', disa, openldr_v1: field === 'icd10' ? null : v1, ...(note ? { note } : {}) });
  const check = (passed, ...rows) => ({ twin_key: 'TZDISAZZFIX00001', v1: { found: true }, request: { fields: rows, summary: {} }, results: { observations: [], summary: {} }, passed });
  const failing = check(false, row('icd10', 'Cough'), { ...row('clinical_info', 'ZZNOT'), status: 'mismatch', reason: 'string differs (no substring overlap)' });
  const run = (plugin_check) => {
    const d = runWithDict([{ key: 'ZZFIX00001', ts: tool, rs: plugin, reg: regRecord([]), texts: both, also: { check: { ts: failing, rs: plugin_check } } }], { stage: 'request' });
    writeFileSync(join(d, 'rs-check.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: { check_alone: failing } }) + '\n');
    return compareWith(d, ownAllowed);
  };
  const own = 'matched via registration text fallback candidate';
  const ok = run(check(true, row('icd10', null), row('clinical_info', 'Cough', own)));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, frameNotHeld(0));
  assert.match(ok.stdout, /verdict failed in the tool, passed in the plugin: 1/);
  // Frame 12's text on its own, under the same note, is a candidate too.
  assert.equal(run(check(true, row('icd10', null), row('clinical_info', 'Pneumonia', own))).status, 0);
  // A wrong plugin check: a frame text the rows do not give, the joined text under the frame
  // note, a frame text under the old candidates' note, or the old code as the icd10 source.
  for (const wrong of [
    check(true, row('icd10', null), row('clinical_info', 'Coughs', own)),
    check(true, row('icd10', null), row('clinical_info', 'Cough; Pneumonia', own)),
    check(true, row('icd10', null), row('clinical_info', 'Cough', 'matched via DISA fallback candidate')),
    check(true, row('icd10', 'Cough'), row('clinical_info', 'Cough', own)),
  ]) {
    const r = run(wrong);
    assert.equal(r.status, 1, JSON.stringify(wrong.request.fields));
    assert.match(r.stdout, frameNotHeld(1));
  }
});

test('explain: a request where the frame 11 rule fails names the rule and holds no text', () => {
  const d = runWithDict([{ key: 'ZZFIX00001', ts: clinical('Zqxv fever', null), rs: clinical(null, 'Zqxv fevers'), reg: regRecord([]), texts: [textRow(11, 'Zqxv fever')] }], { stage: 'request' });
  const out = explained(d);
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  holdsNoSecret(out.text);
  assert.deepEqual(out.rows.map((l) => `${l.stage} ${l.rule}`), ['request frame-11-clinical-info']);
});

// ---- number-not-comment ----
//
// Made-up requests with one numeric result, parameter FXPLT of panel FXP01 (run 1, frame 2),
// whose raw bytes 00 00 7A 43 00 are 250 as a little-endian float32 and spell `zC` once the NULs
// are dropped. Context 2 of the dictionary holds the comment `zC`, `Clumped`. The tool replaced
// the result with the comment and read its first four characters, `Clum` (43 6C 75 6D), as the
// float: bits 0x6D756C43, exponent 218 less 127, so (1 + 0x756C43 / 2^23) * 2^91, about
// 4.747e27. The plugin reads the bytes: 250. Node's own float reader gives both below.

const PLT_OLD = Buffer.from('Clum', 'latin1').readFloatLE(0);
const PLT_NEW = Buffer.from([0x00, 0x00, 0x7a, 0x43]).readFloatLE(0);
// `String(n)`, which has no trailing zero to lose, so the tool's text and the plugin's agree.
const PLT_OLD_TEXT = String(PLT_OLD);
const PLT_STAMP = '2019-03-06T10:11:12.000Z';

/** A dict.json with FXPLT (description, units, context, high limit at 103, low limit at 107) and `comments`. */
function numberDict(d, { context = 2, comments = [[2, 'zC', 'Clumped']], high = 0, low = 0, description = 'Made up platelets' } = {}) {
  const record = Buffer.alloc(140);
  record.write('FXPLT', 4, 'latin1');
  record.write(description, 12, 'latin1');
  record.writeFloatLE(high, 103);
  record.writeFloatLE(low, 107);
  record[121] = context;
  record.write('zz/L', 126, 'latin1');
  const rows = comments.map(([c, code, text]) => ({ CONTEXT: c, CODE: code, DESCRIPTION: text }));
  writeFileSync(join(d, 'dict.json'), JSON.stringify({ parameters: [{ CODE: 'FXPLT', PARMDICT_STATUS: record.toString('base64') }], comments: rows }));
}

/** A test row of run `index` of FXP01 whose one slot is FXPLT of `type` with raw bytes `raw`, then one NUL. */
function numberTest({ type = 1, raw = [0x00, 0x00, 0x7a, 0x43, 0x00], index = 1, header = Buffer.alloc(80) } = {}) {
  const slot = Buffer.alloc(13);
  slot.write('FXPLT', 0, 'latin1');
  slot[5] = type;
  slot[6] = 1;
  raw.forEach((v, i) => (slot[7 + i] = v));
  return { TESTCODE: 'FXP01', TESTINDEX: index, DATESTAMP: RUN_DAYS[index - 1].slice(0, -1), TESTDATA_STATUS: Buffer.concat([header, slot]).toString('base64') };
}

/** A text row of the slot: test FXP01, run 1, frame 2. */
function slotText(text) {
  const b = Buffer.alloc(96);
  b.write('ZZPRE', 0, 'latin1');
  b.write(text, 16, 'latin1');
  return { TESTCODE: 'FXP01', TESTINDEX: 1, FRAMEREF: 2, TXT1DATA_STATUS: b.toString('base64') };
}

/** The tool's finding of the number 4.747e27, in its old wording. */
const TOOL_UNSET = {
  class: 'result_unrealistic_numeric', severity: 'warn', message: `Numeric observation "FXPLT" has value ${PLT_OLD_TEXT} ${UNSET_OLD}`,
  panel_code: 'FXP01', observation_code: 'FXPLT',
  details: { value: PLT_OLD_TEXT, numeric_value: PLT_OLD, param_description: 'Made up platelets', param_units: 'zz/L' },
};
/** An earlier finding both sides hold, in the same words. */
const OTHER_FINDING = { class: 'specimen_missing', severity: 'error', message: 'Made up finding', panel_code: 'FXP01', details: { ordered_panels: ['FXP01'] } };

/**
 * One side's five stages for one result of number `value` printed as `text`. `findings` are the
 * audit's and the payload block's findings. `pay` is the lab result's [numeric_value,
 * result_value, comparator] when a limit censors it.
 */
function numberSide(value, text, { findings = [], pay = [value, text, null] } = {}) {
  const item = {
    panelCode: 'FXP01', panelIndex: 1, datestamp: PLT_STAMP, orderIndex: 0, paramCode: 'FXPLT', paramDesc: 'Made up platelets',
    value, valueStr: text, rawValue: 'zC', type: '\u0001', isResulted: true,
  };
  const [numeric, display, cmp] = pay;
  const worst = findings.some((x) => x.severity === 'error') ? 'error' : findings.length ? 'warn' : null;
  return {
    request: { TestResults: [{ TESTCODE: 'FXP01', ORDER: { CODE: 'FXP01', ORDERS: [{ Type: '\u0001', Code: 'FXPLT', Value: value, RawValue: 'zC', ResultType: 1, IsResulted: true }] } }] },
    observations: { all: [item], kept: [item], superseded: [] },
    audit: { anomalies: findings, max_severity: worst, scanned_observations: 1 },
    payload: {
      lab_results: [{
        source_test_code: 'FXP01', obr_set_id: 1, obx_set_id: 1, observation_code: { concept_code: 'FXPLT' }, result_value: display, numeric_value: numeric,
        raw_result: { disa_type_code: 1, raw_value: 'zC', ...(cmp ? { numeric_comparator: cmp } : {}) },
      }],
      ...(findings.length ? { data_quality: { max_severity: worst, audited_at: NOW, anomalies: structuredClone(findings) } } : {}),
    },
    fhir: { resources: [{ resourceType: 'Observation', code: { coding: [{ code: 'FXPLT' }] }, valueQuantity: { value: numeric, ...(cmp ? { comparator: cmp } : {}), unit: 'zz/L' } }] },
  };
}
const PLT_TOOL = numberSide(PLT_OLD, PLT_OLD_TEXT, { findings: [TOOL_UNSET] });
const PLT_PLUGIN = numberSide(PLT_NEW, '250');
const NUMBER_STAGES = ['request', 'observations', 'audit', 'payload', 'fhir'];
const numberNotHeld = (n) => new RegExp(`number read from its own bytes not held: ${n} requests`);

/**
 * One request of the two sides in all five stages, the plugin's changed by `edit`, compared with
 * the own allowed file. `check` is { ts, rs } of the check stage, when given.
 */
function numberRun(tool, plugin, { edit = () => {}, tests = [numberTest()], texts, dict = {}, check } = {}) {
  const p = structuredClone(plugin);
  edit(p);
  const also = Object.fromEntries(NUMBER_STAGES.slice(1).map((s) => [s, { ts: tool[s], rs: p[s] }]));
  if (check) also.check = check;
  const d = runOf([{ key: 'ZZFIX00001', ts: tool.request, rs: p.request, reg: regRecord([]), tests, texts, also }], { stage: 'request' });
  numberDict(d, dict);
  if (check?.ts) writeFileSync(join(d, 'rs-check.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: { check_alone: check.ts } }) + '\n');
  return compareWith(d, ownAllowed);
}
/** The run passes, and in every stage the rule allows the request and its probe holds. */
function numberPasses(r, stages = NUMBER_STAGES) {
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of stages) {
    assert.match(stageBlock(r.stdout, stage), /allowed number-not-comment: requests 1,/, stage);
    assert.match(stageBlock(r.stdout, stage), numberNotHeld(0), stage);
  }
}
/** The run fails, and the rule allows nothing in `stage`. */
function numberFailsAt(r, stage) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(stageBlock(r.stdout, stage), /allowed number-not-comment: requests 0, fields 0/, stage);
}

test('number-not-comment: a number whose bytes spell a comment code is the number of its bytes, in every stage', () => {
  const r = numberRun(PLT_TOOL, PLT_PLUGIN);
  numberPasses(r);
  // Request: Value. Observations: value and valueStr in all and kept. FHIR: the value.
  assert.match(stageBlock(r.stdout, 'request'), /allowed number-not-comment: requests 1, fields 1/);
  assert.match(stageBlock(r.stdout, 'observations'), /allowed number-not-comment: requests 1, fields 4/);
  assert.match(stageBlock(r.stdout, 'fhir'), /allowed number-not-comment: requests 1, fields 1/);
  // The tool's finding of the unset number goes, in the audit and with the payload's block.
  assert.match(stageBlock(r.stdout, 'audit'), /allowed number-not-comment: requests 1,[^\n]*\n {2}findings that appear or go: 1 requests/);
  assert.match(stageBlock(r.stdout, 'payload'), /findings that appear or go: 1 requests/);
  // Beside a finding both sides keep, the one that goes leaves it in place.
  const kept = numberRun(numberSide(PLT_OLD, PLT_OLD_TEXT, { findings: [OTHER_FINDING, TOOL_UNSET] }), numberSide(PLT_NEW, '250', { findings: [OTHER_FINDING] }));
  numberPasses(kept);
  // A slot whose first text row is blank is still looked up, so it is in the gate.
  numberPasses(numberRun(PLT_TOOL, PLT_PLUGIN, { texts: [slotText('')] }));
  // An Accounting number (type 2) is read the same way.
  const two = (s) => {
    const out = structuredClone(s);
    out.request.TestResults[0].ORDER.ORDERS[0].Type = '\u0002';
    for (const list of ['all', 'kept']) out.observations[list][0].type = '\u0002';
    out.payload.lab_results[0].raw_result.disa_type_code = 2;
    return out;
  };
  numberPasses(numberRun(two(PLT_TOOL), two(PLT_PLUGIN), { tests: [numberTest({ type: 2 })] }));
});

test('number-not-comment: a wrong value at each path fails', () => {
  const wrong = [
    ['request', (p) => (p.request.TestResults[0].ORDER.ORDERS[0].Value = 251)],
    ['observations', (p) => (p.observations.all[0].value = 251)],
    ['observations', (p) => (p.observations.all[0].valueStr = '251')],
    ['observations', (p) => (p.observations.kept[0].value = 251)],
    ['observations', (p) => (p.observations.kept[0].valueStr = '250.0')],
    ['payload', (p) => (p.payload.lab_results[0].numeric_value = 251)],
    ['payload', (p) => (p.payload.lab_results[0].result_value = '251')],
    ['payload', (p) => (p.payload.lab_results[0].raw_result.numeric_comparator = '>')],
    ['payload', (p) => (p.payload.lab_results[0].raw_result.raw_value = 'zc')],
    ['payload', (p) => delete p.payload.lab_results[0].raw_result.raw_value],
    ['fhir', (p) => (p.fhir.resources[0].valueQuantity.value = 251)],
    ['fhir', (p) => (p.fhir.resources[0].valueQuantity.comparator = '>')],
    // The finding the tool's number gave is still there, with the plugin's number in it.
    ['audit', (p) => {
      p.audit.anomalies = [{ ...TOOL_UNSET, details: { ...TOOL_UNSET.details, value: '250', numeric_value: 250 } }];
      p.audit.max_severity = 'warn';
    }],
    ['audit', (p) => (p.audit.max_severity = 'warn')],
    ['payload', (p) => (p.payload.data_quality = { max_severity: 'warn', audited_at: NOW, anomalies: [] })],
    ['payload', (p) => (p.payload.data_quality = { max_severity: 'warn', audited_at: NOW, anomalies: [{ ...TOOL_UNSET, details: { ...TOOL_UNSET.details, numeric_value: 250 } }] })],
  ];
  for (const [stage, edit] of wrong) numberFailsAt(numberRun(PLT_TOOL, PLT_PLUGIN, { edit }), stage);
  // Beside a finding both sides keep: that finding changed, or the payload's block gone with it.
  const tool = numberSide(PLT_OLD, PLT_OLD_TEXT, { findings: [OTHER_FINDING, TOOL_UNSET] });
  const plugin = numberSide(PLT_NEW, '250', { findings: [OTHER_FINDING] });
  numberFailsAt(numberRun(tool, plugin, { edit: (p) => (p.audit.anomalies[0].message = 'Made up other') }), 'audit');
  numberFailsAt(numberRun(tool, plugin, { edit: (p) => (p.payload.data_quality.anomalies[0].details.ordered_panels = []) }), 'payload');
  numberFailsAt(numberRun(tool, plugin, { edit: (p) => delete p.payload.data_quality }), 'payload');
  numberFailsAt(numberRun(tool, plugin, { edit: (p) => (p.payload.data_quality.max_severity = 'warn') }), 'payload');
  numberFailsAt(numberRun(tool, plugin, { edit: (p) => (p.payload.data_quality.audited_at = '2026-01-02T00:00:00.000Z') }), 'payload');
});

test('number-not-comment: a gated request that did not move fails in every stage', () => {
  const r = numberRun(PLT_TOOL, PLT_TOOL);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  for (const stage of NUMBER_STAGES) assert.match(stageBlock(r.stdout, stage), numberNotHeld(1), stage);
  // One stage that did not move is enough.
  for (const stage of NUMBER_STAGES) {
    const one = numberRun(PLT_TOOL, PLT_PLUGIN, { edit: (p) => (p[stage] = structuredClone(PLT_TOOL[stage])) });
    assert.equal(one.status, 1, stage);
    assert.match(stageBlock(one.stdout, stage), numberNotHeld(1), stage);
  }
});

test('number-not-comment: a slot the tool did not look up, or found no comment for, is outside the gate', () => {
  const outside = [
    // A text row of the slot replaces the result on both sides.
    { texts: [slotText('Haemolysed')] },
    // A coded type is still looked up.
    { tests: [numberTest({ type: 3 })] },
    // No comment context, no comment of that code, a blank comment, or a comment of another context.
    { dict: { context: 0 } },
    { dict: { comments: [] } },
    { dict: { comments: [[2, 'zC', '  ']] } },
    { dict: { comments: [[3, 'zC', 'Clumped']] } },
    // A context byte of 9 to 13 or 160 the tool read as no context, so it read the bytes too.
    { dict: { context: 10, comments: [[10, 'zC', 'Clumped']] } },
    { dict: { context: 160, comments: [[160, 'zC', 'Clumped']] } },
    // The raw bytes spell another code.
    { tests: [numberTest({ raw: [0x00, 0x00, 0x48, 0x42, 0x00] })] },
  ];
  for (const o of outside) {
    const moved = numberRun(PLT_TOOL, PLT_PLUGIN, o);
    assert.equal(moved.status, 1, JSON.stringify(o) + moved.stdout);
    for (const stage of NUMBER_STAGES) assert.match(stageBlock(moved.stdout, stage), /allowed number-not-comment: requests 0, fields 0/, stage);
    const still = numberRun(PLT_TOOL, PLT_TOOL, o);
    assert.equal(still.status, 0, JSON.stringify(o) + still.stdout + still.stderr);
    assert.match(still.stdout, numberNotHeld(0));
  }
});

test('number-not-comment: a limit censors each side as the payload does', () => {
  // High limit 1000: the tool's number is above it, the plugin's not. Low limit 300 too: the
  // plugin's number is below it.
  const censored = (value, text, pay, findings = []) => numberSide(value, text, { pay, findings });
  const high = { high: 1000 };
  const tool = censored(PLT_OLD, PLT_OLD_TEXT, [1000, '> 1000', '>'], [TOOL_UNSET]);
  numberPasses(numberRun(tool, PLT_PLUGIN, { dict: high }));
  const both = { high: 1000, low: 300 };
  numberPasses(numberRun(tool, censored(PLT_NEW, '250', [300, '< 300', '<']), { dict: both }));
  // The plugin's number not censored where the limits say so, or censored to the tool's side.
  numberFailsAt(numberRun(tool, PLT_PLUGIN, { dict: both }), 'payload');
  numberFailsAt(numberRun(tool, censored(PLT_NEW, '250', [1000, '> 1000', '>']), { dict: high }), 'payload');
  // A limit of 0.1, which a float32 holds as 0.10000000149011612, prints tidied to seven digits.
  // Both numbers are above it, so the payload and FHIR do not move.
  const tenth = (value, text, findings) => censored(value, text, [0.1, '> 0.1', '>'], findings);
  const r = numberRun(tenth(PLT_OLD, PLT_OLD_TEXT, [TOOL_UNSET]), tenth(PLT_NEW, '250', []), { dict: { high: 0.1 } });
  numberPasses(r, ['request', 'observations', 'audit']);
  assert.match(stageBlock(r.stdout, 'fhir'), /requests identical: 1/);
});

test('number-not-comment: the plugin\'s own check reads its own number', () => {
  const obs = (value, fields) => ({
    panel_code: 'FXP01', param_code: 'FXPLT', occurrence: 0, status: 'match',
    disa: { panel_code: 'FXP01', panel_index: 1, order_index: 0, param_code: 'FXPLT', param_desc: 'Made up platelets', value, type: '\u0001', type_name: 'Real/Integer', is_resulted: true },
    openldr_v1: { panel_code: 'FXP01', param_code: 'FXPLT', si_value: 250 },
    fields,
  });
  const field = (name, disa) => ({ field: name, status: 'match', disa, openldr_v1: name === 'result' ? '250' : 250 });
  const check = (passed, ...rows) => ({ twin_key: 'TZDISAZZFIX00001', v1: { found: true }, request: { fields: [], summary: {} }, results: { observations: rows, summary: {} }, passed });
  const tool = check(false, obs(PLT_OLD, [field('result', PLT_OLD_TEXT), field('numeric_value', PLT_OLD)]));
  const run = (plugin) => numberRun(PLT_TOOL, PLT_PLUGIN, { check: { ts: tool, rs: plugin } });
  const ok = run(check(true, obs(250, [field('result', '250'), field('observation_desc', 'Made up platelets'), field('numeric_value', 250)])));
  numberPasses(ok);
  // The raw text and the description are candidates of the result too.
  assert.equal(run(check(true, obs(250, [field('result', 'zC')]))).status, 0);
  assert.equal(run(check(true, obs(250, [field('result', 'Made up platelets')]))).status, 0);
  // The tool's number as the check's value or source, or another text.
  for (const plugin of [
    check(false, obs(PLT_OLD, [field('result', PLT_OLD_TEXT), field('numeric_value', PLT_OLD)])),
    check(true, obs(250, [field('numeric_value', PLT_OLD)])),
    check(true, obs(250, [field('result', PLT_OLD_TEXT)])),
    check(true, obs(251, [])),
  ]) {
    const r = run(plugin);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageBlock(r.stdout, 'request'), numberNotHeld(1));
  }
  // A check with no twin has nothing to read.
  const none = numberRun(PLT_TOOL, PLT_PLUGIN, { check: { rs: { request: null, v1: { found: false } } } });
  numberPasses(none);
});

test('number-not-comment: an allowed file naming the rule with no dict.json is an error', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { a: 1 }, rs: { a: 1 } }], { stage: 'request' });
  const r = compareWith(d, allowedFile([{ fault: 'number-not-comment', stage: 'request', paths: ['.a'] }]));
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /names number-not-comment, and .*dict\.json cannot be read/);
});

// A request in the runs gate (FXP01 ordered twice) whose runs each hold FXPLT at 250, its bytes
// spelling the comment code: the runs rule works the kept list, the results and the findings out
// again from the tool's own values, and asks this rule about each number on them. STILL moves no
// run; TWICE moves run 1 to order 1.
const NUMBER_RUNS_DICT = { context: 2 };
const numbered = (side, tool) => {
  const s = structuredClone(side);
  const value = tool ? PLT_OLD : PLT_NEW;
  const text = tool ? PLT_OLD_TEXT : '250';
  for (const list of ['all', 'kept']) {
    s.observations[list] = s.observations[list].map((o) => ({ ...o, paramCode: 'FXPLT', paramDesc: 'Made up platelets', value, valueStr: text, rawValue: 'zC' }));
  }
  s.payload.lab_results = s.payload.lab_results.map((x) => ({
    ...x, observation_code: { concept_code: 'FXPLT' }, result_value: text, numeric_value: value, raw_result: { disa_type_code: 1, raw_value: 'zC' },
  }));
  for (const x of s.fhir.resources.filter((r) => r.resourceType === 'Observation')) {
    x.code = { coding: [{ code: 'FXPLT' }] };
    x.valueQuantity = { value };
  }
  if (tool) {
    const unset = s.observations.kept.map((o) => ({ ...TOOL_UNSET, panel_code: o.panelCode }));
    return withFindings(s, unset);
  }
  return s;
};
/** The request stage of runs 1 and 2, those in `withResult` holding FXPLT at `value`. */
const numberRunsRequest = (withResult, value) => ({
  TestResults: [1, 2].map((index) => ({
    TESTCODE: 'FXP01', TESTINDEX: index,
    ORDER: { CODE: 'FXP01', ORDERS: withResult.includes(index) ? [{ Type: '\u0001', Code: 'FXPLT', Value: value, RawValue: 'zC', ResultType: 1, IsResulted: true }] : [] },
  })),
});
/** Runs 1 and 2 of `c`, those of its `all` list with a result, in the four stages and the request. */
function numberRunsRun(c, edit = () => {}) {
  const withResult = c.tool.observations.all.map((o) => o.panelIndex);
  const plugin = { ...numbered(c.plugin, false), request: numberRunsRequest(withResult, PLT_NEW) };
  edit(plugin);
  const tool = { ...numbered(c.tool, true), request: numberRunsRequest(withResult, PLT_OLD) };
  const also = Object.fromEntries(['request', ...RUNS_STAGES.slice(1)].map((s) => [s, { ts: tool[s], rs: plugin[s] }]));
  const header = Buffer.from(runHeader(), 'base64');
  const tests = [1, 2].map((index) => (withResult.includes(index) ? numberTest({ index, header }) : testRows([index])[0]));
  const d = runOf([{ key: 'ZZFIX00001', ts: tool.observations, rs: plugin.observations, reg: ordersReg(2), tests, also }], { stage: 'observations' });
  numberDict(d, NUMBER_RUNS_DICT);
  return compareWith(d, ownAllowed);
}

test('number-not-comment: on a request in the runs gate the number is decided by this rule', () => {
  for (const c of [STILL, TWICE]) {
    const r = numberRunsRun(c);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const stage of RUNS_STAGES) assert.match(stageBlock(r.stdout, stage), runsNotHeld(0), stage);
    for (const stage of NUMBER_STAGES) assert.match(stageBlock(r.stdout, stage), numberNotHeld(0), stage);
  }
  // A wrong number, in an order that moved or not, fails where it is.
  for (const c of [STILL, TWICE]) {
    for (const [stage, edit] of [
      ['observations', (p) => (p.observations.kept.at(-1).value = 251)],
      ['observations', (p) => (p.observations.all.at(-1).valueStr = '251')],
      ['payload', (p) => (p.payload.lab_results.at(-1).result_value = '251')],
      ['fhir', (p) => (p.fhir.resources.findLast((x) => x.resourceType === 'Observation').valueQuantity.value = 251)],
      ['audit', (p) => Object.assign(p, withFindings(p, [{ ...TOOL_UNSET, details: { ...TOOL_UNSET.details, numeric_value: 250 } }]))],
    ]) {
      const r = numberRunsRun(c, edit);
      assert.equal(r.status, 1, `${stage} ${r.stdout}`);
      // The runs rule, which asks this one about the number, or this rule's own probe says so.
      assert.match(stageBlock(r.stdout, stage), /(kept runs of each order|number read from its own bytes) not held: 1 requests/, stage);
    }
  }
  // The plugin still holding the tool's number fails, in every stage the runs rule works out.
  for (const c of [STILL, TWICE]) {
    const r = numberRunsRun(c, (p) => Object.assign(p, numbered(c.plugin, true)));
    assert.equal(r.status, 1, r.stdout);
    for (const stage of RUNS_STAGES) assert.match(stageBlock(r.stdout, stage), numberNotHeld(1), stage);
  }
});

test('explain: a request where the number rule fails names the rule and holds no value', () => {
  const d = runOf([{
    key: 'ZZFIX00001', ts: PLT_TOOL.request, rs: { TestResults: [{ TESTCODE: 'FXP01', ORDER: { CODE: 'FXP01', ORDERS: [{ ...PLT_PLUGIN.request.TestResults[0].ORDER.ORDERS[0], Value: 987654 }] } }] },
    reg: regRecord([]), tests: [numberTest()],
  }], { stage: 'request' });
  numberDict(d, { comments: [[2, 'zC', 'Zqxv']] });
  const out = explained(d);
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  holdsNoSecret(out.text);
  assert.deepEqual(out.rows.map((l) => `${l.stage} ${l.rule}`), ['request context-9-to-13', 'request number-not-comment']);
});

// ---- pairs-latest-runs ----
//
// One panel and parameter, FXP01/FXN01, made-up numbers. Each kept run is its own panel
// iteration. The tool paired v1's row with the first run that best matched it, else the first run.
// The plugin pairs as the tool does first; where that leaves a row of v1 that is not a match, it
// pairs v1's N rows with the last N runs, each earlier run alone with its own reason, and takes
// that only when every row of v1 then matches (ruling P15). Every row below is worked out by hand
// from `diff_results` in `src/check_results.rs`.

const PAIRS_EARLIER = 'earlier row of this test; v1 holds fewer rows';
const PAIRS_NUM = 'numeric match within tolerance';
const PAIRS_DIFFERS = 'string differs (no substring overlap)';
const PAIRS_ALLOWED = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault === 'pairs-latest-runs');

/** A kept run of FXP01/FXN01 holding `n`, in panel iteration `iteration`, as the observations list writes it. */
const keptRun = (iteration, n, param = 'FXN01') => ({
  panelCode: 'FXP01', panelIndex: iteration, datestamp: null, orderIndex: 0, paramCode: param, paramDesc: null,
  value: n, valueStr: String(n), rawValue: '', type: '\u0001', isResulted: true,
});
/** v1's row of FXP01/FXN01 holding `n`, as the tool's check writes it under `v1.observations`. */
const v1Row = (obx, n, param = 'FXN01') => ({
  panelCode: 'FXP01', obrSetId: 1, obxSetId: obx, obxSubId: 1, paramCode: param, paramDesc: null, rptResult: String(n),
  codedValue: null, resultType: null, abnormalFlag: null, rptRange: null, siValue: n, siUnits: null,
});
const disaOf = (o) => ({
  panel_code: o.panelCode, panel_index: o.panelIndex, order_index: o.orderIndex, param_code: o.paramCode, param_desc: null,
  value: o.value, type: o.type, type_name: 'Real/Integer', is_resulted: true,
});
const openldrOf = (r) => ({
  panel_code: r.panelCode, obr_set_id: r.obrSetId, obx_set_id: r.obxSetId, obx_sub_id: r.obxSubId, param_code: r.paramCode, param_desc: null,
  rpt_result: r.rptResult, coded_value: null, result_type: null, abnormal_flag: null, rpt_range: null, si_value: r.siValue, si_units: null,
});
/** A run paired with a v1 row. The tests' numbers are equal or differ by more than any tolerance. */
function pairedRow(i, o, r) {
  const [status, reason] = o.value === r.siValue ? ['match', PAIRS_NUM] : ['mismatch', PAIRS_DIFFERS];
  return {
    panel_code: o.panelCode, param_code: o.paramCode, occurrence: i, status, disa: disaOf(o), openldr_v1: openldrOf(r),
    fields: [
      { field: 'result', status, disa: o.valueStr, openldr_v1: r.rptResult, reason },
      { field: 'observation_desc', status: 'match', disa: o.paramCode, openldr_v1: r.paramCode },
      { field: 'numeric_value', status, disa: o.value, openldr_v1: r.siValue, reason },
    ],
  };
}
/** A run with no v1 row, with `reason` (the earlier-run reason) or none (the tool's lone run). */
function loneRow(i, o, reason) {
  const field = (name, disa) => ({ field: name, status: 'only_disa', disa, openldr_v1: null, ...(reason ? { reason } : {}) });
  return {
    panel_code: o.panelCode, param_code: o.paramCode, occurrence: i, ...(reason ? { reason } : {}), status: 'only_disa',
    disa: disaOf(o), openldr_v1: null, fields: [field('result', o.valueStr), field('observation_desc', o.paramCode), field('numeric_value', o.value)],
  };
}
/** v1's row with no run, as the check writes it. */
function v1OnlyRow(i, r) {
  const field = (name, v1) => ({ field: name, status: 'only_v1', disa: null, openldr_v1: v1 });
  return {
    panel_code: r.panelCode, param_code: r.paramCode, occurrence: i, status: 'only_v1', disa: null, openldr_v1: openldrOf(r),
    fields: [field('result', r.rptResult), field('observation_desc', r.paramCode), field('numeric_value', r.siValue)],
  };
}
/** v1's extra row where the source kept fewer runs: forgiven as an overflow row, as the tool does. */
function overflowRow(i, r) {
  const reason = 'v1 multi-occurrence overflow row (DISA stored single final value)';
  const field = (name, v1) => ({ field: name, status: 'match', disa: null, openldr_v1: v1, reason });
  return {
    panel_code: r.panelCode, param_code: r.paramCode, occurrence: i, reason, status: 'match', disa: null, openldr_v1: openldrOf(r),
    fields: [field('result', r.rptResult), field('observation_desc', r.paramCode), field('numeric_value', r.siValue)],
  };
}
/** The ten counts of the result level, counted from the rows. */
function pairsSummary(rows) {
  const s = Object.fromEntries(['total', 'match', 'mismatch', 'only_disa', 'only_v1'].flatMap((k) => [[`observations_${k}`, 0], [`fields_${k}`, 0]]));
  for (const row of rows) {
    s.observations_total += 1;
    s[`observations_${row.status}`] += 1;
    for (const f of row.fields) {
      s.fields_total += 1;
      s[`fields_${f.status}`] += 1;
    }
  }
  return s;
}
/** A check in the tool's form: one request field, `ward`, a match or not, and the result rows. */
function pairsCheck(v1, rows, wardOk = true) {
  const s = pairsSummary(rows);
  const resultsPass = s.observations_mismatch + s.observations_only_v1 + s.fields_mismatch + s.fields_only_v1 === 0;
  return {
    twin_key: 'TZDISAZZFIX00001',
    v1: { found: true, all_panel_codes: ['FXP01'], facility: null, ward: 'Made up ward', observations: v1 },
    request: {
      fields: [{ field: 'ward', status: wardOk ? 'match' : 'mismatch', disa: 'Made up ward', openldr_v1: wardOk ? 'Made up ward' : 'Other made up ward' }],
      summary: { total: 1, match: wardOk ? 1 : 0, mismatch: wardOk ? 0 : 1, only_disa: 0, only_v1: 0 },
    },
    results: { observations: rows, summary: s },
    passed: wardOk && resultsPass,
  };
}

const K41 = keptRun(1, 4.1);
const K52 = keptRun(2, 5.2);
// v1 holds the latest run, 5.2. The tool paired it with 4.1 and failed; the plugin passes.
const LATEST = {
  kept: [K41, K52], v1: [v1Row(1, 5.2)],
  tool: () => [pairedRow(0, K41, v1Row(1, 5.2)), loneRow(1, K52)],
  plugin: () => [loneRow(0, K41, PAIRS_EARLIER), pairedRow(1, K52, v1Row(1, 5.2))],
};
// v1 holds the earlier run, 4.1. The tool's best match paired it with 4.1 and passed, so the
// plugin's pairing is the tool's. `latest` is the pairing of the commit before ruling P15, which
// met it with 5.2 and failed.
const EARLIER = {
  kept: [K41, K52], v1: [v1Row(1, 4.1)],
  tool: () => [pairedRow(0, K41, v1Row(1, 4.1)), loneRow(1, K52)],
  plugin: () => EARLIER.tool(),
  latest: () => [loneRow(0, K41, PAIRS_EARLIER), pairedRow(1, K52, v1Row(1, 4.1))],
};
// v1 holds 6, neither run. Both pairings fail, so the plugin's is the tool's.
const NEITHER = {
  kept: [K41, K52], v1: [v1Row(1, 6)],
  tool: () => [pairedRow(0, K41, v1Row(1, 6)), loneRow(1, K52)],
  plugin: () => NEITHER.tool(),
  latest: () => [loneRow(0, K41, PAIRS_EARLIER), pairedRow(1, K52, v1Row(1, 6))],
};

/**
 * A made-up twin run of pairing cases. Each request is { key, c, alone, rs, toolKept, pluginKept }:
 * `c` a case above, `alone` and `rs` the check alone and the whole plugin's check (the plugin's
 * pairing when left out). The tool's line holds the tool's check and `check_input.kept`
 * (`toolKept`, else the case's runs); both lines' observations hold `pluginKept`, else the case's runs.
 */
function pairsRun(requests) {
  const d = temp();
  const base = (kept) => ({ request: { a: 1 }, observations: { kept }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } });
  const ts = [], rs = [], alone = [];
  for (const q of requests) {
    const pluginKept = q.pluginKept ?? q.c.kept;
    const own = pairsCheck(q.c.v1, q.c.plugin());
    ts.push({ key: q.key, stages: { ...base(pluginKept), check: q.tool ?? pairsCheck(q.c.v1, q.c.tool()) }, check_input: { fields: {}, kept: q.toolKept ?? q.c.kept } });
    rs.push({ key: q.key, stages: { ...base(pluginKept), check: q.rs ?? own } });
    alone.push({ key: q.key, stages: { check_alone: q.alone ?? own } });
  }
  const write = (name, lines) => writeFileSync(join(d, name), lines.map((l) => JSON.stringify(l) + '\n').join(''));
  write('ts.ndjson', ts);
  write('rs.ndjson', rs);
  write('rs-check.ndjson', alone);
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  writeDict(d, []);
  return d;
}
const pairsNotHeld = (n) => new RegExp(`pairing of the latest runs not held: ${n} requests`);
const pairsAllowed = (n) => new RegExp(`allowed pairs-latest-runs: requests ${n}, `);
const stageOnly = (out, stage) => stageBlock(out, stage).split('result: ')[0];

test('pairs-latest-runs: the check alone and the whole plugin pair v1\'s row with the latest run', () => {
  // ZZFIX00002 is the shape of the requests that passed in the tool and failed in the plugin
  // before this fix: the tool kept the latest run only, the plugin keeps both. Its check alone runs
  // on the tool's one run and does not move.
  const d = pairsRun([
    { key: 'ZZFIX00001', c: LATEST },
    { key: 'ZZFIX00002', c: LATEST, toolKept: [K52], tool: pairsCheck(LATEST.v1, [pairedRow(0, K52, v1Row(1, 5.2))]), alone: pairsCheck(LATEST.v1, [pairedRow(0, K52, v1Row(1, 5.2))]) },
  ]);
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, /requests identical: 1\n/);
  assert.match(alone, pairsAllowed(1));
  assert.match(alone, pairsNotHeld(0));
  assert.doesNotMatch(alone, /allowed (runs-per-order|number-not-comment)/);
  const whole = stageOnly(r.stdout, 'check');
  assert.match(whole, pairsNotHeld(0));
  assert.match(whole, /verdict passed in both: 1\nverdict failed in both: 0\nverdict passed in the tool, failed in the plugin: 0\nverdict failed in the tool, passed in the plugin: 1\n/);
  assert.doesNotMatch(r.stdout, /layer 3 fails/);
  // Without the allowed file the check alone may not differ from the tool.
  const plain = compareWith(d, null);
  assert.equal(plain.status, 1, plain.stdout);
  assert.match(stageOnly(plain.stdout, 'check_alone'), /requests identical: 1\n[\s\S]*differs 1 of 2  \.passed /);
});

test('pairs-latest-runs: a request in the gate that has not moved fails the run', () => {
  // The check alone, or the whole plugin, still pairs as the tool did.
  for (const [where, other] of [['check_alone', 'check'], ['check', 'check_alone']]) {
    const old = pairsCheck(LATEST.v1, LATEST.tool());
    const d = pairsRun([{ key: 'ZZFIX00001', c: LATEST, ...(where === 'check' ? { rs: old } : { alone: old }) }]);
    const r = compareWith(d, ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, where), pairsNotHeld(1), where);
    assert.match(stageOnly(r.stdout, other), pairsNotHeld(0), other);
    assert.match(r.stdout, /result: FAIL/);
  }
});

/** A copy of `check` with a wrong value at one place the generic `path` names, in the gated bucket. */
function pairsWrongAt(check, path) {
  const c = structuredClone(check);
  const rows = c.results.observations;
  const wrong = (v) => (v === null ? 'ZZ wrong' : typeof v === 'number' ? v + 7 : `${v} ZZ`);
  const m = path.match(/^\.results\.observations\[\]\.(.*)$/);
  if (path === '.passed') c.passed = !c.passed;
  else if (path.startsWith('.results.summary.')) c.results.summary[path.split('.').at(-1)] += 1;
  else if (m[1] === 'status') rows[0].status = 'match';
  else if (m[1] === 'reason') rows[0].reason = 'ZZ made up';
  else if (m[1] === 'openldr_v1') rows[1].openldr_v1 = null;
  else if (m[1].startsWith('openldr_v1.')) rows[1].openldr_v1[m[1].split('.')[1]] = wrong(rows[1].openldr_v1[m[1].split('.')[1]]);
  else if (m[1] === 'fields[#len]') rows[1].fields.pop();
  else if (m[1].startsWith('fields[].')) rows[1].fields[0][m[1].split('.')[1]] = wrong(rows[1].fields[0][m[1].split('.')[1]]);
  else throw new Error(`no wrong value for ${path}`);
  return c;
}

test('pairs-latest-runs: a wrong value at each allowed path fails the run, in both check blocks', () => {
  for (const stage of ['check_alone', 'check']) {
    const { paths } = PAIRS_ALLOWED.find((e) => e.stage === stage);
    const good = pairsCheck(LATEST.v1, LATEST.plugin());
    const requests = paths.map((p, i) => {
      const bad = pairsWrongAt(good, p);
      assert.notDeepEqual(bad, good, p);
      return { key: `ZZFIX${String(i + 1).padStart(5, '0')}`, c: LATEST, ...(stage === 'check' ? { rs: bad } : { alone: bad }) };
    });
    const r = compareWith(pairsRun(requests), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, stage), pairsNotHeld(paths.length), stage);
    if (stage === 'check_alone') assert.match(stageOnly(r.stdout, stage), pairsAllowed(0));
  }
});

test('pairs-latest-runs: where the tool\'s pairing passes, or neither pairing does, the tool\'s pairing stands', () => {
  // EARLIER passes in both and NEITHER fails in both: each is the tool's check, nothing is gated.
  const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: EARLIER }, { key: 'ZZFIX00002', c: NEITHER }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, /requests identical: 2\n/);
  assert.match(alone, pairsAllowed(0));
  assert.match(alone, pairsNotHeld(0));
  assert.match(stageOnly(r.stdout, 'check'), /verdict passed in both: 1\nverdict failed in both: 1\nverdict passed in the tool, failed in the plugin: 0\n/);
  assert.doesNotMatch(r.stdout, /of which only for the pairing/);
  // The latest pairing in either: outside the gate, so the check alone refuses it.
  for (const c of [EARLIER, NEITHER]) {
    const moved = pairsCheck(c.v1, c.latest());
    const bad = compareWith(pairsRun([{ key: 'ZZFIX00001', c, alone: moved }]), ownAllowed);
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageOnly(bad.stdout, 'check_alone'), pairsAllowed(0));
    assert.match(stageOnly(bad.stdout, 'check_alone'), /requests identical: 0\n/);
  }
  // In the whole plugin, a request the tool passed that the latest pairing fails: nothing forgives
  // it, and layer 3 fails.
  const whole = compareWith(pairsRun([{ key: 'ZZFIX00001', c: EARLIER, rs: pairsCheck(EARLIER.v1, EARLIER.latest()) }]), ownAllowed);
  assert.equal(whole.status, 1, whole.stdout);
  assert.match(stageOnly(whole.stdout, 'check'), /verdict passed in the tool, failed in the plugin: 1\n/);
  assert.match(whole.stdout, /layer 3 fails: 1 requests passed in the tool and failed in the plugin\n/);
  // So does one whose request level fails, the pairing aside.
  const ward = compareWith(pairsRun([{ key: 'ZZFIX00001', c: EARLIER, rs: pairsCheck(EARLIER.v1, EARLIER.plugin(), false) }]), ownAllowed);
  assert.equal(ward.status, 1, ward.stdout);
  assert.match(ward.stdout, /layer 3 fails: 1 requests passed in the tool and failed in the plugin\n/);
});

test('pairs-latest-runs: a bucket where v1 holds as many rows or more is outside the gate and may not move', () => {
  const K5 = keptRun(1, 5);
  const MORE = {
    kept: [K5], v1: [v1Row(1, 4), v1Row(2, 5)],
    tool: () => [pairedRow(0, K5, v1Row(2, 5)), overflowRow(1, v1Row(1, 4))],
  };
  const K1 = keptRun(1, 1);
  const K2 = keptRun(2, 2);
  const SAME = { kept: [K1, K2], v1: [v1Row(1, 1), v1Row(2, 2)], tool: () => [pairedRow(0, K1, v1Row(1, 1)), pairedRow(1, K2, v1Row(2, 2))] };
  for (const c of [MORE, SAME]) {
    // The check alone moves a row the way the fix would: refused, and nothing is in the gate.
    const rows = c.tool();
    const moved = pairsCheck(c.v1, [loneRow(0, c.kept[0], PAIRS_EARLIER), ...rows.slice(1)]);
    const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: { ...c, plugin: c.tool }, alone: moved }]), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    const alone = stageOnly(r.stdout, 'check_alone');
    assert.match(alone, pairsAllowed(0));
    assert.match(alone, pairsNotHeld(0));
    assert.match(alone, /requests identical: 0\n/);
  }
});

test('pairs-latest-runs: only this fault may name a check stage in the allowed file', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  for (const stage of ['check', 'check_alone']) {
    const ok = compareWith(d, allowedFile([{ fault: 'pairs-latest-runs', stage, paths: ['.passed'] }]));
    assert.equal(ok.status, 0, stage + ok.stdout + ok.stderr);
    for (const fault of ['runs-per-order', 'number-not-comment', 'frame-11-clinical-info', 'organism-stems']) {
      const r = compareWith(d, allowedFile([{ fault, stage, paths: ['.passed'] }]));
      assert.equal(r.status, 2, `${fault} ${stage} ${r.stdout}`);
      assert.match(r.stderr, /check stages cannot be allowed/);
    }
  }
});

// ---- format-marks ----
//
// Made-up text results of panel FXP01, run 1, each a slot of type 5 whose five raw bytes are NUL
// and that a text row of its frame replaces (frames 2, 3, 4). The plugin keeps the marks `^B`,
// `^S` and `^I` in the stored text, adds one info finding with the count of lines that hold one
// and the marks seen, and its check sets the marks aside in a text line. Every expected value is
// worked out by hand from `result_format_marks` and `detect` in `src/audit.rs` and `diff_results`
// in `src/check_results.rs`.

const MARKS_ALLOWED = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault === 'format-marks');
const LINE_1 = 'Smear ^Bnegative^S';
const LINE_2 = '^BDiagnosis';
const LINE_3 = 'Plain words';

/** A test row of FXP01 run `index` whose slots are [code, type] in frames 2, 3, ..., each with five NUL raw bytes. */
function marksTest(slots, index = 1) {
  const body = Buffer.alloc(12 * slots.length + 1);
  slots.forEach(([code, type], k) => {
    body.write(code, 12 * k, 'latin1');
    body[12 * k + 5] = type;
    body[12 * k + 6] = 1;
  });
  return { TESTCODE: 'FXP01', TESTINDEX: index, DATESTAMP: RUN_DAYS[index - 1].slice(0, -1), TESTDATA_STATUS: Buffer.concat([Buffer.alloc(80), body]).toString('base64') };
}
/** A text row of FXP01 run `index`, frame `frame`, holding `text` from byte 16. */
function marksText(frame, text, index = 1) {
  const b = Buffer.alloc(16 + Buffer.byteLength(text, 'latin1'));
  b.write('ZZPRE', 0, 'latin1');
  b.write(text, 16, 'latin1');
  return { TESTCODE: 'FXP01', TESTINDEX: index, FRAMEREF: frame, TXT1DATA_STATUS: b.toString('base64') };
}
/** A kept text line at place `j` of run `index`, as the observations list writes it. */
const lineItem = (j, code, text, { type = '\u0005', index = 1 } = {}) => ({
  panelCode: 'FXP01', panelIndex: index, datestamp: RUN_DAYS[index - 1], orderIndex: j, paramCode: code, paramDesc: 'Made up text',
  value: text, valueStr: text, rawValue: '', type, isResulted: true,
});
const marksFinding = (lines, marks) => ({ class: 'result_text_format_marks', severity: 'info', message: `${lines} result line(s) hold format marks.`, details: { lines, marks } });
const CONTROL = {
  class: 'result_contains_control_chars', severity: 'warn', message: 'Observation "FXT09" value contains stray control bytes (1 byte(s)).',
  panel_code: 'FXP01', observation_code: 'FXT09', details: { value: 'Z\\x01Z', control_chars: [{ index: 1, code: '0x01' }] },
};
const SEX = { class: 'sex_code_invalid', severity: 'warn', message: 'Sex code "X" is not "M" / "F" / "U" / "I" / blank.', details: { sex_raw: 'X' } };

/** One side's observations, audit and payload for `kept` and `findings`. */
function marksSide(kept, findings) {
  const order = ['info', 'warn', 'error'];
  const worst = findings.length ? order[Math.max(...findings.map((x) => order.indexOf(x.severity)))] : null;
  return {
    observations: { all: kept, kept, superseded: [] },
    audit: { anomalies: findings, max_severity: worst, scanned_observations: kept.length },
    payload: { p: 'x', ...(findings.length ? { data_quality: { max_severity: worst, audited_at: NOW, anomalies: structuredClone(findings) } } : {}) },
  };
}
const MARKS_KEPT = [lineItem(0, 'FXT01', LINE_1), lineItem(1, 'FXT02', LINE_2), lineItem(2, 'FXT03', LINE_3)];
const MARKS_TESTS = [marksTest([['FXT01', 5], ['FXT02', 5], ['FXT03', 5]])];
const MARKS_TEXTS = [marksText(2, LINE_1), marksText(3, LINE_2), marksText(4, LINE_3)];
const MARKS_DICT = ['FXT01', 'FXT02', 'FXT03', 'FXC01'].map((code) => ({ code, context: 0 }));
const TWO_LINES = marksFinding(2, ['^B', '^S']);
const MARKS_TOOL = marksSide(MARKS_KEPT, [CONTROL, SEX]);
const MARKS_PLUGIN = marksSide(MARKS_KEPT, [CONTROL, TWO_LINES, SEX]);
const marksNotHeld = (n) => new RegExp(`format marks set aside and flagged not held: ${n} requests`);
const marksAllowed = (n) => new RegExp(`allowed format-marks: requests ${n}, `);

/** One request, its audit compared with the observations and the payload beside it, with the own allowed file. */
function marksRun(tool, plugin, { edit = () => {}, tests = MARKS_TESTS, texts = MARKS_TEXTS, dict = MARKS_DICT, allowed = ownAllowed } = {}) {
  const p = structuredClone(plugin);
  edit(p);
  const also = { observations: { ts: tool.observations, rs: p.observations }, payload: { ts: tool.payload, rs: p.payload } };
  const d = runOf([{ key: 'ZZFIX00001', ts: tool.audit, rs: p.audit, reg: regRecord([]), tests, texts, also }], { stage: 'audit' });
  if (dict) writeDict(d, dict);
  return compareWith(d, allowed);
}
/** The run passes, and in the audit and the payload the rule allows the request, its finding appears, and its probe holds. */
function marksPasses(r) {
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) {
    assert.match(stageBlock(r.stdout, stage), /allowed format-marks: requests 1,[^\n]*\n {2}findings that appear or go: 1 requests/, stage);
    assert.match(stageBlock(r.stdout, stage), marksNotHeld(0), stage);
  }
}
/** The run fails, and the rule allows nothing in `stage`. */
function marksFailsAt(r, stage) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(stageBlock(r.stdout, stage), /allowed format-marks: requests 0, fields 0/, stage);
}

test('format-marks: the finding comes after the result findings, with the count of lines and the marks', () => {
  // Two of three lines hold a mark: `^B` and `^S`. The finding stands between the control-byte
  // finding and the sex code finding, which moves down one place.
  marksPasses(marksRun(MARKS_TOOL, MARKS_PLUGIN));
  // With no finding before, the finding is the list, the worst severity is info, and the payload's
  // block comes with it, stamped with run.json's now.
  marksPasses(marksRun(marksSide(MARKS_KEPT, []), marksSide(MARKS_KEPT, [TWO_LINES])));
  // A patient finding only: the finding comes first.
  marksPasses(marksRun(marksSide(MARKS_KEPT, [SEX]), marksSide(MARKS_KEPT, [TWO_LINES, SEX])));
  // A graphic line (type 6) is a line too, and a line with three marks is one line.
  const graphic = [lineItem(0, 'FXT01', '^S^I^S x', { type: '\u0006' })];
  marksPasses(marksRun(marksSide(graphic, []), marksSide(graphic, [marksFinding(1, ['^I', '^S'])]),
    { tests: [marksTest([['FXT01', 6]])], texts: [marksText(2, '^S^I^S x')] }));
  // A text row holds the line up to its first `º`; a mark after it is not in the value.
  const cut = [lineItem(0, 'FXT01', 'Before ^B')];
  marksPasses(marksRun(marksSide(cut, []), marksSide(cut, [marksFinding(1, ['^B'])]), { tests: [marksTest([['FXT01', 5]])], texts: [marksText(2, 'Before ^Bºafter ^S')] }));
  // Without the allowed file the same request fails.
  const plain = marksRun(MARKS_TOOL, MARKS_PLUGIN, { allowed: null });
  assert.equal(plain.status, 1, plain.stdout);
});

test('format-marks: a wrong value fails the run', () => {
  const at = (k, change) => (p) => {
    for (const list of [p.audit.anomalies, p.payload.data_quality.anomalies]) change(list, k);
  };
  const wrong = [
    at(1, (l, k) => (l[k].details.lines = 3)),
    at(1, (l, k) => (l[k].details.marks = ['^B'])),
    at(1, (l, k) => (l[k].details.marks = ['^S', '^B'])),
    at(1, (l, k) => (l[k].details.marks = ['^B', '^I', '^S'])),
    at(1, (l, k) => (l[k].severity = 'warn')),
    at(1, (l, k) => (l[k].message = '2 result lines hold format marks.')),
    at(1, (l, k) => (l[k].class = 'result_format_marks')),
    at(1, (l, k) => (l[k].panel_code = 'FXP01')),
    at(1, (l, k) => (l[k].details.value = LINE_1)),
    // In the wrong place, twice, or not there.
    at(1, (l) => l.push(l.splice(1, 1)[0])),
    at(1, (l, k) => l.splice(k, 0, structuredClone(l[k]))),
    at(1, (l, k) => l.splice(k, 1)),
    // The finding after it changed.
    at(2, (l, k) => (l[k].details.sex_raw = 'Y')),
  ];
  for (const edit of wrong) {
    for (const stage of ['audit', 'payload']) {
      const only = (p) => {
        const keep = structuredClone(MARKS_PLUGIN);
        edit(p);
        // The edit goes to the stage under test only.
        p[stage === 'audit' ? 'payload' : 'audit'] = keep[stage === 'audit' ? 'payload' : 'audit'];
      };
      marksFailsAt(marksRun(MARKS_TOOL, MARKS_PLUGIN, { edit: only }), stage);
    }
  }
  // The worst severity and the payload's block, where the finding is the only one.
  const alone = { tool: marksSide(MARKS_KEPT, []), plugin: marksSide(MARKS_KEPT, [TWO_LINES]) };
  for (const [stage, edit] of [
    ['audit', (p) => (p.audit.max_severity = null)],
    ['audit', (p) => (p.audit.max_severity = 'warn')],
    ['payload', (p) => delete p.payload.data_quality],
    ['payload', (p) => (p.payload.data_quality.max_severity = 'warn')],
    ['payload', (p) => (p.payload.data_quality.audited_at = '2026-01-02T00:00:00.000Z')],
    ['payload', (p) => (p.payload.data_quality.anomalies = [])],
  ]) {
    marksFailsAt(marksRun(alone.tool, alone.plugin, { edit }), stage);
  }
});

test('format-marks: a gated request that did not move fails', () => {
  const r = marksRun(MARKS_TOOL, MARKS_TOOL);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) assert.match(stageBlock(r.stdout, stage), marksNotHeld(1), stage);
  // One stage that did not move is enough.
  for (const stage of ['audit', 'payload']) {
    const one = marksRun(MARKS_TOOL, MARKS_PLUGIN, { edit: (p) => (p[stage] = structuredClone(MARKS_TOOL[stage])) });
    assert.equal(one.status, 1, stage);
    assert.match(stageBlock(one.stdout, stage), marksNotHeld(1), stage);
  }
});

test('format-marks: a text that holds no mark, a coded result, or a dropped run is outside the finding', () => {
  // Each case: the request's own rows and kept lines. None gives a finding, so a finding fails and
  // no change passes.
  const coded = [lineItem(0, 'FXC01', '^BPositive', { type: '\u0004' })];
  const near = [lineItem(0, 'FXT01', 'Grade ^X two, 2^3, ^b')];
  const kept2 = [lineItem(0, 'FXT01', LINE_3, { index: 2 })];
  const cases = [
    { kept: coded, tests: [marksTest([['FXC01', 4]])], texts: [marksText(2, '^BPositive')] },
    { kept: near, tests: [marksTest([['FXT01', 5]])], texts: [marksText(2, 'Grade ^X two, 2^3, ^b')] },
    // Run 1's line holds a mark, but the plugin keeps run 2 only: in the gate, with no line.
    { kept: kept2, tests: [marksTest([['FXT01', 5]], 1), marksTest([['FXT01', 5]], 2)], texts: [marksText(2, LINE_1, 1), marksText(2, LINE_3, 2)] },
  ];
  for (const c of cases) {
    const same = marksRun(marksSide(c.kept, []), marksSide(c.kept, []), c);
    assert.equal(same.status, 0, same.stdout + same.stderr);
    assert.match(stageBlock(same.stdout, 'audit'), marksNotHeld(0));
    const flagged = marksRun(marksSide(c.kept, []), marksSide(c.kept, [marksFinding(1, ['^B'])]), c);
    assert.equal(flagged.status, 1, flagged.stdout);
    assert.match(stageBlock(flagged.stdout, 'audit'), marksAllowed(0));
  }
});

test('format-marks: a kept line that is not its row\'s value, or has no row, fails', () => {
  // The plugin's kept line is not what its text row gives.
  const other = marksSide([lineItem(0, 'FXT01', 'Smear ^Bnegative'), ...MARKS_KEPT.slice(1)], [CONTROL, TWO_LINES, SEX]);
  const tool = marksSide(other.observations.kept, [CONTROL, SEX]);
  const r = marksRun(tool, other);
  assert.equal(r.status, 1, r.stdout);
  assert.match(stageBlock(r.stdout, 'audit'), marksNotHeld(1));
  // A kept line no slot of the runs gives.
  const extra = [...MARKS_KEPT, lineItem(5, 'FXT05', 'Made up ^Bline')];
  const s = marksRun(marksSide(extra, [CONTROL, SEX]), marksSide(extra, [CONTROL, marksFinding(3, ['^B', '^S']), SEX]));
  assert.equal(s.status, 1, s.stdout);
  assert.match(stageBlock(s.stdout, 'audit'), marksNotHeld(1));
});

test('format-marks: beside the plugin\'s dates finding, which comes after it, each rule decides its own finding', () => {
  // The tool has one result finding. The plugin adds the marks finding after it and its own dates
  // finding last (`dates-out-of-order`, worked out from OUT_REQ and OUT_PAY). The list's length
  // moves by two: the marks rule asks the dates rule about it on the list rebuilt with the marks.
  const dates = datesFinding(OUT_PAIRS);
  const side = (findings) => {
    const s = marksSide(MARKS_KEPT, findings);
    return { ...s, payload: { ...OUT_PAY, ...(s.payload.data_quality ? { data_quality: s.payload.data_quality } : {}) } };
  };
  const tool = side([CONTROL]);
  const run = (plugin) => {
    const also = { observations: { ts: tool.observations, rs: plugin.observations }, payload: { ts: tool.payload, rs: plugin.payload } };
    const d = runOf([{ key: 'ZZFIX00001', ts: tool.audit, rs: plugin.audit, req: OUT_REQ, reg: regRecord([]), tests: MARKS_TESTS, texts: MARKS_TEXTS, also }], { stage: 'audit' });
    writeDict(d, MARKS_DICT);
    return compareWith(d, ownAllowed);
  };
  const r = run(side([CONTROL, TWO_LINES, dates]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) {
    const block = stageBlock(r.stdout, stage);
    assert.match(block, marksAllowed(1), stage);
    assert.match(block, /allowed dates-out-of-order: requests 1,/, stage);
    assert.match(block, marksNotHeld(0), stage);
    assert.match(block, /dates_out_of_order missing: 0 requests/, stage);
  }
  // The two in the other order, or the marks finding missing, fail.
  for (const findings of [[CONTROL, dates, TWO_LINES], [CONTROL, dates]]) {
    const bad = run(side(findings));
    assert.equal(bad.status, 1, bad.stdout);
  }
});

/**
 * One request in the gate of `format-marks` (MARKS_TESTS, two marked lines) and of another rule,
 * its audit compared with the observations and the payload beside it. `rows` adds that rule's
 * raw rows and request stage. `edit` changes the plugin's side.
 */
function marksBesideRun(tool, plugin, rows, edit = () => {}, { explain = false } = {}) {
  const p = structuredClone(plugin);
  edit(p);
  const also = { observations: { ts: tool.observations, rs: p.observations }, payload: { ts: tool.payload, rs: p.payload } };
  const d = runOf([{ key: 'ZZFIX00001', ts: tool.audit, rs: p.audit, tests: MARKS_TESTS, texts: MARKS_TEXTS, also, ...rows }], { stage: 'audit' });
  writeDict(d, MARKS_DICT);
  return explain ? explained(d) : compareWith(d, ownAllowed);
}
/** `edit` applied to the finding list `change` names, in the audit or the payload only. */
const inStage = (stage, plugin, change) => (p) => {
  change(stage === 'audit' ? p.audit.anomalies : p.payload.data_quality.anomalies);
  const other = stage === 'audit' ? 'payload' : 'audit';
  p[other] = structuredClone(plugin[other]);
};

test('format-marks: beside the plugin\'s birth dates finding, each rule sees the other\'s rebuild', () => {
  // UNSETTLED birth rows (1 January 2017, 1 June 2018) and 300 stored days, which confirm neither:
  // the plugin's date of birth is the earliest and its list ends with `birth_dates_disagree`
  // (birth-date-by-age), after the marks finding. Worked out by hand, as in the tests of each rule.
  // The marks rebuild touches no place of the birth dates finding, and the birth dates rule saw
  // the marks finding as a difference: so the request failed before (rr-red-marks-births.txt).
  const births = disagree(['2017-01-01', '2018-06-01'], 300);
  const rows = { reg: BIRTHS_REG, births: UNSETTLED, req: asked('01/01/2017', null, '03/04/2019 07:05') };
  const cases = [
    // A result finding before both, the worst severity warn on both sides.
    [marksSide(MARKS_KEPT, [CONTROL]), marksSide(MARKS_KEPT, [CONTROL, TWO_LINES, births])],
    // No finding before: the worst severity goes from none to warn (the marks finding alone gives
    // info), and the payload's block comes with the two.
    [marksSide(MARKS_KEPT, []), marksSide(MARKS_KEPT, [TWO_LINES, births])],
    // A patient finding the marks finding comes before, and the birth dates finding after.
    [marksSide(MARKS_KEPT, [CONTROL, SEX]), marksSide(MARKS_KEPT, [CONTROL, TWO_LINES, SEX, births])],
  ];
  for (const [tool, plugin] of cases) {
    const r = marksBesideRun(tool, plugin, rows);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const stage of ['audit', 'payload']) {
      const block = stageBlock(r.stdout, stage);
      assert.match(block, marksAllowed(1), stage);
      assert.match(block, /allowed birth-date-by-age: requests 1,/, stage);
      assert.match(block, marksNotHeld(0), stage);
      assert.match(block, birthsNotHeld(0), stage);
      assert.match(block, /fields different: 0\n/, stage);
    }
  }
  // A wrong count of lines, a wrong birth dates detail, or the marks finding missing: the run fails
  // in that stage, each in the audit and in the payload apart.
  const [tool, plugin] = cases[1];
  for (const [what, change, probe] of [
    ['lines', (l) => (l[0].details.lines = 3), marksNotHeld],
    ['age_days', (l) => (l[1].details.age_days = 301), birthsNotHeld],
    ['dates', (l) => (l[1].details.dates = ['2017-01-01', '2018-06-02']), birthsNotHeld],
    ['marks missing', (l) => l.splice(0, 1), marksNotHeld],
  ]) {
    for (const stage of ['audit', 'payload']) {
      const bad = marksBesideRun(tool, plugin, rows, inStage(stage, plugin, change));
      assert.equal(bad.status, 1, `${what} ${stage} ${bad.stdout}`);
      assert.match(stageBlock(bad.stdout, stage), probe(1), `${what} ${stage}`);
    }
  }
  // --explain on a failing case names the rules and holds no value: no line, mark, date or day count.
  const out = marksBesideRun(tool, plugin, rows, inStage('audit', plugin, (l) => (l[1].details.age_days = 301)), { explain: true });
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  assert.doesNotMatch(out.text, /Smear|Diagnosis|\^B|\^S|2017|2018|301/);
  assert.ok(out.rows.some((l) => l.stage === 'audit' && l.rule === 'birth-date-by-age'), out.text);
});

test('format-marks: beside the plugin\'s dates finding, a wrong value in either finding or the marks finding missing fails', () => {
  // OUT_REQ and OUT_PAY give the plugin's own `dates_out_of_order` finding (dates-out-of-order),
  // last. The tool has no finding: the worst severity goes from none to warn and the payload's
  // block comes with the two.
  const dates = datesFinding(OUT_PAIRS);
  const side = (findings) => {
    const s = marksSide(MARKS_KEPT, findings);
    return { ...s, payload: { ...OUT_PAY, ...(s.payload.data_quality ? { data_quality: s.payload.data_quality } : {}) } };
  };
  const tool = side([]);
  const plugin = side([TWO_LINES, dates]);
  const rows = { req: OUT_REQ, reg: regRecord([]) };
  const r = marksBesideRun(tool, plugin, rows);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) {
    const block = stageBlock(r.stdout, stage);
    assert.match(block, marksAllowed(1), stage);
    assert.match(block, /allowed dates-out-of-order: requests 1,/, stage);
    assert.match(block, marksNotHeld(0), stage);
    assert.match(block, /dates_out_of_order missing: 0 requests/, stage);
    assert.match(block, /fields different: 0\n/, stage);
  }
  // A wrong count of lines, or the marks finding missing: the marks probe fails. A wrong pair value:
  // no rule allows it, and the request is different in that stage.
  for (const [what, change, says] of [
    ['lines', (l) => (l[0].details.lines = 3), marksNotHeld(1)],
    ['a pair value', (l) => (l[1].details.pairs[0].later_value = '03/05/2019 08:16'), /requests identical: 0\n[\s\S]*allowed dates-out-of-order: requests 0, fields 0[\s\S]*fields different: [1-9]/],
    ['marks missing', (l) => l.splice(0, 1), marksNotHeld(1)],
  ]) {
    for (const stage of ['audit', 'payload']) {
      const bad = marksBesideRun(tool, plugin, rows, inStage(stage, plugin, change));
      assert.equal(bad.status, 1, `${what} ${stage} ${bad.stdout}`);
      assert.match(stageBlock(bad.stdout, stage), says, `${what} ${stage}`);
    }
  }
});

test('format-marks: beside a date of birth finding that appears or goes after it, the worst severity needs both rules', () => {
  // A date of birth finding comes or goes after the marks finding, and the worst severity moves
  // with it (warn to error, or error to warn). The marks rule alone sees a list two longer or
  // shorter than its own rebuild, and the date rule alone sees the marks finding: each rule must
  // see the other's change. All values are made up and worked out by hand as in the tests of
  // `date-with-no-time` (I3 A1) and `no-age-no-birth-date` (I3 F).
  const appears = afterSpecimen('03/10/2019', '03/04/2019');
  const goes = afterSpecimen('03/04/2019', '03/04/2019 07:05');
  const shapes = [
    {
      rule: 'date-with-no-time',
      // A collected date with no time, a stored age and a birth row 10 March 2019: the finding
      // appears after the marks finding, and the worst severity goes from warn to error.
      rows: { reg: regRecord([[159, MARCH_4], ...AGE_30]), births: [{ DOBDATE: '2019-03-10T00:00:00.000' }], req: asked('03/10/2019', null, '03/04/2019') },
      tool: marksSide(MARKS_KEPT, [CONTROL]),
      plugin: marksSide(MARKS_KEPT, [CONTROL, TWO_LINES, appears]),
      finding: appears,
    },
    {
      rule: 'no-age-no-birth-date',
      // A timed collected date and no stored age: the tool took the collected date as the date of
      // birth and the plugin does not, so the finding goes after the marks finding, and the worst
      // severity goes from error to warn.
      rows: { reg: NO_AGE, req: asked(null, null, '03/04/2019 07:05') },
      tool: marksSide(MARKS_KEPT, [CONTROL, goes]),
      plugin: marksSide(MARKS_KEPT, [CONTROL, TWO_LINES]),
      finding: goes,
    },
  ];
  for (const { rule, rows, tool, plugin, finding } of shapes) {
    const r = marksBesideRun(tool, plugin, rows);
    assert.equal(r.status, 0, `${rule} ${r.stdout}${r.stderr}`);
    for (const stage of ['audit', 'payload']) {
      const block = stageBlock(r.stdout, stage);
      assert.match(block, marksAllowed(1), `${rule} ${stage}`);
      assert.match(block, new RegExp(`allowed ${rule}: requests 1,`), `${rule} ${stage}`);
      assert.match(block, marksNotHeld(0), `${rule} ${stage}`);
      assert.match(block, /fields different: 0\n/, `${rule} ${stage}`);
    }
    // A wrong count of lines, a wrong date in the date of birth finding (where the plugin has it),
    // or the marks finding missing: the run fails, in the audit and in the payload apart.
    const at = plugin.audit.anomalies.indexOf(finding);
    const wrong = [
      ['lines', (l) => (l[1].details.lines = 3), marksNotHeld],
      ['marks missing', (l) => l.splice(1, 1), marksNotHeld],
    ];
    if (at >= 0) wrong.push(['a date', (l) => (l[at].details.dob_raw = '03/11/2019'), null]);
    for (const [what, change, probe] of wrong) {
      for (const stage of ['audit', 'payload']) {
        const bad = marksBesideRun(tool, plugin, rows, inStage(stage, plugin, change));
        assert.equal(bad.status, 1, `${rule} ${what} ${stage} ${bad.stdout}`);
        if (probe) assert.match(stageBlock(bad.stdout, stage), probe(1), `${rule} ${what} ${stage}`);
      }
    }
  }
  // Where the tool's finding is not the one the date rule works out, it fails: the date of birth
  // of the tool's finding is not the collected date.
  const odd = afterSpecimen('03/04/2018', '03/04/2019 07:05');
  const bad = marksBesideRun(marksSide(MARKS_KEPT, [CONTROL, odd]), marksSide(MARKS_KEPT, [CONTROL, TWO_LINES]), shapes[1].rows);
  assert.equal(bad.status, 1, bad.stdout);
});

test('format-marks: beside runs-per-order on one request, the runs rule asks this one about the finding', () => {
  // TWICE (FXP01 ordered twice, runs 1 and 2) and one more run, FXP02 run 1, not ordered, whose
  // text line FXT01 holds two marks. The tool's audit has the dropped-run finding; the plugin's
  // has none of those and the marks finding. The runs rule rebuilds the list and asks this rule
  // about the finding on its rebuilt list; this rule's probe holds the finding itself.
  const line = { ...lineItem(0, 'FXT01', LINE_1), panelCode: 'FXP02' };
  const withLine = (side, findings) => {
    const out = structuredClone(side);
    out.observations.all.push(line);
    out.observations.kept.push(line);
    out.audit.scanned_observations = out.observations.kept.length;
    out.audit.anomalies = findings;
    out.audit.max_severity = findings.length ? 'info' : null;
    if (findings.length) out.payload.data_quality = { max_severity: 'info', audited_at: NOW, anomalies: structuredClone(findings) };
    else delete out.payload.data_quality;
    return out;
  };
  const c = {
    tool: withLine(TWICE.tool, TWICE.tool.audit.anomalies),
    plugin: withLine(TWICE.plugin, [marksFinding(1, ['^B', '^S'])]),
    tests: [...testRows([1, 2]), { ...marksTest([['FXT01', 5]]), TESTCODE: 'FXP02' }],
    dict: { params: ['FXN01', 'FXT01'].map((code) => ({ code, context: 0 })), comments: [] },
  };
  const texts = [{ ...marksText(2, LINE_1), TESTCODE: 'FXP02' }];
  const run = (edit) => {
    const plugin = structuredClone(c.plugin);
    edit(plugin);
    const also = Object.fromEntries(RUNS_STAGES.slice(1).map((st) => [st, { ts: c.tool[st], rs: plugin[st] }]));
    const d = runWithDict([{ key: 'ZZFIX00001', ts: c.tool.observations, rs: plugin.observations, reg: ordersReg(2), tests: c.tests, texts, also }], { stage: 'observations' });
    writeDict(d, c.dict.params, c.dict.comments);
    return compareWith(d, ownAllowed);
  };
  const r = run(() => {});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) {
    assert.match(stageBlock(r.stdout, stage), runsNotHeld(0), stage);
    assert.match(stageBlock(r.stdout, stage), marksNotHeld(0), stage);
    assert.match(stageBlock(r.stdout, stage), /allowed runs-per-order: requests 1,/, stage);
  }
  // The finding with a wrong value: the runs rule asks this one, which refuses, so both fail in
  // that stage. The finding missing: the runs rule's own rebuild holds (it has no finding to miss),
  // and this rule's probe fails the run.
  for (const [stage, edit, runs] of [
    ['audit', (p) => (p.audit.anomalies[0].details.lines = 2), 1],
    ['payload', (p) => (p.payload.data_quality.anomalies[0].details.marks = ['^B']), 1],
    ['audit', (p) => { p.audit.anomalies = []; p.audit.max_severity = null; }, 0],
  ]) {
    const bad = run(edit);
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageBlock(bad.stdout, stage), runsNotHeld(runs), stage);
    assert.match(stageBlock(bad.stdout, stage), marksNotHeld(1), stage);
  }
});

// One request in both gates: FXP01 run 1 holds FXPLT at 250 (its bytes spell the comment code
// `zC`, so the tool read 4.747e27 and raised the unrealistic-number finding) and a text line FXT01
// in frame 3. The plugin drops the tool's finding and adds the marks finding, which lands at the
// index the dropped one held. Each rule's rebuild alone touches only its own finding; the marks
// rule starts from the number rule's rebuild, so a path only the marks finding has is touched.
const bothSlots = (raw, text) => {
  const body = Buffer.alloc(25);
  body.write('FXPLT', 0, 'latin1');
  body[5] = 1;
  body[6] = 1;
  raw.forEach((v, i) => (body[7 + i] = v));
  body.write('FXT01', 12, 'latin1');
  body[17] = 5;
  body[18] = 1;
  return {
    tests: [{ TESTCODE: 'FXP01', TESTINDEX: 1, DATESTAMP: RUN_DAYS[0].slice(0, -1), TESTDATA_STATUS: Buffer.concat([Buffer.alloc(80), body]).toString('base64') }],
    texts: [marksText(3, text)], line: lineItem(1, 'FXT01', text),
  };
};
/** One side of `rows`: the number side of `value`, the text line beside it, `findings`, worst `worst`. */
const bothSide = (rows, value, text, findings, worst, rawValue) => {
  const s = numberSide(value, text, { findings });
  if (rawValue) {
    for (const l of ['all', 'kept']) s.observations[l][0].rawValue = rawValue;
    s.request.TestResults[0].ORDER.ORDERS[0].RawValue = rawValue;
    s.payload.lab_results[0].raw_result.raw_value = rawValue;
  }
  s.observations.all.push(rows.line);
  s.observations.kept.push(rows.line);
  s.audit.max_severity = worst;
  s.audit.scanned_observations = 2;
  if (s.payload.data_quality) s.payload.data_quality.max_severity = worst;
  return s;
};
function bothRun(rows, tool, plugin, edit = () => {}) {
  const p = structuredClone(plugin);
  edit(p);
  const also = Object.fromEntries(NUMBER_STAGES.slice(1).map((s) => [s, { ts: tool[s], rs: p[s] }]));
  const d = runOf([{ key: 'ZZFIX00001', ts: tool.request, rs: p.request, reg: regRecord([]), tests: rows.tests, texts: rows.texts, also }], { stage: 'request' });
  writeDict(d, [{ code: 'FXPLT', context: 2, description: 'Made up platelets', units: 'zz/L' }, { code: 'FXT01', context: 0 }], [[2, 'zC', 'Clumped']]);
  return compareWith(d, ownAllowed);
}
const ZC = [0x00, 0x00, 0x7a, 0x43, 0x00];
const ONE_LINE = marksFinding(1, ['^B', '^S']);

test('format-marks: beside number-not-comment on one request, each rule sees the other\'s rebuild', () => {
  // Each alone passes: the number with a plain line, the marks beside a number the tool read right
  // (50, bytes 00 00 48 42, spelling `HB`, a code the dictionary has no comment for).
  const plain = bothSlots(ZC, LINE_3);
  numberPasses(bothRun(plain, bothSide(plain, PLT_OLD, PLT_OLD_TEXT, [TOOL_UNSET], 'warn'), bothSide(plain, PLT_NEW, '250', [], null)));
  const fifty = bothSlots([0x00, 0x00, 0x48, 0x42, 0x00], LINE_1);
  const alone = bothRun(fifty, bothSide(fifty, 50, '50', [], null, 'HB'), bothSide(fifty, 50, '50', [ONE_LINE], 'info', 'HB'));
  assert.equal(alone.status, 0, alone.stdout + alone.stderr);
  // Both: the tool's finding goes and the marks finding comes, at the same index.
  const both = bothSlots(ZC, LINE_1);
  const tool = bothSide(both, PLT_OLD, PLT_OLD_TEXT, [TOOL_UNSET], 'warn');
  const plugin = bothSide(both, PLT_NEW, '250', [ONE_LINE], 'info');
  const r = bothRun(both, tool, plugin);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) {
    const block = stageBlock(r.stdout, stage);
    assert.match(block, /allowed number-not-comment: requests 1,/, stage);
    assert.match(block, marksAllowed(1), stage);
    assert.match(block, numberNotHeld(0), stage);
    assert.match(block, marksNotHeld(0), stage);
  }
  numberPasses(r);
  // Beside a finding both sides keep, before them.
  const kept = bothRun(both, bothSide(both, PLT_OLD, PLT_OLD_TEXT, [OTHER_FINDING, TOOL_UNSET], 'error'), bothSide(both, PLT_NEW, '250', [OTHER_FINDING, ONE_LINE], 'error'));
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  // A wrong count of lines, wrong marks, or the tool's finding kept: the run fails in that stage.
  const at = (change) => (p) => {
    for (const list of [p.audit.anomalies, p.payload.data_quality.anomalies]) change(list);
  };
  for (const [what, edit] of [
    ['lines', at((l) => (l[0].details.lines = 2))],
    ['marks', at((l) => (l[0].details.marks = ['^B']))],
    ['kept unrealistic', at((l) => l.unshift(structuredClone(TOOL_UNSET)))],
  ]) {
    for (const stage of ['audit', 'payload']) {
      const only = (p) => {
        const keep = structuredClone(plugin);
        edit(p);
        p[stage === 'audit' ? 'payload' : 'audit'] = keep[stage === 'audit' ? 'payload' : 'audit'];
      };
      const bad = bothRun(both, tool, plugin, only);
      assert.equal(bad.status, 1, `${what} ${stage} ${bad.stdout}`);
      assert.match(stageBlock(bad.stdout, stage), /not held: 1 requests/, `${what} ${stage}`);
    }
  }
  // The number not moved where the marks are: the number rule's probe fails.
  const still = bothRun(both, tool, bothSide(both, PLT_OLD, PLT_OLD_TEXT, [TOOL_UNSET, ONE_LINE], 'warn'));
  assert.equal(still.status, 1, still.stdout);
  for (const stage of ['audit', 'payload']) assert.match(stageBlock(still.stdout, stage), numberNotHeld(1), stage);
});

test('format-marks: on a request in the runs gate and the number gate too, the runs rule asks both about its rebuild', () => {
  // TWICE with FXPLT at 250 in each run (`numberRunsRun`), and FXP02 run 1, not ordered, whose text
  // line FXT01 holds two marks. The tool's list is the dropped-run finding and the unrealistic
  // number of run 2; the plugin's is the marks finding alone. The runs rule rebuilds the list and
  // asks the other rules about each leaf that differs: a leaf only the marks finding has is
  // touched by the marks rebuild only once it starts from the number rule's.
  const line = { ...lineItem(0, 'FXT01', LINE_1), panelCode: 'FXP02' };
  const withLine = (side, findings) => {
    const out = structuredClone(side);
    out.observations.all.push(line);
    out.observations.kept.push(line);
    out.audit.scanned_observations = out.observations.kept.length;
    if (findings) Object.assign(out, withFindings({ ...out, audit: { ...out.audit, anomalies: [] } }, findings));
    return out;
  };
  const c = TWICE;
  const withResult = c.tool.observations.all.map((o) => o.panelIndex);
  const toolSide = withLine({ ...numbered(c.tool, true), request: numberRunsRequest(withResult, PLT_OLD) });
  const run = (edit) => {
    const plugin = withLine({ ...numbered(c.plugin, false), request: numberRunsRequest(withResult, PLT_NEW) }, [ONE_LINE]);
    edit(plugin);
    const also = Object.fromEntries(['request', ...RUNS_STAGES.slice(1)].map((s) => [s, { ts: toolSide[s], rs: plugin[s] }]));
    const header = Buffer.from(runHeader(), 'base64');
    const tests = [...[1, 2].map((index) => (withResult.includes(index) ? numberTest({ index, header }) : testRows([index])[0])), { ...marksTest([['FXT01', 5]]), TESTCODE: 'FXP02' }];
    const texts = [{ ...marksText(2, LINE_1), TESTCODE: 'FXP02' }];
    const d = runOf([{ key: 'ZZFIX00001', ts: toolSide.observations, rs: plugin.observations, reg: ordersReg(2), tests, texts, also }], { stage: 'observations' });
    writeDict(d, [{ code: 'FXPLT', context: 2, description: 'Made up platelets', units: 'zz/L' }, { code: 'FXT01', context: 0 }], [[2, 'zC', 'Clumped']]);
    return compareWith(d, ownAllowed);
  };
  const r = run(() => {});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['audit', 'payload']) {
    const block = stageBlock(r.stdout, stage);
    assert.match(block, runsNotHeld(0), stage);
    assert.match(block, numberNotHeld(0), stage);
    assert.match(block, marksNotHeld(0), stage);
    assert.match(block, /allowed runs-per-order: requests 1,/, stage);
  }
  // A wrong count of lines or wrong marks: the runs rule asks the marks rule, which refuses. The
  // tool's finding of the number kept: the number rule's probe fails.
  for (const [stage, edit, probe] of [
    ['audit', (p) => (p.audit.anomalies[0].details.lines = 2), marksNotHeld],
    ['payload', (p) => (p.payload.data_quality.anomalies[0].details.marks = ['^B']), marksNotHeld],
    ['audit', (p) => Object.assign(p, withFindings({ ...p, audit: { ...p.audit, anomalies: [] } }, [{ ...TOOL_UNSET, panel_code: 'FXP01' }, ONE_LINE])), numberNotHeld],
  ]) {
    const bad = run(edit);
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageBlock(bad.stdout, stage), runsNotHeld(1), stage);
    assert.match(stageBlock(bad.stdout, stage), probe(1), stage);
  }
});

test('format-marks: an allowed file naming the rule with no dict.json is an error', () => {
  const r = marksRun(MARKS_TOOL, MARKS_PLUGIN, { dict: null, allowed: allowedFile(MARKS_ALLOWED) });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /names format-marks, and .*dict\.json cannot be read/);
});

// The check. One panel and parameter, FXP01/FXT01, text lines of type 5 and v1 rows with only a
// reported text; the numeric and coded fields are empty on both sides and left out.

const textKept = (j, text, type = '\u0005') => ({
  panelCode: 'FXP01', panelIndex: 1, datestamp: null, orderIndex: j, paramCode: 'FXT01', paramDesc: null,
  value: text, valueStr: text, rawValue: '', type, isResulted: true,
});
const textV1 = (obx, text) => ({
  panelCode: 'FXP01', obrSetId: 1, obxSetId: obx, obxSubId: 1, paramCode: 'FXT01', paramDesc: null, rptResult: text,
  codedValue: null, resultType: null, abnormalFlag: null, rptRange: null, siValue: null, siUnits: null,
});
/** A line paired with a v1 row: `result` and the line's own field have `status` and `reason`. */
function textPaired(i, o, r, status, reason) {
  const field = (name) => ({ field: name, status, disa: o.valueStr, openldr_v1: r.rptResult, ...(reason ? { reason } : {}) });
  const own = o.type === '\u0005' ? 'text_value' : 'coded_value';
  const rows = [field('result'), { field: 'observation_desc', status: 'match', disa: 'FXT01', openldr_v1: 'FXT01' }];
  if (own === 'text_value') rows.push(field(own));
  else rows.push({ field: own, status: 'only_disa', disa: o.valueStr, openldr_v1: null });
  const rowStatus = rows.some((x) => x.status === 'mismatch') ? 'mismatch' : rows.some((x) => x.status === 'only_disa') ? 'only_disa' : 'match';
  return {
    panel_code: 'FXP01', param_code: 'FXT01', occurrence: i, status: rowStatus, disa: { ...disaOf(o), type_name: own === 'text_value' ? 'Text' : 'Short Text' },
    openldr_v1: openldrOf(r), fields: rows,
  };
}
const MARKS_ASIDE = 'equal once format marks are set aside';
const S1 = textKept(0, 'Smear ^Bnegative');
const S2 = textKept(1, 'Smear positive');
// A mark inside a line: the tool failed it; the plugin's stored text fails too, then matches with
// the mark set aside, and says so.
const SMEAR = {
  kept: [S1], v1: [textV1(1, 'Smear negative')],
  tool: () => [textPaired(0, S1, textV1(1, 'Smear negative'), 'mismatch', PAIRS_DIFFERS)],
  plugin: () => [textPaired(0, S1, textV1(1, 'Smear negative'), 'match', MARKS_ASIDE)],
};
// The first pairing reads the stored text, as the tool's does: the first line takes v1's first
// row, and neither pair matches even with the mark set aside. So the plugin pairs the group again
// with the marks set aside in the match test (`pairs-marks-aside`, A23): the first line meets
// `Smear negative`, the second `Smear positive`, both match, and the plugin takes it. Before A23
// the plugin was the tool here.
const SWAP = {
  kept: [S1, S2], v1: [textV1(1, 'Smear positive'), textV1(2, 'Smear negative')],
  tool: () => [textPaired(0, S1, textV1(1, 'Smear positive'), 'mismatch', PAIRS_DIFFERS), textPaired(1, S2, textV1(2, 'Smear negative'), 'mismatch', PAIRS_DIFFERS)],
  plugin: () => SWAP.swapped(),
  swapped: () => [textPaired(0, S1, textV1(2, 'Smear negative'), 'match', MARKS_ASIDE), textPaired(1, S2, textV1(1, 'Smear positive'), 'match')],
};
// The same marked line where v1's second row is other words: with the marks set aside the first
// line still matches no v1 row and takes the first, so no pairing makes every v1 row a match and
// the tool's pairing stands. `swapped` may not happen.
const STUCK = {
  kept: [S1, S2], v1: [textV1(1, 'Smear positive'), textV1(2, 'Other words')],
  tool: () => [textPaired(0, S1, textV1(1, 'Smear positive'), 'mismatch', PAIRS_DIFFERS), textPaired(1, S2, textV1(2, 'Other words'), 'mismatch', PAIRS_DIFFERS)],
  plugin: () => STUCK.tool(),
  swapped: () => [textPaired(0, S1, textV1(2, 'Other words'), 'mismatch', PAIRS_DIFFERS), textPaired(1, S2, textV1(1, 'Smear positive'), 'match')],
};
// A mark that opens a line: the stored text matches, so the plugin is the tool, reason and all.
const LEADING = {
  kept: [textKept(0, '^BDiagnosis')], v1: [textV1(1, 'Diagnosis')],
  tool: () => [textPaired(0, textKept(0, '^BDiagnosis'), textV1(1, 'Diagnosis'), 'match', 'substring match')],
  plugin: () => LEADING.tool(),
};
// The review's shape: a marked line inside an earlier v1 line. The tool pairs it with the later
// row and passes; so does the plugin.
const R1 = textKept(0, '^BCells');
const R2 = textKept(1, 'Seen in smear');
const INSIDE = {
  kept: [R1, R2], v1: [textV1(1, 'Cells seen in smear'), textV1(2, 'Cells')],
  tool: () => [textPaired(0, R1, textV1(2, 'Cells'), 'match', 'substring match'), textPaired(1, R2, textV1(1, 'Cells seen in smear'), 'match', 'substring match')],
  plugin: () => INSIDE.tool(),
};
const textCheck = (c, rows) => pairsCheck(c.v1, rows);
const asText = (c) => ({ ...c, tool: () => c.tool(), plugin: () => c.plugin() });

test('format-marks: the check alone and the whole plugin set the marks aside in a text line', () => {
  const d = pairsRun([
    { key: 'ZZFIX00001', c: asText(SMEAR) }, { key: 'ZZFIX00002', c: asText(SWAP) },
    { key: 'ZZFIX00003', c: asText(LEADING) }, { key: 'ZZFIX00004', c: asText(INSIDE) },
  ]);
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const alone = stageOnly(r.stdout, 'check_alone');
  // SMEAR and SWAP move; the other two are the tool's. SWAP's pairing is `pairs-marks-aside`'s, and
  // its marked line's fields this rule's.
  assert.match(alone, /requests identical: 2\n/);
  assert.match(alone, marksAllowed(2));
  assert.match(alone, marksNotHeld(0));
  assert.match(alone, /allowed pairs-marks-aside: requests 1, /);
  const whole = stageOnly(r.stdout, 'check');
  assert.match(whole, marksNotHeld(0));
  assert.match(whole, /verdict passed in both: 2\nverdict failed in both: 0\nverdict passed in the tool, failed in the plugin: 0\nverdict failed in the tool, passed in the plugin: 2\n/);
  assert.doesNotMatch(r.stdout, /layer 3 fails/);
  // Without the allowed file the check alone may not differ from the tool.
  const plain = compareWith(d, null);
  assert.equal(plain.status, 1, plain.stdout);
});

test('format-marks: a check in the gate that has not moved, or that moved the pairing, fails the run', () => {
  // A pairing no attempt gives, in either block: the moved rows are refused and the probe fails.
  for (const where of ['check_alone', 'check']) {
    const swapped = textCheck(STUCK, STUCK.swapped());
    const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: STUCK, ...(where === 'check' ? { rs: swapped } : { alone: swapped }) }]), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, where), marksNotHeld(1), where);
    if (where === 'check_alone') assert.match(stageOnly(r.stdout, where), marksAllowed(0));
  }
  for (const c of [SMEAR, SWAP]) {
    for (const [where, other] of [['check_alone', 'check'], ['check', 'check_alone']]) {
      const old = textCheck(c, c.tool());
      const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c, ...(where === 'check' ? { rs: old } : { alone: old }) }]), ownAllowed);
      assert.equal(r.status, 1, r.stdout);
      assert.match(stageOnly(r.stdout, where), marksNotHeld(1), where);
      assert.match(stageOnly(r.stdout, other), marksNotHeld(0), other);
    }
  }
});

/** A line with no v1 row, with `reason` (the earlier-run reason) or none. */
function textLone(i, o, reason) {
  const field = (name, disa) => ({ field: name, status: 'only_disa', disa, openldr_v1: null, ...(reason ? { reason } : {}) });
  return {
    panel_code: 'FXP01', param_code: 'FXT01', occurrence: i, ...(reason ? { reason } : {}), status: 'only_disa', disa: { ...disaOf(o), type_name: 'Text' },
    openldr_v1: null, fields: [field('result', o.valueStr), field('observation_desc', 'FXT01'), field('text_value', o.valueStr)],
  };
}

test('format-marks: a bucket the pairing of the latest runs also gates pairs and compares with the marks set aside', () => {
  // Two runs of a line, v1 holds the latest only, whose mark the plugin sets aside. The tool paired
  // v1's row with the first run and failed, even with the mark set aside, so the plugin tries the
  // latest-rows pairing (ruling P15): the first run stands alone as earlier and the second matches
  // only once its mark is set aside. So the port of `pairs-latest-runs` must try the marks aside
  // too in deciding the pairing, or it keeps the tool's pairing and its probe fails here.
  const r1 = { ...textKept(0, 'Other words'), panelIndex: 1 };
  const r2 = { ...textKept(0, 'Smear ^Bnegative'), panelIndex: 2 };
  const v = textV1(1, 'Smear negative');
  const BOTH = {
    kept: [r1, r2], v1: [v],
    tool: () => [textPaired(0, r1, v, 'mismatch', PAIRS_DIFFERS), textLone(1, r2)],
    plugin: () => [textLone(0, r1, PAIRS_EARLIER), textPaired(1, r2, v, 'match', MARKS_ASIDE)],
  };
  const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: BOTH }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), pairsNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), marksNotHeld(0), stage);
  }
  assert.match(stageOnly(r.stdout, 'check_alone'), /allowed pairs-latest-runs: requests 1, /);
  // The latest run compared with its mark, as the tool compared: both probes fail.
  const kept = textCheck(BOTH, [textLone(0, r1, PAIRS_EARLIER), textPaired(1, r2, v, 'mismatch', PAIRS_DIFFERS)]);
  const bad = compareWith(pairsRun([{ key: 'ZZFIX00001', c: BOTH, alone: kept }]), ownAllowed);
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(stageOnly(bad.stdout, 'check_alone'), pairsNotHeld(1));
  assert.match(stageOnly(bad.stdout, 'check_alone'), marksNotHeld(1));
});

/** A copy of `check` with a wrong value at one place the generic `path` names, in its first row. */
function marksWrongAt(check, path) {
  const c = structuredClone(check);
  const row = c.results.observations[0];
  const wrong = (v) => (v === null || v === undefined ? 'ZZ wrong' : typeof v === 'number' ? v + 7 : `${v} ZZ`);
  const m = path.match(/^\.results\.observations\[\]\.(.*)$/);
  if (path === '.passed') c.passed = !c.passed;
  else if (path.startsWith('.results.summary.')) c.results.summary[path.split('.').at(-1)] += 1;
  else if (m[1] === 'status') row.status = 'mismatch';
  else if (m[1].startsWith('fields[].')) row.fields[0][m[1].split('.')[1]] = wrong(row.fields[0][m[1].split('.')[1]]);
  else throw new Error(`no wrong value for ${path}`);
  return c;
}

test('format-marks: a wrong value at each allowed path of a check fails the run, in both check blocks', () => {
  for (const stage of ['check_alone', 'check']) {
    const { paths } = MARKS_ALLOWED.find((e) => e.stage === stage);
    const good = textCheck(SMEAR, SMEAR.plugin());
    const requests = paths.map((p, i) => {
      const bad = marksWrongAt(good, p);
      assert.notDeepEqual(bad, good, p);
      return { key: `ZZFIX${String(i + 1).padStart(5, '0')}`, c: SMEAR, ...(stage === 'check' ? { rs: bad } : { alone: bad }) };
    });
    const r = compareWith(pairsRun(requests), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, stage), marksNotHeld(paths.length), stage);
    if (stage === 'check_alone') assert.match(stageOnly(r.stdout, stage), marksAllowed(0));
  }
});

test('format-marks: the v1 column, a printed value or a row with no mark that moves fails the run', () => {
  // In SMEAR's own row: v1's row, its result text, the line's printed text, the description field.
  const good = () => textCheck(SMEAR, SMEAR.plugin());
  const edits = [
    (c) => (c.results.observations[0].openldr_v1.obx_set_id = 2),
    (c) => (c.results.observations[0].openldr_v1.rpt_result = 'Smear negative ZZ'),
    (c) => (c.results.observations[0].fields[0].openldr_v1 = 'Smear negative ZZ'),
    (c) => (c.results.observations[0].fields[0].disa = 'Smear negative'),
    (c) => (c.results.observations[0].fields[1].status = 'mismatch'),
  ];
  // A second bucket, FXT02, with no mark: the tool failed it, and the plugin may not pass it.
  const plain = { ...textKept(0, 'Plain words'), paramCode: 'FXT02' };
  const other = { ...textV1(2, 'Other words'), paramCode: 'FXT02' };
  const plainRow = (status, reason) => {
    const row = textPaired(0, plain, other, status, reason);
    row.param_code = 'FXT02';
    row.fields[1] = { field: 'observation_desc', status: 'match', disa: 'FXT02', openldr_v1: 'FXT02' };
    return row;
  };
  const TWO = {
    kept: [S1, plain], v1: [textV1(1, 'Smear negative'), other],
    tool: () => [...SMEAR.tool(), plainRow('mismatch', PAIRS_DIFFERS)],
    plugin: () => [...SMEAR.plugin(), plainRow('mismatch', PAIRS_DIFFERS)],
  };
  const ok = compareWith(pairsRun([{ key: 'ZZFIX00001', c: TWO }]), ownAllowed);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // In the marked row: refused, and the probe fails, in both blocks.
  for (const where of ['check_alone', 'check']) {
    for (const e of edits) {
      const check = good();
      e(check);
      const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: SMEAR, ...(where === 'check' ? { rs: check } : { alone: check }) }]), ownAllowed);
      assert.equal(r.status, 1, r.stdout);
      assert.match(stageOnly(r.stdout, where), marksNotHeld(1), where);
      assert.match(stageOnly(r.stdout, where), marksAllowed(0), where);
    }
  }
  // The row with no mark that passes: the check alone refuses it and the run fails. Its group is
  // outside the gate, so no probe counts it. In the whole plugin the rule allows it neither; the
  // block reports it under the verdicts, as every difference there (layer 3 fails only on a
  // request passed in the tool and failed in the plugin).
  const moved = textCheck(TWO, [...SMEAR.plugin(), plainRow('match', MARKS_ASIDE)]);
  const alone = compareWith(pairsRun([{ key: 'ZZFIX00001', c: TWO, alone: moved }]), ownAllowed);
  assert.equal(alone.status, 1, alone.stdout);
  assert.match(stageOnly(alone.stdout, 'check_alone'), marksAllowed(0));
  assert.match(stageOnly(alone.stdout, 'check_alone'), /requests identical: 0\n/);
  const whole = compareWith(pairsRun([{ key: 'ZZFIX00001', c: TWO, rs: moved }]), ownAllowed);
  assert.match(stageOnly(whole.stdout, 'check'), marksAllowed(0));
  // Both rows' statuses are listed: a request with a field no rule allows counts every field.
  assert.match(stageOnly(whole.stdout, 'check'), /differs 2 of 2  \.results\.observations\[\]\.status /);
});

test('format-marks: a request with a paired numeric group and a separate marked group holds both rules', () => {
  // FXP01/FXN01: two runs, v1 holds the latest (`pairs-latest-runs`). FXP01/FXT01: one line whose
  // mid-line mark turns a mismatch into a match (`format-marks`).
  const MIX = {
    kept: [K41, K52, S1], v1: [v1Row(1, 5.2), textV1(1, 'Smear negative')],
    tool: () => [...LATEST.tool(), ...SMEAR.tool()],
    plugin: () => [...LATEST.plugin(), ...SMEAR.plugin()],
  };
  const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: MIX }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), pairsNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), marksNotHeld(0), stage);
  }
  // The plugin wrong in the marked group: the marks probe fails. Wrong in the paired group: the
  // pairing probe fails.
  for (const [rows, probe] of [[[...LATEST.plugin(), ...SMEAR.tool()], marksNotHeld], [[...LATEST.tool(), ...SMEAR.plugin()], pairsNotHeld]]) {
    const bad = compareWith(pairsRun([{ key: 'ZZFIX00001', c: MIX, alone: textCheck(MIX, rows) }]), ownAllowed);
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageOnly(bad.stdout, 'check_alone'), probe(1));
  }
});

test('format-marks: a marked line whose v1 row holds a coded value moves from a mismatch to only in the source', () => {
  // v1's row holds the text and a code, `ZZC1`, so its text_value candidate is null: the line's
  // text_value is only in the source on both sides. `result` is a mismatch as stored and a match
  // with the mark set aside, so the row's status goes from mismatch to only_disa, and the summary's
  // `observations_only_disa` from 0 to 1. Worked out by hand from `diff_results`.
  const v = { ...textV1(1, 'Smear negative'), codedValue: 'ZZC1' };
  const row = (status, reason) => ({
    panel_code: 'FXP01', param_code: 'FXT01', occurrence: 0, status: status === 'match' ? 'only_disa' : 'mismatch',
    disa: { ...disaOf(S1), type_name: 'Text' }, openldr_v1: { ...openldrOf(v), coded_value: 'ZZC1' },
    fields: [
      { field: 'result', status, disa: S1.valueStr, openldr_v1: 'Smear negative', reason },
      { field: 'observation_desc', status: 'match', disa: 'FXT01', openldr_v1: 'FXT01' },
      { field: 'text_value', status: 'only_disa', disa: S1.valueStr, openldr_v1: null },
    ],
  });
  const CODED = { kept: [S1], v1: [v], tool: () => [row('mismatch', PAIRS_DIFFERS)], plugin: () => [row('match', MARKS_ASIDE)] };
  assert.equal(pairsCheck(CODED.v1, CODED.plugin()).results.summary.observations_only_disa, 1);
  const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: CODED }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), marksNotHeld(0), stage);
  assert.match(stageOnly(r.stdout, 'check_alone'), marksAllowed(1));
  // The count left at the tool's, or the plugin still the tool's: both fail.
  const kept = pairsCheck(CODED.v1, CODED.plugin());
  kept.results.summary.observations_only_disa = 0;
  kept.results.summary.observations_mismatch = 1;
  for (const bad of [kept, pairsCheck(CODED.v1, CODED.tool())]) {
    const b = compareWith(pairsRun([{ key: 'ZZFIX00001', c: CODED, alone: bad }]), ownAllowed);
    assert.equal(b.status, 1, b.stdout);
    assert.match(stageOnly(b.stdout, 'check_alone'), marksNotHeld(1));
  }
});

test('format-marks: a line with no mark, or a coded result with one, is outside the check\'s gate and may not move', () => {
  // Each moves the way setting a mark aside would: refused, and nothing is in the gate.
  const near = textKept(0, 'Smear ^Xnegative');
  const coded = textKept(0, 'Smear ^Bnegative', '\u0004');
  for (const o of [near, coded]) {
    const c = { kept: [o], v1: [textV1(1, 'Smear negative')], tool: () => [textPaired(0, o, textV1(1, 'Smear negative'), 'mismatch', PAIRS_DIFFERS)] };
    const moved = textCheck(c, [textPaired(0, o, textV1(1, 'Smear negative'), 'match')]);
    const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: { ...c, plugin: c.tool }, alone: moved }]), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    const alone = stageOnly(r.stdout, 'check_alone');
    assert.match(alone, marksAllowed(0));
    assert.match(alone, marksNotHeld(0));
  }
});

test('format-marks: it may name a check stage, as pairs-latest-runs may, and every other fault still may not', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  // The rule reads the dictionary, as runs-per-order and number-not-comment do.
  writeDict(d, []);
  for (const stage of ['check', 'check_alone']) {
    const ok = compareWith(d, allowedFile([{ fault: 'format-marks', stage, paths: ['.passed'] }]));
    assert.equal(ok.status, 0, stage + ok.stdout + ok.stderr);
    for (const fault of ['runs-per-order', 'number-not-comment', 'frame-11-clinical-info', 'organism-stems', 'dates-out-of-order']) {
      const r = compareWith(d, allowedFile([{ fault, stage, paths: ['.passed'] }]));
      assert.equal(r.status, 2, `${fault} ${stage} ${r.stdout}`);
      assert.match(r.stderr, /check stages cannot be allowed/);
    }
  }
});

test('explain: a check block where the pairing or the marks probe fails names the rule and holds no value', () => {
  // ZZFIX00001: two runs, 987654 and 12, v1 holds the latest; the check alone still pairs as the
  // tool did. ZZFIX00002: a marked line, `Zqxv ^Bline`; the whole plugin's check is still the
  // tool's. ZZFIX00003: the whole plugin's check differs from the tool's at a request field no rule
  // lists, which layer 3 reports and does not fail on: it writes no line.
  const k1 = keptRun(1, 987654);
  const k2 = keptRun(2, 12);
  const v = v1Row(1, 12);
  const RUNS = { kept: [k1, k2], v1: [v], tool: () => [pairedRow(0, k1, v), loneRow(1, k2)], plugin: () => [loneRow(0, k1, PAIRS_EARLIER), pairedRow(1, k2, v)] };
  const line = textKept(0, 'Zqxv ^Bline');
  const tv = textV1(1, 'Zqxv line');
  const MARKED = { kept: [line], v1: [tv], tool: () => [textPaired(0, line, tv, 'mismatch', PAIRS_DIFFERS)], plugin: () => [textPaired(0, line, tv, 'match', MARKS_ASIDE)] };
  const d = pairsRun([
    { key: 'ZZFIX00001', c: RUNS, alone: pairsCheck(RUNS.v1, RUNS.tool()) },
    { key: 'ZZFIX00002', c: MARKED, rs: pairsCheck(MARKED.v1, MARKED.tool()) },
    { key: 'ZZFIX00003', c: LATEST, rs: pairsCheck(LATEST.v1, LATEST.plugin(), false) },
  ]);
  const out = explained(d);
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  assert.match(stageOnly(out.r.stdout, 'check_alone'), pairsNotHeld(1));
  assert.match(stageOnly(out.r.stdout, 'check'), marksNotHeld(1));
  holdsNoSecret(out.text);
  assert.doesNotMatch(out.text, /\^B/);
  assert.deepEqual(out.rows.map((l) => `${l.n} ${l.stage} ${l.rule}`), ['1 check_alone pairs-latest-runs', '2 check format-marks']);
  assert.deepEqual(out.last.summary.lines, { check_alone: { 'pairs-latest-runs': 1 }, check: { 'format-marks': 1 } });
  assert.deepEqual(out.last.summary.unlisted, {});
});

test('explain: a request where the format-marks rule fails names the rule and holds no line', () => {
  const zq = 'Zqxv ^Bline';
  const kept = [lineItem(0, 'FXT01', zq)];
  const p = marksSide(kept, [marksFinding(2, ['^B'])]);
  const t = marksSide(kept, []);
  const d = runOf([{ key: 'ZZFIX00001', ts: t.audit, rs: p.audit, reg: regRecord([]), tests: [marksTest([['FXT01', 5]])], texts: [marksText(2, zq)], also: { observations: { ts: t.observations, rs: p.observations } } }], { stage: 'audit' });
  writeDict(d, MARKS_DICT);
  const out = explained(d);
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  assert.doesNotMatch(out.text, /Zqxv|\^B/);
  // The audit's finding is refused by every rule that lists its paths; the payload has none.
  const named = out.rows.map((l) => `${l.stage} ${l.rule}`);
  assert.ok(named.includes('audit format-marks') && named.includes('payload format-marks'), named.join(', '));
});

// ---- pairs-marks-aside ----
//
// Text lines of FXP01/FXT01 as in the format-marks check above. Where a marked line fails its own
// v1 line on the stored text and meets another, the lines after it shift and the tool's pairing
// leaves a v1 row that is not a match. The plugin then tries the latest rows where they apply, and
// then pairs the group again with the marks set aside in the match test, taken only when every v1
// row matches (A23). Every row below is worked out by hand from `align_bucket`, `compare_field` and
// `diff_results` in `src/check_results.rs`: `result` and `text_value` have one candidate a side,
// equal or a substring as `string_ci_loose` reads them.

const ASIDE_ALLOWED = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault === 'pairs-marks-aside');
const asideNotHeld = (n) => new RegExp(`pairing with the format marks set aside not held: ${n} requests`);
const asideAllowed = (n) => new RegExp(`allowed pairs-marks-aside: requests ${n}, `);
const SUBSTRING = 'substring match';
// The real shape, made-up words: five lines, the second holds a mark. On the stored text `Beta
// ^Bone` holds "bone" and takes v1's third line, `Bone` then takes v1's fourth, `Bone again`, which
// holds it, and `Bone again` is left v1's second, `Beta one`: a mismatch. With the marks set aside
// each line meets its own v1 line.
const RK = ['Alpha', 'Beta ^Bone', 'Bone', 'Bone again', 'Epsilon'].map((t, j) => textKept(j, t));
const RV = ['Alpha', 'Beta one', 'Bone', 'Bone again', 'Epsilon'].map((t, k) => textV1(k + 1, t));
const REAL = {
  kept: RK, v1: RV,
  tool: () => [
    textPaired(0, RK[0], RV[0], 'match'), textPaired(1, RK[1], RV[2], 'match', SUBSTRING), textPaired(2, RK[2], RV[3], 'match', SUBSTRING),
    textPaired(3, RK[3], RV[1], 'mismatch', PAIRS_DIFFERS), textPaired(4, RK[4], RV[4], 'match'),
  ],
  plugin: () => [
    textPaired(0, RK[0], RV[0], 'match'), textPaired(1, RK[1], RV[1], 'match', MARKS_ASIDE), textPaired(2, RK[2], RV[2], 'match'),
    textPaired(3, RK[3], RV[3], 'match'), textPaired(4, RK[4], RV[4], 'match'),
  ],
};
/** `rows` of FXP01/FXT01 moved to the parameter `param`, as the check writes a row of that group. */
const inParam = (rows, param) => rows.map((row) => ({
  ...row, param_code: param, disa: row.disa && { ...row.disa, param_code: param }, openldr_v1: row.openldr_v1 && { ...row.openldr_v1, param_code: param },
  fields: row.fields.map((x) => (x.field === 'observation_desc' ? { ...x, disa: x.disa && param, openldr_v1: x.openldr_v1 && param } : x)),
}));

test('pairs-marks-aside: the check alone and the whole plugin pair each marked line with its own v1 line', () => {
  const d = pairsRun([{ key: 'ZZFIX00001', c: REAL }, { key: 'ZZFIX00002', c: SWAP }]);
  const r = compareWith(d, ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, /requests identical: 0\n/);
  assert.match(alone, asideAllowed(2));
  assert.match(alone, asideNotHeld(0));
  assert.match(alone, marksNotHeld(0));
  const whole = stageOnly(r.stdout, 'check');
  assert.match(whole, asideNotHeld(0));
  assert.match(whole, /verdict passed in both: 0\nverdict failed in both: 0\nverdict passed in the tool, failed in the plugin: 0\nverdict failed in the tool, passed in the plugin: 2\n/);
  assert.doesNotMatch(r.stdout, /layer 3 fails/);
  // Without this rule's entries the moved v1 column is refused.
  const without = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault !== 'pairs-marks-aside');
  const no = compareWith(d, allowedFile(without));
  assert.equal(no.status, 1, no.stdout);
  assert.match(stageOnly(no.stdout, 'check_alone'), /requests identical: 0\n[\s\S]*differs \d+ of \d+  \.results\.observations\[\]\.openldr_v1\.rpt_result /);
});

test('pairs-marks-aside: a request in the gate that has not moved fails the run', () => {
  for (const c of [REAL, SWAP]) {
    for (const [where, other] of [['check_alone', 'check'], ['check', 'check_alone']]) {
      const old = textCheck(c, c.tool());
      const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c, ...(where === 'check' ? { rs: old } : { alone: old }) }]), ownAllowed);
      assert.equal(r.status, 1, r.stdout);
      assert.match(stageOnly(r.stdout, where), asideNotHeld(1), where);
      assert.match(stageOnly(r.stdout, other), asideNotHeld(0), other);
      assert.match(r.stdout, /result: FAIL/);
    }
  }
});

/** A copy of `check` with a wrong value at one place the generic `path` names, in the second row. */
function asideWrongAt(check, path) {
  const c = structuredClone(check);
  const row = c.results.observations[1];
  const wrong = (v) => (v === null || v === undefined ? 'ZZ wrong' : typeof v === 'number' ? v + 7 : `${v} ZZ`);
  const m = path.match(/^\.results\.observations\[\]\.(.*)$/);
  if (path === '.passed') c.passed = !c.passed;
  else if (path.startsWith('.results.summary.')) c.results.summary[path.split('.').at(-1)] += 1;
  else if (m[1] === 'status') row.status = 'mismatch';
  else if (m[1].startsWith('openldr_v1.')) row.openldr_v1[m[1].split('.')[1]] = wrong(row.openldr_v1[m[1].split('.')[1]]);
  else if (m[1] === 'fields[#len]') row.fields.pop();
  else if (m[1].startsWith('fields[].')) row.fields[0][m[1].split('.')[1]] = wrong(row.fields[0][m[1].split('.')[1]]);
  else throw new Error(`no wrong value for ${path}`);
  return c;
}

test('pairs-marks-aside: a wrong value at each allowed path fails the run, in both check blocks', () => {
  assert.deepEqual(ASIDE_ALLOWED.map((e) => e.stage), ['check_alone', 'check']);
  for (const stage of ['check_alone', 'check']) {
    const { paths } = ASIDE_ALLOWED.find((e) => e.stage === stage);
    assert.equal(paths.length, 30, stage);
    const good = textCheck(REAL, REAL.plugin());
    const requests = paths.map((p, i) => {
      const bad = asideWrongAt(good, p);
      assert.notDeepEqual(bad, good, p);
      return { key: `ZZFIX${String(i + 1).padStart(5, '0')}`, c: REAL, ...(stage === 'check' ? { rs: bad } : { alone: bad }) };
    });
    const r = compareWith(pairsRun(requests), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, stage), asideNotHeld(paths.length), stage);
    if (stage === 'check_alone') assert.match(stageOnly(r.stdout, stage), asideAllowed(0));
  }
});

test('pairs-marks-aside: where the marks aside do not make every v1 row a match, the tool\'s pairing stands', () => {
  // STUCK and the brief's `Alpha`, `^BBeta` against `Alpha`, `Other`: in the gate, and the plugin is the tool.
  const a = textKept(0, 'Alpha');
  const b = textKept(1, '^BBeta');
  const OTHER = {
    kept: [a, b], v1: [textV1(1, 'Alpha'), textV1(2, 'Other')],
    tool: () => [textPaired(0, a, textV1(1, 'Alpha'), 'match'), textPaired(1, b, textV1(2, 'Other'), 'mismatch', PAIRS_DIFFERS)],
    plugin: () => OTHER.tool(),
  };
  // FAILS: the marks-aside pairing differs from the tool's and still fails. The tool's: `Beta ^Bone`
  // holds "bone" and takes `Bone`; `Gamma` is left `Beta one`. With the marks aside `Beta ^Bone`
  // takes `Beta one` and `Gamma` is left `Bone`, a mismatch too, so it is not taken.
  const f1 = textKept(0, 'Beta ^Bone');
  const f2 = textKept(1, 'Gamma');
  const one = textV1(1, 'Beta one');
  const bone = textV1(2, 'Bone');
  const FAILS = {
    kept: [f1, f2], v1: [one, bone],
    tool: () => [textPaired(0, f1, bone, 'match', SUBSTRING), textPaired(1, f2, one, 'mismatch', PAIRS_DIFFERS)],
    plugin: () => FAILS.tool(),
    swapped: () => [textPaired(0, f1, one, 'match', MARKS_ASIDE), textPaired(1, f2, bone, 'mismatch', PAIRS_DIFFERS)],
  };
  const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: STUCK }, { key: 'ZZFIX00002', c: OTHER }, { key: 'ZZFIX00003', c: FAILS }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), asideNotHeld(0), stage);
  assert.match(stageOnly(r.stdout, 'check_alone'), /requests identical: 3\n/);
  assert.match(stageOnly(r.stdout, 'check_alone'), asideAllowed(0));
  // A plugin that moves the pairing there anyway: refused, and the probe fails, in both blocks.
  for (const c of [STUCK, FAILS]) {
    for (const where of ['check_alone', 'check']) {
      const moved = textCheck(c, c.swapped());
      const bad = compareWith(pairsRun([{ key: 'ZZFIX00001', c, ...(where === 'check' ? { rs: moved } : { alone: moved }) }]), ownAllowed);
      assert.equal(bad.status, 1, bad.stdout);
      assert.match(stageOnly(bad.stdout, where), asideNotHeld(1), where);
      assert.match(stageOnly(bad.stdout, where), asideAllowed(0), where);
    }
  }
});

test('pairs-marks-aside: a group with no marked line, or one the tool\'s pairing passes, is outside the gate and may not move', () => {
  // PLAIN holds no mark and fails in the tool; INSIDE holds a mark and passes in the tool. Each
  // check alone moves the pairing: refused, and nothing is in the gate.
  const p1 = textKept(0, 'Plain words');
  const p2 = textKept(1, 'Other text');
  const w1 = textV1(1, 'Other words');
  const w2 = textV1(2, 'Plain text');
  const PLAIN = {
    kept: [p1, p2], v1: [w1, w2],
    tool: () => [textPaired(0, p1, w1, 'mismatch', PAIRS_DIFFERS), textPaired(1, p2, w2, 'mismatch', PAIRS_DIFFERS)],
    moved: () => [textPaired(0, p1, w2, 'mismatch', PAIRS_DIFFERS), textPaired(1, p2, w1, 'mismatch', PAIRS_DIFFERS)],
  };
  const R1v = textV1(1, 'Cells seen in smear');
  const R2v = textV1(2, 'Cells');
  const inside = { ...INSIDE, moved: () => [textPaired(0, R1, R1v, 'match', 'substring match once format marks are set aside'), textPaired(1, R2, R2v, 'mismatch', PAIRS_DIFFERS)] };
  for (const c of [PLAIN, inside]) {
    const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: { ...c, plugin: c.tool }, alone: textCheck(c, c.moved()) }]), ownAllowed);
    assert.equal(r.status, 1, r.stdout);
    const alone = stageOnly(r.stdout, 'check_alone');
    assert.match(alone, asideAllowed(0));
    assert.match(alone, asideNotHeld(0));
    assert.match(alone, /requests identical: 0\n/);
  }
});

test('pairs-marks-aside: beside format-marks and pairs-latest-runs on one request, each rule holds its own group', () => {
  // FXN01: two runs, v1 holds the latest (`pairs-latest-runs`). FXT01: one line whose mid-line
  // mark turns a mismatch into a match (`format-marks`). FXT03: the real shape (this rule). The
  // groups sort FXN01, FXT01, FXT03.
  const real = { kept: RK.map((o) => ({ ...o, paramCode: 'FXT03' })), v1: RV.map((r) => ({ ...r, paramCode: 'FXT03' })) };
  const MIX = {
    kept: [K41, K52, S1, ...real.kept], v1: [v1Row(1, 5.2), textV1(1, 'Smear negative'), ...real.v1],
    tool: () => [...LATEST.tool(), ...SMEAR.tool(), ...inParam(REAL.tool(), 'FXT03')],
    plugin: () => [...LATEST.plugin(), ...SMEAR.plugin(), ...inParam(REAL.plugin(), 'FXT03')],
  };
  const r = compareWith(pairsRun([{ key: 'ZZFIX00001', c: MIX }]), ownAllowed);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), pairsNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), marksNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), asideNotHeld(0), stage);
  }
  const alone = stageOnly(r.stdout, 'check_alone');
  for (const allowed of [pairsAllowed(1), marksAllowed(1), asideAllowed(1)]) assert.match(alone, allowed);
  // The plugin wrong in one group: the rule that owns it fails the run. In the whole plugin's check
  // the others hold, each over its own groups. In the check alone each probe also holds every
  // field the rebuild of all three groups moves, so there the others fail too and are not asserted.
  const cases = [
    [[...LATEST.tool(), ...SMEAR.plugin(), ...inParam(REAL.plugin(), 'FXT03')], pairsNotHeld, [asideNotHeld]],
    [[...LATEST.plugin(), ...SMEAR.tool(), ...inParam(REAL.plugin(), 'FXT03')], marksNotHeld, [asideNotHeld, pairsNotHeld]],
    [[...LATEST.plugin(), ...SMEAR.plugin(), ...inParam(REAL.tool(), 'FXT03')], asideNotHeld, [pairsNotHeld]],
  ];
  for (const where of ['check_alone', 'check']) {
    for (const [rows, owner, others] of cases) {
      const check = textCheck(MIX, rows);
      const bad = compareWith(pairsRun([{ key: 'ZZFIX00001', c: MIX, ...(where === 'check' ? { rs: check } : { alone: check }) }]), ownAllowed);
      assert.equal(bad.status, 1, bad.stdout);
      assert.match(stageOnly(bad.stdout, where), owner(1), where);
      if (where === 'check') for (const o of others) assert.match(stageOnly(bad.stdout, where), o(0), where);
    }
  }
});

test('pairs-marks-aside: it may name a check stage, as pairs-latest-runs may', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  for (const stage of ['check', 'check_alone']) {
    const ok = compareWith(d, allowedFile([{ fault: 'pairs-marks-aside', stage, paths: ['.passed'] }]));
    assert.equal(ok.status, 0, stage + ok.stdout + ok.stderr);
    assert.match(stageOnly(ok.stdout, stage), asideNotHeld(0), stage);
  }
});

test('explain: a check block where the marks-aside probe fails names the rule and holds no value', () => {
  // ZZFIX00001: the real shape, its check alone still the tool's pairing.
  const d = pairsRun([{ key: 'ZZFIX00001', c: REAL, alone: textCheck(REAL, REAL.tool()) }]);
  const out = explained(d);
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  assert.match(stageOnly(out.r.stdout, 'check_alone'), asideNotHeld(1));
  holdsNoSecret(out.text);
  assert.doesNotMatch(out.text, /\^B|Alpha|Bone|Epsilon/);
  assert.ok(out.rows.some((l) => l.stage === 'check_alone' && l.rule === 'pairs-marks-aside'), out.text);
  assert.equal(out.last.summary.lines.check_alone['pairs-marks-aside'], 1);
});

// ---- information-missing-kept ----
//
// Made-up requests with a documentation panel, VLID run 1, whose two coded slots (type 3) read
// through context 7 of the dictionary: FXQ01's raw bytes `123` give the comment "Information
// missing", FXQ02's `Y` give "Made up yes". The tool dropped the first (`isInformationMissingSentinel`);
// the plugin keeps it (catalogue A22). Every expected value is worked out by hand: the kept list
// from `flatten` and `supersede` in `src/observations.rs`, the audit from `audit` and
// `superseded_iterations` in `src/audit.rs`, the forms from `documentation_resources` in
// `src/fhir.rs`, and the check's rows from `diff_results` and `RESULT_FIELDS` in
// `src/check_results.rs`. A documentation result is no lab result, so the payload of these
// requests does not move unless a finding counts the row.

const MISSING_ALLOWED = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault === 'information-missing-kept');
const IM = 'Information missing';
const IM_STAGES = ['observations', 'audit', 'payload', 'fhir'];
const IM_REQUEST_ID = 'TZDISAZZFIX00001';
const IM_AUTHORED = '2019-03-04T07:05:00+03:00';
const IM_DESC = { FXQ01: 'Made up question one', FXQ02: 'Made up question two' };
const IM_DICT = {
  params: [{ code: 'FXQ01', context: 7, description: IM_DESC.FXQ01 }, { code: 'FXQ02', context: 7, description: IM_DESC.FXQ02 }],
  comments: [[7, '123', IM], [7, 'Y', 'Made up yes']],
};

/** A test row of `panel` run `index` whose slots are [code, type, raw text] in frames 2, 3, ..., then one NUL. */
function imTest(slots, { panel = 'VLID', index = 1 } = {}) {
  const body = Buffer.alloc(12 * slots.length + 1);
  slots.forEach(([code, type, raw], k) => {
    body.write(code, 12 * k, 'latin1');
    body[12 * k + 5] = type;
    body[12 * k + 6] = 1;
    body.write(raw, 12 * k + 7, 'latin1');
  });
  return { TESTCODE: panel, TESTINDEX: index, DATESTAMP: RUN_DAYS[index - 1].slice(0, -1), TESTDATA_STATUS: Buffer.concat([Buffer.alloc(80), body]).toString('base64') };
}
const IM_SLOTS = [['FXQ01', 3, '123'], ['FXQ02', 3, 'Y']];
/** A coded result at place `j` of VLID run `index`, as the observations list writes it. */
const imItem = (j, code, value, raw, { index = 1, panel = 'VLID' } = {}) => ({
  panelCode: panel, panelIndex: index, datestamp: RUN_DAYS[index - 1], orderIndex: j, paramCode: code, paramDesc: IM_DESC[code] ?? null,
  value, valueStr: value, rawValue: raw, type: '\u0003', isResulted: true,
});
const IM_R = imItem(0, 'FXQ01', IM, '123');
const IM_Q = imItem(1, 'FXQ02', 'Made up yes', 'Y');
const ROUTED = {
  class: 'routed_as_form', severity: 'info', message: '1 documentation panel(s) routed to the forms feed (no specimen required).',
  panel_code: 'VLID', details: { documentation_panels: ['VLID'] },
};
const imWorst = (findings) => {
  const order = ['info', 'warn', 'error'];
  return findings.length ? order[Math.max(...findings.map((x) => order.indexOf(x.severity)))] : null;
};
/** The forms of the VLID items of `kept`: one Questionnaire and one QuestionnaireResponse. */
function imForms(kept) {
  const item = kept.filter((o) => o.panelCode === 'VLID').map((o) => ({ linkId: o.paramCode, text: IM_DESC[o.paramCode], answer: [{ valueString: o.valueStr }] }));
  return [
    { resourceType: 'Questionnaire', id: 'hiv-vl-documentation', url: 'urn:openldr:form:hiv_vl_documentation', name: 'hiv_vl_documentation', status: 'active' },
    {
      resourceType: 'QuestionnaireResponse', id: 'ZZPAT1-hiv-vl-documentation', status: 'completed', questionnaire: 'urn:openldr:form:hiv_vl_documentation',
      subject: { reference: 'Patient/ZZPAT1' }, authored: IM_AUTHORED, basedOn: [{ reference: `ServiceRequest/${IM_REQUEST_ID}-obr1` }], item,
    },
  ];
}
/** One side's four stages: the observations, the audit with `findings`, a payload with no lab result, the forms. */
function imSide({ all = [IM_R, IM_Q], kept, superseded = [], findings = [ROUTED], before = [] }) {
  const worst = imWorst(findings);
  return {
    // Each list its own copies, so an edit of one list is not an edit of the other.
    observations: { all: structuredClone(all), kept: structuredClone(kept), superseded },
    audit: { anomalies: findings, max_severity: worst, scanned_observations: kept.length },
    payload: {
      patient: { patient_guid: 'ZZPAT1' }, lab_requests: [{ obr_set_id: 1, request_id: IM_REQUEST_ID, panel_code: { concept_code: 'VLID' } }], lab_results: [],
      ...(findings.length ? { data_quality: { max_severity: worst, audited_at: NOW, anomalies: structuredClone(findings) } } : {}),
    },
    fhir: { resources: [{ resourceType: 'Patient', id: 'ZZPAT1' }, ...before, ...imForms(kept)] },
  };
}
const IM_TOOL = imSide({ kept: [IM_Q] });
const IM_PLUGIN = imSide({ kept: [IM_R, IM_Q] });

// The check's rows of the two VLID groups. v1 holds both rows with their codes.
const imV1 = (obx, code, rpt, coded) => ({
  panelCode: 'VLID', obrSetId: 1, obxSetId: obx, obxSubId: 1, paramCode: code, paramDesc: null, rptResult: rpt,
  codedValue: coded, resultType: null, abnormalFlag: null, rptRange: null, siValue: null, siUnits: null,
});
const V_R = imV1(1, 'FXQ01', IM, '123');
const V_Q = imV1(2, 'FXQ02', 'Made up yes', 'Y');
const imOpenldr = (r) => ({ ...openldrOf(r), coded_value: r.codedValue });
const imDisa = (o) => ({ ...disaOf(o), param_desc: o.paramDesc, type_name: 'Coded Comment' });
/**
 * A coded result paired with v1's row of the same text and code. `result` matches on the text;
 * `observation_desc` on the code, after the description fails; `coded_value` on the text; no
 * number and no text line, so `numeric_value` and `text_value` are left out.
 */
const imPaired = (i, o, r) => ({
  panel_code: 'VLID', param_code: o.paramCode, occurrence: i, status: 'match', disa: imDisa(o), openldr_v1: imOpenldr(r),
  fields: [
    { field: 'result', status: 'match', disa: o.valueStr, openldr_v1: r.rptResult },
    { field: 'observation_desc', status: 'match', disa: o.paramDesc, openldr_v1: r.paramCode },
    { field: 'coded_value', status: 'match', disa: o.valueStr, openldr_v1: r.rptResult },
  ],
});
/** v1's row with no source row: its three fields that v1 fills, only in v1. */
const imV1Only = (i, r) => ({
  panel_code: 'VLID', param_code: r.paramCode, occurrence: i, status: 'only_v1', disa: null, openldr_v1: imOpenldr(r),
  fields: [
    { field: 'result', status: 'only_v1', disa: null, openldr_v1: r.rptResult },
    { field: 'observation_desc', status: 'only_v1', disa: null, openldr_v1: r.paramCode },
    { field: 'coded_value', status: 'only_v1', disa: null, openldr_v1: r.rptResult },
  ],
});
const IM_V1 = [V_R, V_Q];
const IM_CHECK = {
  // The tool, and the check alone on the tool's kept rows: v1's FXQ01 row is only in v1.
  tool: pairsCheck(IM_V1, [imV1Only(0, V_R), imPaired(0, IM_Q, V_Q)]),
  // The whole plugin pairs its kept row with it.
  plugin: pairsCheck(IM_V1, [imPaired(0, IM_R, V_R), imPaired(0, IM_Q, V_Q)]),
};
const SUMMARY_KEYS_JS = ['total', 'match', 'mismatch', 'only_disa', 'only_v1'].flatMap((k) => [`observations_${k}`, `fields_${k}`]);
const missingNotHeld = (n) => new RegExp(`a result "Information missing" kept not held: ${n} requests`);
const missingAllowed = (n) => new RegExp(`allowed information-missing-kept: requests ${n}, `);

/**
 * One request of the two sides in the four stages (and the check when `check` is given), the
 * plugin's side changed by `edit`, with its raw rows and dictionary. In a twin run the tool's line
 * holds the check and `check_input.kept` (the tool's kept rows), and rs-check.ndjson the check
 * alone (`alone`, else the tool's check: the check alone reads the tool's rows).
 */
function imRun(tool, plugin, { edit = () => {}, tests = [imTest(IM_SLOTS)], texts = [], dict = IM_DICT, check, alone, allowed = ownAllowed, explain = false } = {}) {
  const p = structuredClone({ ...plugin, ...(check ? { check: check.plugin } : {}) });
  edit(p);
  const d = temp();
  const stagesOf = (s) => ({ request: { a: 1 }, ...Object.fromEntries(IM_STAGES.map((n) => [n, s[n]])) });
  const ts = { key: 'ZZFIX00001', stages: { ...stagesOf(tool), ...(check ? { check: check.tool } : {}) }, ...(check ? { check_input: { fields: {}, kept: tool.observations.kept } } : {}) };
  const rs = { key: 'ZZFIX00001', stages: { ...stagesOf(p), ...(check ? { check: p.check } : {}) } };
  writeFileSync(join(d, 'ts.ndjson'), JSON.stringify(ts) + '\n');
  writeFileSync(join(d, 'rs.ndjson'), JSON.stringify(rs) + '\n');
  if (check) writeFileSync(join(d, 'rs-check.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: { check_alone: alone ?? check.tool } }) + '\n');
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  const rows = { births: [], tests, texts, registration: [{ REGDAT4_STATUS: regRecord([]).toString('base64') }] };
  writeFileSync(join(d, 'raw.ndjson'), JSON.stringify({ key: 'ZZFIX00001', rows }) + '\n');
  writeDict(d, dict.params, dict.comments);
  return explain ? explained(d, allowed) : compareWith(d, allowed);
}
/** The run passes; the rule allows the request and its probe holds in each of `moved`, and every other stage is identical. */
function missingPasses(r, moved) {
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of moved) {
    assert.match(stageOnly(r.stdout, stage), missingAllowed(1), stage);
    assert.match(stageOnly(r.stdout, stage), missingNotHeld(0), stage);
  }
}
/** The run fails, and the rule's probe says so in `stage`. */
function missingFailsAt(r, stage) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(stageOnly(r.stdout, stage), missingNotHeld(1), stage);
}
/**
 * The run fails, and the rule allows nothing in `stage`: its probe failed, or the wrong value is at
 * a field the rebuild leaves as the tool's (the item before it had the same value there), which no
 * rule allows.
 */
function missingRefusedAt(r, stage, path) {
  assert.equal(r.status, 1, `${stage} ${path} ${r.stdout}${r.stderr}`);
  assert.match(stageOnly(r.stdout, stage), /allowed information-missing-kept: requests 0, fields 0/, `${stage} ${path}`);
}

test('information-missing-kept: the kept result moves the observations, the audit, the forms and the whole plugin\'s check', () => {
  const r = imRun(IM_TOOL, IM_PLUGIN, { check: IM_CHECK });
  missingPasses(r, ['observations', 'audit', 'fhir', 'check']);
  // A documentation result is no lab result and no finding counts it: the payload is the tool's.
  assert.match(stageOnly(r.stdout, 'payload'), /requests identical: 1\n/);
  assert.match(stageOnly(r.stdout, 'payload'), missingNotHeld(0));
  // The check alone reads the tool's kept rows, which lack it: the tool's check, and no rule allows anything.
  assert.match(stageOnly(r.stdout, 'check_alone'), /requests identical: 1\n/);
  assert.doesNotMatch(stageOnly(r.stdout, 'check_alone'), /information-missing-kept/);
  assert.match(stageOnly(r.stdout, 'check'), /verdict failed in the tool, passed in the plugin: 1\n/);
  // Without the allowed file the same request fails.
  const plain = imRun(IM_TOOL, IM_PLUGIN, { check: IM_CHECK, allowed: null });
  assert.equal(plain.status, 1, plain.stdout);
  // The text is read trimmed, case ignored, from a text row too: a text result (type 5) whose frame
  // row holds it in capitals between spaces is in the gate, and kept with the text trimmed.
  const shout = '  INFORMATION missing ';
  const t1 = { ...imItem(0, 'FXQ01', 'INFORMATION missing', ''), type: '\u0005' };
  const rows = { tests: [imTest([['FXQ01', 5, ''], ['FXQ02', 3, 'Y']])], texts: [{ ...marksText(2, shout), TESTCODE: 'VLID' }] };
  missingPasses(imRun(imSide({ all: [t1, IM_Q], kept: [IM_Q] }), imSide({ all: [t1, IM_Q], kept: [t1, IM_Q] }), rows), ['observations', 'audit', 'fhir']);
});

test('information-missing-kept: a result in a dropped run counts in that run\'s finding, in the audit and the payload', () => {
  // VLID runs 1 and 2, each with FXQ02; run 1 also holds FXQ01, "Information missing". Run 2 is
  // later and wins. The tool's dropped run 1 held one result; the plugin's holds two, so its
  // `panel_iterations_superseded` finding counts two. The kept list and the forms do not move.
  const q1 = imItem(1, 'FXQ02', 'Made up yes', 'Y');
  const q2 = imItem(0, 'FXQ02', 'Made up yes', 'Y', { index: 2 });
  const dropped = (n) => ({
    class: 'panel_iterations_superseded', severity: 'info', message: `Panel "VLID" iteration 1 (${n} observation${n === 1 ? '' : 's'}) was superseded by iteration 2.`,
    panel_code: 'VLID', panel_index: 1, details: { superseded_by_panel_index: 2, observation_count: n, panel_description: 'Made up form' },
  });
  const side = (n) => imSide({ all: [IM_R, q1, q2], kept: [q2], superseded: [{ panelCode: 'VLID', panelIndex: 1, supersededBy: 2, observationCount: n }], findings: [ROUTED, dropped(n)] });
  const tests = [imTest(IM_SLOTS), imTest([['FXQ02', 3, 'Y']], { index: 2 })];
  const r = imRun(side(1), side(2), { tests });
  missingPasses(r, ['observations', 'audit', 'payload']);
  assert.match(stageOnly(r.stdout, 'fhir'), /requests identical: 1\n/);
});

test('information-missing-kept: a wrong value at each allowed path fails the run', () => {
  // Each edit goes to one stage of the plugin's side, at one generic path the allowed file lists.
  const q1 = imItem(1, 'FXQ02', 'Made up yes', 'Y');
  const q2 = imItem(0, 'FXQ02', 'Made up yes', 'Y', { index: 2 });
  const dropped = (n) => ({
    class: 'panel_iterations_superseded', severity: 'info', message: `Panel "VLID" iteration 1 (${n} observation${n === 1 ? '' : 's'}) was superseded by iteration 2.`,
    panel_code: 'VLID', panel_index: 1, details: { superseded_by_panel_index: 2, observation_count: n, panel_description: 'Made up form' },
  });
  const sup = (n) => imSide({ all: [IM_R, q1, q2], kept: [q2], superseded: [{ panelCode: 'VLID', panelIndex: 1, supersededBy: 2, observationCount: n }], findings: [ROUTED, dropped(n)] });
  const SUP = { tool: sup(1), plugin: sup(2), tests: [imTest(IM_SLOTS), imTest([['FXQ02', 3, 'Y']], { index: 2 })] };
  const BASE = { tool: IM_TOOL, plugin: IM_PLUGIN, check: IM_CHECK };
  const wrong = (v) => (v === null || v === undefined ? 'ZZ wrong' : typeof v === 'number' ? v + 7 : typeof v === 'boolean' ? !v : `${v} ZZ`);
  const kept = (key) => [BASE, (p) => (p.observations.kept[0][key] = wrong(p.observations.kept[0][key]))];
  const item = (change) => [BASE, (p) => change(p.fhir.resources[2].item[0])];
  const finding = (stage, change) => [SUP, (p) => change(stage === 'audit' ? p.audit.anomalies[1] : p.payload.data_quality.anomalies[1])];
  const row = (change) => [BASE, (p) => change(p.check.results.observations[0])];
  const summary = (key) => [BASE, (p) => (p.check.results.summary[key] += 1)];
  const edits = {
    observations: {
      '.kept[#len]': [BASE, (p) => p.observations.kept.push(structuredClone(IM_Q))],
      '.kept[].datestamp': kept('datestamp'), '.kept[].isResulted': kept('isResulted'), '.kept[].orderIndex': kept('orderIndex'),
      '.kept[].panelCode': kept('panelCode'), '.kept[].panelIndex': kept('panelIndex'), '.kept[].paramCode': kept('paramCode'),
      '.kept[].paramDesc': kept('paramDesc'), '.kept[].rawValue': kept('rawValue'), '.kept[].type': kept('type'),
      '.kept[].value': kept('value'), '.kept[].valueStr': kept('valueStr'),
      '.superseded[].observationCount': [SUP, (p) => (p.observations.superseded[0].observationCount = 3)],
    },
    audit: {
      '.scanned_observations': [BASE, (p) => (p.audit.scanned_observations = 3)],
      '.anomalies[].message': finding('audit', (x) => (x.message = wrong(x.message))),
      '.anomalies[].details.observation_count': finding('audit', (x) => (x.details.observation_count = 3)),
    },
    payload: {
      '.data_quality.anomalies[].message': finding('payload', (x) => (x.message = wrong(x.message))),
      '.data_quality.anomalies[].details.observation_count': finding('payload', (x) => (x.details.observation_count = 1)),
    },
    fhir: {
      '.resources[].item[#len]': [BASE, (p) => p.fhir.resources[2].item.push(structuredClone(p.fhir.resources[2].item[1]))],
      '.resources[].item[].linkId': item((x) => (x.linkId = 'FXQ09')),
      '.resources[].item[].text': item((x) => (x.text = wrong(x.text))),
      '.resources[].item[].answer[#len]': item((x) => x.answer.push({ valueString: 'Made up yes' })),
      '.resources[].item[].answer[].valueString': item((x) => (x.answer[0].valueString = 'Information missing.')),
      '.resources[].item[].answer[].valueDecimal': item((x) => (x.answer[0] = { valueDecimal: 123 })),
    },
    check: {
      '.passed': [BASE, (p) => (p.check.passed = false)],
      ...Object.fromEntries(SUMMARY_KEYS_JS.map((k) => [`.results.summary.${k}`, summary(k)])),
      '.results.observations[#len]': [BASE, (p) => p.check.results.observations.splice(1, 0, structuredClone(p.check.results.observations[0]))],
      '.results.observations[].panel_code': row((x) => (x.panel_code = 'VLIX')),
      '.results.observations[].param_code': row((x) => (x.param_code = 'FXQ09')),
      '.results.observations[].occurrence': row((x) => (x.occurrence = 1)),
      '.results.observations[].status': row((x) => (x.status = 'mismatch')),
      '.results.observations[].reason': row((x) => (x.reason = 'ZZ wrong')),
      '.results.observations[].disa': row((x) => (x.disa = null)),
      '.results.observations[].openldr_v1': row((x) => (x.openldr_v1 = null)),
      ...Object.fromEntries(['panel_code', 'panel_index', 'order_index', 'param_code', 'param_desc', 'value', 'type', 'type_name', 'is_resulted']
        .map((k) => [`.results.observations[].disa.${k}`, row((x) => (x.disa[k] = wrong(x.disa[k])))])),
      '.results.observations[].fields[#len]': row((x) => x.fields.pop()),
      ...Object.fromEntries(['field', 'status', 'disa', 'openldr_v1', 'reason']
        .map((k) => [`.results.observations[].fields[].${k}`, row((x) => (x.fields[0][k] = k === 'status' ? 'mismatch' : wrong(x.fields[0][k])))])),
    },
  };
  assert.deepEqual(MISSING_ALLOWED.map((e) => e.stage), ['observations', 'audit', 'payload', 'fhir', 'check']);
  for (const { stage, paths } of MISSING_ALLOWED) {
    assert.deepEqual([...paths].sort(), Object.keys(edits[stage]).sort(), stage);
    for (const p of paths) {
      const [c, edit] = edits[stage][p];
      const r = imRun(c.tool, c.plugin, { edit, tests: c.tests, check: c.check });
      missingRefusedAt(r, stage, p);
    }
  }
});

test('information-missing-kept: a gated request that did not move fails, each stage apart', () => {
  for (const stage of ['observations', 'audit', 'fhir']) {
    const r = imRun(IM_TOOL, IM_PLUGIN, { check: IM_CHECK, edit: (p) => (p[stage] = structuredClone(IM_TOOL[stage])) });
    missingFailsAt(r, stage);
  }
  // The whole plugin's check still the tool's: the probe fails, and layer 3 fails the run on it.
  missingFailsAt(imRun(IM_TOOL, IM_PLUGIN, { check: IM_CHECK, edit: (p) => (p.check = structuredClone(IM_CHECK.tool)) }), 'check');
  // A row in a dropped run: its count still the tool's, in the observations, the audit or the payload.
  const q1 = imItem(1, 'FXQ02', 'Made up yes', 'Y');
  const q2 = imItem(0, 'FXQ02', 'Made up yes', 'Y', { index: 2 });
  const dropped = (n) => ({
    class: 'panel_iterations_superseded', severity: 'info', message: `Panel "VLID" iteration 1 (${n} observation${n === 1 ? '' : 's'}) was superseded by iteration 2.`,
    panel_code: 'VLID', panel_index: 1, details: { superseded_by_panel_index: 2, observation_count: n, panel_description: 'Made up form' },
  });
  const sup = (n) => imSide({ all: [IM_R, q1, q2], kept: [q2], superseded: [{ panelCode: 'VLID', panelIndex: 1, supersededBy: 2, observationCount: n }], findings: [ROUTED, dropped(n)] });
  const tests = [imTest(IM_SLOTS), imTest([['FXQ02', 3, 'Y']], { index: 2 })];
  for (const stage of ['observations', 'audit', 'payload']) {
    missingFailsAt(imRun(sup(1), sup(2), { tests, edit: (p) => (p[stage] = structuredClone(sup(1)[stage])) }), stage);
  }
});

test('information-missing-kept: a text that is not "Information missing", or a run the rows do not give, is outside the gate', () => {
  // The comment of `123` reads "Information missing." (a full stop): not the text, so the tool kept
  // it too. Both sides keep it and nothing moves; a plugin that drops it differs and is refused.
  const dot = { ...IM_DICT, comments: [[7, '123', 'Information missing.'], [7, 'Y', 'Made up yes']] };
  const d1 = imItem(0, 'FXQ01', 'Information missing.', '123');
  const kept = imSide({ all: [d1, IM_Q], kept: [d1, IM_Q] });
  const same = imRun(kept, kept, { dict: dot });
  assert.equal(same.status, 0, same.stdout + same.stderr);
  assert.match(stageOnly(same.stdout, 'observations'), missingNotHeld(0));
  const lost = imRun(kept, imSide({ all: [d1, IM_Q], kept: [IM_Q] }), { dict: dot });
  assert.equal(lost.status, 1, lost.stdout);
  assert.match(stageOnly(lost.stdout, 'observations'), missingAllowed(0));
  // The plugin's kept row with no slot of the rows behind it: the rows give no such text, so
  // nothing is in the gate and the kept row is refused.
  const bare = imRun(IM_TOOL, IM_PLUGIN, { tests: [imTest([['FXQ02', 3, 'Y']])] });
  assert.equal(bare.status, 1, bare.stdout);
  assert.match(stageOnly(bare.stdout, 'observations'), missingAllowed(0));
  // A slot the rows give, whose item the tool's `observations.all` lacks: the gate cannot be
  // worked out, and the probe fails.
  const unknown = imRun(imSide({ all: [IM_Q], kept: [IM_Q] }), imSide({ all: [IM_Q], kept: [IM_R, IM_Q] }));
  missingFailsAt(unknown, 'observations');
});

test('information-missing-kept: a kept result outside a documentation panel fails closed in the payload and FHIR', () => {
  // FXP01 is no form panel, so the kept row is a lab result and an Observation, which this rule
  // does not work out again: its probe fails there, whatever the plugin holds (not proven: the
  // shape has no row on the 20,000).
  const p1 = { ...IM_R, panelCode: 'FXP01' };
  const p2 = { ...IM_Q, panelCode: 'FXP01' };
  const tests = [imTest(IM_SLOTS, { panel: 'FXP01' })];
  const side = (kept) => {
    const s = imSide({ all: [p1, p2], kept, findings: [] });
    s.fhir.resources = [{ resourceType: 'Patient', id: 'ZZPAT1' }];
    return s;
  };
  const r = imRun(side([p2]), side([p1, p2]), { tests });
  assert.equal(r.status, 1, r.stdout);
  assert.match(stageOnly(r.stdout, 'observations'), missingNotHeld(0));
  for (const stage of ['payload', 'fhir']) assert.match(stageOnly(r.stdout, stage), missingNotHeld(1), stage);
});

test('information-missing-kept: beside format-marks on one request, each rule holds its own change, in every stage and both check blocks', () => {
  // FXP01 run 1 holds one text line FXT01 with two marks (frame 2); VLID run 1 the two coded
  // results. The plugin adds the marks finding after ROUTED (`result_format_marks`) and keeps
  // FXQ01. The check: the marked line matches once its marks are set aside, in both blocks; the
  // kept FXQ01 pairs with v1's row in the whole plugin only.
  const line = { ...lineItem(0, 'FXT01', LINE_1), paramDesc: null };
  const all = [line, IM_R, IM_Q];
  const tool = imSide({ all, kept: [line, IM_Q] });
  // A fresh finding: an earlier test edits the shared ONE_LINE in place.
  const plugin = imSide({ all, kept: [line, IM_R, IM_Q], findings: [ROUTED, marksFinding(1, ['^B', '^S'])] });
  const tv = textV1(1, 'Smear negative');
  const v1 = [tv, V_R, V_Q];
  const check = {
    tool: pairsCheck(v1, [textPaired(0, line, tv, 'mismatch', PAIRS_DIFFERS), imV1Only(0, V_R), imPaired(0, IM_Q, V_Q)]),
    plugin: pairsCheck(v1, [textPaired(0, line, tv, 'match', MARKS_ASIDE), imPaired(0, IM_R, V_R), imPaired(0, IM_Q, V_Q)]),
  };
  const alone = pairsCheck(v1, [textPaired(0, line, tv, 'match', MARKS_ASIDE), imV1Only(0, V_R), imPaired(0, IM_Q, V_Q)]);
  const rows = {
    tests: [marksTest([['FXT01', 5]]), imTest(IM_SLOTS)], texts: [marksText(2, LINE_1)],
    dict: { params: [{ code: 'FXT01', context: 0 }, ...IM_DICT.params], comments: IM_DICT.comments }, check, alone,
  };
  const r = imRun(tool, plugin, rows);
  missingPasses(r, ['observations', 'audit', 'fhir', 'check']);
  for (const stage of ['audit', 'payload', 'check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), marksAllowed(1), stage);
    assert.match(stageOnly(r.stdout, stage), marksNotHeld(0), stage);
  }
  // A wrong count of lines, the marks finding missing, a wrong count of kept results, the kept row
  // missing, or the check's kept row still only in v1: the rule that owns it fails the run.
  for (const [stage, edit, says] of [
    ['audit', (p) => (p.audit.anomalies[1].details.lines = 2), marksNotHeld(1)],
    ['payload', (p) => p.payload.data_quality.anomalies.splice(1, 1), marksNotHeld(1)],
    ['audit', (p) => (p.audit.scanned_observations = 2), missingNotHeld(1)],
    ['observations', (p) => p.observations.kept.splice(1, 1), missingNotHeld(1)],
    ['fhir', (p) => p.fhir.resources[2].item.splice(0, 1), missingNotHeld(1)],
    ['check', (p) => (p.check.results.observations[1] = imV1Only(0, V_R)), missingNotHeld(1)],
    ['check', (p) => (p.check.results.observations[0] = textPaired(0, line, tv, 'mismatch', PAIRS_DIFFERS)), marksNotHeld(1)],
  ]) {
    const bad = imRun(tool, plugin, { ...rows, edit });
    assert.equal(bad.status, 1, `${stage} ${bad.stdout}`);
    assert.match(stageOnly(bad.stdout, stage), says, stage);
  }
});

test('information-missing-kept: beside number-not-comment on one request, each rule sees the other\'s rebuild', () => {
  // VLID run 1 first, then FXP01 run 1 with FXPLT at 250, whose bytes spell `zC` (the tool read
  // 4.747e27 from the comment and raised the unrealistic-number finding). The kept row comes first,
  // so FXPLT moves from `kept[1]` to `kept[2]`: each rule's rebuild alone sees the other's change
  // at the same place, and asks the other about it.
  const plt = (value, text) => ({ ...numberSide(value, text).observations.kept[0] });
  const side = (value, text, kept, findings) => {
    const s = imSide({ all: [IM_R, IM_Q, plt(value, text)], kept: [...kept, plt(value, text)], findings });
    const n = numberSide(value, text, { findings });
    // The request's runs in the rows' order: VLID's first, then FXP01's (`TestResults[1]`).
    const coded = (o) => ({ Type: '\u0003', Code: o.paramCode, Value: o.value, RawValue: o.rawValue, ResultType: 3, IsResulted: true });
    s.request = { TestResults: [{ TESTCODE: 'VLID', ORDER: { CODE: 'VLID', ORDERS: [coded(IM_R), coded(IM_Q)] } }, ...n.request.TestResults] };
    s.payload.lab_results = n.payload.lab_results;
    s.fhir.resources.splice(1, 0, n.fhir.resources[0]);
    return s;
  };
  const tool = side(PLT_OLD, PLT_OLD_TEXT, [IM_Q], [ROUTED, TOOL_UNSET]);
  const plugin = side(PLT_NEW, '250', [IM_R, IM_Q], [ROUTED]);
  const run = (edit = () => {}) => {
    const p = structuredClone(plugin);
    edit(p);
    const d = temp();
    const stagesOf = (s) => Object.fromEntries(NUMBER_STAGES.map((n) => [n, s[n]]));
    writeFileSync(join(d, 'ts.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: stagesOf(tool) }) + '\n');
    writeFileSync(join(d, 'rs.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: stagesOf(p) }) + '\n');
    writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
    const rows = { births: [], tests: [imTest(IM_SLOTS), numberTest()], texts: [], registration: [{ REGDAT4_STATUS: regRecord([]).toString('base64') }] };
    writeFileSync(join(d, 'raw.ndjson'), JSON.stringify({ key: 'ZZFIX00001', rows }) + '\n');
    writeDict(d, [{ code: 'FXPLT', context: 2, description: 'Made up platelets', units: 'zz/L' }, ...IM_DICT.params], [[2, 'zC', 'Clumped'], ...IM_DICT.comments]);
    return compareWith(d, ownAllowed);
  };
  const r = run();
  missingPasses(r, ['observations', 'audit', 'fhir']);
  numberPasses(r);
  // The number at the tool's value, a wrong kept row, or a wrong count of kept results: the run
  // fails. FXPLT's new place in `kept` is this rule's to hold (its rebuild starts from the number
  // rule's), and the number rule's own places its own.
  for (const [stage, edit, says] of [
    ['observations', (p) => (p.observations.kept[2].value = PLT_OLD), missingNotHeld(1)],
    ['observations', (p) => (p.observations.all[2].value = PLT_OLD), numberNotHeld(1)],
    ['observations', (p) => (p.observations.kept[0].valueStr = 'Information missing.'), missingNotHeld(1)],
    ['audit', (p) => (p.audit.scanned_observations = 2), missingNotHeld(1)],
    ['audit', (p) => { p.audit.anomalies.push(structuredClone(TOOL_UNSET)); p.audit.max_severity = 'warn'; }, numberNotHeld(1)],
    ['fhir', (p) => (p.fhir.resources[1].valueQuantity.value = PLT_OLD), numberNotHeld(1)],
    ['fhir', (p) => p.fhir.resources[3].item.splice(0, 1), missingNotHeld(1)],
  ]) {
    const bad = run(edit);
    assert.equal(bad.status, 1, `${stage} ${bad.stdout}`);
    assert.match(stageOnly(bad.stdout, stage), says, stage);
  }
});

test('runs-per-order: a kept result "Information missing" is the plugin\'s, so the runs rule keeps it too', () => {
  // TWICE with a coded result FXC01 at place 1 of run 1, "Information missing", raw `123`. The tool
  // dropped it; the plugin keeps it in order 1's run, which the plugin keeps (R12: the rule's port
  // of `flatten` follows the plugin). Its lab result is the second of order 1, and its Observation
  // the second of the list. No slot of the rows gives it, so `information-missing-kept` is not in
  // the gate: the runs rule decides the whole request.
  const im = { ...runObs(1), orderIndex: 1, paramCode: 'FXC01', paramDesc: 'Made up coded', value: IM, valueStr: IM, rawValue: '123', type: '\u0003' };
  const tool = structuredClone(TWICE.tool);
  tool.observations.all.splice(1, 0, im);
  const plugin = runsSide({ all: [1, 2], kept: [1, 2], dropped: [], statuses: ['F', 'F'], results: [[1, 1], [0, 1], [2, 2]] });
  plugin.observations.all.splice(1, 0, im);
  plugin.observations.kept.splice(1, 0, im);
  plugin.audit.scanned_observations = 3;
  plugin.payload.lab_results[1] = { source_test_code: 'FXP01', obr_set_id: 1, obx_set_id: 2, observation_code: { concept_code: 'FXC01' }, result_value: IM, isolate_index: null, raw_result: { disa_type_code: 3, raw_value: '123' } };
  const obs = plugin.fhir.resources.find((x) => x.id === 'R-obs-2');
  delete obs.valueQuantity;
  Object.assign(obs, { code: { coding: [{ code: 'FXC01' }] }, identifier: [{ system: 'urn:openldr:obx-set-id', value: '2' }], valueString: IM });
  const c = { tool, plugin };
  const r = runsRun(c);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of RUNS_STAGES) {
    assert.match(stageBlock(r.stdout, stage), runsNotHeld(0), stage);
    assert.match(stageBlock(r.stdout, stage), /allowed runs-per-order: requests 1,/, stage);
  }
  // The plugin that drops it, as the tool did: the runs rule's rebuild holds it, so the run fails.
  const dropped = runsRun(c, (p) => {
    p.observations.kept.splice(1, 1);
    p.audit.scanned_observations = 2;
  });
  failsAt(dropped, 'observations');
});

test('explain: a request where the information-missing-kept rule fails names the rule and holds no value', () => {
  const out = imRun(IM_TOOL, IM_PLUGIN, { edit: (p) => (p.fhir.resources[2].item[0].answer[0].valueString = 'Zqxv'), explain: true });
  sameAsPlain(out);
  assert.equal(out.r.status, 1);
  holdsNoSecret(out.text);
  assert.doesNotMatch(out.text, /Information missing|Made up|123/i);
  assert.ok(out.rows.some((l) => l.stage === 'fhir' && l.rule === 'information-missing-kept'), out.text);
});

test('information-missing-kept: it may name the whole plugin\'s check, and not the check alone', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  writeDict(d, []);
  const ok = compareWith(d, allowedFile([{ fault: 'information-missing-kept', stage: 'check', paths: ['.passed'] }]));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const r = compareWith(d, allowedFile([{ fault: 'information-missing-kept', stage: 'check_alone', paths: ['.passed'] }]));
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /check stages cannot be allowed/);
  // The rule reads the dictionary.
  const none = folder({ now: NOW, options: OPTIONS, failed: 0 });
  const e = compareWith(none, allowedFile([{ fault: 'information-missing-kept', stage: 'observations', paths: ['.kept[#len]'] }]));
  assert.equal(e.status, 2, e.stdout);
  assert.match(e.stderr, /information-missing-kept, and .*dict\.json cannot be read/);
});

test('pairs-marks-aside: beside information-missing-kept on one request, the whole plugin\'s check holds both rebuilds', () => {
  // FXP01 run 1 holds the two lines of SWAP, the first with a mark (frames 2 and 3); VLID run 1 the
  // two coded results, FXQ01 "Information missing". The plugin adds the marks finding after ROUTED
  // and keeps FXQ01. The check: the lines pair with the marks set aside in both blocks; the kept
  // FXQ01 pairs with v1's row in the whole plugin only. The FXP01 group sorts before VLID's.
  const l1 = { ...lineItem(0, 'FXT01', 'Smear ^Bnegative'), paramDesc: null };
  const l2 = { ...lineItem(1, 'FXT01', 'Smear positive'), paramDesc: null };
  const all = [l1, l2, IM_R, IM_Q];
  const tool = imSide({ all, kept: [l1, l2, IM_Q] });
  const plugin = imSide({ all, kept: [l1, l2, IM_R, IM_Q], findings: [ROUTED, marksFinding(1, ['^B'])] });
  const pos = textV1(1, 'Smear positive');
  const neg = textV1(2, 'Smear negative');
  const v1 = [pos, neg, V_R, V_Q];
  const toolLines = [textPaired(0, l1, pos, 'mismatch', PAIRS_DIFFERS), textPaired(1, l2, neg, 'mismatch', PAIRS_DIFFERS)];
  const lines = [textPaired(0, l1, neg, 'match', MARKS_ASIDE), textPaired(1, l2, pos, 'match')];
  const check = {
    tool: pairsCheck(v1, [...toolLines, imV1Only(0, V_R), imPaired(0, IM_Q, V_Q)]),
    plugin: pairsCheck(v1, [...lines, imPaired(0, IM_R, V_R), imPaired(0, IM_Q, V_Q)]),
  };
  const alone = pairsCheck(v1, [...lines, imV1Only(0, V_R), imPaired(0, IM_Q, V_Q)]);
  const rows = {
    tests: [marksTest([['FXT01', 5], ['FXT01', 5]]), imTest(IM_SLOTS)], texts: [marksText(2, 'Smear ^Bnegative'), marksText(3, 'Smear positive')],
    dict: { params: [{ code: 'FXT01', context: 0 }, ...IM_DICT.params], comments: IM_DICT.comments }, check, alone,
  };
  const r = imRun(tool, plugin, rows);
  missingPasses(r, ['observations', 'audit', 'fhir', 'check']);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), asideAllowed(1), stage);
    assert.match(stageOnly(r.stdout, stage), asideNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), marksNotHeld(0), stage);
  }
  // The lines still the tool's pairing, or the kept row still only in v1, each with its summary
  // and verdict counted from its rows: the rule that owns it fails the whole plugin's check, and
  // the other holds.
  for (const [edit, owner, other] of [
    [(p) => (p.check = pairsCheck(v1, [...toolLines, imPaired(0, IM_R, V_R), imPaired(0, IM_Q, V_Q)])), asideNotHeld, missingNotHeld],
    [(p) => (p.check = pairsCheck(v1, [...lines, imV1Only(0, V_R), imPaired(0, IM_Q, V_Q)])), missingNotHeld, asideNotHeld],
  ]) {
    const bad = imRun(tool, plugin, { ...rows, edit });
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageOnly(bad.stdout, 'check'), owner(1));
    assert.match(stageOnly(bad.stdout, 'check'), other(0));
  }
});

// ---- panel-among-source-panels ----
//
// The check compares the source's first panel with every panel code v1 holds. Where none matches,
// the plugin tries the source's other panels, in the request's order, and takes the first that
// matches a v1 code (A24, `diff_record` in `src/check_request.rs`). The source's panels are the
// registration's test orders (bytes 187 on, 7-byte slots, the first 5 characters the code). Each row
// below is worked out by hand from that loop: the first panel against each v1 code in turn, then
// the second panel against each, and so on; equal after a trim and lower-casing. A match on a later
// panel notes a source fallback, and a v1 code after the first a v1 fallback as well.

const PANEL_ALLOWED = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault === 'panel-among-source-panels');
const panelNotHeld = (n) => new RegExp(`panel among the source's panels not held: ${n} requests`);
const panelAllowed = (n) => new RegExp(`allowed panel-among-source-panels: requests ${n}, `);
/** A registration record whose test orders are `codes`, one 7-byte slot each from byte 187. */
const panelsReg = (codes) => regRecord(codes.map((c, i) => [187 + i * 7, [...Buffer.from(c, 'latin1')]]));
const panelRow = (status, disa, v1, extra = {}) => ({ field: 'panel_code', status, disa, openldr_v1: v1, ...extra });
const NO_MATCH = { reason: 'string differs' };
const SOURCE_FALLBACK = { note: 'matched via DISA fallback candidate' };
const BOTH_FALLBACK = { note: 'matched via DISA + v1 fallback candidate' };

/** A check in the tool's form: three request fields, the panel row between two matches, and the result rows. */
function panelCheck(codes, panel, { v1 = [], rows = [], info } = {}) {
  const fields = [
    { field: 'facility_code', status: 'match', disa: 'FX001', openldr_v1: 'FX001' }, panel,
    { field: 'ward', status: 'match', disa: 'Made up ward', openldr_v1: 'Made up ward' },
    ...(info ? [info] : []),
  ];
  const count = (s) => fields.filter((x) => x.status === s).length;
  const summary = { total: fields.length, match: count('match'), mismatch: count('mismatch'), only_disa: count('only_disa'), only_v1: count('only_v1') };
  const s = pairsSummary(rows);
  const resultsPass = s.observations_mismatch + s.observations_only_v1 + s.fields_mismatch + s.fields_only_v1 === 0;
  return {
    twin_key: 'TZDISAZZFIX00001',
    v1: { found: true, all_panel_codes: codes, facility: null, ward: 'Made up ward', observations: v1 },
    request: { fields, summary },
    results: { observations: rows, summary: s },
    passed: summary.match === summary.total && resultsPass,
  };
}

// FXPAA meets neither v1 code; FXPBB, the second order, meets fxpbb, v1's first code.
const LATER = {
  orders: ['FXPAA', 'FXPBB', 'FXPCC'], codes: ['fxpbb', 'FXPCC'],
  tool: panelRow('mismatch', 'FXPAA', 'fxpbb', NO_MATCH), plugin: panelRow('match', 'FXPBB', 'fxpbb', SOURCE_FALLBACK),
};
// FXPBB meets FXPBB, v1's second code: both sides fell back.
const V1_LATER = {
  orders: ['FXPAA', 'FXPBB'], codes: ['FXPXX', 'FXPBB'],
  tool: panelRow('mismatch', 'FXPAA', 'FXPXX', NO_MATCH), plugin: panelRow('match', 'FXPBB', 'FXPBB', BOTH_FALLBACK),
};
// Outside the gate: the first panel is in v1, or no panel is.
const FIRST = { orders: ['FXPAA', 'FXPBB'], codes: ['FXPAA', 'FXPBB'], tool: panelRow('match', 'FXPAA', 'FXPAA') };
const NONE = { orders: ['FXPAA', 'FXPBB'], codes: ['FXPXX'], tool: panelRow('mismatch', 'FXPAA', 'FXPXX', NO_MATCH) };

/**
 * A made-up twin run of panel cases. Each request is { key, c, tool, rs, alone, reg, kept, v1, rows }:
 * `c` a case above, `tool`, `rs` and `alone` the three checks (the case's tool row, and its plugin
 * row in both of the plugin's, when left out), `reg` the registration record (the case's orders
 * when left out, none when null), `kept` the kept rows of both sides, `v1` v1's result rows and
 * `rows` the result rows of all three checks. `reqs`, when given, is [tool, plugin]: the request
 * stage of each side.
 */
function panelRun(requests, allowed = ownAllowed) {
  const d = temp();
  const base = (kept, request = { a: 1 }) => ({ request, observations: { kept }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } });
  const ts = [], rs = [], alone = [], raw = [];
  for (const q of requests) {
    const kept = q.kept ?? [];
    const own = panelCheck(q.c.codes, q.c.plugin ?? q.c.tool, { v1: q.v1, rows: q.rows });
    ts.push({ key: q.key, stages: { ...base(kept, q.reqs?.[0]), check: q.tool ?? panelCheck(q.c.codes, q.c.tool, { v1: q.v1, rows: q.rows }) }, check_input: { fields: {}, kept } });
    rs.push({ key: q.key, stages: { ...base(kept, q.reqs?.[1]), check: q.rs ?? own } });
    alone.push({ key: q.key, stages: { check_alone: q.alone ?? own } });
    const reg = q.reg === null ? {} : { registration: [{ REGDAT4_STATUS: (q.reg ?? panelsReg(q.c.orders)).toString('base64') }] };
    raw.push({ key: q.key, rows: { births: [], ...reg } });
  }
  const write = (name, lines) => writeFileSync(join(d, name), lines.map((l) => JSON.stringify(l) + '\n').join(''));
  write('ts.ndjson', ts);
  write('rs.ndjson', rs);
  write('rs-check.ndjson', alone);
  write('raw.ndjson', raw);
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  writeDict(d, []);
  return compareWith(d, allowed);
}

test('panel-among-source-panels: the check alone and the whole plugin take a later panel of the source that v1 holds', () => {
  const r = panelRun([{ key: 'ZZFIX00001', c: LATER }, { key: 'ZZFIX00002', c: V1_LATER }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, /requests identical: 0\n/);
  assert.match(alone, panelAllowed(2));
  assert.match(alone, panelNotHeld(0));
  assert.match(alone, /fields different: 0\n/);
  const whole = stageOnly(r.stdout, 'check');
  assert.match(whole, panelNotHeld(0));
  // Layer 3: the tool failed both on the panel and the plugin passes them. That is no failure.
  assert.match(whole, /verdict passed in both: 0\nverdict failed in both: 0\nverdict passed in the tool, failed in the plugin: 0\nverdict failed in the tool, passed in the plugin: 2\n  by request field that went from not a match to a match:\n    panel_code: 2\n/);
  assert.doesNotMatch(r.stdout, /layer 3 fails/);
  assert.doesNotMatch(r.stdout, /FXPAA|FXPBB|fxpbb|ZZFIX/);
  // Without this rule's entries the check alone may not differ from the tool.
  const without = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault !== 'panel-among-source-panels');
  const no = panelRun([{ key: 'ZZFIX00001', c: LATER }], allowedFile(without));
  assert.equal(no.status, 1, no.stdout);
  assert.match(stageOnly(no.stdout, 'check_alone'), /requests identical: 0\n[\s\S]*differs 1 of 3  \.request\.fields\[\]\.disa /);
});

test('panel-among-source-panels: a request in the gate that has not moved fails the run', () => {
  for (const c of [LATER, V1_LATER]) {
    for (const [where, other] of [['check_alone', 'check'], ['check', 'check_alone']]) {
      const old = panelCheck(c.codes, c.tool);
      const r = panelRun([{ key: 'ZZFIX00001', c, ...(where === 'check' ? { rs: old } : { alone: old }) }]);
      assert.equal(r.status, 1, r.stdout);
      assert.match(stageOnly(r.stdout, where), panelNotHeld(1), where);
      assert.match(stageOnly(r.stdout, other), panelNotHeld(0), other);
      assert.match(r.stdout, /result: FAIL/);
    }
  }
});

/** A copy of `check` with a wrong value at the place the generic `path` names, in the panel row. */
function panelWrongAt(check, path) {
  const c = structuredClone(check);
  const row = c.request.fields[1];
  if (path === '.passed') c.passed = !c.passed;
  else if (path.startsWith('.request.summary.')) c.request.summary[path.split('.').at(-1)] += 1;
  // Another of the source's panels, a v1 code it does not match, a status and a note the loop
  // does not give, and a reason on a match.
  else if (path === '.request.fields[].disa') row.disa = 'FXPCC';
  else if (path === '.request.fields[].openldr_v1') row.openldr_v1 = 'FXPCC';
  else if (path === '.request.fields[].status') row.status = 'only_disa';
  else if (path === '.request.fields[].note') row.note = 'matched via v1 fallback candidate';
  else if (path === '.request.fields[].reason') row.reason = 'string differs';
  else throw new Error(`no wrong value for ${path}`);
  return c;
}

test('panel-among-source-panels: a wrong value at each allowed path fails the run, in both check blocks', () => {
  assert.deepEqual(PANEL_ALLOWED.map((e) => e.stage), ['check_alone', 'check']);
  for (const stage of ['check_alone', 'check']) {
    const { paths } = PANEL_ALLOWED.find((e) => e.stage === stage);
    assert.deepEqual(paths, ['.passed', '.request.fields[].disa', '.request.fields[].note', '.request.fields[].openldr_v1', '.request.fields[].reason',
      '.request.fields[].status', '.request.summary.match', '.request.summary.mismatch'], stage);
    const good = panelCheck(LATER.codes, LATER.plugin);
    const requests = paths.map((p, i) => {
      const bad = panelWrongAt(good, p);
      assert.notDeepEqual(bad, good, p);
      return { key: `ZZFIX${String(i + 1).padStart(5, '0')}`, c: LATER, ...(stage === 'check' ? { rs: bad } : { alone: bad }) };
    });
    const r = panelRun(requests);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, stage), panelNotHeld(paths.length), stage);
    if (stage === 'check_alone') assert.match(stageOnly(r.stdout, stage), panelAllowed(0));
  }
});

test('panel-among-source-panels: where the first panel is in v1, or no panel is, the tool\'s row stands', () => {
  const r = panelRun([{ key: 'ZZFIX00001', c: FIRST }, { key: 'ZZFIX00002', c: NONE }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(stageOnly(r.stdout, 'check_alone'), /requests identical: 2\n/);
  assert.match(stageOnly(r.stdout, 'check_alone'), panelAllowed(0));
  // A plugin that takes the second panel anyway: outside the gate, refused, and no probe runs.
  for (const [c, moved] of [[FIRST, panelRow('match', 'FXPBB', 'FXPBB', BOTH_FALLBACK)], [NONE, panelRow('match', 'FXPBB', 'FXPXX', SOURCE_FALLBACK)]]) {
    const bad = panelRun([{ key: 'ZZFIX00001', c, alone: panelCheck(c.codes, moved) }]);
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageOnly(bad.stdout, 'check_alone'), panelAllowed(0));
    assert.match(stageOnly(bad.stdout, 'check_alone'), panelNotHeld(0));
    assert.match(stageOnly(bad.stdout, 'check_alone'), /requests identical: 0\n/);
  }
  // A request with no registration row is outside the gate too: its move is refused.
  const unread = panelRun([{ key: 'ZZFIX00001', c: LATER, reg: null }]);
  assert.equal(unread.status, 1, unread.stdout);
  assert.match(stageOnly(unread.stdout, 'check_alone'), panelAllowed(0));
});

test('panel-among-source-panels: a tool row that is not the first panel against v1\'s first code fails closed', () => {
  // The tool's row names a first panel the rows do not give: the rule cannot vouch for the rebuild.
  const odd = panelCheck(LATER.codes, panelRow('mismatch', 'FXPZZ', 'fxpbb', NO_MATCH));
  const r = panelRun([{ key: 'ZZFIX00001', c: LATER, tool: odd }]);
  assert.equal(r.status, 1, r.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), panelNotHeld(1), stage);
});

test('panel-among-source-panels: beside pairs-latest-runs on one request, each rule holds its own part', () => {
  // The panel row moves at the request level, v1's row meets the latest run at the result level,
  // and only both together pass the request: `passed` is the panel rule's, worked out from the
  // pairing rule's rows.
  const at = (panel, rows) => panelCheck(LATER.codes, panel, { v1: LATEST.v1, rows });
  const both = { key: 'ZZFIX00001', c: LATER, kept: LATEST.kept, v1: LATEST.v1, tool: at(LATER.tool, LATEST.tool()), rs: at(LATER.plugin, LATEST.plugin()), alone: at(LATER.plugin, LATEST.plugin()) };
  assert.equal(both.tool.passed, false);
  assert.equal(both.rs.passed, true);
  const r = panelRun([both]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), panelNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), pairsNotHeld(0), stage);
  }
  assert.match(stageOnly(r.stdout, 'check_alone'), panelAllowed(1));
  assert.match(stageOnly(r.stdout, 'check_alone'), pairsAllowed(1));
  assert.match(stageOnly(r.stdout, 'check_alone'), /fields different: 0\n/);
  // The results left as the tool paired them: the pairing rule fails; in the whole plugin the
  // panel rule holds its own row, summary and verdict.
  const stuck = at(LATER.plugin, LATEST.tool());
  const a = panelRun([{ ...both, rs: stuck, alone: stuck }]);
  assert.equal(a.status, 1, a.stdout);
  assert.match(stageOnly(a.stdout, 'check'), pairsNotHeld(1));
  assert.match(stageOnly(a.stdout, 'check'), panelNotHeld(0));
  // In the check alone the panel rule's `passed` is worked out from the pairing rule's rows, so the
  // stuck pairing fails it there too.
  assert.match(stageOnly(a.stdout, 'check_alone'), panelNotHeld(1));
  // The panel row left as the tool's: the panel rule fails in both blocks, the pairing rule holds.
  const old = at(LATER.tool, LATEST.plugin());
  const b = panelRun([{ ...both, rs: old, alone: old }]);
  assert.equal(b.status, 1, b.stdout);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(b.stdout, stage), panelNotHeld(1), stage);
    assert.match(stageOnly(b.stdout, stage), pairsNotHeld(0), stage);
  }
});

test('panel-among-source-panels: in the whole plugin the request summary counts every row the plugin moved', () => {
  // The whole plugin also moved `clinical_info` to a match, as frame 11 does there, its request
  // stage holding the diagnosis text that fix gives: the summary is shared, and the panel rule
  // counts it from the plugin's own rows.
  const info = (status) => ({ field: 'clinical_info', status, disa: status === 'match' ? 'Cough' : null, openldr_v1: 'Cough', ...(status === 'match' ? { reason: 'substring match' } : {}) });
  const tool = panelCheck(LATER.codes, LATER.tool, { info: info('only_v1') });
  const plugin = panelCheck(LATER.codes, LATER.plugin, { info: info('match') });
  const alone = panelCheck(LATER.codes, LATER.plugin, { info: info('only_v1') });
  const reqs = [{ ClinicalDiagnosisText: null }, { ClinicalDiagnosisText: 'Cough' }];
  const r = panelRun([{ key: 'ZZFIX00001', c: LATER, tool, rs: plugin, alone, reqs }]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  // The request block differs at the diagnosis text, which no entry allows here; this rule holds.
  assert.match(stageOnly(r.stdout, 'request'), /differs 1 of 1  \.ClinicalDiagnosisText /);
  assert.match(stageOnly(r.stdout, 'check'), panelNotHeld(0));
  assert.match(stageOnly(r.stdout, 'check_alone'), panelAllowed(1));
  // A summary that does not count the plugin's own rows fails it.
  const bad = structuredClone(plugin);
  bad.request.summary.match -= 1;
  bad.request.summary.only_v1 += 1;
  const f = panelRun([{ key: 'ZZFIX00001', c: LATER, tool, rs: bad, alone, reqs }]);
  assert.equal(f.status, 1, f.stdout);
  assert.match(stageOnly(f.stdout, 'check'), panelNotHeld(1));
});

test('panel-among-source-panels: it may name a check stage, and explain names the rule and no code', () => {
  for (const stage of ['check', 'check_alone']) {
    const r = panelRun([{ key: 'ZZFIX00001', c: LATER }], allowedFile([{ fault: 'panel-among-source-panels', stage, paths: ['.passed'] }]));
    assert.notEqual(r.status, 2, r.stderr);
    assert.doesNotMatch(r.stderr, /cannot be allowed/);
  }
  // The explain file of a probe that failed.
  const old = panelCheck(LATER.codes, LATER.tool);
  const run = (() => {
    const out = temp();
    const base = { request: { a: 1 }, observations: { kept: [] }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } };
    const line = (stages, extra = {}) => JSON.stringify({ key: 'ZZFIX00001', stages, ...extra }) + '\n';
    writeFileSync(join(out, 'ts.ndjson'), line({ ...base, check: old }, { check_input: { fields: {}, kept: [] } }));
    writeFileSync(join(out, 'rs.ndjson'), line({ ...base, check: old }));
    writeFileSync(join(out, 'rs-check.ndjson'), line({ check_alone: panelCheck(LATER.codes, LATER.plugin) }));
    writeFileSync(join(out, 'raw.ndjson'), JSON.stringify({ key: 'ZZFIX00001', rows: { births: [], registration: [{ REGDAT4_STATUS: panelsReg(LATER.orders).toString('base64') }] } }) + '\n');
    writeFileSync(join(out, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
    writeDict(out, []);
    return out;
  })();
  const ex = explained(run);
  assert.ok(ex.rows.some((l) => l.stage === 'check' && l.rule === 'panel-among-source-panels'), ex.text);
  assert.equal(ex.last.summary.lines.check['panel-among-source-panels'], 1);
  assert.equal(ex.plain.stdout, ex.r.stdout);
  assert.doesNotMatch(ex.text, /FXPAA|FXPBB|fxpbb|ZZFIX/);
});

/** A copy of `check` with a wrong value at `path` on a request row other than the panel row. */
function otherRowWrongAt(check, path) {
  const c = structuredClone(check);
  const [facility, , ward] = c.request.fields;
  if (path === '.request.fields[].disa') ward.disa = 'Other made up ward';
  else if (path === '.request.fields[].openldr_v1') facility.openldr_v1 = 'FX009';
  else if (path === '.request.fields[].note') ward.note = 'matched via DISA fallback candidate';
  else if (path === '.request.fields[].reason') facility.reason = 'substring match';
  else if (path === '.request.fields[].status') {
    // A status that differs, with the summary and the verdict its own rows give.
    ward.status = 'mismatch';
    c.request.summary.match -= 1;
    c.request.summary.mismatch += 1;
    c.passed = false;
  } else throw new Error(`no wrong value for ${path}`);
  return c;
}

test('panel-among-source-panels: a wrong value on another request row of a gated request fails the run, in both check blocks', () => {
  const paths = ['.request.fields[].disa', '.request.fields[].openldr_v1', '.request.fields[].note', '.request.fields[].reason', '.request.fields[].status'];
  for (const stage of ['check_alone', 'check']) {
    const good = panelCheck(LATER.codes, LATER.plugin);
    const requests = paths.map((p, i) => {
      const bad = otherRowWrongAt(good, p);
      assert.notDeepEqual(bad, good, p);
      return { key: `ZZFIX${String(i + 1).padStart(5, '0')}`, c: LATER, ...(stage === 'check' ? { rs: bad } : { alone: bad }) };
    });
    const r = panelRun(requests);
    assert.equal(r.status, 1, stage + r.stdout);
    assert.match(stageOnly(r.stdout, stage), panelNotHeld(paths.length), stage);
    if (stage === 'check_alone') assert.match(stageOnly(r.stdout, stage), panelAllowed(0));
    assert.match(r.stdout, /result: FAIL/);
  }
});

test('panel-among-source-panels: in the whole plugin another row may move only where the plugin\'s own request moved its source', () => {
  // The ward row reads `WardClinic`. Where the plugin's request stage holds another ward than the
  // tool's, a fix of the decoder moved it, and the row is that fix's; its v1 column is still the
  // tool's. Where the request stage holds the same ward, the row must be the tool's.
  const moved = otherRowWrongAt(panelCheck(LATER.codes, LATER.plugin), '.request.fields[].disa');
  const d = temp();
  const base = (ward) => ({ request: { WardClinic: ward }, observations: { kept: [] }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } });
  const write = (rsWard, rs) => {
    const line = (stages, extra = {}) => JSON.stringify({ key: 'ZZFIX00001', stages, ...extra }) + '\n';
    writeFileSync(join(d, 'ts.ndjson'), line({ ...base('Made up ward'), check: panelCheck(LATER.codes, LATER.tool) }, { check_input: { fields: {}, kept: [] } }));
    writeFileSync(join(d, 'rs.ndjson'), line({ ...base(rsWard), check: rs }));
    writeFileSync(join(d, 'rs-check.ndjson'), line({ check_alone: panelCheck(LATER.codes, LATER.plugin) }));
    writeFileSync(join(d, 'raw.ndjson'), JSON.stringify({ key: 'ZZFIX00001', rows: { births: [], registration: [{ REGDAT4_STATUS: panelsReg(LATER.orders).toString('base64') }] } }) + '\n');
    writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
    writeDict(d, []);
    return compareWith(d, ownAllowed);
  };
  // The request stage differs at the ward (the request block fails for it, this rule does not).
  const ok = write('Other made up ward', moved);
  assert.match(stageOnly(ok.stdout, 'check'), panelNotHeld(0));
  // The same ward on both sides: the moved row is wrong.
  const bad = write('Made up ward', moved);
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(stageOnly(bad.stdout, 'check'), panelNotHeld(1));
  // A moved source never moves v1's column.
  const v1 = otherRowWrongAt(moved, '.request.fields[].openldr_v1');
  const v = write('Other made up ward', v1);
  assert.match(stageOnly(v.stdout, 'check'), panelNotHeld(1));
});

// ---- yen-and-spaces ----
//
// Made-up texts. `\` is U+005C and `¥` U+00A5. Where the check's loose text comparison finds no
// match as stored (and, in a text line, none with the format marks set aside), it tries once more
// with v1's yen sign read as a backslash and each run of two or more spaces read as one, and takes
// that only on a match (catalogue A25). It does so in a text line's `result` and `text_value`
// (`check_field` in `src/check_results.rs`) and in the request field `clinical_info` (`diff_record`
// in `src/check_request.rs`). Every row below is worked out by hand from those: the fields as in
// the format-marks tests (`result` and `text_value` with one candidate a side, the description the
// code), and `clinical_info` from its four candidates in order, the first match kept. The check
// has the panel row of `panelCheck`, a match, and the `clinical_info` row where a case has one.

const YEN_ALLOWED = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault === 'yen-and-spaces');
const yenNotHeld = (n) => new RegExp(`yen sign and runs of spaces read not held: ${n} requests`);
const yenAllowed = (n) => new RegExp(`allowed yen-and-spaces: requests ${n}, `);
const YEN_EQUAL = 'equal once a yen sign or a run of spaces is set aside';
const YEN_SIGN = '¥';
// One panel, in the source and in v1: outside the panel rule's gate.
const ONE_PANEL = { orders: ['FXP01'], codes: ['FXP01'], tool: panelRow('match', 'FXP01', 'FXP01') };
const infoRow = (status, disa, v1, extra = {}) => ({ field: 'clinical_info', status, disa, openldr_v1: v1, ...extra });
/** The request JSON `clinical_info` reads: the notes `notes`, the other three texts null. */
const notesOf = (notes, rest = {}) => ({ Notes: notes, NotesText: null, ClinicalDiagnosis: null, ClinicalDiagnosisText: null, ...rest });

/**
 * A check of case `c` in the tool's form, for `side` 'tool' or 'plugin'. A case is { panel, kept,
 * v1, fields, tool, plugin }: the panel case (ONE_PANEL when left out), the kept rows, v1's rows,
 * the request JSON, and for each side a function giving { rows, info }, the result rows and the
 * `clinical_info` row (none when left out).
 */
function yenCheck(c, side) {
  const panel = c.panel ?? ONE_PANEL;
  const s = c[side]();
  return panelCheck(panel.codes, side === 'tool' ? panel.tool : panel.plugin ?? panel.tool, { v1: c.v1 ?? [], rows: s.rows ?? [], info: s.info });
}

/**
 * A made-up twin run of yen-and-spaces cases. Each request is { key, c, tool, rs, alone }: `c` a
 * case, `tool`, `rs` and `alone` the three checks (the case's tool side, and its plugin side in both
 * of the plugin's, when left out). Both request stages and `check_input.fields` hold the case's
 * request JSON; the registration orders the case's panels.
 */
function yenDir(requests) {
  const d = temp();
  const ts = [], rs = [], alone = [], raw = [];
  for (const q of requests) {
    const kept = q.c.kept ?? [];
    const fields = q.c.fields ?? notesOf(null);
    const base = { request: fields, observations: { kept }, audit: { anomalies: [] }, payload: { p: 'x' }, fhir: { resources: [] } };
    const own = yenCheck(q.c, 'plugin');
    ts.push({ key: q.key, stages: { ...base, check: q.tool ?? yenCheck(q.c, 'tool') }, check_input: { fields, kept } });
    rs.push({ key: q.key, stages: { ...base, check: q.rs ?? own } });
    alone.push({ key: q.key, stages: { check_alone: q.alone ?? own } });
    raw.push({ key: q.key, rows: { births: [], registration: [{ REGDAT4_STATUS: panelsReg((q.c.panel ?? ONE_PANEL).orders).toString('base64') }] } });
  }
  const write = (name, lines) => writeFileSync(join(d, name), lines.map((l) => JSON.stringify(l) + '\n').join(''));
  write('ts.ndjson', ts);
  write('rs.ndjson', rs);
  write('rs-check.ndjson', alone);
  write('raw.ndjson', raw);
  writeFileSync(join(d, 'run.json'), JSON.stringify({ now: NOW, options: OPTIONS, failed: 0 }) + '\n');
  writeDict(d, []);
  return d;
}
const yenRun = (requests, allowed = ownAllowed) => compareWith(yenDir(requests), allowed);

// A text line holding a backslash, v1's line a yen sign there: a mismatch as stored, a match read.
const Y1 = textKept(0, '1\\2');
const YV1 = textV1(1, `1${YEN_SIGN}2`);
const YEN_LINE = {
  kept: [Y1], v1: [YV1],
  tool: () => ({ rows: [textPaired(0, Y1, YV1, 'mismatch', PAIRS_DIFFERS)] }),
  plugin: () => ({ rows: [textPaired(0, Y1, YV1, 'match', YEN_EQUAL)] }),
};
// A text line with runs of spaces that v1 holds as single spaces.
const SP = textKept(0, 'Cells  seen   here');
const SPV = textV1(1, 'Cells seen here');
const SPACES = {
  kept: [SP], v1: [SPV],
  tool: () => ({ rows: [textPaired(0, SP, SPV, 'mismatch', PAIRS_DIFFERS)] }),
  plugin: () => ({ rows: [textPaired(0, SP, SPV, 'match', YEN_EQUAL)] }),
};
// The clinical-info shape: the yen sign is v1's last character and a space follows it.
const INFO_V1 = `Word${YEN_SIGN} `;
const INFO = {
  fields: notesOf('Word\\'),
  tool: () => ({ info: infoRow('mismatch', 'Word\\', INFO_V1, { reason: PAIRS_DIFFERS }) }),
  plugin: () => ({ info: infoRow('match', 'Word\\', INFO_V1, { reason: YEN_EQUAL }) }),
};
// A short-text result (type 4), no text line, holding a backslash where v1 holds a yen sign (the
// yen try reaches every loose result text, catalogue A25): `result` matches once read,
// `coded_value` is only in the source, so the row is only in the source.
const YC = textKept(0, '1\\2', '\u0004');
const YEN_CODED = {
  kept: [YC], v1: [YV1],
  tool: () => ({ rows: [textPaired(0, YC, YV1, 'mismatch', PAIRS_DIFFERS)] }),
  plugin: () => ({ rows: [textPaired(0, YC, YV1, 'match', YEN_EQUAL)] }),
};
// The real clinical-info shape: the notes are empty, so the first pair is only in v1 with its
// source printed empty; the notes text matches once v1's yen sign is read.
const INFO_ONLY_V1 = {
  fields: notesOf(null, { NotesText: 'Word\\' }),
  tool: () => ({ info: infoRow('only_v1', null, INFO_V1) }),
  plugin: () => ({ info: infoRow('match', 'Word\\', INFO_V1, { reason: YEN_EQUAL, note: 'matched via DISA fallback candidate' }) }),
};
// Both on one request: every path the rule allows moves.
const YEN_BOTH = {
  ...YEN_LINE, fields: INFO.fields,
  tool: () => ({ ...YEN_LINE.tool(), ...INFO.tool() }),
  plugin: () => ({ ...YEN_LINE.plugin(), ...INFO.plugin() }),
};

test('yen-and-spaces: the check alone and the whole plugin read v1\'s yen sign as a backslash and runs of spaces as one', () => {
  const requests = [{ key: 'ZZFIX00001', c: YEN_LINE }, { key: 'ZZFIX00002', c: SPACES }, { key: 'ZZFIX00003', c: INFO }, { key: 'ZZFIX00004', c: YEN_BOTH },
    { key: 'ZZFIX00005', c: YEN_CODED }, { key: 'ZZFIX00006', c: INFO_ONLY_V1 }];
  const r = yenRun(requests);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, /requests identical: 0\n/);
  assert.match(alone, yenAllowed(6));
  assert.match(alone, yenNotHeld(0));
  assert.match(alone, /fields different: 0\n/);
  for (const other of [marksAllowed(0), asideAllowed(0), pairsAllowed(0), panelAllowed(0)]) assert.match(alone, other);
  const whole = stageOnly(r.stdout, 'check');
  assert.match(whole, yenNotHeld(0));
  assert.match(whole, /verdict passed in both: 0\nverdict failed in both: 0\nverdict passed in the tool, failed in the plugin: 0\nverdict failed in the tool, passed in the plugin: 6\n/);
  assert.match(whole, /    clinical_info: 3\n/);
  assert.doesNotMatch(r.stdout, /layer 3 fails/);
  assert.doesNotMatch(r.stdout, /Word|Cells|ZZFIX/);
  // Without this rule's entries the check alone may not differ from the tool.
  const without = JSON.parse(readFileSync(ownAllowed, 'utf8')).filter((e) => e.fault !== 'yen-and-spaces');
  const no = yenRun(requests, allowedFile(without));
  assert.equal(no.status, 1, no.stdout);
  assert.match(stageOnly(no.stdout, 'check_alone'), /requests identical: 0\n/);
  assert.match(stageOnly(no.stdout, 'check_alone'), /differs 3 of 3  \.request\.fields\[\]\.reason /);
});

test('yen-and-spaces: a request in the gate that has not moved fails the run', () => {
  for (const c of [YEN_LINE, SPACES, INFO, YEN_CODED, INFO_ONLY_V1]) {
    for (const [where, other] of [['check_alone', 'check'], ['check', 'check_alone']]) {
      const old = yenCheck(c, 'tool');
      const r = yenRun([{ key: 'ZZFIX00001', c, ...(where === 'check' ? { rs: old } : { alone: old }) }]);
      assert.equal(r.status, 1, r.stdout);
      assert.match(stageOnly(r.stdout, where), yenNotHeld(1), where);
      assert.match(stageOnly(r.stdout, other), yenNotHeld(0), other);
      assert.match(r.stdout, /result: FAIL/);
    }
  }
});

/** A copy of `check` with a wrong value at the place the generic `path` names: in the first result row, or the `clinical_info` row. */
function yenWrongAt(check, path) {
  const c = structuredClone(check);
  const row = c.results.observations[0];
  const info = c.request.fields.find((x) => x.field === 'clinical_info');
  const m = path.match(/^\.(results\.observations|request\.fields)\[\]\.(.*)$/);
  if (path === '.passed') c.passed = !c.passed;
  else if (path.startsWith('.results.summary.')) c.results.summary[path.split('.').at(-1)] += 1;
  else if (path.startsWith('.request.summary.')) c.request.summary[path.split('.').at(-1)] += 1;
  else if (m[1] === 'results.observations' && m[2] === 'status') row.status = 'mismatch';
  else if (m[1] === 'results.observations' && m[2] === 'fields[].status') row.fields[0].status = 'mismatch';
  else if (m[1] === 'results.observations' && m[2] === 'fields[].reason') row.fields[0].reason = 'substring match once a yen sign or a run of spaces is set aside';
  // Another candidate, a note, a reason and a status the loop does not give.
  else if (m[2] === 'disa') info.disa = 'Other made up text';
  else if (m[2] === 'note') info.note = 'matched via DISA fallback candidate';
  else if (m[2] === 'reason') info.reason = 'substring match once a yen sign or a run of spaces is set aside';
  else if (m[2] === 'status') info.status = 'only_disa';
  else throw new Error(`no wrong value for ${path}`);
  return c;
}

test('yen-and-spaces: a wrong value at each allowed path fails the run, in both check blocks', () => {
  assert.deepEqual(YEN_ALLOWED.map((e) => e.stage), ['check_alone', 'check']);
  for (const stage of ['check_alone', 'check']) {
    const { paths } = YEN_ALLOWED.find((e) => e.stage === stage);
    assert.equal(paths.length, 16, stage);
    const good = yenCheck(YEN_BOTH, 'plugin');
    const requests = paths.map((p, i) => {
      const bad = yenWrongAt(good, p);
      assert.notDeepEqual(bad, good, p);
      return { key: `ZZFIX${String(i + 1).padStart(5, '0')}`, c: YEN_BOTH, ...(stage === 'check' ? { rs: bad } : { alone: bad }) };
    });
    const r = yenRun(requests);
    assert.equal(r.status, 1, r.stdout);
    assert.match(stageOnly(r.stdout, stage), yenNotHeld(paths.length), stage);
    if (stage === 'check_alone') assert.match(stageOnly(r.stdout, stage), yenAllowed(0));
  }
});

test('yen-and-spaces: the source\'s yen sign or another character is outside the gate and may not move', () => {
  // Each moves the way reading a yen sign would: refused, and nothing is in the gate.
  const line = (s, v, type) => {
    const o = textKept(0, s, type);
    const r = textV1(1, v);
    return { kept: [o], v1: [r], tool: () => ({ rows: [textPaired(0, o, r, 'mismatch', PAIRS_DIFFERS)] }), plugin: () => ({ rows: [textPaired(0, o, r, 'match', YEN_EQUAL)] }) };
  };
  const info = (s, v) => ({
    fields: notesOf(s), tool: () => ({ info: infoRow('mismatch', s, v, { reason: PAIRS_DIFFERS }) }), plugin: () => ({ info: infoRow('match', s, v, { reason: YEN_EQUAL }) }),
  });
  const cases = [
    line(`1${YEN_SIGN}2`, '1\\2'), line('a?b', 'aºb'), line(`1${YEN_SIGN}2`, '1\\2', '\u0004'),
    info(`1${YEN_SIGN}2`, '1\\2'), info('a?b', 'aºb'),
  ];
  for (const c of cases) {
    const r = yenRun([{ key: 'ZZFIX00001', c: { ...c, plugin: c.tool }, alone: yenCheck(c, 'plugin') }]);
    assert.equal(r.status, 1, r.stdout);
    const alone = stageOnly(r.stdout, 'check_alone');
    assert.match(alone, yenAllowed(0));
    assert.match(alone, yenNotHeld(0));
    assert.match(alone, /requests identical: 0\n/);
  }
});

test('yen-and-spaces: in the gate, where the second try does not match, the tool\'s rows stand', () => {
  // v1 holds a yen sign, but `1\\3` is not `1\\2`; v1 holds a run of spaces, but other words.
  const o = textKept(0, '1\\2');
  const v = textV1(1, `1${YEN_SIGN}3`);
  const NO_LINE = { kept: [o], v1: [v], tool: () => ({ rows: [textPaired(0, o, v, 'mismatch', PAIRS_DIFFERS)] }) };
  NO_LINE.plugin = NO_LINE.tool;
  const NO_INFO = { fields: notesOf('Plain words'), tool: () => ({ info: infoRow('mismatch', 'Plain words', 'Other  words', { reason: PAIRS_DIFFERS }) }) };
  NO_INFO.plugin = NO_INFO.tool;
  const r = yenRun([{ key: 'ZZFIX00001', c: NO_LINE }, { key: 'ZZFIX00002', c: NO_INFO }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(stageOnly(r.stdout, 'check_alone'), /requests identical: 2\n/);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), yenNotHeld(0), stage);
  // A plugin that passes them anyway: refused, and the probe fails, in both blocks.
  const movedLine = { ...NO_LINE, plugin: () => ({ rows: [textPaired(0, o, v, 'match', YEN_EQUAL)] }) };
  const movedInfo = { ...NO_INFO, plugin: () => ({ info: infoRow('match', 'Plain words', 'Other  words', { reason: YEN_EQUAL }) }) };
  for (const c of [movedLine, movedInfo]) {
    for (const where of ['check_alone', 'check']) {
      const moved = yenCheck(c, 'plugin');
      const bad = yenRun([{ key: 'ZZFIX00001', c: { ...c, plugin: c.tool }, ...(where === 'check' ? { rs: moved } : { alone: moved }) }]);
      assert.equal(bad.status, 1, bad.stdout);
      assert.match(stageOnly(bad.stdout, where), yenNotHeld(1), where);
      assert.match(stageOnly(bad.stdout, where), yenAllowed(0), where);
    }
  }
});

test('yen-and-spaces: a clinical_info that matches as stored on a later candidate is the tool\'s', () => {
  // The notes would meet v1 once its yen sign is read, but the diagnosis text, a later candidate,
  // matches as stored: the second try never runs, and the row is the tool's, note and all.
  const v = `1${YEN_SIGN}2`;
  const LATER_INFO = {
    fields: notesOf('1\\2', { ClinicalDiagnosisText: v }),
    tool: () => ({ info: infoRow('match', v, v, { note: 'matched via DISA fallback candidate' }) }),
  };
  LATER_INFO.plugin = LATER_INFO.tool;
  const r = yenRun([{ key: 'ZZFIX00001', c: LATER_INFO }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(stageOnly(r.stdout, 'check_alone'), /requests identical: 1\n/);
  // The first candidate read, as a per-pair second try would give: refused, and the probe fails.
  const pair = { ...LATER_INFO, plugin: () => ({ info: infoRow('match', '1\\2', v, { reason: YEN_EQUAL }) }) };
  const bad = yenRun([{ key: 'ZZFIX00001', c: LATER_INFO, alone: yenCheck(pair, 'plugin') }]);
  assert.equal(bad.status, 1, bad.stdout);
  assert.match(stageOnly(bad.stdout, 'check_alone'), yenNotHeld(1));
  // The second try keeps the first pair that matches, with its note.
  const TEXT = {
    fields: notesOf('Other', { NotesText: 'a  b' }),
    tool: () => ({ info: infoRow('mismatch', 'Other', 'a b', { reason: PAIRS_DIFFERS }) }),
    plugin: () => ({ info: infoRow('match', 'a  b', 'a b', { reason: YEN_EQUAL, note: 'matched via DISA fallback candidate' }) }),
  };
  const ok = yenRun([{ key: 'ZZFIX00001', c: TEXT }]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(stageOnly(ok.stdout, 'check_alone'), yenAllowed(1));
});

test('yen-and-spaces: a tool clinical_info row that its own inputs do not give fails closed', () => {
  // The tool's row names a candidate the request JSON does not hold: the rule cannot vouch for it.
  const odd = yenCheck({ ...INFO, tool: () => ({ info: infoRow('mismatch', 'Made up other', INFO_V1, { reason: PAIRS_DIFFERS }) }) }, 'tool');
  const r = yenRun([{ key: 'ZZFIX00001', c: INFO, tool: odd }]);
  assert.equal(r.status, 1, r.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), yenNotHeld(1), stage);
});

test('yen-and-spaces: the pairing does not read the yen sign', () => {
  // Today's pairing gives `1\\2` v1's first line, `Same`, and `Same` the second; neither matches,
  // with or without the yen sign read. The group is in the gate and the tool's pairing stands.
  const a = textKept(0, '1\\2');
  const b = textKept(1, 'Same');
  const same = textV1(1, 'Same');
  const yen = textV1(2, `1${YEN_SIGN}2`);
  const Q4 = {
    kept: [a, b], v1: [same, yen],
    tool: () => ({ rows: [textPaired(0, a, same, 'mismatch', PAIRS_DIFFERS), textPaired(1, b, yen, 'mismatch', PAIRS_DIFFERS)] }),
  };
  Q4.plugin = Q4.tool;
  const r = yenRun([{ key: 'ZZFIX00001', c: Q4 }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(stageOnly(r.stdout, 'check_alone'), /requests identical: 1\n/);
  // A plugin that pairs each line with its own v1 line, as a match test that read the yen sign would.
  const swapped = yenCheck({ ...Q4, plugin: () => ({ rows: [textPaired(0, a, yen, 'match', YEN_EQUAL), textPaired(1, b, same, 'match')] }) }, 'plugin');
  for (const where of ['check_alone', 'check']) {
    const bad = yenRun([{ key: 'ZZFIX00001', c: Q4, ...(where === 'check' ? { rs: swapped } : { alone: swapped }) }]);
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(stageOnly(bad.stdout, where), yenNotHeld(1), where);
    assert.match(stageOnly(bad.stdout, where), yenAllowed(0), where);
  }
});

test('yen-and-spaces: beside format-marks and pairs-marks-aside on one request, each rule holds its own group', () => {
  // FXT01: a mid-line mark (`format-marks`). FXT03: the real shape of `pairs-marks-aside`. FXT05: a
  // line v1 holds with a yen sign (this rule). FXT07: a marked line with a yen sign, in both the
  // marks gate and this one; `format-marks` comes first in the file and allows it. The groups sort
  // FXT01, FXT03, FXT05, FXT07.
  const inGroup = (c, param) => ({ kept: c.kept.map((o) => ({ ...o, paramCode: param })), v1: c.v1.map((x) => ({ ...x, paramCode: param })) });
  const real = inGroup(REAL, 'FXT03');
  const yen = inGroup(YEN_LINE, 'FXT05');
  const mk = textKept(0, '^B1\\2');
  const marked = inGroup({ kept: [mk], v1: [YV1] }, 'FXT07');
  const markedRows = (status, reason) => inParam([textPaired(0, mk, YV1, status, reason)], 'FXT07');
  const MIX = {
    kept: [S1, ...real.kept, ...yen.kept, ...marked.kept], v1: [textV1(1, 'Smear negative'), ...real.v1, ...yen.v1, ...marked.v1],
    tool: () => ({ rows: [...SMEAR.tool(), ...inParam(REAL.tool(), 'FXT03'), ...inParam(YEN_LINE.tool().rows, 'FXT05'), ...markedRows('mismatch', PAIRS_DIFFERS)] }),
    plugin: () => ({ rows: [...SMEAR.plugin(), ...inParam(REAL.plugin(), 'FXT03'), ...inParam(YEN_LINE.plugin().rows, 'FXT05'), ...markedRows('match', YEN_EQUAL)] }),
  };
  const r = yenRun([{ key: 'ZZFIX00001', c: MIX }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    for (const probe of [marksNotHeld(0), asideNotHeld(0), yenNotHeld(0), pairsNotHeld(0)]) assert.match(stageOnly(r.stdout, stage), probe, stage);
  }
  const alone = stageOnly(r.stdout, 'check_alone');
  for (const allowed of [marksAllowed(1), asideAllowed(1), yenAllowed(1)]) assert.match(alone, allowed);
  assert.match(alone, /fields different: 0\n/);
  // The plugin wrong in one group: the rule that owns it fails the run. In the whole plugin's check
  // the others hold, each over its own groups; in the check alone each probe holds every field the
  // rebuild of all moves, so there the others fail too and are not asserted.
  const rows = (smear, rl, y, m) => ({ rows: [...smear, ...inParam(rl, 'FXT03'), ...inParam(y, 'FXT05'), ...m] });
  const cases = [
    [rows(SMEAR.tool(), REAL.plugin(), YEN_LINE.plugin().rows, markedRows('match', YEN_EQUAL)), marksNotHeld, [asideNotHeld, yenNotHeld]],
    [rows(SMEAR.plugin(), REAL.tool(), YEN_LINE.plugin().rows, markedRows('match', YEN_EQUAL)), asideNotHeld, [yenNotHeld]],
    [rows(SMEAR.plugin(), REAL.plugin(), YEN_LINE.tool().rows, markedRows('match', YEN_EQUAL)), yenNotHeld, [marksNotHeld, asideNotHeld]],
    [rows(SMEAR.plugin(), REAL.plugin(), YEN_LINE.plugin().rows, markedRows('mismatch', PAIRS_DIFFERS)), yenNotHeld, [asideNotHeld]],
  ];
  for (const where of ['check_alone', 'check']) {
    for (const [side, owner, others] of cases) {
      const check = yenCheck({ ...MIX, plugin: () => side }, 'plugin');
      const bad = yenRun([{ key: 'ZZFIX00001', c: MIX, ...(where === 'check' ? { rs: check } : { alone: check }) }]);
      assert.equal(bad.status, 1, bad.stdout);
      assert.match(stageOnly(bad.stdout, where), owner(1), where);
      if (where === 'check') for (const o of others) assert.match(stageOnly(bad.stdout, where), o(0), where);
    }
  }
});

test('yen-and-spaces: beside panel-among-source-panels on one request, both rules hold the request rows', () => {
  // The panel row and `clinical_info` both move in the check alone: each rule's rebuild holds both,
  // and the request summary is counted from both.
  const BOTH = { ...INFO, panel: LATER };
  assert.equal(yenCheck(BOTH, 'tool').passed, false);
  assert.equal(yenCheck(BOTH, 'plugin').passed, true);
  const r = yenRun([{ key: 'ZZFIX00001', c: BOTH }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), panelNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), yenNotHeld(0), stage);
  }
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, panelAllowed(1));
  assert.match(alone, yenAllowed(1));
  assert.match(alone, /fields different: 0\n/);
  // `clinical_info` left as the tool's: this rule fails in both blocks; in the whole plugin the
  // panel rule holds its own row, summary and verdict.
  const stuck = panelCheck(LATER.codes, LATER.plugin, { info: INFO.tool().info });
  const a = yenRun([{ key: 'ZZFIX00001', c: BOTH, rs: stuck, alone: stuck }]);
  assert.equal(a.status, 1, a.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(a.stdout, stage), yenNotHeld(1), stage);
  assert.match(stageOnly(a.stdout, 'check'), panelNotHeld(0));
  assert.match(stageOnly(a.stdout, 'check_alone'), panelNotHeld(1));
  // The panel row left as the tool's: the panel rule fails in both blocks; in the whole plugin this
  // rule holds its own row and the summary counted from the plugin's rows.
  const old = panelCheck(LATER.codes, LATER.tool, { info: INFO.plugin().info });
  const b = yenRun([{ key: 'ZZFIX00001', c: BOTH, rs: old, alone: old }]);
  assert.equal(b.status, 1, b.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(b.stdout, stage), panelNotHeld(1), stage);
  assert.match(stageOnly(b.stdout, 'check'), yenNotHeld(0));
});

test('panel-among-source-panels: beside a yen result group on one request, each rule holds its own part', () => {
  // The panel row moves at the request level and the line matches once v1's yen sign is read as a
  // backslash at the result level; only both together pass the request.
  const BOTH = { ...YEN_LINE, panel: LATER };
  assert.equal(yenCheck(BOTH, 'tool').passed, false);
  assert.equal(yenCheck(BOTH, 'plugin').passed, true);
  const r = yenRun([{ key: 'ZZFIX00001', c: BOTH }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), panelNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), yenNotHeld(0), stage);
  }
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, panelAllowed(1));
  assert.match(alone, yenAllowed(1));
  assert.match(alone, /fields different: 0\n/);
  // The line left as the tool's, a mismatch: this rule fails in both blocks. In the check alone the
  // panel rule's `passed` is worked out from the yen rule's rows, so it fails there too.
  const stuck = panelCheck(LATER.codes, LATER.plugin, { v1: BOTH.v1, rows: YEN_LINE.tool().rows });
  const a = yenRun([{ key: 'ZZFIX00001', c: BOTH, rs: stuck, alone: stuck }]);
  assert.equal(a.status, 1, a.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(a.stdout, stage), yenNotHeld(1), stage);
  assert.match(stageOnly(a.stdout, 'check_alone'), panelNotHeld(1));
  // The panel row left as the tool's: the panel rule fails in both blocks.
  const old = panelCheck(LATER.codes, LATER.tool, { v1: BOTH.v1, rows: YEN_LINE.plugin().rows });
  const b = yenRun([{ key: 'ZZFIX00001', c: BOTH, rs: old, alone: old }]);
  assert.equal(b.status, 1, b.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(b.stdout, stage), panelNotHeld(1), stage);
});

test('panel-among-source-panels: beside a marks-aside group on one request, each rule holds its own part', () => {
  // The panel row moves at the request level and the five lines pair with the marks set aside at
  // the result level (`REAL`); only both together pass the request.
  const BOTH = { kept: REAL.kept, v1: REAL.v1, tool: () => ({ rows: REAL.tool() }), plugin: () => ({ rows: REAL.plugin() }), panel: LATER };
  assert.equal(yenCheck(BOTH, 'tool').passed, false);
  assert.equal(yenCheck(BOTH, 'plugin').passed, true);
  const r = yenRun([{ key: 'ZZFIX00001', c: BOTH }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) {
    assert.match(stageOnly(r.stdout, stage), panelNotHeld(0), stage);
    assert.match(stageOnly(r.stdout, stage), asideNotHeld(0), stage);
  }
  const alone = stageOnly(r.stdout, 'check_alone');
  assert.match(alone, panelAllowed(1));
  assert.match(alone, asideAllowed(1));
  assert.match(alone, /fields different: 0\n/);
  // The lines left as the tool paired them: the pairing rule fails in both blocks. In the check
  // alone the panel rule's `passed` is worked out from the pairing rule's rows, so it fails there
  // too.
  const stuck = panelCheck(LATER.codes, LATER.plugin, { v1: REAL.v1, rows: REAL.tool() });
  const a = yenRun([{ key: 'ZZFIX00001', c: BOTH, rs: stuck, alone: stuck }]);
  assert.equal(a.status, 1, a.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(a.stdout, stage), asideNotHeld(1), stage);
  assert.match(stageOnly(a.stdout, 'check_alone'), panelNotHeld(1));
  // The panel row left as the tool's: the panel rule fails in both blocks.
  const old = panelCheck(LATER.codes, LATER.tool, { v1: REAL.v1, rows: REAL.plugin() });
  const b = yenRun([{ key: 'ZZFIX00001', c: BOTH, rs: old, alone: old }]);
  assert.equal(b.status, 1, b.stdout);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(b.stdout, stage), panelNotHeld(1), stage);
});

test('yen-and-spaces: it may name a check stage, and explain names the rule and holds no value', () => {
  const d = twinRun([{ key: 'ZZFIX00001', ts: verdict(true), rs: verdict(true), alone: verdict(true) }]);
  for (const stage of ['check', 'check_alone']) {
    const ok = compareWith(d, allowedFile([{ fault: 'yen-and-spaces', stage, paths: ['.passed'] }]));
    assert.equal(ok.status, 0, stage + ok.stdout + ok.stderr);
    assert.match(stageOnly(ok.stdout, stage), yenNotHeld(0), stage);
  }
  // ZZFIX00001: the line, its check alone still the tool's. ZZFIX00002: clinical_info, its whole
  // plugin's check still the tool's.
  const ex = explained(yenDir([{ key: 'ZZFIX00001', c: YEN_LINE, alone: yenCheck(YEN_LINE, 'tool') }, { key: 'ZZFIX00002', c: INFO, rs: yenCheck(INFO, 'tool') }]));
  sameAsPlain(ex);
  assert.equal(ex.r.status, 1);
  assert.match(stageOnly(ex.r.stdout, 'check_alone'), yenNotHeld(1));
  assert.match(stageOnly(ex.r.stdout, 'check'), yenNotHeld(1));
  assert.ok(ex.rows.some((l) => l.stage === 'check_alone' && l.rule === 'yen-and-spaces'), ex.text);
  assert.ok(ex.rows.some((l) => l.stage === 'check' && l.rule === 'yen-and-spaces'), ex.text);
  assert.equal(ex.last.summary.lines.check_alone['yen-and-spaces'], 1);
  assert.doesNotMatch(ex.text, /Word|1\\\\2|¥|ZZFIX/);
});

test('frame-11-clinical-info: the plugin\'s own check may match clinical_info once v1\'s yen sign is read (yen-and-spaces)', () => {
  // Frame 11 holds a backslash, v1 a yen sign there. The plugin's check keeps the diagnosis text,
  // the fourth candidate, which matches only once v1's yen sign is read as a backslash: the port of
  // the check's loose rule in this rule's probe must read it so, or the row's status looks wrong.
  const text = 'Fever\\cough';
  const v1 = `Fever${YEN_SIGN}cough`;
  const row = (field, disa, extra = {}) => ({ field, status: 'match', disa, openldr_v1: field === 'icd10' ? null : v1, ...extra });
  const check = (...rows) => ({ twin_key: 'TZDISAZZFIX00001', v1: { found: true }, request: { fields: rows, summary: {} }, results: { observations: [], summary: {} }, passed: true });
  const tool = check(row('icd10', text), { ...row('clinical_info', 'ZZNOT'), status: 'mismatch', reason: PAIRS_DIFFERS });
  const run = (plugin) => {
    const d = runWithDict([{ key: 'ZZFIX00001', ts: clinical(text, null), rs: clinical(null, text), reg: regRecord([]), texts: [textRow(11, text)], also: { check: { ts: tool, rs: plugin } } }], { stage: 'request' });
    writeFileSync(join(d, 'rs-check.ndjson'), JSON.stringify({ key: 'ZZFIX00001', stages: { check_alone: tool } }) + '\n');
    return compareWith(d, ownAllowed);
  };
  const fallback = 'matched via DISA fallback candidate';
  const ok = run(check(row('icd10', null), row('clinical_info', text, { reason: YEN_EQUAL, note: fallback })));
  assert.match(stageOnly(ok.stdout, 'request'), frameNotHeld(0));
  // A match on a pair that matches neither as stored nor read: the probe fails.
  const bad = run(check(row('icd10', null), { ...row('clinical_info', 'ZZNOT'), reason: YEN_EQUAL }));
  assert.match(stageOnly(bad.stdout, 'request'), frameNotHeld(1));
  // A mismatch on the pair the second try matches: the probe fails too.
  const stuck = run(check(row('icd10', null), row('clinical_info', text, { status: 'mismatch', reason: PAIRS_DIFFERS, note: fallback })));
  assert.match(stageOnly(stuck.stdout, 'request'), frameNotHeld(1));
});

test('yen-and-spaces: a clinical_info only in v1 that matches once the yen sign is read moves the only-in-v1 count', () => {
  // The row goes from only in v1 to a match, so the request summary's `only_v1` goes from 1 to 0.
  assert.equal(yenCheck(INFO_ONLY_V1, 'tool').request.summary.only_v1, 1);
  assert.equal(yenCheck(INFO_ONLY_V1, 'plugin').request.summary.only_v1, 0);
  const r = yenRun([{ key: 'ZZFIX00001', c: INFO_ONLY_V1 }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), yenNotHeld(0), stage);
  assert.match(stageOnly(r.stdout, 'check_alone'), yenAllowed(1));
  assert.match(stageOnly(r.stdout, 'check_alone'), /fields different: 0\n/);
  // A wrong only-in-v1 count, the row still the worked one: refused, and the probe fails.
  for (const where of ['check_alone', 'check']) {
    const bad = yenCheck(INFO_ONLY_V1, 'plugin');
    bad.request.summary.only_v1 = 1;
    const f = yenRun([{ key: 'ZZFIX00001', c: INFO_ONLY_V1, ...(where === 'check' ? { rs: bad } : { alone: bad }) }]);
    assert.equal(f.status, 1, f.stdout);
    assert.match(stageOnly(f.stdout, where), yenNotHeld(1), where);
  }
});

test('yen-and-spaces: a short-text result holding a backslash matches v1\'s yen sign, and the source\'s yen stays a mismatch', () => {
  const r = yenRun([{ key: 'ZZFIX00001', c: YEN_CODED }]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const stage of ['check_alone', 'check']) assert.match(stageOnly(r.stdout, stage), yenNotHeld(0), stage);
  assert.match(stageOnly(r.stdout, 'check_alone'), yenAllowed(1));
  // The source holds the yen sign, v1 the backslash: outside the gate, the tool's row stands, and a
  // plugin that matches it is refused.
  const o = textKept(0, `1${YEN_SIGN}2`, '\u0004');
  const v = textV1(1, '1\\2');
  const BACK = { kept: [o], v1: [v], tool: () => ({ rows: [textPaired(0, o, v, 'mismatch', PAIRS_DIFFERS)] }) };
  BACK.plugin = BACK.tool;
  const same = yenRun([{ key: 'ZZFIX00001', c: BACK }]);
  assert.equal(same.status, 0, same.stdout + same.stderr);
  assert.match(stageOnly(same.stdout, 'check_alone'), /requests identical: 1\n/);
  const moved = yenRun([{ key: 'ZZFIX00001', c: BACK, alone: yenCheck({ ...BACK, plugin: () => ({ rows: [textPaired(0, o, v, 'match', YEN_EQUAL)] }) }, 'plugin') }]);
  assert.equal(moved.status, 1, moved.stdout);
  assert.match(stageOnly(moved.stdout, 'check_alone'), yenAllowed(0));
});
