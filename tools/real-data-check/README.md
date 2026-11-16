# Real-data check

Checks that the Rust stages in `cdr-source` give the same values as the toolchain, on real
requests from one source database. There are five stages: `request` (the decoded request),
`observations`, `audit`, `payload` and `fhir`. Each is compared apart.

## What it proves

On the requests it sampled from one database, for each stage the Rust side produces, the Rust
and the toolchain's TypeScript give the same value for every field.

## What it does not prove

- That either one is right. It compares two programs. It does not compare either with the lab.
- Anything about requests it did not sample, or about another database.
- The wasm build, or CE's copy around the decode. It runs the Rust natively.

## The three programs

1. `dump.mjs` reads a source database. It samples lab numbers spread across the whole table (exactly the sample size when the table is bigger, every request when it is not), fetches each
   request's rows and the dictionaries with the plugin's own statements, and runs the toolchain
   on the same request, every stage of it, through `tests/stages.mts`. It pins the toolchain's
   clock to one time for the whole run and writes that time and the site options to `run.json`,
   so the Rust side can use the same. `run.json` also gives `failed`: how many requests the
   toolchain threw on. Those requests are in no output file, so they cannot be compared. It only sends SELECT statements. It writes its files under
   a `.partial` name and renames them when the run has succeeded. A failed run removes them and
   exits 1.
2. `examples/decode_file.rs` decodes the dumped rows with the Rust. It writes all five stages.
3. `compare.py` compares the two outputs, stage by stage and field by field.

A fourth program, `from-copy.mjs`, replaces the row fetching in `dump.mjs` when the rows come from
a CE copy. See "Rows from a CE copy" below.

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

## Rows from a CE copy

`dump.mjs` fetches the rows itself and converts them the way CE does, with a hand copy of CE's
row conversion. That leaves one thing unproven: decoding rows that CE itself copied and stored.
`from-copy.mjs` closes it. It turns an export of a copy's stored rows into the same `dict.json`
and `raw.ndjson`, so `decode_file` cannot tell the difference.

The export is a file with one JSON object per line, in any order:
`{ "set_name", "detail_name", "key", "seq", "row" }`. `set_name` is the plugin's set (`requests`,
`parameters`, `panels`, `locations`, `users`, `comments` or `wards`). For `requests`, `detail_name`
is one of `registration`, `tests`, `texts`, `audit`, `births`, `taken`, and `key` is the lab
number. For a dictionary set, `detail_name` is the set's name and `key` is its own key. `seq` is
the row's position within its detail and key, from 0. `row` is the row as a plugin receives it.

```sh
node <cdr-source>/tools/real-data-check/from-copy.mjs <export file> <dir>
```

It connects to nothing. It prints counts (rows read, rows per set, requests written, requests with
no registration row) and never a key or a value. A line it cannot read stops it with exit code 1
and a message that gives the line number and the reason, not the line. A duplicate row (same set,
detail, key and seq) also stops it. It follows the folder rule below, and it never writes beside
the export file. It writes both files under a `.partial` name and renames them on success, so a
failure leaves nothing to read.

It also writes `keys.txt` in `<dir>`: one request key per line, in the order of `raw.ndjson`. It
holds real lab numbers, so it follows the same folder rule. It does not write `run.json` or
`ts.ndjson`. Those come from `dump.mjs`.

`dump.mjs` can take the keys from that file instead of sampling:

```sh
TZ=UTC node --import tsx <cdr-source>/tools/real-data-check/dump.mjs <dir> --keys-file <path> [--concurrency <n>]
```

With `--keys-file` it does not count or sample. It uses exactly the keys in the file, in the
file's order, and gives no sample size. The path must be absolute, the file must exist, and its
folder must pass the folder check. An empty file, or a line that is empty, over 200 characters or
not printable ASCII, stops it with exit code 1 and the line number, never the line. A key with no
registration row at the source is counted as `not found at the source`, printed, and left out of
both output files. It prints `keys given: N` and never a key.

A run on a copy uses two folders, A and B:

1. Run `from-copy.mjs` on the export into folder A. A gets `dict.json`, `raw.ndjson` and `keys.txt`.
2. Run `dump.mjs <B> --keys-file <A>/keys.txt`. B gets its own `dict.json`, `raw.ndjson`, `ts.ndjson`
   and `run.json`. The toolchain still reads the source database, for exactly the lab numbers the
   copy holds.
3. Copy `ts.ndjson` and `run.json` from B into A.
4. Run `decode_file` and `compare.py` on A.

B's `raw.ndjson` and A's should hold the same rows (compare them as parsed JSON). That is the
direct test that the rows CE stored equal the rows the tool builds itself. A request the source
lacks shows up in `compare.py` as missing from the toolchain output.

How a copy run differs from a direct run: the rows `decode_file` reads come from CE's store, not
from the source database. Dictionary rows come out in byte order of the key, where a direct run has
the order SQL Server gives (no case). The same rows are there, in a different order for keys that
differ only by case.

Test it with `node --test tools/real-data-check/*.test.mjs`. The `compare.py` tests need `python3`.

## The twin run

The plugin also checks each request against its twin in OpenLDR v1. The twin run proves that
check on real requests that have a twin, in two layers.

- Layer 2, the check alone. The Rust check runs on the exact inputs the tool's check was given:
  the tool's decoded request, its kept observations and the twin's rows. This proves the port of
  the check, whatever the decode does.
- Layer 3, the whole plugin. `decode_file` decodes the same rows with the plugin's own decode and
  checks them. Where the plugin decodes differently on purpose, a verdict can differ.

The commands, in order. The connection is the same four variables as above. The source database
is the one `dump.mjs` reads, and `--v1-db` names the v1 database on the same server. A login that
can only read both is enough.

```sh
CHECK=<cdr-source>/tools/real-data-check
mkdir -p $CHECK/data/twins

cd <cdr-toolchain>/apps/cli
TZ=UTC node --import tsx $CHECK/dump-twins.mjs $CHECK/data/twins 20000 --v1-db <v1 database> --prefix <prefix> [--poc-format facility_ward] [--concurrency 6]

cd <cdr-source>
cargo run --release --example decode_file $CHECK/data/twins
cargo run --release --example check_file $CHECK/data/twins
python3 $CHECK/compare.py $CHECK/data/twins --allowed $CHECK/allowed-differences.json
```

`dump-twins.mjs` takes only source requests that have a twin. The database decides that: v1
`Requests` must hold a row whose `RequestID` is the prefix followed by the trimmed lab number,
compared with the key columns' own collation. It prints that count first. Then it takes the sample
size of them, spread evenly across the table in key order, or all of them when there are no more.
`--poc-format` is how v1's point-of-care text splits, `facility_ward` (the default) or
`district_facility_ward`. It follows the folder rule below and prints counts only, as `dump.mjs`
does.

To run chosen requests instead of a sample, give `--labs-file <path>` in place of the sample size:

```sh
TZ=UTC node --import tsx $CHECK/dump-twins.mjs $CHECK/data/twins --labs-file <path> --v1-db <v1 database> --prefix <prefix>
```

The file holds one lab number per line. A line is trimmed, a blank line is skipped, a repeat is
dropped, and a lab number is 1 to 10 printable ASCII characters; any other line stops the run
before a connection, naming its line number only. The run takes the listed requests that have a
twin, by the same twin test, and prints `lab numbers listed: N` and `listed requests with a twin:
M`. The numbers reach the database only as parameters of the statement (`@lab0`, `@lab1`, and so
on, at most 1,000 to a statement), never in its text. Keep the file outside git, as the dump
folder: lab numbers are patient data.

One kind of request is outside the sample. The tool keeps a lab number that already starts with
the prefix, in any letter case, as its twin key, without adding the prefix again. The twin test
above never finds those twins, so those requests are never sampled. Before sampling, the tool
counts the lab numbers that already start with the prefix, compared the way the database compares
the key column. It prints `lab numbers that already start with the prefix: N` and writes N into
`run.json` as `prefixed`. When N is above 0 it prints one more line saying those requests are
outside the sample. The run does not fail on it, but those requests were not checked. It counts a failure by the error's code or class name, never by its message.

What each file holds:

- `dict.json`: the dictionaries, as `dump.mjs` writes them.
- `raw.ndjson`: per request, `{ key, rows, twins }`. `twins` is `{ requests, results }`, the twin's
  v1 rows as CE hands them to the plugin. A datetime is text.
- `ts.ndjson`: per request, `{ key, stages, check_input }`. `stages` holds the five stages and
  `check`, the tool's check, in the form of a check fixture's `expected`. The tool's check was
  given the driver's rows, where a datetime is a date. `check_input` is what the tool's check was
  given from the source side: `fields`, the decoded request, and `kept`, the kept observations.
- `run.json`: `{ now, options, failed, prefixed }`. `options` holds the prefix and the point-of-care
  format, so `decode_file` and `check_file` use the same. `prefixed` is the count above. `failed` counts the requests the tool threw on,
  in its stages or in its check. Those requests are in no other file.
- `rs.ndjson`: from `decode_file`, every stage of the plugin, `check` included.
- `rs-check.ndjson`: from `check_file`, per request, `{ key, stages: { check_alone } }`: the Rust
  check run on `check_input` and `twins`, in the same form as `check`. It is written under a
  `.partial` name and renamed when whole, so a run that stops leaves no half file.

A new dump, by `dump.mjs` or `dump-twins.mjs`, removes any `rs.ndjson` and `rs-check.ndjson` in its
folder, and their `.partial` files, before it writes. They were made from the older rows.

`compare.py` sees a twin run when a `ts.ndjson` line has `check` or `rs-check.ndjson` exists. It
then prints two more blocks after the five stages:

- `check_alone` compares the tool's `check` with `check_alone`. Nothing is allowed here but the
  pairing of `pairs-latest-runs` and `pairs-marks-aside`, the format marks of `format-marks`, the
  panel of `panel-among-source-panels` and the yen sign and runs of spaces of `yen-and-spaces`
  (below). `--allowed` can name this stage or `check` for those five faults only, and `check` for
  `information-missing-kept`:
  an entry of another fault that does stops the run with exit code 2. The check alone reads the
  tool's kept rows, which lack a result "Information missing", so that fault moves nothing here.
- `check` compares the tool's `check` with the plugin's. Besides the usual counts it prints how many
  requests passed on both sides, failed on both, passed in the tool and failed in the plugin, and the
  reverse. Under the reverse, the requests the tool failed and the plugin passed, it counts the
  requests by each request field that is not a match in the tool and a match in the plugin. For the
  requests whose verdict differs, it counts the differing fields by name: a request
  field such as `request.ward`, a result field such as `results.coded_value`, or a path. It prints
  `none` when no verdict differs. Then, for the requests the tool failed, it counts the requests by
  each request field that is not a match (`ward only_v1`, `sex mismatch`), and the requests with a
  result mismatch and with a result only in v1.

The header of `compare.py` also prints the `prefixed` count when `run.json` has it.

A twin run passes when the five stages pass as above, `check_alone` is identical for every request,
no request is missing from either side of `check`, every request has a verdict on both sides, and no
request passed in the tool and failed in the plugin. Each of the last two counts, when above 0, gets
its own line that starts `layer 3 fails:`. In a twin run every request has a twin, so a verdict on
one side only is a request that side did not check. A request the tool passed and the plugin failed
goes to the operator. Any other difference in `check` does not fail the run. A request the tool
failed and the plugin passed is reported and does not fail it. It is the evidence of layer 3: each
request whose verdict differs must be put down to one of the fixes, by its field names. One that
cannot be is a defect. On real data the run should cover at least 20,000 requests.

The tools were proven on made-up data. `tests/generate-fixtures.mts` with `CDR_FIXTURE_V1_DB` set
also makes a made-up v1 database on the scratch server, with one twin for each source request that
a check case uses. The four commands above, run against it through a login that can only read, gave
every stage identical, `check_alone` identical and the verdict table. They also failed where they
should: a request with no twin was never sampled, a twin made to differ gave the same failed
verdict on all three sides, and a request on which the tool's check threw was counted in `run.json`
and made `compare.py` fail.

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

`compare.py` prints one block per stage. Each block gives requests and fields compared,
identical and different. For each field path that differs it prints a count out of how many,
and the two value types. List positions are written `[]`. A list's length is its own field,
written `[#len]`.

A stage that no line of `rs.ndjson` carries is reported as `not produced by the Rust side`, and
fails the run. A Rust line that carries other stages but not this one counts against this stage.
A Rust error line in `rs.ndjson` counts as a request missing in the Rust output, and the count of
error and bad-line entries is printed. A line in `ts.ndjson` or `rs.ndjson` that cannot be read
is counted and fails the run. A stage that compared no request fails.

`compare.py` also reads `run.json` and prints `failed in the toolchain: N`. A run with N above 0
fails, because those requests were never compared. A `run.json` that is missing, cannot be read,
or has no `failed` count fails too. A `run.json` from before this check has no count, so dump
that run again.

No case is counted apart. There was one: a request with two or more birth rows that differed only
in `.DobAge` passed whatever the plugin's date was. It is gone. The date the birth rows give is now
worked out again on every request whose rows give one (`birth_date`), and its check runs on each of
them whether or not a field differs (see `date of birth from the birth rows not held` below).

## After a fault is fixed

A fix that changes the output on purpose writes the change down in two places.

- `tests/overrides/<fixture>.json` is for the golden tests. It holds a list of
  `{ fault, stage, path, was, now }`. The path uses `.key` and `[n]`. `was` is the value the
  toolchain's `expected.<stage>` holds there, and the test fails when it is not. Leave `was` out
  when the path is absent. `now` is the fixed value. Leave `now` out when the fix removes the
  path. The file name is the fixture's name.
- `allowed-differences.json` (this folder) is for `compare.py`. It holds a list of
  `{ fault, stage, paths }`, where each path has every `[n]` written `[]`. Run
  `python3 compare.py <dir> --allowed allowed-differences.json`.

A listed path is not enough. Each fault has a rule in `compare.py`, one small function in
`RULES`, that the two values of the field must pass. A differing field is allowed only when its
path is listed for that stage and the rule of that entry's fault holds. A request counts as
allowed only when every field it differs at is allowed. Otherwise the request is different, and
all its differing fields are listed under `fields different`.

| Fault | The tool's value `a` and the plugin's value `b` must be |
|---|---|
| `exponent-zeros` | Both text. `b` with the zeros that end its exponent removed is `a` |
| `neutral-messages` | Both text. One of the four old clauses in `a`, replaced by its new clause, is `b`. The exponent and birth date fixes may be in the same message |
| `birth-index-date` | The birth rows give a date (`birth_date`). `.DobAge`: `a` is an ISO time, and `b` is the same date as `MM/DD/YYYY` and is the rows' date. A message or `dob_raw`: `a` with its long date text written `MM/DD/YYYY` is `b`, and a `dob_raw` is the rows' date. A date of birth: `a` is null or absent, and `b` is the rows' date as the path writes it (as under `birth-date-by-age`). An age: `a` is null or absent, and `b` is the age the plugin's own date of birth and reference date give, with the stage's date of birth the rows'. `dob_or_age_raw`: `b` is absent |
| `middle-name` | `a` null or absent, `b` a text that is not blank. A `given[#len]`: `b` is `a` plus 1, with no list counted as 0 |
| `organism-stems` | `a` is `bacteria` and `b` is `fungus` or `parasite` |
| `context-9-to-13` | The result's parameter has a record in `<dir>/dict.json` whose byte 121 is 9 to 13 or 160 |
| `date-with-no-time` | The record holds a long date with a zero time. A date field: the first record field of the path's chain (table below, in order) that holds a date has a zero time, `b` is that date with no time in the stage's own text, and `a` is null or absent, or another text where the field replaces a fallback. A chain whose first date has a time allows nothing. A date of birth: `a` is null or absent, the collected date has a zero time, no birth row holds a date, the age is not all 0, and `b` is the whole text of the collected date minus the age, as that path writes a date. An age: `b` is the age the plugin's own date of birth and reference date give (below), and on the same request a date of birth gained as above or a date field that moved as above. `patient_data{#len}`: `a` 0, `b` absent, and a date of birth gained. A finding: see below |
| `no-age-no-birth-date` | No birth row holds a date and the record holds no stored age (below). A date of birth (`.DobAge`, `date_of_birth`, `dob_or_age_raw`, `birthDate`): `a` is the same calendar date as the tool's own collected date in that stage, and `b` is null or absent. An age: `b` null or absent, and the date of birth on the same request passed. `patient_data{#len}`: `a` absent, `b` 0, and the date of birth passed. A finding: see below |
| `dates-out-of-order` | The plugin's finding list ends with one `dates_out_of_order` finding and the tool's has none. That finding equals, in every key and value, the one the tool works out again from the plugin's own request stage (the four request dates) and payload stage (each `lab_requests[]` row's `analysis_at`, `authorised_at` and panel code). Two timed steps are out of order only when more than 10 minutes apart. A row on panel ARTID, EIDID, VLID, TBCOL or COL gives no pair. The worst severity is the worst of each side's own list. In the payload the `data_quality` block may come with the finding, its `audited_at` the `now` of `run.json` |
| `age-in-days` | The record holds days above 0 at bytes 417 and 418, and a collected date the plugin reads (with or without a time), and the birth rows give no date. The date of birth is the collected day less the days. A date of birth: `b` is that date as the path writes it (`MM/DD/YYYY` in the request, `YYYY-MM-DD` in the payload and FHIR, the raw text only for a year that is not four digits), whatever `a` is. An age: `b` is the age the plugin's own date of birth and reference date give, and the stage's date of birth passed. A finding: see below |
| `birth-date-estimated` | The birth rows give no date, and the stored age gives a date of birth from a collected date the plugin reads: days above 0, or days 0 and years above 0, with or without a time. The field is in a lab request's `source_payload.request_facts` (payload) or a ServiceRequest's `extension` (FHIR). That object or list on the plugin's side is the tool's with exactly one item added last to the list: `{ code: "birth-date-estimated", valueBoolean: true }` in `attributes`, or the `urn:openldr:ext:request-attribute` extension with the code `birth-date-estimated` in `urn:openldr:cs:request-attribute` and `valueBoolean` true. A request facts object the tool has empty may gain `attributes` with that one item. Nothing else in it may change |
| `birth-date-by-age` | The birth rows give two or more distinct days, or one day beside a row that gives none (the plugin skips that row; the tool may have read it first). The date of birth is the first of them, earliest first, that is the collected day less the stored days, else the earliest (`birth_date`). A date of birth: `b` is that date as the path writes it (`MM/DD/YYYY` with the year padded to four digits in the request, `YYYY-MM-DD` in the payload, and in FHIR for a real date with a year of 1000 or more, no raw text), whatever `a` is. An age: as under `age-in-days`, against this date. A finding list may end with `birth_dates_disagree` exactly when no day was confirmed: see below |
| `taken-date-by-collected` | The registration has no taken date of its own (bytes 615 to 618) and the taken rows give two or more distinct days. The taken date is the first of them, earliest first, on the collected day, else the earliest, as `YYYY-MM-DD` with the year not padded. `.TakenDateTime` and each `lab_requests[].taken_datetime`: `b` is that text, whatever `a` is. An age, where the first lab request has no `received_at` and no `collected_datetime` and its `taken_datetime` is that text: `b` is the age the plugin's own date of birth and that date give. A FHIR `effectiveDateTime` of a DiagnosticReport or an Observation, where no lab request of the plugin's payload has a `collected_datetime`, or a QuestionnaireResponse's `authored`, where none has a `received_at` either: `b` is the taken text, or absent when it is not a real date with a four-digit year. A finding: see below |
| `runs-per-order` | A test code whose `tests` rows hold two or more order numbers (`TESTINDEX`, less 100 above 100) is ordered on the registration at least once. The kept runs and the dropped runs are worked out again from the tool's own `observations.all` (below). The field is in the part of its stage this fault moves, and the whole of that part holds: the observations' `kept` and `superseded`; the audit's and the payload block's findings, worst severity and `scanned_observations`; each lab request's run fields (status, times, tester, authoriser, analyzer, rejection), `lab_results`, `isolates` and `susceptibility_tests`; in FHIR the reports' `status`, `issued`, `resultsInterpreter` and `result`, the ServiceRequests' `status` and run extensions, the Observations of the results, isolates and tests, and the documentation after them. A value another fault's fix moves in that part is left to that fault's rule, run on the value worked out again |
| `frame-11-clinical-info` | The request has a text row whose `TESTCODE` is `.....` and whose `FRAMEREF` is 11 (the last such row), and its text is not blank and not code-shaped: a clinical text. The text is the row's `TXT1DATA_STATUS` from byte 16, Latin-1, NUL read as space, trimmed. Code-shaped: at least one part, and every part one ASCII letter, two digits, then nothing or a point and one or two digits, the parts split on commas, semicolons, slashes and spaces. `.ICD10`: `a` is the frame 11 text and `b` is null. `.ClinicalDiagnosisText`: `a` is the frame 12 text (null with no frame 12 row), and `b` is the frame 11 text, `; `, the frame 12 text when frame 12 is not blank, else the frame 11 text alone. A lab request's `icd10_codes`: `b` is null. Its `clinical_info`: `b` is that diagnosis text trimmed, else the plugin's own request stage's `ClinicalDiagnosis` trimmed, else null. A ServiceRequest's `note[#len]` and `note[0].text`: one note holding that `clinical_info`, or no note when it is null. A blank or code-shaped frame 11 moves nothing and is outside the gate, so any difference there fails. One shape turns a pass into a fail and is not allowed away: a clinical frame 11 text that v1 also holds in `ICD10ClinicalInfoCodes`. The tool's `icd10` row matched it; the plugin's `icd10` source is null, so the row is only in v1 and the check fails. Layer 3 then fails the run on that request. On the sample there are none: v1's `ICD10ClinicalInfoCodes` is empty on all 250 requests with a frame 11 text (catalogue A19) |
| `number-not-comment` | A slot of type 1 or 2 in the request's `tests` rows (bytes 80 on of `TESTDATA_STATUS`, trimmed, 12-byte slots: code, type, entered flag, five raw bytes) that the tool looked up as a comment: the run's `TESTCODE` is not blank, `<dir>/dict.json` has the parameter (by its `CODE`) with a comment context, the slot's first text row (same `TESTCODE`, `TESTINDEX` and `FRAMEREF`) is absent or blank, and the context holds a comment, not blank, whose code is the raw bytes trimmed with the NULs dropped. The tool's number is the comment's first four characters read as a little-endian float32, the plugin's the raw bytes' first four. The tool's side is rebuilt with the plugin's number, and a field the rebuild changes must equal the plugin's, or be a change another fault's rule allows on the rebuilt value: the request's `Value`; the observations' `value` and `valueStr`; a lab result's `numeric_value`, `result_value`, `numeric_comparator` and `raw_value`, a limit at the site's offsets censoring each number as the payload does; an Observation's `valueQuantity` `value` and `comparator`; in the audit and the payload's block, the slot's `result_unrealistic_numeric` and `result_format_microscopy_count` findings worked out for the plugin's number in place of the tool's, the worst severity of the list, and the block gone with its last finding. Each of these fails closed: a finding the plugin's number gives where the tool's gave none (its place in the list is not known); a number that is not finite, or two slots of one panel, code and tool number with two plugin numbers (the whole request is refused); a slot in a documentation panel (FHIR `valueDecimal` answers) or an antibiotic whose raw text is S, I or R (susceptibility tests), whose paths are not listed; and a request stage whose `TestResults` do not keep the rows' order, since the item is found by the row's place and the slot's. Where `runs-per-order` holds on the stage, its part of the stage is checked by that rule asking this one field by field, and this rule's own probe only looks there for a slot still at the tool's number |
| `pairs-latest-runs` | The two check blocks only, `check_alone` and `check`. A (panel code, parameter code) group of the check's result level that takes the latest-rows pairing (ruling P15). Each group is worked out again with a port of the check's result level (`pairs_results`), never read from the plugin's check, from the kept rows the block's check was given (the tool's line's `check_input.kept` in `check_alone`, the plugin's own observations stage `kept` in `check`, which the observations block holds to the tool's) and v1's rows (the tool's own check's `v1.observations`). It is paired as the tool pairs it first (main's pairing: first unused v1 row whose `result` matches, else the first unused). Under ruling P15 the latest rows are taken only where main's pairing leaves a row of v1 whose status is not `match` and the latest rows make every v1 row a match. So, where the kept source rows outnumber v1's rows, v1 holds at least one, and that pairing leaves a row holding a v1 row whose status is not `match`, the latest-rows pairing is tried: each earlier source row first, only in the source, with the reason `earlier row of this test; v1 holds fewer rows` (a below-detection zero keeps its own reason and status), then v1's N rows paired with the last N source rows by the tool's pairing. The group takes it only when every row holding a v1 row then has the status `match` (the status the row rollup gives, with synthesised and overflow matches, a text field's match once its format marks are set aside, and a `result` or `text_value` match once v1's yen sign is read as a backslash and each run of spaces as one, as under `yen-and-spaces`); that group is in the gate, and main's pairing stands otherwise. v1 does not always hold the latest row, so the tool's pairing stands wherever it passes, and wherever neither passes. The gate does not ask that the source rows be different runs: two rows of one run are gated too, which is why the reason names a row. The tool's check is rebuilt with each gated group's rows put in place of its own, the result summary counted again from the rows and `passed` decided again from the request summary, the request fields and the rows. A field the rebuild changes must equal the plugin's. Where the tool's check does not hold the same source rows in the group (in `check`, the plugin kept other runs), nothing is rebuilt and the field is not allowed. Any other group is outside the gate, among them a group with v1 rows as many as the source's or more, or with none, and a group the tool's pairing passes: any difference there fails |
| `format-marks` | The audit, the payload and the two check blocks. In the audit and the payload: a slot of type 5 or 6 in the request's `tests` rows whose value, as the decoder reads it, holds a format mark (`^B`, `^S` or `^I`, read once from the left). The value is the slot's first text row (same `TESTCODE`, `TESTINDEX` and `FRAMEREF`) up to its first `º` when the run's `TESTCODE` is not blank, `<dir>/dict.json` has the parameter and the row is not blank; else a comment of the parameter's context whose code is the raw bytes trimmed with the NULs dropped; else the raw bytes. The lines are the plugin's own observations `kept` items of type 5 or 6 with a text value (the observations block holds the list to the tool's); each must be a slot of its run (test code, index, datestamp, place, code and type) whose value is its `valueStr`, or the request fails. The finding `result_text_format_marks` is worked out from them: info, `<n> result line(s) hold format marks.`, `lines` the count of lines whose value holds a mark, `marks` the marks seen, sorted, each once. The tool's side is rebuilt with it before the first patient, dates or birth dates finding, else last, with the worst severity of the list and, in the payload, the block that comes with it, stamped with `now`. A field the rebuild changes must equal the plugin's, or be a change another fault's rule allows on the rebuilt value. A mark only in a run the plugin dropped gives no finding. In the check blocks: a group of the result level that holds a kept text line (type 5 or 6) with a mark in a text its `result` or `text_value` field compares. The kept rows and v1's rows are those of `pairs-latest-runs`. The port of the result level pairs on the stored text first, as the tool does (where that fails, it pairs again as `pairs-marks-aside` says), and in those two fields of a text line, where the stored text does not match, tries again with the source's marks set aside (on the source side only), with the reason `equal once format marks are set aside` or `substring match once format marks are set aside`. Where that does not match either, it takes the yen try of `yen-and-spaces` on the marks-aside text, and a match there has the yen reason only. The tool's check is rebuilt with the rows of each such group, and of each group `pairs-latest-runs` gates, worked out again, the summary counted again and `passed` decided again. Only these may differ, each to the rebuilt value: the status and reason of the `result` and `text_value` fields of a marked line, that line's row status, the summary's match and mismatch counts, its count of rows only in the source, and `passed`. A row's status can move from a mismatch to only in the source: a marked line whose v1 row holds a coded value has a `text_value` only in the source, so once `result` matches with the marks set aside the row is only in the source. A field's status moves only from a mismatch to a match, so no other count of fields moves, and no row can become only in v1, since a kept row always has a parameter code for its description. The v1 column, the printed values and every other row must be the tool's, but where `pairs-marks-aside` moves the pairing |
| `information-missing-kept` | The observations, the audit, the payload, FHIR and the whole plugin's check. A slot of the request's `tests` rows whose value, as the decoder reads it (as under `format-marks`), is "information missing", trimmed, case ignored, of a type other than 1, 2, 7 and 8 and a code other than `RJREA` and `RJREM`. Each such slot must be an item of the tool's `observations.all` that the plugin's `flatten` keeps and the tool's dropped, with that value, in a run that holds an item the tool kept, or the request fails. The kept and dropped runs are worked out again as under `runs-per-order` (below), each side with its own `flatten`. The tool's side is rebuilt with the rows kept: `kept` with each row in its place, where its run is kept, the items after it the tool's moved down one place (from the number rule's rebuild where `number-not-comment` gates the request), and the dropped runs' `observationCount`; the audit's `scanned_observations`, and the `panel_iterations_superseded` and `panel_specimen_mismatch` findings counted again, with the payload's block; in FHIR the documentation (Questionnaires, then QuestionnaireResponses) worked out again from the kept items, with the tool's patient, order and `authored`, the tool's own documentation being what the same function gives its kept items. A field the rebuild changes must equal the plugin's, or be a change another fault's rule allows on the rebuilt value. In the whole plugin's check: each (panel code, parameter code) group that holds a kept row with that text (the plugin's own observations `kept`; the tool kept none) is worked out again with the port of the result level, with the groups `format-marks` and `pairs-latest-runs` rebuild, the summary counted again and `passed` decided again; only `passed`, the summary, the count of rows and the rows of such a group may differ, each to the rebuilt value. It fails closed, and the request fails, where a kept row is not documentation (its lab result and Observation are not worked out again), is of an antibiotic or a microscopy count, or its parameter is kept in another panel too (findings of their own). On a request in the `runs-per-order` gate that rule decides: its recompute keeps the rows |
| `pairs-marks-aside` | The two check blocks only, `check_alone` and `check`. A (panel code, parameter code) group of the check's result level that holds a kept text line (type 5 or 6) with a format mark in a text its `result` or `text_value` field compares, and whose tool's pairing leaves a row holding a v1 row whose status is not `match`. The kept rows and v1's rows are those of `pairs-latest-runs`. The group is worked out again with the port of the result level, which pairs in three attempts, the first that makes every row holding a v1 row a match winning: the tool's pairing (first unused v1 row whose `result` matches on the stored text, else the first unused), then the latest rows where `pairs-latest-runs` applies, then the tool's pairing again with the match test reading the `result` field as the check compares it: the stored text first and, in a text line, the source's marks set aside after that (on the source side only). If none wins, the tool's pairing stands. The tool's check is rebuilt with every marked or paired group worked out again, the summary counted again and `passed` decided again; in `check`, on a request in the gate of `information-missing-kept`, with that rule's groups too, so a request in several gates is held to the rebuild of all. Only these may differ under this rule, each to the rebuilt value: any field of a row of a group that takes the marks-aside pairing (its v1 column, its fields, its status), the summary and `passed`. The printed source values keep their marks. A group in the gate that does not take it must hold the tool's pairing. A group with no marked line, or whose tool's pairing passes, is outside the gate: any difference there fails |
| `panel-among-source-panels` | The two check blocks only, `check_alone` and `check`. A request whose registration record (`raw.ndjson`) gives test orders, 7-byte slots from byte 187, the code the first 5 characters, Latin-1, NUL read as space, trimmed, a blank slot no order, whose first order matches none of the panel codes of the tool's own check (`v1.all_panel_codes`) and another order matches one, each pair compared as the check compares a panel: equal after a trim and lower-casing. The row is worked out again as `diff_record` gives it: the first panel against each v1 code in turn, then each later order, in the request's order, against each v1 code in turn, the first pair that matches kept. The row is `match`, the source the order that matched, v1 the code it matched, no reason, and the note `matched via DISA fallback candidate`, or `matched via DISA + v1 fallback candidate` when the code is not v1's first. The tool's own row must be the first order against v1's first code, `mismatch` with the reason `string differs`, or the request fails. The tool's check is rebuilt with that row, the request summary counted again from the rows, and `passed` decided again from the result level as the rules that move it rebuild it on the request (`information-missing-kept` in `check`, else every marked or paired group, else the groups `pairs-latest-runs` gates, else the tool's). Only these may differ under this rule, each to the rebuilt value: the panel row's source, v1, status, reason and note, the request summary's match and mismatch counts, and `passed`. A request whose first order is in v1, or none of whose orders is, or with no registration record, is outside the gate: any difference there fails |
| `yen-and-spaces` | The two check blocks only, `check_alone` and `check`. A (panel code, parameter code) group of the check's result level that holds a kept row, of any type, where a text its `result` or `text_value` field compares holds a run of two or more spaces (the source's, in a text line with its marks set aside) or, on v1's side, a yen sign (U+00A5) or such a run; and a request whose v1 `clinical_info` (the tool's row's `openldr_v1`) holds a yen sign or such a run, or whose `clinical_info` candidates such a run. The candidates are the ones the check of the block was given: `Notes`, `NotesText`, `ClinicalDiagnosis` and `ClinicalDiagnosisText` of the tool's `check_input.fields` in `check_alone`, of the plugin's own request stage in `check`, there with frame 11's texts after them where frame 11 holds clinical text. The port of the result level compares `result` and `text_value` as the check does: the stored text, then in a text line the marks set aside, then on that text (in another line on the stored text) v1's yen sign read as a backslash and each run of spaces read as one, on both sides, taking only a match, with the reason `equal once a yen sign or a run of spaces is set aside` or `substring match once a yen sign or a run of spaces is set aside`. The pairing's match test does not read it: the yen try is for a field of a pair only (catalogue A25). `clinical_info` is worked out as `diff_record` gives it: the first candidate that matches as stored, else the first that matches so read, with its fallback note, else the first. The tool's own `clinical_info` row must be what its own inputs give as stored, or the request fails. The tool's check is rebuilt with the result level as the rules that move it rebuild it on the request (so each gated group worked out again), the `clinical_info` row where the second try gives it, the panel row where `panel-among-source-panels` moves it, the request summary counted again from those rows and `passed` decided again. Only these may differ under this rule, each to the rebuilt value: the status of a row of a gated group and the status and reason of its `result` and `text_value` fields, the `clinical_info` row's source, status, reason and note where the second try gives it, the counts of both summaries that can move (the request summary's only-in-v1 count too, where the first pair of `clinical_info` was only in v1), and `passed`. A source's yen sign is never read as a backslash. Codes, numbers, dates and every other field are outside the gate: any difference there fails |

The `context-9-to-13` rule reads the parameter code from the same result: `.Code` in the
request, `.paramCode` in the observations, `.observation_code.concept_code` in the payload, and
the Observation's `.code.coding[0].code` in FHIR. It needs `<dir>/dict.json`, which the dump
writes. When the allowed file names this fault and `dict.json` cannot be read, the run stops with
exit code 2.

The `date-with-no-time`, `no-age-no-birth-date`, `age-in-days`, `birth-date-estimated`,
`birth-date-by-age`, `taken-date-by-collected`, `runs-per-order`, `frame-11-clinical-info`,
`number-not-comment`, `format-marks` and `information-missing-kept` rules read the request's own rows in `<dir>/raw.ndjson`, which the dump writes: the first
registration row, the birth rows, the taken rows, the test rows and the text rows. A long
date is day, month, year low byte, year high byte, read with JavaScript's date rollover. It has a
zero time when its four date bytes are not all NUL or space and its two time bytes are both NUL.
The stored age is the whole years at byte 414 and the whole days at bytes 417 and 418,
little-endian. Byte 416 is not part of it. A record too short to hold byte 418 holds no stored
age, and neither does one with years and days both 0. A birth row gives a day when its `DOBDATE`
starts with `YYYY-MM-DD`, month 1 to 12 and day 1 to 31, as the decoder reads it; a row that
gives none is skipped, and two rows on one day are one day. Of the distinct days, sorted by number,
one is the date the birth rows give; of two or more, the one the collected day less the stored
days confirms, else the earliest; none when no row gives a day. One function in `compare.py`,
`birth_date`, says so for every rule. A taken row gives a day when its `TAKENDATE` reads as
`Core.DateOnlyIso` reads it: a whole number, `-`, two digits, `-`, two digits. The date of birth from the
age is, as `dob_or_age` in `src/records.rs` works it out: with days above 0, the collected day
less that many calendar days; with days 0 and years above 0, the collected date less that many
calendar years. No time of day is used. A request with no readable record never passes any of
these rules. A long date holds a time when its two time bytes are not both NUL or space.

The `runs-per-order` rule works the runs out again as the plugin does. The registration's orders
are its 20 slots of 7 bytes from byte 187, the code in the first 5, Latin-1, NUL read as space,
trimmed, a blank slot skipped and repeats kept. A run is a `tests` row: `TESTCODE` trimmed and
`TESTINDEX`, or 0 when it is not a number. A run with no result counts too. A code's order numbers
are its runs' distinct indexes less 100 above 100, sorted. The i-th order number goes to the code's
i-th order, and one past the last order goes to the last order; for the tool's rule it goes to no
order. From the tool's `observations.all` the items the decoder drops are dropped again (empty
values, unresulted items, stray status flags, the two rejection codes). The plugin keeps a result
whose text is "information missing" (catalogue A22), and the tool drops it, so each side's lists
are worked out with that side's own rule: the tool's without the row, the plugin's with it. On
the tool's list the tool's rule, the latest run per test code, must give the tool's own `kept` and
`superseded`, or the request is not allowed. The plugin's rule keeps the latest run per test code
and order: the later `datestamp`, none being earliest, then the higher index. A code with no order
keeps the tool's rule. The dropped runs are sorted by code in the order the tool's own list gives
the codes, then by index, and each names the winner of its own order. An order moved when its
kept runs differ between the two rules.

Each check below rebuilds the tool's side of a part: what the runs give is worked out again, and
every other value is the tool's own. Where the plugin differs from the rebuilt part, the rule of
another fault must allow the difference, as it would outside this gate: an entry of the allowed
file for the stage lists the path, and that fault's rule holds with the rebuilt value as the
tool's. A context code the plugin decodes in a kept result (`context-9-to-13`), a message in the
neutral wording (`neutral-messages`), a date with no time (`date-with-no-time`) and the other
rules are so decided on the rebuilt value, never let through. Anything else that differs fails.

Two older rules are looser than this gate allows, so here the value is worked out again on top
of them. A difference `context-9-to-13` allows (that rule checks only that the parameter is at
context 9 to 13) must be the decoder's own (`result_item` in `src/request.rs:414-437`): the tool's
rebuilt value is the result's raw code, trimmed, and the plugin's is the description of the
comment of the parameter's context and that trimmed code in `<dir>/dict.json` (the parameter found by its `CODE`, the
comment by its context and `CODE`, each as SQL Server compares keys, the first row winning),
trimmed. Where `dict.json` holds no such comment, or a blank one, the decoder keeps the code, so
the plugin's value must be the code and no difference is allowed. Only a coded result's value
text passes: `value` and `valueStr` in the observations, `result_value`, the kept raw code at
`raw_result.raw_value` and the `numeric_value` each text reads as in the payload (a code padded in
its slot, such as `POS` and two spaces, has its raw text kept on both sides, and only its value
text differs), and the coded
value's `display` and `text` in FHIR. A result of a numeric type, a FHIR code or quantity, and
any other path that rule lists are refused here. An isolate's `organism_type` must be the
plugin's own class of the organism's description (`classify` in `src/codebook.rs`, a fungus or
parasite stem needing no end of word, with the no-growth codes); `organism-stems`, which lets any
bacterium become a fungus or a parasite, does not decide it here. Outside this gate both older
rules are as they were.

Then:

- Observations: `kept` and `superseded` are the plugin's rule's, with the tool's values.
- Audit and the payload's block: the finding list is the tool's with its dropped-run findings
  (`panel_iterations_superseded`, one block) replaced where they stood by those of the plugin's
  dropped runs, and each `panel_specimen_mismatch` finding counted again: the plugin's kept
  observations of its panel, corroborated and a warning when it has some, with the tool's own
  message for that count. The plugin's own `birth_dates_disagree` and `dates_out_of_order` at its
  end are their own rules'. The tool's own block must be the findings of its own dropped list,
  which also gives each panel's description, and the tool's count must be its own kept count. Each
  side's worst severity is the worst of its own list.
  `scanned_observations` is the count of kept observations. The payload's block is there exactly
  when a finding is, with the tool's `audited_at`, or the `now` of `run.json` where the tool has
  none.
- Each order's run fields are worked out again from the raw `tests` rows, under both rules, as
  `status_by_obr` in `src/payload.rs` does. Every run is an iteration, linked to an order by its
  index with 100 taken off once more (A14), by the same linking as the results: a spare run goes to
  the last order. The winner is the latest linked run (the later `DATESTAMP`, then the higher
  index), the first the lowest index. A test row's header is the first 80 bytes of
  `TESTDATA_STATUS`: the reviewer's initials at bytes 77 to 79, the reviewed time a long date and
  time at 21, the analysis time one at 15, the analyzer code at 56 to 60 and the tester's initials
  at 74 to 76, NUL dropped and trimmed, a year 2000 to 2100 only and 00:00 none. An order holding a
  coded rejection (`RJREA` in the tool's `observations.all`, first per order) is `X`, one with no
  kept observation `I`, else `F` with the winner's reviewed time when the winner's header holds
  reviewer initials, and `R` when not. `analysis_at` is the first run's, `tested_by`,
  `authorised_by` and the request facts' `analyzer_code` the winner's, the two people named by
  the users of `<dir>/dict.json`, and `rejection_code` and `rejection_reason` the rejection's. The
  tool's rule must give the tool's own values on every order, or the request is not allowed. The
  isolates are worked out the same way: one per kept ORGS observation with a value that links to
  an order and is not documentation, by run then slot, its code the raw text or the value, its
  display the value text, and its display and type otherwise those of the tool's own isolate of
  that code. A code no tool isolate shows takes the description of its organism row (context 50
  of the comments in `<dir>/dict.json`) and the type the tool's own classes give that description
  (`classify` in the toolchain's `codebook.ts`, with the no-growth codes); the plugin's own isolate
  must then hold the plugin's class, as above. The susceptibility tests are worked out the same way too: one per
  kept antibiotic observation (context 79 or 60) read S, I or R, linked to an order and not
  documentation, in observation order, with the nearest isolate, and the parameter's description
  and units from `<dir>/dict.json` (bytes 12 to 41 and 126 to 135 of its record). The tool's rule
  must give the tool's own isolates and tests. An order moved when its kept runs or any of these
  fields differ between the rules.
- Payload: the same orders in the same order, and every lab request's run fields are the plugin's
  rule's, whether or not they differ from the tool's. Every result is, one for one, a kept
  observation that links to an order and is not documentation (a form panel of the site, or a
  questionnaire parameter of `<dir>/dict.json`): its test code, order, number in its run,
  parameter code and type byte, and its isolate: an ORGS result's own, an antibiotic's with S, I
  or R the nearest isolate with growth, else none. A result of an order that did not move is
  rebuilt as the tool's, in order, but for `isolate_index`. One of an order that moved is rebuilt
  as the plugin's with the raw text and value text of its kept observation, the tool's values, or
  a limit where one censored it. The isolates are the plugin's rule's, with the first lab
  request's sex and ward and one age on all, and the susceptibility tests the plugin's rule's. No
  other lab request field may differ under this rule. So a result of an order that moved is
  checked on who it is (test code, order, number in its run, parameter code, type byte), its raw
  text, its value text and its isolate only. Its numeric value, units, range, flags and display
  are not checked here, and a censored value is matched on its comparator only. The same builder
  writes every other result, which the run compares in full.
- FHIR: each side's own payload must pass the payload check. One Observation per lab result, one
  per isolate and one per susceptibility test follow the reports, then documentation. Every
  Observation's `effectiveDateTime` is that of the first report, and is not compared with the
  tool's here. A result Observation of an order that did not move is rebuilt as the tool's, in
  order, but for its `id`; one of an order that moved names its order, its number and its
  parameter code, and holds its result's value. Each `id` is its place in the list. Each isolate
  and each susceptibility test is the one `src/fhir.rs` writes for the plugin's own isolate or
  test, an isolate with the tests that name it as members. The documentation is rebuilt as
  `src/fhir.rs` writes it from the recompute's kept documentation, the tool's values: a
  Questionnaire and a QuestionnaireResponse per form (the site's form of a form panel, else the
  panel's code), each answer a number of a numeric type or the value text, each item's text the
  parameter's description, with the tool's patient, first order and `authored`. The tool's own
  tests and documentation must be what the same rebuild gives on its side. A ServiceRequest is `revoked` exactly
  when its order is `X`, and its extensions are the tool's with the analysis time, tester,
  analyzer and rejection its lab request gives in their places, and the mark of an estimated date
  of birth last where that fault's gate holds. A report's `status`, `issued` and
  `resultsInterpreter` are the ones its lab request gives, and its `result` lists its own result
  Observations, then its own isolates. No other field of a Patient, Specimen, Organization,
  ServiceRequest or report is this fault's. Where this rule holds, the `birth-date-estimated` rule
  leaves the run fields out of the lists it compares.

The rule reads `<dir>/dict.json` and the site in `run.json`; when the allowed file names this
fault and `dict.json` cannot be read, the run stops with exit code 2. A site other than
`tanzania` has no header slots here, so its gated requests are not allowed. Not worked out again,
so such a request fails the run: a run newly kept whose results raise an audit finding of their
own (a result format, a microscopy panel with an antibiotic, one parameter under two panels): the
rule expects the tool's finding list with only the dropped-run block replaced and the specimen
counts redone (`runs_expected_findings`), so any other new finding fails the request. Such a
finding at `error` can also newly hold the request in the plugin. A difference where two rules
read one whole list at once, such as a finding of the date of birth that appears beside a message
in the neutral wording, fails as it does outside this gate. Sort the run's failures by these
causes before reading them as faults.

The text of a date with no time is the one each stage writes: `MM/DD/YYYY` in the request stage
and in a finding's details, and `YYYY-MM-DD` in the payload and in FHIR, with no time and no zone.
A value at 00:00, or with the site's `tz`, fails. A year that is not four digits keeps the
request's text in the payload and has no FHIR value, as the decoder writes it.

An age is worked out again from the plugin's own payload. The date of birth is
`.patient.date_of_birth`. The reference date is the first text among the first lab request's
`received_at`, `collected_datetime` and `taken_datetime`; for `age_years_at_received` with no lab
request, the record's received in lab date, then its registered date. `age_years_at_received` is
the calendar years between them and `patient_age_days` the whole days, as `src/payload.rs`
counts them. With either date missing, or a birth after the reference, the age must be null or
absent. A date that does not read fails the rule.

The record field each date path can come from, in the stage code:

| Stage | Path | From | `a` may be another text |
|---|---|---|---|
| request | `.CollectedDateTime` | collected | no |
| request | `.ReceivedInLabDateTime` | received in lab | no |
| request | `.RegisteredDateTime` | registered | no |
| audit, payload `data_quality` | `anomalies[].details.collected_at_raw` | collected | no |
| audit, payload `data_quality` | `anomalies[].details.received_at_raw` | received in lab | no |
| payload | `.lab_requests[].collected_datetime` | collected | no |
| payload | `.lab_requests[].received_at` | received in lab, else registered | yes |
| payload | `.lab_requests[].registered_at` | registered | no |
| fhir | `.resources[].collection.collectedDateTime` | collected | no |
| fhir | `.resources[].receivedTime` | the payload's `received_at` | yes |
| fhir | `.resources[].authoredOn` | registered | no |
| fhir | `.resources[].effectiveDateTime` | collected, else the taken time, which is not a long date | yes |
| fhir | `.resources[].authored` | the payload's `received_at`, else collected | yes |

A finding that appears or goes. In the audit stage and the payload's `data_quality`, a path of the
finding list, or the worst severity, is allowed under either fault when that fault's gate holds,
the two lists are the same once the `dob_future_dated` and `dob_after_specimen_date` findings are
taken out, and the two sides hold a different list of those. Then, per class of those two:

- On both sides, the two findings are equal, apart from a detail date that passes the date field
  rule above.
- Only in the plugin, under `date-with-no-time` only: its severity is `error`, its `dob_raw` is a
  whole `MM/DD/YYYY` date, and its message holds that text in quotes. Either `dob_raw` is the date
  of birth worked out from the age, or, for `dob_after_specimen_date`, its `collected_at_raw` or
  `received_at_raw` is that field's zero-time date with no time and `dob_raw` is two days or more
  after it.
- Only in the tool, under `no-age-no-birth-date` only: the date of its `dob_raw` is the record's
  collected date, which holds a time.

Under `age-in-days` the lists are checked another way, since the tool's date of birth read the
wrong bytes and a finding may change, appear or go. The plugin's `DobAge` in its own request stage
must be the date of birth from the age. Its findings that read the date of birth must be exactly
the ones its own request stage gives, in every key and value (`dob_future_dated` against the
`now` of `run.json`, `dob_after_specimen_date` against the earliest of its taken, collected and
received dates). Every other finding is the same on both sides and in order. What the tool's
findings of the date of birth said is not checked.

Under `taken-date-by-collected` the lists are checked the same way, against the plugin's own
request stage, whose `TakenDateTime` must be the taken date the rows give: the
`dob_after_specimen_date` finding reads the earliest of the taken, collected and received dates,
so its `taken_at_raw` can change and the finding can appear or go.

Under `birth-date-by-age` the lists are checked the same way, against the date the birth rows give,
and one more finding is allowed. The plugin's list ends with `birth_dates_disagree` exactly when no
day was confirmed, and holds it nowhere else. That finding equals, in every key and value, the one
the tool works out again from the rows and the record: class `birth_dates_disagree`, severity
`warn`, the fixed message, `details.dates` the distinct days as `YYYY-MM-DD` earliest first, and
`details.age_days` the stored days, or null when they are 0 or the record is too short. It comes
after a `dates_out_of_order` finding, and each is checked by its own rule.

The worst severity on each side must be the worst of that side's own list. An absent one counts
as none. In the payload, when one side has no `data_quality` block at all, its `audited_at` is
allowed too, when the side that has it holds the `now` of `run.json`. Each such request is counted on the line
`findings that appear or go: N requests` under the fault's `allowed` line. The plugin's last
findings may also be `dates_out_of_order`, when it equals the one the tool works out from the
plugin's own request and payload stages, and after it `birth_dates_disagree`, when it equals the
one worked out from the rows and the record. Any other change in the findings fails.

A rule runs only for a field that differs. So a finding or a fix that stops appearing would be the
same on both sides, and pass. Seven checks run on every request to catch that, and each prints its
count:

- `dates_out_of_order missing: N requests`, in the audit and payload stages when the allowed file
  names `dates-out-of-order`. The plugin's own dates give the finding, and the plugin's list holds
  none.
- `zero-time date missing: N requests`, in the request stage when the allowed file names
  `date-with-no-time`. `CollectedDateTime`, `ReceivedInLabDateTime` or `RegisteredDateTime` has a
  zero time in the record, and the plugin's value is not that date as `MM/DD/YYYY`. A field that
  neither side holds is not checked.
- `date of birth from the age days not held: N requests`, in every stage the allowed file names
  `age-in-days` for, on each request in that fault's gate. The plugin's value at a date-of-birth
  path or an age that either side holds is not the one the rule works out, the request stage's
  `.DobAge` is missing or not it, its worst severity is not the worst of its own list, or its
  findings that read the date of birth are not its own.
- `mark of a date of birth from the age not held: N requests`, in the payload and FHIR stages
  when the allowed file names `birth-date-estimated` for them, on each request in that fault's
  gate. A lab request of the plugin's payload, or a ServiceRequest of its FHIR, whose list is not
  the tool's with the mark added last. A request with no lab request has nothing to check.
- `date of birth from the birth rows not held: N requests`, in every stage the allowed file names
  `birth-date-by-age` for, on every request whose birth rows give a date: one distinct day or more,
  wider than the rule's own gate, so a date of birth from one birth row, which `birth-index-date`
  allows, is held too. The plugin's value at a date-of-birth path or an age that either side holds
  is not the date the rows give (`birth_date`), as each path writes it; the request stage's
  `.DobAge` is missing or not it; the payload's `date_of_birth`, where the plugin's payload holds a
  patient, or the `birthDate` of a Patient in its FHIR, is not it, also where neither side holds
  the field; its worst severity is not the worst of its own list; its findings that read the date
  of birth are not its own; or its list does not end with exactly the `birth_dates_disagree`
  finding the rows give (or holds one where they give none).
- `taken date from two or more taken dates not held: N requests`, in every stage the allowed
  file names `taken-date-by-collected` for, on each request in that fault's gate. The plugin's
  `TakenDateTime` is missing or not the taken date the rule works out, or a lab request's
  `taken_datetime` is not the taken
  date the rule works out; an age counted from the taken date, or a FHIR time that falls back to
  it, is not the one the rule works out; or, in the audit and the payload's block, its findings
  that read the date of birth are not its own, or its worst severity is not the worst of its own
  list. Where the plugin's own `check` found a twin (`v1.found` true), the request stage also reads
  it: its `taken_at` row's source (`disa`) must be that taken date, or the request's collected date
  where the row notes a source fallback matched. A check with no twin, which `decode_file` writes
  for every request that has none, has no row to read and is not held.
- `kept runs of each order not held: N requests`, in the observations, audit, payload and FHIR
  stages when the allowed file names `runs-per-order` for them, on each request in that fault's
  gate. The stage does not pass every check of the rule above, or the tool's own lists cannot be
  worked out again. A request whose kept runs should move and that equals the tool fails here.
- `clinical text of frame 11 not held: N requests`, in the request, payload and FHIR stages when
  the allowed file names `frame-11-clinical-info` for them, on each request in that fault's gate.
  In the request stage, the plugin's `ICD10` is missing or not null, its `ClinicalDiagnosisText`
  is missing or not the text the rule works out, or the tool's `ICD10` and
  `ClinicalDiagnosisText` are not the frame 11 and frame 12 texts as the rows give them. Where the
  plugin's own `check` found a twin (`v1.found` true), its `icd10` row's source (`disa`) must be
  null, and its `clinical_info` row's source must be the plugin's own `Notes`, or, where the row
  notes that a source fallback matched, its `NotesText`, `ClinicalDiagnosis` or
  `ClinicalDiagnosisText`, or, where the row notes a `registration text` fallback, the frame 11
  text or the frame 12 text (when not blank) as the rows give them. The `clinical_info` row's
  status must also be what the check's loose rule (equal, or one inside the other, after a trim
  and lower-casing) gives on the row's own `disa` and `openldr_v1`, or a match where that gives
  none and the rule's second try of `yen-and-spaces` gives one. In the payload, a lab
  request's `clinical_info` or `icd10_codes` is not the one the rule works out, or the plugin has
  no request stage. In FHIR, a ServiceRequest's note is not. A request whose texts should move and
  that equals the tool fails here.
- `number read from its own bytes not held: N requests`, in every stage the allowed file names
  `number-not-comment` for, on each request in that fault's gate. A slot's number is not finite,
  the tool's side does not hold a slot's value where its rows put it, or a field the rebuild
  above changes does not hold. Where the allowed file names `runs-per-order` for the stage and
  that rule holds on the request, it has asked this rule about each number in its part of the
  stage, and that part must only not hold a slot at the tool's number. In the request stage,
  where the plugin's own `check` found a twin (`v1.found` true), each compared observation of the
  slot must hold the plugin's number as its `value` and `numeric_value` source, and a `result`
  source that is the number's text, the raw text or the description. A request whose numbers
  should move and that equals the tool fails here. `dict.json` must be readable, or the run
  stops with exit code 2.
- `pairing of the latest runs not held: N requests`, in each check block the allowed file names
  `pairs-latest-runs` for, on each request with a group in that fault's gate (a group that takes
  the latest-rows pairing). The block's check
  found no twin; a group's rows are not those worked out again, in count, order or any value; its
  result summary is not the count of its own rows; or its `passed` is not what its own request
  summary and result rows give. In `check_alone` also a field the rebuild of the tool's check
  changes does not hold. A request whose group should move and that equals the tool fails here.
- `format marks set aside and flagged not held: N requests`, in each stage the allowed file names
  `format-marks` for. In the audit and the payload, on each request in that fault's gate: a line
  is not its slot's value; the plugin's list does not hold exactly the finding the lines give,
  once, or holds one where they give none; its worst severity is not the worst of its list; the
  payload's block is there with no finding or missing with one; or a field the rebuild changes
  does not hold. Where the allowed file names `runs-per-order` for the stage and that rule holds
  on the request, it has asked this rule about each finding it rebuilt, so the rebuild is not
  checked again; where it holds, this rule takes the finding list's leaves as that rule's rebuild
  left them. In a check block, on each request with a marked group: the rows, summary and `passed`
  as for the pairing above, for each marked or paired group. A request whose finding or
  check should move and that equals the tool fails here. `dict.json` must be readable, or the run
  stops with exit code 2.
- `a result "Information missing" kept not held: N requests`, in each stage the allowed file names
  `information-missing-kept` for, on each request in that fault's gate. In the observations, the
  audit, the payload and FHIR: the rows cannot be worked out (above), the stage cannot be rebuilt
  (a kept row that is not documentation, in the payload and FHIR), or a field the rebuild changes
  does not hold. Where the allowed file names `runs-per-order` for the stage and the request is in
  its gate, that rule must hold the stage. In the whole plugin's check: the rows, summary and
  `passed` as for the pairing above, for each group with such a kept row. A request whose rows
  should move and that equals the tool fails here. `dict.json` must be readable, or the run stops
  with exit code 2.
- `pairing with the format marks set aside not held: N requests`, in each check block the allowed
  file names `pairs-marks-aside` for, on each request with a group in that fault's gate (a marked
  group whose tool's pairing leaves a row of v1 that is not a match): the rows, summary and
  `passed` as for the pairing above, for each such group (the marks-aside pairing where it wins,
  else the tool's). In `check_alone` also a field the rebuild of every marked or paired group
  changes does not hold. A request whose group should move and that equals the tool fails here,
  and so does one that moves a group the marks-aside pairing does not win.
- `panel among the source's panels not held: N requests`, in each check block the allowed file
  names `panel-among-source-panels` for, on each request in that fault's gate: the tool's panel
  row is not the first order against v1's first code; or the plugin's check has no twin, its panel
  row (at the tool's place) is not the row worked out, another of its request rows is not the
  tool's, its request summary is not counted from its own request rows, or its `passed` is not what
  its own request rows and result summary give. Another row's v1 column must always be the tool's.
  In `check_alone` the whole row must be the tool's. In `check` a row may differ only where its
  source moved: the plugin's own request stage holds another value than the tool's at a key the row
  reads, or, for `icd10` and `clinical_info`, frame 11 holds clinical text. In `check_alone` also a
  field the rebuild changes does not hold. A request whose panel should move
  and that equals the tool fails here. In `check` the summary is counted from the plugin's own
  rows, so a request field another fix moves in the whole plugin, such as `clinical_info` from
  frame 11, counts as the plugin holds it. In both blocks the `clinical_info` row may also be the
  one `yen-and-spaces` works out, and in `check_alone` the rebuild holds that row too.
- `yen sign and runs of spaces read not held: N requests`, in each check block the allowed file
  names `yen-and-spaces` for, on each request in that fault's gate: the tool's `clinical_info` row
  is not what its own inputs give as stored; or the plugin's check has no twin, a gated group's
  rows are not those worked out again, its result summary is not the count of its own rows, its
  `clinical_info` row (at the tool's place) is not the row worked out, its request summary is not
  counted from its own request rows, or its `passed` is not what its own request rows and result
  rows give. In `check_alone` also a field the rebuild changes does not hold. A request whose group
  or `clinical_info` should move and that equals the tool fails here, and so does one that moves a
  field the second try does not match.

Any count above 0 fails the run.

In `check`, nothing is forgiven: a request that passed in the tool and failed in the plugin fails
layer 3, whatever the reason. Before ruling P15 a request could fail only for the pairing of
`pairs-latest-runs`, where v1 held the earlier row, and was forgiven (`pairs_forgive`). The
pairing now decides as follows: main's pairing first, and the latest rows only where main's
pairing leaves a row of v1 whose status is not `match` and the latest rows make every row of v1 a
match. Where the tool and the plugin keep the same rows of a group, the pairing cannot turn a
pass into a fail, so that forgiveness could not apply there and it was removed. Where
`runs-per-order` gives the plugin more kept rows of a group than the tool had, layer 3 can still
fail a request for the pairing. An example: the tool kept one run, the plugin keeps three, v1's
one row equals the tool's run, and that run sorts in the middle. Neither pairing matches, so main's
stands and the request fails. That fails closed: no wrong value passes, and the request goes to
the operator. A request that passes in the tool and fails in the plugin, with a `runs-per-order`
group of three or more kept rows, may be this shape and not a regression. A row kept by
`information-missing-kept` (catalogue A22) can also give the plugin a row the tool lacked: where
v1 lacks it in a group with other rows, it takes the first free v1 row and can shift the rest.
Layer 3 fails closed on it the same way. No real row has that shape: the 3 kept rows are each
alone in their group, and v1 holds all 3. The port of the result level was checked against the
Rust check on made-up requests only, not on real data. For ruling P15 it was checked again on the
same 25,000 made-up requests: 120 of the 1,100 groups that could take the latest rows took them,
and no row differed. Ports that took the latest rows without asking that they match, or without
trying the tool's pairing first, differed on 839 and 22 requests.

`format-marks` and `pairs-marks-aside` need no forgiveness either. The pairing decides in three
attempts, in order, and the first that makes every row holding a v1 row a match wins:

1. The tool's pairing: each source row, in order, takes the first unused v1 row whose `result`
   matches on the stored text, else the first unused v1 row.
2. The latest rows, only where the source keeps more rows of the group than v1 holds and v1 holds
   at least one (`pairs-latest-runs`).
3. The tool's pairing again, with the format marks set aside in its match test (`pairs-marks-aside`):
   the `result` field as the check compares it, the stored text first and, in a text line, the
   source's marks set aside after that.

A later attempt runs only where the ones before it leave such a row that is not a match. If none
wins, the tool's pairing stands, byte for byte. A text field tries the marks aside only after the
stored text fails. So where the tool and the plugin keep the same rows of a group, the marks and
the pairing can turn a mismatch into a match and nothing else, and a request the tool passed
cannot fail through them. Where `runs-per-order` gives the plugin more kept rows of a group than
the tool had, or `information-missing-kept` gives it a row the tool lacked, layer 3 can still
fail a request for the pairing, as above, and it fails closed. On a
request with a group `pairs-latest-runs` gates and another group that holds a mark, that rule's
probe in `check_alone` holds the rebuild of both (`marks_check_rebuilt`). The port and the marks
were checked against the Rust check once, on 25,000 made-up requests (seeds 7 and 11), not on real
data: a scratch script made up requests, ran `check_file` on them and compared every row, the
summary and `passed` with `pairs_results(..., every=True)`. It was a one-off check, and the script
is not kept in this repository. Its made-up texts rarely give a line that matches only with its
marks set aside: a port that never set them aside differed on 3 of 5,000 requests. So the marks
fallback rests mostly on the named tests, not on that check.

`panel-among-source-panels` needs no forgiveness either. It is one more stated way the check
decides differently from the old tool, beside the pairings and the marks above. The old tool
compares the source's first panel with every panel code v1 holds. The plugin does the same
first, and only where that meets none of v1's codes tries the source's other panels, in the
request's order, taking the first that matches. So it can turn a mismatch on the panel into a
match and nothing else: a request the tool passed matched on its first panel, and its row is the
tool's. A request in the gate failed in the tool on its panel, so layer 3 cannot see it go from
passed to failed, and its verdict may differ from the tool's without failing the run. Its probe
must still hold. Where v1 holds none of the source's panels, the row stays the tool's: the first
panel, a mismatch. On the real sample this is 10 requests, on each of which every v1 panel is one
of the source's (catalogue A24, Count).

`yen-and-spaces` needs no forgiveness either. It is one more stated way the check decides
differently from the old tool. Where a result's `result` or `text_value`, of any line and any
type (catalogue A25), or `clinical_info`, matches no v1 text as stored (in a text line, nor with
the format marks set aside), the check tries once more with v1's yen sign (U+00A5) read as a
backslash and each run of two or more spaces read as one, on both sides, and takes that only on a
match. `clinical_info` tries all its candidates again in their order, so a later candidate that
matches as stored still wins over an earlier one that would match only so read. A source's yen
sign stays a yen sign, and no other character is read as another. The pairing's match test does
not read it, but an attempt of the pairing is judged on rows that do. So an earlier attempt can
win where a later one won before: two runs `a  b` then `a b` against v1's one line `a b` keep the
tool's pairing, v1's line against the earlier run with the spaces reason and the latest run only
in the source, where without the try the latest rows win. The verdict is the same. A field of a
pair can move from a mismatch to a match and nothing else, and so can an attempt of the pairing
that makes every v1 row a match. A request the tool passed cannot fail through it. On the real
sample this is 11 requests: 9 where the source holds a backslash (byte 0x5C) and v1 a yen sign, 2
where the source holds runs of spaces that v1 holds as one (catalogue A25, Count).

On a request in the gate of `format-marks` and of `number-not-comment` in the audit or the
payload, the marks rule rebuilds the tool's side from the number rule's rebuild, so a field is
touched or not against the rebuild of both. A request in the `runs-per-order` gate too is decided
by that rule asking each of the two about its own rebuilt leaves.

Every rule that adds, removes or moves a finding, or the payload's `data_quality` block, sees the
others' changes. There are three kinds:

- `number-not-comment` and `format-marks` rebuild the tool's finding list from the raw rows, the
  marks rebuild starting from the number rebuild. A field either rebuild touches must hold the
  rebuilt value, or be a change another fault's rule allows on the rebuilt side.
- `runs-per-order` rebuilds the whole list and asks every other fault about each leaf of its
  rebuild that differs.
- The six date rules, `date-with-no-time`, `no-age-no-birth-date`, `dates-out-of-order`,
  `age-in-days`, `birth-date-by-age` and `taken-date-by-collected`, rebuild nothing: each holds the
  plugin's list against the tool's, with only its own findings allowed to appear, go or change.
  Their findings come after the marks finding. So a date finding at a place the marks rebuild did
  not touch saw the marks finding as a difference, and the request failed (one request of the
  20,000 and two of the 326 at 50a6a8b, each with the marks finding and a `birth_dates_disagree`
  finding the tool lacks). Now each date rule, where it does not hold against the tool's side, is
  tried once more against the tool's side as `number-not-comment` and `format-marks` rebuild it
  (`finding_start`), in the finding list, the worst severity and the payload's block, at a field
  whose rebuilt value the plugin does not hold (`composed`). Only a rule whose own gate holds on
  the request is in that rebuild, each working its part out from the raw rows, and the date rule
  still works out its own finding. The marks finding itself is still held by the marks rule and
  its probe: a wrong count of lines, or the finding missing, fails the run.

Each field counts under the first entry, in file order, whose path and rule both match. Every
stage block prints `allowed <fault>: requests N, fields M` for every fault in the file, so an
entry that matched nothing shows `requests 0`. A check block prints only the faults the file
allows in it.

Without `--allowed` nothing is allowed. A file that is not such a list, or that names a fault
with no rule in `compare.py`, stops the run with exit code 2. A new fault needs a new rule.

A list that grows or shrinks differs at `<path>[#len]` and `<path>[]`, never at `<path>`. List
those two paths, not the list's own path.

## Explaining a rule that did not hold

```sh
python3 -B $CHECK/compare.py $CHECK/data/twins --allowed $CHECK/allowed-differences.json --explain <file>
```

`--explain <file>` writes the shape of each case where a value rule did not hold, so it can be built
again with made-up data. The two options come after the folder, in either order. The run prints the
same lines and exits with the same code as without the option. A file that cannot be written stops
the run with exit code 2.

What the file never holds: a value of a request, a key, a lab number, a name or a date. It holds
panel codes, run indexes, field paths, counts, positions, ranks, yes or no answers and short reason
codes. That is all. It is the same promise as the printed output, and the file may go where the
printed output may. A test code is written only when it is 1 to 8 ASCII letters, digits or `-`.
Any other code, from the registration, a `tests` row or a stage, is written as
`unusual_code#<n>:<class>:<length>`. `n` numbers the request's distinct unusual codes, so two stay
two. The class is one of the text classes below, and the length is `0`, `1-8` or `9+`. A number
that is not finite is written as `number`, and every line is strict JSON.

The file holds one JSON line per request, stage and rule where the rule did not hold: its own check
failed (a `not held` count above), or the allowed file listed it for a differing path and it
refused that path. A request that fails only at differences no rule lists, with no rule failing,
gets one line with `rule` null and its paths. A request where every rule holds writes no line.
In the two check blocks the `stage` is `check_alone` or `check`. In `check`, layer 3, a difference
fails nothing, so only a rule whose probe failed (`pairs-latest-runs`, `format-marks`,
`information-missing-kept`, `pairs-marks-aside`, `panel-among-source-panels` or `yen-and-spaces`) gets a line there. The
last line is `{"summary": ...}`: how many requests the file names, the count of lines per stage and
rule (`lines`), and per stage the count of the requests with a line of no rule (`unlisted`).

The file is written when the run ends, with the summary line last. A file without a summary line is
incomplete: the run stopped before the end. Do not read it as a count.

Each line holds:

- `n`, a running number in place of the request's key. The first request the file names is 1, and
  each request keeps its number on all its lines. Only someone who holds the same data folder can
  tell which request a number is.
- `stage` and `rule`, the fault's name.
- `paths`, every differing path of that request in that stage, written `[]` as the stage block
  writes it, with its type pair (`string vs missing`), a `count`, and `allowed_by`, the fault that
  allowed it, or null. Where both sides hold text at a result value path (`Value` and `RawValue`
  in the request, `value`, `valueStr` and `rawValue` in the observations, `result_value`,
  `coded_value`, `text_value` and `raw_result.raw_value` in the payload, `valueString` and the
  coded value's `text`, `code` and `display` in FHIR), the entry adds only `type_code` (the type
  character as a number, or `disa_type_code`; none in FHIR), `length_differs`, `case_only`, and
  `classes`, the class of each side: `empty`, `space`, `digits`, `letters` or `mixed`. Never the
  text.
- For `runs-per-order`, `runs`:
  - `orders`: the registration's test codes, in slot order.
  - `codes`: per test code, each run (one per distinct `tests` row code and index) with its
    `index`, `rows` (its count of `tests` rows), `has_result` (an item of the tool's
    `observations.all` the decoder keeps), `tool_all` and `plugin_all` (its items in each side's
    `observations.all`), `rejected` (an `RJREA` item), `position` and `tool_position` (its place
    among the code's orders under the plugin's rule and the tool's, null for none),
    `stamp_rank` and `row_stamp_rank` (the place of its `datestamp`, and of its `tests` row's
    `DATESTAMP`, among the code's runs, earliest 0), and `header`, whether the first row's header
    holds each of the reviewer, tester, analyzer, analysis time and reviewed time.
  - `expected`, `plugin` and `tool`: the kept runs (`code`, `index`) and the dropped runs (`code`,
    `index`, `superseded_by`, `count`) of the rule's recompute, of the plugin's own stage, and of
    the tool's.
  - `checks`: `gate`, `site_known`, `dictionary_read`, `tool_lists` (`reproduced`, or why the
    tool's own lists could not be worked out again, such as `tool_kept_differs`), `stage_holds`,
    and with a recompute `kept_runs_match`, `dropped_match`, `kept_differs_at` (the item keys,
    such as `.value`, where a kept item of the plugin differs from the recompute's item of the same
    run, slot and parameter), `kept_unmatched` (the recompute's items and the plugin's with no such
    match), `moved_orders`; in the audit and payload `findings_built` and `findings_hold`; in the
    payload and FHIR `orders` (`reproduced` or why not), and `results_hold` or `fhir_holds`.

The printed stage block lists paths with an equal count in the order of a Python set, which changes
from run to run. To compare two printed runs byte for byte, set `PYTHONHASHSEED=0` for both. The
explain file is sorted and does not change.

## Pass rule

For every stage: zero differing fields, and no request missing on either side, on at least
20,000 requests. Allowed differences do not count against it. Exit code 0
means pass on what was sampled, and 1 means a difference, a missing request or a stage the Rust
side did not produce. The sample size is the pass rule's other half: read each block's
"requests compared" line.
