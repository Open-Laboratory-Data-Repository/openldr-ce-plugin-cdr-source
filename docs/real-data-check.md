# Real-data check results

Each entry is one run of `tools/real-data-check` against a restored source database. It
records counts only. No row value, lab number or name is kept anywhere.

What a clean run proves: for the sampled requests of that one database, the plugin's decode
gives the same values as the toolchain's TypeScript. It does not prove either is right.

## Stage 1, the decoded request

Source: one site's backup from 2019-01-23, restored on the build machine. 2,326,075 requests
in the table. Both runs on 2026-11-15, toolchain at its commit of 2026-11-06, with `TZ=UTC`.
The rows were read with the plugin's own copy statements through a login that can only read.

| | Run 1 | Run 2 |
|---|---|---|
| Plugin commit | 21e62f9 (decode), 4415c41 (tool) | 21e62f9 |
| Requests sampled | 19,881, every 117th | 20,000, spread evenly |
| Decoded by the toolchain | 19,881 | 20,000 |
| Failed in the toolchain | 0 | 0 |
| Errors in the plugin's decode | 0 | 0 |
| Requests identical | 19,881 | 20,000 |
| Requests missing on either side | 0 | 0 |
| Fields compared | 4,509,838 | 4,497,696 |
| Fields different | 0 | 0 |
| Known cases (two birth rows) | 0 | 0 |
| Toolchain time, 6 at once | 572 s | 695 s |
| Plugin decode time | 5.5 s | 3.2 s |

Run 1 used the tool before its sampling was fixed, so it fell 119 short of 20,000. Run 2 used
the fixed tool and took different requests.

Run 2's sample held one request with two birth rows, and both sides took the same one. An
earlier trial on 2026-11-15 saw the toolchain take the other row in two requests of 20,053,
because it reads those rows in no fixed order. 378 requests in this database have two or more
birth rows. The plugin always takes the earliest date.

Also checked on 2026-11-15: a dump killed in the middle left only `.partial` files, and
`compare.py` then exited 1.

Not covered by this stage: any site other than this one. The later stages are below.

## All five stages

Same source database and toolchain commit as above. Both runs on 2026-11-15 with `TZ=UTC` and
one fixed `now`. The stages are the decoded request, the observations, the audit report, the
payload and the FHIR resources.

Run 3 read its rows straight from the source with the plugin's copy statements. Run 4 read the
rows a test copy of CE had stored after running those same statements, turned back into the
dump's shape by `from-copy.mjs`. The toolchain then decoded the same 3,000 keys from the source.

| | Run 3, direct | Run 4, rows CE copied |
|---|---|---|
| Plugin commit | aa6d24e | aa6d24e |
| Requests | 20,000, spread evenly | 3,000, the first of a copy |
| Decoded by the toolchain | 20,000 | 3,000 |
| Failed in the toolchain | 0 | 0 |
| Errors in the plugin's decode | 0 | 0 |
| Requests identical, every stage | 20,000 | 3,000 |
| Fields compared, request | 4,497,696 | 1,033,427 |
| Fields compared, observations | 6,270,195 | 1,610,072 |
| Fields compared, audit | 233,051 | 50,718 |
| Fields compared, payload | 5,590,483 | 1,047,487 |
| Fields compared, FHIR | 5,982,827 | 979,994 |
| Fields different, any stage | 0 | 0 |
| Toolchain time, 6 at once | 554 s | 119 s |
| Plugin decode time | 17.5 s | 3.1 s |

Both runs were repeated on the same rows at ec44990, after the fixes from the whole-branch
review: a date reader for years of any length, a faster count pattern, an infinite number, and
a stricter input check. The counts in the table did not change and no field differed. Those
fixes change answers only for rows this sample does not hold. Three made-up fixtures cover
them.

What the audit said in run 3, the same on both sides: 1,438 requests held (an error-level
finding), 412 with a warning at most, 6,477 with a note at most, 11,673 with nothing. 278
requests that were not held have no ordered test. The toolchain's FHIR step throws on those and
the plugin gives the code `NO_LAB_REQUESTS`. In run 4: 1,122 held, 13 with no ordered test.

### What the first pass of run 3 found

At commit b0a69cc the request, audit and FHIR stages were identical, and two stages were not.
379 of 117,302 kept observations had a different `valueStr`, and 378 of 108,681 lab results a
different `result_value`. Run 4 showed 7 of each.

Every one was a numeric result whose number was equal on both sides and whose printed text
differed in the last digit. The source stores these as 4-byte floats. Widened to 8 bytes, some
have two shortest texts that are equally close, such as `578.4600219726562` and
`578.4600219726563`. JavaScript takes the one that ends in an even digit. Rust's own printing
takes the upper one. `js_string` now follows JavaScript (70647fc), a made-up fixture holds
such a value (aa6d24e), and both runs were repeated on the same rows to give the table above.
No made-up fixture had held such a value before, so the golden tests could not see it.

### Rows CE copied against rows read directly

For run 4 the test copy of CE took all six dictionaries whole (1,547, 447, 8,754, 69, 5,619
and 208 rows) and 13,000 requests. The stored rows of the dictionaries and of the first 3,000
requests were exported: 103,867 rows. For 3,000 of 3,000 requests the rows CE stored equal the
rows read directly, 87,223 rows in all. Every dictionary holds the same rows. Five of the six
come back in a different order, which decides nothing because each dictionary key is unique.

### Decode in pages

`decode_file --page 500` fed run 3's rows to `source_decode` natively, 500 requests a page,
dictionaries included in every call as CE would send them. 40 pages took 11.4 s in all. The
slowest page took 0.44 s. Counts: 1,438 held, 278 errors, matching the table. At ec44990 the
same run took 10.5 s, slowest page 0.41 s, same counts.

### Not covered

- Any site other than this one.
- The wasm build of `source_decode`. Nothing here calls it yet, so the page timing is native.
- Whether the toolchain's own answers are right. That is the compare with v1.
- The copy statements on a real SQL Server 2008 R2. They ran on a newer server at
  compatibility level 100.

## After the fault fixes

Six of the toolchain's faults were fixed in the plugin on 2026-11-16, so the plugin now differs
from the toolchain on purpose. The fixes and the facts behind them are in the plan
`2026-11-16-cdr-source-plugin-fault-fixes.md` of the CE repository.

Same source database and toolchain commit as above. Run 5 is a fresh sample of 20,000 requests,
spread evenly, taken on 2026-11-16 with `TZ=UTC`. The toolchain decoded all 20,000 and failed on
none, in 550 s.

Three things were measured on it.

**1. The baseline.** The plugin at 7eef3e3, before any fix, against the toolchain: every stage
identical, the same field counts as run 3, no field different.

**2. Each fix against the commit before it.** The plugin's output at one commit compared with
its output at the next, so a count belongs to one fix alone.

| Fix | Commit | Requests changed | What moved |
|---|---|---|---|
| A parameter at context 9 to 13 or 160 keeps its coded answers | 31a8afc | 1,170 | 3,591 results, all on the 70 parameters at those contexts. In 33 the raw code is a digit: the toolchain saved it as a number, the plugin now gives the description and no number. Audit unchanged |
| An organism word stem matches the start of a word | d5cccc1 | 0 | The sample's 533 isolates hold none of the 16 organisms |
| A number keeps its whole exponent | 5c79d48 | 0 | |
| A birth date from the birth index reaches the patient | 69b372a | 10,403 | `date_of_birth` set where it was null, 10,403. Age at received time added, 10,403. An isolate's age in days set, 154 of 533. FHIR `birthDate` added, 10,371; the other 32 have no ordered test and so no FHIR. Audit unchanged |
| No finding names the source system | b6a738a | 348 | 384 messages, in the audit and in the payload's copy of it |
| A patient keeps a middle name | 41bfef7 | 1 | One request has a middle name |

**3. The branch head against the toolchain.** At 253a8fd, `compare.py --allowed` with a value
rule for each fix: result pass. Requests identical to the toolchain per stage: request 8,760,
observations 18,830, audit 19,652, payload 8,655, FHIR 8,797. Every other request differs only
at a listed path, and every differing value passes its fix's rule. The counts the rules give
equal the counts of the table above. Without the allowed file the compare fails, as it should.

Pages of 500 at the branch head: 40 pages in 10.8 s, slowest 0.43 s, 1,438 held, 278 errors,
the same as before the fixes.

### Counted on the source database itself

- 70 of 1,547 parameters sit at a context the toolchain read as blank: 2, 55, 1 and 6 at
  contexts 9 to 12, and 6 at 160. None at 13 or 32.
- 1,209,528 birth rows on 1,209,145 requests, which is 52% of all requests. None carries a time
  of day. That matters because the fix carries the date without its time, so the audit's
  one-day test now runs from midnight. A birth row with a time could lose the finding
  `dob_after_specimen_date`. Here no request can.
- 0 test rows have a run number above 200, and 1 of 3,778,852 test records ends in a whitespace
  byte. Those are the triggers of two faults that were left unfixed for want of a case.

### What holds requests back

From the toolchain's audit of run 5: 1,438 of 20,000 are held. 1,055 have no observation at
all. 329 are held by a missing specimen alone, and in 14 of those the specimen code is present
but not in the dictionary. 23 have both. 31 have a specimen that does not fit the panel.

### Not covered

- The organism and exponent fixes changed no request of this sample. Their proof is the unit
  tests and, for the organisms, the 16 descriptions of the toolchain's own list.
- The toolchain was not run on changed inputs. Where a fix's effect is described on an input no
  fixture holds, it comes from the plugin before and after the fix.
