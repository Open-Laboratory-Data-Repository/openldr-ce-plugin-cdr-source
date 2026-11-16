// Run with: node --test tools/real-data-check/*.test.mjs
//
// The parts dump.mjs and dump-twins.mjs share. A fake `run` stands in for the database: it gets
// each filled statement and gives back rows.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DETAILS, connectionFromEnv, errorName, readDetails, readDictionaries, runEach, sqlKey } from './dump-parts.mjs';

/** The token filler of tests/plugin-rows.mts, written out so this file needs no TypeScript. */
const fill = (sql, t) =>
  sql
    .replace('{{limit}}', String(t.limit ?? 0))
    .replace('{{after}}', `'${String(t.after ?? '').replace(/'/g, "''")}'`)
    .replace('{{keys}}', (t.keys ?? []).map((k) => `'${k}'`).join(', '));

test('sqlKey compares as SQL Server does here: no case, no trailing spaces', () => {
  assert.equal(sqlKey('zz1  '), 'ZZ1');
  assert.equal(sqlKey('  zz1'), '  ZZ1');
  assert.equal(sqlKey(null), '');
  assert.equal(sqlKey(12), '12');
});

test('errorName keeps the code or the class name and never the message', () => {
  assert.equal(errorName(Object.assign(new Error('value ZZ1'), { code: 'EREQUEST' })), 'EREQUEST');
  assert.equal(errorName(new TypeError('value ZZ1')), 'TypeError');
  assert.equal(errorName(null), 'error');
  assert.equal(errorName('value ZZ1'), 'error');
});

test('connectionFromEnv names the first variable that is missing, and builds one shared config', () => {
  const env = { CDR_CHECK_HOST: 'h', CDR_CHECK_PORT: '14332', CDR_CHECK_USER: 'u', CDR_CHECK_PASSWORD: 'p' };
  const { config, server, problem } = connectionFromEnv(env);
  assert.equal(problem, undefined);
  assert.equal(config.server, 'h');
  assert.equal(config.port, 14332);
  assert.equal(config.database, 'DisalabData');
  assert.equal(server.config.database.connection_string, config);
  for (const name of Object.keys(env)) {
    assert.deepEqual(connectionFromEnv({ ...env, [name]: '' }), { problem: `${name} is not set` });
  }
});

test('readDictionaries reads each set a page at a time after the last key, until a page is empty', async () => {
  const rows = { a: [{ __key: 'A1' }, { __key: 'A2' }, { __key: 'A3' }], b: [] };
  const sent = [];
  const run = async (sql) => {
    sent.push(sql);
    const [, set, after] = sql.match(/^(\w+) after '(.*)'$/);
    return rows[set].filter((r) => r.__key > after).slice(0, 2);
  };
  const sets = [{ name: 'a', keyQuery: { sql: "a after {{after}}" } }, { name: 'b', keyQuery: { sql: 'b after {{after}}' } }];
  assert.deepEqual(await readDictionaries(run, fill, sets), { a: rows.a, b: [] });
  assert.deepEqual(sent, ["a after ''", "a after 'A2'", "a after 'A3'", "b after ''"]);
});

test('readDetails puts each row under its key as SQL Server matches it, and gives every key all six sets', async () => {
  const requests = { detailQueries: [{ name: 'registration', sql: 'reg {{keys}}' }, { name: 'tests', sql: 'tests {{keys}}' }] };
  const run = async (sql) =>
    sql.startsWith('reg') ? [{ __key: 'zz1  ', n: 1 }, { __key: 'OTHER', n: 9 }] : [{ __key: 'ZZ1', n: 2 }, { __key: 'ZZ1', n: 3 }];
  const grouped = await readDetails(run, fill, requests, ['ZZ1', 'ZZ2']);
  assert.deepEqual([...grouped.keys()], ['ZZ1', 'ZZ2']);
  assert.deepEqual(Object.keys(grouped.get('ZZ1')), DETAILS);
  assert.deepEqual(grouped.get('ZZ1').registration.map((r) => r.n), [1]);
  assert.deepEqual(grouped.get('ZZ1').tests.map((r) => r.n), [2, 3]);
  assert.deepEqual(grouped.get('ZZ2'), Object.fromEntries(DETAILS.map((d) => [d, []])));
});

test('runEach keeps the items\' order, runs no more than the limit at once, and counts a throw by name', async () => {
  let running = 0;
  let most = 0;
  const results = await runEach([1, 2, 3, 4, 5], 2, async (x) => {
    running++;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 5 - x));
    running--;
    if (x === 3) throw new RangeError('value 3');
    return x * 10;
  });
  assert.deepEqual(results, [{ ok: 10 }, { ok: 20 }, { name: 'RangeError' }, { ok: 40 }, { ok: 50 }]);
  assert.equal(most, 2);
  assert.deepEqual(await runEach([], 3, async () => 1), []);
});
