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
 * Null when the dump may go in `dir`, else a one-line reason.
 * `repo` is this repository's root. The folder must be absolute. A folder inside any git work
 * tree is refused, because git would pick up the real rows. The one exception is this
 * repository's `tools/real-data-check/data/` folder, which .gitignore covers.
 */
export function checkDumpFolder(dir, repo) {
  if (!isAbsolute(dir)) return 'refused: the folder must be an absolute path';
  const real = realish(dir);
  if (inside(realish(join(repo, 'tools', 'real-data-check', 'data')), real)) return null;
  for (let cur = real; ; cur = dirname(cur)) {
    if (existsSync(join(cur, '.git'))) return 'refused: the folder is inside a git work tree';
    if (dirname(cur) === cur) return null;
  }
}
