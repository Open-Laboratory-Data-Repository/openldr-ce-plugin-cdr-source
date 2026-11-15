// Run with: node --test tools/real-data-check/dump-folder.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkDumpFolder } from './dump-folder.mjs';

const repo = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const temps = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cdr-dump-folder-'));
  temps.push(d);
  return d;
};
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

test('a relative path is refused', () => {
  assert.match(checkDumpFolder('data/run1', repo) ?? '', /^refused: .*absolute/);
  assert.match(checkDumpFolder('../data', repo) ?? '', /^refused: .*absolute/);
});

test('a path under this repository\'s src is refused', () => {
  assert.match(checkDumpFolder(join(repo, 'src', 'out'), repo) ?? '', /^refused: .*git work tree/);
});

test('this repository\'s own ignored data folder, and folders under it, are accepted', () => {
  assert.equal(checkDumpFolder(join(repo, 'tools', 'real-data-check', 'data'), repo), null);
  assert.equal(checkDumpFolder(join(repo, 'tools', 'real-data-check', 'data', 'run1'), repo), null);
});

test('a sibling of the data folder is refused', () => {
  assert.notEqual(checkDumpFolder(join(repo, 'tools', 'real-data-check', 'data2'), repo), null);
  assert.notEqual(checkDumpFolder(join(repo, 'tools', 'real-data-check'), repo), null);
});

test('a path under another repository is refused', () => {
  const other = temp();
  mkdirSync(join(other, '.git'));
  assert.match(checkDumpFolder(join(other, 'apps', 'cli', 'out'), repo) ?? '', /^refused: .*git work tree/);
});

test('a path with no .git above it is accepted', () => {
  const free = temp();
  assert.equal(checkDumpFolder(join(free, 'run1'), repo), null);
});
