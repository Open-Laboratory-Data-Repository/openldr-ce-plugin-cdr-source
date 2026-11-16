// Run with: node --test tools/real-data-check/*.test.mjs
//
// The parts of dump-twins.mjs that need no database. The statements themselves are proven on a
// scratch server (README, "The twin run").
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import {
  LABS_PAGE,
  candidatesSql,
  commitRun,
  countSql,
  dumpRequests,
  groupTwins,
  labsSql,
  parseArgs,
  parseLabs,
  prefixedLines,
  prefixedSql,
  v1RequestsSql,
  v1ResultsSql,
} from './dump-twins.mjs';
import { openOutputs } from './outputs.mjs';

const temps = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cdr-twins-'));
  temps.push(d);
  return d;
};
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

// The words CE refuses in a plugin statement (src/queries.rs, no_statement_holds_a_word_ce_refuses).
const BANNED = ['set', 'use', 'open', 'close', 'save', 'add', 'return', 'begin', 'if', 'copy', 'call', 'merge', 'create', 'update', 'delete', 'into', 'exec', 'declare'];

/** What is left of a statement outside [names] and 'texts'. */
function bareText(sql) {
  let rest = '';
  let skip = null;
  for (const c of sql) {
    if (skip !== null) {
      if (c === skip) {
        skip = null;
        rest += ' ';
      }
    } else if (c === '[') skip = ']';
    else if (c === "'") skip = "'";
    else rest += c;
  }
  return rest;
}

/** The bare words of a statement. */
const bareWords = (sql) => bareText(sql).split(/[^A-Za-z0-9_]+/).filter((w) => w !== '');

const STATEMENTS = [
  countSql({ v1Db: 'V1Db', prefix: "TZ'DISA" }),
  candidatesSql({ v1Db: 'V1Db', prefix: "TZ'DISA", after: "ZZ'1", limit: 10000 }),
  v1RequestsSql('V1Db', ["TZDISAZZ'1", 'TZDISAZZ2']),
  v1ResultsSql('V1Db', ["TZDISAZZ'1", 'TZDISAZZ2']),
  prefixedSql({ prefix: "TZ'DISA" }),
];

test('the sampling and v1 statements hold no bare word CE refuses', () => {
  for (const sql of STATEMENTS) {
    for (const w of bareWords(sql)) assert.ok(!BANNED.includes(w.toLowerCase()), `${w} in ${sql}`);
  }
});

test('each statement is one SELECT and nothing else', () => {
  for (const sql of STATEMENTS) {
    assert.match(sql, /^SELECT /);
    assert.ok(!bareText(sql).includes(';'), sql);
    const words = bareWords(sql).map((w) => w.toUpperCase());
    for (const w of ['INSERT', 'ALTER', 'DROP', 'TRUNCATE', 'GRANT', 'EXECUTE']) assert.ok(!words.includes(w), `${w} in ${sql}`);
  }
});

test('a quote in the prefix, a key or the last key seen stays inside its text', () => {
  for (const sql of STATEMENTS) assert.ok(!bareWords(sql).some((w) => /DISA|ZZ/.test(w)), sql);
  assert.match(STATEMENTS[0], /'TZ''DISA'/);
  assert.match(STATEMENTS[1], /> 'ZZ''1'/);
  assert.match(STATEMENTS[2], /IN \('TZDISAZZ''1', 'TZDISAZZ2'\)/);
});

test('a source request is a candidate only when v1 Requests holds the prefix and its trimmed lab number', () => {
  const twin = /EXISTS \(SELECT 1 FROM \[V1Db\]\.\[dbo\]\.\[Requests\] AS \[q\] WHERE \[q\]\.\[RequestID\] = 'TZ''DISA' \+ LTRIM\(RTRIM\(\[s\]\.\[LabNo\]\)\)\)/;
  assert.match(STATEMENTS[0], twin);
  assert.match(STATEMENTS[1], twin);
  assert.match(STATEMENTS[1], /^SELECT TOP \(10000\) \[s\]\.\[LabNo\] FROM \[DisalabData\]\.\[dbo\]\.\[REGDAT4\] AS \[s\] WHERE \[s\]\.\[LabNo\] > /);
  assert.match(STATEMENTS[1], /ORDER BY \[s\]\.\[LabNo\]$/);
});

test('the v1 statements are the ones the plan gives', () => {
  assert.equal(STATEMENTS[2], "SELECT [RequestID] AS [__key], * FROM [V1Db].[dbo].[Requests] WHERE [RequestID] IN ('TZDISAZZ''1', 'TZDISAZZ2') ORDER BY [RequestID], [OBRSetID]");
  assert.equal(STATEMENTS[3], "SELECT [RequestID] AS [__key], * FROM [V1Db].[dbo].[LabResults] WHERE [RequestID] IN ('TZDISAZZ''1', 'TZDISAZZ2') ORDER BY [RequestID], [OBRSetID], [OBXSetID], [OBXSubID]");
});

test('the arguments: a v1 database name that is not a plain name, a bad prefix or a bad format is refused', () => {
  const ok = parseArgs(['/tmp/x', '20', '--v1-db', 'V1Db', '--prefix', 'TZDISA']);
  assert.deepEqual(ok, { dir: '/tmp/x', sampleSize: 20, labsFile: null, v1Db: 'V1Db', prefix: 'TZDISA', pocFormat: 'facility_ward', concurrency: 6 });
  const full = parseArgs(['/tmp/x', '5', '--v1-db', 'V1Db', '--prefix', '', '--poc-format', 'district_facility_ward', '--concurrency', '2']);
  assert.equal(full.pocFormat, 'district_facility_ward');
  assert.equal(full.prefix, '');
  assert.equal(full.concurrency, 2);
  for (const bad of [
    ['/tmp/x', '20', '--prefix', 'TZDISA'],
    ['/tmp/x', '20', '--v1-db', 'V1Db'],
    ['/tmp/x', '20', '--v1-db', 'V1]; x', '--prefix', 'TZDISA'],
    ['/tmp/x', '20', '--v1-db', 'V1.dbo', '--prefix', 'TZDISA'],
    ['/tmp/x', '20', '--v1-db', 'V1Db', '--prefix', 'TZé'],
    ['/tmp/x', '20', '--v1-db', 'V1Db', '--prefix', 'X'.repeat(33)],
    ['/tmp/x', '20', '--v1-db', 'V1Db', '--prefix', 'TZDISA', '--poc-format', 'ward'],
    ['/tmp/x', '0', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['/tmp/x', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['/tmp/x', '20', 'extra', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['/tmp/x', '20', '--v1-db', 'V1Db', '--prefix', 'TZDISA', '--concurrency', '0'],
  ]) {
    assert.ok(typeof parseArgs(bad).problem === 'string', JSON.stringify(bad));
  }
});

const twinKeyOf = (key) => `TZDISA${key.trim()}`;

test('v1 rows go to their source request as SQL Server matches them: no case, no trailing spaces', () => {
  const requests = [
    { RequestID: 'tzdisazz1  ', OBRSetID: 1 },
    { RequestID: 'TZDISAZZ3', OBRSetID: 1 },
  ];
  const results = [{ RequestID: 'tzdisazz1  ', OBRSetID: 1, OBXSetID: 1 }];
  const twins = groupTwins(['ZZ1', 'ZZ2', 'ZZ3'], twinKeyOf, requests, results);
  assert.deepEqual([...twins.keys()], ['ZZ1', 'ZZ3']);
  assert.deepEqual(twins.get('ZZ1'), { requests: [requests[0]], results });
  assert.deepEqual(twins.get('ZZ3'), { requests: [requests[1]], results: [] });
});

test('a key with no twin is never sampled: a sampled key whose twin is gone is counted and left out', async () => {
  const d = temp();
  const outputs = openOutputs(d);
  outputs.writeDict({});
  const counts = { decoded: 0, failed: 0, noTwin: 0 };
  const errorNames = {};
  await dumpRequests({
    keys: ['ZZ1', 'ZZ2', 'ZZ3'],
    pageSize: 2,
    concurrency: 2,
    fetchPage: async (keys) => new Map(keys.filter((k) => k !== 'ZZ2').map((k) => [k, { rows: { registration: [] }, twins: { requests: [{ RequestID: k }], results: [] } }])),
    decode: async (key) => ({ stages: { check: { passed: true } }, check_input: { fields: {}, kept: [] } }),
    outputs,
    counts,
    errorNames,
  });
  await outputs.commit();
  assert.deepEqual(counts, { decoded: 2, failed: 0, noTwin: 1 });
  const keys = (f) => readFileSync(join(d, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l).key);
  assert.deepEqual(keys('raw.ndjson'), ['ZZ1', 'ZZ3']);
  assert.deepEqual(keys('ts.ndjson'), ['ZZ1', 'ZZ3']);
  const raw = JSON.parse(readFileSync(join(d, 'raw.ndjson'), 'utf8').split('\n')[0]);
  assert.deepEqual(raw, { key: 'ZZ1', rows: { registration: [] }, twins: { requests: [{ RequestID: 'ZZ1' }], results: [] } });
  const ts = JSON.parse(readFileSync(join(d, 'ts.ndjson'), 'utf8').split('\n')[0]);
  assert.deepEqual(ts, { key: 'ZZ1', stages: { check: { passed: true } }, check_input: { fields: {}, kept: [] } });
});

test('a request on which the old check throws is counted as failed in run.json, by class, and is in no file', async () => {
  const d = temp();
  const outputs = openOutputs(d);
  outputs.writeDict({});
  const counts = { decoded: 0, failed: 0, noTwin: 0 };
  const errorNames = {};
  await dumpRequests({
    keys: ['ZZ1', 'ZZ2', 'ZZ3'],
    pageSize: 200,
    concurrency: 3,
    fetchPage: async (keys) => new Map(keys.map((k) => [k, { rows: {}, twins: { requests: [{}], results: [] } }])),
    decode: async (key) => {
      if (key === 'ZZ2') throw new TypeError('a message that holds a value ZZ2');
      return { stages: {}, check_input: {} };
    },
    outputs,
    counts,
    errorNames,
  });
  const runFile = join(d, 'run.json');
  await commitRun({ outputs, runFile, now: '2026-01-01T00:00:00.000Z', options: { site: 'tanzania' }, failed: counts.failed });
  assert.deepEqual(counts, { decoded: 2, failed: 1, noTwin: 0 });
  assert.deepEqual(errorNames, { TypeError: 1 });
  assert.equal(JSON.parse(readFileSync(runFile, 'utf8')).failed, 1);
  const lines = (f) => readFileSync(join(d, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l).key);
  assert.deepEqual(lines('ts.ndjson'), ['ZZ1', 'ZZ3']);
  assert.deepEqual(lines('raw.ndjson'), ['ZZ1', 'ZZ3']);
});

test('the prefixed count is one SELECT on the source key, with the prefix quoted and its wildcards escaped', () => {
  assert.equal(
    prefixedSql({ prefix: "TZ'DISA" }),
    "SELECT COUNT(*) AS [n] FROM [DisalabData].[dbo].[REGDAT4] AS [s] WHERE LTRIM([s].[LabNo]) LIKE 'TZ''DISA%' ESCAPE '!'",
  );
  const odd = prefixedSql({ prefix: "a%b_c[d!e'" });
  assert.match(odd, /LIKE 'a!%b!_c!\[d!!e''%' ESCAPE '!'$/);
  for (const w of bareWords(odd)) assert.ok(!BANNED.includes(w.toLowerCase()), `${w} in ${odd}`);
  assert.ok(!bareText(odd).includes(';'), odd);
  assert.deepEqual(bareWords(odd).filter((w) => /[a-e]/.test(w) && w.length === 1), []);
  // An empty prefix has no such case in the key rule, so no statement is sent.
  assert.equal(prefixedSql({ prefix: '' }), null);
});

test('the prefixed count prints its line, and the fixed warning only when it is above 0', () => {
  assert.deepEqual(prefixedLines(0), ['lab numbers that already start with the prefix: 0']);
  const lines = prefixedLines(3);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'lab numbers that already start with the prefix: 3');
  assert.match(lines[1], /outside the sample/);
  assert.match(lines[1], /another rule/);
});

test('commitRun writes the prefixed count into run.json', async () => {
  const d = temp();
  const outputs = openOutputs(d);
  outputs.writeDict({});
  const runFile = join(d, 'run.json');
  await commitRun({ outputs, runFile, now: '2026-01-01T00:00:00.000Z', options: { site: 'tanzania' }, failed: 0, prefixed: 4 });
  assert.deepEqual(JSON.parse(readFileSync(runFile, 'utf8')), { now: '2026-01-01T00:00:00.000Z', options: { site: 'tanzania' }, failed: 0, prefixed: 4 });
});

// `dump.mjs` and `dump-twins.mjs` both open their files with `openOutputs`, so this covers both.
test('a new dump removes the older Rust output and its .partial files', async () => {
  const d = temp();
  const older = ['rs.ndjson', 'rs-check.ndjson', 'rs.ndjson.partial', 'rs-check.ndjson.partial'];
  for (const name of older) writeFileSync(join(d, name), 'older\n');
  const outputs = openOutputs(d);
  for (const name of older) assert.equal(existsSync(join(d, name)), false, name);
  outputs.writeDict({});
  await outputs.commit();
  for (const name of ['dict.json', 'raw.ndjson', 'ts.ndjson']) assert.equal(existsSync(join(d, name)), true, name);
  for (const name of older) assert.equal(existsSync(join(d, name)), false, name);
});

// ---- --labs-file: chosen requests in place of the sample ----

test('--labs-file: the parsed arguments hold the path, and no sample size is taken with it', () => {
  const ok = parseArgs(['/tmp/x', '--labs-file', '/tmp/made-up-labs.txt', '--v1-db', 'V1Db', '--prefix', 'TZDISA']);
  assert.deepEqual(ok, { dir: '/tmp/x', sampleSize: null, labsFile: '/tmp/made-up-labs.txt', v1Db: 'V1Db', prefix: 'TZDISA', pocFormat: 'facility_ward', concurrency: 6 });
  for (const bad of [
    ['/tmp/x', '20', '--labs-file', '/tmp/made-up-labs.txt', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['/tmp/x', '--labs-file', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['/tmp/x', '--v1-db', 'V1Db', '--prefix', 'TZDISA', '--labs-file'],
    ['/tmp/x', '--labs-file', '', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['--labs-file', '/tmp/made-up-labs.txt', '--v1-db', 'V1Db', '--prefix', 'TZDISA'],
    ['/tmp/x', '--labs-file', '/tmp/made-up-labs.txt', '--prefix', 'TZDISA'],
  ]) {
    assert.ok(typeof parseArgs(bad).problem === 'string', JSON.stringify(bad));
  }
});

test('--labs-file: one lab number per line, trimmed, blank lines and repeats dropped', () => {
  assert.deepEqual(parseLabs('ZZ1\r\n  ZZ2  \n\nZZ1\nZZ 3\n'), { labs: ['ZZ1', 'ZZ2', 'ZZ 3'] });
  assert.deepEqual(parseLabs("ZZ'4"), { labs: ["ZZ'4"] });
  for (const bad of ['', '\n \n', 'ZZ12345678901', 'ZZé', 'ZZ\t5']) {
    const r = parseLabs(bad);
    assert.ok(typeof r.problem === 'string', JSON.stringify(bad));
    // The problem names the line, never what it holds.
    assert.ok(!/ZZ/.test(r.problem), r.problem);
  }
  assert.match(parseLabs('ZZ1\nZZ12345678901').problem, /line 2/);
});

test('--labs-file: the statement filters on the listed numbers through parameters, never in its text', () => {
  const labs = ['ZZ1', "ZZ'2", 'ZZ3; DROP'];
  const { sql, params } = labsSql({ v1Db: 'V1Db', prefix: "TZ'DISA", labs });
  assert.deepEqual(params, [{ name: 'lab0', value: 'ZZ1' }, { name: 'lab1', value: "ZZ'2" }, { name: 'lab2', value: 'ZZ3; DROP' }]);
  assert.equal(
    sql,
    "SELECT [s].[LabNo] FROM [DisalabData].[dbo].[REGDAT4] AS [s] WHERE [s].[LabNo] IN (@lab0, @lab1, @lab2) AND EXISTS (SELECT 1 FROM [V1Db].[dbo].[Requests] AS [q] WHERE [q].[RequestID] = 'TZ''DISA' + LTRIM(RTRIM([s].[LabNo]))) ORDER BY [s].[LabNo]",
  );
  for (const lab of labs) assert.ok(!sql.includes(lab), lab);
  assert.ok(!sql.includes('ZZ'));
  // One SELECT, no bare word CE refuses, no statement break.
  assert.match(sql, /^SELECT /);
  assert.ok(!bareText(sql).includes(';'), sql);
  for (const w of bareWords(sql)) assert.ok(!BANNED.includes(w.toLowerCase()), `${w} in ${sql}`);
  // A page stays well under SQL Server's 2,100 parameters.
  const many = labsSql({ v1Db: 'V1Db', prefix: 'TZDISA', labs: Array.from({ length: LABS_PAGE }, (_, i) => `ZZ${i}`) });
  assert.equal(many.params.length, LABS_PAGE);
  assert.ok(LABS_PAGE <= 2000);
  assert.match(many.sql, new RegExp(`@lab${LABS_PAGE - 1}\\)`));
});
