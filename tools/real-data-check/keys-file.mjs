// The keys file of the real-data check: one request key per line, written by `from-copy.mjs` and
// read by `dump.mjs --keys-file`. It holds real lab numbers, so it follows the dump-folder rule.
import { dirname, isAbsolute } from 'node:path';

import { checkDumpFolder } from './dump-folder.mjs';

/** The only error `parseKeys` raises: a line number and a reason, never content. */
export class KeysFileError extends Error {}

/**
 * Reads the text of a keys file. Returns the keys in the order of the file.
 * An empty file, an empty line, a line over 200 characters or one that is not printable ASCII
 * throws an error with the line number and the reason, never the line.
 */
export function parseKeys(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.every((l) => l === '')) throw new KeysFileError('the keys file is empty');
  return lines.map((l, i) => {
    const n = i + 1;
    if (l === '') throw new KeysFileError(`line ${n}: empty`);
    if (l.length > 200) throw new KeysFileError(`line ${n}: longer than 200 characters`);
    if (!/^[\x20-\x7e]+$/.test(l)) throw new KeysFileError(`line ${n}: not printable ASCII`);
    return l;
  });
}

/** Decides whether a keys file may be read from `path`. Returns `{ problem }`, null when it may. */
export function checkKeysFile(path, repo) {
  if (!isAbsolute(path)) return { problem: 'refused: the keys file must be an absolute path' };
  return { problem: checkDumpFolder(dirname(path), repo).problem };
}
