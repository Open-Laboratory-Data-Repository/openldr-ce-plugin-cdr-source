// The three files `dump.mjs` and `dump-twins.mjs` write. They are written under a `.partial` name and renamed to the
// final name only when the whole run has succeeded, so a failed run leaves nothing for
// `compare.py` or `decode_file` to read as if it were complete.
import { createWriteStream, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FINAL = ['dict.json', 'raw.ndjson', 'ts.ndjson'];
// The Rust output of an earlier run. It was made from the older rows, so a new dump removes it.
const OLDER = ['rs.ndjson', 'rs-check.ndjson'];

const ended = (stream) => new Promise((resolve) => (stream.closed ? resolve() : stream.end(resolve)));

export function openOutputs(dir) {
  const path = (name) => join(dir, name);
  const remove = () => {
    for (const name of [...FINAL, ...OLDER]) {
      rmSync(path(name), { force: true });
      rmSync(path(name) + '.partial', { force: true });
    }
  };
  remove(); // a file left by an earlier run must not be mistaken for this one
  const raw = createWriteStream(path('raw.ndjson.partial'));
  const ts = createWriteStream(path('ts.ndjson.partial'));
  return {
    raw,
    ts,
    writeDict: (dictionaries) => writeFileSync(path('dict.json.partial'), JSON.stringify(dictionaries)),
    /** Flushes both streams, then renames all three files. */
    async commit() {
      await Promise.all([ended(raw), ended(ts)]);
      for (const name of FINAL) renameSync(path(name) + '.partial', path(name));
    },
    /** Closes both streams and removes every file this run made. */
    async discard() {
      await Promise.all([ended(raw), ended(ts)]);
      remove();
    },
  };
}

/**
 * Writes `run.json` at `path`: the pinned clock, the site options and how many requests the
 * toolchain failed on. `compare.py` fails a run whose count is above 0 or missing. A twin run also
 * gives `prefixed`, how many lab numbers already start with the prefix; other runs leave it out.
 */
export function writeRunFile(path, { now, options, failed, prefixed }) {
  writeFileSync(path, JSON.stringify(prefixed === undefined ? { now, options, failed } : { now, options, failed, prefixed }) + '\n');
}
