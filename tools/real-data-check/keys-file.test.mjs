// Run with: node --test tools/real-data-check/*.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { KeysFileError, checkKeysFile, parseKeys } from './keys-file.mjs';

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('the keys come back in the order of the file, with or without a final newline', () => {
  assert.deepEqual(parseKeys('B2\nA1\nC 3\n'), ['B2', 'A1', 'C 3']);
  assert.deepEqual(parseKeys('B2\nA1'), ['B2', 'A1']);
});

test('an empty file is refused', () => {
  for (const t of ['', '\n']) assert.throws(() => parseKeys(t), /^Error: the keys file is empty$/);
});

test('a bad line is refused with its number and never its content', () => {
  const secret = 'SECRETKEY';
  const cases = [
    [`${secret}\n\n${secret}`, /^line 2: empty$/],
    [`${secret}\n${secret}é`, /^line 2: .*printable ASCII/],
    [`${secret}\n${secret}\r\n`, /^line 2: .*printable ASCII/],
    [`${secret}\n${secret}\t`, /^line 2: .*printable ASCII/],
    [`${secret}\n${'x'.repeat(201)}`, /^line 2: .*200/],
  ];
  for (const [text, pattern] of cases) {
    let message = '';
    try {
      parseKeys(text);
    } catch (err) {
      message = err.message;
    }
    assert.match(message, pattern);
    assert.ok(!message.includes(secret) && !message.includes('xxx'), 'no content');
  }
  assert.deepEqual(parseKeys('x'.repeat(200)), ['x'.repeat(200)]);
});

test('the file path must be absolute and its folder must pass the dump-folder check', () => {
  assert.match(checkKeysFile('keys.txt', repo).problem, /^refused: .*absolute/);
  assert.match(checkKeysFile(join(repo, 'src', 'keys.txt'), repo).problem, /^refused: .*git work tree/);
  const d = mkdtempSync(join(tmpdir(), 'cdr-keys-'));
  temps.push(d);
  assert.equal(checkKeysFile(join(d, 'keys.txt'), repo).problem, null);
});

test('every error parseKeys raises is a KeysFileError, so a caller can tell it from a system error', () => {
  for (const t of ['', 'a\n\nb', 'é']) assert.throws(() => parseKeys(t), KeysFileError);
});
