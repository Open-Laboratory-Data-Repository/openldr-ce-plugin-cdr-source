// Turns an export of the rows a CE copy stored into the two files `decode_file` reads, for the real-data check.
//
//   node <cdr-source>/tools/real-data-check/from-copy.mjs <export file> <dir>
//
// The export has one JSON object per line: { set_name, detail_name, key, seq, row }, in no
// particular order. `row` is the row as a plugin receives it. This file writes, in the shapes
// `dump.mjs` writes:
//   <dir>/dict.json    { set name: [rows] }, all six dictionary sets, each ordered by key then seq
//   <dir>/raw.ndjson   one { key, rows: { detail name: [rows] } } per request, keys in byte order
//   <dir>/keys.txt     the request keys, one per line, in the order of raw.ndjson, for `dump.mjs --keys-file`
// It does not write run.json or ts.ndjson. Those come from the dump step of the same run.
//
// It connects to nothing. It prints counts only, never a key or a value. <dir> follows the rule
// in dump-folder.mjs. The export file may be anywhere, and nothing is written beside it.
import { readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkDumpFolder } from './dump-folder.mjs';

export const DETAILS = ['registration', 'tests', 'texts', 'audit', 'births', 'taken'];
export const DICT_SETS = ['parameters', 'panels', 'locations', 'users', 'comments', 'wards'];
const REQUESTS = 'requests';

const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const fail = (line, reason) => Object.assign(new Error(`line ${line}: ${reason}`), { fromCopy: true });

/**
 * Reads the export text. Returns the rows, each with its `line` number. A line that is not JSON,
 * lacks a field or names an unknown set or detail throws an error that gives the line number
 * and the reason, never the line.
 */
export function parseExport(text) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    const n = i + 1;
    if (raw.trim() === '') return;
    let o;
    try {
      o = JSON.parse(raw);
    } catch {
      throw fail(n, 'not JSON');
    }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw fail(n, 'not an object');
    if (typeof o.set_name !== 'string') throw fail(n, 'set_name is missing or not text');
    if (typeof o.detail_name !== 'string') throw fail(n, 'detail_name is missing or not text');
    if (typeof o.key !== 'string') throw fail(n, 'key is missing or not text');
    if (!Number.isInteger(o.seq) || o.seq < 0) throw fail(n, 'seq is missing or not a whole number from 0');
    if (!('row' in o) || o.row === null || typeof o.row !== 'object' || Array.isArray(o.row)) throw fail(n, 'row is missing or not an object');
    if (o.set_name !== REQUESTS && !DICT_SETS.includes(o.set_name)) throw fail(n, 'unknown set');
    if (o.set_name === REQUESTS && !DETAILS.includes(o.detail_name)) throw fail(n, 'unknown detail');
    if (o.set_name !== REQUESTS && o.detail_name !== o.set_name) throw fail(n, 'detail_name is not the set name');
    out.push({ set_name: o.set_name, detail_name: o.detail_name, key: o.key, seq: o.seq, row: o.row, line: n });
  });
  return out;
}

/**
 * Groups parsed rows. Returns `{ dict, requests, counts }`.
 * `dict` is { set name: [rows] } with all six sets. `requests` is [{ key, rows }], keys in byte
 * order, each `rows` holding all six details ordered by seq. Two rows with the same set, detail,
 * key and seq throw, because one would silently hide the other.
 */
export function groupRows(entries) {
  const seen = new Set();
  const dictRows = Object.fromEntries(DICT_SETS.map((s) => [s, []]));
  const byKey = new Map();
  const perSet = { [REQUESTS]: 0, ...Object.fromEntries(DICT_SETS.map((s) => [s, 0])) };
  entries.forEach((e, i) => {
    const id = JSON.stringify([e.set_name, e.detail_name, e.key, e.seq]);
    if (seen.has(id)) throw fail(e.line ?? i + 1, 'duplicate set, detail, key and seq');
    seen.add(id);
    perSet[e.set_name]++;
    if (e.set_name === REQUESTS) {
      if (!byKey.has(e.key)) byKey.set(e.key, Object.fromEntries(DETAILS.map((d) => [d, []])));
      byKey.get(e.key)[e.detail_name].push(e);
    } else {
      dictRows[e.set_name].push(e);
    }
  });
  const inOrder = (list) => list.sort((a, b) => byteOrder(a.key, b.key) || a.seq - b.seq).map((e) => e.row);
  const dict = Object.fromEntries(DICT_SETS.map((s) => [s, inOrder(dictRows[s])]));
  const requests = [...byKey.keys()].sort(byteOrder).map((key) => {
    const details = byKey.get(key);
    return { key, rows: Object.fromEntries(DETAILS.map((d) => [d, details[d].sort((a, b) => a.seq - b.seq).map((e) => e.row)])) };
  });
  const noRegistration = requests.filter((r) => r.rows.registration.length === 0).length;
  return { dict, requests, counts: { rows: entries.length, perSet, requests: requests.length, noRegistration } };
}

const NAMES = ['dict.json', 'raw.ndjson', 'keys.txt'];
/** Removes the `.partial` files of the three outputs. It never removes a final-named file. */
const cleanPartials = (dir) => NAMES.forEach((n) => rmSync(join(dir, n + '.partial'), { force: true }));

/**
 * Writes the three files under a `.partial` name, in full, then renames each over its final name.
 * A final-named file from an earlier run is not touched until its rename, which replaces it in one
 * step. A failure before the renames removes only the `.partial` files, so the earlier files stay.
 * If a rename fails part-way, the folder may hold new and old final files mixed. That cannot be
 * undone safely. This is the one case where the folder is left mixed. The `.partial` files that
 * remain are removed and the error is passed on.
 */
function writeFiles(dir, { dict, requests }) {
  try {
    cleanPartials(dir); // stale ones from an earlier run
    writeFileSync(join(dir, 'dict.json.partial'), JSON.stringify(dict));
    writeFileSync(join(dir, 'raw.ndjson.partial'), requests.map((r) => JSON.stringify({ key: r.key, rows: r.rows }) + '\n').join(''));
    writeFileSync(join(dir, 'keys.txt.partial'), requests.map((r) => r.key + '\n').join(''));
    NAMES.forEach((n) => renameSync(join(dir, n + '.partial'), join(dir, n)));
  } catch (err) {
    try {
      cleanPartials(dir);
    } catch {
      // the original error is the one to report
    }
    throw err;
  }
}

function main() {
  const [exportFile, dir, ...extra] = process.argv.slice(2);
  if (!exportFile || !dir || extra.length) {
    console.error('usage: from-copy.mjs <export file> <dir>');
    process.exit(2);
  }
  const crate = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const folder = checkDumpFolder(dir, crate);
  if (folder.problem) {
    console.error(folder.problem);
    process.exit(2);
  }
  // Read, parse and group everything first. A failure here leaves the folder exactly as it was.
  let grouped;
  try {
    grouped = groupRows(parseExport(readFileSync(exportFile, 'utf8')));
  } catch (err) {
    console.error(err.fromCopy ? err.message : `failed: ${String((err && (err.code || err.name)) || 'error')}`);
    process.exit(1);
  }
  try {
    mkdirSync(folder.path, { recursive: true });
    writeFiles(folder.path, grouped);
  } catch (err) {
    console.error(`failed: ${String((err && (err.code || err.name)) || 'error')}`);
    process.exit(1);
  }
  const { counts } = grouped;
  console.log(`rows read: ${counts.rows}`);
  for (const [set, n] of Object.entries(counts.perSet)) console.log(`  ${set}: ${n}`);
  console.log(`requests written: ${counts.requests}`);
  console.log(`requests with no registration row: ${counts.noRegistration}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
