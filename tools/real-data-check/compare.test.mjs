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

test('a difference listed in the allowed file counts as allowed and the run passes', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x' }, rs: { p: 'y' } }]);
  const r = compareWith(d, allowedFile([{ fault: 'x', stage: 'payload', paths: ['.p'] }]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed x: requests 1, fields 1/);
  assert.match(r.stdout, /result: pass/);
});

test('a request that also differs at a path that is not allowed is different', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x', q: 1 }, rs: { p: 'y', q: 2 } }]);
  const r = compareWith(d, allowedFile([{ fault: 'x', stage: 'payload', paths: ['.p'] }]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /allowed x:/);
  assert.match(r.stdout, /fields different: 2/);
  assert.match(r.stdout, /differs 1 of 1  \.q /);
  assert.match(r.stdout, /result: FAIL/);
});

test('with no allowed file the same difference fails', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x' }, rs: { p: 'y' } }]);
  const r = compareWith(d, null);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /allowed x:/);
  assert.match(r.stdout, /result: FAIL/);
});

test('a list index in a differing path matches the generic path in the allowed file', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { l: [{ v: 1 }, { v: 1 }] }, rs: { l: [{ v: 1 }, { v: 2 }] } }]);
  const r = compareWith(d, allowedFile([{ fault: 'x', stage: 'payload', paths: ['.l[].v'] }]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /allowed x: requests 1, fields 1/);
});

test('a list that gains an item differs at its [#len] and [] paths, not at its own path', () => {
  const fhir = (given) => ({ resources: [{ resourceType: 'Patient', name: [{ family: 'F', given }] }] });
  const d = runOf([{ key: 'ZZFIX00001', ts: fhir(['A']), rs: fhir(['A', 'B']) }], { stage: 'fhir' });
  const list = '.resources[].name[].given';
  const ok = compareWith(d, allowedFile([{ fault: 'x', stage: 'fhir', paths: [`${list}[#len]`, `${list}[]`] }]));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /allowed x: requests 1, fields 2/);
  const own = compareWith(d, allowedFile([{ fault: 'x', stage: 'fhir', paths: [list] }]));
  assert.equal(own.status, 1, own.stdout + own.stderr);
  assert.doesNotMatch(own.stdout, /allowed x:/);
  assert.match(own.stdout, /result: FAIL/);
});

test('an allowed entry for another stage does not apply', () => {
  const d = runOf([{ key: 'ZZFIX00001', ts: { p: 'x' }, rs: { p: 'y' } }]);
  const r = compareWith(d, allowedFile([{ fault: 'x', stage: 'audit', paths: ['.p'] }]));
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
