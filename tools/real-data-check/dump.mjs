// Dumps a sample of requests from a source database, for the real-data check.
//
//   cd <cdr-toolchain>/apps/cli
//   TZ=UTC node --import tsx <cdr-source>/tools/real-data-check/dump.mjs <dir> <sample size> [--concurrency <n>]
//   TZ=UTC node --import tsx <cdr-source>/tools/real-data-check/dump.mjs <dir> --keys-file <path> [--concurrency <n>]
//
// With --keys-file, it does not count or sample. It takes exactly the keys in the file, in the
// file's order (one key per line, as `from-copy.mjs` writes it). The path must be absolute and its
// folder must pass the same folder check as <dir>, because the file holds real lab numbers. A key
// with no registration row at the source is counted as "not found at the source" and left out of
// both output files. A sample size is not given with --keys-file.
//
// <dir> must be an absolute path with no ".." segment. It may not be inside a git work tree, except this repository's
// tools/real-data-check/data/ folder, which .gitignore covers.
//
// The connection comes from the environment, as separate values:
//   CDR_CHECK_HOST, CDR_CHECK_PORT, CDR_CHECK_USER, CDR_CHECK_PASSWORD
//
// This file only reads. Every statement it sends is one SELECT. It prints counts only: never a
// row value, a lab number, a name, an error message or the connection.
//
// Output in <dir>, written under a `.partial` name and renamed only when the run has succeeded.
// A failed run removes them and exits 1, so no half-written file is left to be compared.
//   dict.json    the six dictionaries, whole, as CE hands them to the plugin
//   raw.ndjson   per request, the six detail row sets, as CE hands them to the plugin
//   ts.ndjson    per request, `{ key, stages }`: the toolchain's value for every stage, from
//                tests/stages.mts (a fixture's "expected")
//   run.json     `{ now, options, failed }`: the pinned clock and the site options of the run,
//                so the Rust side can use the same, and how many requests the toolchain failed
//                on. Those requests are in no other file, so `compare.py` fails the run when
//                `failed` is above 0
//
// The clock is pinned to one `now`, taken when the run starts, for every stage of every request.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { asPluginRow, fetchRecpt, fill, loadToolchain } from '../../tests/plugin-rows.mts';
import { TANZANIA, loadStageContext, refuseUnlessUtc, stages } from '../../tests/stages.mts';
import { checkDumpFolder } from './dump-folder.mjs';
import { KeysFileError, parseKeys, checkKeysFile } from './keys-file.mjs';
import { openOutputs, writeRunFile } from './outputs.mjs';
import { makePicker } from './sample.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const crate = dirname(dirname(here));

const args = process.argv.slice(2);
const flag = args.indexOf('--concurrency');
const concurrency = flag >= 0 ? Number(args.splice(flag, 2)[1]) : 6;
const keysFlag = args.indexOf('--keys-file');
const keysFile = keysFlag >= 0 ? args.splice(keysFlag, 2)[1] : null;
const [dir, sampleArg, ...extra] = args;
const sampleSize = Number(sampleArg);
const usage = 'usage: dump.mjs <dir> (<sample size> | --keys-file <path>) [--concurrency <n>]';
const sampleOk = keysFile === null ? Number.isInteger(sampleSize) && sampleSize >= 1 : sampleArg === undefined;
if (!dir || !sampleOk || extra.length || keysFile === undefined || !Number.isInteger(concurrency) || concurrency < 1) {
  console.error(usage);
  process.exit(2);
}
// Before any connection, and before any file is made: real rows must not land where git sees them.
const folder = checkDumpFolder(dir, crate);
if (folder.problem) {
  console.error(folder.problem);
  process.exit(2);
}
const outDir = folder.path; // write to the path that was checked, never to the argument
let givenKeys = null;
if (keysFile !== null) {
  const keysCheck = checkKeysFile(keysFile, crate);
  if (keysCheck.problem) {
    console.error(keysCheck.problem);
    process.exit(2);
  }
  try {
    givenKeys = parseKeys(readFileSync(keysFile, 'utf8'));
  } catch (err) {
    // A parse error names a line number and a reason. Any other error gives only its code.
    console.error(err instanceof KeysFileError ? err.message : `failed: ${String((err && err.code) || 'error')}`);
    process.exit(1);
  }
}
refuseUnlessUtc();
const env = process.env;
for (const name of ['CDR_CHECK_HOST', 'CDR_CHECK_PORT', 'CDR_CHECK_USER', 'CDR_CHECK_PASSWORD']) {
  if (!env[name]) {
    console.error(`${name} is not set`);
    process.exit(2);
  }
}

// One object, handed both to getPool and to the toolchain, so both share one pool.
const config = {
  server: env.CDR_CHECK_HOST,
  port: Number(env.CDR_CHECK_PORT),
  user: env.CDR_CHECK_USER,
  password: env.CDR_CHECK_PASSWORD,
  database: 'DisalabData',
  options: { encrypt: false, trustServerCertificate: true },
  requestTimeout: 120000,
  pool: { max: 8 },
};
const server = { config: { database: { driver: 'mssql', connection_string: config } } };

const DETAILS = ['registration', 'tests', 'texts', 'audit', 'births', 'taken'];
const KEY_PAGE = 10000;
const DICT_PAGE = 1000;
const DETAIL_PAGE = 200;

/** A key as SQL Server compares it here: no case, no trailing spaces. */
const sqlKey = (s) => String(s ?? '').replace(/ +$/, '').toUpperCase();

const started = Date.now();
const now = new Date(started).toISOString();
const runFile = join(outDir, 'run.json');
const tc = await loadToolchain();
const counts = { total: 0, sampled: 0, decoded: 0, failed: 0, notFound: 0 };
let outputs = null;
let short = null;
const errorNames = {};

try {
  mkdirSync(outDir, { recursive: true });
  outputs = openOutputs(outDir); // also removes any file an earlier run left here
  rmSync(runFile, { force: true });
  rmSync(runFile + '.partial', { force: true });
  writeRunFile(runFile + '.partial', { now, options: TANZANIA, failed: counts.failed });
  const copy = JSON.parse(execFileSync('cargo', ['run', '-q', '--example', 'copy_sql'], { cwd: crate, encoding: 'utf8' }));
  const pool = await tc.getPool(config);
  const run = async (sql) => (await pool.request().query(sql)).recordset.map(asPluginRow);

  const requests = copy.sets.find((s) => s.name === 'requests');
  const dictSets = copy.sets.filter((s) => s.name !== 'requests');

  // Dictionaries, whole, a page at a time until a page comes back empty.
  const dictionaries = {};
  for (const set of dictSets) {
    const all = [];
    let after = '';
    for (;;) {
      const page = await run(fill(set.keyQuery.sql, { limit: DICT_PAGE, after }));
      if (page.length === 0) break;
      all.push(...page);
      after = String(page[page.length - 1].__key);
    }
    dictionaries[set.name] = all;
  }
  outputs.writeDict(dictionaries);
  // The code book and the site settings, once for the run.
  const ctx = await loadStageContext(server, now);

  let keys;
  if (givenKeys !== null) {
    keys = givenKeys;
  } else {
    // Rows spread across the whole table in key order: exactly the sample size when the table is
    // bigger, every row when it is not.
    const countRow = (await pool.request().query('SELECT COUNT(*) AS [n] FROM [DisalabData].[dbo].[REGDAT4]')).recordset[0];
    counts.total = Number(countRow.n);
    const pick = makePicker(counts.total, sampleSize);
    keys = [];
    let seen = 0;
    let after = '';
    for (;;) {
      const page = await run(fill(requests.keyQuery.sql, { limit: KEY_PAGE, after }));
      if (page.length === 0) break;
      for (const row of page) {
        if (pick(seen)) keys.push(String(row.LabNo));
        seen++;
      }
      after = String(page[page.length - 1].LabNo);
    }
    counts.sampled = keys.length;
    if (counts.total <= sampleSize) short = `the table has ${counts.total} requests, no more than the sample size, so all were taken`;
    if (keys.length < Math.min(sampleSize, counts.total)) {
      short = `WARNING: sampled ${keys.length}, fewer than the ${Math.min(sampleSize, counts.total)} wanted (the table changed while it was read?)`;
    }
  }

  const { raw, ts } = outputs;

  for (let at = 0; at < keys.length; at += DETAIL_PAGE) {
    let pageKeys = keys.slice(at, at + DETAIL_PAGE);

    // The six detail sets for this page of keys, grouped by key.
    const grouped = new Map(pageKeys.map((k) => [sqlKey(k), Object.fromEntries(DETAILS.map((d) => [d, []]))]));
    for (const d of requests.detailQueries) {
      for (const row of await run(fill(d.sql, { keys: pageKeys }))) {
        grouped.get(sqlKey(row.__key))?.[d.name].push(row);
      }
    }

    if (givenKeys !== null) {
      // A key with no registration row at the source is skipped, and counted.
      const found = pageKeys.filter((k) => grouped.get(sqlKey(k)).registration.length > 0);
      counts.notFound += pageKeys.length - found.length;
      pageKeys = found;
    }

    // The toolchain, several requests at once. It makes up to three database calls a result.
    // The stages themselves are synchronous, so the pinned clock never spans an await.
    const results = new Array(pageKeys.length);
    let next = 0;
    const worker = async () => {
      while (next < pageKeys.length) {
        const i = next++;
        try {
          results[i] = { ok: stages(await fetchRecpt(tc, pageKeys[i], server), ctx) };
        } catch (err) {
          results[i] = { name: String((err && (err.code || err.name)) || 'error') };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, pageKeys.length) }, worker));

    pageKeys.forEach((key, i) => {
      const r = results[i];
      if ('ok' in r) {
        raw.write(JSON.stringify({ key, rows: grouped.get(sqlKey(key)) }) + '\n');
        ts.write(JSON.stringify({ key, stages: r.ok }) + '\n');
        counts.decoded++;
      } else {
        counts.failed++;
        errorNames[r.name] = (errorNames[r.name] ?? 0) + 1;
      }
    });
  }
  await outputs.commit();
  writeRunFile(runFile + '.partial', { now, options: TANZANIA, failed: counts.failed });
  renameSync(runFile + '.partial', runFile);
} catch (err) {
  console.error(`failed: ${String((err && (err.code || err.name)) || 'error')}`);
  process.exitCode = 1;
  if (outputs) {
    await outputs.discard();
    rmSync(runFile, { force: true });
    rmSync(runFile + '.partial', { force: true });
  }
}

await tc.closeAllPools();
if (givenKeys !== null) {
  console.log(`keys given: ${givenKeys.length}`);
  console.log(`not found at the source: ${counts.notFound}`);
} else {
  console.log(`requests in the table: ${counts.total}`);
  console.log(`sampled: ${counts.sampled}`);
  if (short) console.log(short);
}
if (process.exitCode) console.log('the run failed: no output files were kept');
console.log(`decoded by the toolchain: ${counts.decoded}`);
console.log(`failed in the toolchain: ${counts.failed}`);
for (const [name, n] of Object.entries(errorNames)) console.log(`  error ${name}: ${n}`);
console.log(`seconds: ${Math.round((Date.now() - started) / 1000)}`);
process.exit(process.exitCode ?? 0);
