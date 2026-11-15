// Decides where the real-data check may write the real rows it dumps.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** The real path of `p`, or of its nearest existing parent with the rest added, so a link cannot hide a folder. */
function realish(p) {
  let rest = '';
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return resolve(p);
    rest = rest ? join(basename(cur), rest) : basename(cur);
    cur = parent;
  }
  return rest ? join(realpathSync(cur), rest) : realpathSync(cur);
}

function inside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Decides where the dump may go. Returns `{ problem, path }`.
 * On refusal, `problem` is a one-line reason and `path` is null. When the dump may go in `dir`,
 * `problem` is null and `path` is the resolved path that was checked. The caller must create and
 * write that path, not `dir`, because the operating system resolves a link in `dir` after `..`
 * has been applied, and the check does not.
 * `repo` is this repository's root. The folder must be absolute and must have no `..` segment.
 * A folder inside any git work tree is refused, because git would pick up the real rows. The one
 * exception is this repository's `tools/real-data-check/data/` folder, which .gitignore covers.
 */
export function checkDumpFolder(dir, repo) {
  if (!isAbsolute(dir)) return refuse('the folder must be an absolute path');
  if (dir.split(/[\\/]/).includes('..')) return refuse('the folder must not contain a ".." segment');
  const real = realish(dir);
  if (inside(realish(join(repo, 'tools', 'real-data-check', 'data')), real)) return { problem: null, path: real };
  for (let cur = real; ; cur = dirname(cur)) {
    if (existsSync(join(cur, '.git'))) return refuse('the folder is inside a git work tree');
    if (dirname(cur) === cur) return { problem: null, path: real };
  }
}

function refuse(reason) {
  return { problem: `refused: ${reason}`, path: null };
}
