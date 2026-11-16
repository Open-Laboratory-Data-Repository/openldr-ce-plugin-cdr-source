// Dumps a sample of source requests that have a twin in OpenLDR v1, for the real-data check of the
// v1 check (layers 2 and 3).
//
//   cd <cdr-toolchain>/apps/cli
//   TZ=UTC node --import tsx <cdr-source>/tools/real-data-check/dump-twins.mjs <dir> <n> \
//     --v1-db <name> --prefix <text> [--poc-format <f>] [--concurrency <n>]
//   TZ=UTC node --import tsx <cdr-source>/tools/real-data-check/dump-twins.mjs <dir> \
//     --labs-file <path> --v1-db <name> --prefix <text> [--poc-format <f>] [--concurrency <n>]
//
// With `--labs-file`, a text file with one lab number per line replaces the sample: the run takes
// the listed requests that have a twin, and no `<n>` is given. A line is trimmed, a blank line is
// skipped, and a lab number is 1 to 10 printable ASCII characters. The listed numbers reach the
// database only as parameters of the statement (`@lab0`, `@lab1`, ...), never in its text, at most
// LABS_PAGE to a statement. The tool reads the path and the numbers and prints neither.
//
// <dir> follows the same folder rule as dump.mjs. The connection comes from the same four
// variables: CDR_CHECK_HOST, CDR_CHECK_PORT, CDR_CHECK_USER, CDR_CHECK_PASSWORD. The source
// database is DisalabData, as for dump.mjs, and the v1 database `--v1-db` is on the same server.
// A login that can only read both is enough: every statement is one SELECT.
//
// The sample. A source request has a twin when v1 `Requests` holds a row whose `RequestID` equals
// the prefix followed by the trimmed lab number. The database decides that, with the source key
// column's collation, so case and trailing spaces count as SQL Server counts them. It counts those
// requests first, then takes `n` of them spread evenly across the table in key order (all of them
// when there are no more than `n`). A sampled request whose twin rows are gone when they are
// fetched is counted as "no twin when fetched" and left out of every file.
//
// One kind of request is outside the sample. The tool's key rule (normalizeLabNumber) keeps a lab
// number that already starts with the prefix, in any letter case, as it is: its twin key is the lab
// number itself, not the prefix followed by it. The twin test above never finds such a twin, so the
// request is never sampled. It is not counted by "no twin when fetched" either. Before sampling, one
// more statement counts the lab numbers that already start with the prefix, compared with the key
// column's collation. That count is printed and written into run.json as `prefixed`. The run does
// not fail on it, but a count above 0 means those requests were not checked.
//
// For each sampled request it reads the source rows with the plugin's own copy statements, as
// dump.mjs does, and the twin's rows with two statements:
//   SELECT [RequestID] AS [__key], * FROM [v1].[dbo].[Requests] WHERE [RequestID] IN (...) ORDER BY [RequestID], [OBRSetID]
//   SELECT [RequestID] AS [__key], * FROM [v1].[dbo].[LabResults] WHERE [RequestID] IN (...) ORDER BY [RequestID], [OBRSetID], [OBXSetID], [OBXSubID]
// Then it runs the toolchain: every stage, as dump.mjs does, and its check of the request against
// the twin (tests/check-stages.mts). The check is given the driver's rows, where a datetime is a
// Date whose UTC fields hold the wall clock. The files are given the same rows as CE hands them to
// the plugin (asPluginRow): a datetime is text.
//
// Output in <dir>, written under a `.partial` name and renamed only when the run has succeeded:
//   dict.json    as dump.mjs writes it
//   raw.ndjson   per request, `{ key, rows, twins }`: the six detail row sets and the twin's
//                rows, `{ requests, results }`, as CE hands them to the plugin
//   ts.ndjson    per request, `{ key, stages, check_input }`. `stages` holds the five stages of
//                dump.mjs and `check`, the toolchain's check in the form of a check fixture's
//                `expected`. `check_input` is what that check was given from the source side:
//                `fields`, the decoded request, and `kept`, the kept observations, as JSON
//   run.json     `{ now, options, failed }`. `options` holds the prefix and the point-of-care
//                format, so decode_file and check_file use the same. `failed` counts the
//                requests the toolchain threw on, in its stages or its check. They are in no file
//
// It prints counts and field names only: never a row value, a lab number, a name, an error
// message or the connection. A failure is counted by the error's code or class name.
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { checkDumpFolder } from './dump-folder.mjs';
import { DETAIL_PAGE, KEY_PAGE, connectionFromEnv, errorName, readDetails, readDictionaries, runEach, sqlKey } from './dump-parts.mjs';
import { openOutputs, writeRunFile } from './outputs.mjs';
import { makePicker } from './sample.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const crate = dirname(dirname(here));

const SOURCE = '[DisalabData].[dbo].[REGDAT4]';
const POC_FORMATS = ['facility_ward', 'district_facility_ward'];
const USAGE = [
  'usage: dump-twins.mjs <dir> <n> --v1-db <name> --prefix <text> [--poc-format <f>] [--concurrency <n>]',
  '       dump-twins.mjs <dir> --labs-file <path> --v1-db <name> --prefix <text> [--poc-format <f>] [--concurrency <n>]',
].join('\n');

/**
 * Reads the arguments. Returns `{ dir, sampleSize, labsFile, v1Db, prefix, pocFormat, concurrency }`,
 * or `{ problem }`. With `--labs-file`, `labsFile` is its path and `sampleSize` is null, and no `<n>`
 * may be given; without it, `labsFile` is null. The v1 database must be a plain name (letters,
 * digits, `_`), because it goes into the statements as a name. The prefix must be at most 32
 * printable ASCII characters, as the plugin's options require.
 */
export function parseArgs(argv) {
  const args = [...argv];
  const take = (name) => {
    const at = args.indexOf(name);
    if (at < 0) return null;
    const v = args.splice(at, 2)[1];
    return v === undefined ? undefined : v;
  };
  const v1Db = take('--v1-db');
  const prefix = take('--prefix');
  const pocFormat = take('--poc-format') ?? 'facility_ward';
  const concurrencyArg = take('--concurrency');
  const concurrency = concurrencyArg === null ? 6 : Number(concurrencyArg);
  const labsFile = take('--labs-file');
  const problem = (why) => ({ problem: `${why}\n${USAGE}` });
  let dir;
  let sampleSize = null;
  if (labsFile === null) {
    const [d, sampleArg, ...extra] = args;
    dir = d;
    sampleSize = Number(sampleArg);
    if (!dir || extra.length || !Number.isInteger(sampleSize) || sampleSize < 1) return problem('give a folder and a sample size of 1 or more');
  } else {
    const [d, ...extra] = args;
    dir = d;
    if (typeof labsFile !== 'string' || labsFile === '') return problem('--labs-file must name a file');
    if (!dir || extra.length) return problem('with --labs-file, give a folder and no sample size');
  }
  if (typeof v1Db !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(v1Db)) return problem('--v1-db must be a database name of letters, digits and _');
  if (typeof prefix !== 'string' || prefix.length > 32 || !/^[\x20-\x7e]*$/.test(prefix)) return problem('--prefix must be at most 32 printable ASCII characters');
  if (!POC_FORMATS.includes(pocFormat)) return problem(`--poc-format must be ${POC_FORMATS.join(' or ')}`);
  if (!Number.isInteger(concurrency) || concurrency < 1) return problem('--concurrency must be a whole number of 1 or more');
  return { dir, sampleSize, labsFile, v1Db, prefix, pocFormat, concurrency };
}

/** The most lab numbers one statement takes as parameters: SQL Server allows 2,100. */
export const LABS_PAGE = 1000;

/**
 * The lab numbers of a labs file's text: one per line, trimmed, blank lines skipped, repeats
 * dropped, in file order. Returns `{ labs }`, or `{ problem }` when the file lists none or a line
 * is not 1 to 10 printable ASCII characters. The problem names the line by number, never its text.
 */
export function parseLabs(text) {
  const labs = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lab = lines[i].trim();
    if (lab === '') continue;
    if (!/^[\x21-\x7e](?:[\x20-\x7e]{0,8}[\x21-\x7e])?$/.test(lab)) return { problem: `the labs file line ${i + 1} is not a lab number of 1 to 10 printable ASCII characters` };
    if (!labs.includes(lab)) labs.push(lab);
  }
  return labs.length ? { labs } : { problem: 'the labs file lists no lab number' };
}

/**
 * The listed lab numbers that have a twin, in key order. Returns `{ sql, params }`: the statement,
 * which names each number only as a parameter `@labN`, and the parameters, `{ name, value }` each.
 * Give it at most LABS_PAGE numbers.
 */
export function labsSql({ v1Db, prefix, labs }) {
  const params = labs.map((value, i) => ({ name: `lab${i}`, value: String(value) }));
  const list = params.map((p) => `@${p.name}`).join(', ');
  return { sql: `SELECT [s].[LabNo] FROM ${SOURCE} AS [s] WHERE [s].[LabNo] IN (${list}) AND ${hasTwin(v1Db, prefix)} ORDER BY [s].[LabNo]`, params };
}

/** A text literal: in quotes, with each quote doubled. */
const sqlText = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * The twin test of one source row `[s]`. `RequestID` is indexed, so SQL Server can seek it, or
 * join the two tables once, rather than read `Requests` for every source row, when the two key
 * columns have the same type. The prefix text takes the source column's collation. When the two
 * columns' collations differ, SQL Server refuses the statement; the made-up proof had one collation
 * on both, so it shows neither case.
 */
const hasTwin = (v1Db, prefix) =>
  `EXISTS (SELECT 1 FROM [${v1Db}].[dbo].[Requests] AS [q] WHERE [q].[RequestID] = ${sqlText(prefix)} + LTRIM(RTRIM([s].[LabNo])))`;

/** How many source requests have a twin. */
export const countSql = ({ v1Db, prefix }) => `SELECT COUNT(*) AS [n] FROM ${SOURCE} AS [s] WHERE ${hasTwin(v1Db, prefix)}`;

/** A LIKE pattern for text that starts with `prefix`: each wildcard and the escape mark escaped. */
const startsWith = (prefix) => sqlText(prefix.replace(/[!%_[]/g, (c) => `!${c}`) + '%');

/**
 * How many source lab numbers already start with the prefix, after a left trim, compared with the
 * key column's collation. Null for an empty prefix: the key rule has no such case then, and no
 * statement is sent.
 */
export const prefixedSql = ({ prefix }) =>
  prefix === '' ? null : `SELECT COUNT(*) AS [n] FROM ${SOURCE} AS [s] WHERE LTRIM([s].[LabNo]) LIKE ${startsWith(prefix)} ESCAPE '!'`;

/** The lines printed for the prefixed count. The second only when it is above 0. */
export function prefixedLines(n) {
  const lines = [`lab numbers that already start with the prefix: ${n}`];
  if (n > 0) {
    lines.push('  these requests are outside the sample: their twin key is the lab number itself, by another rule, so they were not checked');
  }
  return lines;
}

/** One page of the lab numbers that have a twin, in key order, after `after`. */
export const candidatesSql = ({ v1Db, prefix, after, limit }) =>
  `SELECT TOP (${Number(limit)}) [s].[LabNo] FROM ${SOURCE} AS [s] WHERE [s].[LabNo] > ${sqlText(after)} AND ${hasTwin(v1Db, prefix)} ORDER BY [s].[LabNo]`;

/** The twins' request rows. */
export const v1RequestsSql = (v1Db, twinKeys) =>
  `SELECT [RequestID] AS [__key], * FROM [${v1Db}].[dbo].[Requests] WHERE [RequestID] IN (${twinKeys.map(sqlText).join(', ')}) ORDER BY [RequestID], [OBRSetID]`;

/** The twins' result rows. */
export const v1ResultsSql = (v1Db, twinKeys) =>
  `SELECT [RequestID] AS [__key], * FROM [${v1Db}].[dbo].[LabResults] WHERE [RequestID] IN (${twinKeys.map(sqlText).join(', ')}) ORDER BY [RequestID], [OBRSetID], [OBXSetID], [OBXSubID]`;

/**
 * The v1 rows of each source key, matched as SQL Server matched them in the statements: no case,
 * no trailing spaces (`sqlKey`). `twinKeyOf(key)` gives the twin key, or null when there is none.
 * Returns key -> `{ requests, results }`, in the keys' order, for the keys that have a request row.
 */
export function groupTwins(keys, twinKeyOf, requestRows, resultRows) {
  const byTwin = new Map();
  const slot = (id) => {
    const k = sqlKey(id);
    if (!byTwin.has(k)) byTwin.set(k, { requests: [], results: [] });
    return byTwin.get(k);
  };
  for (const r of requestRows) slot(r.RequestID).requests.push(r);
  for (const r of resultRows) slot(r.RequestID).results.push(r);
  const out = new Map();
  for (const key of keys) {
    const twinKey = twinKeyOf(key);
    const twin = twinKey === null ? undefined : byTwin.get(sqlKey(twinKey));
    if (twin && twin.requests.length > 0) out.set(key, twin);
  }
  return out;
}

/**
 * Dumps `keys`, a page at a time. `fetchPage(pageKeys)` gives key -> `{ rows, twins, ... }` for
 * the keys whose twin it found; the rest count as `noTwin`. `decode(key, entry)` gives the ts
 * line's `{ stages, check_input }`, or throws: the request is then counted as `failed`, by
 * `errorName`, and goes in neither file.
 */
export async function dumpRequests({ keys, pageSize = DETAIL_PAGE, concurrency, fetchPage, decode, outputs, counts, errorNames }) {
  for (let at = 0; at < keys.length; at += pageSize) {
    const pageKeys = keys.slice(at, at + pageSize);
    const page = await fetchPage(pageKeys);
    const found = pageKeys.filter((k) => page.has(k));
    counts.noTwin += pageKeys.length - found.length;
    const results = await runEach(found, concurrency, (key) => decode(key, page.get(key)));
    found.forEach((key, i) => {
      const r = results[i];
      if ('ok' in r) {
        const { rows, twins } = page.get(key);
        outputs.raw.write(JSON.stringify({ key, rows, twins }) + '\n');
        outputs.ts.write(JSON.stringify({ key, stages: r.ok.stages, check_input: r.ok.check_input }) + '\n');
        counts.decoded++;
      } else {
        counts.failed++;
        errorNames[r.name] = (errorNames[r.name] ?? 0) + 1;
      }
    });
  }
}

/** Renames the three output files, then writes `run.json` with the failed count. */
export async function commitRun({ outputs, runFile, now, options, failed, prefixed }) {
  await outputs.commit();
  writeRunFile(runFile + '.partial', { now, options, failed, prefixed });
  renameSync(runFile + '.partial', runFile);
}

const asJson = (v) => JSON.parse(JSON.stringify(v));

/** A driver row without the `__key` column the statement added. The toolchain's own query has none. */
const withoutKey = ({ __key, ...rest }) => rest;

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.problem) {
    console.error(parsed.problem);
    process.exit(2);
  }
  const { sampleSize, v1Db, prefix, pocFormat, concurrency } = parsed;
  // Before any connection, and before any file is made: real rows must not land where git sees them.
  const folder = checkDumpFolder(parsed.dir, crate);
  if (folder.problem) {
    console.error(folder.problem);
    process.exit(2);
  }
  let listed = null;
  if (parsed.labsFile !== null) {
    let text;
    try {
      text = readFileSync(parsed.labsFile, 'utf8');
    } catch (err) {
      console.error(`the labs file cannot be read: ${errorName(err)}`);
      process.exit(2);
    }
    listed = parseLabs(text);
    if (listed.problem) {
      console.error(listed.problem);
      process.exit(2);
    }
  }
  const outDir = folder.path; // write to the path that was checked, never to the argument

  // Loaded here, not at the top, so the tests can import this file without the toolchain.
  const { asPluginRow, fetchRecpt, fill, loadToolchain } = await import('../../tests/plugin-rows.mts');
  const { TANZANIA, loadStageContext, refuseUnlessUtc, stages } = await import('../../tests/stages.mts');
  refuseUnlessUtc();
  const connection = connectionFromEnv(process.env);
  if (connection.problem) {
    console.error(connection.problem);
    process.exit(2);
  }
  const { config, server } = connection;
  const { checkStages, twinKey } = await import('../../tests/check-stages.mts');
  const { execFileSync } = await import('node:child_process');

  const options = { ...TANZANIA, requestIdPrefix: prefix, poc_format: pocFormat };
  const started = Date.now();
  const now = new Date(started).toISOString();
  const runFile = join(outDir, 'run.json');
  const tc = await loadToolchain();
  const counts = { withTwin: 0, prefixed: 0, sampled: 0, decoded: 0, failed: 0, noTwin: 0 };
  const verdicts = { passed: 0, failed: 0, none: 0 };
  const errorNames = {};
  let outputs = null;
  let short = null;

  try {
    mkdirSync(outDir, { recursive: true });
    outputs = openOutputs(outDir); // also removes any file an earlier run left here
    rmSync(runFile, { force: true });
    rmSync(runFile + '.partial', { force: true });
    writeRunFile(runFile + '.partial', { now, options, failed: counts.failed });
    const copy = JSON.parse(execFileSync('cargo', ['run', '-q', '--example', 'copy_sql'], { cwd: crate, encoding: 'utf8' }));
    const pool = await tc.getPool(config);
    const query = async (sql, params = []) => {
      const request = pool.request();
      for (const p of params) request.input(p.name, p.value);
      return (await request.query(sql)).recordset;
    };
    const run = async (sql) => (await query(sql)).map(asPluginRow);
    const requests = copy.sets.find((s) => s.name === 'requests');

    outputs.writeDict(await readDictionaries(run, fill, copy.sets.filter((s) => s.name !== 'requests')));
    const ctx = await loadStageContext(server, now);
    ctx.prefix = prefix; // the toolchain's stages use the same prefix as the Rust side

    const prefixed = prefixedSql({ prefix });
    const keys = [];
    if (listed !== null) {
      // The listed requests that have a twin, in place of the sample.
      const seenKeys = new Set();
      for (let at = 0; at < listed.labs.length; at += LABS_PAGE) {
        const { sql, params } = labsSql({ v1Db, prefix, labs: listed.labs.slice(at, at + LABS_PAGE) });
        for (const row of await query(sql, params)) {
          const key = String(row.LabNo);
          if (!seenKeys.has(sqlKey(key))) keys.push(key);
          seenKeys.add(sqlKey(key));
        }
      }
      counts.withTwin = keys.length;
      console.log(`lab numbers listed: ${listed.labs.length}`);
      console.log(`listed requests with a twin: ${counts.withTwin}`);
      counts.prefixed = prefixed === null ? 0 : Number((await query(prefixed))[0].n);
      for (const line of prefixedLines(counts.prefixed)) console.log(line);
    } else {
      // The candidates, counted, then walked in key order and sampled evenly.
      counts.withTwin = Number((await query(countSql({ v1Db, prefix })))[0].n);
      console.log(`requests with a twin: ${counts.withTwin}`);
      counts.prefixed = prefixed === null ? 0 : Number((await query(prefixed))[0].n);
      for (const line of prefixedLines(counts.prefixed)) console.log(line);
      const pick = makePicker(counts.withTwin, sampleSize);
      let seen = 0;
      let after = '';
      for (;;) {
        const page = await query(candidatesSql({ v1Db, prefix, after, limit: KEY_PAGE }));
        if (page.length === 0) break;
        for (const row of page) {
          if (pick(seen)) keys.push(String(row.LabNo));
          seen++;
        }
        after = String(page[page.length - 1].LabNo);
      }
      if (counts.withTwin <= sampleSize) short = `${counts.withTwin} requests have a twin, no more than the sample size, so all were taken`;
      if (keys.length < Math.min(sampleSize, counts.withTwin)) {
        short = `WARNING: sampled ${keys.length}, fewer than the ${Math.min(sampleSize, counts.withTwin)} wanted (the tables changed while they were read?)`;
      }
    }
    counts.sampled = keys.length;

    const twinKeyOf = (key) => {
      const t = twinKey(key, prefix);
      return t.throws ? null : t.v1;
    };
    const fetchPage = async (pageKeys) => {
      const grouped = await readDetails(run, fill, requests, pageKeys);
      const ids = pageKeys.map(twinKeyOf).filter((k) => k !== null);
      const twins = groupTwins(pageKeys, twinKeyOf, await query(v1RequestsSql(v1Db, ids)), await query(v1ResultsSql(v1Db, ids)));
      const out = new Map();
      for (const [key, twin] of twins) {
        out.set(key, {
          rows: grouped.get(sqlKey(key)),
          twins: { requests: twin.requests.map(asPluginRow), results: twin.results.map(asPluginRow) },
          driver: { requests: twin.requests.map(withoutKey), results: twin.results.map(withoutKey) },
        });
      }
      return out;
    };
    // The stages run on one live object and the check on a fresh one, as the fixture generator
    // does, so nothing the stages did to theirs can reach the check. The stages themselves are
    // synchronous, so the pinned clock never spans an await.
    const decode = async (key, entry) => {
      const st = stages(await fetchRecpt(tc, key, server), ctx);
      const live = await fetchRecpt(tc, key, server);
      const fields = asJson({ ...live, WardClinicResolved: live.WardClinicResolved ?? null });
      const kept = asJson(ctx.fns.supersedePanelIterations(ctx.fns.flattenDisa(live)).kept);
      const check = checkStages(live, entry.driver.requests, entry.driver.results, { key, prefix, pocFormat });
      verdicts[check.passed === true ? 'passed' : check.passed === false ? 'failed' : 'none']++;
      return { stages: { ...st, check }, check_input: { fields, kept } };
    };
    await dumpRequests({ keys, concurrency, fetchPage, decode, outputs, counts, errorNames });
    await commitRun({ outputs, runFile, now, options, failed: counts.failed, prefixed: counts.prefixed });
  } catch (err) {
    console.error(`failed: ${errorName(err)}`);
    process.exitCode = 1;
    if (outputs) {
      await outputs.discard();
      rmSync(runFile, { force: true });
      rmSync(runFile + '.partial', { force: true });
    }
  }

  await tc.closeAllPools();
  console.log(`sampled: ${counts.sampled}`);
  if (short) console.log(short);
  console.log(`no twin when fetched: ${counts.noTwin}`);
  if (process.exitCode) console.log('the run failed: no output files were kept');
  console.log(`decoded and checked by the toolchain: ${counts.decoded}`);
  console.log(`  check passed: ${verdicts.passed}, failed: ${verdicts.failed}, no verdict: ${verdicts.none}`);
  console.log(`failed in the toolchain: ${counts.failed}`);
  for (const [name, n] of Object.entries(errorNames)) console.log(`  error ${name}: ${n}`);
  console.log(`seconds: ${Math.round((Date.now() - started) / 1000)}`);
  process.exit(process.exitCode ?? 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
