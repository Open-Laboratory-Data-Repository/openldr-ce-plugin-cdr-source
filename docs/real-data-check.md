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

## The check against OpenLDR v1

The plugin checks each request against the same request in OpenLDR v1, its twin. The check is
a port of the toolchain's. The design is `2026-11-16-cdr-source-v1-check-design.md` in the CE
repository.

Run 6: 2026-11-16, `TZ=UTC`. 1,739,522 source requests have a twin in the v1 database restored
beside the source, both from the same afternoon in January 2019. 20,000 of them were sampled,
spread evenly, through a login that can only read. The toolchain decoded and checked all 20,000
and failed on none, in 1,066 s.

### The check alone

The Rust check was given the toolchain's own inputs for each request: its decoded request, its
kept observations, and the twin's rows as CE would hand them over.

| | |
|---|---|
| Requests compared | 20,000 |
| Requests identical | 20,000 |
| Fields different | 0 |
| Time, the Rust check | 9.4 s |

This proves the port, whatever the plugin's own decode does. Before it, the port equalled the
toolchain on 119 made-up cases, each run through the toolchain's own functions.

### The whole plugin, as first built

At 68650ac, before any change to the decode for this run. Verdicts:

| | Toolchain | Plugin |
|---|---|---|
| Passed | 13,543 | 13,543 |
| Failed | 6,457 | 6,457 |
| Verdict differs | 0 | |

What failed, by the toolchain's own rows: the collected date only in v1 in 6,020 requests, the
taken date only in v1 in 6,004, clinical information only in v1 in 255, the taken date differing
in 16, the test code differing in 10; a result that differs in 172 requests, a result only in
v1 in 66.

### The fault that run found

In 6,003 of the 6,004 requests that failed on the taken date, the registration record holds
the collected date in its four date bytes and zero in its two time bytes. The decoder's long
time gives none for two zero bytes, and the whole date was dropped. v1 holds the same date at
midnight. The toolchain has the fault and the plugin had copied it.

Counted on the sample: the collected date has a zero time in 6,667 records, the received-in-lab
date in 3,550, the registered date in 8. In the whole source table 848,351 of 2,326,075 records
have a collected date with a zero time.

Two fixes went in together, because the first uncovers the second.

| Fix | Commit | What it changes on the sample |
|---|---|---|
| A date with no time of day is kept, at 00:00 | 5ab0109 | 6,844 requests: a collected, received or registered date where there was none, and what follows from it |
| A zero stored age gives no date of birth | e6bcbc2 | 474 requests lose a date of birth that was the collection date itself |

Of the 1,605 sampled records with a zero-time collected date and no birth row that holds a
date, 321 have a zero age and so get no date of birth, and 1,284 gain one worked out from their
age, as records with a timed date always have.

### The whole plugin, at the branch head

At f7d3bc3, on the same 20,000 requests.

| | |
|---|---|
| The check alone | identical on 20,000 |
| Passed in both | 13,543 |
| Failed in both | 496 |
| Failed in the toolchain, passed in the plugin | 5,961 |
| Passed in the toolchain, failed in the plugin | 0 |
| A verdict missing on a side | 0 |

All 5,961 changed because the collected and taken dates went from "only in v1" to a match. So
19,504 of 20,000 pass, where 13,543 did.

The five older stages against the toolchain, with a value rule for every fix: result pass.
Requests moved per fix: coded results at a fixed context 1,345; date of birth from the birth
index 10,081; neutral messages 286; middle name 1; a date with no time 6,844; no age no birth
date 474. One request gains a finding and one loses one, both of the class that compares a date
of birth with the specimen date.

Pages of 500 with their twins, natively: 40 pages in 12.6 s, the slowest 0.47 s. 1,917 held:
496 by the check and the rest by the audit.

### Dates in an impossible order

Counted on the plugin's own output at the branch head, 40,114 order rows of the sample. A later
step dated before an earlier one makes any turnaround time negative.

| Earlier | Later | Both set | Out of order |
|---|---|---|---|
| collected | received | 38,917 | 176 |
| registered | analysed | 33,817 | 250 |
| analysed | authorised | 30,904 | 8 |
| received | analysed | 33,822 | 4 |

In all 176 the received date had no time and is written as 00:00, on the same day as a timed
collection. That comes from the first fix above, not from the source. A date with no time
should leave as a date only. The branch `dates` did that. See the last section.

### Not covered

- The wasm build of either entrypoint. Nothing calls them yet.
- A v1 of another layout or another site. This one is schema 1.1.1: no patient table, no
  susceptibility table, an age and no date of birth.
- Whether the 496 that still fail are faults of the decode, of v1, or of the check's own loose
  rules. `docs/fault-catalogue.md` lists what is known of each.
- The date of birth worked out from a stored age. It rests on which bytes hold the days, which
  only v1's stored age can settle: of 1,605 sampled records, 1,248 have both byte 417 and byte
  418 set, where the decoder reads 418 as hours.

## Dates with no time, and dates in order

Branch `dates`, 2026-11-16. A fresh sample of 20,000 requests that have a v1 twin, of 1,739,522
that do. The toolchain decoded and checked all 20,000 and failed on none. Every count below is
from that one sample.

### A date with no time leaves as a date only

At e5ce19b. Result pass. The rule for it allows 6,844 requests. 12,531 collected dates and 6,950
received dates now leave as a date only. A received date before a collection time on the same
day: 0, where the midnight form gave 176. The check alone is identical on 20,000. No verdict
moved: 13,543 passed in both, 496 failed in both, 5,961 failed in the toolchain and passed in
the plugin.

### The warning as first built

At 775453a. Result pass. 255 requests carried `dates_out_of_order`, all at warn, with 267 pairs.
250 pairs were registered then analysed, and 248 of those were under 10 minutes apart. By panel:

| Panel | Dictionary name | In the site's form list | Requests holding it | Pairs |
|---|---|---|---|---|
| TBCOL | TB Collection Info | no | 258 | 164 |
| COL | Specimen Collection | no | 57 | 36 |
| VLID | HIV VL Patient Information | yes | 1,115 | 27 |
| EIDID | HIV EID Client Information | yes | 271 | 10 |
| ARTID | ART Patient Information | yes | 3 | 3 |
| real tests | | | | 10 |

These five panels hold information typed in, not a laboratory step. The operator decided to
allow 10 minutes between two timed steps, and to give no pair for an order row on the five.

### After the two decisions

At 5286cc0. Result pass, exit 0.

| | |
|---|---|
| Requests carrying the warning | 12, all at warn |
| Pairs | 19 |
| `dates_out_of_order missing` | 0 requests, in the audit and in the payload |
| `zero-time date missing` | 0 requests |
| Held | 1,917, as before the branch |
| The check alone | identical on 20,000, 8,038,693 fields |
| Verdicts | 13,543 passed in both, 496 failed in both, 5,961 failed in the toolchain and passed in the plugin, 0 the other way |

The 19 pairs: analysed then authorised 8, specimen then received 2, specimen then analysed 2,
received then analysed 2, registered then analysed 2, and 1 each of specimen then authorised,
received then authorised and registered then authorised. The same 12 requests and 19 pairs were
worked out beforehand from the 775453a output: 240 pairs dropped for a skipped panel and 8 for
being within 10 minutes.

The audit's worst severity over the sample: none 12,316, info 5,873, warn 362, error 1,449.
Pages of 500 with their twins, natively: 40 pages in 14.1 s, the slowest 0.53 s.

### Forms

Both the plugin and the toolchain put form resources on the same 2,303 requests, 5,520 resources
in all. They are identical but for `QuestionnaireResponse.authored` on 1,286 requests, where the
plugin gives a date only. That is the first change of this branch, and the compare allows it.

### Not covered

- A form typed more than 10 minutes before registration. None of the 20,000 has one, so the
  skip of the five panels is shown by tests, not by this run.
- Why 8 order rows have an authorisation before their analysis. Each is one run's own two
  header times.
- Requests with no v1 twin. The sample holds none.
- TBCOL and COL as forms. Neither tool sends them as forms.
- The wasm build of either entrypoint on real rows. The run is native.

## The four faults that waited for v1

Branch `v1-faults`, 2026-11-16. The real-data check (`compare.py`) at be44b97; the decoder's
code is unchanged since e5e8677, so its output from that commit was reused. Two samples, read by
the session that holds the database login; every count below is a count, never a value.

### Sample A, 20,000 requests with a twin

The same 20,000 as the dates branch.

| | |
|---|---|
| Result | fail, exit 1, for one cause only: 12 requests passed the check in the toolchain and failed it in the plugin |
| Value rules not held | 0 at all four stages, for every rule: age in days, the estimate mark, birth rows, taken dates, runs per order |
| Verdicts | 13,531 passed in both, 424 failed in both, 12 passed in the toolchain and failed in the plugin, 6,033 failed in the toolchain and passed in the plugin |
| The plugin's verdicts | 19,564 pass and 436 fail, where main gives 19,504 and 496 |
| Held | 1,857, where main holds 1,917 |

Requests each rule allows at the payload stage:

| Rule | Requests |
|---|---|
| `birth-index-date` | 10,079 |
| `birth-date-estimated` | 8,917 |
| `date-with-no-time` | 6,842 |
| `age-in-days` | 6,589 |
| `context-9-to-13` | 1,322 |
| `no-age-no-birth-date` | 344 |
| `neutral-messages` | 282 |
| `runs-per-order` | 202, with 53,105 fields |
| `dates-out-of-order` | 12 |
| `birth-date-by-age` | 1 |
| `taken-date-by-collected` | 1 |

The 12 that pass in the toolchain and fail in the plugin are read as the check's own pairing
of result rows. That point is now closed by the fault `pairs-latest-runs`: see catalogue A12,
closed point "the check against v1". Since ruling P15 the pairing is main's first, and the latest rows
are taken only where main's pairing leaves a row of v1 that is not a match and the latest rows
make every row of v1 a match.

### The runs rule took three runs to hold

The rule `runs-per-order` did not hold on these requests, by stage (observations, audit,
payload, FHIR):

| At | Not held |
|---|---|
| e5e8677 | 17, 4, 19, 41 |
| 96a7369 | 0, 0, 14, 14 |
| be44b97 | 0, 0, 0, 0 |

Each time the plugin was right and the rule was wrong. `compare.py --explain` (added at ab932c9
and db28aa3) wrote one line per request and rule that did not hold, with no patient value: the
stage, the rule, a running number, the differing paths with their type pairs, and for runs the
shape of the request's orders and runs. From that file each case was rebuilt with made-up rows
and the real plugin. At e5e8677 there were seven shapes: a kept value another fault's fix moves
(a decoded context code, an exponent), a finding in the neutral wording, a finding that counts
the kept results, documentation of a moved order, a date with no time in the documentation, a
susceptibility test a moved run brings, and an isolate of a code the toolchain showed none of
(fixed at df5ff72 and 96a7369). At 96a7369 one shape was left on all 14: a context code padded
with spaces in its slot (fixed at be44b97).

### Sample B, two birth dates or two taken dates

The 374 lab numbers with two or more birth days or two or more taken days, chosen by
`dump-twins.mjs --labs-file`. 326 have a twin.

| | |
|---|---|
| Decode | 326 requests, 0 errors |
| The toolchain's check | 245 passed, 81 failed |
| Result | pass, exit 0; the explain file is empty |
| Verdicts | 245 passed in both, 1 failed in both, 0 passed in the toolchain and failed in the plugin, 80 failed in the toolchain and passed in the plugin |

Requests each rule allows:

| Rule | Request stage | Observations | Payload |
|---|---|---|---|
| `birth-index-date` | 146 | | 287 |
| `birth-date-by-age` | 141 | | 21 |
| `date-with-no-time` | 93 | | |
| `taken-date-by-collected` | 42 | | 42 |
| `age-in-days` | 22 | | |
| `no-age-no-birth-date` | 1 | | |
| `birth-date-estimated` | | | 24 |
| `runs-per-order` | | 7, with 395 fields | 7, with 626 fields |

### Not covered

- How many requests carry `birth_dates_disagree`, and how many birth dates the stored age
  confirmed. The run counts the requests each rule allows, not this split.
- That each of the 12 flips in sample A is in the runs gate. They are read as the pairing fault,
  not shown one by one.
- The wasm build on real rows. The run is native.

## The four faults of the check failures

Branch `check-failures`, 2026-11-16. The real-data check (`compare.py`) at 2d76d05, with the
decoder at the same commit. Two samples, read by the session that holds the database login; every
count below is a count, never a value. The four faults are `frame-11-clinical-info` (A19),
`number-not-comment` (A20), `pairs-latest-runs` (A12) and `format-marks` (A21).

### Sample A, 20,000 requests with a twin

The same 20,000 as the earlier branches.

| | |
|---|---|
| Result | pass, exit 0 |
| Fields different | 0 in the request, observations, audit, payload, fhir and check_alone stages |
| Explain file | the summary line alone |
| Verdicts | 13,543 passed in both, 56 failed in both, 0 passed in the toolchain and failed in the plugin, 6,401 failed in the toolchain and passed in the plugin |
| Against main | 380 requests that failed now pass, 56 fail in both, 0 that passed now fail |
| The plugin's verdicts | 56 fail, where main fails 436 |
| Value rules not held | 0 at every stage, for every rule |

Requests each new rule allows:

| Rule | Requests |
|---|---|
| `frame-11-clinical-info` | 249 |
| `number-not-comment` | 67 in the request and observations stages, 66 in the audit, payload and fhir stages |
| `format-marks` | 436 in the audit and payload stages, 65 in `check_alone`, 44 in `check` |
| `pairs-latest-runs` | 0 in every stage |

The line for each rule that says "not held" is 0, for all four.

What the marks finding did. 436 requests carry it. 408 of them pass the check and 28 fail. 84
of the 436 failed on main, and 56 of those 84 pass now. A number moved on 67 requests (69 rows):
all 67 failed on main, all 67 pass now, and none of them also carries the marks finding.

### What still fails

56 requests fail in both tools. The plugin gives the same verdict as the toolchain on them. None
is a flip. The next build explains 50 of them and fixes them (catalogue A22 to A25): the text
results by A23 and A25, the panel by A24, 4 of the `clinical_info` rows by A25, and the rows only
in v1 by A22. See "The four check leftovers" below.

| Cause | Requests |
|---|---|
| A text result | 33 |
| `panel_code` | 10 |
| `clinical_info` only in v1 | 9 |
| A row only in v1 | 3 |
| Dates only in v1 | 1 |

### Sample B, 326 requests

| | |
|---|---|
| Result | fields different 0 in every stage but check; the plugin fails none |
| Verdicts | 245 passed in both, 0 failed in both, 0 passed in the toolchain and failed in the plugin, 81 failed in the toolchain and passed in the plugin |

### The runs on the way

Each run found something, and each find was fixed before the next.

| At | What the run showed |
|---|---|
| f925ff7 | Frame 11 fixed: 249 requests allowed, and the 2 requests with both frames filled pass again |
| 50149f1 | Number: 67 requests, 69 fields, the rule held on all |
| 50a6a8b | The pairing of the latest runs made 2 requests that passed on main fail (two shapes, A and B). A marks finding beside a date finding was unlisted on 1 request of the 20,000 and 2 of the 326 |
| 2d76d05 | Both fixed. The two shapes pass with main's pairing, and the marks rule composes with every rule that adds or removes a finding. Clean on both samples |

At 50a6a8b the shape named Important 3 in the review (clinical frame 11, frame 12 blank, a
registration diagnosis code) had 0 requests.

### Not covered

- Why 28 of the 436 requests with the marks finding still fail, and why a text result fails on 33
  requests. This run counts them and does not explain them. The next build does: a format mark
  that shifts the pairing of the lines after it (A23) and a yen sign or a run of spaces (A25).
  At its head all 436 pass. See "The four check leftovers" below.
- That the marks mean bold, standard and italic. It is a guess from where they stand (A21).
- A `runs-per-order` group of three or more kept rows that fails through the pairing in layer 3. It
  fails closed, and the run saw no flip, but it did not count such groups (A12).
- The wasm build on real rows. The run is native.

## The four check leftovers

Branch `check-leftovers`, 2026-11-17. The real-data check (`compare.py`) at 6e441a5, with the
decoder at the same commit, run with `--explain`. The same two samples, read by the session that
holds the database login; every count below is a count, never a value. The four faults are
`information-missing-kept` (A22), `pairs-marks-aside` (A23), `panel-among-source-panels` (A24)
and `yen-and-spaces` (A25). They take on the 56 requests that still failed at the head of
`check-failures` (893e6d9).

### Sample A, 20,000 requests with a twin

| | |
|---|---|
| Result | pass, exit 0 |
| Fields different | 0 in the request, observations, audit, payload, fhir and check_alone stages |
| Explain file | the summary line alone |
| Verdicts | 13,543 passed in both, 6 failed in both, 0 passed in the toolchain and failed in the plugin, 6,451 failed in the toolchain and passed in the plugin |
| Against 893e6d9 | 50 requests that failed now pass, 6 fail in both, 0 that passed now fail |
| Value rules not held | 0 at every stage, for every rule |

Requests and fields each new rule allows:

| Rule | `check_alone` | `check` | Other stages |
|---|---|---|---|
| `information-missing-kept` | not allowed there | 1 request, 22 fields | observations 3 / 71, audit 3 / 3, fhir 3 / 24, request and payload 0 |
| `pairs-marks-aside` | 26 / 631 | 19 / 457 | not allowed there |
| `panel-among-source-panels` | 10 / 68 | 7 / 49 | not allowed there |
| `yen-and-spaces` | 11 / 90 | 4 / 29 | not allowed there |

The `check` counts are lower than the `check_alone` counts. A request is counted under a rule
only when every field of it that differs in the stage is allowed, and in `check` other fixes move
fields too. The run did not break the gap down. Every probe held, in both blocks.

The 50 that now pass are 3 by A22, 26 by A23, 10 by A24 and 11 by A25. What the run showed of
each:

- A22. On the 3 real rows the kept result is a form answer. It lands in
  `observations.kept[].value` and `.valueStr` (3 rows) and in FHIR as
  `resources[].item[].answer[].valueString` (3). The payload's `lab_results` do not change.
- A23. With the marks set aside, `align_bucket`'s first free match agrees with "line k against
  v1's k-th row" on all 26 real groups, and all 26 pass.
- A25. The 11 are exactly the 11 targets: 5 text requests with a yen sign (6 rows: PARAU/ERY 3,
  PARAU/LEUCO 2, PBF/RBCF 1), 2 with runs of spaces (C/UP/PTXT) and 4 clinical infos with a yen
  sign. All 8 result rows are of type byte 0x05 (Text), with v1's result type `T`. So trying the
  yen sign in every line, not only a text line, moves no other real verdict.
- All 436 requests with a marks finding pass.

### What still fails

6 requests fail in both tools. The plugin gives the same verdict as the toolchain on them. None
is a flip, and no result row fails.

| Cause | Requests |
|---|---|
| `clinical_info` only in v1: `?` in the source against U+00BA in v1 | 3 |
| `clinical_info` only in v1: U+0027 in the source against U+0060 in v1 | 1 |
| `clinical_info` only in v1: a code-shaped frame 11 text | 1 |
| Dates only in v1 | 1 |

The design expected 7 to stay. It is 6 because the 26th group of A23, forecast to stay, passes.
After the pairing its one odd line is a match by the check's existing loose substring rule: the
source's line is 63 characters and v1's 55, v1 holds U+0060 where the source holds U+0027, and v1
lacks 5 letters and 3 spaces. Nothing new decided it.

### Sample B, 326 requests

| | |
|---|---|
| Result | pass, exit 0 |
| Verdicts | 245 passed in both, 0 failed in both, 0 passed in the toolchain and failed in the plugin, 81 failed in the toolchain and passed in the plugin |
| The four new rules | no request uses any of them |

### The runs on the way

Each run exited 0 but the one at 0d091c2.

| At | What the run showed |
|---|---|
| 80b7e3b | `information-missing-kept`: 3 requests fixed, 53 still failing |
| a7fe4cd | `pairs-marks-aside`: 26 fixed, 27 still failing |
| 326927f | `panel-among-source-panels`: 10 fixed, 17 still failing |
| 0d091c2 | `yen-and-spaces`, tried in a text line only: the plugin failed 6, and the compare tool exited 1 on one unlisted path, `.request.summary.only_v1` |
| 6e441a5 | The yen try reaches every loose result text, and the rule allows the only-in-v1 count it moves. Clean on both samples |

### Not covered

- The 6 that still fail. Two other character pairs (`?` against U+00BA, U+0027 against U+0060) and
  a code-shaped frame 11 text in `clinical_info`, and one date, are not fixed. The design leaves
  them out.
- Which fields of the 2 requests of A22 that `check` counts under no rule differ. The rule's probe
  held them; the run did not print the field names.
- A row kept by A22 in a group with other rows, where v1 lacks it. It can shift the pairing of the
  rest, and layer 3 fails closed on it. No real row has that shape: the 3 rows are each alone in
  their group, and v1 holds all 3.
- That the Python port of the new paths equals the Rust beyond the named tests and this run. No
  differential run on made-up requests was kept for them.
- The wasm build on real rows. The run is native.
