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
