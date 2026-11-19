# Fault catalogue

Every fault found while this plugin was built, and what was done about it. One entry per fault,
always with the same fields, so the list can be read by a person or turned into rows for a
program that learns from it.

- **Wrong:** what goes wrong.
- **Signal:** how it shows in the data. Field names and byte offsets, never a value.
- **Found by:** which kind of check found it.
- **Check:** a rule a program could run to catch it again.
- **Fix:** what was changed, with the commit, or why nothing was.
- **Count:** how often, measured. "Sample" means 20,000 real requests of one site, spread evenly.
- **State:** fixed, open, deferred, or not a fault here.

Kinds of check that found things, in the order they came:

| Kind | What it compares | What it needs |
|---|---|---|
| port | The plugin's output against the old tool's, field by field, on made-up fixtures and on real requests | The old tool |
| twin | A decoded request against the same request in OpenLDR v1 | A second database that holds the same requests |
| review | A reader going through the code beside the old tool's code, trying inputs no test holds | The code |
| count | A count on the source or v1 database itself | The database |
| run | Something that only showed when the real thing was run | A running system |
| record | One incoming record against itself: its dates in order, its values within reason | Nothing but the record |

The last kind matters most for a system that has no second database to compare with. Section F
lists the checks of that kind. Each entry's **Check** line says what it needs when it is not
plain from the rule.

The byte offsets are those of the one site measured so far.

---

## A. Faults in the old tool's decoder

These were in the old tool. The plugin first copied each one, so the two could be compared, and
then fixed it as its own change.

### A1. A date with no time of day reads as no date
- **Wrong:** a date stored with a zero time is dropped whole. The request then has no collected date, no received date, and no date of birth worked out from its age.
- **Signal:** the registration record holds a date in four bytes (collected 159 to 162, received in lab 666 to 669, registered 126 to 129) and zero in that field's two time bytes (163 to 164, 154 to 155, 132 to 133), and the decoded field is empty. In v1 the same field holds that date at midnight. A date's four bytes are day, month, year low byte, year high byte. A time's two bytes are minute, then hour.
- **Found by:** twin. 6,004 of the sample failed the v1 check with "collected date only in v1". Then count: the date's bytes sat at offset 159 in all 6,004.
- **Check:** for each of the three fields: date bytes not all zero AND time bytes both zero AND decoded value empty. To catch a return of the midnight form this branch removed: date bytes not all zero AND time bytes both NUL AND the decoded text holds a `:`.
- **Fix:** such a date is kept, at 00:00 (5ab0109). It now leaves as a date only, with no time, in e5ce19b.
- **Count:** collected date 6,667 of the sample, received in lab 3,550, registered 8. Whole source table: 848,351 of 2,326,075 collected dates (36.5%). After the fix 5,961 more of the sample pass the v1 check.
- **State:** fixed. The open point is closed in e5ce19b. The value was written as midnight, which read as a recorded time and put a received date before a collection time on the same day in 176 order rows of the sample (F1). It is now `MM/DD/YYYY` in the request, `YYYY-MM-DD` in the payload and in FHIR, with no time and no zone, and an age in hours is not taken off it. A time recorded as exactly 00:00 is the same two zero bytes, so it leaves as a date only too. A year that is not four digits keeps the request's text in the payload and has no FHIR value.
- **Open:** a time of two spaces, or of a NUL and a space, still drops the whole date, as in the old tool. Check: date bytes not all zero AND time bytes are 20 20, 00 20 or 20 00 AND decoded value empty. It needs a count.

### A2. A zero stored age gives the collection date as the date of birth
- **Wrong:** the date of birth is worked out as collected date minus the stored age. With a zero age nothing is subtracted, so the patient is "born" on the collection day.
- **Signal:** date of birth equals the collected date; record bytes 414, 416 and 418 are zero; the request has no birth row that holds a date.
- **Note:** since A9's fix the stored age is byte 414 and bytes 417 to 418, and byte 416 is not part of it. So the plugin gives no date of birth from the age when bytes 414, 417 and 418 are all zero, or when the record is too short to hold byte 418. The old tool still read 414, 416 and 418, so the rule `no-age-no-birth-date` in `compare.py` gates on the plugin's reading: byte 414 == 0 AND byte 417 + 256 x byte 418 == 0 (or record length <= 418) AND no birth row that gives a date AND the tool's DobAge == the date part of its collected date.
- **Found by:** review, then count. It was hidden wherever A1 dropped the collected date.
- **Check:** date_of_birth == date part of collected date AND age bytes all zero AND no dated birth row.
- **Fix:** a zero age gives no date of birth (e6bcbc2).
- **Count:** 474 of the sample lose a wrong date of birth. 321 more would have gained one once A1 was fixed.
- **State:** fixed.

### A3. A date of birth from the birth index is lost
- **Wrong:** a date of birth read from the birth index was carried as a date object, printed later as a long text nothing could read. The patient got no date of birth and no FHIR birthDate.
- **Signal:** the request has a birth row with a date, the payload's date_of_birth is null, and a field dob_or_age_raw holds a text starting with a weekday name.
- **Found by:** port, while porting; then count.
- **Check:** birth row with a date present AND payload date_of_birth null.
- **Fix:** the date is carried as MM/DD/YYYY, the form a registration date has (69b372a).
- **Count:** 10,403 of the sample (52%). 1,209,145 requests of the whole table have a birth row.
- **State:** fixed.

### A4. Coded results at some contexts keep their raw code
- **Wrong:** a result parameter whose context byte is 9 to 13 or 160 is read as having no context, because those byte values are what a text trim strips. The dictionary lookup is skipped and the coded answer comes out as its raw code. Where the code is a digit, it is saved as a number.
- **Signal:** the parameter record's byte 121 is in 9..13 or 160; the result's value equals its raw code; the comment dictionary holds a description for that context and code.
- **Found by:** port (329 real results in an early trial), then twin and count for the full size.
- **Check:** parameter context byte in {9,10,11,12,13,160} AND result value == raw code AND a dictionary row exists for (context, code).
- **Fix:** the byte is read as it is; only 0 and 32 mean no context (31a8afc).
- **Count:** 70 of 1,547 parameters. 1,170 of the sample (5.9%), 3,591 results; in 33 a digit code had been stored as a number.
- **State:** fixed.

### A5. Organism names typed as bacteria
- **Wrong:** the word stems for fungi and parasites needed a word end right after the stem, so "plasmodi" never matched "Plasmodium".
- **Signal:** an organism description that starts a word with a fungus or parasite stem, typed bacteria.
- **Found by:** port, by running the old tool's own classifier on a name.
- **Check:** organism_type == bacteria AND description matches a stem at the start of a word.
- **Fix:** a stem matches at the start of a word (d5cccc1).
- **Count:** 16 of the 659 descriptions in the old tool's list. 0 isolates of the sample.
- **State:** fixed. Known side effects: a name holding both a parasite and "yeast" becomes fungus; "Candidatus" becomes fungus.

### A6. A number loses the zeros of its exponent
- **Wrong:** trailing zeros were stripped from the whole printed number, exponent included. 1e30 printed as a text ending "e+3".
- **Signal:** a result text that ends in e+N or e-N where the number's real exponent has more digits.
- **Found by:** port, reading the code.
- **Check:** the text parsed back as a number differs from numeric_value by a power of ten.
- **Fix:** zeros are stripped from the part before the exponent only (5c79d48).
- **Count:** 0 of the sample.
- **State:** fixed.

### A7. Finding messages name the source system
- **Wrong:** four audit messages named the source system or its internal tables. A user would see them.
- **Signal:** a finding message holding one of those names.
- **Found by:** review.
- **Check:** scan every message for the names, any letter case. A test now does this over every fixture.
- **Fix:** four neutral texts (b6a738a).
- **Count:** 384 messages in 348 of the sample.
- **State:** fixed. Open: the "specimen missing" message still talks about storage internals, and the audit report's own JSON has a source field naming the system (it does not leave the plugin).

### A8. The middle name is dropped
- **Wrong:** the name's middle part is read and never used.
- **Signal:** the registration name has three comma-separated parts and the patient has no middle name.
- **Found by:** review.
- **Check:** name has a non-empty second part AND payload middlename null.
- **Fix:** kept, by the rule first and last name follow (41bfef7).
- **Count:** 1 of the sample.
- **State:** fixed. Open: a two-part name gives a given-name list holding only the middle part; a corrected name with no middle part keeps the old one; a correction row holds 30 bytes against 44.

### A9. Two age decoders read different bytes
- **Wrong:** the date-of-birth decoder reads years at byte 414, days at 416 and hours at 418. The request-facts decoder reads days at 417 to 418. Byte 418 cannot be both.
- **Signal:** bytes 417 and 418 both set while 416 is zero.
- **Found by:** review, then count.
- **Check:** byte 418 != 0 AND byte 417 != 0 (418 is then almost surely the high byte of the days).
- **Fix:** one reading of the stored age (fault `age-in-days`, commit "fix: the age is years at 414 and whole days at 417 to 418"). `dob_or_age` in `src/records.rs` reads years at byte 414 and whole days at bytes 417 to 418, little-endian, at the same offsets as the site profile's `age_years` and `age_days`, and a test pins the two together. It no longer reads byte 416 or an hours byte. Days above 0: the date of birth is the collected day minus that many calendar days, for a baby and an adult alike. Days 0 and years above 0: the collected date minus that many calendar years. No value when both are 0, when there is no collected date, or when the record is too short to hold byte 418. A time of day on the collected date is not used. The stored age itself, `age_years` and `age_days` on the request, does not change.
- **Count:** measured on the whole restored tables and on the twins, by SQL, counts only. On 19,621 sampled twins with a v1 age, byte 414 equals v1 `AgeInYears` on all, and bytes 417 to 418 equal v1 `AgeInDays` on all. Byte 416 is set on 1,209, and there it is only the days value mod 256. The days are the whole age, not days on top of the years: of 1,509,370 v1 requests with years set, the days fall inside that year of age on 1,509,345. The days are counted from the specimen date: on 882,043 requests with one birth row and a v1 age, days = specimen date minus birth date on 860,793; with the received or registered date in its place where there is no specimen date, all but 54 are explained. Earlier sample: of 1,605 records with a zero-time collected date and no dated birth row, 1,249 have byte 418 set, and 1,248 of those have 417 set too.
- **Check after the fix:** for a request whose record holds byte 417 + 256 x byte 418 > 0, a collected date at bytes 159 to 164 that reads, and no birth row that gives a date: request `DobAge` == the collected date's calendar day minus that many calendar days, as `MM/DD/YYYY`; payload `patient.date_of_birth` and FHIR `Patient.birthDate` are the same date as `YYYY-MM-DD`. The rule `age-in-days` in `tools/real-data-check/compare.py` runs this on every such request.
- **Signal of an estimated date of birth:** no birth row AND days (bytes 417 to 418) == years (byte 414) x 365 or floor(years x 365.25). Someone typed an age in years. That holds on 314,717 of 850,585 twins with no birth row, and on 1,541 of 888,937 with a birth row, which is what chance gives (about 1 in 365).
- **State:** fixed.
- **Open point, closed:** nothing marked a date of birth worked out from the age, so a consumer could tell it only by the missing birth row, which CE does not keep. Now the request carries one attribute (fault `birth-date-estimated`, commit "feat: a date of birth worked out from the age is marked on the request"): code `birth-date-estimated` in `urn:openldr:cs:request-attribute`, value true, the last of the request attributes and sent only when set, as `newborn` is. It is set whenever the date of birth comes from the stored age and not from a birth row, whether the age looks typed or exact, days or years alone. The request stage does not print it, so that stage still equals the old tool's.
- **Count of the mark:** on the real-data run at be44b97 the rule `birth-date-estimated` allows 8,917 of 20,000 sampled twins at the payload stage, and holds on every one. On the 326 requests with two birth or two taken days it allows 24.
- **Real data, the age:** on the same 20,000 the rule `age-in-days` allows 6,589 requests at the payload stage and holds on every one (`docs/real-data-check.md`, "The four faults that waited for v1").
- **Check of the mark:** for a request whose birth rows give no date (no row's `DOBDATE` starts with YYYY-MM-DD, month 1 to 12, day 1 to 31, or there is no row; before A10's fix only the first row was read), whose record is long enough to hold byte 418, holds byte 414 > 0 or byte 417 + 256 x byte 418 > 0, and has a collected date at bytes 159 to 164 that reads: every `lab_requests[].source_payload.request_facts.attributes` ends with `{ code: "birth-date-estimated", valueBoolean: true }`, every ServiceRequest's `extension`, before the `v1-check` mark is added after it, ends with the request-attribute extension of that code with `valueBoolean` true, and neither holds it anywhere else. Any other request carries it nowhere. The rule `birth-date-estimated` in `tools/real-data-check/compare.py` runs this on every request.
- **Not done here:** CE's code list (`packages/terminology/codesystems/openldr-request-attribute.json` in the CE repository) still needs the code, display "Date of birth worked out from the stored age". This change does not touch CE.

### A10. Two birth rows, and the old tool takes whichever comes first
- **Wrong:** the old tool reads the birth rows in no fixed order, so its answer changes from run to run. The plugin then took the first row as the database returned it, the earliest. Neither is right: the row that agrees with the stored age is. A damaged first row also hid a good second one, and the date of birth fell back to the age.
- **Signal:** a request with two or more birth rows (`RDOBIDX4.DOBDATE`) holding different days.
- **Found by:** port: two runs of the old tool disagreed on 2 of 20,053 requests. Then count.
- **Check:** count(distinct days of the birth rows whose `DOBDATE` starts with YYYY-MM-DD, month 1 to 12, day 1 to 31) >= 2.
- **Fix:** fault `birth-date-by-age`, commit "fix: two birth dates are settled by the stored age, two taken dates by the collected day". `choose_birth_day` in `src/request.rs` skips a row with no date, takes the distinct days, and sorts them by year, month and day as numbers. One day is taken as it is. Of two or more, the first that is the collected day (bytes 159 to 164) less the stored days (bytes 417 to 418, little-endian), in calendar days, is taken. A date is confirmed only when the record has a collected date that reads and days above 0, and the match is exact. With none confirmed the earliest is taken and the request carries one warning, class `birth_dates_disagree`, last in the finding list. Its details hold the distinct dates as `YYYY-MM-DD`, earliest first, and the stored days, or null when they are 0 or the record is too short. It never holds the request. Every row damaged: the date of birth comes from the age, as with no row.
- **Count:** 328 requests of the whole table hold two or more different birth dates (an earlier count gave 378). Of the 284 with a twin and an age, the earliest date gives v1's days on 139, the latest on 127, and no row on 18.
- **Real data:** at be44b97, on the 326 requests with a twin among the 374 with two birth or two taken days, the rule `birth-date-by-age` allows 141 requests at the request stage and 21 at the payload, and holds on every one; `birth-index-date` allows 146 and 287. On the 20,000 sampled twins it allows 1. How many carry `birth_dates_disagree`, and how many dates the stored age confirmed, was not counted.
- **Check after the fix:** for a request whose birth rows give two or more distinct days: request `DobAge` == `MM/DD/YYYY` (year padded to four digits) of the first day that equals the collected day less byte 417 + 256 x byte 418 days, else of the earliest; payload `patient.date_of_birth` is that day as `YYYY-MM-DD`, and FHIR `Patient.birthDate` the same for a real date with a year of 1000 or more. The finding list ends with `birth_dates_disagree` exactly when no day was confirmed. The rule `birth-date-by-age` in `tools/real-data-check/compare.py` runs this on every such request.
- **State:** fixed.

### A11. Two taken-date rows, the same unordered read
- **Wrong:** where the registration has no taken date of its own, the old tool took whichever taken row the database returned first. The plugin took the first row as returned, the earliest, and a damaged first row gave no taken date at all.
- **Signal:** the registration's own taken date (bytes 615 to 618, MS-DOS time then date) is empty and the taken index (`RTKNIDX5.TAKENDATE`) holds two rows with different days.
- **Found by:** review. Then count.
- **Check:** registration taken date empty AND count(distinct days of the taken rows whose `TAKENDATE` reads as YYYY-MM-DD) >= 2.
- **Fix:** fault `taken-date-by-collected`, same commit as A10. `choose_taken_day` in `src/request.rs` skips a row with no date, takes the distinct days sorted by number, and keeps the first on the collected day, else the earliest. No warning. What the taken date moves: the request's `TakenDateTime`, every payload `lab_requests[].taken_datetime`, the source of the check against v1 for `taken_at`, and the audit's `dob_after_specimen_date` (in the audit and the payload's `data_quality`), which reads the earliest of the taken, collected and received dates: its `details.taken_at_raw` moves, and the finding can appear or go. With no collected date it also moves the specimen step of `dates_out_of_order`, an age whose reference is the taken date (no received, registered or collected date), and FHIR's `effectiveDateTime` of a DiagnosticReport or an Observation and, with no received date either, a QuestionnaireResponse's `authored`. Each is worked out again by the rule below or, for `dates_out_of_order`, by its own rule.
- **Count:** 84 requests of the whole table hold two or more taken dates. The index is read on 70 of them; the other 14 have a taken date on the registration itself. All 70 have a collected date, and it equals one of the taken dates on 69. v1's specimen day is the collected date on 61 of 61 twins.
- **Real data:** at be44b97, on the 326 requests with a twin among the 374 with two birth or two taken days, the rule `taken-date-by-collected` allows 42 requests at the request stage and 42 at the payload, and holds on every one. On the 20,000 sampled twins it allows 1.
- **Check after the fix:** for such a request, request `TakenDateTime` and every payload `lab_requests[].taken_datetime` == the first taken day equal to the collected day's calendar day, else the earliest, as `YYYY-MM-DD` with the year not padded. The source value of the check against v1 for `taken_at` is that text, unless the check notes it matched on the collected date instead. The findings that read the date of birth, in the audit and in the payload's `data_quality`, are exactly the ones the audit's own rule gives for the request's own `DobAge`, `TakenDateTime`, `CollectedDateTime` and `ReceivedInLabDateTime`. Where the first lab request has no `received_at` and no `collected_datetime`, `age_years_at_received` and `patient_age_days` are counted from the taken date. Where no lab request has a `collected_datetime`, every DiagnosticReport's and Observation's `effectiveDateTime` is the taken date, kept only for a real date with a four-digit year; where none has a `received_at` either, so is every QuestionnaireResponse's `authored`. The rule `taken-date-by-collected` in `tools/real-data-check/compare.py` runs this on every such request.
- **Also moved, the `collected_at` row:** the check against v1 reads the collected date, else the taken date, as the source of its `collected_at` row (`src/check_request.rs:212`). So on a request with no collected date the taken date of this fix is that row's source too. Check: registration taken date empty AND count(distinct taken days) >= 2 AND the collected date at bytes 159 to 164 does not read (all four date bytes NUL or space): the `collected_at` row's source == the taken text above. All 70 requests read from the index have a collected date, so none is known to move.
- **State:** fixed.

### A12. One run per test code hides an order
- **Wrong:** only the latest run of a test code is kept, across all orders of that code. An earlier order then looks unresulted, and a run with no order slot loses its result.
- **Signal:** one request, one test code, runs whose order numbers differ. A run's order number is its `TESTDATA.TESTINDEX` less 100 when above 100. The code's orders are the registration record's 20 slots of 7 bytes from byte 187, the code in the first 5, NUL read as space, trimmed, blank slots skipped, repeats kept.
- **Found by:** review; two fixtures show it.
- **Check:** a (request, test code) with more than one distinct order base.
- **Fix:** fault `runs-per-order`, commit "fix: each order of a test code keeps its own latest run". Each order of a test code keeps its own latest run. `order_of_base` in `src/payload.rs` decides which order a run belongs to: the code's distinct order numbers, from every run of the request including a run with no result, sorted as the order rows sort them, go to the code's orders on the registration in turn, and an order number past the last order goes to the last order. `supersede` in `src/observations.rs` keys the winner on the test code and that order, and `Linker::new` links each run's results to the same order, so the two cannot disagree. The latest run within an order wins by the same comparison as before: the later datestamp, then the higher index. `superseded_by` names the winner of the dropped run's own order. The list of dropped runs keeps its sort, test code then run index. `base_index` is used as it is (A14).
- **Spare run:** a run whose order number is past the code's last order joins the last order, and the latest run among them is that order's result. Before, its result linked to no order and was lost. 283 cases in the whole table, a result in the source on 273.
- **Count:** 26,062 requests of the whole table by the first count. Measured again on the twins, by SQL, counts only: of 21,793 cases with a twin where one code has runs in two or more orders, v1 kept one order row per order with results on every row on 15,526 (71%), with results on some rows on 2,989, and one order row only on 2,594. In the sample of 20,000 twins, 66 requests fail the check against v1 on "a result only in v1". The real-data run reports how many requests the rule allows.
- **Check after the fix:** for a request with a test code whose `TESTDATA` rows hold two or more distinct order numbers and that the registration orders at least once: from the full list of observations (every result item of every run), drop what the decoder drops as empty, then per (test code, position of the run's order number among the code's sorted distinct order numbers, capped at the code's order count less one) keep only the run with the latest `DATESTAMP`, then the highest `TESTINDEX`. The kept observations and the dropped runs must equal that, each dropped run naming the winner of its own order. Each order's results are those of its kept runs, and an order with a kept result is not "in progress". Each order's run fields come from every `TESTDATA` row linked to it by the same rule (a spare run joins the last order): of the latest linked run (`DATESTAMP`, then `TESTINDEX`), the reviewer's initials at `TESTDATA_STATUS` bytes 77 to 79 (status F with the reviewed time at bytes 21 to 26, else R), the tester's at 74 to 76 and the analyzer code at 56 to 60; of the lowest linked run, the analysis time at bytes 15 to 20; and status X with the code and reason of the first coded rejection (RJREA) linked to it. The isolates are one per kept organism result (ORGS) linked to an order, by run then slot; a code the old tool showed on no isolate takes its description from the organism comments (context 50) and its type from the old tool's classes, and the plugin's isolate must hold the plugin's own class of that description. The susceptibility tests are one per kept antibiotic result (a parameter whose record byte 121 is 79 or 60) whose raw text is S, I or R, linked to an order, in result order, with the nearest isolate and the parameter's description (record bytes 12 to 41) and units (bytes 126 to 135). A `panel_specimen_mismatch` finding counts the kept results of its panel. The documentation answers are the kept documentation results. The rule `runs-per-order` in `tools/real-data-check/compare.py` runs this on every such request, and first checks that the old rule on the same list gives the old tool's own lists, isolates and tests. A value another fault's fix changes in these parts, such as a decoded context code, a neutral message or a date with no time, is checked by that fault's own rule on the value worked out again, and a decoded context code is also worked out again from the comments: the description of the comment of the parameter's context byte (121) and the raw code, else the raw code.
- **Real data:** on the first run of 20,000 twins the rule did not hold on 42 requests (17 at the observations, 4 at the audit, 19 at the payload, 41 in FHIR). From the value-free explain file they fall into seven shapes, each rebuilt with made-up rows and the real plugin: a kept value another fault's fix moves (12 requests alone, 17 with it), a finding's text or count, documentation of a moved order, a date with no time in the documentation, a susceptibility test a moved run brings, and an isolate of a code the old tool showed none of. In each rebuild the plugin was right and the rule was not; the rule now holds on all seven. The second run, at 96a7369, left 14 requests at the payload and the same 14 in FHIR, all one shape: a context code padded with spaces in its slot, fixed at be44b97. The third run, at be44b97, holds on every request at all four stages. The rule allows 202 requests at the payload, with 53,105 fields; on the 326 requests with two birth or two taken days it allows 7.
- **State:** fixed.
- **Open point:** a test code with runs but no order on the registration (27 cases in the whole table) keeps the old rule: one latest run of the code, linked to no order.
- **Closed point, the check against v1:** fixed by fault `pairs-latest-runs`, commit "fix: the check pairs v1's rows with the latest runs when the source kept more". The runs fix kept each order's own latest run, so a code ordered twice keeps two runs, and the check's result level then met v1's one row with the earlier run. The result level groups the kept observations and v1's result rows by (panel code, parameter code), sorts the source group by run index then slot and v1's by `OBRSetID`, `OBXSetID`, `OBXSubID`, and `align_bucket` pairs each source row, in that order, with the first unused v1 row whose `result` matches, else the first unused v1 row. Counted on the 20,000 sampled twins with the decoder at `fdfbfb1`, counts only: on 52 result rows v1's number is another run of the same parameter, panel and order, with a later stamp (44) or the same stamp (8), and both runs are in the plugin's kept list. That is the cause of the 12 requests that passed in the old tool and failed in the plugin (at be44b97 the one cause of that run's exit 1). The fix, `diff_results` and `latest_pairs` in `src/check_results.rs` (ruling P15, commit "fix: the check pairs v1's rows with the latest runs only when that turns a mismatch into a match"): each group is paired by `align_bucket` over the whole group first, as the old tool did. Only in a group where the kept source rows outnumber v1's rows, v1 holds at least one, and that pairing leaves a row holding a v1 row whose status is not match, v1's N rows meet the source's last N rows by `align_bucket`, and each earlier row comes first, a row only in the source with the reason "earlier row of this test; v1 holds fewer rows". The group takes that pairing only when every row holding a v1 row then has the row status match (the row rollup, with synthesised and overflow matches, and a text field's match once its format marks are set aside, A21); else the old pairing stands, byte for byte. Why: the real run of the first form (50a6a8b) found 2 requests that passed in the old tool and failed only because v1's one row was met with the latest row while v1 held the earlier: a coded comment held twice in one panel iteration, and a parameter in panel iterations 1 and 5. v1 does not always hold the latest row. The gate does not ask that the source rows be different runs: two rows of one run, or repeated rows of one culture, are gated too, so the reason names a row, not a run. A row only in the source does not fail the check. A below-detection zero keeps its own reason and status, as before. A group where both sides hold the same count, where v1 holds more, where v1 holds none, where the old pairing passes, or where neither pairing passes, pairs as the old tool did. Check: a request with a twin, and a (panel code, parameter code) group where 1 <= v1 rows < kept source rows; where `align_bucket` of the whole group leaves a row of v1 that is not a match, and the first (source count less N) source rows alone, in the group's order, then `align_bucket` of the last N source rows against v1's N rows, leave none, the check's rows of that group are the latter; else the former. The rule `pairs-latest-runs` in `tools/real-data-check/compare.py` works this out again in both check blocks, from the kept rows and v1's rows, and is the only fault that may name them. How it decides under P15, in short: main's pairing first, and the latest rows only where main's pairing leaves a row of v1 whose status is not match and the latest rows make every v1 row a match. Its cost: a group whose old pairing fails can now pass where v1's rows match the latest source rows, which is slightly more lenient where v1 holds fewer rows. Where the tool and the plugin keep the same rows of a group, the pairing cannot turn a pass into a fail. Where `runs-per-order` gives the plugin more kept rows of a group than the tool had, layer 3 can still fail a request for the pairing, and it fails closed: no wrong value passes and the request goes to the operator. The real-data run forgives nothing for it. A row of v1 whose status is `only_disa` counts as not a match too, so a group that already passes can try the latest rows and take them: the verdict cannot get worse, but that group's check output can move. None of the 119 check fixtures holds such a group, so no fixture moved. Real data: run at 2d76d05 on the 20,000 sampled twins, counts only. The rule `pairs-latest-runs` allowed 0 requests at every stage and held on every request, so no real request needed the allowance. The flips (passed in the tool, failed in the plugin) are 0, where the run at be44b97 had 12 and the run at 50a6a8b had 2. Against main, 380 requests that failed now pass and none that passed now fails (all causes, not the pairing alone). On the 326 requests of the second sample the plugin fails none. Not proven: that a `runs-per-order` group of three or more kept rows, which could give a flip through the pairing, does not occur in the whole table. The run did not count them.

### A13. An unknown specimen code counts as a missing specimen
- **Wrong:** a specimen code that is recorded but not in the dictionary is treated as no specimen, and the record is held.
- **Signal:** finding "specimen missing" with a non-empty specimen code in its details.
- **Found by:** review, then count.
- **Check:** class == specimen_missing AND details.specimen_code not empty.
- **Count:** 14 of the sample are held by this alone.
- **State:** open. It needs the operator's rule.

### A14. A run number above 200 loses its status
- **Wrong:** 100 is taken off the run number twice in the status step.
- **Signal:** a test row with a run number above 200.
- **Found by:** review.
- **Check:** run number > 200.
- **Count:** 0 test rows of the whole table.
- **State:** deferred. Count it before a new site.

### A15. Result bytes are trimmed before they are cut into slots
- **Wrong:** leading whitespace shifts every result slot; trailing whitespace can drop the last one.
- **Signal:** a test record whose result bytes start at byte 80 with a whitespace byte, or end with one.
- **Found by:** review.
- **Check:** byte 80 or the last byte in {9,10,11,12,13,32,160}.
- **Count:** 0 start with one and 1 ends with one, of 3,778,852.
- **State:** deferred.

### A16. A tab in a test code makes the old tool crash
- **Signal:** a test code holding a tab, with a superseded run.
- **Found by:** review, checked by running the old tool's function.
- **State:** not a fault here. The plugin already gives the right answer.

### A17. A damaged date is read as a far-future date
- **Wrong:** a date field of garbage bytes decodes to a year such as 65556. The old tool reads that as a real date and holds the request. This is right as an outcome and odd as a message.
- **Signal:** a decoded date whose year is not four digits.
- **Found by:** review.
- **Check:** year < 1900 or > the current year + 1.
- **State:** not a fault here. See B2 for the port fault it exposed.

### A18. A day or month byte out of range rolls into another date
- **Wrong:** a day of 0 gives the last day of the month before, a month of 0 the December before, and a day or month above its range runs on into the next. The date is then one the lab never recorded. For a test record's header date, the window of years 2000 to 2100 is checked after the roll. The old tool reads it the same way.
- **Signal:** a long date whose day byte or month byte is out of range: the registration's collected date (159 to 162), received in lab (666 to 669) and registered (126 to 129), and the analysis and authorisation dates of a test record's header (bytes 15 to 18 and 21 to 24). A date's bytes are day, month, year low byte, year high byte.
- **Found by:** review.
- **Check:** date bytes not all NUL or space AND (month byte not in 1 to 12 OR day byte not in 1 to the days of that month in that year).
- **Count:** not yet counted.
- **State:** open. It needs a count before a fix is chosen.

### A19. The clinical text of registration frame 11 is filed as an ICD-10 code
- **Wrong:** the source keeps registration texts in rows keyed by a frame number. The old tool read frame 12 as the diagnosis text and frame 11 as the ICD-10 code. On the real sample the frame 11 text is almost always clinical information, and v1 holds it as `ClinicalInfo`. The check against v1 then finds `clinical_info` only in v1 and holds the request.
- **Signal:** a text row (`TXT1DATA`) with `TESTCODE` `.....` and `FRAMEREF` 11 whose text is not blank and not shaped like an ICD-10 code. The text is `TXT1DATA_STATUS` from byte 16 to the end (bytes 0 to 15 are the row's key), Latin-1, NUL read as space, trimmed.
- **Found by:** twin, then count.
- **Check:** for the last `TXT1DATA` row of a request with `TESTCODE` == `.....` AND `FRAMEREF` == 11: text = trim(latin1(`TXT1DATA_STATUS`[16:]) with NUL as space); parts = text split on `,` `;` `/` and space, empty parts dropped; text != "" AND NOT (parts not empty AND every part matches `^[A-Za-z][0-9]{2}(\.[0-9]{1,2})?$`).
- **Fix:** fault `frame-11-clinical-info`, commit "fix: the text of registration frame 11 is clinical information, a code only when shaped like one". `clinical_texts` in `src/request.rs` decides with one helper, `is_icd10_shaped` in `src/text.rs`. A code-shaped frame 11 text stays the request's `ICD10`, as the whole trimmed text, and is not also clinical information. Any other text that is not blank is clinical information: `ICD10` is null and `ClinicalDiagnosisText` is the frame 11 text, `; `, the frame 12 text, or the frame 11 text alone when frame 12 is blank or missing. Frame 11 comes first, as the source orders its frames and as v1 holds them. A blank frame 11 gives no code and adds nothing to the frame 12 text, and moves nothing: `ICD10` prints the empty text it printed before. Frame 12 is otherwise read as before, and the request stage keeps its keys. The payload's `clinical_info` and `icd10_codes` and each ServiceRequest's `note` follow, with no change to their code. The check against v1 keeps its four candidates for `clinical_info` (notes, notes text, clinical diagnosis, diagnosis text, each compared by equal or one inside the other) in their order. Only where frame 11 is clinical text it adds two more after them: the frame 11 text, and the frame 12 text when not blank, each on its own. So a v1 `ClinicalInfo` that holds either frame's text alone, or both joined another way, such as by a space, matches. A match on one of the two is noted as a `registration text` fallback. Fix commits: the one above, "fix: a blank frame 11 prints as before, and the frame 11 rule gates only on a clinical text", and "fix: frame 11's text comes first, and the check sees each frame's text as its own candidate". The first order, frame 12 first, failed 2 requests on the real sample whose v1 holds frame 11's text, a space, then frame 12's; 3 requests of the sample have both frames filled.
- **Count:** on the sample, 2,170 requests have a frame 11 row. On 250 its text is not blank. On 246 of those the text equals v1's `ClinicalInfo` exactly, on 3 it is part of it, and on 1 it differs. On 249 of the 250 no part of the text is shaped like an ICD-10 code. v1's `ICD10ClinicalInfoCodes` is empty on all 250. The check against v1 holds 255 requests on `clinical_info` only in v1. Of those, 246 hold a frame 11 text equal to v1's `ClinicalInfo`; of the other 9, 6 have a blank frame 11 row, 1 has none, 1 differs and 1 is part of v1's text. No made-up fixture holds a frame 11 text that is not code-shaped, so no fixture output moved.
- **Check after the fix:** for a request in the check above: request `ICD10` is null; request `ClinicalDiagnosisText` == f11 + "; " + f12 when f12 is not blank, else f11, where f11 and f12 are the trimmed texts of the last frame 11 and frame 12 rows; every payload `lab_requests[].icd10_codes` is null and every `lab_requests[].clinical_info` == that text trimmed, else the trimmed `ClinicalDiagnosis` of the registration, else null; every FHIR ServiceRequest has `note` == [{ text: that clinical_info }], or no note when it is null. Where the check against v1 found a twin, its `icd10` row's source is null and its `clinical_info` row's source is one of the request's own four candidates, or f11 or f12 (when not blank) where the row notes a `registration text` fallback, and its status is what the check's loose rule (equal, or one inside the other, after a trim and lower-casing) gives on the row's own source and v1 values. The rule `frame-11-clinical-info` in `tools/real-data-check/compare.py` runs this on every such request. A blank or code-shaped frame 11 text moves nothing: `ICD10` and `ClinicalDiagnosisText` print as before.
- **Cost:** a pass can turn into a fail in one shape. Where v1 also holds the frame 11 text in `ICD10ClinicalInfoCodes`, the old tool's `icd10` row matched it. The plugin's `icd10` source is now null, so the row is only in v1 and the check fails the request (`icd10` in `src/check_request.rs`). On the sample v1's `ICD10ClinicalInfoCodes` is empty on all 250 requests with a frame 11 text, so there are none. On a real run such a request is passed in the tool and failed in the plugin, and layer 3 fails the run on it.
- **Real data:** at eaca882, on the 20,000 sampled twins, the rule allowed 249 requests and held on every one, with no unlisted difference. Two requests that passed the check before failed: both frames filled, v1 holding frame 11's text, a space, then frame 12's. The frame order and the two candidates above are the fix for them. Run again at f925ff7: clean, the rule allowed 249 requests and held on every one, and the 2 requests with both frames filled pass again. At 2d76d05, on the 20,000 sampled twins: the rule allowed 249 requests and held on every one, and the shape of the Cost above (frame 11 clinical, frame 12 blank, a registration diagnosis code in the diagnosis) had 0 requests at 50a6a8b.
- **State:** fixed.

### A20. A number read from a comment
- **Wrong:** for a result whose parameter has a comment context, the old tool dropped the NULs from the slot's raw bytes and looked the rest up as a comment code, for every type. A whole number such as 250 is the float32 bytes 00 00 7A 43; with the NULs dropped that is two letters, `zC`. Where the context holds a comment of that code, the comment's text replaced the result, and for a numeric type its first four characters were read as the float. The result became a number 10^20 or more times the true one, and the check against v1 held the request.
- **Signal:** a test slot (`TESTDATA_STATUS` from byte 80, trimmed, 12-byte slots: code at 0 to 4, type at 5, entered flag at 6, raw bytes at 7 to 11) of type 1 (Real/Integer) or 2 (Accounting), with no text row of its own, whose raw bytes with the NULs dropped and trimmed are the code of a comment in the parameter's context. On the real sample the raw bytes are NUL, NUL, letter, letter, NUL, with the entered flag set.
- **Found by:** twin, then count.
- **Check:** for a slot of a `tests` row with `TESTCODE` not blank: type IN (1, 2) AND the parameter (`PARMDICT` by `CODE`, the slot's code with NUL read as space, trimmed) has byte 121 NOT IN (0, 32, 9 to 13, 160) AND the first `TXT1DATA` row with the same `TESTCODE`, `TESTINDEX` and `FRAMEREF` (the slot's place among the 12-byte slots, from 0, plus 2) is absent or blank AND raw is not blank AND a `COMMDICT` row with `CONTEXT` == byte 121 and `CODE` == trim(raw with NULs dropped), compared as SQL Server compares, has a `DESCRIPTION` that is not blank. The old number is the little-endian float32 of the description's first four characters; the right one is the float32 of raw bytes 0 to 3. At a context byte of 9 to 13 or 160 the old tool saw no context and read the bytes; the plugin before this fix looked those up too (A4's fix), and now reads the bytes there as well.
- **Fix:** fault `number-not-comment`, commit "fix: a numeric result is read from its own bytes, never from a comment of the same code". `result_item` in `src/request.rs` does not look a slot of type 1 or 2 up as a comment; its number is the float32 of its own first four bytes, as it already was when no comment was found. A coded type is still looked up. A text row for the slot still replaces the result and its first four characters are still read as the float, as before (design 5.2); whether that branch has the same fault is counted on the real run, not changed here. The request's `Value`, the observations' `value` and `valueStr`, the payload's `numeric_value` and `result_value` (censored by the parameter's limits as before), FHIR's `valueQuantity`, and the audit's findings of the number follow with no change to their code: a `result_unrealistic_numeric` finding the old number gave goes.
- **Count:** on the sample, 69 result rows on 67 requests have a number 10^20 or more times v1's. All 69 have raw bytes of two NULs, two letters and a NUL, with the entered flag set. v1's number is in the same test row as a float32, at the same offset as in requests that pass (FBC and PLT: offset 183 of a 680-byte row). On all 69 a comment has the code the bytes spell (matched without case). On 42 the plugin's number equals that comment's first four characters read as a float, all in context 2 (25 Real/Integer, 17 Accounting). No numeric slot in the sample holds a comment code written as text from its first byte. Seven such two-letter pairs are comment codes in the dictionary. Codes: FBC/PLT 28, CBC/PLT 15, DIFF/NEUT% 8, DIFF/LYM% 6, CBC/NEU% 5, FBC/RDW 2, and five single rows. No made-up fixture holds a numeric slot whose parameter has a comment context, so no fixture output moved.
- **Check after the fix:** for a slot in the check above: request `TestResults[i].ORDER.ORDERS[j].Value` == float32(raw[0:4]); each observation of that run, place and code has `value` == that number and `valueStr` its text; each lab result of its test code, parameter and type has `numeric_value` and `result_value` of that number, censored by the parameter's limits; each FHIR Observation of the parameter has `valueQuantity.value` == the same; no `result_unrealistic_numeric` finding of the old number remains. Where the check against v1 found a twin, its observation of the slot holds that number. The rule `number-not-comment` in `tools/real-data-check/compare.py` runs this on every such request.
- **Real data:** run at 50149f1 on the 20,000 sampled twins. The rule allowed 67 requests, with 69 fields at the request stage, and held on all 67, with no unlisted difference. At 2d76d05 on the same 20,000: the rule allowed 67 requests at the request and observations stages and 66 at the audit, payload and FHIR stages, and held on all. A number moved on 67 requests (69 rows). All 67 failed the check on main and all pass now. None also carries the marks finding of A21.
- **State:** fixed.

### A21. Format marks in a text result fail the check against v1
- **Wrong:** the source's text results of cytology, histology and semen reports hold the marks `^B`, `^S` and `^I`. v1 never holds them. The old tool's check compares a text as it stands, so a mark inside a line makes that line a mismatch, and the request is held. Neither side is wrong: it is a difference of form. The operator: "its extremely tricky to change medical results, maybe we keep and flag it". So the stored text keeps its marks.
- **Signal:** a kept result of type 5 (Text) or 6 (Graphic) whose value holds a caret followed by a capital `B`, `S` or `I`. Such a value comes from the slot's text row: `TXT1DATA_STATUS` from byte 16, Latin-1, NUL read as space, up to its first byte 0xBA, trimmed, where the row has the slot's `TESTCODE`, `TESTINDEX` and `FRAMEREF` (the slot's place among the 12-byte slots of `TESTDATA_STATUS` from byte 80, from 0, plus 2).
- **Found by:** twin, then count.
- **Check:** for each kept result with type byte IN (5, 6) and a text value: marks = the matches of `\^[BSI]` in the value, read once from the left, so a caret is part of at most one mark; the result is a line with marks when marks is not empty. lines = the count of such results; seen = the distinct marks, sorted.
- **Fix:** fault `format-marks`, commit "feat: a format mark in a text result is set aside by the check and flagged, never removed". The check: `compare_field` in `src/check_results.rs`. In a text line (`is_text_line` in `src/observations.rs`: a text value of type 5 or 6), the `result` and `text_value` fields are first compared on the stored text, as the old tool compares them. Where that is no match, each source candidate is tried again with its marks set aside (`marks_aside_match`, with `without_format_marks` in `src/check_cmp.rs`, which removes exactly `^B`, `^S` and `^I`), by the string test only, and a match there has the reason "equal once format marks are set aside" or "substring match once format marks are set aside". So a mark can turn a mismatch into a match and nothing else: a match on the stored text stands (`X^BY` against `by` still matches), a line that opens with a mark keeps the old tool's "substring match", and v1's text is never changed. The first pairing of a group's rows reads the stored text (`result_matches`), as the old tool's does; only where it leaves a row of v1 that is not a match is the group paired again with the marks set aside (A23), so for the same kept rows a request the old tool passed cannot fail through a mark. The first version of this fix set the marks aside in the pairing too, which could pair a line with another v1 row and fail a request the old tool passed (fix commit "fix: the check pairs format-marked lines as the tool does, and sets the marks aside only after the stored text fails"). The check prints each value as stored, marks and all. The audit: `result_format_marks` in `src/audit.rs` adds one finding per request, `result_text_format_marks`, severity info, after the result findings and before the patient findings, with the message `<n> result line(s) hold format marks.` and details `lines` (the count) and `marks` (sorted, each once). It names no value. It never holds a request: `held` reads an error only, and the payload's specimen flag reads a warning of `panel_specimen_mismatch` only. The payload's `data_quality` block carries it, and comes with it, `max_severity` info, on a request that had no finding. Nothing that stores or prints a result calls `without_format_marks`: the request stage, the observations, the payload's result values and FHIR's `valueString` keep the marks.
- **Count:** on the sample, the source's text results hold `^B` 3,229 times, `^S` 339 times and `^I` 14 times; v1 none. 2,967 of the `^B` open a line, where the check passes. A mark inside a line makes the line a mismatch (213 values). With the marks set aside, 120 of the 259 mismatching lines equal v1, and 33 of 89 requests pass on their text results. Groups: BIO/CYTXT 100 rows, HISTO/PTXT 58, FNA/CYTXT 53, SEMEN/REM 24, NGYN/PTXT 14. No made-up fixture holds a mark, so no fixture output and none of the 119 check fixtures moved.
- **Check after the fix:** for a request with a line with marks: the audit's list holds one `result_text_format_marks` finding, after every result finding and before every `dob_future_dated`, `dob_after_specimen_date`, `sex_code_invalid`, `dates_out_of_order` and `birth_dates_disagree` finding, with `lines` and `seen` as above, and the payload's block holds the same list. Where the check against v1 found a twin, the pairing is the old tool's; each line's `result` and `text_value` rows are the old tool's where the stored text matches, else a match with the reason above where the source's text with the marks set aside matches; the v1 column and the printed values are the old tool's, the line's printed source value holding its marks. The rule `format-marks` in `tools/real-data-check/compare.py` runs this on every request whose own rows give a line with marks, and in both check blocks on every request with a group that holds one. The port of the check's result level used by `pairs-latest-runs` tries the marks aside too, after the stored text fails, as the check does. On a request whose list also gains or loses a date finding (`birth_dates_disagree`, `dates_out_of_order`, or a finding that reads the date of birth), each date rule is also tried against the tool's side with the marks finding rebuilt in, so each rule sees the other's change (commit "fix: the format-marks rule composes with every rule that adds or removes a finding"). The real run at 50a6a8b found 1 such request of the 20,000 and 2 of the 326, each with a `birth_dates_disagree` finding, unlisted before that commit.
- **Open point:** the marks' meaning. They look like bold, standard and italic from the report editor. That is a guess from where they stand, not a fact from the source system's documents. 124 lines still differ once the marks are set aside: v1 lacks whole words in the middle of the report, or the line pairs with another line of v1. Not explained yet.
- **Real data:** run at 2d76d05 on the 20,000 sampled twins. The rule allowed 436 requests at the audit and payload stages, 65 at `check_alone` and 44 at `check`, and held on every one. 436 requests carry the marks finding. Of them 408 pass the check and 28 fail. 84 of the 436 failed on main, and 56 of those 84 pass now. Why the 28 fail is not counted here. The 50a6a8b run found a `birth_dates_disagree` finding beside the marks finding that no rule listed, on 1 request of the 20,000 and 2 of the 326; the composed rule (commit "fix: the format-marks rule composes with every rule that adds or removes a finding") fixed them, and at 2d76d05 the second sample (326 requests) shows fields different 0 in every stage but `check`. Not proven: that the marks mean bold, standard and italic.
- **State:** fixed for the check and flagged; the meaning of the marks is open.

### A22. A result "Information missing" is dropped
- **Wrong:** the old tool's `flattenDisa` dropped every result whose text is "information missing", trimmed, case ignored (`isInformationMissingSentinel` at `result-mapping.ts:133-136`). v1 holds the row. The plugin copied the drop, so the check against v1 found the row only in v1 and held the request.
- **Signal:** a slot of a `tests` row (`TESTDATA_STATUS` from byte 80, trimmed, 12-byte slots: code at 0 to 4, type at 5, entered flag at 6, raw bytes at 7 to 11) whose value, as the decoder reads it, is that text: the slot's first `TXT1DATA` row (same `TESTCODE`, `TESTINDEX`, and `FRAMEREF` the slot's place among the slots, from 0, plus 2) from byte 16, Latin-1, NUL read as space, up to its first byte 0xBA, when that is not blank; else, for a type other than 1 and 2, the `COMMDICT` row of the parameter's context (`PARMDICT` byte 121) whose `CODE` is the raw bytes trimmed with the NULs dropped. On the real sample each such row is of type 3 (Coded Comment) with 3 digits as its raw bytes, and the text comes from its comment.
- **Found by:** twin, then count.
- **Check:** for each slot of a `tests` row: type NOT IN (1, 2, 7, 8) AND code not blank AND code NOT IN (`RJREA`, `RJREM`) AND lower(trim(value)) == "information missing", value as above. The request's observations `kept` lacks the slot's item (test code, run index, datestamp, place, code, type) where its run is kept, and v1 holds a result row of the same panel and parameter.
- **Fix:** fault `information-missing-kept`, commit "fix: a result "Information missing" is kept, not dropped". `flatten` in `src/observations.rs` no longer drops it: `is_information_missing` and its use are gone. The row is kept, superseded, counted, saved and sent on like any other result, its text as stored. The stray status flags, the unresulted items and the two rejection codes are still dropped. Nothing else in the decoder changed. The request stage does not move, since it already held the row. The observations move (the row in `kept`, or one more in its dropped run's `observationCount`), the audit's `scanned_observations` and the findings that count kept results (`panel_iterations_superseded`, `panel_specimen_mismatch`), the payload (a lab result, and the same findings in `data_quality`) and FHIR (an Observation, or, for documentation, an item of its QuestionnaireResponse). The check against v1 then pairs the kept row with v1's row. The check alone of the twin run reads the old tool's kept rows, which lack it, so it does not move. No made-up fixture holds the text, so no fixture output and none of the 119 check fixtures moved.
- **Count:** on the sample, 3 rows in 3 requests (VLID/ARVA2 1, EIDID/ARTRD 2), the only such rows of the 20,000. v1 holds all 3, each with a coded value. All 3 are in the forms panels, so they are documentation, not lab results.
- **Check after the fix:** for a slot in the check above whose run is kept: the observations `kept` holds its item, with `valueStr` the trimmed text; `scanned_observations` counts it; a QuestionnaireResponse of its form holds an item with `linkId` its code and `answer` `[{ valueString: the text }]`, in the item's place among the form's kept items. For a slot whose run is dropped: its dropped run's `observationCount` and the `observation_count` of that run's `panel_iterations_superseded` finding count it. Where the check against v1 found a twin, the whole plugin's check holds the item as a source row of its (panel, parameter) group, paired as the result level pairs it. The rule `information-missing-kept` in `tools/real-data-check/compare.py` runs this on every request whose own rows give such a slot, in the observations, the audit, the payload, FHIR and the whole plugin's check. It fails closed on a kept row that is not documentation, of an antibiotic or a microscopy count, kept in another panel too, or alone in its run: the lab result and Observation, and the findings those would move, are not worked out again there.
- **Real data:** run at 6e441a5 on the 20,000 sampled twins: exit 0, every "not held" line 0. The rule allowed 3 requests with 71 fields in the observations, 3 with 3 in the audit, 3 with 24 in FHIR and 1 with 22 in the whole plugin's check, and none in the request and payload stages. A request is counted under a rule in a stage only when every field of it that differs there is allowed; the other 2 in the check are not, and the rule's probe held all 3. Which of their fields no rule allowed was not read. On the 3 real rows the kept result is a form answer: it lands in `observations.kept[].value` and `.valueStr` (3 rows) and in FHIR as `resources[].item[].answer[].valueString` (3); the payload's `lab_results` do not change. All 3 requests failed the check at `893e6d9` and pass now. The first run of the fix, at 80b7e3b, fixed the same count, 3. No request of the second sample (326 requests) uses the rule.
- **State:** fixed.

### A23. A text line with a format mark takes another v1 line, and the lines after it shift
- **Wrong:** the check pairs each kept source row of a (panel code, parameter code) group with the first unused v1 row whose `result` matches on the stored text, else the first unused v1 row (`align_bucket`, the old tool's `alignBucket`). A text line with a format mark (A21) inside it does not match its own v1 line as stored. It can match a later v1 line, one its stored text holds, and take it; the lines after it then meet the wrong v1 lines and the group fails. The field rule of A21 sets the marks aside only inside a pair, so it cannot undo a wrong pair.
- **Signal:** a group of two or more kept text lines (type 5 or 6) with a twin, whose pairing does not follow v1's (`OBRSetID`, `OBXSetID`, `OBXSubID`) order, and where the first line out of that order holds `^B`, `^S` or `^I`.
- **Found by:** twin, then count.
- **Check:** for a request with a twin, and a group of the result level (kept source rows sorted by `panelIndex` then `orderIndex`; v1 rows by `OBRSetID`, `OBXSetID`, `OBXSubID`) that holds a kept row with type byte IN (5, 6), a text value, and a match of `\^[BSI]` in its `valueStr`, `rawValue` or `paramDesc`: pair A = `align_bucket` with the match test "the `result` candidates match by `looseMultiCandidate`". Where a row of A holding a v1 row has a status other than match, and the latest-rows pairing of A12 does not apply or leaves such a row too: pair B = `align_bucket` with the match test "the `result` candidates match by `looseMultiCandidate`, else, the source row being a text line, a source candidate with every `\^[BSI]` removed (read once from the left) equals or holds, or is held in, a v1 candidate (`LIMSRptResult`, `LIMSCodedValue`, `SIValue` as text) after a trim and lower-casing". The group's rows are B's where every row of B holding a v1 row has the status match, else A's.
- **Fix:** fault `pairs-marks-aside`, commit "fix: the check pairs text lines with the format marks set aside when the stored text fails". `diff_results` in `src/check_results.rs` pairs each group in up to three attempts, in order, and the first in which every row holding a v1 row is a match wins: `align_bucket` with `result_matches` (the old tool's pairing); the latest rows of A12 (`latest_pairs`), where they apply; `align_bucket` with `result_matches_marks_aside`, the `result` field as `compare_field` reads it, the stored text first and in a text line the marks set aside after that (`without_format_marks`, on the source side only). A later attempt runs only where the ones before it leave a row of v1 that is not a match. If none wins, the first stands, byte for byte. The latest rows and the marks aside are not combined. In a group with no text line holding a mark the third match test answers as the first, so the third pairing is the first. The field rule of A21 is unchanged, and the printed values keep their marks. So for the same kept rows a group can move from failing to passing and never the reverse. No made-up fixture holds a mark, so no fixture output and none of the 119 check fixtures moved.
- **Count:** on the sample, counted at `893e6d9`, value-free. Of 2,200 groups of two or more text lines, 2,174 pair v1's rows in sub-id order and 26 do not; all 26 fail. In each of the 26 the first shifted line holds a format mark. Pairing source line k with v1's k-th row, marks set aside, makes 25 of the 26 agree and breaks none. The 25 are 25 of the 56 requests that failed the check at `893e6d9`.
- **Check after the fix:** where a group is in the check above and B wins, the check's rows of that group are B's: each source row, in order, with the v1 row B gives it, its fields compared as A21 says, the reason of a field that matched only once the marks were set aside "equal once format marks are set aside" or "substring match once format marks are set aside". Every other group's rows are as before. The rule `pairs-marks-aside` in `tools/real-data-check/compare.py` works this out again in both check blocks, from the kept rows and v1's rows, on every request with a group that holds a marked line and whose old pairing leaves a row of v1 that is not a match, and holds the plugin's check to it.
- **Real data:** run at 6e441a5 on the 20,000 sampled twins: exit 0, every "not held" line 0. The rule allowed 26 requests with 631 fields in `check_alone` and 19 with 457 in the whole plugin's check. On all 26 groups `align_bucket`'s first free match with the marks set aside agrees with "line k against v1's k-th row", and all 26 pass, not the 25 the count above expected. The 26th was forecast to stay. After the pairing its one odd line is a match by the check's existing loose substring rule (a backtick read as an apostrophe, then one text inside the other): the source's line is 63 characters and v1's 55, v1 holds U+0060 where the source holds U+0027, and v1 lacks 5 letters and 3 spaces. Nothing new decided it. All 26 requests failed the check at `893e6d9` and pass now; no request that passed there fails. The first run of the fix, at a7fe4cd, fixed the same count, 26. No request of the second sample (326 requests) uses the rule.
- **State:** fixed.

### A24. The request's panel is compared on its first panel only
- **Wrong:** the old tool's check compares the request field `panel_code` on the source's first ordered panel (`String(TestOrders[0])`) against every panel code of v1's order rows (`mapping.ts:129-139`). Where v1 lacks the first panel and holds another of the source's panels, the field is a mismatch and the request is held, though v1 holds the request's panels.
- **Signal:** a request with a twin whose `panel_code` row is not a match, and where v1's panel codes hold one of the source's later ordered panels.
- **Found by:** twin, then count.
- **Check:** orders = the registration record's 20 slots of 7 bytes from byte 187, each the first 5 characters, Latin-1, NUL read as space, trimmed, a blank slot no order, in slot order. codes = the distinct trimmed `LIMSPanelCode` values of v1's order rows for the request, not empty, first seen first. same(a, b) = lower(trim(a)) == lower(trim(b)). In the gate: orders not empty AND NOT any(same(orders[0], c) for c in codes) AND any(same(o, c) for o in orders[1:] for c in codes).
- **Fix:** fault `panel-among-source-panels`, commit "fix: the check takes any of the source's panels as the request's panel when the first is not in v1". `SourceFields` in `src/check_request.rs` holds the other orders (`other_panels`, `TestOrders[1..]`), filled from the decoded request and from the old tool's request JSON alike. The source candidates of `panel_code` are the first panel, then the other orders (`panels`). `diff_record` tries them as it tries any field's candidates: pair (0,0) first, then the first panel against every v1 code, so today's comparison and today's row stand wherever the first panel matches; only then each later order, in the request's order, against each v1 code in order, the first match kept. The row then shows that order as its source and the v1 code it matched, with the note `matched via DISA fallback candidate` (or `DISA + v1` when the code is not v1's first) in the old tool's form; the plugin's output drops the note, as it drops every note. Where no order matches, the row is today's: the first panel against v1's first code, a mismatch, or only in the source where v1 holds no code. So the field can go from a mismatch to a match and never the reverse. No made-up check fixture is in the gate: 12 of the 119 hold two or more orders, and in all 12 the first is among v1's codes. None of the 119 moved.
- **Count:** on the sample, counted at `893e6d9`, value-free. 10 requests of the 56 that failed the check: on all 10, v1 lacks the source's first panel, every v1 panel is one of the source's panels, every v1 result row matches, and no other request field differs.
- **Check after the fix:** for a request in the check above, with (i, j) the first pair, orders from 1 and codes from 0, where same(orders[i], codes[j]): the check's `panel_code` row is status `match`, source orders[i], v1 codes[j], no reason, the note above; the request summary counts it a match; `passed` is decided again from the request rows and the result level. For every other request the row is the old tool's. The rule `panel-among-source-panels` in `tools/real-data-check/compare.py` works this out again in both check blocks, from the registration record and the old tool's own check, on every request in the gate, and holds the plugin's check to it.
- **Real data:** run at 6e441a5 on the 20,000 sampled twins: exit 0, every "not held" line 0. The rule allowed 10 requests with 68 fields in `check_alone` and 7 with 49 in the whole plugin's check. All 10 requests failed the check at `893e6d9` and pass now; no request that passed there fails. The first run of the fix, at 326927f, fixed the same count, 10. No request of the second sample (326 requests) uses the rule.
- **State:** fixed.

### A25. v1 holds a yen sign for a backslash, and one space for a run of spaces
- **Wrong:** where the source's text holds a backslash (byte 0x5C), v1 can hold a yen sign (U+00A5) in its place. Where the source's text holds a run of spaces, v1 can hold one space. The old tool's check compares a text as it stands, by equal or one inside the other after a trim and lower-casing (`stringCiLoose`), so such a text is a mismatch and the request is held, though both sides hold the same words. Neither side's stored text is wrong for the check to change.
- **Signal:** a request with a twin where a result's `result` or `text_value` row, or the `clinical_info` row, is a mismatch or (for `clinical_info`) only in v1, and v1's text holds U+00A5 where the source's holds byte 0x5C, or the two differ only in runs of U+0020.
- **Found by:** twin, then count.
- **Check:** aside(s, v) = (s with each run of two or more U+0020 replaced by one U+0020, v with each U+00A5 replaced by U+005C and then each such run replaced by one U+0020). loose(a, b) = lower(trim(a)) == lower(trim(b)) OR one holds the other, trim as JavaScript trims. Result level: for a request with a twin, a pair of the result level (as A21 and A23 pair it), of any type byte, and for its `result` field (source candidates `valueStr`, `rawValue` when it differs, `paramDesc`; v1 candidates `LIMSRptResult`, `LIMSCodedValue`, `SIValue` as text) or its `text_value` field (source `valueStr`; v1 `LIMSRptResult` where it is not blank, `LIMSCodedValue` is blank, and `LIMSResultType` is `T` or the text reads as no number and no bound): no candidate pair matches by `looseMultiCandidate`, where the source row is a text line (type byte IN (5, 6), a text value) none matches with every `\^[BSI]` removed from the source candidate (A21), and some non-empty pair (s, with every `\^[BSI]` removed in a text line, v), backticks read as apostrophes, has loose(aside(s, v)). Request level: for a request with a twin, the `clinical_info` candidates in order (`Notes`, `NotesText`, `ClinicalDiagnosis`, `ClinicalDiagnosisText`, then frame 11's text and frame 12's where A19 adds them) against v1's `ClinicalInfo`: none has loose(c, v), and some has loose(aside(c, v)). The first pair can be only in v1 (an empty `Notes`), and the row then goes from only in v1 to a match. A source U+00A5 never counts as U+005C.
- **Fix:** fault `yen-and-spaces`, commit "fix: the check reads v1's yen sign as a backslash and runs of spaces as one". `yen_and_spaces_aside` in `src/check_cmp.rs` gives the two texts as the check above reads them, and `loose_yen_and_spaces` compares them by `string_ci_loose`, taking a match only. At the result level `check_field` in `src/check_results.rs` tries it in `result` and `text_value`, after the stored text and, in a text line, after the marks set aside (A21): on the marks-aside text in a text line, on the stored text in any other line (`yen_and_spaces_match`, in every line and of any type, since it can only add a match; fix commit "fix: the yen rule reaches every loose result text, and allows the only-in-v1 count it moves"; the first version tried it in a text line only). At the request level `diff_record` in `src/check_request.rs` tries it on `clinical_info` (the one field of the loose rule) only where no pair matched as stored: every pair again in the same order, the first match kept, with the fallback note of its candidate. So a match as stored stands byte for byte, a later candidate that matches as stored wins over an earlier one that matches only once read, and the field can go from a mismatch to a match and never the reverse. The reason of such a match is "equal once a yen sign or a run of spaces is set aside" or "substring match once a yen sign or a run of spaces is set aside". A marked line that matches only through the yen sign or the spaces gets this reason only: it does not also say that the marks were set aside. The pairing's match test (`result_matches`, `result_matches_marks_aside`) does not read it: it is tried on a field of a pair, never to choose the pair. An attempt of the pairing is judged on rows that do read it, so an earlier attempt can win where a later one won before (two runs `a  b` then `a b` against v1's one line `a b` keep the first pairing); the verdict is the same. Codes, numbers, dates, `observation_desc`, `coded_value`, `ward`, `facility_name` and `therapy` are compared as before. Nothing that stores or prints a value calls it: the check prints each value as stored. No v1 value of the 119 check fixtures holds U+00A5 or a run of spaces, and none of the 119 moved.
- **Count:** on the sample, counted at `893e6d9`, value-free. 9 requests of the 56 that failed the check hold a backslash in the source where v1 holds a yen sign: 6 result rows in 5 requests, single-row text results, and 4 clinical infos, where the yen sign is v1's last character and v1 holds a space after it. 2 requests hold a text line where the source holds 5 more spaces than v1; they match once each run of spaces is one. The raw source byte is 0x5C on every one.
- **Check after the fix:** for a pair or a request in the check above: the row is status `match` with the reason above; the printed source and v1 values are as stored; for `clinical_info` the printed source is the first candidate the second try matched, with the note `matched via DISA fallback candidate` (or `registration text`) when it is not the first. The result summary, the request summary (its mismatch or only-in-v1 count one less, its match count one more) and `passed` count it. For every other field the row is the old tool's. The rule `yen-and-spaces` in `tools/real-data-check/compare.py` works this out again in both check blocks, from the kept rows and v1's rows of each group where a text holds such a run or v1's a yen sign, and from the `clinical_info` candidates the check was given where v1's `ClinicalInfo` holds a yen sign or a run, or a candidate a run, and holds the plugin's check to it.
- **Real data:** run at 6e441a5 on the 20,000 sampled twins: exit 0, every "not held" line 0. The rule allowed 11 requests with 90 fields in `check_alone` and 4 with 29 in the whole plugin's check. The 11 are exactly the 11 of the count above: 5 text requests with a yen sign (6 rows: PARAU/ERY 3, PARAU/LEUCO 2, PBF/RBCF 1), 2 with runs of spaces (C/UP/PTXT) and 4 clinical infos with a yen sign. All 8 result rows are of type byte 0x05 (Text), with v1's `LIMSResultType` `T`. So trying it in every line, not only a text line, moves no other real verdict. All 11 requests failed the check at `893e6d9` and pass now; no request that passed there fails. The first version, at 0d091c2, left 6 requests failing in the plugin and the compare tool exited 1 on one unlisted path, `.request.summary.only_v1`; the fix commit above mended both. No request of the second sample (326 requests) uses the rule.
- **State:** fixed.

### A26. A unit's micro sign shows as `æ`
- **Wrong:** units with a micro sign show `æ` in its place, such as `cells\æL` for the CD counts and `æmol/L`. The value is right; the unit text is wrong.
- **Signal:** `PARMDICT_STATUS` bytes 126 to 136 (the units) holding byte 0xE6. 0xE6 is the micro sign in DOS code page 437 and `æ` in Latin-1, and the decoder reads every text field as Latin-1. The same source also writes the micro sign as byte 0xB5, its Latin-1 code, in one unit.
- **Found by:** run (the demo.4 test of 2026-11-19 showed `cells\æL` on a migrated patient), then count.
- **Check:** for each `PARMDICT` row, units = latin1(`PARMDICT_STATUS`[126:136]) with controls as spaces, trimmed; units holds U+00E6 → fault. After the fix no unit holds U+00E6, and a unit from byte 0xB5 still reads U+00B5.
- **Fix:** `unit_text` in `src/dict.rs` reads U+00E6 in the units field as the micro sign U+00B5, the same character byte 0xB5 gives. Nothing else changes, in that field or in any other. Test `a_unit_micro_sign_reads_the_same_from_either_byte`. The backslash in `cells\µL` is the source's own byte 0x5C, and stays: a stored value is kept as stored.
- **Not done, on purpose:** decoding all text as code page 437. The Tanzania dictionaries mix both code pages. Read as cp437, `SNMDDICT` and `SNMDINDX` (é as 0x82, è as 0x8A, ü as 0x81), most of `COMMDICT` (± as 0xF1, µ as 0xE6), and `PARMDICT` descriptions (ß for beta as 0xE1) read right, and they read as control characters or wrong letters in Latin-1. Read as Latin-1, `ICD10DIC` (ç as 0xE7) and one `COMMDICT` row (± as 0xB1) read right, and the 0xB5 unit above; cp437 would break those. A switch of the whole decode, or of the units field, would trade one wrong text for another. Those other fields are open, not fixed here: they need a rule per field and more sites' samples.
- **Count:** on the Tanzania source, counted 2026-11-19, value-free. 38 of the 1,547 `PARMDICT` rows hold a high byte in their units: 37 the byte 0xE6, 1 the byte 0xB5, no other. With the fix all 38 read with U+00B5: `µmol/L` 13, `µg/l` 8, `cells\µL` 7, `µmol/l` 7, and `µg/ml`, `µg/dL`, `µU/mL` once each.
- **State:** fixed in code (demo.4 item 12); not yet released or seen on screen. The other fields above are open.

---

## B. Faults in this plugin's own port

Places where the Rust did not do what the old tool does. Each was a defect of the port.

### B1. A number printed one digit off
- **Wrong:** a number that sits exactly between two shortest texts printed with the upper digit; the old tool's language takes the even one.
- **Signal:** two texts for one number that differ only in the last digit.
- **Found by:** port on real data. No made-up fixture held such a number.
- **Check:** text differs AND both texts parse to the same number.
- **Fix:** the tie goes to the even digit (70647fc).
- **Count:** 379 of 117,302 numeric results.
- **State:** fixed.

### B2. A date whose year is not four digits read as no date
- **Wrong:** the port's date reader refused a year of other than four digits, so a request the old tool held was saved.
- **Found by:** review, with three made-up records.
- **Check:** a held request on one side and not on the other.
- **Fix:** one date reader that takes a year of 1 to 6 digits (26defcf).
- **Count:** 0 of the sample.
- **State:** fixed.

### B3. One long text could stall a whole page
- **Wrong:** a text pattern did work that grows with the square of a run of spaces.
- **Signal:** a result text with thousands of spaces.
- **Found by:** review, by timing.
- **Check:** time per page; or text length above a few thousand.
- **Fix:** the scan no longer repeats (11edea1).
- **State:** fixed.

### B4. A missing dictionary read as an empty one
- **Wrong:** a call that left out a dictionary gave plausible output with a looser audit.
- **Found by:** review.
- **Check:** the call's input lacks one of the six sets.
- **Fix:** the call fails (fcaf4d6).
- **State:** fixed.

### B5. An infinite number printed as "NaN"
- **Found by:** review.
- **Fix:** printed as the old tool prints it (9ab0f79).
- **State:** fixed.

### B6. A v1 result had no test code
- **Wrong:** the first check fixtures put a test code on v1 result rows. The real table has none: it comes from the order row. The port read a column that would not be there.
- **Signal:** a v1 result row with no column for the test code.
- **Found by:** review, then count of the real table's columns.
- **Check:** compare a fixture's column names with the real table's.
- **Fix:** the plugin joins each result row to its order row (3041849); the fixtures were redone in the real shape (7c81ed9).
- **State:** fixed.

### B7. An unreadable twin row made a request "not checked"
- **Wrong:** a v1 row the plugin could not read was dropped, so a request with a twin was saved as unchecked. An order number handed over as text gave "passed" with no result compared.
- **Found by:** review.
- **Check:** a twin row that is not an object, has no text key, or has a non-number order column.
- **Fix:** the call fails, with a fixed message and no value in it (9d9a7fd).
- **State:** fixed.

### B8. Finding the twins slowed with the square of the page
- **Signal:** 500 requests 0.57 s; 2,000 requests 32 s.
- **Found by:** review, by timing.
- **Fix:** the rows are grouped once per call (534fd59). 500 requests now take 0.11 s on made-up rows, and 0.47 s at worst on a real page.
- **State:** fixed.

---

## C. Loose rules in the old tool's v1 check

The check was ported as it is. These let a real difference through. Each is to be tightened as
its own change, with the count of real twins whose verdict it moves.

| # | Rule | What it lets through | State |
|---|---|---|---|
| C1 | A text match runs after the number match fails | "1" against "10" | open |
| C2 | The parameter's description is offered as a result | a v1 result that is the description text | open |
| C3 | Extra v1 rows for a result always match | five v1 rows where the source has one | open |
| C4 | A received date with no source value never fails | any v1 date | open |
| C5 | Midnight on either side forgives the time | a wrong time on a date-only value | open |
| C6 | One side containing the other is a match | a one-letter ward against any text holding it | open |
| C7 | When two v1 candidates match, the later is kept | the printed value, not the verdict | noted |
| C8 | A result only in the source passes; at request level it fails | an unresulted v1 | noted |
| C9 | The sort of v1 rows is not a consistent order when a sort column is null | row order only; cannot occur on a twin of this v1 | noted |

What still fails the check on real twins after the fixes, 496 of the sample: clinical notes only
in v1 (255), a result that differs (172 requests), a result only in v1 (66), a taken date that
differs (16), a test code that differs (10).

---

## D. Faults in the checks themselves

A check that passes when it should not is worse than none. These were found in the tools and
tests that were meant to catch the faults above.

### D1. A listed path could differ with any value
- **Wrong:** once a fix listed a path as "allowed to differ", any value passed there on any request.
- **Found by:** review: a made-up result of 4.5 against 999 passed.
- **Check:** for every allowed path, try a wrong value and expect a failure.
- **Fix:** each fix has a value rule, gated on the request's own raw rows.
- **State:** fixed, and tightened three times since. The last review still found eight wrong values the two date rules let through (a finding of the right class with any content, the wrong date in a fallback chain, any age number, a wrong zone); those are closed in f7d3bc3. One more hole was closed in 61aadbe: a finding of the two date-of-birth classes that appears is accepted only when it equals the finding the plugin's own rule (`src/audit.rs`) gives for the plugin's request stage and the run's clock, in class, severity, message and every detail, with no extra key. A value rule runs only for a field that differs, so it cannot see a finding or a fix that stops appearing. That hole is D10.

### D2. A fixture could not show a case the real data held
- **Examples:** a number between two texts (B1); a digit code at a fixed context (A4); a date with no time (A1); a damaged date (B2).
- **Check:** after every fix, run the real requests, and for each new kind of difference add a made-up case.
- **State:** standing practice.

### D3. The compare passed on nothing
- **Wrong:** a run with zero requests, a partial dump, or a missing side counted as a pass.
- **Fix:** every block needs requests on both sides; a dump is written under a partial name and renamed.
- **State:** fixed.

### D4. A test that could not fail
- **Examples:** an assertion that counts the loop it sits in; a test that skipped a fixture it could not read; an ordering test that compared a table with a copy of itself.
- **Check:** for each test, name the change that would make it fail.
- **State:** fixed as found.

### D5. An override that only repeats the code's own output
- **Rule made:** every expected value written by hand must be justified without the code: re-spelt from the bytes, worked out by hand, or taken from a second fixture.
- **State:** standing practice.

### D6. An expected value that was reasoned and not run
- **Wrong:** test values written from reading the code were wrong three times.
- **Rule made:** run the old tool's own function for every expected value.
- **State:** standing practice.

### D7. A count that doubled
- **Wrong:** a row count joined to a system table that has two rows per table, and gave twice the truth.
- **Check:** compare with a plain count on one table.
- **State:** corrected.

### D8. A generator that could drop a real database
- **Wrong:** the fixture generator dropped databases by name, and the names equal the real ones.
- **Fix:** it refuses any port outside a scratch range and any database without its own marker table.
- **State:** fixed.

### D9. The old check has no tests
- **Wrong:** no test calls the old tool's check. Its notes describe it wrongly in places (pairing by position; where a reason is put).
- **Fix:** 119 made-up cases run through the old tool's own functions, kept as fixtures.
- **State:** fixed for the port.

### D10. A fix that stops applying passed the compare
- **Wrong:** a rule runs only for a field that differs from the tool. When the plugin's own dates were out of order and it wrote no `dates_out_of_order` finding, its audit equalled the tool's and the run passed. The same held for a zero-time date the plugin dropped again: it equalled the tool's null.
- **Signal:** the compare passes while the plugin's own request and payload stages give a dates finding the plugin did not write, or a request-stage date is null where its record field has a zero time.
- **Found by:** review, with two made-up folders that passed with exit 0.
- **Check:** in the audit and payload stages: the finding worked out again from the plugin's own request and payload stages is not none AND the plugin's finding list holds no item of class `dates_out_of_order`. In the request stage: for `CollectedDateTime` (bytes 159 to 162, time 163 to 164), `ReceivedInLabDateTime` (666 to 669, time 154 to 155) and `RegisteredDateTime` (126 to 129, time 132 to 133), date bytes not all NUL or space AND time bytes both NUL AND the plugin's value is not that date as `MM/DD/YYYY`.
- **Fix:** both checks run on every request, print `dates_out_of_order missing: N requests` and `zero-time date missing: N requests`, and fail the run when N is above 0.
- **State:** fixed.
- **Open:** three limits the re-review of 5286cc0 found. A zero-time date dropped only at the payload or FHIR stage, with the request stage right, still equals the tool and passes. The recompute gives up on a whole request when one order row has no panel code; the plugin cannot write such a row (`src/payload.rs:66-70` drops blank orders), and the payload stage still fails the run. The skipped panels in `compare.py` are one site's list; on another site the rule refuses, it does not pass.

---

## E. Found in CE and in the data, not in the plugin

| # | Finding | Found by | State |
|---|---|---|---|
| E1 | A plugin reinstalled at the same version is not used by a running server until it restarts | run | open, CE |
| E2 | Deleting a copy removes about 1,550 rows a second | run | open, CE |
| E3 | CE's v1 import reads a patient table and a susceptibility table that this v1 (schema 1.1.1) lacks | count | open, CE |
| E4 | CE's attribute reader accepts a code that is not in its list | review | noted |
| E5 | A quarter of source requests have no v1 twin, almost all from the last two years | count | decided: saved, marked unchecked |
| E6 | 8% of v1 requests were written by three other systems; the vendor column does not tell them apart, the id's prefix does | count | open |
| E7 | 250 birth rows hold no date | count | handled |
| E8 | 27,386 v1 result rows have a null sort column, all from another system | count | cannot reach a twin |
| E9 | The wasm build read long numbers one step off, because a parsing option was on for tests only | review | fixed (d397d50) |
| E10 | One backup file fails to restore at 10% | run | worked around |
| E11 | The generated v1 sample has its registered and received dates swapped on 557,117 of 557,151 requests; real data has the opposite. 99.96% of a check is held for date order | count | not a plugin fault; a copy with the two dates swapped saves 130,971 of 320,000 |
| E12 | A check cut off by a server restart or crash carries on by itself, but the page never says it was interrupted | run | CE half merged (46cf66f9); this page shows it since demo.4 item 9 (see G4) |
| E13 | 155,209 Tanzania requests are registered with no test (one `REGDAT4` row, no `TESTDATA` row). They counted as Failed, `NO_LAB_REQUESTS`, which a lab user cannot act on | run, then count (demo.4 test, 2026-11-19) | decided 2026-11-19: held back with the finding `no_tests_registered`, error, "Registered with no tests"; added in `decode_one` (`src/decode.rs`), the audit unchanged; test `a_request_registered_with_no_tests_is_held_back_with_a_reason`; not yet released |

What holds requests back, from the old tool's own rules on the sample: 1,438 of 20,000. 1,055
have no result at all, 329 have no specimen recorded, 31 have a specimen that does not fit the
test.

---

## F. Checks that need only the incoming record

For a system with no second database, these are the checks that remain. Each runs on one
record as it arrives. Counts are from the plugin's own output on the sample: 40,114 order rows
of 20,000 requests.

### F1. Two dates of one request in an impossible order
- **Wrong:** a later step is dated before an earlier one. Any turnaround time worked out from the pair is negative.
- **Signal:** request fields `CollectedDateTime` (date bytes 159 to 162, time 163 to 164), `TakenDateTime` (bytes 615 to 618, else the taken row on the collected day, else the earliest: A11), `ReceivedInLabDateTime` (666 to 669, time 154 to 155), `RegisteredDateTime` (126 to 129, time 132 to 133). Per order row, from the test record's header: the analysis time at bytes 15 to 20 of the row's first run (lowest run index), and the authorisation time at bytes 21 to 26 of its latest run, read only when the reviewer initials at 77 to 79 are set, the row has a result and is not rejected. A header time of 00:00, or a year outside 2000 to 2100, is no value. A date is day, month, year low byte, year high byte. A time is minute, hour.
- **Check:** steps in order: `specimen` (CollectedDateTime if it reads as a date, else TakenDateTime), `received`, `registered`, then per order row `analysed`, `authorised`. For every two request steps that are set, and for each order row every request step against `analysed` and against `authorised`, then `analysed` against `authorised`. The unit is one minute when both texts hold a `:`, else one day. With the unit of one minute: out of order when floor(earlier / unit) - floor(later / unit) > 10, so a gap of exactly 10 minutes is in order. With the unit of one day: out of order when floor(later / unit) < floor(earlier / unit). Equal is in order. A step that is empty or not a date is skipped. `received` is `ReceivedInLabDateTime` only, never the registered date in its place. An order row whose panel code is ARTID, EIDID, VLID, TBCOL or COL gives no pair, matched exactly; the pairs between the request's own steps do not change.
- **Count:** on the plugin's output at 5286cc0, 20,000 requests with 40,114 order rows: 12 requests carry the warning, with 19 pairs.

| Earlier step | Later step | Pairs |
|---|---|---|
| analysed | authorised | 8 |
| specimen | received | 2 |
| specimen | analysed | 2 |
| received | analysed | 2 |
| registered | analysed | 2 |
| specimen | authorised | 1 |
| received | authorised | 1 |
| registered | authorised | 1 |

- **Before the rule existed:** 176 order rows had a received date before a collection time on the same day. Not the source. A received date stored with no time was written as 00:00 (A1's open point), and a collection at 10:00 the same day then looked later. Fixed in e5ce19b. The run now gives 0 such pairs. The 2 specimen then received pairs left are on a taken date where there is no collected date.
- **As first built (775453a):** 255 requests, 267 pairs, 250 of them registered then analysed. Their gap: up to 1 minute 205, 1 to 5 minutes 40, 5 to 10 minutes 3, over an hour 2. By panel:

| Panel | Dictionary name | In the site's form list | Requests holding it | Pairs |
|---|---|---|---|---|
| TBCOL | TB Collection Info | no | 258 | 164 |
| COL | Specimen Collection | no | 57 | 36 |
| VLID | HIV VL Patient Information | yes | 1,115 | 27 |
| EIDID | HIV EID Client Information | yes | 271 | 10 |
| ARTID | ART Patient Information | yes | 3 | 3 |
| real tests | | | | 10 |

- **Cause of the 250:** 240 sit on panels that hold information typed in, not a laboratory step. The operator said the document travels with the sample from the tracking system, so its time can come before registration. Of the 10 on real tests, 8 are within a minute. The operator decided on 2026-11-16: allow 10 minutes between two timed steps, and give no pair for an order row on those five panels (5286cc0). That removed 240 pairs on a skipped panel and 8 within 10 minutes.
- **Open:** the 8 analysed then authorised pairs are each on a test code with one test row, so each compares one run's own two header times. 3 are 10 to 60 minutes apart and 5 over an hour. Nobody has looked at why. No form in this sample was typed more than 10 minutes before registration, so the skip changed no count here that the allowance had not. TBCOL and COL still leave as lab results. Whether they should leave as forms like ARTID, EIDID and VLID is not decided, and the old tool does not send them as forms. The skipped panels are per site (`doc_panels` and `info_panels` in `src/site.rs`), so another site needs its own lists.
- **State:** an audit rule, class `dates_out_of_order`, severity warn, added in 775453a, with the allowance and the skipped panels in 5286cc0.

### F2. A date in the future, or before the system existed
- **Check:** any date after the time of the check, or with a year outside a sane range.
- **State:** the audit has this for the date of birth only (dob_future_dated). A17 is the same signal on a damaged date.

### F3. A date of birth after the specimen's date
- **Check:** date of birth more than a day after the taken, collected or received date.
- **State:** in the audit (dob_after_specimen_date).

### F4. A date of birth equal to the collection date with no stored age
- **Check:** see A2. It needs only the record.
- **State:** fixed at the source of the fault; the check is still worth running on incoming data.

### F5. A request with no result at all, or no specimen
- **Check:** zero observations; or an empty specimen code.
- **Count:** 1,055 and 329 of 20,000 requests.
- **State:** in the audit.

### F6. A number outside any plausible range
- **Check:** magnitude above 1e12 or below 1e-6 and not zero.
- **State:** in the audit (result_unrealistic_numeric).

### F7. A coded result that still shows its raw code
- **Check:** see A4. With the dictionary at hand it needs only the record.
- **State:** fixed at the source of the fault.

### F8. A date field whose bytes hold a date while the decoded value is empty
- **Check:** see A1. It needs the raw record, which a migration has and a live feed may not.
- **State:** fixed at the source of the fault.

### F9. One birth row that disagrees with the stored age
- **Wrong:** a request has one birth date, and the stored age does not fit it. One of the two is wrong, and the plugin takes the birth row with no warning.
- **Signal:** exactly one distinct day among the birth rows (`RDOBIDX4.DOBDATE`), bytes 417 + 256 x byte 418 > 0, a collected date at bytes 159 to 164 that reads, and the collected day less that many calendar days is not the birth day.
- **Found by:** count. On 882,043 requests with one birth row and a v1 age, the stored days equal the specimen date minus the birth date on 860,793; with the received or registered date in its place where there is no specimen date, all but 54 are explained.
- **Check:** the signal above. Where there is no collected date, the received in lab date (666 to 669) and then the registered date (126 to 129) in its place, as v1 counted.
- **Count:** 54 of 882,043.
- **State:** open. Nothing is built. Two birth dates are A10.

---

## G. Faults in this plugin's page

Found by people using the page during the real-environment test of 2026-11-18, on the generated v1
sample (320,000 requests).

### G1. A full findings export over 64 MiB fails with no reason
- **Wrong:** "Export all findings" read every held request, then said "The export did not work. Nothing was saved."
- **Signal:** the CSV text the page builds is over CE's 64 MiB limit for one saved file (`plugin-ui-sdk` `DOWNLOAD_MAX_BYTES`). Findings average about 244 bytes per held request, so 319,869 requests come to about 78 MB.
- **Found by:** run.
- **Check:** the UTF-8 byte length of any file the page hands to `files.download` stays under 64 MiB; a test builds parts from rows of known size and asserts each part's length (`ui/src/csv.test.ts`).
- **Fix:** the page saves a big export in parts under 60 MiB, each with the header, spaced to CE's one-file-a-second and two-files-waiting rules (135154a, released in 0.1.1).
- **Count:** 1 of 5 export actions; any source with more than about 260,000 held requests.
- **State:** fixed; the split is proven by tests, not yet by a real 78 MB export on screen.

### G2. The loading spinner draws over the empty-state stripes
- **Wrong:** while the page loads, the hatch that means "empty" shows behind the spinner.
- **Signal:** `LoadingState` was built on `StripedEmpty`.
- **Found by:** run.
- **Check:** a loading state renders no element with the stripe pattern; compare `ui/src/components/ui/spinner.tsx` against CE's own `LoadingState`.
- **Fix:** `LoadingState` copied again from CE, with no stripes (135154a, 0.1.1).
- **Count:** every load of every tab.
- **State:** fixed; not yet looked at on screen.

### G3. The check's "Time zone" field asks for a UTC offset
- **Wrong:** the label says time zone, but the field takes an offset such as +02:00, not a zone name.
- **Signal:** the label key `check.opt.tz` against the help text and the parser, which reads `+HH:MM` or `Z`.
- **Found by:** run.
- **Check:** every option label names what its parser accepts.
- **Fix:** the label reads "UTC offset" in en, fr and pt, and in the guide (135154a, 0.1.1).
- **Count:** one field.
- **State:** fixed.


### G4. A copy or check run cut by an API restart carries on with no word on the page
- **Wrong:** a copy run and a check run each survived API restarts, and the check survived a crash. Both finished. The page kept saying Reading or Checking the whole time, and never said the run had been cut or how it came back.
- **Signal:** CE kept no record of the cut. A run it took back looked the same as a run that never stopped.
- **Found by:** run (parts C and D of the 2026-11-18 test).
- **Check:** start a check, stop the API mid-run, start it again. The run carries on, and the run's page shows an "Interrupted once" badge whose tooltip says it carried on by itself. After three cuts at the same point the run waits for Continue instead of looping.
- **Fix:** in CE, not this plugin: each run's cuts are kept in `job_interruptions`, and the run page shows them (CE branch `design/interrupted-jobs`, design 2026-11-18-interrupted-jobs).
- **Count:** every long run on a server that restarts.
- **State:** CE's part merged to CE main (46cf66f9) and in demo.4: the broker hands each copy and check run its `interruptions`. The demo.4 test of 2026-11-19 found this page still said nothing. The page now shows CE's "Interrupted once" badge, with each cut in its tooltip, on the copy row, in the copy's sheet and beside the check status (demo.4 item 9). Not yet released or seen on screen.

### G5. A saved request's warning and info findings never reach CE
- **Wrong:** the old tool sent every finding of a saved request in its `data_quality` block. Here a warning or an info finding was dropped: only an error, which holds the request, was kept.
- **Signal:** `payload_results.rs` builds the `data_quality` block, and `fhir.rs` `resources()` never reads it.
- **Found by:** the team's question on the 2026-11-18 call, "are the anomaly flags gone?".
- **Check:** decode a clean request whose audit has a finding; its ServiceRequest carries `v1-flags` and `v1-findings`, and the findings in `v1-findings` equal the group's findings (`decode.rs` test `a_saved_request_carries_its_findings_as_flags_and_findings_and_none_without`).
- **Fix:** each saved request with a finding carries the two request attributes before the `v1-check` mark (design 2026-11-18-anomaly-flags in CE, released in 0.1.2).
- **Count:** every saved request with a warning or info finding; all 8 clean test fixtures have one.
- **State:** fixed in code; not yet released or seen in CE's warehouse.
