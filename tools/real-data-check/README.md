# Real-data check

Checks that the Rust decode in `cdr-source` gives the same values as the toolchain, on real
requests from one source database.

## What it proves

On the requests it sampled from one database, the Rust decode and the toolchain's TypeScript
give the same value for every field.

## What it does not prove

- That either one is right. It compares two programs. It does not compare either with the lab.
- Anything about requests it did not sample, or about another database.
- The wasm build, or CE's copy around the decode. It runs the Rust natively.

## The three programs

1. `dump.mjs` reads a source database. It samples lab numbers spread across the whole table (exactly the sample size when the table is bigger, every request when it is not), fetches each
   request's rows and the dictionaries with the plugin's own statements, and runs the toolchain
   on the same request. It only sends SELECT statements. It writes its files under a `.partial`
   name and renames them when the run has succeeded. A failed run removes them and exits 1.
2. `examples/decode_file.rs` decodes the dumped rows with the Rust.
3. `compare.py` compares the two outputs, field by field.

The first program needs the toolchain's `tsx`, so run it from the toolchain's CLI folder. Give
`<dir>` as an absolute path, as the example does.
Set the connection as four separate values, so a password never goes into a connection string:

```sh
export CDR_CHECK_HOST=127.0.0.1
export CDR_CHECK_PORT=1433
export CDR_CHECK_USER=sa
export CDR_CHECK_PASSWORD=...

CHECK=<cdr-source>/tools/real-data-check
mkdir -p $CHECK/data/run1

cd <cdr-toolchain>/apps/cli
TZ=UTC node --import tsx $CHECK/dump.mjs $CHECK/data/run1 20000 [--concurrency 6]

cd <cdr-source>
cargo run --release --example decode_file $CHECK/data/run1
python3 $CHECK/compare.py $CHECK/data/run1
```

The database must be named `DisalabData`, and the dictionaries must be in `DisaGlobal` and
`DisalabDict` on the same server. Point it at a restored copy, never at a live system.

The programs print counts and field paths. They never print a row value, a lab number or a
name. The files in the folder do hold real rows.

## Where the data may go

`<dir>` must be an absolute path. `dump.mjs` refuses a relative one. It also refuses any folder
inside a git work tree, because git would pick up the real rows. Two kinds of folder are
accepted:

- `tools/real-data-check/data/` in this repository, or a folder under it. `.gitignore` covers it.
- A folder outside every git work tree, such as one under `/tmp` or your home folder with no
  `.git` above it.

The check runs before any connection is made and before any file is written. The rule is in
`dump-folder.mjs`. Test it with `node --test tools/real-data-check/dump-folder.test.mjs`.

## Delete `data/` after a run

`tools/real-data-check/data/` is git-ignored, and it holds real patient rows. Delete it when
the run is over:

```sh
rm -rf <cdr-source>/tools/real-data-check/data
```

## Reading the result

`compare.py` prints requests and fields compared, identical and different. For each field path
that differs it prints a count out of how many, and the two value types. List positions are
written `[]`. A list's length is its own field, written `[#len]`.

A Rust error line in `rs.ndjson` counts as a request missing in the Rust output, and the count of
error and bad-line entries is printed. A line in `ts.ndjson` or `rs.ndjson` that cannot be read
is counted and fails the run. A run that compared no request fails.

One known case is counted apart. A request that has two or more rows in `births` and differs
only in `.DobAge` is "known, two birth rows". The toolchain reads those rows in no fixed order,
so its own answer changes between runs. Any other difference in such a request still counts.

## Pass rule

Zero differing fields, and no request missing on either side, on at least 20,000 requests.
Known cases do not count against it. Exit code 0 means pass on what was sampled, and 1 means
a difference or a missing request. The sample size is the pass rule's other half: read the
"requests compared" line.
