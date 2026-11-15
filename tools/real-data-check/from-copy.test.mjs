// Run with: node --test tools/real-data-check/*.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DETAILS, DICT_SETS, groupRows, parseExport } from './from-copy.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(dirname(here));
const program = join(here, 'from-copy.mjs');

const temps = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cdr-from-copy-'));
  temps.push(d);
  return d;
};
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

const line = (set_name, detail_name, key, seq, row) => ({ set_name, detail_name, key, seq, row });

/** A made-up export: two requests with several tests each, one request with no registration row, three parameters. */
const rows = () => [
  line('requests', 'registration', 'B2', 0, { n: 'reg-b2' }),
  line('requests', 'tests', 'B2', 0, { n: 'b2-t0' }),
  line('requests', 'tests', 'B2', 1, { n: 'b2-t1' }),
  line('requests', 'tests', 'B2', 2, { n: 'b2-t2' }),
  line('requests', 'registration', 'A1', 0, { n: 'reg-a1' }),
  line('requests', 'births', 'A1', 0, { n: 'a1-birth0' }),
  line('requests', 'births', 'A1', 1, { n: 'a1-birth1' }),
  line('requests', 'tests', 'C3', 0, { n: 'c3-t0' }),
  line('parameters', 'parameters', 'p2', 0, { n: 'param-p2' }),
  line('parameters', 'parameters', 'p10', 0, { n: 'param-p10' }),
  line('parameters', 'parameters', 'p10', 1, { n: 'param-p10-second' }),
  line('wards', 'wards', 'w1', 0, { n: 'ward' }),
];

/** A fixed shuffle, so a failure repeats. */
const shuffled = (list) => {
  const out = [...list];
  let s = 7;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

test('rows are grouped by key and ordered by seq, even when the export is shuffled', () => {
  for (const input of [rows(), shuffled(rows()), rows().reverse()]) {
    const { requests } = groupRows(input);
    assert.deepEqual(requests.map((r) => r.key), ['A1', 'B2', 'C3']);
    const b2 = requests.find((r) => r.key === 'B2');
    assert.deepEqual(b2.rows.tests.map((r) => r.n), ['b2-t0', 'b2-t1', 'b2-t2']);
    assert.deepEqual(b2.rows.registration.map((r) => r.n), ['reg-b2']);
    const a1 = requests.find((r) => r.key === 'A1');
    assert.deepEqual(a1.rows.births.map((r) => r.n), ['a1-birth0', 'a1-birth1']);
  }
});

test('every request carries all six details, an empty one as an empty list', () => {
  const { requests } = groupRows(rows());
  assert.deepEqual(DETAILS, ['registration', 'tests', 'texts', 'audit', 'births', 'taken']);
  for (const r of requests) assert.deepEqual(Object.keys(r.rows), DETAILS);
  assert.deepEqual(requests.find((r) => r.key === 'B2').rows.texts, []);
});

test('keys are in byte order, not number or locale order', () => {
  const input = ['b', 'a', 'B', 'A', '10', '9', '_'].map((k) => line('requests', 'registration', k, 0, {}));
  assert.deepEqual(groupRows(input).requests.map((r) => r.key), ['10', '9', 'A', 'B', '_', 'a', 'b']);
});

test('dictionary sets come out by name, ordered by key as text then seq, and an empty set is present', () => {
  const { dict } = groupRows(shuffled(rows()));
  assert.deepEqual(DICT_SETS, ['parameters', 'panels', 'locations', 'users', 'comments', 'wards']);
  assert.deepEqual(Object.keys(dict), DICT_SETS);
  assert.deepEqual(dict.parameters.map((r) => r.n), ['param-p10', 'param-p10-second', 'param-p2']);
  assert.deepEqual(dict.wards.map((r) => r.n), ['ward']);
  assert.deepEqual(dict.panels, []);
  assert.deepEqual(dict.users, []);
});

test('a key with no registration row is written and counted', () => {
  const { requests, counts } = groupRows(shuffled(rows()));
  const c3 = requests.find((r) => r.key === 'C3');
  assert.deepEqual(c3.rows.registration, []);
  assert.deepEqual(c3.rows.tests.map((r) => r.n), ['c3-t0']);
  assert.equal(counts.requests, 3);
  assert.equal(counts.noRegistration, 1);
  assert.equal(counts.rows, 12);
  assert.deepEqual(counts.perSet, { requests: 8, parameters: 3, panels: 0, locations: 0, users: 0, comments: 0, wards: 1 });
});

test('a duplicate row is refused with its line number', () => {
  const input = [...rows(), line('requests', 'tests', 'B2', 1, {})];
  assert.throws(() => groupRows(input), /line 13: .*duplicate/);
});

const text = (objects) => objects.map((o) => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n') + '\n';

test('a bad line stops the parse with its line number and no content', () => {
  const secret = 'SECRET-VALUE-9';
  const good = line('requests', 'registration', 'A1', 0, { n: 1 });
  const cases = [
    [`{"set_name": "${secret}`, /line 2: not JSON/],
    [`[1, "${secret}"]`, /line 2: not an object/],
    [{ ...good, set_name: undefined, key: secret }, /line 2: .*set_name/],
    [{ ...good, detail_name: undefined, row: { n: secret } }, /line 2: .*detail_name/],
    [{ ...good, key: 5, row: { n: secret } }, /line 2: .*key/],
    [{ ...good, seq: -1, row: { n: secret } }, /line 2: .*seq/],
    [{ ...good, seq: 1.5, row: { n: secret } }, /line 2: .*seq/],
    [{ ...good, row: undefined, key: secret }, /line 2: .*row/],
    [{ ...good, set_name: 'nonsense', key: secret }, /line 2: unknown set/],
    [{ ...good, detail_name: 'nonsense', key: secret }, /line 2: unknown detail/],
  ];
  for (const [bad, pattern] of cases) {
    let message = '';
    try {
      parseExport(text([good, bad]));
    } catch (err) {
      message = err.message;
    }
    assert.match(message, pattern);
    assert.ok(!message.includes(secret), 'the message must not carry the line');
    assert.ok(!message.includes('\n'), 'one line');
  }
});

test('blank lines are skipped and counted in the line numbers', () => {
  const good = line('requests', 'registration', 'A1', 0, {});
  assert.equal(parseExport(`\n${JSON.stringify(good)}\n\n`).length, 1);
  assert.throws(() => parseExport(`\n\nnope\n`), /line 3: not JSON/);
});

const run = (...args) => spawnSync(process.execPath, [program, ...args], { encoding: 'utf8' });

test('the folder check refuses a folder inside a work tree', () => {
  const exportFile = join(temp(), 'export.ndjson');
  writeFileSync(exportFile, text(rows()));
  const inside = join(repo, 'src', 'out-from-copy-test');
  const r = run(exportFile, inside);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^refused: .*git work tree/);
  assert.ok(!existsSync(inside));
  const rel = run(exportFile, 'relative/dir');
  assert.equal(rel.status, 2);
  assert.match(rel.stderr, /^refused: .*absolute/);
});

test('end to end, on a folder outside every work tree', () => {
  const base = temp();
  const exportFile = join(base, 'export.ndjson');
  writeFileSync(exportFile, text(shuffled(rows())));
  const out = join(base, 'out');
  mkdirSync(out);
  writeFileSync(join(out, 'ts.ndjson'), 'keep me');
  const r = run(exportFile, out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /rows read: 12/);
  assert.match(r.stdout, /requests written: 3/);
  assert.match(r.stdout, /requests with no registration row: 1/);
  assert.match(r.stdout, /parameters: 3/);
  assert.doesNotMatch(r.stdout, /A1|B2|C3|param-p2/);
  assert.deepEqual(readdirSync(out).sort(), ['dict.json', 'keys.txt', 'raw.ndjson', 'ts.ndjson']);
  assert.equal(readFileSync(join(out, 'ts.ndjson'), 'utf8'), 'keep me');
  assert.equal(readFileSync(join(out, 'keys.txt'), 'utf8'), 'A1\nB2\nC3\n');
  const dict = JSON.parse(readFileSync(join(out, 'dict.json'), 'utf8'));
  assert.deepEqual(Object.keys(dict), DICT_SETS);
  const raw = readFileSync(join(out, 'raw.ndjson'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(raw.map((l) => l.key), ['A1', 'B2', 'C3']);
  assert.deepEqual(Object.keys(raw[0]), ['key', 'rows']);
  assert.deepEqual(raw[1].rows.tests.map((x) => x.n), ['b2-t0', 'b2-t1', 'b2-t2']);
  // the export is untouched and nothing is written beside it
  assert.deepEqual(readdirSync(base).sort(), ['export.ndjson', 'out']);
});

test('a bad line exits 1 with the line number and leaves the folder as it was', () => {
  const base = temp();
  const exportFile = join(base, 'export.ndjson');
  writeFileSync(exportFile, text([line('requests', 'registration', 'A1', 0, {}), 'SECRET-VALUE-9 not json']));
  const out = join(base, 'out');
  mkdirSync(out);
  writeFileSync(join(out, 'raw.ndjson'), 'earlier raw');
  writeFileSync(join(out, 'dict.json'), 'earlier dict');
  writeFileSync(join(out, 'raw.ndjson.partial'), 'earlier partial');
  const r = run(exportFile, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^line 2: not JSON\n$/);
  assert.ok(!r.stdout.includes('SECRET') && !r.stderr.includes('SECRET'));
  assert.deepEqual(readdirSync(out).sort(), ['dict.json', 'raw.ndjson', 'raw.ndjson.partial']);
  assert.equal(readFileSync(join(out, 'raw.ndjson'), 'utf8'), 'earlier raw');
  assert.equal(readFileSync(join(out, 'dict.json'), 'utf8'), 'earlier dict');
});

test('a missing export file exits 1 and leaves the folder as it was', () => {
  const base = temp();
  const out = join(base, 'out');
  mkdirSync(out);
  writeFileSync(join(out, 'raw.ndjson'), 'earlier raw');
  writeFileSync(join(out, 'dict.json'), 'earlier dict');
  const r = run(join(base, 'no-such-export.ndjson'), out);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'failed: ENOENT\n');
  assert.equal(readFileSync(join(out, 'raw.ndjson'), 'utf8'), 'earlier raw');
  assert.equal(readFileSync(join(out, 'dict.json'), 'utf8'), 'earlier dict');
});

test('an unwritable folder ends with failed: <code> and no stack trace', () => {
  const base = temp();
  const exportFile = join(base, 'export.ndjson');
  writeFileSync(exportFile, text(rows()));
  writeFileSync(join(base, 'a-file'), 'x');
  const r = run(exportFile, join(base, 'a-file', 'out'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^failed: [A-Z]+\n$/);
});

test('a success removes stale .partial files and replaces earlier files', () => {
  const base = temp();
  const exportFile = join(base, 'export.ndjson');
  writeFileSync(exportFile, text(rows()));
  const out = join(base, 'out');
  mkdirSync(out);
  writeFileSync(join(out, 'raw.ndjson.partial'), 'stale');
  writeFileSync(join(out, 'dict.json'), 'old');
  assert.equal(run(exportFile, out).status, 0);
  assert.deepEqual(readdirSync(out).sort(), ['dict.json', 'keys.txt', 'raw.ndjson']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(out, 'dict.json'), 'utf8'))), DICT_SETS);
});

test('seq is ordered as a number: 2 comes before 10, in a detail and in a dictionary', () => {
  const input = [
    line('requests', 'tests', 'A1', 10, { n: 'ten' }),
    line('requests', 'tests', 'A1', 2, { n: 'two' }),
    line('requests', 'registration', 'A1', 0, {}),
    line('users', 'users', 'u1', 10, { n: 'ten' }),
    line('users', 'users', 'u1', 2, { n: 'two' }),
  ];
  const { requests, dict } = groupRows(input);
  assert.deepEqual(requests[0].rows.tests.map((r) => r.n), ['two', 'ten']);
  assert.deepEqual(dict.users.map((r) => r.n), ['two', 'ten']);
});

test('a seq given as text, a row that is a list, and a dictionary row with the wrong detail_name are refused', () => {
  const good = line('requests', 'registration', 'A1', 0, {});
  assert.throws(() => parseExport(text([good, { ...good, seq: '3' }])), /^Error: line 2: .*seq/);
  assert.throws(() => parseExport(text([good, { ...good, row: [1] }])), /^Error: line 2: .*row/);
  assert.throws(() => parseExport(text([good, line('wards', 'parameters', 'w1', 0, {})])), /^Error: line 2: .*detail_name/);
  assert.equal(parseExport(text([line('wards', 'wards', 'w1', 0, {})])).length, 1);
});

test('a failed write removes no earlier file and leaves no .partial file of its own', () => {
  const base = temp();
  const exportFile = join(base, 'export.ndjson');
  writeFileSync(exportFile, text(rows()));
  const out = join(base, 'out');
  mkdirSync(out);
  const earlier = { 'dict.json': 'old dict', 'raw.ndjson': 'old raw', 'keys.txt': 'old keys' };
  for (const [name, content] of Object.entries(earlier)) writeFileSync(join(out, name), content);
  mkdirSync(join(out, 'raw.ndjson.partial')); // opening it for writing fails
  const r = run(exportFile, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^failed: [A-Z_]+\n$/);
  for (const [name, content] of Object.entries(earlier)) assert.equal(readFileSync(join(out, name), 'utf8'), content);
  assert.deepEqual(readdirSync(out).sort(), ['dict.json', 'keys.txt', 'raw.ndjson', 'raw.ndjson.partial']);
});

test('a write that fails after the others were written removes the .partial files it made', () => {
  const base = temp();
  const exportFile = join(base, 'export.ndjson');
  writeFileSync(exportFile, text(rows()));
  const out = join(base, 'out');
  mkdirSync(out);
  writeFileSync(join(out, 'dict.json'), 'old dict');
  writeFileSync(join(out, 'raw.ndjson'), 'old raw');
  mkdirSync(join(out, 'keys.txt')); // the last file cannot be written over a folder
  const r = run(exportFile, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^failed: [A-Z_]+\n$/);
  assert.ok(!readdirSync(out).some((n) => n.endsWith('.partial')));
});
