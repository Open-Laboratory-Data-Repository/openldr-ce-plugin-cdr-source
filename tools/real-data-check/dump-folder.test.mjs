// Run with: node --test tools/real-data-check/dump-folder.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkDumpFolder as check } from './dump-folder.mjs';

// The checker returns { problem, path }. These two views keep the tests short.
const checkDumpFolder = (dir, repo) => check(dir, repo).problem;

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

test('a path with a .. segment is refused, even when it would resolve to an allowed place', () => {
  // Built by hand: path.join would collapse the segment before the check saw it.
  const free = temp();
  assert.match(checkDumpFolder(`${free}/a/../run1`, repo) ?? '', /^refused: .*\.\./);
  assert.match(checkDumpFolder(`${repo}/tools/real-data-check/data/../data/run1`, repo) ?? '', /^refused: .*\.\./);
  assert.match(checkDumpFolder(`${free}/run1/..`, repo) ?? '', /^refused: .*\.\./);
  assert.equal(check(`${free}/a/../run1`, repo).path, null);
});

test('a name that only contains dots is not a .. segment', () => {
  const free = temp();
  assert.equal(checkDumpFolder(join(free, '..run1'), repo), null);
  assert.equal(checkDumpFolder(join(free, 'run..1'), repo), null);
});

test('an accepted folder returns the resolved absolute path that was checked', () => {
  const free = temp();
  const got = check(join(free, 'run1'), repo);
  assert.equal(got.problem, null);
  assert.equal(got.path, join(realpathSync(free), 'run1'));
  const data = check(join(repo, 'tools', 'real-data-check', 'data', 'run1'), repo);
  assert.equal(data.path, join(realpathSync(repo), 'tools', 'real-data-check', 'data', 'run1'));
});

test('a path through a link returns the link\'s target, so the caller writes where the check looked', () => {
  const free = temp();
  const target = join(free, 'target');
  mkdirSync(target);
  symlinkSync(target, join(free, 'link'));
  assert.equal(check(join(free, 'link', 'run1'), repo).path, join(realpathSync(target), 'run1'));
});

test('a refused folder returns no path', () => {
  assert.equal(check(join(repo, 'src', 'out'), repo).path, null);
  assert.equal(check('data/run1', repo).path, null);
});

test('a link that points into a git work tree is still refused', () => {
  const tree = temp();
  mkdirSync(join(tree, '.git'));
  mkdirSync(join(tree, 'inner'));
  const free = temp();
  symlinkSync(join(tree, 'inner'), join(free, 'link'));
  assert.match(checkDumpFolder(join(free, 'link'), repo) ?? '', /^refused: .*git work tree/);
  assert.match(checkDumpFolder(join(free, 'link', 'run1'), repo) ?? '', /^refused: .*git work tree/);
  assert.equal(check(join(free, 'link', 'run1'), repo).path, null);
});
