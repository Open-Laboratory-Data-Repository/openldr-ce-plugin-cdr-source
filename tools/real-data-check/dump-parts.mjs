// Parts shared by `dump.mjs` and `dump-twins.mjs`: the connection, reading the dictionaries and
// the six detail sets with the plugin's own copy statements, and running the toolchain on several
// requests at once. Nothing here prints, and nothing here names a row value.
//
// `fill` is the token filler of tests/plugin-rows.mts. It is handed in rather than imported, so
// this file loads in plain Node for the tests.

/** The six detail sets of a request, in the plugin's order. */
export const DETAILS = ['registration', 'tests', 'texts', 'audit', 'births', 'taken'];
export const KEY_PAGE = 10000;
export const DICT_PAGE = 1000;
export const DETAIL_PAGE = 200;

/** A key as SQL Server compares it here: no case, no trailing spaces. */
export const sqlKey = (s) => String(s ?? '').replace(/ +$/, '').toUpperCase();

/** What a failure is counted as: the error's code or class name, never its message. */
export const errorName = (err) => String((err && (err.code || err.name)) || 'error');

/**
 * The connection from CDR_CHECK_HOST, CDR_CHECK_PORT, CDR_CHECK_USER and CDR_CHECK_PASSWORD.
 * Returns `{ problem }` naming the first one that is not set, or `{ config, server }`: one config
 * object, for getPool and for the toolchain, so both share one pool.
 */
export function connectionFromEnv(env) {
  for (const name of ['CDR_CHECK_HOST', 'CDR_CHECK_PORT', 'CDR_CHECK_USER', 'CDR_CHECK_PASSWORD']) {
    if (!env[name]) return { problem: `${name} is not set` };
  }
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
  return { config, server: { config: { database: { driver: 'mssql', connection_string: config } } } };
}

/** Every dictionary set, whole, a page at a time until a page comes back empty. */
export async function readDictionaries(run, fill, dictSets) {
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
  return dictionaries;
}

/** The six detail sets for a page of keys, grouped by `sqlKey` of the key. */
export async function readDetails(run, fill, requests, pageKeys) {
  const grouped = new Map(pageKeys.map((k) => [sqlKey(k), Object.fromEntries(DETAILS.map((d) => [d, []]))]));
  for (const d of requests.detailQueries) {
    for (const row of await run(fill(d.sql, { keys: pageKeys }))) {
      grouped.get(sqlKey(row.__key))?.[d.name].push(row);
    }
  }
  return grouped;
}

/**
 * Runs `fn` on every item, `concurrency` at a time. Returns, in the items' order,
 * `{ ok: value }` or `{ name }` where `fn` threw, `name` being `errorName` of what it threw.
 */
export async function runEach(items, concurrency, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { ok: await fn(items[i]) };
      } catch (err) {
        results[i] = { name: errorName(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}
