#!/usr/bin/env python3
"""Compares the toolchain's stages with the Rust stages, request by request, field by field.

    python3 compare.py <dir> [--allowed <file>] [--explain <file>]

Reads <dir>/ts.ndjson and <dir>/rs.ndjson, joined by key, and <dir>/run.json. Each line holds a `stages` object with
one value per stage. Each stage is compared apart and gets its own block of counts. Prints
counts, field paths and value types. Never a value and never a key. Exit code 0 when every
stage of every request is identical or an allowed difference, 1 otherwise. A stage that no Rust line
carries is reported as not produced by the Rust side, and fails the run. A request the toolchain
failed on is in neither file, so run.json must give `failed`, the count of them, and the run fails
when it is above 0 or missing.

--allowed <file> names a JSON list of { fault, stage, paths }, where each path is a compare path
with every [n] written []. A differing field is allowed when its path is listed for the stage and
the rule of that entry's fault, in RULES below, holds for the field's two values. A request whose
differing fields are all allowed counts as allowed. Without the argument nothing is allowed. A file
that is not such a list, or that names a fault with no rule, exits with 2. The context-9-to-13
rule reads <dir>/dict.json, and exits with 2 when that file cannot be read; so does the
runs-per-order rule. The date-with-no-time, no-age-no-birth-date, age-in-days,
birth-date-estimated, birth-date-by-age, taken-date-by-collected and runs-per-order rules read
each request's registration record, birth rows, taken rows and test rows in <dir>/raw.ndjson. The
dates-out-of-order, age-in-days, birth-date-by-age and taken-date-by-collected rules read the
plugin's own request and payload stages of the same request, and taken-date-by-collected its own
check too. The runs-per-order
rule reads every stage of both sides of the same request. The frame-11-clinical-info rule reads
each request's text rows in <dir>/raw.ndjson, and the plugin's own request stage and check of the
same request. The number-not-comment rule reads each request's test rows and text rows in
<dir>/raw.ndjson, the parameters and comments in <dir>/dict.json (it exits with 2 when that file
cannot be read), and every stage of both sides of the same request, the plugin's check among
them. The pairs-latest-runs rule reads, in the two check blocks only, the tool's check, the
tool's line's `check_input.kept` and the plugin's own observations stage. The format-marks rule
reads each request's test rows and text rows in <dir>/raw.ndjson, the parameters and comments in
<dir>/dict.json (it exits with 2 when that file cannot be read), the plugin's own observations
stage, and in the two check blocks what pairs-latest-runs reads. The information-missing-kept rule
reads each request's test rows and text rows in <dir>/raw.ndjson, the parameters and comments in
<dir>/dict.json (it exits with 2 when that file cannot be read), every stage of both sides of the
same request, and in the `check` block what pairs-latest-runs reads there. The pairs-marks-aside
rule reads, in the two check blocks only, what pairs-latest-runs reads, and in `check` also what
information-missing-kept reads there. The panel-among-source-panels rule reads, in the two check
blocks only, each request's registration record in <dir>/raw.ndjson (its test orders), the tool's
check, and what the pairs-marks-aside rule reads, for `passed`. The yen-and-spaces rule reads, in
the two check blocks only, what the panel-among-source-panels rule reads, the tool's line's
`check_input.fields`, and in `check` also the plugin's own request stage and each request's text
rows in <dir>/raw.ndjson (frame 11).

A twin run (dump-twins.mjs) is one where a ts.ndjson line has a `check` stage or
<dir>/rs-check.ndjson exists. It compares two more blocks. `check_alone` compares the tool's
`check` with `check_alone` in rs-check.ndjson, the Rust check run alone on the tool's own inputs
(layer 2). It must be identical for every request, except for the pairing of pairs-latest-runs
and of pairs-marks-aside, the format marks of format-marks, the panel of
panel-among-source-panels and the yen sign and runs of spaces of yen-and-spaces, each worked out
again. `check` compares the tool's `check` with the `check` of rs.ndjson, the whole plugin
(layer 3). Its differences are reported, with a table of verdicts and, for the requests whose
verdict differs, the differing fields by name. Under the requests the tool failed and the plugin
passed, it counts each request field that went from not a match to a match. They do not fail the
run. A request missing on either side does, and so does one with a verdict on one side only, one
on which the probe of any of those five faults fails, or one that passed in the tool and failed
in the plugin. Nothing is forgiven there. Where the tool and the plugin keep the same rows of a
group, none of the three pairing and marks faults can turn a pass into a fail;
panel-among-source-panels moves only a request the tool failed on its panel, so it cannot either;
yen-and-spaces tries again only where the stored text gave no match, and takes only a match, so
it cannot either. Where runs-per-order gives the plugin more kept rows of a group than the tool
had, or a row kept by information-missing-kept (A22) gives it a row the tool lacked, layer 3 can
still fail a request for the pairing, and it fails closed. No real row has the second shape. An
--allowed entry naming either check stage for another fault exits with 2, but one naming `check`
for information-missing-kept, whose probe there fails the run too.

--explain <file> writes one JSON line per request, stage and rule on which a value rule did not
hold, and a summary line last (`Explainer`). In the check blocks the stage is `check_alone` or
`check`; in layer 3 only a rule whose probe failed gets a line, since a difference there fails
nothing. It holds no value, no key and no lab number. The printed output and the exit code are
the same with it and without it. A file that cannot be written exits with 2.
"""
import base64
import collections
import decimal
import json
import math
import os
import re
import struct
import sys

STAGES = ['request', 'observations', 'audit', 'payload', 'fhir']

# The two blocks of a twin run. Only `pairs-latest-runs`, `format-marks`, `pairs-marks-aside`,
# `panel-among-source-panels` and `yen-and-spaces` may be allowed there, and
# `information-missing-kept` in `check`.
CHECK_STAGES = ['check', 'check_alone']


def load(path):
    """Reads one ndjson file. Returns (key -> the line's object, unreadable lines, error entries).

    A line that is not JSON, or not an object with a string key, is unreadable, unless it is an
    object with an `error` field: that is an error entry, as `decode_file` writes for a bad line.
    A missing file is one unreadable line.
    """
    out = {}
    unreadable = errors = 0
    try:
        f = open(path, encoding='utf-8')
    except OSError:
        return out, 1, 0
    with f:
        for line in f:
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
            except ValueError:
                unreadable += 1
                continue
            if isinstance(obj, dict) and 'error' in obj:
                errors += 1
            if isinstance(obj, dict) and isinstance(obj.get('key'), str):
                out[obj['key']] = obj
            elif not (isinstance(obj, dict) and 'error' in obj):
                unreadable += 1
    return out, unreadable, errors


def prefixed_count(path):
    """The `prefixed` count a twin run's run.json gives, else None."""
    try:
        with open(path, encoding='utf-8') as f:
            run = json.load(f)
    except (OSError, ValueError):
        return None
    n = run.get('prefixed') if isinstance(run, dict) else None
    return n if isinstance(n, int) and not isinstance(n, bool) else None


def toolchain_failed(path):
    """The `failed` count run.json gives: a whole number of 0 or more, else None."""
    try:
        with open(path, encoding='utf-8') as f:
            run = json.load(f)
    except (OSError, ValueError):
        return None
    failed = run.get('failed') if isinstance(run, dict) else None
    if isinstance(failed, int) and not isinstance(failed, bool) and failed >= 0:
        return failed
    return None


def run_clock(path):
    """{ now, tz } from run.json: the pinned clock and the site's zone. A value it does not give is
    None. The two date rules read them."""
    try:
        with open(path, encoding='utf-8') as f:
            run = json.load(f)
    except (OSError, ValueError):
        run = None
    run = run if isinstance(run, dict) else {}
    options = run.get('options') if isinstance(run.get('options'), dict) else {}
    text = lambda v: v if isinstance(v, str) else None
    return {'now': text(run.get('now')), 'tz': text(options.get('tz')), 'site': text(options.get('site'))}


def birth_counts(path):
    """key -> how many rows `births` holds for that request. Empty when there is no raw file."""
    out = {}
    try:
        f = open(path, encoding='utf-8')
    except OSError:
        return out
    with f:
        for line in f:
            try:
                obj = json.loads(line)
                out[obj['key']] = len(obj['rows']['births'])
            except (ValueError, KeyError, TypeError):
                continue
    return out


# ---- what the request's own registration record holds ----
#
# The registration record's three long date and time fields: name, the date's offset, the
# time's offset (`src/records.rs`). A long date is day, month, year low byte, year high byte; a
# long time is minute, then hour.
LONG_DATES = [('collected', 159, 163), ('received', 666, 154), ('registered', 126, 132)]


def days_from_civil(y, m, d):
    """Days since 1970-01-01 of a proleptic Gregorian date, month 1 to 12, any whole year."""
    y = y - 1 if m <= 2 else y
    era = y // 400
    yoe = y - era * 400
    doy = (153 * (m - 3 if m > 2 else m + 9) + 2) // 5 + d - 1
    return era * 146097 + yoe * 365 + yoe // 4 - yoe // 100 + doy - 719468


def civil_from_days(z):
    z += 719468
    era = z // 146097
    doe = z - era * 146097
    yoe = (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365
    doy = doe - (365 * yoe + yoe // 4 - yoe // 100)
    mp = (5 * doy + 2) // 153
    d = doy - (153 * mp + 2) // 5 + 1
    m = mp + 3 if mp < 10 else mp - 9
    return (yoe + era * 400 + (1 if m <= 2 else 0), m, d)


def js_build(year, month0, day, hour, minute):
    """JavaScript's `new Date` arithmetic with no zone: every field rolls into the next. Returns
    (year, month0, day, hour, minute)."""
    days = days_from_civil(year + month0 // 12, month0 % 12 + 1, 1) + day - 1
    total = days * 1440 + hour * 60 + minute
    y, m, d = civil_from_days(total // 1440)
    rest = total % 1440
    return (y, m - 1, d, rest // 60, rest % 60)


def long_date_of(record, at):
    """The long date at `at` as (year, month0, day, 0, 0), as `long_date` reads it, else None."""
    b = record[at:at + 4]
    if len(b) != 4 or all(x in (0, 0x20) for x in b):
        return None
    year = b[2] + b[3] * 256
    if 0 <= year <= 99:
        year += 1900
    return js_build(year, b[1] - 1, b[0], 0, 0)


def long_time_of(record, at):
    """(hour, minute) of the two time bytes at `at`, as `long_time` in `src/dates.rs:88-93` reads
    them: minute, then hour. None when both are NUL or space."""
    b = record[at:at + 2]
    if len(b) != 2 or all(x in (0, 0x20) for x in b):
        return None
    return (b[1] % 24, b[0] % 60)


def record_dates(record):
    """The three long dates as the plugin reads them (`long_datetime` in `src/dates.rs`).

    Returns (zero_time, timed, datetimes). `zero_time` is name -> (year, month, day) of each date
    whose two time bytes are NUL: the dates the toolchain drops and the plugin keeps as a date
    only. `timed` is the names of the dates that hold a time both sides read. `datetimes` is name
    -> every date the plugin reads: (year, month, day) for a zero time, (year, month, day, hour,
    minute) for a timed one."""
    zero_time, timed, datetimes = {}, set(), {}
    for name, date_at, time_at in LONG_DATES:
        c = long_date_of(record, date_at)
        if c is None:
            continue
        ymd = (c[0], c[1] + 1, c[2])
        if record[time_at:time_at + 2] == b'\0\0':
            zero_time[name] = ymd
            datetimes[name] = ymd
        elif long_time_of(record, time_at) is not None:
            timed.add(name)
            datetimes[name] = ymd + long_time_of(record, time_at)
    return zero_time, timed, datetimes


# The stored age (`src/records.rs`): whole years at byte 414, whole days at bytes 417 and 418,
# little-endian. Byte 416 is not part of it.
AGE_YEARS_AT, AGE_DAYS_AT = 414, 417


def age_of(record):
    """(years, days) of the stored age, or None when the record is too short to hold byte 418."""
    if len(record) <= AGE_DAYS_AT + 1:
        return None
    return (record[AGE_YEARS_AT], record[AGE_DAYS_AT] + 256 * record[AGE_DAYS_AT + 1])


def dob_from_age(collected, age):
    """`dob_or_age` in `src/records.rs`: the date of birth the stored age gives from the collected
    date, (year, month, day). Days above 0 are the whole age: the collected day minus that many
    calendar days. Days 0 and years above 0: the collected date minus that many calendar years.
    No time of day is used. None when there is no age (`age` None, or both 0)."""
    if age is None or age == (0, 0):
        return None
    years, days = age
    y, m0, d = collected[0], collected[1] - 1, collected[2]
    c = js_build(y, m0, d - days, 0, 0) if days > 0 else js_build(y - years, m0, d, 0, 0)
    return (c[0], c[1] + 1, c[2])


BIRTH_DAY = re.compile(r'(\d{4})-(\d{2})-(\d{2})', re.ASCII)


def birth_days(rows):
    """The distinct days the birth rows give, (year, month, day), earliest first by number: each
    row whose `DOBDATE` text starts with YYYY-MM-DD, month 1 to 12 and day 1 to 31 (`birth_day` in
    `src/request.rs`). A row without such a date is skipped. The one reading of the birth rows."""
    births = rows.get('births') if isinstance(rows, dict) else None
    out = set()
    for row in births if isinstance(births, list) else []:
        text = row.get('DOBDATE') if isinstance(row, dict) else None
        m = BIRTH_DAY.match(text) if isinstance(text, str) else None
        if m is not None and 1 <= int(m[2]) <= 12 and 1 <= int(m[3]) <= 31:
            out.add((int(m[1]), int(m[2]), int(m[3])))
    return sorted(out)


def birth_row_skipped(rows):
    """True when a birth row gives no day: `birth_days` skips it. The tool may have read such a row
    first."""
    births = rows.get('births') if isinstance(rows, dict) else None
    return isinstance(births, list) and len(births) > sum(1 for row in births if birth_days({'births': [row]}))


def stored_days(record):
    """`stored_age_days` in `src/records.rs`: the days at 417 and 418, or None when they are 0 or the
    record is too short to hold them. None when there is no record."""
    age = age_of(record) if record is not None else None
    return age[1] if age is not None and age[1] > 0 else None


def confirmed_birth(days, record):
    """The first of `days` that is the collected day less the stored days (`born_by_age_days` in
    `src/records.rs`, worked out by `dob_from_age`), else None. None when there are no stored days
    or no collected date the plugin reads, or no record."""
    n = stored_days(record)
    collected = record_dates(record)[2].get('collected') if n is not None else None
    born = dob_from_age(collected[:3], (0, n)) if collected is not None else None
    return next((d for d in days if d == born), None)


def birth_date(rows, record):
    """The date the plugin takes from the birth rows, (year, month, day), or None when they give
    none and the date of birth comes from the stored age (`choose_birth_day` in `src/request.rs`).
    Every rule that asks which date the birth rows give calls this one function. One distinct day
    is taken. Of two or more, the one the stored age confirms (`confirmed_birth`), else the
    earliest. With no record, nothing confirms a date."""
    days = birth_days(rows)
    if len(days) < 2:
        return days[0] if days else None
    return confirmed_birth(days, record) or days[0]


def births_noted(rows, record):
    """(the distinct birth days, the stored days or None) when the birth rows give two or more days
    and the stored age confirms none of them: what the plugin's `birth_dates_disagree` finding
    holds. Else None."""
    days = birth_days(rows)
    if len(days) < 2 or confirmed_birth(days, record) is not None:
        return None
    return (days, stored_days(record))


def own_taken(record):
    """True when the registration holds its own taken date: `short_datetime` in `src/dates.rs`
    reads one from bytes 615 to 618. Four bytes that trim to nothing, with NUL read as space, or a
    time half or date half of NUL and space only, are none."""
    b = record[615:619]
    if len(b) != 4:
        return False
    text = b.decode('latin-1')
    if not js_trimmed(text) or not js_trimmed(text.replace('\0', ' ')):
        return False
    return not (all(x in (0, 0x20) for x in b[:2]) or all(x in (0, 0x20) for x in b[2:]))


YEAR_DIGITS = re.compile(r'\+?[0-9]+')


def taken_day(text):
    """`taken_day` in `src/request.rs` (`Core.DateOnlyIso`): (year, month, day, text) of a taken
    row's `TAKENDATE`, the text being `YYYY-MM-DD` with the year not padded, or None. The year is
    every character before the first `-`, read as a whole number; the month two digits; the day the
    first two characters after the second `-`."""
    parts = text.split('-', 2) if isinstance(text, str) else []
    if len(parts) != 3 or not YEAR_DIGITS.fullmatch(parts[0]) or int(parts[0]) > 2**63 - 1:
        return None
    month, day = parts[1], parts[2][:2]
    if len(month) != 2 or len(day) != 2 or not all(c in '0123456789' for c in month + day):
        return None
    year = int(parts[0])
    return (year, int(month), int(day), f'{year}-{month}-{day}')


def taken_days(rows, record):
    """The distinct days the taken rows give, (year, month, day) -> the text the request stage
    holds for it, where the registration has no taken date of its own. Empty where it has one. A
    row with no such day is skipped. The one reading of the taken rows."""
    if own_taken(record):
        return {}
    taken = rows.get('taken') if isinstance(rows, dict) else None
    days = {}
    for row in taken if isinstance(taken, list) else []:
        d = taken_day(row.get('TAKENDATE')) if isinstance(row, dict) else None
        if d is not None:
            days[d[:3]] = d[3]
    return days


def taken_from_index(days, record):
    """The taken date the plugin takes from the taken rows' `days` (`taken_days`), as the request
    stage holds it, or None when there is none (`choose_taken_day` in `src/request.rs`): the first
    day, earliest first by number, that is the collected day, else the earliest."""
    if not days:
        return None
    collected = record_dates(record)[2].get('collected')
    on_day = next((d for d in sorted(days) if collected is not None and d == collected[:3]), None)
    return days[on_day if on_day is not None else min(days)]


# JavaScript's `trim` set, every character `js_trim` in `src/text.rs` strips.
JS_SPACE = '\t\n\v\f\r                  　﻿'


def js_trim(text):
    return text.strip(JS_SPACE)


def sql_key(text):
    """`sql_key` in `src/sqlcmp.rs:5-7`: trailing spaces dropped, upper-cased, as SQL Server
    compares two keys."""
    return text.rstrip(' ').upper()


def registration_orders(record):
    """The registration's test orders, as `registration` in `src/records.rs` reads them and
    `obr_sets` in `src/payload.rs` counts them: 20 slots of 7 bytes from byte 187, the code the
    first 5 characters, Latin-1, NUL read as space, trimmed. A blank slot is no order. Repeats are
    kept, in slot order."""
    out = []
    for slot in range(20):
        start = 187 + slot * 7
        code = js_trim(record[start:start + 7][:5].decode('latin-1').replace('\0', ' '))
        if code:
            out.append(code)
    return out


def run_keys_of(rows):
    """Every run of the request as (test code, index), as `run_keys` in `src/payload.rs` reads the
    `tests` rows: `TESTCODE` trimmed (a number as its text), `TESTINDEX` as a number, else 0. A run
    with no result is in it too."""
    tests = rows.get('tests') if isinstance(rows, dict) else None
    out = []
    for row in tests if isinstance(tests, list) else []:
        if not isinstance(row, dict):
            continue
        code, index = row.get('TESTCODE'), row.get('TESTINDEX')
        number = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
        code = code if isinstance(code, str) else str(code) if number(code) else ''
        out.append((js_trim(code), float(index) if number(index) else 0.0))
    return out


def base_index(index):
    """`base_index` in `src/payload.rs`: an index above 100 less 100. So 100 stays 100 and 200 is
    100 (catalogue A14)."""
    return index - 100 if index > 100 else index


def code_bases(runs):
    """`code_bases` in `src/payload.rs`: test code -> its distinct order numbers, ascending."""
    out = {}
    for code, index in runs:
        bases = out.setdefault(code, [])
        b = base_index(index)
        if b not in bases:
            bases.append(b)
    return {code: sorted(bases) for code, bases in out.items()}


# One part of a code-shaped text: one ASCII letter of either case, two digits, then nothing or a
# point and one or two digits.
ICD10_PART = re.compile(r'[A-Za-z][0-9]{2}(?:\.[0-9]{1,2})?', re.ASCII)


def is_icd10_shaped(text):
    """`is_icd10_shaped` in `src/text.rs`: at least one part, and every part is shaped like an
    ICD-10 code. Parts are split on commas, semicolons, slashes and spaces; an empty part is
    skipped."""
    parts = [p for p in re.split(r'[,;/ ]', text) if p]
    return bool(parts) and all(ICD10_PART.fullmatch(p) for p in parts)


def lenient_base64(text):
    """`base64_decode` in `src/text.rs`: characters outside the alphabet, `=` among them, are
    skipped, and bits left over at the end are dropped."""
    clean = re.sub(r'[^A-Za-z0-9+/]', '', text, flags=re.ASCII)
    clean = clean[:len(clean) - len(clean) % 4] if len(clean) % 4 == 1 else clean
    return base64.b64decode(clean + '=' * (-len(clean) % 4))


def frame_text(row):
    """The text of a text row as `registration_texts` in `src/request.rs` holds it: the row's
    `TXT1DATA_STATUS` bytes as Latin-1, NUL read as space (`text_value` in `src/records.rs`), from
    character 16 on, trimmed as JavaScript trims. A missing or non-text column is no bytes."""
    data = row.get('TXT1DATA_STATUS')
    text = lenient_base64(data).decode('latin-1').replace('\0', ' ') if isinstance(data, str) else ''
    return js_trim(text[16:])


def registration_frames(rows):
    """(frame 11 text, frame 12 text) of the request's text rows, each None when no row gives it.
    A row gives a frame when its `TESTCODE` is the text `.....` and its `FRAMEREF` the number 11 or
    12. A later row for a frame wins, as in `registration_texts` in `src/request.rs`."""
    texts = rows.get('texts') if isinstance(rows, dict) else None
    out = {11: None, 12: None}
    for row in texts if isinstance(texts, list) else []:
        if not isinstance(row, dict) or row.get('TESTCODE') != '.....':
            continue
        frame = row.get('FRAMEREF')
        if isinstance(frame, (int, float)) and not isinstance(frame, bool) and frame in out:
            out[int(frame)] = frame_text(row)
    return out[11], out[12]


class Facts:
    """What the request's own registration record, birth rows and taken rows hold. `zero_time`,
    `timed` and `datetimes` are as `record_dates` gives them. `age` is as `age_of` gives it. `birth`
    is the date `birth_date` gives, or None. `birth_count` is how many distinct days the birth rows
    give, `birth_skipped` whether a birth row gives none (`birth_row_skipped`), and `noted` what
    `births_noted` gives. `taken_count` is how many distinct days the taken rows give
    (`taken_days`) and `taken` the date `taken_from_index` takes from them. `frames` is what
    `registration_frames` gives, the texts of frames 11 and 12. `numbers` is what `number_rows`
    gives, the test runs with their slots and the text rows of the tests."""

    def __init__(self, zero_time=None, age=(1, 0), dated=True, readable=False, timed=None, datetimes=None, birth=None,
                 birth_count=0, noted=None, taken_count=0, taken=None, orders=None, runs=None, iterations=None, birth_skipped=False, frames=None,
                 numbers=None):
        self.birth = birth
        self.frames = frames
        self.numbers = numbers
        self.birth_skipped = birth_skipped
        # The registration's test orders (`registration_orders`) and every run's test code and
        # index (`run_keys_of`), for `runs-per-order`. `cache` keeps that rule's recompute.
        self.orders, self.runs = list(orders or ()), list(runs or ())
        # Every run with its datestamp and header (`run_iterations`), for the same rule.
        self.iterations = list(iterations or ())
        self.cache = {}
        self.birth_count, self.noted = birth_count, noted
        self.taken_count, self.taken = taken_count, taken
        self.zero_time = zero_time or {}
        self.age, self.dated_birth, self.readable = age, dated, readable
        self.timed = set(timed or ())
        if datetimes is None:
            datetimes = dict(self.zero_time)
        self.datetimes = datetimes

    @property
    def collected_date(self):
        """(year, month, day) of the collected date when it holds a time, else None. It is the
        date of birth the toolchain takes when no age is stored."""
        if not self.readable or 'collected' not in self.timed:
            return None
        return self.datetimes['collected'][:3]

    @property
    def no_age(self):
        """The record holds no stored age the plugin reads (`age_of` gives none, or 0 and 0), and
        no birth row gives a date."""
        return self.readable and self.age in (None, (0, 0)) and not self.dated_birth

    @property
    def gained_dob(self):
        """The date of birth the plugin now works out from a zero-time collected date, else None."""
        c = self.zero_time.get('collected')
        if not self.readable or c is None or self.dated_birth:
            return None
        return dob_from_age(c, self.age)

    @property
    def age_dob(self):
        """The gate of `age-in-days`: the record holds days above 0 and a collected date the plugin
        reads (with or without a time), and the birth rows give no date (`birth_date`). Then the
        date of birth is the collected day minus the days, (year, month, day). Else None."""
        if not self.readable or self.birth is not None or self.age is None or self.age[1] <= 0:
            return None
        collected = self.datetimes.get('collected')
        return None if collected is None else dob_from_age(collected[:3], self.age)

    @property
    def estimated_dob(self):
        """The gate of `birth-date-estimated`: the birth rows give no date (`birth_date`) and the
        stored age gives one from a collected date the plugin reads (`dob_from_age`), days or years
        alone, with or without a time. Then the plugin's date of birth was worked out from the age,
        (year, month, day). Else None. Unlike `age_dob`, an age of years with no days is in it."""
        if not self.readable or self.birth is not None:
            return None
        collected = self.datetimes.get('collected')
        return None if collected is None else dob_from_age(collected[:3], self.age)

    @property
    def row_dob(self):
        """The date of birth the plugin takes from the birth rows (`birth_date`), (year, month,
        day), on every request whose rows give one, one distinct day or more. Else None. The gate
        of `births_dob_wrong`, and of what `birth-index-date` allows."""
        return self.birth if self.readable else None

    @property
    def births_dob(self):
        """The gate of the rule `birth-date-by-age`: the birth rows give two or more distinct days,
        or one day beside a row that gives none (the plugin skips that row; the tool may have read
        it first). Then the date of birth the plugin takes from them (`birth_date`), (year, month,
        day). Else None."""
        moved = self.birth_count >= 2 or (self.birth_count == 1 and self.birth_skipped)
        return self.birth if self.readable and moved else None

    @property
    def index_taken(self):
        """The gate of `taken-date-by-collected`: the registration has no taken date of its own and
        the taken rows give two or more distinct days. Then the taken date the plugin takes from
        them (`taken_from_index`), as the request stage holds it. Else None."""
        return self.taken if self.readable and self.taken_count >= 2 else None

    @property
    def runs_gate(self):
        """The gate of `runs-per-order`: a test code whose runs hold two or more order numbers
        (`code_bases`) and that the registration orders at least once."""
        if not self.readable:
            return False
        return any(len(bases) >= 2 and code in self.orders for code, bases in code_bases(self.runs).items())

    @property
    def clinical_frames(self):
        """The gate of `frame-11-clinical-info`: the request has a frame 11 row whose text is not
        blank and not code-shaped (`is_icd10_shaped`): a clinical text. Then (frame 11 text, frame
        12 text or None). Else None. A blank or code-shaped frame 11 moves nothing."""
        if not self.readable or self.frames is None or not self.frames[0] or is_icd10_shaped(self.frames[0]):
            return None
        return self.frames


# A request with no readable record: neither gate holds.
NO_FACTS = Facts()


def registration_facts(path):
    """key -> Facts of the request's first registration row in <dir>/raw.ndjson. A request with
    no readable record is left out. Empty when there is no raw file."""
    out = {}
    try:
        f = open(path, encoding='utf-8')
    except OSError:
        return out
    with f:
        for line in f:
            try:
                obj = json.loads(line)
                rows = obj['rows']
                record = base64.b64decode(rows['registration'][0]['REGDAT4_STATUS'])
                zero_time, timed, datetimes = record_dates(record)
                birth, taken = birth_date(rows, record), taken_days(rows, record)
                out[obj['key']] = Facts(
                    zero_time, age_of(record), birth is not None, True, timed, datetimes, birth,
                    len(birth_days(rows)), births_noted(rows, record), len(taken), taken_from_index(taken, record),
                    registration_orders(record), run_keys_of(rows), run_iterations(rows), birth_row_skipped(rows),
                    registration_frames(rows), number_rows(rows),
                )
            except (ValueError, KeyError, TypeError, IndexError):
                continue
    return out


def flatten(value, path, out):
    """Every leaf as path -> value. A list gets a [#len] leaf and an empty object a {#len} leaf, so
    an empty list or object counts and cannot pass for a missing field."""
    if isinstance(value, dict):
        if not value:
            out[path + '{#len}'] = 0
        for k, v in value.items():
            flatten(v, path + '.' + k, out)
    elif isinstance(value, list):
        out[path + '[#len]'] = len(value)
        for i, v in enumerate(value):
            flatten(v, f'{path}[{i}]', out)
    else:
        out[path] = value
    return out


def kind(value):
    if value is None:
        return 'null'
    if isinstance(value, bool):
        return 'bool'
    if isinstance(value, (int, float)):
        return 'number'
    if isinstance(value, str):
        return 'string'
    return type(value).__name__


def same(a, b):
    """Numbers as numbers (40 equals 40.0), a bool only equals a bool."""
    if kind(a) != kind(b):
        return False
    return a == b


def generic(path):
    return re.sub(r'\[\d+\]', '[]', path)


# ---- the value rule of each fault ----
#
# A rule gets one differing field and says whether its two values are the change the fault's fix
# makes. `f.a` is the tool's value and `f.b` the plugin's, MISSING when that side has no such
# field. `f.path` is the field's path, `f.generic` the same with every [n] written [], `f.births`
# the request's count of `births` rows, `f.tool` and `f.plugin` the two sides' flat fields.
# `f.facts` is what the request's own registration record and birth rows hold
# (`registration_facts`); with no readable record, neither date gate holds.

MISSING = object()


def name_of(generic_path):
    """The last key of a path: `.patient.date_of_birth` gives `date_of_birth`."""
    return generic_path.rsplit('.', 1)[-1]


def strip_exponent_zeros(text):
    """What the tool did to a number: the zeros that end an exponent are gone. e+30 gives e+3."""
    return re.sub(r'(e[+-]\d*?)0+(?=\D|$)', r'\1', text)


def exponent_zeros(f):
    return isinstance(f.a, str) and isinstance(f.b, str) and strip_exponent_zeros(f.b) == f.a


# The tool's long date text, as V8 prints a Date: `Sun May 06 1990 00:00:00 GMT+0000 (...)`.
MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
LONG_DATE = re.compile(
    r'[A-Z][a-z]{2} (' + '|'.join(MONTHS) + r') (\d{2}) (\d{4,}) \d{2}:\d{2}:\d{2} GMT[+-]\d{4}(?: \([^)]*\))?'
)
ISO_DATE = re.compile(r'(\d{4,})-(\d{2})-(\d{2})T[^Z]*Z')


def long_dates_as_mdy(text):
    """Every long date text rewritten as MM/DD/YYYY."""
    return LONG_DATE.sub(lambda m: f'{MONTHS.index(m[1]) + 1:02d}/{m[2]}/{m[3]}', text)


# Values the plugin now works out from a birth row, where the tool had none.
BIRTH_DERIVED = {'date_of_birth', 'birthDate', 'age_years_at_received', 'patient_age_days'}
BIRTH_AGES = {'age_years_at_received', 'patient_age_days'}


def birth_index_date(f):
    """The tool wrote a birth row's date as its ISO or long text; the plugin writes it as each path
    writes a date. Gated on the request's own birth rows (`Facts.row_dob`), and every plugin value
    it allows is the one worked out again from them: `.DobAge` is the tool's calendar date and the
    rows' date (`birth_row_text`); a finding's `dob_raw` or message is the tool's text with each long
    date as MM/DD/YYYY, and `dob_raw` is the rows' date; where the tool had none, the date of birth
    is the rows' date and an age is `age_holds` with the stage's date of birth the rows'. The raw
    text goes, as the rows' date needs none. The probe `births_dob_wrong` holds every one of these
    paths on the request, and the findings to `own_finding`."""
    born = f.facts.row_dob
    if born is None:
        return False
    name = name_of(f.generic)
    if name == 'DobAge':
        m = ISO_DATE.fullmatch(f.a) if isinstance(f.a, str) else None
        return m is not None and f.b == f'{m[2]}/{m[3]}/{m[1]}' and f.b == birth_row_text('request', '.DobAge', born)
    if name in ('message', 'dob_raw'):
        if name == 'dob_raw' and f.b != birth_row_text('request', '.DobAge', born):
            return False
        return isinstance(f.a, str) and isinstance(f.b, str) and long_dates_as_mdy(f.a) == f.b
    if name in BIRTH_AGES:
        return absent(f.a) and age_holds(f) and age_stage_dob_holds(f, born, birth_row_text)
    if name in BIRTH_DERIVED:
        return absent(f.a) and age_dob_text_holds(f.stage, f.generic, f.b, born, birth_row_text)
    if name == 'dob_or_age_raw':
        return f.b is MISSING
    return False


# ---- the two date fixes ----

# Each date field the zero-time fix moves: (stage, generic path) -> the record fields that can
# reach it, and whether the tool may hold another text there (a fallback the field now replaces).
DATE_PATHS = {
    ('request', '.CollectedDateTime'): (('collected',), False),
    ('request', '.ReceivedInLabDateTime'): (('received',), False),
    ('request', '.RegisteredDateTime'): (('registered',), False),
    ('audit', '.anomalies[].details.collected_at_raw'): (('collected',), False),
    ('audit', '.anomalies[].details.received_at_raw'): (('received',), False),
    ('payload', '.data_quality.anomalies[].details.collected_at_raw'): (('collected',), False),
    ('payload', '.data_quality.anomalies[].details.received_at_raw'): (('received',), False),
    ('payload', '.lab_requests[].collected_datetime'): (('collected',), False),
    ('payload', '.lab_requests[].received_at'): (('received', 'registered'), True),
    ('payload', '.lab_requests[].registered_at'): (('registered',), False),
    ('fhir', '.resources[].collection.collectedDateTime'): (('collected',), False),
    ('fhir', '.resources[].receivedTime'): (('received', 'registered'), True),
    ('fhir', '.resources[].authoredOn'): (('registered',), False),
    ('fhir', '.resources[].effectiveDateTime'): (('collected',), True),
    ('fhir', '.resources[].authored'): (('received', 'registered', 'collected'), True),
}

# The date of birth, per stage: a date text (`.DobAge`, `date_of_birth`, `birthDate`), or the raw
# text the payload keeps when the date does not parse (`dob_or_age_raw`).
DOB_PATHS = {
    ('request', '.DobAge'),
    ('payload', '.patient.date_of_birth'),
    ('payload', '.patient.patient_data.dob_or_age_raw'),
    ('fhir', '.resources[].birthDate'),
}
# Ages worked out from the date of birth and a reference date.
AGE_PATHS = {('payload', '.patient.patient_data.age_years_at_received'), ('payload', '.isolates[].patient_age_days')}
EMPTY_PATIENT_DATA = ('payload', '.patient.patient_data{#len}')

# Where each stage keeps its own collected date, for `no-age-no-birth-date`.
COLLECTED_AT = {
    'request': re.compile(r'\.CollectedDateTime'),
    'payload': re.compile(r'\.lab_requests\[\d+\]\.collected_datetime'),
    'fhir': re.compile(r'\.resources\[\d+\]\.collection\.collectedDateTime'),
}

YMD = re.compile(r'\s*(?:(\d{2})/(\d{2})/(\d+)|(\d{4,})-(\d{2})-(\d{2}))')


def mdy(date):
    """`mmddyyyy` in `src/dates.rs`: MM/DD/YYYY, the year with no padding."""
    y, m, d = date
    return f'{m:02d}/{d:02d}/{y}'


def stage_text(stage, generic_path, dt, tz):
    """The text a stage writes for a date with no time, (year, month, day), or a date and time,
    (year, month, day, hour, minute), or None where that stage has no value. The request stage and
    a finding's details hold `mmddyyyy` or `mmddyyyy_hhmm` (`datetime_value` in
    `src/records.rs`). The payload holds `disa_to_iso` of it (`src/payload.rs:421`), which turns
    only a four-digit year into ISO, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS`, and passes any other
    text through. FHIR holds `fhir_datetime` of the payload's text (`src/text.rs:172`): a date
    with no time as it is, with no zone, and a date and time with the site's `tz` put after it,
    for a year of four digits."""
    y, m, d = dt[:3]
    timed = len(dt) == 5
    raw = f'{mdy((y, m, d))} {dt[3]:02d}:{dt[4]:02d}' if timed else mdy((y, m, d))
    if stage == 'request' or '.anomalies[' in generic_path:
        return raw
    iso = None
    if 1000 <= y <= 9999:
        iso = f'{y}-{m:02d}-{d:02d}T{dt[3]:02d}:{dt[4]:02d}:00' if timed else f'{y}-{m:02d}-{d:02d}'
    if stage == 'payload':
        return iso or raw
    if iso is None or not timed:
        return iso
    return iso + tz if isinstance(tz, str) else None


def calendar_date(value):
    """(year, month, day) a text starts with, in either form, else None."""
    m = YMD.match(value) if isinstance(value, str) else None
    if m is None:
        return None
    return (int(m[3]), int(m[1]), int(m[2])) if m[1] else (int(m[4]), int(m[5]), int(m[6]))


def absent(v):
    return v is None or v is MISSING


def date_value_holds(stage, generic_path, a, b, facts, tz):
    """`date_field_holds` for two values `a` (the tool's) and `b` (the plugin's) of one path."""
    entry = DATE_PATHS.get((stage, generic_path))
    if entry is None:
        return False
    sources, fallback = entry
    # The plugin takes the first field of the chain that holds a date. A timed date reads the same
    # on both sides, so no difference is due; past a zero-time date the chain never goes.
    first = next((name for name in sources if name in facts.datetimes), None)
    if first is None or first in facts.timed or first not in facts.zero_time:
        return False
    want = stage_text(stage, generic_path, facts.zero_time[first], tz)
    if want is None or b != want:
        return False
    return absent(a) or (fallback and isinstance(a, str))


def date_field_holds(f):
    """A date field of DATE_PATHS whose chain of record fields, in order, first reaches a date
    with a zero time, and whose plugin value is that date with no time in the stage's own text.
    The tool had none, or, where the field replaces a fallback, another text."""
    return date_value_holds(f.stage, f.generic, f.a, f.b, f.facts, f.tz)


def dob_paths_in(f):
    """The paths of this stage's flat fields that hold the date of birth."""
    return [p for p in set(f.tool) | set(f.plugin) if (f.stage, generic(p)) in DOB_PATHS]


def dob_text(stage, generic_path, date):
    """The text each date-of-birth path holds for a date of birth worked out from the age, or None
    where the path holds none. `.DobAge` is `mmddyyyy`. The payload's `date_of_birth` is
    `dob_to_iso` of it (`src/payload.rs:453`), only for ten characters; otherwise the text goes
    to `dob_or_age_raw`. FHIR's `birthDate` is `fhir_datetime` of `date_of_birth`, which keeps a
    date with a year of 1000 or more."""
    raw = mdy(date)
    iso = f'{date[0]}-{date[1]:02d}-{date[2]:02d}' if len(raw) == 10 else None
    name = name_of(generic_path)
    if stage == 'request':
        return raw
    if name == 'dob_or_age_raw':
        return raw if iso is None else None
    if name == 'birthDate':
        return iso if iso is not None and date[0] >= 1000 else None
    return iso


def gained_dob_holds(f):
    """A date of birth the tool had not and the plugin works out from the age: the record's
    collected date has a zero time, no birth row holds a date, the age is not all 0, and the
    plugin's whole text is the collected date minus that age, as that path writes it."""
    want = f.facts.gained_dob
    return want is not None and absent(f.a) and isinstance(f.b, str) and f.b == dob_text(f.stage, f.generic, want)


def stage_dob_gained(f):
    """The stage's date of birth differs, and every differing one passes `gained_dob_holds`."""
    moved = [p for p in dob_paths_in(f) if not same(f.tool.get(p, MISSING), f.plugin.get(p, MISSING))]
    return bool(moved) and all(gained_dob_holds(f.at(p)) for p in moved)


def stage_date_moved(f):
    """Some date field of this stage differs and passes `date_field_holds`."""
    for p in set(f.tool) | set(f.plugin):
        if (f.stage, generic(p)) in DATE_PATHS and not same(f.tool.get(p, MISSING), f.plugin.get(p, MISSING)):
            if date_field_holds(f.at(p)):
                return True
    return False


DAY_MS = 86_400_000
ISO_TEXT = re.compile(r'(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?')
MDY_TEXT = re.compile(r'(\d{1,2})/(\d{1,2})/(\d{1,6})(?: +(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?')


def date_ms(text):
    """Milliseconds since 1970 of a text, as `date_parse` in `src/dates.rs` reads the two forms the
    plugin writes: ISO with no zone, and V8's month/day/year. With `TZ=UTC` both are UTC. A day
    past the month's end rolls into the next month, as in JavaScript. None when it does not read."""
    if not isinstance(text, str):
        return None
    m = ISO_TEXT.fullmatch(text)
    if m:
        y, mo, d = int(m[1]), int(m[2]), int(m[3])
    else:
        m = MDY_TEXT.fullmatch(text)
        if m is None:
            return None
        mo, d, y = int(m[1]), int(m[2]), int(m[3])
        y = 2000 + y if y <= 49 else 1900 + y if y <= 99 else y
    h, mi, sec = (int(m[i]) if m[i] else 0 for i in (4, 5, 6))
    if not (1 <= mo <= 12 and 1 <= d <= 31) or h > 24 or mi > 59 or sec > 59 or (h == 24 and (mi, sec) != (0, 0)):
        return None
    return ((days_from_civil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + sec * 1000


def age_years_between(birth, ref):
    """`age_years_between` in `src/payload.rs:464-473`: calendar years, None when negative."""
    b, r = date_ms(birth), date_ms(ref)
    if b is None or r is None:
        return None
    (by, bm, bd), (ry, rm, rd) = civil_from_days(b // DAY_MS), civil_from_days(r // DAY_MS)
    years = ry - by
    if rm - bm < 0 or (rm == bm and rd < bd):
        years -= 1
    return years if years >= 0 else None


def age_days_between(birth, ref):
    """`age_days_between` in `src/payload.rs:476-480`: whole days, None when negative."""
    b, r = date_ms(birth), date_ms(ref)
    if b is None or r is None or r < b:
        return None
    return (r - b) // DAY_MS


def age_reference(f, with_record):
    """The plugin's reference date for an age: the first text among the first lab request's
    `received_at`, `collected_datetime` and `taken_datetime` (`src/payload_results.rs:192`).
    With `with_record`, as for the patient (`src/payload.rs:694-698`), a payload with no lab
    request falls back to the record's received in lab date, then its registered date."""
    for key in ('received_at', 'collected_datetime', 'taken_datetime'):
        v = f.plugin.get(f'.lab_requests[0].{key}')
        if isinstance(v, str):
            return v
    if with_record and kind(f.plugin.get('.lab_requests[#len]', 0)) == 'number' and f.plugin.get('.lab_requests[#len]', 0) == 0:
        for name in ('received', 'registered'):
            if name in f.facts.datetimes:
                return stage_text('payload', '', f.facts.datetimes[name], None)
    return None


def age_holds(f):
    """An age is what the plugin's own date of birth and reference date give. A date that does not
    read fails it. With either date missing, or a birth after the reference, there is no age."""
    dob = f.plugin.get('.patient.date_of_birth')
    is_years = name_of(f.generic) == 'age_years_at_received'
    ref = age_reference(f, is_years)
    if not isinstance(dob, str) or ref is None:
        return absent(f.b)
    if date_ms(dob) is None or date_ms(ref) is None:
        return False
    want = age_years_between(dob, ref) if is_years else age_days_between(dob, ref)
    return absent(f.b) if want is None else same(f.b, want)


def tool_collected_date(f):
    """The calendar date of the tool's own collected date in this stage, else None."""
    pattern = COLLECTED_AT.get(f.stage)
    if pattern is None:
        return None
    for p, v in f.tool.items():
        if pattern.fullmatch(p) and calendar_date(v) is not None:
            return calendar_date(v)
    return None


def lost_dob_holds(f):
    """A date of birth the tool took from its own collected date, which the plugin has not."""
    date = calendar_date(f.a)
    return absent(f.b) and date is not None and date == tool_collected_date(f)


def stage_dob_lost(f):
    moved = [p for p in dob_paths_in(f) if not same(f.tool.get(p, MISSING), f.plugin.get(p, MISSING))]
    return bool(moved) and all(lost_dob_holds(f.at(p)) for p in moved)


# The findings that read the date of birth: the two classes `patient` in `src/audit.rs` writes
# from it. `sex_code_invalid` comes after them in the same rule, so it can move up a place.
DOB_FINDINGS = {'dob_future_dated', 'dob_after_specimen_date'}
FINDING_LISTS = {'audit': '.anomalies', 'payload': '.data_quality.anomalies'}
SEVERITY_PATHS = {'audit': '.max_severity', 'payload': '.data_quality.max_severity'}
SEVERITY_ORDER = ['info', 'warn', 'error']


def findings(flat, base):
    """The items of the list at `base` in a stage's flat fields, in order, each as {rest of the
    path: value}."""
    n = flat.get(base + '[#len]', 0)
    out = [{} for _ in range(n)] if kind(n) == 'number' else []
    for p, v in flat.items():
        m = re.match(re.escape(base) + r'\[(\d+)\](.*)', p)
        if m and int(m[1]) < len(out):
            out[int(m[1])][m[2]] = v
    return out


def worst(items):
    found = [x.get('.severity') for x in items if x.get('.severity') in SEVERITY_ORDER]
    return max(found, key=SEVERITY_ORDER.index) if found else None


WHOLE_MDY = re.compile(r'\d{2}/\d{2}/\d+')


def same_finding(x, y, f, base):
    """Two findings of one class are equal, apart from a detail of DATE_PATHS whose two values pass
    `date_value_holds`."""
    for k in set(x) | set(y):
        a, b = x.get(k, MISSING), y.get(k, MISSING)
        if same(a, b):
            continue
        if not date_value_holds(f.stage, base + '[]' + k, a, b, f.facts, f.tz):
            return False
    return True


STRICT_DATE = re.compile(r'(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?', re.ASCII)
NOW_TEXT = re.compile(r'(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z')


def js_trimmed(text):
    return text.strip(' \t\n\r\v\f\u00a0\u2028\u2029\ufeff')


def null_if_empty(value):
    """`null_if_empty` in `src/audit.rs`: the trimmed text, or None when it is none or empty. A
    value that is not text counts as no value."""
    if not isinstance(value, str):
        return None
    t = js_trimmed(value)
    return t or None


def parse_disa_date(raw):
    """`parse_disa_date` in `src/audit.rs`: trim; the four-digit `MM/DD/YYYY [HH:MM[:SS]]` pattern
    first, read as UTC with JavaScript's rollover (month 13 is next January, day 0 the month
    before) and years 0 to 99 as 1900 to 1999; else `date_ms`. None when it does not read."""
    if raw is None:
        return None
    t = js_trimmed(raw)
    if not t:
        return None
    if len(t) >= 10 and t[2] == '/':
        m = STRICT_DATE.fullmatch(t)
        if m:
            mm, dd, yyyy = int(m[1]), int(m[2]), int(m[3])
            h, mi, sec = (int(m[i]) if m[i] else 0 for i in (4, 5, 6))
            year = 1900 + yyyy if yyyy <= 99 else yyyy
            month0 = mm - 1
            year, month = year + month0 // 12, month0 % 12 + 1
            return (((days_from_civil(year, month, 1) + dd - 1) * 24 + h) * 60 + mi) * 60_000 + sec * 1000
    return date_ms(t)


def clock_ms(now):
    """The run's `now` (`YYYY-MM-DDTHH:MM:SS.mmmZ`) in milliseconds since 1970, or None."""
    m = NOW_TEXT.fullmatch(now) if isinstance(now, str) else None
    if m is None:
        return None
    ms = int((m[7] or '0').ljust(3, '0'))
    return (((days_from_civil(int(m[1]), int(m[2]), int(m[3])) * 24 + int(m[4])) * 60 + int(m[5])) * 60 + int(m[6])) * 1000 + ms


def own_finding(cls, f):
    """The finding of class `cls` that `patient` in `src/audit.rs:437-465` gives for the plugin's own
    request stage (`DobAge`, `TakenDateTime`, `CollectedDateTime`, `ReceivedInLabDateTime`) and the
    run's `now`, as {path: value} in the shape `findings` gives. None when the rule gives none, or
    the inputs are not there to work it out."""
    req, now = f.request, clock_ms(f.now)
    if not isinstance(req, dict) or now is None:
        return None
    dob = null_if_empty(req.get('DobAge'))
    dob_ms = parse_disa_date(dob)
    if dob_ms is None:
        return None
    if cls == 'dob_future_dated':
        if dob_ms - now <= DAY_MS:
            return None
        return {'.class': cls, '.severity': 'error', '.message': f'Patient DOB "{dob}" is in the future.', '.details.dob_raw': dob}
    keys = ('TakenDateTime', 'CollectedDateTime', 'ReceivedInLabDateTime')
    events = [null_if_empty(req.get(k)) for k in keys]
    read = [e for e in map(parse_disa_date, events) if e is not None]
    if not read or dob_ms - min(read) <= DAY_MS:
        return None
    return {
        '.class': cls, '.severity': 'error',
        '.message': f'Patient DOB "{dob}" is after the earliest specimen-event date.',
        '.details.dob_raw': dob, '.details.taken_at_raw': events[0],
        '.details.collected_at_raw': events[1], '.details.received_at_raw': events[2],
    }


FINDING_SHAPES = {
    'dob_future_dated': ('Patient DOB "{}" is in the future.', ()),
    'dob_after_specimen_date': (
        'Patient DOB "{}" is after the earliest specimen-event date.',
        ('taken_at_raw', 'collected_at_raw', 'received_at_raw'),
    ),
}


def finding_shape_holds(item, cls, dob):
    """The finding is the one `patient` in `src/audit.rs` writes for `dob`: its fixed message, and
    exactly the keys it writes (the class, the severity, the message, and `dob_raw` with the three
    event dates for `dob_after_specimen_date`), no more and no fewer."""
    message, extra = FINDING_SHAPES[cls]
    keys = {'.class', '.severity', '.message', '.details.dob_raw'} | {f'.details.{k}' for k in extra}
    return set(item) == keys and item['.message'] == message.format(dob)


def appeared_holds(item, cls, f):
    """A date-of-birth finding the plugin has and the tool has not, under `date-with-no-time`. Its
    `dob_raw` is a whole date, and the finding has the plugin's own message and keys. Either that
    date is the one worked out from the age, or, for `dob_after_specimen_date`, it is the first
    birth row's date, and the finding's collected or received date is that field's zero-time date
    with no time and the birth is two days or more after it (`src/audit.rs:449-451`: more than a
    day, from a date with no time, which reads as its 00:00)."""
    dob = item.get('.details.dob_raw')
    if item.get('.severity') != 'error' or not isinstance(dob, str) or not WHOLE_MDY.fullmatch(dob):
        return False
    if not finding_shape_holds(item, cls, dob) or item != own_finding(cls, f):
        return False
    gained = f.facts.gained_dob
    if gained is not None and dob == mdy(gained):
        return True
    if cls != 'dob_after_specimen_date':
        return False
    birth = f.facts.birth
    if birth is None or dob != mdy(birth):
        return False
    born = date_ms(dob)
    for name in ('collected', 'received'):
        date = f.facts.zero_time.get(name)
        if date is None or item.get(f'.details.{name}_at_raw') != stage_text('audit', '.anomalies[]', date, f.tz):
            continue
        if born is not None and born - days_from_civil(*date) * DAY_MS >= 2 * DAY_MS:
            return True
    return False


def gone_holds(item, f):
    """A date-of-birth finding the tool has and the plugin has not, under `no-age-no-birth-date`:
    the date of its `dob_raw` is the collected date the tool took as the date of birth."""
    date = calendar_date(item.get('.details.dob_raw'))
    return date is not None and date == f.facts.collected_date


def without_own(f, tool, plugin, cls, own):
    """`plugin`, a finding list, with a finding of class `cls` at its end left out when the tool's
    list has none of that class and it is exactly `own(f)`. None when such a last finding is not the
    plugin's own."""
    if plugin and plugin[-1].get('.class') == cls and not any(x.get('.class') == cls for x in tool):
        if plugin[-1] != own(f):
            return None
        plugin = plugin[:-1]
    return plugin


def without_own_findings(f, base):
    """The plugin's finding list at `base`, with the findings the plugin adds at its end left out
    where each is its own (`without_own`): a last `birth_dates_disagree` finding, exactly
    `own_births_finding`, then a last `dates_out_of_order` finding, exactly `own_dates_finding`.
    None when such a last finding is not the plugin's own."""
    tool = findings(f.tool, base)
    plugin = without_own(f, tool, findings(f.plugin, base), BIRTHS_CLASS, own_births_finding)
    return None if plugin is None else without_own(f, tool, plugin, DATES_CLASS, own_dates_finding)


def rest_of(items):
    """The findings that do not read the date of birth, in order."""
    return [x for x in items if x.get('.class') not in DOB_FINDINGS]


def dob_classes(items):
    """The classes of the findings that read the date of birth, in order."""
    return [x.get('.class') for x in items if x.get('.class') in DOB_FINDINGS]


def finding_lists_hold(f, fault, base):
    """The two finding lists at `base` differ only in findings that read the date of birth, and
    differ in which of those there are. The other findings are equal and in order. Per class: a
    finding on both sides passes `same_finding`; one that appears passes `appeared_holds`, and
    only under `date-with-no-time`; one that goes passes `gone_holds`, and only under
    `no-age-no-birth-date`. The findings the plugin adds at the end of its list are left out when
    each is its own (`without_own_findings`), and fail the lists when one is not. Under
    `age-in-days` the lists are checked by `age_finding_lists_hold` instead, under
    `birth-date-by-age` by `births_finding_lists_hold`, and under `taken-date-by-collected` by
    `taken_finding_lists_hold`."""
    if fault == AGE_FAULT:
        return age_finding_lists_hold(f, base)
    if fault == BIRTHS_FAULT:
        return births_finding_lists_hold(f, base)
    if fault == TAKEN_FAULT:
        return taken_finding_lists_hold(f, base)
    tool, plugin = findings(f.tool, base), without_own_findings(f, base)
    if plugin is None:
        return False
    if rest_of(tool) != rest_of(plugin) or dob_classes(tool) == dob_classes(plugin):
        return False
    for cls in DOB_FINDINGS:
        t = [x for x in tool if x.get('.class') == cls]
        p = [x for x in plugin if x.get('.class') == cls]
        if len(t) > 1 or len(p) > 1:
            return False
        if t and p:
            if not same_finding(t[0], p[0], f, base):
                return False
        elif p:
            if fault != 'date-with-no-time' or not appeared_holds(p[0], cls, f):
                return False
        elif t:
            if fault != 'no-age-no-birth-date' or not gone_holds(t[0], f):
                return False
    return True


def findings_appear_or_go(f, fault):
    """A path of a finding list, or the worst severity, on a request whose two lists pass
    `finding_lists_hold`. The worst severity must be the worst of each side's own list, and an
    absent one counts as none. Sets `f.finding_change`."""
    base = FINDING_LISTS.get(f.stage)
    if base is None or not (f.generic.startswith(base + '[') or f.generic == SEVERITY_PATHS[f.stage]):
        return False
    if not finding_lists_hold(f, fault, base):
        return False
    if f.generic == SEVERITY_PATHS[f.stage]:
        a, b = (None if absent(v) else v for v in (f.a, f.b))
        if a != worst(findings(f.tool, base)) or b != worst(findings(f.plugin, base)):
            return False
    f.finding_change = True
    return True


def has_block(flat):
    """True when a payload's flat fields hold any path of `.data_quality`."""
    return any(p.startswith(('.data_quality.', '.data_quality{', '.data_quality[')) for p in flat)


def block_moves(f, fault):
    """The payload's `.data_quality` block goes with its last finding or comes with its first: one
    side has no path of it, the finding lists pass `finding_lists_hold`, and the side that has
    `audited_at` holds the `now` of run.json, as `src/payload_results.rs:412-422` stamps it."""
    if f.stage != 'payload' or f.generic != '.data_quality.audited_at':
        return False
    if has_block(f.tool) == has_block(f.plugin):
        return False
    stamped = f.b if absent(f.a) else f.a
    if not (absent(f.a) or absent(f.b)) or not isinstance(stamped, str) or stamped != f.now:
        return False
    if not finding_lists_hold(f, fault, FINDING_LISTS['payload']):
        return False
    f.finding_change = True
    return True


def date_with_no_time(f):
    """The record holds a date with a zero time. A date field now holds that date with no time, a
    date of birth is now worked out from it and the age, an age follows a date that moved, or a
    finding that reads the date of birth appears or goes."""
    if not f.facts.zero_time:
        return False
    key = (f.stage, f.generic)
    fault = 'date-with-no-time'
    if key in DATE_PATHS:
        # A date inside a finding that appears or goes is checked with the whole finding.
        return date_field_holds(f) or findings_appear_or_go(f, fault)
    if key in DOB_PATHS:
        return gained_dob_holds(f)
    if key in AGE_PATHS:
        return age_holds(f) and (stage_dob_gained(f) or stage_date_moved(f))
    if key == EMPTY_PATIENT_DATA:
        return f.a == 0 and f.b is MISSING and stage_dob_gained(f)
    return block_moves(f, fault) or findings_appear_or_go(f, fault)


def no_age_no_birth_date(f):
    """No stored age and no birth row that holds a date. The date of birth the tool took from its
    own collected date is gone, with the ages from it, and a finding that reads it may go."""
    if not f.facts.no_age:
        return False
    key = (f.stage, f.generic)
    if key in DOB_PATHS:
        return lost_dob_holds(f)
    if key in AGE_PATHS:
        return absent(f.b) and stage_dob_lost(f)
    if key == EMPTY_PATIENT_DATA:
        return f.a is MISSING and f.b == 0 and stage_dob_lost(f)
    fault = 'no-age-no-birth-date'
    return block_moves(f, fault) or findings_appear_or_go(f, fault)


# ---- age-in-days ----
#
# The tool read the stored age as years at 414, days at 416 and hours at 418. The plugin reads
# years at 414 and whole days at 417 and 418, and takes the days off the collected day
# (`dob_or_age` in `src/records.rs`). Every value the date of birth reaches moves with it. The
# rule is gated on the request's own raw rows (`Facts.age_dob`), works the date of birth out again
# from the record's bytes, and holds the plugin's value at each path to it. `age_dob_wrong` runs the
# same checks on every request in the gate, whether or not a field differs, so a fix that stops
# applying fails the run.

AGE_FAULT = 'age-in-days'


def age_dob_text_holds(stage, generic_path, value, born, text=None):
    """The plugin's `value` at a date-of-birth path is the text that path writes for `born`, or
    absent where the path holds none (`text`, `dob_text` when not given)."""
    want = (text or dob_text)(stage, generic_path, born)
    return absent(value) if want is None else value == want


def age_stage_dob_holds(f, born, text=None):
    """Every date-of-birth path of this stage that either side has holds `born` on the plugin's
    side, as `text` (`dob_text` when not given) writes it. In the payload the raw text is checked
    also where neither side has it, when `born` needs it (a year that is not four digits)."""
    text = text or dob_text
    paths = set(dob_paths_in(f))
    if f.stage == 'payload' and text('payload', '.patient.patient_data.dob_or_age_raw', born) is not None:
        paths.add('.patient.patient_data.dob_or_age_raw')
    return all(age_dob_text_holds(f.stage, generic(p), f.plugin.get(p, MISSING), born, text) for p in paths)


def age_finding_lists_hold(f, base):
    """The plugin's findings that read the date of birth are exactly the ones `own_finding` gives
    for the plugin's own request stage, whose `DobAge` must be the age's date of birth. Every other
    finding is equal on both sides and in order. The findings the plugin adds at the end of its
    list are left out when each is its own (`without_own_findings`). What the tool's findings of
    the date of birth said is not checked: they read the tool's own date."""
    born = f.facts.age_dob
    plugin = without_own_findings(f, base)
    if born is None or plugin is None or not isinstance(f.request, dict) or f.request.get('DobAge') != mdy(born):
        return False
    if rest_of(findings(f.tool, base)) != rest_of(plugin):
        return False
    return age_dob_findings_hold(f, plugin)


def age_dob_findings_hold(f, plugin):
    """Per class of DOB_FINDINGS, the plugin's list holds the one finding `own_finding` gives, or
    none when it gives none."""
    for cls in DOB_FINDINGS:
        want = own_finding(cls, f)
        if [x for x in plugin if x.get('.class') == cls] != ([want] if want is not None else []):
            return False
    return True


def age_in_days(f):
    """The record holds days above 0 and a collected date, and the birth rows give no date. A
    date-of-birth path holds the collected day minus the days, as that path writes it. An age holds
    what the plugin's own date of birth and reference date give (`age_holds`), and the stage's date
    of birth must be the age's. A finding that reads the date of birth may change, appear or go, as
    `age_finding_lists_hold` checks, with the worst severity and the payload's block with it."""
    born = f.facts.age_dob
    if born is None:
        return False
    key = (f.stage, f.generic)
    if key in DOB_PATHS:
        return age_dob_text_holds(f.stage, f.generic, f.b, born)
    if key in AGE_PATHS:
        return age_holds(f) and age_stage_dob_holds(f, born)
    return block_moves(f, AGE_FAULT) or findings_appear_or_go(f, AGE_FAULT)


def age_dob_wrong(f):
    """True when a request in the `age-in-days` gate does not hold the age's date of birth in this
    stage: at the request stage's `DobAge`, which must be there, at a date-of-birth path either
    side has, at an age either side has (`age_holds`), or in the plugin's findings that read the
    date of birth (`age_dob_findings_hold`, against the plugin's own request stage, whose `DobAge`
    the request stage checks). `f` is a probe of the request; a rule runs only for a field that
    differs, so a date of birth that did not move would pass without this."""
    born = f.facts.age_dob
    if born is None:
        return False
    if f.stage == 'request':
        return f.plugin.get('.DobAge', MISSING) != mdy(born)
    if not age_stage_dob_holds(f, born):
        return True
    for p in set(f.tool) | set(f.plugin):
        if (f.stage, generic(p)) in AGE_PATHS and not age_holds(f.at(p)):
            return True
    base = FINDING_LISTS.get(f.stage)
    if base is None:
        return False
    plugin = findings(f.plugin, base)
    # The plugin's worst severity is the worst of its own list, also where it equals the tool's
    # and so is no differing field.
    shown = f.plugin.get(SEVERITY_PATHS[f.stage], MISSING)
    return (None if absent(shown) else shown) != worst(plugin) or not age_dob_findings_hold(f, plugin)


# ---- birth-date-estimated ----
#
# The plugin marks a date of birth it worked out from the stored age: one request attribute, code
# `birth-date-estimated`, value true, last in each lab request's `attributes` (`lab_requests` in
# `src/payload.rs`), and so the last extension of each ServiceRequest (`request_extensions` in
# `src/fhir.rs`). The tool has no such attribute. The rule is gated on the request's own raw rows
# (`Facts.estimated_dob`), and holds when the plugin's list is the tool's with exactly that item
# added last. Outside the gate it allows nothing. `estimated_mark_wrong` checks every lab request
# and every ServiceRequest of a request in the gate, whether or not a field differs, so a mark that
# stops appearing fails the run.

MARK_FAULT = 'birth-date-estimated'
# The added item as `flatten` gives it, per stage, keyed by the path from the item.
MARK_ITEM = {
    'payload': {'.code': MARK_FAULT, '.valueBoolean': True},
    'fhir': {
        '.url': 'urn:openldr:ext:request-attribute',
        '.extension[#len]': 2,
        '.extension[0].url': 'code',
        '.extension[0].valueCoding.system': 'urn:openldr:cs:request-attribute',
        '.extension[0].valueCoding.code': MARK_FAULT,
        '.extension[1].url': 'value',
        '.extension[1].valueBoolean': True,
    },
}
# Where the list that holds the mark sits: the lab request's request facts, the resource's extension.
MARK_LIST = {
    'payload': (re.compile(r'\.lab_requests\[\d+\]\.source_payload\.request_facts'), '.attributes'),
    'fhir': (re.compile(r'\.resources\[\d+\]\.extension'), ''),
}


def leaves_under(flat, prefix):
    """The leaves of `flat` under `prefix`, keyed by the rest of their path."""
    return {p[len(prefix):]: v for p, v in flat.items() if p.startswith(prefix) and p[len(prefix):len(prefix) + 1] in ('.', '[', '{')}


def marked_list_holds(f, holder):
    """The plugin's leaves under `holder` (a lab request's request facts, or a resource's extension
    list) are the tool's with the mark added last to the list, and nothing else changed. A request
    facts object the tool has empty gains the list with the mark alone. A FHIR resource must be a
    ServiceRequest."""
    if f.stage == 'fhir' and f.plugin.get(holder[:-len('.extension')] + '.resourceType') != 'ServiceRequest':
        return False
    # On a request whose order fields `runs-per-order` works out again, those fields are left out
    # here: the analyzer code and the rejection in the request facts, and the extensions they give.
    if f.stage == 'fhir' and runs_vouch(f):
        return runs_marked_extensions(f, holder)
    tool, plugin = leaves_under(f.tool, holder), leaves_under(f.plugin, holder)
    if f.stage == 'payload' and runs_vouch(f):
        tool, plugin = ({k: v for k, v in d.items() if k not in RUNS_FACT_KEYS} for d in (tool, plugin))
    rel = MARK_LIST[f.stage][1]
    want = {k: v for k, v in tool.items() if k != '{#len}'}
    n = tool.get(rel + '[#len]', 0)
    if kind(n) != 'number':
        return False
    want[rel + '[#len]'] = n + 1
    for k, v in MARK_ITEM[f.stage].items():
        want[f'{rel}[{n}]{k}'] = v
    return set(plugin) == set(want) and all(same(plugin[k], want[k]) for k in want)


# The request facts an order's runs give (`lab_requests` in `src/payload.rs:709-711`).
RUNS_FACT_KEYS = ('.analyzer_code', '.rejection_code', '.rejection_reason')


def runs_marked_extensions(f, holder):
    """A ServiceRequest's extension list, without the extensions an order's runs give
    (`SR_EXTENSIONS`), is the tool's without them with the mark added last."""
    i = int(re.match(r'\.resources\[(\d+)\]', holder)[1])
    given = {EXT + n for n, from_runs in SR_EXTENSIONS if from_runs}
    try:
        t, p = (stages['fhir']['resources'][i] for stages in (f.tool_stages, f.own_stages))
    except (TypeError, KeyError, IndexError):
        return False
    rest = lambda x: [e for e in x.get('extension') or [] if not (isinstance(e, dict) and e.get('url') in given)]
    return same_json(rest(p), rest(t) + [MARK_EXTENSION])


def birth_date_estimated(f):
    """The birth rows give no date and the stored age gives one (`Facts.estimated_dob`). The field
    is in a list that holds the mark, and that list is the tool's with the mark added last."""
    if f.facts.estimated_dob is None or f.stage not in MARK_LIST:
        return False
    m = MARK_LIST[f.stage][0].match(f.path)
    return m is not None and marked_list_holds(f, m[0])


def estimated_mark_wrong(f):
    """True when a request in the `birth-date-estimated` gate does not carry the mark in this stage:
    a lab request of the plugin's payload, or a ServiceRequest of its FHIR, whose list is not the
    tool's with the mark added last. `f` is a probe of the request; a rule runs only for a field
    that differs, so a mark missing on both sides would pass without this."""
    if f.facts.estimated_dob is None:
        return False
    if f.stage == 'payload':
        count, holder = f.plugin.get('.lab_requests[#len]', 0), '.lab_requests[{}].source_payload.request_facts'
    elif f.stage == 'fhir':
        count, holder = f.plugin.get('.resources[#len]', 0), '.resources[{}].extension'
    else:
        return False
    if kind(count) != 'number':
        return True
    for i in range(count):
        if f.stage == 'fhir' and f.plugin.get(f'.resources[{i}].resourceType') != 'ServiceRequest':
            continue
        if not marked_list_holds(f, holder.format(i)):
            return True
    return False


# ---- birth-date-by-age ----
#
# The tool took whichever birth row the database returned first. The plugin takes the distinct
# days of the birth rows, skips a row with no date, and keeps the one the stored age confirms: the
# collected day less the stored days (`choose_birth_day` in `src/request.rs`). With none
# confirmed it keeps the earliest and adds one warning, `birth_dates_disagree`, last in the
# finding list (`src/audit.rs`). The rule is gated on the request's own raw rows
# (`Facts.births_dob`: two or more distinct birth days, or one day beside a row that gives none),
# works the date and the finding out again from the birth rows and the record's bytes
# (`birth_date`, `births_noted`), and holds the plugin's value at each path to them.
# `births_dob_wrong` runs the same checks, under the same name, on every request whose birth rows
# give a date (`Facts.row_dob`: one distinct day or more), whether or not a field differs. So a
# date of birth from one birth row is held too, though `birth-index-date` allows its moves.

BIRTHS_FAULT = 'birth-date-by-age'
BIRTHS_CLASS = 'birth_dates_disagree'
BIRTHS_MESSAGE = 'The request has more than one date of birth and its stored age confirms none of them.'
DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def real_date(y, m, d):
    """A day that is in its month (`is_real_date` in `src/text.rs`), with a year of 1000 or more."""
    leap = y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)
    return y >= 1000 and 1 <= m <= 12 and 1 <= d <= DAYS_IN_MONTH[m - 1] + (m == 2 and leap)


def birth_row_text(stage, generic_path, date):
    """The text each date-of-birth path holds for a date of birth from a birth row, or None where
    the path holds none. `.DobAge` is `MM/DD/YYYY` with the year padded to four digits
    (`birth_text` in `src/request.rs`). The payload's `date_of_birth` is `dob_to_iso` of it,
    `YYYY-MM-DD`; it is ten characters, so there is no raw text. FHIR's `birthDate` is
    `fhir_datetime` of `date_of_birth`: kept for a real date with a year of 1000 or more."""
    y, m, d = date
    name = name_of(generic_path)
    if stage == 'request':
        return f'{m:02d}/{d:02d}/{y:04d}'
    if name == 'dob_or_age_raw':
        return None
    if name == 'birthDate':
        return f'{y:04d}-{m:02d}-{d:02d}' if real_date(y, m, d) else None
    return f'{y:04d}-{m:02d}-{d:02d}'


def own_births_finding(f):
    """The `birth_dates_disagree` finding the request's own birth rows and record give
    (`Facts.noted`), as {path: value} in the shape `findings` gives, or None when they give none:
    the class, `warn`, the fixed message, the distinct dates as `YYYY-MM-DD` earliest first, and the
    stored days or null."""
    if not f.facts.readable or f.facts.noted is None:
        return None
    dates, days = f.facts.noted
    out = {'.class': BIRTHS_CLASS, '.severity': 'warn', '.message': BIRTHS_MESSAGE, '.details.dates[#len]': len(dates), '.details.age_days': days}
    for i, (y, m, d) in enumerate(dates):
        out[f'.details.dates[{i}]'] = f'{y:04d}-{m:02d}-{d:02d}'
    return out


def births_findings_hold(f, plugin):
    """The plugin's whole finding list `plugin` ends with `own_births_finding` when the raw rows
    give one, and holds no other finding of that class. Its findings that read the date of birth
    are the ones `own_finding` gives (`age_dob_findings_hold`)."""
    want = own_births_finding(f)
    births = [x for x in plugin if x.get('.class') == BIRTHS_CLASS]
    if births != ([want] if want is not None else []) or (want is not None and plugin[-1] != want):
        return False
    return age_dob_findings_hold(f, plugin)


def births_finding_lists_hold(f, base):
    """The plugin's own request stage holds the date the birth rows give. The plugin's list ends
    with `own_births_finding` exactly when the rows give one; with the findings it adds left out
    (`without_own_findings`), its findings that do not read the date of birth are the tool's, in
    order, and those that read it are the ones `own_finding` gives."""
    born = f.facts.births_dob
    if born is None or not isinstance(f.request, dict) or f.request.get('DobAge') != birth_row_text('request', '.DobAge', born):
        return False
    plugin = without_own_findings(f, base)
    if plugin is None or rest_of(findings(f.tool, base)) != rest_of(plugin):
        return False
    return births_findings_hold(f, findings(f.plugin, base))


def birth_date_by_age(f):
    """The birth rows give two or more distinct days, or one day beside a row that gives none. A
    date-of-birth path holds the date they give (`birth_date`), as that path writes it. An age
    holds what the plugin's own date of birth and reference date give, and the stage's date of
    birth must be the rows'. A finding list may gain `birth_dates_disagree`, and a finding that
    reads the date of birth may change, appear or go, as `births_finding_lists_hold` checks, with
    the worst severity and the payload's block."""
    born = f.facts.births_dob
    if born is None:
        return False
    key = (f.stage, f.generic)
    if key in DOB_PATHS:
        return age_dob_text_holds(f.stage, f.generic, f.b, born, birth_row_text)
    if key in AGE_PATHS:
        return age_holds(f) and age_stage_dob_holds(f, born, birth_row_text)
    return block_moves(f, BIRTHS_FAULT) or findings_appear_or_go(f, BIRTHS_FAULT)


def births_dob_wrong(f):
    """True when a request whose birth rows give a date (`Facts.row_dob`, one distinct day or more)
    does not hold that date in this stage: at the request stage's `DobAge`, which must be there; at
    a date-of-birth path or an age either side has; at the payload's `date_of_birth` where the
    plugin's payload holds a patient, and the `birthDate` of each Patient of its FHIR, also where
    neither side has the field; or does not hold the findings `births_findings_hold` checks, or a
    worst severity that is the worst of its own list. `f` is a probe of the request; a rule runs
    only for a field that differs."""
    born = f.facts.row_dob
    if born is None:
        return False
    if f.stage == 'request':
        return f.plugin.get('.DobAge', MISSING) != birth_row_text('request', '.DobAge', born)
    if not age_stage_dob_holds(f, born, birth_row_text):
        return True
    held = []
    if f.stage == 'payload' and any(p.startswith(('.patient.', '.patient{')) for p in f.plugin):
        held.append('.patient.date_of_birth')
    if f.stage == 'fhir':
        count = f.plugin.get('.resources[#len]', 0)
        if kind(count) != 'number':
            return True
        held += [f'.resources[{i}].birthDate' for i in range(count) if f.plugin.get(f'.resources[{i}].resourceType') == 'Patient']
    if not all(age_dob_text_holds(f.stage, generic(p), f.plugin.get(p, MISSING), born, birth_row_text) for p in held):
        return True
    for p in set(f.tool) | set(f.plugin):
        if (f.stage, generic(p)) in AGE_PATHS and not age_holds(f.at(p)):
            return True
    base = FINDING_LISTS.get(f.stage)
    if base is None:
        return False
    plugin = findings(f.plugin, base)
    shown = f.plugin.get(SEVERITY_PATHS[f.stage], MISSING)
    return (None if absent(shown) else shown) != worst(plugin) or not births_findings_hold(f, plugin)


# ---- taken-date-by-collected ----
#
# Where the registration has no taken date of its own, the tool took whichever taken row the
# database returned first. The plugin takes the distinct days of the taken rows, skips a row with
# no date, and keeps the first on the collected day, else the earliest (`choose_taken_day` in
# `src/request.rs`). No finding. The rule is gated on the request's own raw rows
# (`Facts.index_taken`: no taken date on the registration, two or more distinct taken days),
# works the date out again from the taken rows and the record's bytes (`taken_from_index`), and
# holds the plugin's value at the request's `TakenDateTime` and each lab request's
# `taken_datetime`. The taken date reaches more than those two fields, and each is worked out
# again from the plugin's own values, never allowed as a bare path:
# - the audit's `dob_after_specimen_date` (`patient` in `src/audit.rs`) reads the earliest of the
#   taken, collected and received dates and writes `details.taken_at_raw`, so that detail moves
#   and the finding can appear or go. The plugin's findings that read the date of birth must be the
#   ones `own_finding` gives for its own request stage (`taken_finding_lists_hold`);
# - with no collected date, an age's reference date can be the taken date (`age_reference`); the
#   age must then be the one `age_holds` works out;
# - with no collected date, FHIR's `effectiveDateTime` of a DiagnosticReport or an Observation
#   (`collection_time` in `src/fhir.rs`) and, with no received date either, a
#   QuestionnaireResponse's `authored`, are the taken date as `fhir_datetime` writes it.
# The dates rule's specimen step falls back to the taken date when there is no collected date;
# that finding is the `dates-out-of-order` rule's, worked out again from the plugin's own request
# stage, whose `TakenDateTime` this rule checks. `taken_wrong` checks all of these, and the source
# value of the plugin's own check against v1, on every request in the gate.

TAKEN_FAULT = 'taken-date-by-collected'
TAKEN_PATHS = {('request', '.TakenDateTime'), ('payload', '.lab_requests[].taken_datetime')}
# The FHIR times that fall back to the taken date: path -> (resource types, the payload fields that
# come before the taken date in the chain).
TAKEN_FHIR = {
    '.resources[].effectiveDateTime': ({'DiagnosticReport', 'Observation'}, ('collected_datetime',)),
    '.resources[].authored': ({'QuestionnaireResponse'}, ('received_at', 'collected_datetime')),
}
TAKEN_ISO = re.compile(r'(\d{4})-(\d{2})-(\d{2})', re.ASCII)


def taken_fhir_text(taken):
    """`fhir_datetime` in `src/text.rs` of a taken date `YYYY-MM-DD`: kept as it is when the year
    has four digits and the day is real, else None."""
    m = TAKEN_ISO.fullmatch(taken)
    return taken if m is not None and real_date(int(m[1]), int(m[2]), int(m[3])) else None


def payload_lacks(payload, keys):
    """True when the plugin's own payload has lab requests and none holds a value at any of `keys`.
    The fields are the request's own, the same on every lab request."""
    rows = payload.get('lab_requests') if isinstance(payload, dict) else None
    if not isinstance(rows, list) or not rows:
        return False
    return all(isinstance(lr, dict) and all(lr.get(k) is None for k in keys) for lr in rows)


def taken_fhir_holds(f, path, value, taken):
    """`value`, the plugin's at `path` of this FHIR stage, is the taken date as FHIR writes it, or
    absent where it writes none, on a resource of the path's type, where the plugin's payload holds
    none of the fields before the taken date in the chain."""
    types, before = TAKEN_FHIR[generic(path)]
    m = re.match(r'\.resources\[\d+\]', path)
    if m is None or f.plugin.get(m[0] + '.resourceType') not in types or not payload_lacks(f.payload, before):
        return False
    want = taken_fhir_text(taken)
    return absent(value) if want is None else value == want


def taken_age_holds(f, taken):
    """An age whose reference date is the taken date: the first lab request has no received or
    collected date, its taken date is `taken`, and the age is what `age_holds` works out."""
    first = '.lab_requests[0].'
    if any(isinstance(f.plugin.get(first + k), str) for k in ('received_at', 'collected_datetime')):
        return False
    return f.plugin.get(first + 'taken_datetime') == taken and age_holds(f)


def taken_finding_lists_hold(f, base):
    """The plugin's own request stage holds the taken date the rows give. With the findings the
    plugin adds left out (`without_own_findings`), its findings that do not read the date of birth
    are the tool's, in order, and those that read it are exactly the ones `own_finding` gives for
    its own request stage: its date of birth, taken, collected and received dates."""
    taken = f.facts.index_taken
    if taken is None or not isinstance(f.request, dict) or f.request.get('TakenDateTime') != taken:
        return False
    plugin = without_own_findings(f, base)
    if plugin is None or rest_of(findings(f.tool, base)) != rest_of(plugin):
        return False
    return age_dob_findings_hold(f, findings(f.plugin, base))


def taken_date_by_collected(f):
    """The taken rows give two or more distinct days and the registration none of its own. The
    request's taken date, and each lab request's (`disa_to_iso` passes a `YYYY-MM-DD` text as it
    is), is the date `taken_from_index` gives. An age is `taken_age_holds`, a FHIR time
    `taken_fhir_holds`, and a finding list `taken_finding_lists_hold`, with the worst severity and
    the payload's block."""
    taken = f.facts.index_taken
    if taken is None:
        return False
    key = (f.stage, f.generic)
    if key in TAKEN_PATHS:
        return f.b == taken
    if key in AGE_PATHS:
        return taken_age_holds(f, taken)
    if f.stage == 'fhir':
        return f.generic in TAKEN_FHIR and taken_fhir_holds(f, f.path, f.b, taken)
    return block_moves(f, TAKEN_FAULT) or findings_appear_or_go(f, TAKEN_FAULT)


def check_source_wrong(check, taken, request):
    """True when the plugin's own check of the request does not read `taken` as the source of its
    `taken_at` row (`check_request.rs`: the taken date, else the collected date). Where the row
    notes that a source fallback matched, its source is the request's collected date. No check
    stage, or a check with no twin (`v1.found` not true, as `decode_file` writes for every request
    with none): nothing to check."""
    if not isinstance(check, dict):
        return False
    v1 = check.get('v1') if isinstance(check.get('v1'), dict) else {}
    if v1.get('found') is not True:
        return False
    req = check.get('request') if isinstance(check.get('request'), dict) else {}
    rows = req.get('fields') if isinstance(req.get('fields'), list) else []
    row = next((r for r in rows if isinstance(r, dict) and r.get('field') == 'taken_at'), None)
    if row is None:
        return True
    note = row.get('note')
    if isinstance(note, str) and 'DISA' in note:
        return not isinstance(request, dict) or row.get('disa') != request.get('CollectedDateTime')
    return row.get('disa') != taken


def taken_wrong(f):
    """True when a request in the `taken-date-by-collected` gate does not hold the date its taken
    rows give: the request's `TakenDateTime`, which must be there, with the source of the plugin's
    own check; a lab request's `taken_datetime`; an age whose reference is the taken date
    (`taken_age_holds`); a FHIR time that falls back to it (`taken_fhir_holds`); or the findings
    that read the date of birth in the audit and the payload's block (`own_finding`), with a worst
    severity that is the worst of the plugin's own list. `f` is a probe of the request; a rule
    runs only for a field that differs."""
    taken = f.facts.index_taken
    if taken is None:
        return False
    if f.stage == 'request':
        return f.plugin.get('.TakenDateTime', MISSING) != taken or check_source_wrong(f.check, taken, f.request)
    if f.stage == 'payload':
        n = f.plugin.get('.lab_requests[#len]', 0)
        if kind(n) != 'number':
            return True
        if any(f.plugin.get(f'.lab_requests[{i}].taken_datetime', MISSING) != taken for i in range(n)):
            return True
        on_taken = not any(isinstance(f.plugin.get('.lab_requests[0].' + k), str) for k in ('received_at', 'collected_datetime'))
        for p in set(f.tool) | set(f.plugin):
            if on_taken and (f.stage, generic(p)) in AGE_PATHS and not taken_age_holds(f.at(p), taken):
                return True
    if f.stage == 'fhir':
        count = f.plugin.get('.resources[#len]', 0)
        if kind(count) != 'number':
            return True
        for i in range(count):
            for path, (types, before) in TAKEN_FHIR.items():
                at = path.replace('[]', f'[{i}]', 1)
                if f.plugin.get(f'.resources[{i}].resourceType') in types and payload_lacks(f.payload, before):
                    if not taken_fhir_holds(f, at, f.plugin.get(at, MISSING), taken):
                        return True
        return False
    base = FINDING_LISTS.get(f.stage)
    if base is None:
        return False
    plugin = findings(f.plugin, base)
    shown = f.plugin.get(SEVERITY_PATHS[f.stage], MISSING)
    return (None if absent(shown) else shown) != worst(plugin) or not age_dob_findings_hold(f, plugin)


# ---- runs-per-order ----
#
# The tool kept only the latest run of a test code across all its orders. The plugin keeps the
# latest run of each order (`supersede` in `src/observations.rs`): a run's order is the position of
# its order number (`base_index`) among the code's sorted order numbers, and a number past the last
# order joins the last order (`order_of_base` in `src/payload.rs`). The results are linked to the
# orders by the same rule (`Linker::new`). A code with no order keeps the old rule. The rule is
# gated on the request's own raw rows (`Facts.runs_gate`), and works the kept and dropped runs out
# again from the tool's own full list of observations (`observations.all` in ts.ndjson) and the
# raw rows: `runs_recompute`. It first checks that the old rule on the same list gives the tool's
# own kept and dropped lists, so the recompute is vouched for by the tool. `runs_wrong` runs every
# check on every request in the gate, whether or not a field differs.

RUNS_FAULT = 'runs-per-order'
SUPERSEDED_CLASS = 'panel_iterations_superseded'
# The type bytes whose value is a code (`is_coded_type` in `src/observations.rs`).
CODED_TYPES = {0, 3, 4, 11, 12}
NUMERIC_TYPES = {1, 2}
# The site's form panels, whose results are documentation (`doc_panels` in `src/site.rs`).
DOC_PANELS = {'tanzania': {'ARTID', 'EIDID', 'VLID'}}
# The parameter contexts of a questionnaire item (`QUESTIONNAIRE_CONTEXTS` in `src/codebook.rs`).
QUESTIONNAIRE_CONTEXTS = {77, 88, 101, 102, 108, 110, 112, 131, 132, 133, 134, 135, 136, 137, 150, 155}
# `toReportStatus` in `src/fhir.rs`.
# The parameter contexts of an antibiotic (`CTX_GENERIC_ANTIBIOTIC`, `CTX_TB_ANTIBIOTIC` in `src/codebook.rs`).
ANTIBIOTIC_CONTEXTS = {79, 60}
REPORT_STATUS = {'F': 'final', 'P': 'preliminary', 'C': 'corrected', 'X': 'cancelled', 'R': 'registered', 'I': 'partial'}


def dictionary_facts(path):
    """What `runs-per-order` reads from <dir>/dict.json, as `Codebook::from_rows` in
    `src/codebook.rs` (:214-282) reads it. A parameter's code is bytes 4 to 10 of its record,
    Latin-1, a control byte or DEL read as space, trimmed, the first record of a code winning, and
    its context byte 121, 0 or 32 being none. A user's code and description are `CODE` and
    `DESCRIPTION` trimmed, a blank description being the code, the first row of a code winning.
    A parameter's description is bytes 12 to 41 and its units bytes 126 to 135, read as its code
    is (`parameter_from_bytes` in `src/dict.rs`). An organism is a comment row of context 50, its
    code and description trimmed, the first row of a code winning (`Codebook::from_rows`).
    As the decoder looks a coded result up (`Dictionaries::from_rows` in `src/dict.rs:120-135`), a
    parameter's context is keyed by its `CODE` column (`sql_key`), the first row winning, and a
    comment's description, as it is, by its context and its `CODE` with spaces trimmed (`sql_key`),
    the first row winning; a comment with no number as its context is never found.
    Returns { questionnaire: codes, antibiotic: codes, users: code -> name, params: code ->
    (description, units), organisms: code -> description, contexts: key -> context, comments:
    (context, key) -> description }: the parameters whose context is a questionnaire context or an
    antibiotic one (79, 60), the users, every parameter and every organism, and the decoder's two
    lookups. A dictionary with no users or comments holds none. None when the file cannot be
    read."""
    try:
        with open(path, encoding='utf-8') as f:
            dicts = json.load(f)
        seen, questionnaire, antibiotic, params, contexts = set(), set(), set(), {}, {}
        column = lambda row, k: row.get(k) if isinstance(row.get(k), str) else str(row[k]) if kind(row.get(k)) == 'number' else ''
        for row in dicts['parameters']:
            record = base64.b64decode(row['PARMDICT_STATUS'])
            field = lambda start, end: js_trim(''.join(' ' if b <= 0x1f or b == 0x7f else chr(b) for b in record[start:end]))
            context = record[121] if len(record) > 121 and record[121] not in (0, 32) else -1
            contexts.setdefault(sql_key(column(row, 'CODE')), context)
            code = field(4, 11)
            if not code or code in seen:
                continue
            seen.add(code)
            params[code] = (field(12, 42), field(126, 136))
            if context in QUESTIONNAIRE_CONTEXTS:
                questionnaire.add(code)
            if context in ANTIBIOTIC_CONTEXTS:
                antibiotic.add(code)
        users, organisms = {}, {}
        text = lambda row, k: row.get(k) if isinstance(row.get(k), str) else ''
        for row in dicts.get('users') or []:
            code = js_trim(text(row, 'CODE'))
            if code and code not in users:
                users[code] = js_trim(text(row, 'DESCRIPTION')) or code
        comments = {}
        for row in dicts.get('comments') or []:
            code = js_trim(text(row, 'CODE'))
            if row.get('CONTEXT') == 50 and code and code not in organisms:
                organisms[code] = js_trim(text(row, 'DESCRIPTION'))
            if kind(row.get('CONTEXT')) == 'number':
                comments.setdefault((int(row['CONTEXT']), sql_key(column(row, 'CODE').strip(' '))), column(row, 'DESCRIPTION'))
        return {'questionnaire': questionnaire, 'antibiotic': antibiotic, 'users': users, 'params': params, 'organisms': organisms,
                'contexts': contexts, 'comments': comments}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def value_empty(v):
    """`is_value_empty` in `src/observations.rs`, for a value as JSON writes it: null is a number
    that is not finite, a text is empty when every character is at most 32 or DEL."""
    if v is None:
        return True
    if isinstance(v, str):
        return all(ord(c) <= 32 or c == '\x7f' for c in v)
    return False


def shaped(text, lengths, sep):
    """Digits with `sep` at bytes 2 and 5, of one of `lengths` bytes (`is_date_shape`, `is_time_shape`)."""
    b = text.encode('utf-8')
    return len(b) in lengths and all(c == sep if i in (2, 5) else 0x30 <= c <= 0x39 for i, c in enumerate(b))


def is_information_missing(text):
    """The text the tool's `isInformationMissingSentinel` dropped: "information missing", trimmed,
    case ignored, as `flatten` in `src/observations.rs` matched it before catalogue A22."""
    return isinstance(text, str) and js_trim(text).lower() == 'information missing'


def tool_flatten_keeps(o):
    """True when the tool's `flattenDisa` keeps this item of its `observations.all`: what the
    plugin keeps (`flatten_keeps`), less a text "Information missing" (A22)."""
    return flatten_keeps(o) and not is_information_missing(o['value'])


def flatten_keeps(o):
    """True when `flatten(req, false)` in `src/observations.rs` keeps this item of
    `flatten(req, true)`, the tool's `observations.all`. A result "Information missing" is kept
    (`information-missing-kept`, A22); the tool's rule is `tool_flatten_keeps`."""
    t, v, raw = ord(o['type']), o['value'], o['rawValue']
    empty = value_empty(v)
    if t in (7, 8):
        if empty:
            return False
        if isinstance(v, str):
            if any(ord(c) < 0x20 for c in v):
                return False
            if not (shaped(js_trim(v), (10,), 0x2f) if t == 7 else shaped(js_trim(v), (2, 5, 8), 0x3a)):
                return False
    elif t in CODED_TYPES:
        if empty and value_empty(raw):
            return False
    elif empty:
        return False
    if not o['isResulted'] and not (t in CODED_TYPES and js_trim(raw) != ''):
        return False
    if isinstance(v, str):
        s = js_trim(v)
        if len(s.encode('utf-16-le')) <= 2 and t in (5, 6) and s == js_trim(raw):
            return False
    return o['paramCode'] not in ('RJREA', 'RJREM')


class OrderLinks:
    """Which order each run belongs to. `spare` False is the tool's rule (`linkObsToObr`): the
    i-th order number of a code goes to its i-th order, and a number past the last order to none.
    `spare` True is the plugin's (`order_of_base`): such a number goes to the last order."""

    def __init__(self, orders, runs, spare):
        self.ids = {}
        for n, code in enumerate(orders, 1):
            self.ids.setdefault(code, []).append(n)
        self.bases, self.spare = code_bases(runs), spare

    def position(self, code, index):
        ids, bases, b = self.ids.get(code, []), self.bases.get(code, []), base_index(index)
        if not ids or b not in bases:
            return None
        p = bases.index(b)
        return min(p, len(ids) - 1) if self.spare else (p if p < len(ids) else None)

    def obr(self, code, index):
        p = self.position(code, index)
        return None if p is None else self.ids[code][p]


def run_of(o):
    return (o['datestamp'], o['panelIndex'])


def later(a, b):
    """`is_later` in `src/observations.rs`: the later datestamp, none being earliest, then the
    higher index."""
    if a[0] != b[0]:
        return (a[0] is not None, a[0] or '') > (b[0] is not None, b[0] or '')
    return a[1] > b[1]


def supersede_obs(obs, key_of):
    """`supersede`: per key, only the latest run is kept. Returns the kept items in order and the
    dropped runs in the order first seen, each as the tool writes it."""
    winner = {}
    for o in obs:
        k, r = key_of(o), run_of(o)
        if k not in winner or later(r, winner[k]):
            winner[k] = r
    kept, dropped = [], []
    for o in obs:
        k, r = key_of(o), run_of(o)
        if winner[k] == r:
            kept.append(o)
            continue
        entry = next((d for d in dropped if d[0] == k and d[1] == r), None)
        if entry is None:
            dropped.append([k, r, 1])
        else:
            entry[2] += 1
    return kept, [{'panelCode': k[0], 'panelIndex': r[1], 'supersededBy': winner[k][1], 'observationCount': n} for k, r, n in dropped]


def same_json(a, b):
    """Two JSON values are equal leaf by leaf, numbers as numbers (`same`)."""
    fa, fb = flatten(a, '', {}), flatten(b, '', {})
    return set(fa) == set(fb) and all(same(fa[k], fb[k]) for k in fa)


def same_items(a, b):
    """Two lists of flat items (`findings`) are equal item by item."""
    return len(a) == len(b) and all(set(x) == set(y) and all(same(x[k], y[k]) for k in x) for x, y in zip(a, b))


def under(path, prefix):
    """The path is `prefix` or a leaf inside it: `.kept[#len]` and `.kept[0].value` are under
    `.kept`, `.kept_x` is not."""
    return path == prefix or (path.startswith(prefix) and path[len(prefix):len(prefix) + 1] in ('.', '[', '{'))


def replaced(flat, base, items, empty=True):
    """A stage's flat fields with the list at `base` replaced by `items`, each a flat item as
    `findings` gives it. With `empty` False an empty list is left out, as a list that is absent."""
    out = {p: v for p, v in flat.items() if not under(p, base)}
    if items or empty:
        out[base + '[#len]'] = len(items)
    for i, item in enumerate(items):
        for k, v in item.items():
            out[f'{base}[{i}]{k}'] = v
    return out


def holds_list(flat, base):
    """The stage holds the list at `base`, empty or not."""
    return any(under(p, base) for p in flat)


def older_rules_allow(f, rebuilt, inside):
    """`rebuilt` is the tool's side of the stage with what `runs-per-order` moves worked out
    again. Each leaf whose path `inside` accepts, where the plugin's stage differs from
    `rebuilt`, is a change the rule of another fault allows: an entry of the --allowed file for
    this stage, not this fault's, lists its path, and that fault's rule holds on a field whose
    tool side is `rebuilt`. So a value another fault moves, a decoded context code or a date with
    no time, is still decided by that fault's own rule, on the rebuilt value, and anything else
    that differs fails."""
    entries = [e for e in f.run.get('allowed') or () if e['stage'] == f.stage and e['fault'] != RUNS_FAULT]
    for p in sorted(p for p in set(rebuilt) | set(f.plugin) if inside(p)):
        if p in rebuilt and p in f.plugin and same(rebuilt[p], f.plugin[p]):
            continue
        field = Field(f.stage, p, rebuilt, f.plugin, f.births, f.context_codes, f.facts, f.run, f.request, f.payload, f.check,
                      f.tool_stages, f.own_stages)
        if not any(field.generic in e['paths'] and RULES[e['fault']](field) and (e['fault'] != CONTEXT_FAULT or context_value_holds(field))
                   for e in entries):
            return False
    return True


CONTEXT_FAULT = 'context-9-to-13'


def decoded(f, code, raw):
    """What the decoder writes for a coded result of parameter `code` whose raw text is `raw`
    (`result_item` in `src/request.rs:414-437`): the description of the comment of the parameter's
    context and the trimmed raw text, when the dictionary holds one that is not blank, trimmed;
    else the raw text, trimmed. None when the dictionary gives the parameter no context."""
    d = f.run.get('dictionary') or {}
    context = (d.get('contexts') or {}).get(sql_key(code), -1)
    if context == -1:
        return None
    text = js_trim(raw.replace('\0', ''))
    found = (d.get('comments') or {}).get((context, sql_key(js_trim(raw).replace('\0', ''))))
    return js_trim(found.replace('\0', '')) if found is not None and js_trim(found) else text


def context_value_holds(f):
    """Inside the runs gate a difference `context-9-to-13` allows must be the decoder's own: the
    tool's side, rebuilt, holds the result's raw code undecoded, and the plugin's the text
    `decoded` gives for it from the dictionary, or where the dictionary holds no comment for the
    code, the raw code itself, which is then no difference. Only a coded result's value text
    passes: in the observations its `value` and `valueStr`; in the payload its `result_value`, its
    `raw_result.raw_value` (the raw code, kept now that the value text differs) and its
    `numeric_value` (the number each text reads as); in FHIR the coded value's `display` and
    `text`. A result of a numeric type, and any other path the context rule lists, is refused."""
    spec = RESULT_ITEM.get(f.stage)
    m = spec[0].match(f.path) if spec else None
    code = code_of(f)
    if m is None or code is None:
        return False
    item, rest = m[0], f.path[len(m[0]):]
    at = lambda k: f.tool.get(item + k, MISSING)
    if f.stage == 'observations':
        raw, numeric = at('.rawValue'), isinstance(at('.type'), str) and len(at('.type')) == 1 and ord(at('.type')) in NUMERIC_TYPES
        want = decoded(f, code, raw) if isinstance(raw, str) and not numeric else None
        return rest in ('.value', '.valueStr') and want is not None and f.a == js_trim(raw) and f.b == want
    if f.stage == 'payload':
        # The tool keeps the raw text only where it is not the value text (`lab_results` in
        # `src/payload_results.rs:315-317`), so a code padded in its slot keeps its raw text there.
        text, kept = at('.result_value'), at('.raw_result.raw_value')
        raw = text if kept is MISSING else kept
        if not isinstance(text, str) or not isinstance(raw, str) or at('.raw_result.disa_type_code') in NUMERIC_TYPES:
            return False
        want = decoded(f, code, raw)
        if want is None or want == text or text != js_trim(raw.replace('\0', '')):
            return False
        if rest == '.result_value':
            return f.b == want
        if rest == '.raw_result.raw_value':
            return f.a is MISSING and f.b == raw
        if rest == '.numeric_value':
            return same(f.a, parse_number(text)) and same(f.b, parse_number(want))
        return False
    if f.stage == 'fhir':
        raw = at('.valueCodeableConcept.coding[0].code')
        want = decoded(f, code, raw) if isinstance(raw, str) else None
        return rest in ('.valueCodeableConcept.coding[0].display', '.valueCodeableConcept.text') and want is not None and f.a == raw and f.b == want
    return False


def parse_number(text):
    """`parse_number` in `src/observations.rs:97-123`: JavaScript's `Number` of a trimmed text,
    None for an empty text, `Infinity`, NaN or a number that is not finite."""
    t = js_trim(text)
    if not t:
        return None
    base = {'0x': 16, '0o': 8, '0b': 2}.get(t[:2].lower())
    if base is not None:
        return float(int(t[2:], base)) if RADIX_DIGITS[base].fullmatch(t[2:]) else None
    unsigned = t[1:] if t[:1] in ('+', '-') else t
    if not UNSIGNED_DECIMAL.fullmatch(unsigned):
        return None
    n = float(t)
    return n if n not in (float('inf'), float('-inf')) else None


# `is_unsigned_decimal` and `digits_value` in `src/observations.rs:50-95`.
UNSIGNED_DECIMAL = re.compile(r'(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?', re.ASCII)
RADIX_DIGITS = {16: re.compile(r'[0-9a-fA-F]+', re.ASCII), 8: re.compile(r'[0-7]+', re.ASCII), 2: re.compile(r'[01]+', re.ASCII)}


class Recompute:
    """The kept and dropped runs of one request under both rules. `tool_kept` and `tool_dropped` are
    the old rule's, equal to the tool's own lists; `kept` and `dropped` the plugin's rule's. `old`
    and `new` link a run to its order under each rule. `moved` holds each order whose kept runs
    differ between the two, and `counts` the plugin's kept items linked to each order. `obs` is
    the items the plugin's `flatten` keeps, `tool_obs` those the tool's kept (`tool_flatten_keeps`):
    the plugin keeps a result "Information missing" too (A22)."""

    def __init__(self, obs, tool_kept, tool_dropped, kept, dropped, old, new, tool_obs=None):
        self.obs, self.tool_kept, self.tool_dropped, self.kept, self.dropped = obs, tool_kept, tool_dropped, kept, dropped
        self.tool_obs = obs if tool_obs is None else tool_obs
        self.old, self.new = old, new

        def by_order(items, links):
            out = {}
            for o in items:
                obr = links.obr(o['panelCode'], o['panelIndex'])
                if obr is not None:
                    out.setdefault(obr, set()).add((o['panelCode'],) + run_of(o))
            return out

        was, now = by_order(tool_kept, old), by_order(kept, new)
        self.moved = {obr for obr in set(was) | set(now) if was.get(obr) != now.get(obr)}
        self.counts = collections.Counter(new.obr(o['panelCode'], o['panelIndex']) for o in kept)


def runs_recompute(f):
    """The `Recompute` of the request, or None when the tool's observations stage cannot be read,
    or when the old rule on its own full list does not give its own kept and dropped lists."""
    if 'runs' not in f.facts.cache:
        f.facts.cache['runs'] = recompute_runs(f)
    return f.facts.cache['runs']


def recompute_runs(f):
    return recompute_runs_why(f)[0]


def recompute_runs_why(f):
    """(`Recompute`, 'reproduced'), or (None, why) as a code: `no_tool_lists` (the tool's stage has
    no `all`, `kept` and `superseded` lists), `unreadable_item`, `unranked_code` (a dropped run's
    code is not in the tool's own dropped list), `tool_kept_differs` or `tool_dropped_differs` (the
    tool's rule on its own full list does not give that list). `--explain` prints the code."""
    stage = (f.tool_stages or {}).get('observations')
    if not isinstance(stage, dict) or not all(isinstance(stage.get(k), list) for k in ('all', 'kept', 'superseded')):
        return None, 'no_tool_lists'
    try:
        # Each side's own `flatten`: the tool's drops a result "Information missing", the
        # plugin's keeps it (A22).
        tool_obs = [o for o in stage['all'] if tool_flatten_keeps(o)]
        obs = [o for o in stage['all'] if flatten_keeps(o)]
        old = OrderLinks(f.facts.orders, f.facts.runs, False)
        new = OrderLinks(f.facts.orders, f.facts.runs, True)
        tool_kept, tool_dropped = supersede_obs(tool_obs, lambda o: (o['panelCode'],))
        kept, dropped = supersede_obs(obs, lambda o: (o['panelCode'], new.position(o['panelCode'], o['panelIndex'])))
    except (TypeError, KeyError, AttributeError):
        return None, 'unreadable_item'
    # The dropped runs are sorted by test code as Node's `localeCompare` orders it, then by index.
    # The plugin's dropped runs are some of the tool's, so the tool's own list gives the order of
    # the codes.
    rank = {}
    for i, s in enumerate(stage['superseded']):
        if isinstance(s, dict):
            rank.setdefault(s.get('panelCode'), i)
    if any(s['panelCode'] not in rank for s in tool_dropped + dropped):
        return None, 'unranked_code'
    ordered = lambda items: sorted(items, key=lambda s: (rank[s['panelCode']], s['panelIndex']))
    if not same_json(tool_kept, stage['kept']):
        return None, 'tool_kept_differs'
    if not same_json(ordered(tool_dropped), stage['superseded']):
        return None, 'tool_dropped_differs'
    return Recompute(obs, tool_kept, ordered(tool_dropped), kept, ordered(dropped), old, new, tool_obs), 'reproduced'


# The site's test-record header (`TANZANIA` in `src/site.rs:107-114`), bytes 0 to 79: the
# reviewer's initials at 77 to 79, the reviewed time a long date and time at 21, the analysis time
# one at 15, the analyzer code at 56 to 60 and the tester's initials at 74 to 76. `end` is
# exclusive.
HEADER_SLOTS = {'tanzania': {'reviewer': (77, 80), 'reviewed_at': 21, 'analysis_at': 15, 'analyzer': (56, 61), 'tester': (74, 77)}}


def run_iterations(rows):
    """Every `tests` row as `status_by_obr` in `src/payload.rs` (:364-376) sees it: (test code,
    index, datestamp, header). The code and index are `run_key`'s (`run_keys_of`), the datestamp
    the `DATESTAMP` text with `Z` added (`as_utc` in `src/request.rs`) or None, and the header the
    first 80 bytes of `TESTDATA_STATUS` (`test_header` in `src/records.rs`), empty when the column
    is not text, None when it does not decode."""
    tests = rows.get('tests') if isinstance(rows, dict) else None
    out = []
    for row in tests if isinstance(tests, list) else []:
        if not isinstance(row, dict):
            continue
        (code, index), = run_keys_of({'tests': [row]})
        stamp = row.get('DATESTAMP')
        blob = row.get('TESTDATA_STATUS')
        try:
            header = base64.b64decode(blob)[:80] if isinstance(blob, str) else b''
        except ValueError:
            header = None
        out.append((code, index, stamp + 'Z' if isinstance(stamp, str) else None, header))
    return out


def header_initials(header, slot):
    """`initials_at` in `src/payload.rs:301-309`: the slot's bytes with NUL dropped, then trimmed.
    Empty is none."""
    return js_trim(''.join(chr(b) for b in header[slot[0]:slot[1]] if b != 0)) or None


def header_time(header, at):
    """`header_long_datetime` in `src/payload.rs:262-280`, printed as `local_iso` (:312-314): the
    long date at `at` (day, month, year low byte, year high byte, a year 0 to 99 read as 1900 to
    1999, JavaScript's rollover), a year 2000 to 2100 only, then minute and hour; an hour above
    23, a minute above 59, or 00:00 is none. Returns `YYYY-MM-DDTHH:MM:00`, the year not padded,
    or None."""
    b = header[at:at + 4]
    if len(b) != 4 or all(x in (0, 0x20) for x in b):
        return None
    year = b[2] + b[3] * 256
    y, m0, d, _, _ = js_build(1900 + year if 0 <= year <= 99 else year, b[1] - 1, b[0], 0, 0)
    if not 2000 <= y <= 2100 or len(header) < at + 6:
        return None
    minute, hour = header[at + 4], header[at + 5]
    if hour > 23 or minute > 59 or (hour == 0 and minute == 0):
        return None
    return f'{y}-{m0 + 1:02d}-{d:02d}T{hour:02d}:{minute:02d}:00'


def iteration_later(a, b):
    """`is_later` in `src/payload.rs:338-343`: the later datestamp, none being earliest, then the
    higher index."""
    if a[2] != b[2]:
        return (a[2] is not None, a[2] or '') > (b[2] is not None, b[2] or '')
    return a[1] > b[1]


def iteration_first(a, b):
    """`is_first_run` in `src/payload.rs:346-355`: the lower index, then the earlier datestamp,
    none being latest."""
    if a[1] != b[1]:
        return a[1] < b[1]
    return a[2] is not None and (b[2] is None or a[2] < b[2])


# The paths of a lab request that its order's runs give (`lab_requests` in `src/payload.rs`).
ORDER_PATHS = ['.result_status', '.analysis_at', '.authorised_at', '.tested_by', '.authorised_by',
               '.source_payload.request_facts.analyzer_code', '.source_payload.request_facts.rejection_code',
               '.source_payload.request_facts.rejection_reason']


def order_facts(f, links, kept, everything):
    """Per order of the registration, the lab request fields its runs give, keyed by
    `ORDER_PATHS`, as `status_by_obr` (`src/payload.rs:364-437`), `rejections` (:566-586) and
    `lab_requests` (:709-711, :740-759) work them out, under `links`. `kept` is the kept
    observation list, `everything` the full one (`observations.all`). Every run of the request is
    an iteration, linked by its index with 100 taken off once more (A14), the winner the latest
    linked run and the first the lowest. An order holding a coded rejection (RJREA, first per
    order) is `X`; one with no kept observation `I`; else `F` with the winner's reviewed time when
    its header holds reviewer initials, `R` when not. The analysis time is the first run's, the
    analyzer code, tester and reviewer the winner's, the two people named by the users dictionary.
    None when the site's header is not known, the dictionary cannot be read, or a header does not
    decode."""
    site = HEADER_SLOTS.get(f.run.get('site'))
    users = (f.run.get('dictionary') or {}).get('users')
    iterations = f.facts.iterations
    if site is None or users is None or any(it[3] is None for it in iterations):
        return None
    winner, first = {}, {}
    for it in iterations:
        obr = links.obr(it[0], base_index(it[1]))
        if obr is None:
            continue
        if obr not in winner or iteration_later(it, winner[obr]):
            winner[obr] = it
        if obr not in first or iteration_first(it, first[obr]):
            first[obr] = it
    counts = collections.Counter(links.obr(o['panelCode'], o['panelIndex']) for o in kept)
    rejected = {}
    for o in everything:
        if o['paramCode'] != 'RJREA' or (js_trim(o['rawValue']) == '' and js_trim(o['valueStr']) == ''):
            continue
        obr = links.obr(o['panelCode'], o['panelIndex'])
        if obr is not None and obr not in rejected:
            # The reason is the trimmed text, or `String(n)` of a number, which `valueStr` holds.
            rejected[obr] = (js_trim(o['rawValue']), js_trim(o['value']) if isinstance(o['value'], str) else o['valueStr'])
    person = lambda initials: None if initials is None else users.get(js_trim(initials), initials)
    out = {}
    for obr in range(1, len(f.facts.orders) + 1):
        w, h = winner.get(obr), first.get(obr)
        at = lambda it, name: header_initials(it[3], site[name]) if it is not None else None
        reviewer = at(w, 'reviewer')
        if obr in rejected:
            status, authorised = 'X', None
        elif counts.get(obr, 0) == 0:
            status, authorised = 'I', None
        elif reviewer is not None:
            status, authorised = 'F', header_time(w[3], site['reviewed_at'])
        else:
            status, authorised = 'R', None
        code, reason = rejected.get(obr, ('', ''))
        out[obr] = dict(zip(ORDER_PATHS, [
            status,
            header_time(h[3], site['analysis_at']) if h is not None else None,
            authorised,
            person(at(w, 'tester')),
            person(reviewer),
            at(w, 'analyzer') or MISSING,
            code or MISSING,
            reason or MISSING,
        ]))
    return out


def sir(o):
    """`sir` in `src/payload_results.rs:120-127`: the raw text trimmed and upper-cased, when S, I or R."""
    s = js_trim(o['rawValue']).upper()
    return s if s in ('S', 'I', 'R') else None


# The organism classes of a description, in order, the first that matches winning, else
# bacteria: the tool's (`classify` in the toolchain's `codebook.ts:46-91`), where a fungus or
# parasite stem must end a word, and the plugin's (`classify` in `src/codebook.rs:146-182`), where
# it need not (`organism-stems`). A space is JavaScript's `\s`, the set `js_trim` strips.
TOOL_FUNGUS = ('candida|cryptoc|aspergillus|fusarium|trichoph|microsporum|histoplasm|mucor|yeast|fungi|mould|mold|absidia|acremonium|'
               'alternaria|bipolaris|curvularia|exophiala|geotrichum|hansenula|madurella|malassezia|phialophora|pichia|rhizopus|'
               'rhodotorula|sporothrix|torulopsis')
TOOL_PARASITE = 'plasmodi|trypanos|leishman|schistos|filari|giardia|entamoeba|cryptosporid|toxoplasm|trichomon|ascaris|strongyl|hookworm|hymenolep|taenia|necator|enterobi'


def organism_classes(stem_end):
    """The class patterns, a stem followed by `stem_end`."""
    space = f'[{JS_SPACE}]*'
    flags = re.I | re.ASCII
    return [
        (re.compile(rf'^no\b|^nogrowth\b|\b(?:normal{space}flora|sterile)\b', flags), 'none'),
        (re.compile(rf'\bgram{space}(?:positive|negative)\b', flags), 'bacteria'),
        (re.compile(r'\bnegative\b', flags), 'none'),
        (re.compile(rf'\b(?:{TOOL_FUNGUS}){stem_end}', flags), 'fungus'),
        (re.compile(rf'\b(?:{TOOL_PARASITE}){stem_end}', flags), 'parasite'),
    ]


TOOL_CLASSES, PLUGIN_CLASSES = organism_classes(r'\b'), organism_classes('')
NO_GROWTH_CODES = {'NBG', 'NF', 'NG', 'NFLO', 'NORGS', 'NOR'}


def organism_type(code, organisms, classes):
    """`organismCategory` of an organism code under `classes`: the class of its description in
    the dictionary, none when that is empty being bacteria, and a no-growth code where that says
    bacteria (`codebook.ts:290-301`, `organism_category` in `src/codebook.rs:329-339`)."""
    d = js_trim(organisms.get(code) or '')
    found = next((cls for pattern, cls in classes if pattern.search(d)), 'bacteria') if d else 'bacteria'
    return 'none' if found == 'bacteria' and code.upper() in NO_GROWTH_CODES else found


def tool_organism_type(code, organisms):
    """The tool's class of an organism code."""
    return organism_type(code, organisms, TOOL_CLASSES)


def isolates_of(f, links, kept, named):
    """`isolates` in `src/payload_results.rs:182-232`, without the fields of the request
    (`patient_age_days`, `patient_sex`, `ward`): one per kept observation that is not
    documentation, of parameter ORGS with a value text, linked to an order, by run index then slot,
    numbered from 1. The code is the raw text trimmed, else the value text. The display is the
    value text trimmed, else the organism's description, and the organism's type: both read from
    `named`, the tool's own isolates by code, as the code book gives the same for a code. A code
    no tool isolate names takes its description from the dictionary's organisms and the type the
    tool's own classes give it (`tool_organism_type`), as the tool would have written it. None
    when an observation's documentation cannot be told."""
    orgs = []
    for o in kept:
        doc = is_documentation(o, f)
        if doc is None:
            return None
        obr = links.obr(o['panelCode'], o['panelIndex'])
        if not doc and o['paramCode'] == 'ORGS' and o['valueStr'] != '' and obr is not None:
            orgs.append((o, obr))
    orgs.sort(key=lambda t: (t[0]['panelIndex'], t[0]['orderIndex']))
    out = []
    for i, (o, obr) in enumerate(orgs, 1):
        code = js_trim(o['rawValue']) or o['valueStr']
        text = js_trim(o['value']) if isinstance(o['value'], str) else ''
        if code in named:
            display, kind_of = named[code]
        else:
            organisms = f.run['dictionary']['organisms']
            display, kind_of = organisms.get(code), tool_organism_type(code, organisms)
        out.append({
            'isolate_index': i, 'obr_set_id': obr, 'source_test_code': o['panelCode'],
            'organism_code': {'system_id': 'DEFAULT_ORG', 'concept_code': code, 'display_name': text or display, 'concept_class': 'organism', 'datatype': 'coded'},
            'organism_type': kind_of, 'isolate_number': str(i), 'serotype': None,
            'ward_type': None, 'origin': None, 'beta_lactamase': None, 'esbl': None, 'carbapenemase': None,
            'mrsa_screen': None, 'inducible_clinda': None, 'custom_fields': None,
            'raw_result': {'panel_index': o['panelIndex'], 'order_index': o['orderIndex']},
        })
    return out


def nearest_isolate(panel_index, isolates):
    """`nearest_isolate` in `src/payload_results.rs:158-173`: the isolate with growth (a type that
    is not `none`) whose run is nearest, on a tie the lower run, the first on an equal pair."""
    best = None
    for iso in isolates:
        if iso['organism_type'] == 'none':
            continue
        run, delta = iso['raw_result']['panel_index'], abs(iso['raw_result']['panel_index'] - panel_index)
        if best is None or delta < best[2] or (delta == best[2] and run < best[0]):
            best = (run, iso['isolate_index'], delta)
    return None if best is None else best[1]


def result_isolate(o, isolates, f):
    """A lab result's `isolate_index` (`lab_results` in `src/payload_results.rs:291-297`): an ORGS
    result's own isolate, an antibiotic's with S, I or R the nearest isolate, else none."""
    if o['paramCode'] == 'ORGS':
        return next((iso['isolate_index'] for iso in isolates if iso['raw_result']['panel_index'] == o['panelIndex'] and iso['raw_result']['order_index'] == o['orderIndex']), None)
    if o['paramCode'] in f.run['dictionary']['antibiotic'] and sir(o) is not None:
        return nearest_isolate(o['panelIndex'], isolates)
    return None


def js_string(n):
    """JavaScript's `String(n)` of a finite number: a whole number below 1e21 with no point, a
    fraction in fixed notation down to 1e-6, else `<digits>e+<n>` or `<digits>e-<n>`."""
    r = repr(float(n))
    if float(n).is_integer() and abs(n) < 1e21:
        return str(int(n))
    if 'e' not in r:
        return r
    mantissa, exp = r.split('e')
    e = int(exp)
    if -7 < e < 21:
        return format(decimal.Decimal(r), 'f')
    return f'{mantissa.removesuffix(".0")}e{"+" if e > 0 else "-"}{abs(e)}'


def test_method(units):
    """`test_method` in `src/payload_results.rs:130-139`."""
    u = units.lower()
    return 'MIC' if u and 'mm' not in u and ('mg' in u or 'ug' in u or '\u00b5g' in u) else 'DISK'


def tests_of(f, links, kept, isolates):
    """`susceptibility_tests` in `src/payload_results.rs:351-387`: one per kept observation that
    is not documentation, of an antibiotic parameter, with S, I or R as its raw text, linked to an
    order, in observation order. Its isolate is the nearest isolate of `isolates`, and its
    description and units are the parameter's in the dictionary (`dictionary_facts`). None when an
    observation's documentation cannot be told."""
    params = f.run['dictionary']['params']
    out = []
    for o in kept:
        doc = is_documentation(o, f)
        if doc is None:
            return None
        s, obr = sir(o), links.obr(o['panelCode'], o['panelIndex'])
        if doc or o['paramCode'] not in f.run['dictionary']['antibiotic'] or s is None or obr is None:
            continue
        description, units = params.get(o['paramCode'], (None, ''))
        v = o['value']
        numeric = v if kind(v) == 'number' else parse_number(v) if isinstance(v, str) else None
        out.append({
            'isolate_index': nearest_isolate(o['panelIndex'], isolates), 'obr_set_id': obr, 'source_test_code': o['panelCode'],
            'antibiotic_code': {'system_id': 'DEFAULT_ABX', 'concept_code': o['paramCode'], 'display_name': description, 'concept_class': 'antibiotic', 'datatype': 'coded'},
            'test_method': test_method(units), 'disk_potency': None, 'result_raw': o['valueStr'], 'result_numeric': numeric,
            'susceptibility_value': s, 'quantitative_value': None if numeric is None else js_string(numeric),
            'guideline': 'CLSI', 'guideline_version': None,
            'raw_result': {'units': units, 'panel_index': o['panelIndex'], 'decoded_value': o['valueStr']},
        })
    return out


class OrderFacts:
    """What each order's runs give under both rules: `tool` and `now` are `order_facts` per order,
    `tool_isolates` and `isolates` the isolates without the request's fields, `tool_tests` and
    `tests` the susceptibility tests. The tool's side equals the tool's own payload. `moved` is
    every order whose kept runs or whose lab request fields differ between the two."""

    def __init__(self, tool, now, tool_isolates, isolates, moved, tool_tests=(), tests=()):
        self.tool, self.now, self.tool_isolates, self.isolates, self.moved = tool, now, tool_isolates, isolates, moved
        self.tool_tests, self.tests = list(tool_tests), list(tests)


def without_request_fields(iso):
    return {k: v for k, v in iso.items() if k not in ('.patient_age_days', '.patient_sex', '.ward')}


def runs_orders(f, r):
    """The `OrderFacts` of the request, or None when they cannot be worked out, or when the tool's
    rule does not give the tool's own lab request fields and isolates (`tool_payload_holds`)."""
    if 'orders' not in f.facts.cache:
        f.facts.cache['orders'] = orders_of(f, r)
    return f.facts.cache['orders']


def orders_of(f, r):
    return orders_of_why(f, r)[0]


def orders_of_why(f, r):
    """(`OrderFacts`, 'reproduced'), or (None, why) as a code: `no_tool_payload`, `no_dictionary`,
    `unreadable_item`, `no_header` (the site has no header slots here, or a header does not
    decode), `isolates_not_worked_out` (an observation's documentation cannot be told),
    `tool_orders_differ`, `tool_order_fields_differ`, `tool_isolates_differ` or
    `tool_tests_differ` (the tool's rule does not give the tool's own lab requests, their run
    fields, its isolates or its susceptibility tests). `--explain` prints the code."""
    pay = (f.tool_stages or {}).get('payload')
    if not isinstance(pay, dict):
        return None, 'no_tool_payload'
    if f.run.get('dictionary') is None:
        return None, 'no_dictionary'
    flat = flatten(pay, '', {})
    everything = f.tool_stages['observations']['all']
    try:
        tool = order_facts(f, r.old, r.tool_kept, everything)
        now = order_facts(f, r.new, r.kept, everything)
        named = {}
        for iso in pay.get('isolates') or []:
            c = iso['organism_code']
            named.setdefault(c['concept_code'], (c['display_name'], iso['organism_type']))
        tool_isolates = isolates_of(f, r.old, r.tool_kept, named)
        isolates = isolates_of(f, r.new, r.kept, named)
        tool_tests = tests_of(f, r.old, r.tool_kept, tool_isolates) if tool_isolates is not None else None
        tests = tests_of(f, r.new, r.kept, isolates) if isolates is not None else None
    except (TypeError, KeyError, AttributeError):
        return None, 'unreadable_item'
    if tool is None or now is None:
        return None, 'no_header'
    if tool_isolates is None or isolates is None or tool_tests is None or tests is None:
        return None, 'isolates_not_worked_out'
    rows = findings(flat, '.lab_requests')
    if [x.get('.obr_set_id') for x in rows] != list(tool):
        return None, 'tool_orders_differ'
    for x in rows:
        if not all(same(x.get(p, MISSING), tool[x['.obr_set_id']][p]) for p in ORDER_PATHS):
            return None, 'tool_order_fields_differ'
    if not same_items([without_request_fields(x) for x in findings(flat, '.isolates')], [flatten(i, '', {}) for i in tool_isolates]):
        return None, 'tool_isolates_differ'
    if not same_items(findings(flat, '.susceptibility_tests'), [flatten(t, '', {}) for t in tool_tests]):
        return None, 'tool_tests_differ'
    moved = set(r.moved) | {obr for obr in now if any(not same(now[obr][p], tool[obr][p]) for p in ORDER_PATHS)}
    return OrderFacts(tool, now, tool_isolates, isolates, moved, tool_tests, tests), 'reproduced'


def js_number_text(n):
    """`String(n)` for a run index: a whole number without a point."""
    return str(int(n)) if float(n).is_integer() else repr(float(n))


def superseded_finding(s, description):
    """The `panel_iterations_superseded` finding of one dropped run (`superseded_iterations` in
    `src/audit.rs`), flat. `description` is the panel's description, read from the tool's own
    finding of that panel."""
    n = s['observationCount']
    return flatten({
        'class': SUPERSEDED_CLASS, 'severity': 'info',
        'message': f'Panel "{s["panelCode"]}" iteration {js_number_text(s["panelIndex"])} ({n} observation{"" if n == 1 else "s"}) was superseded by iteration {js_number_text(s["supersededBy"])}.',
        'panel_code': s['panelCode'], 'panel_index': s['panelIndex'],
        'details': {'superseded_by_panel_index': s['supersededBy'], 'observation_count': n, 'panel_description': description},
    }, '', {})


MISMATCH_CLASS = 'panel_specimen_mismatch'
# The tool's message for a panel whose specimen kind disagrees and that has results
# (`detectPanelSpecimenMismatch` in the toolchain's `detector.ts:165`).
TOOL_MISMATCH = ('Panel "{}" implies {} but the recorded specimen "{}" is {}; the panel has {} resulted observation(s), so the test was '
                 'performed \u2014 likely DISA\'s single-specimen-per-request limitation. Migrating with the recorded specimen.')


def recounted(item, r):
    """A tool's `panel_specimen_mismatch` finding with its panel's kept observations counted
    again under the plugin's rule (`panel_specimen_mismatch` in `src/audit.rs:179-204`), in the
    tool's own words, so the message's wording stays the rule of `neutral-messages`. A panel the
    plugin keeps more of has results, so the finding is corroborated, a warning, and carries the
    tool's message for that. None when the tool's count is not its own kept count of the panel."""
    code = item.get('.panel_code')
    old = sum(1 for o in r.tool_kept if o['panelCode'] == code)
    new = sum(1 for o in r.kept if o['panelCode'] == code)
    if not same(item.get('.details.observation_count'), old):
        return None
    if new == old:
        return item
    length = lambda name: int(item[name]) if kind(item.get(name)) == 'number' else 0
    words = [[item.get(f'.details.{name}[{i}]') for i in range(length(f'.details.{name}[#len]'))] for name in ('panel_kinds', 'specimen_kinds')]
    texts = [item.get('.details.panel_description'), item.get('.details.specimen_description')]
    if not all(isinstance(w, str) for w in words[0] + words[1] + texts):
        return None
    out = dict(item, **{'.details.observation_count': new, '.details.corroborated': True, '.severity': 'warn'})
    out['.message'] = TOOL_MISMATCH.format(texts[0], '/'.join(words[0]), texts[1], '/'.join(words[1]), new)
    return out


def runs_expected_findings(tool, r):
    """The tool's finding list with its dropped-run findings replaced, where they stood, by those
    of the plugin's dropped runs, and each `panel_specimen_mismatch` finding counted again
    (`recounted`). None when the tool's dropped-run findings are not one block, or are not exactly
    the findings of the tool's own dropped list, or a count is not the tool's own."""
    at = [i for i, x in enumerate(tool) if x.get('.class') == SUPERSEDED_CLASS]
    if at and at != list(range(at[0], at[0] + len(at))):
        return None
    described = {tool[i].get('.panel_code'): tool[i].get('.details.panel_description') for i in at}
    if not same_items([tool[i] for i in at], [superseded_finding(s, described.get(s['panelCode'])) for s in r.tool_dropped]):
        return None
    start = at[0] if at else len(tool)
    out = tool[:start] + [superseded_finding(s, described[s['panelCode']]) for s in r.dropped] + tool[start + len(at):]
    out = [recounted(x, r) if x.get('.class') == MISMATCH_CLASS else x for x in out]
    return None if any(x is None for x in out) else out


def runs_findings_hold(f, r):
    """The plugin's finding list against `runs_expected_findings`: each finding that differs from
    it, or that the plugin adds at its end, is the change the rule of another fault allows for it,
    decided on the expected finding (`older_rules_allow`), and nothing else differs. Each side's
    worst severity is the worst of its own list. The audit's `scanned_observations` is the count of
    kept observations on each side. In the payload the `data_quality` block is there exactly when
    the plugin has a finding, and its `audited_at` is the tool's, or the `now` of run.json where
    the tool has none."""
    base = FINDING_LISTS[f.stage]
    tool, full = findings(f.tool, base), findings(f.plugin, base)
    want = runs_expected_findings(tool, r)
    if want is None:
        return False
    rebuilt = replaced(f.tool, base, want, holds_list(f.plugin, base))
    if not older_rules_allow(f, rebuilt, lambda p: under(p, base)):
        return False
    for side, items in ((f.tool, tool), (f.plugin, full)):
        shown = side.get(SEVERITY_PATHS[f.stage], MISSING)
        if (None if absent(shown) else shown) != worst(items):
            return False
    if f.stage == 'audit':
        return same(f.tool.get('.scanned_observations', MISSING), len(r.tool_kept)) and same(f.plugin.get('.scanned_observations', MISSING), len(r.kept))
    if has_block(f.plugin) != bool(full):
        return False
    stamp = f.plugin.get('.data_quality.audited_at', MISSING)
    return not full or (same(stamp, f.tool.get('.data_quality.audited_at')) if has_block(f.tool) else stamp == f.now)


def is_documentation(o, f):
    """`is_documentation` in `src/payload.rs`: the panel is a form panel of the site, or the
    parameter a questionnaire item. None when the site or the dictionary is not known."""
    panels, dictionary = DOC_PANELS.get(f.run.get('site')), f.run.get('dictionary')
    if panels is None or dictionary is None:
        return None
    return o['panelCode'] in panels or o['paramCode'] in dictionary['questionnaire']


def result_skeleton(o, obr, number):
    """What a lab result of a kept observation must hold (`lab_results` in
    `src/payload_results.rs`): its test code, order, number within its run, parameter code, type
    byte, and raw text where it differs from the value text. The value text where no limit
    censored it."""
    raw = o['rawValue'] if o['rawValue'] != '' and o['rawValue'] != o['valueStr'] else MISSING
    return (o['panelCode'], obr, number, o['paramCode'], ord(o['type']), raw, js_trim(o['valueStr']) or None)


def result_of(x):
    """The same as `result_skeleton` for a flat lab result of the plugin's payload."""
    value = x.get('.result_value', MISSING)
    if x.get('.raw_result.numeric_comparator') in ('<', '>'):
        value = 'censored' if isinstance(value, str) and value.startswith(x['.raw_result.numeric_comparator'] + ' ') else MISSING
    return (x.get('.source_test_code'), x.get('.obr_set_id'), x.get('.obx_set_id'), x.get('.observation_code.concept_code'),
            x.get('.raw_result.disa_type_code'), x.get('.raw_result.raw_value', MISSING), value)


def request_isolates(isolates, flat):
    """The isolates of `isolates_of` with the request's fields of one side's payload: the first lab
    request's sex and ward (`isolates` in `src/payload_results.rs:192-194`). Its age is left to
    the rules of the date of birth, and must only be one value on every isolate."""
    sex = flat.get('.lab_requests[0].sex')
    ward = flat.get('.lab_requests[0].source_payload.ward')
    return [flatten(dict(iso, patient_sex=sex, ward=ward), '', {}) for iso in isolates]


def runs_results_hold(f, r, o):
    """The lab requests, results, isolates and susceptibility tests of the payload.

    The two sides hold the same orders in the same order, and every lab request's fields that its
    order's runs give (`ORDER_PATHS`) are exactly the plugin's rule's (`order_facts`), whether or
    not they differ from the tool's. Every result is, one for one, a kept observation of the
    recompute that links to an order and is not documentation: its test code, order, number in
    its run, parameter code and type byte, and the isolate `result_isolate` gives it. Against
    that the results are rebuilt: a result of an order that did not move (`OrderFacts.moved`) is
    the tool's, in order, but for `isolate_index`; one of an order that moved is the plugin's with
    the raw text and value text of its kept observation, the tool's values (a result a limit
    censored keeps its limit). The isolates are the plugin's rule's (`isolates_of`), with the
    request's sex and ward, one age on all, and the plugin's own class of each organism (which
    the plugin's isolate must hold exactly), and the susceptibility tests the plugin's rule's
    (`tests_of`). Where the plugin differs from the rebuilt results, isolates or tests, the rule of
    another fault must allow it (`older_rules_allow`)."""
    preq, treq = findings(f.plugin, '.lab_requests'), findings(f.tool, '.lab_requests')
    if [x.get('.obr_set_id') for x in preq] != list(o.now) or [x.get('.obr_set_id') for x in treq] != list(o.now):
        return False
    for p in preq:
        if not all(same(p.get(path, MISSING), o.now[p['.obr_set_id']][path]) for path in ORDER_PATHS):
            return False
    tres, pres = findings(f.tool, '.lab_results'), findings(f.plugin, '.lab_results')
    linked = []
    for ob in r.kept:
        obr = r.new.obr(ob['panelCode'], ob['panelIndex'])
        doc = is_documentation(ob, f)
        if doc is None:
            return False
        if obr is not None and not doc:
            linked.append((ob, obr))
    # A result's test code, order and number in its run name one kept observation, so each is
    # matched by those five fields.
    want = {}
    for ob, obr in linked:
        number = 1 + sum(1 for x, _ in linked if x['panelCode'] == ob['panelCode'] and x['panelIndex'] == ob['panelIndex'] and x['orderIndex'] < ob['orderIndex'])
        t = result_skeleton(ob, obr, number)
        want[t[:5]] = (t[5], t[6], result_isolate(ob, o.isolates, f))
    got = [result_of(x) for x in pres]
    if len(got) != len(want) or len({t[:5] for t in got}) != len(got):
        return False
    still = iter([x for x in tres if x.get('.obr_set_id') not in o.moved])
    rebuilt = []
    for x, t in zip(pres, got):
        if t[:5] not in want:
            return False
        raw, value, isolate = want[t[:5]]
        if not same(x.get('.isolate_index', MISSING), isolate):
            return False
        if x.get('.obr_set_id') in o.moved:
            y = {k: v for k, v in x.items() if k != '.raw_result.raw_value'}
            if raw is not MISSING:
                y['.raw_result.raw_value'] = raw
            if t[6] != 'censored':
                y['.result_value'] = value
        else:
            y = next(still, None)
            if y is None:
                return False
            y = {k: v for k, v in y.items() if k != '.isolate_index'}
            if '.isolate_index' in x:
                y['.isolate_index'] = x['.isolate_index']
        rebuilt.append(y)
    if next(still, None) is not None:
        return False
    if not older_rules_allow(f, replaced(f.tool, '.lab_results', rebuilt, holds_list(f.plugin, '.lab_results')), lambda p: under(p, '.lab_results')):
        return False
    plugin_isolates = findings(f.plugin, '.isolates')
    isolates = request_isolates(o.isolates, f.plugin)
    organisms = f.run['dictionary']['organisms']
    for i, x in enumerate(isolates):
        # The age is left to the rules of the date of birth, and is one value on every isolate.
        x.pop('.patient_age_days', None)
        if i < len(plugin_isolates) and '.patient_age_days' in plugin_isolates[i]:
            x['.patient_age_days'] = plugin_isolates[i]['.patient_age_days']
        # The class is the plugin's own of the organism's description (`PLUGIN_CLASSES`), not left
        # to `organism-stems`, which lets any bacterium become a fungus or a parasite.
        x['.organism_type'] = organism_type(x.get('.organism_code.concept_code') or '', organisms, PLUGIN_CLASSES)
    if any(not same(p.get('.organism_type', MISSING), x['.organism_type']) for p, x in zip(plugin_isolates, isolates)):
        return False
    if not older_rules_allow(f, replaced(f.tool, '.isolates', isolates, holds_list(f.plugin, '.isolates')), lambda p: under(p, '.isolates')):
        return False
    if len({json.dumps(x.get('.patient_age_days', MISSING), default=str) for x in plugin_isolates}) > 1:
        return False
    tests = [flatten(t, '', {}) for t in o.tests]
    return older_rules_allow(f, replaced(f.tool, '.susceptibility_tests', tests, holds_list(f.plugin, '.susceptibility_tests')), lambda p: under(p, '.susceptibility_tests'))


def fhir_value_holds(ob, lr):
    """An Observation holds its lab result's value as `observation` in `src/fhir.rs` writes it."""
    if lr.get('numeric_value') is not None:
        return same((ob.get('valueQuantity') or {}).get('value', MISSING), lr['numeric_value'])
    coded = lr.get('coded_value')
    if isinstance(coded, str) and js_trim(coded):
        coding = (ob.get('valueCodeableConcept') or {}).get('coding') or [{}]
        return coding[0].get('code') == js_trim(coded)
    text = next((js_trim(v) for v in (lr.get('result_value'), lr.get('text_value')) if isinstance(v, str) and js_trim(v)), None)
    return ob.get('valueString', None) == text


EXT = 'urn:openldr:ext:'
# The extensions of a ServiceRequest, in the order `request_extensions` in `src/fhir.rs:293-339`
# writes them; the request attributes come last. Those an order's runs give are marked.
SR_EXTENSIONS = [('analysis-time', True), ('registered-by', False), ('tested-by', True), ('request-type', False),
                 ('age-at-request', False), ('analyzer', True), ('rejection', True)]
# The mark of an estimated date of birth as the extension list holds it (`birth-date-estimated`).
MARK_EXTENSION = {
    'url': 'urn:openldr:ext:request-attribute',
    'extension': [{'url': 'code', 'valueCoding': {'system': 'urn:openldr:cs:request-attribute', 'code': MARK_FAULT}}, {'url': 'value', 'valueBoolean': True}],
}


def fhir_text(v):
    """`fhir_text` in `src/text.rs`: trimmed text, none when empty or not text."""
    return js_trim(v) or None if isinstance(v, str) else None


def header_fhir_time(v, tz):
    """`fhir_datetime` in `src/text.rs:172-219` of a time `header_time` writes: a local wall clock
    of a real date, so it gains the site's offset."""
    t = fhir_text(v)
    return None if t is None or tz is None else t + tz


def order_extensions(lr, tz):
    """The ServiceRequest extensions a lab request's run fields give (`request_extensions` in
    `src/fhir.rs:298-336`), by name: the analysis time, the tester, the analyzer code and the
    rejection's code and reason."""
    facts = ((lr.get('source_payload') or {}).get('request_facts') or {})
    out = {}
    analysis = header_fhir_time(lr.get('analysis_at'), tz)
    if analysis is not None:
        out['analysis-time'] = {'url': EXT + 'analysis-time', 'valueDateTime': analysis}
    if fhir_text(lr.get('tested_by')) is not None:
        out['tested-by'] = {'url': EXT + 'tested-by', 'valueString': fhir_text(lr.get('tested_by'))}
    if fhir_text(facts.get('analyzer_code')) is not None:
        out['analyzer'] = {'url': EXT + 'analyzer', 'valueCode': fhir_text(facts.get('analyzer_code'))}
    rejection = []
    if fhir_text(facts.get('rejection_code')) is not None:
        rejection.append({'url': 'code', 'valueCode': fhir_text(facts.get('rejection_code'))})
    if fhir_text(facts.get('rejection_reason')) is not None:
        rejection.append({'url': 'reason', 'valueString': fhir_text(facts.get('rejection_reason'))})
    if rejection:
        out['rejection'] = {'url': EXT + 'rejection', 'extension': rejection}
    return out


def expected_extensions(tool, lr, tz):
    """A ServiceRequest's extension list: the tool's, with the extensions an order's runs give
    replaced, in their places, by those the plugin's own lab request gives."""
    mine = order_extensions(lr, tz)
    names = {EXT + n: n for n, _ in SR_EXTENSIONS}
    out = []
    for name, from_runs in SR_EXTENSIONS:
        if from_runs:
            out += [mine[name]] if name in mine else []
        else:
            out += [e for e in tool if isinstance(e, dict) and e.get('url') == EXT + name]
    return out + [e for e in tool if not (isinstance(e, dict) and e.get('url') in names)]


def service_request_holds(t, p, lr, f):
    """A ServiceRequest whose order's run fields are the plugin's own lab request's: `revoked` for a
    rejected order, else `completed` (`to_request_status` in `src/fhir.rs:195-201`), and its
    extension list `expected_extensions`, with the estimated date of birth's mark added last where
    that fault's gate holds. Its other fields stay in place, so each is left to the rule of its own
    fault."""
    status = 'revoked' if js_trim(lr.get('result_status') or '').upper() == 'X' else 'completed'
    want = expected_extensions(t.get('extension') or [], lr, f.tz)
    got = p.get('extension') or []
    if not (same_json(got, want) or (f.facts.estimated_dob is not None and same_json(got, want + [MARK_EXTENSION]))):
        return False
    return p.get('status') == status


def codeable_of(c):
    """`codeable` in `src/fhir.rs:145-155` of a concept, else `unknown_code` (:158-163)."""
    c = c if isinstance(c, dict) else None
    if c is None or fhir_text(c.get('concept_code')) is None:
        return {'coding': [{'system': 'http://terminology.hl7.org/CodeSystem/data-absent-reason', 'code': 'unknown'}], 'text': 'unknown'}
    system = fhir_text(c.get('system_id'))
    code = {k: v for k, v in (('system', None if system is None else 'urn:openldr:' + system.lower()), ('code', fhir_text(c.get('concept_code'))), ('display', fhir_text(c.get('display_name')))) if v is not None}
    return {'coding': [code], **({'text': code['display']} if 'display' in code else {})}


def leaf_resource(kind_of, index, item, report, root, code):
    """The head every Observation of a payload item carries (`observation`, `isolate` and
    `susceptibility` in `src/fhir.rs:476-487`): its id, status and code, and the report's subject,
    specimen and time, as every Observation here shares them, with `basedOn` its own order."""
    out = {'resourceType': 'Observation', 'id': f'{root}-{kind_of}-{js_number_text(index)}', 'status': 'final', 'code': code}
    if report.get('subject') is not None:
        out['subject'] = report['subject']
    out['basedOn'] = [{'reference': f'ServiceRequest/{root}-obr{js_number_text(item["obr_set_id"])}'}]
    for k, v in (('specimen', (report.get('specimen') or [None])[0]), ('effectiveDateTime', report.get('effectiveDateTime'))):
        if v is not None:
            out[k] = v
    return out


def isolate_resource(iso, report, root, tests):
    """`isolate` in `src/fhir.rs:519-531` of one isolate of the plugin's payload, with `hasMember`
    the susceptibility tests that name it (:666-677)."""
    coding = [{'system': 'http://loinc.org', 'code': '634-6', 'display': 'Bacteria identified'}]
    if fhir_text(iso.get('source_test_code')) is not None:
        coding.append({'system': 'urn:openldr:default_test', 'code': fhir_text(iso.get('source_test_code'))})
    out = leaf_resource('iso', iso['isolate_index'], iso, report, root, {'coding': coding, 'text': 'Bacteria identified'})
    out['valueCodeableConcept'] = codeable_of(iso.get('organism_code'))
    members = [{'reference': f'Observation/{a["id"]}'} for a, s in tests if same(s.get('isolate_index'), iso['isolate_index'])]
    if members:
        out['hasMember'] = members
    return out


INTERPRETATION_SYSTEM = 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation'


def test_resource(s, index, report, root):
    """`susceptibility` in `src/fhir.rs:535-562` of one susceptibility test of a payload, the
    `index`-th."""
    out = leaf_resource('ast', index, s, report, root, codeable_of(s.get('antibiotic_code')))
    if s.get('susceptibility_value') is not None:
        out['interpretation'] = [{'coding': [{'system': INTERPRETATION_SYSTEM, 'code': s['susceptibility_value']}]}]
    if fhir_text(s.get('result_raw')) is not None:
        out['valueString'] = fhir_text(s.get('result_raw'))
    method = s.get('test_method') is not None
    if method:
        out['method'] = {'text': s['test_method']}
    if s.get('result_numeric') is not None:
        label = 'MIC' if s.get('test_method') == 'MIC' else 'Zone diameter'
        out['component'] = [{**({'code': {'text': label}} if method else {}), 'valueQuantity': {'value': s['result_numeric']}}]
    if fhir_text(s.get('guideline')) is not None:
        out['note'] = [{'text': fhir_text(s.get('guideline'))}]
    return out


# The site's form of each form panel (`forms` in `src/site.rs`).
FORMS = {'tanzania': {'ARTID': 'hiv_art_documentation', 'EIDID': 'eid_documentation', 'VLID': 'hiv_vl_documentation'}}


def fhir_id(raw):
    """`fhir_id` in `src/text.rs:92-114`: trimmed, each character that is not an ASCII letter, digit
    or `.` a `-`, a run of `-` one, cut to 64, then `-` trimmed at both ends. None when empty."""
    out, last = '', False
    for c in js_trim(raw):
        c = c if (c.isascii() and c.isalnum()) or c == '.' else '-'
        if c == '-' and last:
            continue
        last = c == '-'
        out += c
    return out[:64].strip('-') or None


def docs_of(f, kept, head):
    """`documentation_resources` in `src/fhir.rs:684-737` of the documentation among `kept`:
    every Questionnaire, then every QuestionnaireResponse, one of each per form in first-seen
    order, a form panel's form being the site's (`FORMS`) and any other panel its own code. Each
    answer is the observation's own value: a number of a numeric type as `valueDecimal`, else its
    value text (`answer_for`), and each item's text the parameter's description in the
    dictionary. `head` gives the patient's id, the `basedOn` and `authored` every response shares.
    None when the site is not known or an observation's documentation cannot be told."""
    forms, params = FORMS.get(f.run.get('site')), f.run['dictionary']['params']
    if forms is None:
        return None
    groups = {}
    for o in kept:
        doc = is_documentation(o, f)
        if doc is None:
            return None
        if doc:
            groups.setdefault(forms.get(o['panelCode'], o['panelCode']), []).append(o)
    questionnaires, responses = [], []
    for form, group in groups.items():
        url = 'urn:openldr:form:' + form
        q = {'resourceType': 'Questionnaire', **({'id': fhir_id(form)} if fhir_id(form) else {}), 'url': url, 'name': form, 'status': 'active'}
        items = []
        for o in group:
            if fhir_text(o['paramCode']) is None:
                continue
            item = {'linkId': o['paramCode']}
            text = fhir_text((params.get(o['paramCode']) or (None,))[0])
            if text is not None:
                item['text'] = text
            if ord(o['type']) in NUMERIC_TYPES and kind(o['value']) == 'number':
                item['answer'] = [{'valueDecimal': o['value']}]
            elif fhir_text(o['valueStr']) is not None:
                item['answer'] = [{'valueString': fhir_text(o['valueStr'])}]
            items.append(item)
        rid = fhir_id(f'{head["patient_id"]}-{form}')
        response = {'resourceType': 'QuestionnaireResponse', **({'id': rid} if rid else {}), 'status': 'completed', 'questionnaire': url,
                    'subject': {'reference': f'Patient/{head["patient_id"]}'}}
        if head['authored'] is not None:
            response['authored'] = head['authored']
        response['basedOn'] = [{'reference': head['based_on']}]
        response['item'] = items
        questionnaires.append(q)
        responses.append(response)
    return questionnaires + responses


def docs_head(payload, docs, tz):
    """What every QuestionnaireResponse of one side shares (`documentation` in
    `src/fhir.rs:742-761`): the patient's id and the first lab request's ServiceRequest from that
    side's payload, and `authored`, the side's own where it has a response, else the first lab
    request's received, collected or taken time as `fhir_datetime` writes it."""
    first = (payload.get('lab_requests') or [{}])[0]
    root = fhir_id(first.get('request_id') or '') or ''
    patient = payload.get('patient') if isinstance(payload.get('patient'), dict) else {}
    patient_id = fhir_id(patient.get('patient_guid') or '') if isinstance(patient.get('patient_guid'), str) else None
    own = [x for x in docs if x.get('resourceType') == 'QuestionnaireResponse']
    if own:
        authored = own[0].get('authored')
    else:
        at = next((first[k] for k in ('received_at', 'collected_datetime', 'taken_datetime') if first.get(k) is not None), None)
        t = fhir_text(at)
        authored = None if t is None or tz is None else t if re.fullmatch(r'\d{4}(?:-\d{2}){0,2}', t) else t.replace(' ', 'T', 1) + tz if re.fullmatch(r'\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}', t) else None
    return {'patient_id': patient_id or root, 'based_on': f'ServiceRequest/{root}-obr{js_number_text(first.get("obr_set_id", 0))}', 'authored': authored}


def runs_fhir_holds(f, o, r):
    """The FHIR resources, against each side's own payload. Each side is its head (Patient,
    Specimen, Organizations, and one ServiceRequest and DiagnosticReport per lab request), one
    Observation per lab result, one per isolate, one per susceptibility test, then documentation.

    Every Observation of the plugin has the `effectiveDateTime` of its first report. Each
    Observation of a result of an order that moved names its order, its number in its run and its
    parameter code, and holds its result's value. Each `id` is its place in the list. Each
    ServiceRequest passes `service_request_holds`. Each report's `status` is the one its lab
    request's `result_status` gives (`to_report_status`), its `issued` the authorised time and its
    `resultsInterpreter` the authoriser, and its `result` lists its own result Observations, in
    order, then its own isolates. A report's other fields stay in place, so each is left to the
    rule of its own fault.

    After the head the resources are rebuilt: a result of an order that did not move is the
    tool's Observation, in order, with the plugin's id and time; one of an order that moved is the
    plugin's; each isolate and test is `isolate_resource` and `test_resource` of the plugin's own
    payload; and the documentation is `docs_of` the recompute's kept observations, the tool's
    values, with the tool's patient, order and `authored`. The tool's own documentation and tests
    must be what the same functions give on its side. Where the plugin differs from the rebuilt
    resources, the rule of another fault must allow it (`older_rules_allow`)."""
    tool_stages, own = f.tool_stages or {}, f.own_stages or {}
    tf, pf, tp, pp = tool_stages.get('fhir'), own.get('fhir'), tool_stages.get('payload'), own.get('payload')
    try:
        TR, PR = tf['resources'], pf['resources']
        tl, pl, plr = tp['lab_results'], pp['lab_results'], pp['lab_requests']
        t_iso, p_iso = tp.get('isolates') or [], pp.get('isolates') or []
        t_ast, p_ast = tp.get('susceptibility_tests') or [], pp.get('susceptibility_tests') or []
        head = lambda rs: next((i for i, x in enumerate(rs) if x.get('resourceType') not in ('Patient', 'Specimen', 'Organization', 'ServiceRequest', 'DiagnosticReport')), len(rs))
        h = head(TR)
        if head(PR) != h or len(TR) < h + len(tl) + len(t_iso) + len(t_ast) or len(PR) < h + len(pl) + len(p_iso) + len(p_ast):
            return False
        p_obs, t_obs = PR[h:h + len(pl)], TR[h:h + len(tl)]
        t_asts = TR[h + len(tl) + len(t_iso):h + len(tl) + len(t_iso) + len(t_ast)]
        t_docs = TR[h + len(tl) + len(t_iso) + len(t_ast):]
        reports = [x for x in PR[:h] if x.get('resourceType') == 'DiagnosticReport']
        t_reports = [x for x in TR[:h] if x.get('resourceType') == 'DiagnosticReport']
        if not reports or not t_reports:
            return not PR[h:] and not TR[h:]
        root = re.fullmatch(r'(.*)-obr\d+', reports[0]['id'])[1]
        t_root = re.fullmatch(r'(.*)-obr\d+', t_reports[0]['id'])[1]
        effective = reports[0].get('effectiveDateTime', MISSING)
        if any(x.get('effectiveDateTime', MISSING) != effective for x in PR[h:] if x.get('resourceType') == 'Observation' and 'effectiveDateTime' in x):
            return False
        # The tool's own tests and documentation are what the functions here give on its side.
        if not same_json(t_asts, [test_resource(s, i, t_reports[0], t_root) for i, s in enumerate(t_ast, 1)]):
            return False
        t_head = docs_head(tp, t_docs, f.tz)
        if not same_json(t_docs, docs_of(f, r.tool_kept, t_head)):
            return False
        still = iter([x for x, lr in zip(t_obs, tl) if lr.get('obr_set_id') not in o.moved])
        rebuilt = []
        for i, (x, lr) in enumerate(zip(p_obs, pl), 1):
            if x.get('resourceType') != 'Observation' or x.get('id') != f'{root}-obs-{i}':
                return False
            if lr.get('obr_set_id') in o.moved:
                code = ((x.get('code') or {}).get('coding') or [{}])[0].get('code')
                if x.get('basedOn') != [{'reference': f'ServiceRequest/{root}-obr{lr["obr_set_id"]}'}] or code != (lr.get('observation_code') or {}).get('concept_code'):
                    return False
                if x.get('identifier') != [{'system': 'urn:openldr:obx-set-id', 'value': js_number_text(lr['obx_set_id'])}] or not fhir_value_holds(x, lr):
                    return False
                rebuilt.append(x)
                continue
            y = next(still, None)
            if y is None:
                return False
            y = {k: v for k, v in y.items() if k not in ('id', 'effectiveDateTime')}
            y['id'] = x['id']
            if 'effectiveDateTime' in x:
                y['effectiveDateTime'] = x['effectiveDateTime']
            rebuilt.append(y)
        if next(still, None) is not None:
            return False
        tests = [test_resource(s, i, reports[0], root) for i, s in enumerate(p_ast, 1)]
        rebuilt += [isolate_resource(iso, reports[0], root, list(zip(tests, p_ast))) for iso in p_iso] + tests
        docs = docs_of(f, r.kept, t_head)
        if docs is None:
            return False
        rebuilt += docs
        for t, p in zip(TR[:h], PR[:h]):
            if t.get('resourceType') != p.get('resourceType') or t.get('id') != p.get('id'):
                return False
            kind_of = p.get('resourceType')
            if kind_of not in ('ServiceRequest', 'DiagnosticReport'):
                continue
            obr = int(re.fullmatch(r'.*-obr(\d+)', p['id'])[1])
            lab = next((x for x in plr if x.get('obr_set_id') == obr), None)
            if lab is None:
                return False
            if kind_of == 'ServiceRequest':
                if not service_request_holds(t, p, lab, f):
                    return False
                continue
            if p.get('status') != REPORT_STATUS.get(js_trim(lab.get('result_status') or '').upper(), 'unknown'):
                return False
            if p.get('issued', None) != header_fhir_time(lab.get('authorised_at'), f.tz):
                return False
            by = fhir_text(lab.get('authorised_by'))
            if p.get('resultsInterpreter', None) != (None if by is None else [{'display': by}]):
                return False
            mine = [{'reference': f'Observation/{x["id"]}'} for x in p_obs if x.get('basedOn') == [{'reference': f'ServiceRequest/{p["id"]}'}]]
            mine += [{'reference': f'Observation/{x["id"]}'} for x, iso in zip(PR[h + len(pl):], p_iso) if iso.get('obr_set_id') == obr]
            if p.get('result', []) != mine:
                return False
    except (TypeError, KeyError, AttributeError, IndexError, ValueError):
        return False
    # The head is left to each field's own rule; from `h` on every resource is rebuilt.
    after = lambda p: p == '.resources[#len]' or (re.match(r'\.resources\[(\d+)\]', p) is not None and int(re.match(r'\.resources\[(\d+)\]', p)[1]) >= h)
    flat = replaced(f.tool, '.resources', [flatten(x, '', {}) for x in TR[:h] + rebuilt])
    return older_rules_allow(f, flat, after)


def runs_stage_holds(f):
    """Every check of `runs-per-order` for the field's stage holds on the request. A rule of
    another fault that a check asks (`older_rules_allow`) and that asks back (`runs_vouch`) while
    the check runs is told no."""
    key = 'holds:' + f.stage
    if key in f.facts.cache:
        return f.facts.cache[key]
    f.facts.cache[key] = False
    r = runs_recompute(f)
    o = runs_orders(f, r) if r is not None and f.stage in ('payload', 'fhir') else None
    if r is None:
        holds = False
    elif f.stage == 'observations':
        rebuilt = replaced(replaced(f.tool, '.kept', [flatten(x, '', {}) for x in r.kept]), '.superseded', [flatten(x, '', {}) for x in r.dropped])
        holds = older_rules_allow(f, rebuilt, lambda p: under(p, '.kept') or under(p, '.superseded'))
    elif f.stage == 'audit':
        holds = runs_findings_hold(f, r)
    elif f.stage == 'payload':
        holds = o is not None and runs_findings_hold(f, r) and runs_results_hold(f, r, o)
    elif f.stage == 'fhir':
        # FHIR is checked against the plugin's own payload, so that payload must hold too.
        pay = lambda stages: flatten((stages or {}).get('payload'), '', {}) if isinstance((stages or {}).get('payload'), dict) else {}
        probe = Field('payload', '', pay(f.tool_stages), pay(f.own_stages), f.births, f.context_codes, f.facts, f.run, f.request, f.payload, f.check,
                      f.tool_stages, f.own_stages)
        holds = o is not None and runs_fhir_holds(f, o, r) and runs_stage_holds(probe)
    else:
        holds = False
    f.facts.cache[key] = holds
    return holds


def runs_vouch(f):
    """True when the request is in the `runs-per-order` gate and every check of the stage holds:
    then the fields an order's runs give are worked out, and the rule of another fault that reads
    the same list or object leaves them out."""
    return f.facts.runs_gate and f.stage in ('payload', 'fhir') and f.tool_stages is not None and runs_stage_holds(f)


# The part of each stage `runs-per-order` moves: a differing path must start with one of these.
RUNS_PARTS = {
    'observations': ('.kept', '.superseded'),
    'audit': ('.anomalies', '.max_severity', '.scanned_observations'),
    'payload': ('.data_quality', '.lab_requests[', '.lab_results', '.isolates', '.susceptibility_tests['),
    'fhir': ('.resources',),
}
# The lab request fields an order's runs give, as generic paths.
ORDER_GENERIC = {'.lab_requests[]' + p for p in ORDER_PATHS}


def runs_per_order(f):
    """A test code holds runs in two or more order numbers and is ordered (`Facts.runs_gate`). The
    field is in the part of its stage this fault moves, and every check of the stage holds
    (`runs_stage_holds`). In the payload a lab request may differ only at a field its runs give
    (`ORDER_PATHS`); the susceptibility tests are worked out again whole (`tests_of`); in FHIR see
    `fhir_field_moves`."""
    if not f.facts.runs_gate or not f.path.startswith(RUNS_PARTS.get(f.stage, ())):
        return False
    if f.stage == 'payload' and f.path.startswith('.lab_requests[') and f.generic not in ORDER_GENERIC:
        return False
    if f.stage == 'fhir' and not fhir_field_moves(f):
        return False
    if not runs_stage_holds(f):
        return False
    if f.stage in FINDING_LISTS:
        base = FINDING_LISTS[f.stage]
        f.finding_change = f.path.startswith(base) and len(findings(f.tool, base)) != len(findings(f.plugin, base))
    return True


def fhir_field_moves(f):
    """The FHIR field is the list's length; a report's `status`, `issued`, `resultsInterpreter` or
    `result`; a ServiceRequest's `status`, or its `extension` where the extensions its order's
    runs give differ between the two sides; or in a resource after the reports: an Observation of
    a result or an isolate, or one the tail moved down or up."""
    m = re.match(r'\.resources\[(\d+)\](.*)', f.path)
    if m is None:
        return f.path == '.resources[#len]'
    i, rest = int(m[1]), m[2]
    found = []
    for stages in (f.tool_stages or {}, f.own_stages or {}):
        resources = (stages.get('fhir') or {}).get('resources') if isinstance(stages.get('fhir'), dict) else None
        found.append(resources[i] if isinstance(resources, list) and i < len(resources) and isinstance(resources[i], dict) else {})
    kinds = {x.get('resourceType') for x in found if x}
    if kinds <= {'DiagnosticReport'}:
        return rest in ('.status', '.issued') or rest.startswith(('.result[', '.resultsInterpreter['))
    if kinds == {'ServiceRequest'}:
        if rest == '.status':
            return True
        runs_urls = {EXT + n for n, from_runs in SR_EXTENSIONS if from_runs}
        given = lambda x: [e for e in x.get('extension') or [] if isinstance(e, dict) and e.get('url') in runs_urls]
        return rest.startswith('.extension[') and not same_json(given(found[0]), given(found[1]))
    return not kinds & {'Patient', 'Specimen', 'Organization', 'ServiceRequest', 'DiagnosticReport'}


def runs_wrong(f):
    """True when a request in the `runs-per-order` gate does not pass every check of this stage
    (`runs_stage_holds`). `f` is a probe of the request; a rule runs only for a field that
    differs, so a request that did not move would pass without this."""
    return f.facts.runs_gate and f.stage in RUNS_PARTS and not runs_stage_holds(f)


# ---- dates-out-of-order ----
#
# The plugin's audit adds one finding the tool has no rule for: `dates_out_of_order`
# (`dates_out_of_order` in `src/audit.rs`). It may appear only as the plugin's own dates give it.
# The tool works the finding out again from the plugin's own values for that request: the four
# request dates from the plugin's request stage, each order row's analysis and authorisation time
# and test code from the plugin's payload stage (`lab_requests[]`: `analysis_at`, `authorised_at`,
# `panel_code.concept_code`, as the audit reads them through `order_row_times` in
# `src/payload.rs`). It needs no gate on the raw rows: it recomputes from the plugin's own
# values, and the other rules already vouch for those values against the tool's.

DATES_CLASS = 'dates_out_of_order'
# Two timed steps may be this many minutes out before the pair counts (`ALLOWED_MINUTES` in
# `src/audit.rs`).
ALLOWED_MINUTES = 10
# The panel codes whose order rows give the rule no pair, matched exactly: the site's form panels
# (`doc_panels`) and its collection information panels (`info_panels`) in `src/site.rs`.
SKIPPED_PANELS = {'ARTID', 'EIDID', 'VLID', 'TBCOL', 'COL'}
REQUEST_DATES = [('specimen', ('CollectedDateTime', 'TakenDateTime')), ('received', ('ReceivedInLabDateTime',)), ('registered', ('RegisteredDateTime',))]
ROW_TIMES = [('analysed', 'analysis_at'), ('authorised', 'authorised_at')]


def date_step(name, raw):
    """(name, value, milliseconds, timed) of a request date as `text_step` in `src/audit.rs` reads
    it, else None. It has a time when its text holds a `:`."""
    value = null_if_empty(raw)
    ms = parse_disa_date(value)
    return None if ms is None else (name, value, ms, ':' in value)


def dates_out_of_order_pair(earlier, later):
    """The later step is before the earlier. When both have a time, compared to the minute, and
    only when the later is more than ALLOWED_MINUTES before the earlier. Else by day."""
    if earlier[3] and later[3]:
        return earlier[2] // 60_000 - later[2] // 60_000 > ALLOWED_MINUTES
    return later[2] // DAY_MS < earlier[2] // DAY_MS


def own_dates_finding(f):
    """The `dates_out_of_order` finding the plugin's own dates give, as {path: value} in the shape
    `findings` gives, or None when they give none or are not there to work it out. An order row
    whose panel code is in SKIPPED_PANELS gives no pair."""
    req, pay = f.request, f.payload
    if not isinstance(req, dict) or not isinstance(pay, dict) or not isinstance(pay.get('lab_requests'), list):
        return None
    steps = []
    for name, keys in REQUEST_DATES:
        step = next((s for s in (date_step(name, req.get(k)) for k in keys) if s is not None), None)
        if step is not None:
            steps.append(step)
    rows = []
    for lr in pay['lab_requests']:
        code = lr.get('panel_code', {}).get('concept_code') if isinstance(lr, dict) and isinstance(lr.get('panel_code'), dict) else None
        if not isinstance(code, str):
            return None
        if code in SKIPPED_PANELS:
            continue
        times = []
        for name, key in ROW_TIMES:
            v = lr.get(key)
            if v is None:
                continue
            ms = date_ms(v)
            if ms is None:
                return None
            times.append((name, v, ms, True))
        rows.append((code, times))
    pairs = []
    for i, earlier in enumerate(steps):
        for later in steps[i + 1:]:
            if dates_out_of_order_pair(earlier, later):
                pairs.append((earlier, later, None))
    for code, times in rows:
        for earlier in steps:
            for later in times:
                if dates_out_of_order_pair(earlier, later):
                    pairs.append((earlier, later, code))
        if len(times) == 2 and dates_out_of_order_pair(times[0], times[1]):
            pairs.append((times[0], times[1], code))
    if not pairs:
        return None
    out = {'.class': DATES_CLASS, '.severity': 'warn', '.message': f'{len(pairs)} pair(s) of dates are out of order.', '.details.pairs[#len]': len(pairs)}
    for i, (earlier, later, code) in enumerate(pairs):
        at = f'.details.pairs[{i}].'
        out.update({at + 'earlier': earlier[0], at + 'later': later[0], at + 'earlier_value': earlier[1], at + 'later_value': later[1]})
        if code is not None:
            out[at + 'test_code'] = code
    return out


def dates_out_of_order(f):
    """The plugin's finding list ends with one `dates_out_of_order` finding, the tool's has none,
    and that finding is exactly `own_dates_finding`. The field is a path of that finding the tool
    has no value at, the list's length when the plugin's list is the tool's plus that finding, the
    worst severity, which must be the worst of each side's own list, or the payload's
    `audited_at` when the data quality block comes with this finding and holds the run's `now`.
    The plugin's worst severity must be the worst of its list even where it did not change. Any
    other change to the list, a finding of the date of birth that appears or goes for one, is left
    to the rule of its own fault, which takes this finding out when it is the plugin's own. A
    `birth_dates_disagree` finding after it, the plugin's own, is left out first: its paths are
    the rule of `birth-date-by-age`, and the list's length counts it."""
    base = FINDING_LISTS.get(f.stage)
    if base is None:
        return False
    tool, full = findings(f.tool, base), findings(f.plugin, base)
    plugin = without_own(f, tool, full, BIRTHS_CLASS, own_births_finding)
    if not plugin or any(x.get('.class') == DATES_CLASS for x in tool + plugin[:-1]):
        return False
    if plugin[-1].get('.class') != DATES_CLASS or plugin[-1] != own_dates_finding(f):
        return False
    # The plugin's worst severity is the worst of its own list, also where it equals the tool's
    # and so is no differing field.
    shown = f.plugin.get(SEVERITY_PATHS[f.stage], MISSING)
    if (None if absent(shown) else shown) != worst(full):
        return False
    if f.path.startswith(f'{base}[{len(plugin) - 1}].'):
        holds = f.a is MISSING
    elif f.generic == base + '[#len]':
        holds = len(plugin) == len(tool) + 1
    elif f.generic == SEVERITY_PATHS[f.stage]:
        a, b = (None if absent(v) else v for v in (f.a, f.b))
        holds = a == worst(tool) and b == worst(full)
    elif f.stage == 'payload' and f.generic == '.data_quality.audited_at':
        holds = not has_block(f.tool) and absent(f.a) and isinstance(f.b, str) and f.b == f.now
    else:
        holds = False
    f.finding_change = holds
    return holds


# The four clauses the fix rewrote, old then new: the plan's Task 6 table.
CLAUSES = [
    (
        'so the test was performed \u2014 likely DISA\'s single-specimen-per-request limitation. Migrating with the recorded specimen.',
        'so the test was performed. The source system records one specimen per request. Migrating with the recorded specimen.',
    ),
    (
        'decoded as "Invalid" outside an AST context \u2014 likely a COMMDICT description typo.',
        'decoded as "Invalid" outside a susceptibility test. The coded-value dictionary likely holds a typing error.',
    ),
    (
        'outside plausible range \u2014 likely uninitialised-float garbage from a misdecoded DISA blob slot.',
        'outside the plausible range. The source record likely holds an unset number here.',
    ),
    (
        'has units typed inline; PARMDICT already supplies',
        'has units typed inline; the parameter dictionary already supplies',
    ),
]


def neutral_messages(f):
    """One old clause in the tool text becomes its new clause. The same message may also carry
    the exponent fix or, on a request with a birth row, the birth date fix."""
    if not (isinstance(f.a, str) and isinstance(f.b, str)):
        return False
    for old, new in CLAUSES:
        if old in f.a:
            fixed = f.a.replace(old, new, 1)
            if f.births >= 1:
                fixed = long_dates_as_mdy(fixed)
            if fixed == strip_exponent_zeros(f.b):
                return True
    return False


def middle_name(f):
    if f.generic.endswith('.given[#len]'):
        before = 0 if f.a is MISSING else f.a
        return kind(before) == 'number' and kind(f.b) == 'number' and f.b == before + 1
    return (f.a is None or f.a is MISSING) and isinstance(f.b, str) and f.b.strip() != ''


def organism_stems(f):
    return f.a == 'bacteria' and f.b in ('fungus', 'parasite')


# Where a result's parameter code sits, per stage: the result item a differing path is inside,
# and the code's path from that item.
RESULT_ITEM = {
    'request': (re.compile(r'\.TestResults\[\d+\]\.ORDER\.ORDERS\[\d+\]'), '.Code'),
    'observations': (re.compile(r'\.(?:all|kept)\[\d+\]'), '.paramCode'),
    'payload': (re.compile(r'\.lab_results\[\d+\]'), '.observation_code.concept_code'),
    'fhir': (re.compile(r'\.resources\[\d+\]'), '.code.coding[0].code'),
}


def code_of(f):
    """The parameter code of the result that holds the field, read from the tool side, else the
    plugin side. None when the path is in no result item."""
    item = RESULT_ITEM.get(f.stage)
    m = item[0].match(f.path) if item else None
    if m is None:
        return None
    if f.stage == 'fhir' and f.tool.get(m[0] + '.resourceType', f.plugin.get(m[0] + '.resourceType')) != 'Observation':
        return None
    code = f.tool.get(m[0] + item[1], f.plugin.get(m[0] + item[1]))
    return code if isinstance(code, str) else None


def context_9_to_13(f):
    code = code_of(f)
    return code is not None and code.upper().rstrip() in f.context_codes


# ---- frame-11-clinical-info ----
#
# The tool filed the text of registration frame 11 as the ICD-10 code. The plugin reads it as
# clinical information, and as the code only when it is code-shaped (`clinical_texts` in
# `src/request.rs`): the request's `ICD10` is then null and its `ClinicalDiagnosisText` is the
# frame 11 text, `; `, the frame 12 text, or the frame 11 text alone when frame 12 is blank. The
# payload's `clinical_info` and `icd10_codes` and each ServiceRequest's `note` follow. The rule is
# gated on the request's own text rows (`Facts.clinical_frames`) and works each value out again
# from them, and `frame_11_wrong` checks every request in the gate, whether or not a field
# differs. A blank or code-shaped frame 11 moves nothing, so it is outside the gate and any
# difference there fails.

FRAME11_FAULT = 'frame-11-clinical-info'
FRAME11_NOTE = re.compile(r'\.resources\[(\d+)\]\.note(?:\[#len\]|\[(\d+)\]\.text)')


def frame_texts(frames):
    """(ICD10, ClinicalDiagnosisText) as `clinical_texts` in `src/request.rs` gives them from
    (frame 11 text, frame 12 text), each already trimmed or None."""
    f11, f12 = frames
    if f11 is not None and (not f11 or is_icd10_shaped(f11)):
        return f11, f12
    if f11:
        return None, f'{f11}; {f12}' if f12 else f11
    return None, f12


def not_blank(text):
    """`nz` in `src/payload.rs`: the trimmed text, or None when it is blank or not a text."""
    t = js_trim(text) if isinstance(text, str) else ''
    return t or None


def frame_clinical_info(f, text):
    """A lab request's `clinical_info` (`lab_requests` in `src/payload.rs`): the diagnosis text,
    else the plugin's own request stage's `ClinicalDiagnosis`, trimmed, or None. MISSING when the
    plugin has no request stage."""
    if not isinstance(f.request, dict):
        return MISSING
    return not_blank(text) or not_blank(f.request.get('ClinicalDiagnosis'))


def held(value, want):
    """`value` is `want`, a text or None, and not a missing key or another kind."""
    return value is not MISSING and want is not MISSING and kind(value) == kind(want) and value == want


def frame_note_holds(f, path, info):
    """The plugin's value at `path`, a note of a ServiceRequest, is what `info` gives: one note
    whose text is `info` (`fhir_text`, which keeps a trimmed text), or no note when `info` is None."""
    m = FRAME11_NOTE.fullmatch(path)
    if m is None or info is MISSING or f.plugin.get(f'.resources[{m[1]}].resourceType') != 'ServiceRequest':
        return False
    value = f.plugin.get(path, MISSING)
    if info is None:
        return value is MISSING
    if m[2] is None:
        return kind(value) == 'number' and value == 1
    return m[2] == '0' and held(value, info)


def frame_11_clinical_info(f):
    """The request has a frame 11 row that is a clinical text (`Facts.clinical_frames`). Its
    `ICD10` and each lab request's `icd10_codes` are null. Its `ClinicalDiagnosisText` is what
    `frame_texts` gives, and the tool's side there is the frame 12 text, as the rows give it; the
    tool's `ICD10` is the frame 11 text. Each lab request's `clinical_info` is
    `frame_clinical_info`, and each ServiceRequest's note `frame_note_holds`."""
    frames = f.facts.clinical_frames
    if frames is None:
        return False
    _, text = frame_texts(frames)
    key = (f.stage, f.generic)
    if key == ('request', '.ICD10'):
        return held(f.a, frames[0]) and held(f.b, None)
    if key == ('request', '.ClinicalDiagnosisText'):
        return held(f.a, frames[1]) and held(f.b, text)
    if key == ('payload', '.lab_requests[].clinical_info'):
        return held(f.b, frame_clinical_info(f, text))
    if key == ('payload', '.lab_requests[].icd10_codes'):
        return held(f.b, None)
    return f.stage == 'fhir' and frame_note_holds(f, f.path, frame_clinical_info(f, text))


def frame_check_wrong(check, request, frames):
    """True when the plugin's own check of the request does not read its own request stage and
    rows: the source (`disa`) of its `icd10` row is not null, or the source of its `clinical_info`
    row is not the candidate it names (`clinical_info` in `src/check_request.rs`: notes, notes
    text, clinical diagnosis, diagnosis text, then the frame 11 text and the frame 12 text when not
    blank, each worked out from the rows (`frames`); the first, unless the row notes that a later
    candidate matched, `DISA` for one of the old three, `registration text` for one of the frame
    texts). Also when the row's status is not the one the check's loose rule (`pairs_ci_loose`, the
    port of `string_ci_loose`) gives on the row's own source and v1 values, or a match where that
    gives none and its second try with v1's yen sign and the runs of spaces read (`yen_ci_loose`)
    does: the printed pair is the pair the check kept, so its status is that rule's answer on
    them. No check stage, or a check
    with no twin (`v1.found` not true): nothing to check, as under `taken-date-by-collected`."""
    if not isinstance(check, dict):
        return False
    v1 = check.get('v1') if isinstance(check.get('v1'), dict) else {}
    if v1.get('found') is not True:
        return False
    req = check.get('request') if isinstance(check.get('request'), dict) else {}
    rows = req.get('fields') if isinstance(req.get('fields'), list) else []
    row = lambda name: next((r for r in rows if isinstance(r, dict) and r.get('field') == name), None)
    icd10, info = row('icd10'), row('clinical_info')
    if icd10 is None or info is None or not isinstance(request, dict) or not held(icd10.get('disa', MISSING), None):
        return True
    candidates = [request.get(k, MISSING) for k in ('Notes', 'NotesText', 'ClinicalDiagnosis', 'ClinicalDiagnosisText')]
    own = [t for t in frames if t]
    note = info.get('note')
    if isinstance(note, str) and 'registration text' in note:
        allowed = own
    elif isinstance(note, str) and 'DISA' in note:
        allowed = candidates[1:]
    else:
        allowed = candidates[:1]
    if not any(held(info.get('disa', MISSING), c) for c in allowed):
        return True
    v1_value = info.get('openldr_v1', MISSING)
    if v1_value is MISSING or not (v1_value is None or isinstance(v1_value, str) or kind(v1_value) == 'number'):
        return True
    # Where the pair does not match as stored, the check's second try (yen-and-spaces, A25) may
    # have made it the kept pair; so the status is that try's match, else the loose rule's answer.
    status = pairs_ci_loose(info['disa'], v1_value)[0]
    if status != 'match' and yen_ci_loose(info['disa'], v1_value):
        status = 'match'
    return info.get('status') != status


def frame_11_wrong(f):
    """True when a request in the `frame-11-clinical-info` gate does not hold what its rows give:
    in the request stage, `ICD10` null, `ClinicalDiagnosisText` as `frame_texts` gives it, the
    tool's values the frame 11 and frame 12 texts, and the source of the plugin's own check
    (`frame_check_wrong`); in the payload, each lab request's `clinical_info` and `icd10_codes`; in
    FHIR, each ServiceRequest's note. `f` is a probe of the request; a rule runs only for a field
    that differs, so a request that did not move would pass without this."""
    frames = f.facts.clinical_frames
    if frames is None:
        return False
    _, text = frame_texts(frames)
    if f.stage == 'request':
        values = [(f.tool, '.ICD10', frames[0]), (f.tool, '.ClinicalDiagnosisText', frames[1]),
                  (f.plugin, '.ICD10', None), (f.plugin, '.ClinicalDiagnosisText', text)]
        return not all(held(side.get(path, MISSING), want) for side, path, want in values) or frame_check_wrong(f.check, f.request, frames)
    info = frame_clinical_info(f, text)
    if f.stage == 'payload':
        n = f.plugin.get('.lab_requests[#len]', 0)
        if kind(n) != 'number' or info is MISSING:
            return True
        return not all(held(f.plugin.get(f'.lab_requests[{i}].clinical_info', MISSING), info)
                       and held(f.plugin.get(f'.lab_requests[{i}].icd10_codes', MISSING), None) for i in range(n))
    if f.stage == 'fhir':
        n = f.plugin.get('.resources[#len]', 0)
        if kind(n) != 'number':
            return True
        for i in range(n):
            if f.plugin.get(f'.resources[{i}].resourceType') != 'ServiceRequest':
                continue
            paths = [f'.resources[{i}].note[#len]'] + ([f'.resources[{i}].note[0].text'] if info is not None else [])
            if not all(frame_note_holds(f, p, info) for p in paths):
                return True
        return False
    return False


# ---- number-not-comment ----
#
# The tool looked a numeric result's raw bytes up as a comment code: with the NULs dropped, a
# whole number such as 250 (00 00 7A 43) is two letters, and when the parameter's comment context
# holds a comment of that code, the comment's text replaced the result and its first four
# characters were read as the float. The plugin reads a result of type 1 or 2 from its own bytes
# (`result_item` in `src/request.rs`). The rule is gated on the request's own test rows, text rows
# and the dictionary (`number_slots`): a numeric slot the tool looked up and found a comment for.
# For each such slot it works out the tool's number (the comment's) and the plugin's (the bytes'),
# and every place a stage prints them: the request's `Value`; the observations' `value` and
# `valueStr`; the payload's `numeric_value`, `result_value`, comparator and raw text, a limit
# censoring each side as the payload does; FHIR's `valueQuantity`; and the findings that read the
# value (`result_unrealistic_numeric`, `result_format_microscopy_count`) in the audit and the
# payload, with the worst severity and the payload's block. The tool's side is rebuilt with the
# plugin's values (`number_rebuilt`); a field the rebuild touches must then equal the plugin's, or
# be a change the rule of another fault allows on the rebuilt value. `number_wrong` checks every
# request in the gate, and the plugin's own check of each slot, whether or not a field differs.

NUMBER_FAULT = 'number-not-comment'
UNREALISTIC_CLASS = 'result_unrealistic_numeric'
MICROSCOPY_CLASS = 'result_format_microscopy_count'
# `limits` in `src/site.rs`: the byte offsets of the (high, low) reporting limits in a parameter's
# record, per site.
SITE_LIMITS = {'tanzania': (103, 107)}
# `is_microscopy_count_param` in `src/audit_vocab.rs`: `/\bw\.?b\.?c|leuc|leuk|r\.?b\.?c|erythr|epith/i`.
MICROSCOPY_PARAM = re.compile(r'\bw\.?b\.?c|leuc|leuk|r\.?b\.?c|erythr|epith', re.I | re.A)
# A number's text that `is_valid_microscopy_count` takes: digits, then a point and digits or
# nothing. A number's text holds only digits, a point, a sign and an exponent, and of those
# texts the count pattern takes only these.
COUNT_NUMBER = re.compile(r'[0-9]+(?:\.[0-9]+)?', re.A)


def to_single(text):
    """`to_single` in `src/request.rs`: the first four UTF-16 units of the text, each cut to its low
    byte, as a little-endian float32. A missing unit is 0."""
    units = text.encode('utf-16-le')
    low = bytes(units[2 * i] for i in range(min(4, len(units) // 2)))
    return struct.unpack('<f', low.ljust(4, b'\0'))[0]


def stringify_num(n):
    """`stringify_num` in `src/observations.rs`: `String(n)`, then the part before an exponent loses
    its trailing zeros and a point left last, when the text has a point."""
    s = js_string(n)
    if '.' not in s:
        return s
    mantissa, e, exponent = s.partition('e')
    return mantissa.rstrip('0').removesuffix('.') + e + exponent


def tool_stringify_num(n):
    """The tool's `stringifyNum`: `String(n)`, then `/\\.?0+$/` removed when the text has a point,
    exponent and all (catalogue A4, `exponent-zeros`)."""
    s = js_string(n)
    return re.sub(r'\.?0+$', '', s) if '.' in s else s


def tidy_limit(limit):
    """`tidy_limit` in `src/payload_results.rs`: `Number(limit.toPrecision(7))`, an exact tie taking
    the larger digits."""
    d = abs(decimal.Decimal(limit))
    rounded = d.quantize(decimal.Decimal(1).scaleb(d.adjusted() - 6), rounding=decimal.ROUND_HALF_UP)
    return float(rounded) if limit > 0 else -float(rounded)


def parameter_limits(path, site):
    """code -> (low, high) from <dir>/dict.json, as `Codebook::from_rows` in `src/codebook.rs`
    reads them: the code is bytes 4 to 10 of the record, read as `dictionary_facts` reads it, the
    first record of a code winning; each limit is the little-endian float32 at the site's offset
    (`read_limit`), none when it is 0, not finite or past the record's end. A site with no offsets
    has no limits. None when the file cannot be read."""
    offsets = SITE_LIMITS.get(site)
    try:
        with open(path, encoding='utf-8') as f:
            dicts = json.load(f)
        out = {}
        for row in dicts['parameters']:
            record = base64.b64decode(row['PARMDICT_STATUS'])
            code = js_trim(''.join(' ' if b <= 0x1f or b == 0x7f else chr(b) for b in record[4:11]))
            if not code or code in out:
                continue
            read = lambda at: (lambda v: v if v == v and v not in (float('inf'), float('-inf')) and v != 0 else None)(
                struct.unpack('<f', record[at:at + 4])[0]) if len(record) >= at + 4 else None
            out[code] = (read(offsets[1]), read(offsets[0])) if offsets else (None, None)
        return out
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None


def number_column_text(row, name):
    """`text` in `src/request.rs`: a text column as it is, a number as its text, else empty."""
    v = row.get(name)
    if isinstance(v, str):
        return v
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return ''
    return str(v) if isinstance(v, int) else repr(v)


def number_column(row, name):
    """`number` in `src/request.rs`: a number column, else NaN, which equals nothing."""
    v = row.get(name)
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else float('nan')


def test_slots(record):
    """`slots` in `src/records.rs`: the record from byte 80, Latin-1, trimmed as JavaScript trims;
    then 12-byte slots while one fits with a byte to spare, at most 50 visited. A slot whose code
    is blank (NUL read as space) is skipped but still counts a frame; frames start at 2. Each slot
    is (code, lookup code, type byte, raw text, frame): the code trimmed, NULs dropped, trimmed
    again; the lookup code with NUL read as space, trimmed; the raw text bytes 7 to 11, NULs
    kept."""
    data = js_trim(record.decode('latin-1')[80:])
    out, visited, frame, start = [], 0, 1.0, 0
    while start + 12 < len(data) and visited < 50:
        visited += 1
        frame += 1.0
        code = data[start:start + 5]
        if js_trim(code.replace('\0', ' ')):
            out.append((js_trim(js_trim(code).replace('\0', '')), js_trim(code.replace('\0', ' ')), ord(data[start + 5]),
                        data[start + 7:start + 12], frame))
        start += 12
    return out


def number_rows(rows):
    """The request's test runs and text rows as `decode_request` in `src/request.rs` reads them for
    `result_item`, or None when they cannot be read. Runs: one per `tests` row that is an object,
    in arrival order, as (test code text, `TESTINDEX` number, `DATESTAMP` with `Z` added or None,
    `test_slots` of `TESTDATA_STATUS`). Text rows: (`TESTCODE` text, `TESTINDEX` number,
    `FRAMEREF` number, value), the value `text_value` in `src/records.rs` gives: Latin-1, NUL read
    as space, from character 16 on, not trimmed."""
    try:
        runs, texts = [], []
        for row in rows.get('tests') or []:
            if not isinstance(row, dict):
                continue
            blob, stamp = row.get('TESTDATA_STATUS'), row.get('DATESTAMP')
            record = lenient_base64(blob) if isinstance(blob, str) else b''
            runs.append((number_column_text(row, 'TESTCODE'), number_column(row, 'TESTINDEX'),
                         stamp + 'Z' if isinstance(stamp, str) else None, test_slots(record)))
        for row in rows.get('texts') or []:
            if not isinstance(row, dict):
                continue
            blob = row.get('TXT1DATA_STATUS')
            data = lenient_base64(blob).decode('latin-1').replace('\0', ' ') if isinstance(blob, str) else ''
            texts.append((number_column_text(row, 'TESTCODE'), number_column(row, 'TESTINDEX'), number_column(row, 'FRAMEREF'),
                          data[16:] if len(data) > 15 else ''))
        return runs, texts
    except (ValueError, TypeError, AttributeError):
        return None


class NumberSlot:
    """One slot in the gate of `number-not-comment`. `i` is its run's place in the request's
    `TestResults` and `j` its place in the run's items (`orderIndex`); `panel`, `index` and
    `stamp` are the run's code, index and datestamp as the observations write them; `code` is the
    parameter code, `ty` the type byte, `raw` the raw text with NULs dropped. `old` is the tool's
    number (`to_single` of the comment's text) and `new` the plugin's (`to_single` of the raw
    text)."""

    def __init__(self, i, j, run, slot, comment, limits):
        code_text, index, stamp, _ = run
        code, _, ty, raw, _ = slot
        self.i, self.j, self.ty = i, j, ty
        self.panel, self.index, self.stamp = js_trim(code_text), index if index == index and abs(index) != float('inf') else 0.0, stamp
        self.code, self.raw = code, raw.replace('\0', '')
        self.old, self.new = to_single(comment), to_single(raw)
        self.limits = limits.get(code, (None, None))

    @property
    def finite(self):
        return all(v == v and v not in (float('inf'), float('-inf')) for v in (self.old, self.new))

    def payload(self, n):
        """(numeric_value, result_value, comparator) of a lab result of number `n`, as `lab_results`
        in `src/payload_results.rs` writes them: a number below the low limit or above the high one
        is censored to the tidied limit, with `< ` or `> ` before its text."""
        low, high = self.limits
        for limit, sign, out in ((low, '<', low is not None and n < low), (high, '>', high is not None and n > high)):
            if out:
                t = tidy_limit(limit)
                return t, f'{sign} {js_string(t)}', sign
        return n, js_trim(stringify_num(n)) or None, None

    def old_texts(self):
        """The texts a lab result of the tool's number may hold: the tool's text of it, the
        plugin's text of it, and the censored text."""
        return {tool_stringify_num(self.old), stringify_num(self.old), self.payload(self.old)[1]}

    def key(self):
        return (self.panel, self.code, self.old)


def number_slots(f):
    """The gate of `number-not-comment`: each slot of the request's runs (`Facts.numbers`) that
    `result_item` in `src/request.rs` looked up as a comment before the fix. The run's test code is
    not blank; the slot's type is 1 or 2; the dictionary has the parameter (by its lookup code,
    `sql_key`), with a comment context; the first text row of the slot (same test code by
    `sql_key`, same index, same frame) is absent or blank; the raw text is not blank, NUL read as
    space; and the parameter's context holds a comment whose code is the raw text trimmed with its
    NULs dropped (`sql_key`), and whose text is not blank. A context byte of 9 to 13 or 160 is left
    out (`FIXED_CONTEXTS`): the tool read it as no context and so read the number from its bytes,
    as the plugin now does, and nothing moves. A slot whose two numbers are the same moves nothing
    and is left out too. A list of `NumberSlot`, empty outside the gate."""
    if 'numbers' in f.facts.cache:
        return f.facts.cache['numbers']
    out, d, limits = [], f.run.get('dictionary') or {}, f.run.get('limits') or {}
    contexts, comments = d.get('contexts') or {}, d.get('comments') or {}
    runs, texts = f.facts.numbers if f.facts.readable and f.facts.numbers else ((), ())
    for i, run in enumerate(runs):
        if not js_trim(run[0]):
            continue
        for j, slot in enumerate(run[3]):
            _, lookup, ty, raw, frame = slot
            context = contexts.get(sql_key(lookup))
            if ty not in NUMERIC_TYPES or context is None or context == -1 or context in FIXED_CONTEXTS:
                continue
            row = next((t for t in texts if sql_key(t[0]) == sql_key(run[0]) and t[1] == run[1] and t[2] == frame), None)
            if row is not None and js_trim(row[3]) or not js_trim(raw) or not js_trim(raw.replace('\0', ' ')):
                continue
            found = comments.get((context, sql_key(js_trim(raw).replace('\0', ''))))
            if found is None or not js_trim(found):
                continue
            s = NumberSlot(i, j, run, slot, found, limits)
            if not same(s.old, s.new):
                out.append(s)
    f.facts.cache['numbers'] = out
    return out


def number_findings(s, n, dictionary):
    """The findings `result_formats` in `src/audit.rs` gives the slot's observation when its number
    is `n`, flat, in order: `result_format_microscopy_count` for a parameter whose description is a
    microscopy count's and that is not an antibiotic, when the number's text is not a count; then
    `result_unrealistic_numeric` when the number is not 0 and above 1e12 or below 1e-6 in size.
    The text is `stringify_num`. The units-inline finding never holds for a number's text."""
    value, out = stringify_num(n), []
    param = (dictionary.get('params') or {}).get(s.code)
    head = {'.severity': 'warn', '.panel_code': s.panel, '.observation_code': s.code}
    if param and s.code not in (dictionary.get('antibiotic') or ()) and MICROSCOPY_PARAM.search(param[0]) and not COUNT_NUMBER.fullmatch(value):
        out.append(dict(head, **{'.class': MICROSCOPY_CLASS, '.message': f'Microscopy count "{param[0]}" has unexpected value "{value}".',
                                 '.details.param_description': param[0], '.details.value': value, '.details.param_units': param[1]}))
    if n != 0 and (abs(n) > 1e12 or abs(n) < 1e-6):
        x = dict(head, **{'.class': UNREALISTIC_CLASS, '.details.value': value, '.details.numeric_value': n,
                          '.message': f'Numeric observation "{s.code}" has value {value} outside the plausible range. The source record likely holds an unset number here.'})
        if param:
            x.update({'.details.param_description': param[0], '.details.param_units': param[1]})
        out.append(x)
    return out


def number_finding_of(x, slots):
    """The slots whose observation the tool's finding `x` is about, with the tool's number: an
    unrealistic-number finding with that number, or a microscopy-count finding with its text."""
    return [s for s in slots
            if x.get('.panel_code') == s.panel and x.get('.observation_code') == s.code
            and ((x.get('.class') == UNREALISTIC_CLASS and same(x.get('.details.numeric_value'), s.old))
                 or (x.get('.class') == MICROSCOPY_CLASS and x.get('.details.value') in (tool_stringify_num(s.old), stringify_num(s.old))))]


def number_findings_rebuilt(items, slots, dictionary):
    """The finding list `items` with the findings of each slot's observation at the tool's number
    replaced, where they stood, by those of the plugin's number (`number_findings`). The findings
    of one observation are one block of exactly the classes the tool's number gives, in order.
    None when they are not, or when the plugin's number gives a finding the tool's gave none of
    (its place in the list is not known)."""
    if any(number_findings(s, s.new, dictionary) and not number_findings(s, s.old, dictionary) for s in slots):
        return None
    out, i = [], 0
    while i < len(items):
        owners = number_finding_of(items[i], slots)
        if not owners:
            out.append(items[i])
            i += 1
            continue
        s = owners[0]
        expected = [x['.class'] for x in number_findings(s, s.old, dictionary)]
        block = items[i:i + len(expected)]
        if not expected or [x.get('.class') for x in block] != expected or any(s not in number_finding_of(x, slots) for x in block):
            return None
        out.extend(number_findings(s, s.new, dictionary))
        i += len(expected)
    return out


def number_rebuilt(f, slots):
    """The tool's side of the stage with each slot's values those of the plugin's number, or None
    when a slot's number is not finite, two slots of one parameter and tool number give two
    plugin numbers, or the tool does not hold a slot's value where its rows put it.

    request: the item `TestResults[i].ORDER.ORDERS[j]`, of the slot's code and type, holds the
    tool's number as `Value`. observations: each item of `all` and `kept` of the slot's run (code,
    index, datestamp), place and parameter code and type holds the tool's number as `value`. The
    payload: each lab result of the slot's test code, parameter code and type whose `result_value`
    is a text of the tool's number (`old_texts`) and whose `numeric_value` is the tool's or the
    plugin's number, censored, takes the plugin's (`NumberSlot.payload`), its comparator, and the
    raw text where it differs from the number's text. FHIR: each Observation of the parameter whose
    `valueQuantity` holds the tool's number and comparator, censored, takes the plugin's. The audit
    and the payload: the findings `number_findings_rebuilt`, and the worst severity of the list; the
    payload's `data_quality` block goes when the list is empty."""
    if not all(s.finite for s in slots) or len({s.key() for s in slots}) != len({(s.key(), s.new) for s in slots}):
        return None
    out = dict(f.tool)
    if f.stage == 'request':
        for s in slots:
            item = f'.TestResults[{s.i}].ORDER.ORDERS[{s.j}]'
            if f.tool.get(item + '.Code') != s.code or f.tool.get(item + '.Type') != chr(s.ty) or not same(f.tool.get(item + '.Value', MISSING), s.old):
                return None
            out[item + '.Value'] = s.new
    elif f.stage == 'observations':
        for base in ('.all', '.kept'):
            for k, x in enumerate(findings(f.tool, base)):
                for s in slots:
                    if (x.get('.panelCode'), x.get('.datestamp'), x.get('.orderIndex'), x.get('.paramCode'), x.get('.type')) == (s.panel, s.stamp, s.j, s.code, chr(s.ty)) \
                            and same(x.get('.panelIndex'), s.index):
                        if not same(x.get('.value', MISSING), s.old):
                            return None
                        out[f'{base}[{k}].value'], out[f'{base}[{k}].valueStr'] = s.new, stringify_num(s.new)
    elif f.stage == 'payload':
        for k, x in enumerate(findings(f.tool, '.lab_results')):
            owners = [s for s in slots if (x.get('.source_test_code'), x.get('.observation_code.concept_code'), x.get('.raw_result.disa_type_code')) == (s.panel, s.code, s.ty)
                      and x.get('.result_value') in s.old_texts() and any(same(x.get('.numeric_value'), s.payload(n)[0]) for n in (s.old, s.new))]
            if len({s.payload(s.new) for s in owners}) > 1:
                return None
            if owners:
                s, item = owners[0], f'.lab_results[{k}]'
                number, text, sign = s.payload(s.new)
                out[item + '.numeric_value'], out[item + '.result_value'] = number, text
                for name, value in (('.raw_result.numeric_comparator', sign), ('.raw_result.raw_value', s.raw if s.raw not in ('', stringify_num(s.new)) else None)):
                    if value is None:
                        out.pop(item + name, None)
                    else:
                        out[item + name] = value
    elif f.stage == 'fhir':
        for k, x in enumerate(findings(f.tool, '.resources')):
            if x.get('.resourceType') != 'Observation':
                continue
            owners = [s for s in slots if x.get('.code.coding[0].code') == s.code and same(x.get('.valueQuantity.value'), s.payload(s.old)[0])
                      and x.get('.valueQuantity.comparator', None) == s.payload(s.old)[2]]
            if len({s.payload(s.new) for s in owners}) > 1:
                return None
            if owners:
                number, _, sign = owners[0].payload(owners[0].new)
                out[f'.resources[{k}].valueQuantity.value'] = number
                if sign is None:
                    out.pop(f'.resources[{k}].valueQuantity.comparator', None)
                else:
                    out[f'.resources[{k}].valueQuantity.comparator'] = sign
    if f.stage in FINDING_LISTS:
        base = FINDING_LISTS[f.stage]
        items = number_findings_rebuilt(findings(f.tool, base), slots, f.run.get('dictionary') or {})
        if items is None:
            return None
        if f.stage == 'payload' and not items:
            return {p: v for p, v in out.items() if not under(p, '.data_quality')}
        out = replaced(out, base, items, holds_list(f.tool, base))
        if SEVERITY_PATHS[f.stage] in f.tool:
            out[SEVERITY_PATHS[f.stage]] = worst(items)
    return out


def number_touched(tool, rebuilt, p):
    """The rebuild changed the field: it is on one side only, or its values differ."""
    return (p in tool) != (p in rebuilt) or (p in tool and not same(tool[p], rebuilt[p]))


def number_leaf_holds(f, rebuilt, p):
    """The plugin holds the rebuilt value at `p`, or the difference is one the rule of another
    fault allows on the rebuilt value: an entry of the --allowed file for this stage, not this
    fault's nor `runs-per-order`'s, lists the path, and its rule holds (as `older_rules_allow`)."""
    want, got = rebuilt.get(p, MISSING), f.plugin.get(p, MISSING)
    if (want is MISSING) == (got is MISSING) and (want is MISSING or same(want, got)):
        return True
    field = Field(f.stage, p, rebuilt, f.plugin, f.births, f.context_codes, f.facts, f.run, f.request, f.payload, f.check,
                  f.tool_stages, f.own_stages)
    entries = [e for e in f.run.get('allowed') or () if e['stage'] == f.stage and e['fault'] not in (NUMBER_FAULT, RUNS_FAULT)]
    return any(field.generic in e['paths'] and RULES[e['fault']](field) and (e['fault'] != CONTEXT_FAULT or context_value_holds(field))
               for e in entries)


def number_not_comment(f):
    """The request holds a numeric slot the tool read from a comment (`number_slots`). The field is
    one the rebuild of the tool's side with the plugin's numbers changes (`number_rebuilt`), and the
    plugin holds the rebuilt value there, or the rule of another fault allows the difference
    (`number_leaf_holds`)."""
    slots = number_slots(f)
    rebuilt = number_rebuilt(f, slots) if slots else None
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    if f.stage in FINDING_LISTS:
        base = FINDING_LISTS[f.stage]
        f.finding_change = under(f.path, base) and len(findings(f.tool, base)) != len(findings(f.plugin, base))
    return number_leaf_holds(f, rebuilt, f.path)


def number_old_held(f, slots):
    """True when the plugin's stage still holds a slot's value at the tool's number where that
    differs from the plugin's: an observation of the slot's run, place and code, a lab result of
    its codes and type, an Observation of its parameter, or a finding of its observation. Or when a
    lab result of its codes and type holds the plugin's text but not the plugin's number. Index free,
    for a stage whose lists `runs-per-order` works out."""
    for s in slots:
        if f.stage == 'observations':
            for base in ('.all', '.kept'):
                if any((x.get('.panelCode'), x.get('.datestamp'), x.get('.orderIndex'), x.get('.paramCode')) == (s.panel, s.stamp, s.j, s.code)
                       and same(x.get('.panelIndex'), s.index) and same(x.get('.value'), s.old) for x in findings(f.plugin, base)):
                    return True
        if f.stage == 'payload':
            old, new = s.payload(s.old), s.payload(s.new)
            for x in findings(f.plugin, '.lab_results'):
                if (x.get('.source_test_code'), x.get('.observation_code.concept_code'), x.get('.raw_result.disa_type_code')) != (s.panel, s.code, s.ty):
                    continue
                if old != new and same(x.get('.numeric_value'), old[0]) and x.get('.result_value') in s.old_texts():
                    return True
                if x.get('.result_value') == new[1] and not (same(x.get('.numeric_value'), new[0]) and x.get('.raw_result.numeric_comparator', None) == new[2]):
                    return True
        if f.stage == 'fhir' and s.payload(s.old)[::2] != s.payload(s.new)[::2]:
            if any(x.get('.resourceType') == 'Observation' and x.get('.code.coding[0].code') == s.code
                   and same(x.get('.valueQuantity.value'), s.payload(s.old)[0]) and x.get('.valueQuantity.comparator', None) == s.payload(s.old)[2]
                   for x in findings(f.plugin, '.resources')):
                return True
        if f.stage in FINDING_LISTS and any(s in number_finding_of(x, slots) for x in findings(f.plugin, FINDING_LISTS[f.stage])):
            return True
    return False


def number_check_wrong(check, slots):
    """True when the plugin's own check does not read its own number for a slot: each compared
    observation of the slot's run, place and code (`disa`) holds the plugin's number as `value`;
    its `numeric_value` field's source is that number; and its `result` field's source is one of
    the candidates `result_source` in `src/check_results.rs` gives (the number's text, the raw text
    where it differs, the parameter's description). No check stage, or a check with no twin: nothing
    to check, as under `taken-date-by-collected`."""
    if not isinstance(check, dict):
        return False
    v1 = check.get('v1') if isinstance(check.get('v1'), dict) else {}
    if v1.get('found') is not True:
        return False
    results = check.get('results') if isinstance(check.get('results'), dict) else {}
    rows = results.get('observations') if isinstance(results.get('observations'), list) else []
    for s in slots:
        for row in rows:
            disa = row.get('disa') if isinstance(row, dict) else None
            if not isinstance(disa, dict) or (disa.get('panel_code'), disa.get('order_index'), disa.get('param_code')) != (s.panel, s.j, s.code) \
                    or not same(disa.get('panel_index'), s.index):
                continue
            if not same(disa.get('value', MISSING), s.new):
                return True
            text = stringify_num(s.new)
            candidates = [text] + ([s.raw] if s.raw not in ('', text) else []) + ([disa['param_desc']] if disa.get('param_desc') else [])
            for field in row.get('fields') if isinstance(row.get('fields'), list) else []:
                if not isinstance(field, dict) or field.get('disa') is None:
                    continue
                if field.get('field') == 'numeric_value' and not same(field['disa'], s.new):
                    return True
                if field.get('field') == 'result' and field['disa'] not in candidates:
                    return True
    return False


def number_wrong(f):
    """True when a request in the `number-not-comment` gate does not hold the plugin's numbers:
    a slot's number is not finite, the tool's side does not rebuild (`number_rebuilt`), or a field
    the rebuild changes does not hold (`number_leaf_holds`); in the request stage, also when the
    plugin's own check does not read its own number (`number_check_wrong`). Where `runs-per-order`
    is allowed for the stage and works out its part of it (`RUNS_PARTS`), it asks this rule about
    each value it rebuilt there, and here that part must only not hold a slot at the tool's number
    (`number_old_held`); the rest of the stage, the observations' `all`, is checked as above. `f`
    is a probe of the request; a rule runs only for a field that differs, so a request that did
    not move would pass without this."""
    slots = number_slots(f)
    if not slots:
        return False
    runs_here = any(e['fault'] == RUNS_FAULT and e['stage'] == f.stage for e in f.run.get('allowed') or ())
    vouched = runs_here and f.facts.runs_gate and f.stage in RUNS_PARTS and f.tool_stages is not None and runs_stage_holds(f)
    if vouched and number_old_held(f, slots):
        return True
    rebuilt = number_rebuilt(f, slots)
    if rebuilt is None:
        return True
    paths = [p for p in set(rebuilt) | set(f.tool) if not (vouched and p.startswith(RUNS_PARTS[f.stage]))]
    if any(number_touched(f.tool, rebuilt, p) and not number_leaf_holds(f, rebuilt, p) for p in paths):
        return True
    return f.stage == 'request' and number_check_wrong(f.check, slots)


# ---- pairs-latest-runs ----
#
# The check pairs each kept source row of a panel and parameter with a v1 row (`diff_results` in
# `src/check_results.rs`). The tool paired the first source rows first, so where the source kept
# more runs than v1 holds, v1's row could meet an earlier run. Ruling P15: the plugin pairs each
# bucket as the tool does first. Where the kept rows outnumber v1's, v1 holds at least one, and
# that pairing leaves a row of v1 that is not a match, it pairs v1's N rows with the source's last
# N rows, each earlier row alone with its own reason (`latest_pairs`), and takes that only when
# every row of v1 then matches. v1 does not always hold the latest row, so the tool's pairing
# stands wherever it passes. The rule is gated on a bucket that takes the latest-rows pairing
# (`pairs_bucket`); any other bucket must be the tool's. It works
# the result level out again from the kept rows and v1's rows, with a port of the check's result
# level below (`pairs_results`), never from the plugin's check. The kept rows are the ones the
# check in that block was given: `check_input.kept` of the tool's line in the check alone, the
# plugin's own observations stage `kept` in the whole plugin (which the observations block holds
# to the tool's). v1's rows are the tool's own check's `v1.observations`. The gate does not ask that
# the source rows be different runs: two rows of one run are gated too, so the earlier row's reason
# names a row, not a run.

PAIRS_FAULT = 'pairs-latest-runs'
# The texts of `src/check_results.rs`, word for word.
PAIRS_EARLIER = 'earlier row of this test; v1 holds fewer rows'
PAIRS_OVERFLOW = 'v1 multi-occurrence overflow row (DISA stored single final value)'
PAIRS_V1_SYNTHESISED = 'v1 below-detection synthesis from DISA SCOM'
PAIRS_SOURCE_SYNTHESISED = 'DISA below-detection zero; v1 dropped per SCOM'
# `BELOW_DETECTION` in `src/check_results.rs`.
BELOW_COMMENTS = ('SCOM', 'VCOM')
BELOW_QUANTITATIVE = ('HIVVQ', 'HIVVM', 'HIVTL', 'HIVTM')
# `type_name` in `src/check_results.rs`.
TYPE_NAMES = {0: 'Extended', 1: 'Real/Integer', 2: 'Accounting', 3: 'Coded Comment', 4: 'Short Text', 5: 'Text', 6: 'Graphic',
              7: 'Date', 8: 'Time', 9: 'Header', 11: 'Snomed', 12: 'ICD10'}
SUMMARY_KEYS = ['observations_total', 'observations_match', 'observations_mismatch', 'observations_only_disa', 'observations_only_v1',
                'fields_total', 'fields_match', 'fields_mismatch', 'fields_only_disa', 'fields_only_v1']
FAILING = ('mismatch', 'only_v1')


class PairsObs:
    """One kept source observation, read from its toolchain JSON (`obs_from_toolchain_json`)."""

    def __init__(self, item):
        value = item['value']
        if value is None:
            value = float('nan')
        if isinstance(value, bool) or not isinstance(value, (str, int, float)):
            raise ValueError('value')
        self.value = float(value) if not isinstance(value, str) else value
        self.item = item
        self.panel, self.param = item['panelCode'], item['paramCode']
        self.panel_index, self.order_index = item['panelIndex'], item['orderIndex']
        self.desc, self.value_str, self.raw = item['paramDesc'], item['valueStr'], item['rawValue']
        self.type, self.resulted = item['type'], item['isResulted']
        texts = [self.panel, self.param, self.value_str, self.raw, self.type]
        if not all(isinstance(t, str) for t in texts) or len(self.type) != 1 or not (self.desc is None or isinstance(self.desc, str)) \
                or kind(self.panel_index) != 'number' or kind(self.order_index) != 'number' or not isinstance(self.resulted, bool):
            raise ValueError('kept item')
        self.panel_index = float(self.panel_index)

    def code(self):
        """`type_code`: the first UTF-16 unit of the type, as `charCodeAt(0)`."""
        c = ord(self.type)
        return c if c < 0x10000 else 0xD800 + ((c - 0x10000) >> 10)


class PairsV1:
    """One v1 row, read from the tool's check `v1.observations` (`V1Obs::to_json`)."""

    NUMBERS = ('obrSetId', 'obxSetId', 'obxSubId', 'siValue')
    TEXTS = ('paramDesc', 'rptResult', 'codedValue', 'resultType', 'abnormalFlag', 'rptRange', 'siUnits')

    def __init__(self, item):
        if not isinstance(item.get('panelCode'), str) or not isinstance(item.get('paramCode'), str):
            raise ValueError('v1 row')
        for k in self.NUMBERS:
            if item.get(k) is not None and kind(item.get(k)) != 'number':
                raise ValueError(k)
        for k in self.TEXTS:
            if item.get(k) is not None and not isinstance(item.get(k), str):
                raise ValueError(k)
        self.item = item
        self.panel, self.param = item['panelCode'], item['paramCode']
        self.obr, self.obx, self.sub, self.si = (None if item.get(k) is None else float(item[k]) for k in self.NUMBERS)
        self.desc, self.rpt, self.coded, self.result_type = item.get('paramDesc'), item.get('rptResult'), item.get('codedValue'), item.get('resultType')

    def json(self):
        """`v1_obs_json` in `src/check_results.rs`."""
        names = {'panelCode': 'panel_code', 'obrSetId': 'obr_set_id', 'obxSetId': 'obx_set_id', 'obxSubId': 'obx_sub_id', 'paramCode': 'param_code',
                 'paramDesc': 'param_desc', 'rptResult': 'rpt_result', 'codedValue': 'coded_value', 'resultType': 'result_type',
                 'abnormalFlag': 'abnormal_flag', 'rptRange': 'rpt_range', 'siValue': 'si_value', 'siUnits': 'si_units'}
        return {snake: self.item.get(camel) for camel, snake in names.items()}


def pairs_finite(x):
    return isinstance(x, float) and x == x and x not in (float('inf'), float('-inf'))


def pairs_js_number(x):
    """`js_number`: a number that is not finite is null."""
    return x if pairs_finite(x) else None


def pairs_js_text(x):
    """`String(x)` of a candidate: null, a text, or a number as JavaScript prints it."""
    if x is None:
        return 'null'
    if isinstance(x, str):
        return x
    if x != x:
        return 'NaN'
    if x in (float('inf'), float('-inf')):
        return 'Infinity' if x > 0 else '-Infinity'
    return js_string(x)


def pairs_js_round(x):
    """`js_round`: a half goes toward positive infinity."""
    if not pairs_finite(x):
        return x
    f = float(math.floor(x))
    return f + 1 if x - f >= 0.5 else f


def pairs_numbers_match(a, b):
    """`numbers_match` in `src/check_results.rs`."""
    if a == b:
        return True
    diff = abs(a - b)
    if diff < 1e-6:
        return True
    scale = max(abs(a), abs(b))
    if scale == 0:
        return diff < 1e-6
    if diff / scale < 5e-3:
        return True
    if pairs_js_round(a * 100) == pairs_js_round(b * 100):
        return True
    return pairs_js_round(a) == pairs_js_round(b) and diff / scale < 0.1


PAIRS_INEQUALITY = re.compile('(<=|>=|<|>)[' + re.escape(JS_SPACE) + ']*(-?[0-9]+(?:\\.[0-9]+)?)', re.ASCII)
PAIRS_OPS = {'<': lambda x, b: x < b, '<=': lambda x, b: x <= b, '>': lambda x, b: x > b, '>=': lambda x, b: x >= b}


def pairs_inequality(text):
    """`parse_inequality`: after a JavaScript trim, the whole text is a bound, ASCII digits."""
    m = PAIRS_INEQUALITY.fullmatch(js_trim(text))
    if not m:
        return None
    bound = float(m[2])
    return (m[1], bound) if pairs_finite(bound) else None


def pairs_empty(c):
    """`is_empty`: null, or a text that is only whitespace. A number never is."""
    return c is None or (isinstance(c, str) and not js_trim(c))


def pairs_fold(c):
    return js_trim(pairs_js_text(c)).lower()


def pairs_ci_loose(d, v):
    """`string_ci_loose`: equal, or one inside the other, after a trim and lower-casing."""
    if pairs_empty(d) or pairs_empty(v):
        return ('match' if pairs_empty(d) and pairs_empty(v) else 'only_v1' if pairs_empty(d) else 'only_disa'), None
    s, w = pairs_fold(d), pairs_fold(v)
    if s == w:
        return 'match', None
    if w in s or s in w:
        return 'match', 'substring match'
    return 'mismatch', 'string differs (no substring overlap)'


def pairs_number_of(c):
    if isinstance(c, float):
        return c if pairs_finite(c) else None
    return parse_number(c) if isinstance(c, str) else None


def pairs_normal(c):
    return c.replace('`', "'") if isinstance(c, str) else c


# A format mark (`format_marks` in `src/text.rs`): a caret and B, S or I. `re.sub` reads the text
# once from the left, as the Rust does, so a caret is part of at most one mark (format-marks, A21).
FORMAT_MARK = re.compile(r'\^[BSI]')


def without_format_marks(text):
    """`without_format_marks` in `src/check_cmp.rs`."""
    return FORMAT_MARK.sub('', text)


def pairs_text_line(o):
    """`is_text_line` in `src/observations.rs`: a text value of type 5 or 6."""
    return isinstance(o.value, str) and o.code() in (5, 6)


def pairs_marked_line(o):
    """A text line with a format mark in a text its `result` or `text_value` field compares (value,
    raw text, description): the line whose marks the check can set aside."""
    texts = [c for name, _, of_source, _ in PAIRS_FIELDS if name in MARKS_FIELDS for c in of_source(o) if isinstance(c, str)]
    return pairs_text_line(o) and any(FORMAT_MARK.search(c) for c in texts)


def pairs_loose(source, v1):
    """`loose_multi_candidate`: (status, reason)."""
    source = [c for c in source if not pairs_empty(c)]
    v1 = [c for c in v1 if not pairs_empty(c)]
    if not source or not v1:
        return ('match' if not source and not v1 else 'only_v1' if not source else 'only_disa'), None
    last = ('mismatch', 'no candidate pair matched')
    for d in source:
        d_num = pairs_number_of(d)
        d_bound = pairs_inequality(d) if isinstance(d, str) else None
        for v in v1:
            v_num = pairs_number_of(v)
            v_bound = pairs_inequality(v) if isinstance(v, str) else None
            if d_num is not None and v_num is not None and pairs_numbers_match(d_num, v_num):
                return 'match', 'numeric match within tolerance'
            if d_num is not None and v_bound is not None and PAIRS_OPS[v_bound[0]](d_num, v_bound[1]):
                return 'match', f'DISA {js_string(d_num)} satisfies v1 bound {v_bound[0]}{js_string(v_bound[1])}'
            if v_num is not None and d_bound is not None and PAIRS_OPS[d_bound[0]](v_num, d_bound[1]):
                return 'match', f'v1 {js_string(v_num)} satisfies DISA bound {d_bound[0]}{js_string(d_bound[1])}'
            r = pairs_ci_loose(pairs_normal(d), pairs_normal(v))
            if r[0] == 'match':
                return r
            last = r
    return last


def pairs_aside_match(source, v1):
    """`marks_aside_match` in `src/check_results.rs`: each non-empty source candidate with its
    format marks set aside against each non-empty v1 candidate, by `string_ci_loose` only; the
    first match, with its reason, or None."""
    v1 = [c for c in v1 if not pairs_empty(c)]
    for d in (c for c in source if not pairs_empty(c)):
        d = without_format_marks(d) if isinstance(d, str) else d
        for v in v1:
            status, how = pairs_ci_loose(pairs_normal(d), pairs_normal(v))
            if status == 'match':
                return 'match', f'{how} once format marks are set aside' if how else 'equal once format marks are set aside'
    return None


def pairs_field_marks(name, d, sc, vc):
    """`compare_field` in `src/check_results.rs`: the stored text first, as the tool; in a text
    line's `result` or `text_value`, where that is no match, the marks set aside."""
    r = pairs_loose(sc, vc)
    if r[0] == 'match' or name not in MARKS_FIELDS or not pairs_text_line(d):
        return r
    return pairs_aside_match(sc, vc) or r


# v1's yen sign, read as a backslash, and a run of two or more spaces, read as one (yen-and-spaces,
# A25). No other character is read as another.
YEN_SIGN = '¥'
SPACE_RUN = re.compile(' {2,}')
YEN_REASON = 'once a yen sign or a run of spaces is set aside'


def yen_and_spaces_aside(source, v1):
    """`yen_and_spaces_aside` in `src/check_cmp.rs`: in v1's text each U+00A5 read as U+005C, and
    on both sides each run of two or more U+0020 read as one. The source's yen sign stays."""
    return SPACE_RUN.sub(' ', source), SPACE_RUN.sub(' ', v1.replace(YEN_SIGN, '\\'))


def yen_ci_loose(d, v):
    """`loose_yen_and_spaces` in `src/check_cmp.rs`: `string_ci_loose` on the texts
    `yen_and_spaces_aside` gives, a number or null left as it is; the match with its reason, or
    None."""
    d = yen_and_spaces_aside(d, '')[0] if isinstance(d, str) else d
    v = yen_and_spaces_aside('', v)[1] if isinstance(v, str) else v
    status, how = pairs_ci_loose(d, v)
    return ('match', f"{how or 'equal'} {YEN_REASON}") if status == 'match' else None


def pairs_yen_match(source, v1, marks):
    """`yen_and_spaces_match` in `src/check_results.rs`: each non-empty source candidate, with its
    format marks set aside where `marks` (a text line), against each non-empty v1 candidate, by
    `yen_ci_loose`; the first match, with its reason, or None."""
    v1 = [c for c in v1 if not pairs_empty(c)]
    for d in (c for c in source if not pairs_empty(c)):
        d = pairs_normal(without_format_marks(d) if marks and isinstance(d, str) else d)
        for v in v1:
            hit = yen_ci_loose(d, pairs_normal(v))
            if hit:
                return hit
    return None


def pairs_field(name, d, sc, vc):
    """`check_field` in `src/check_results.rs`, the field as the check prints it: `compare_field`
    (`pairs_field_marks`), and in `result` or `text_value`, where that is no match, v1's yen sign
    read as a backslash and runs of spaces as one (`pairs_yen_match`, A25), on the marks-aside
    text in a text line and on the stored text in any other line, of any type (catalogue A25)."""
    r = pairs_field_marks(name, d, sc, vc)
    if r[0] == 'match' or name not in MARKS_FIELDS:
        return r
    return pairs_yen_match(sc, vc, pairs_text_line(d)) or r


def pairs_si(r):
    """`si_plausible`: finite, and from 1e-6 to 1e12."""
    return r.si is not None and pairs_finite(r.si) and 1e-6 <= abs(r.si) <= 1e12


def pairs_result_source(o):
    out = [o.value_str]
    if o.raw and o.raw != o.value_str:
        out.append(o.raw)
    if o.desc:
        out.append(o.desc)
    return out


def pairs_result_v1(r):
    out = [x for x in (r.rpt, r.coded) if x is not None] + ([stringify_num(r.si)] if pairs_si(r) else [])
    return out or [None]


def pairs_numeric_v1(r):
    out = [r.si] if pairs_si(r) else []
    if r.rpt is not None:
        t = js_trim(r.rpt)
        if t and (parse_number(t) is not None or pairs_inequality(t) is not None):
            out.append(t)
    return out or [None]


def pairs_coded_source(o):
    if not isinstance(o.value, str) or o.code() not in (0, 3, 4, 11, 12):
        return [None]
    return [o.value_str] + ([o.raw] if o.raw and o.raw != o.value_str else [])


def pairs_coded_v1(r):
    return [r.rpt, r.coded] if r.coded is not None and js_trim(r.coded) else [None]


def pairs_text_source(o):
    return [o.value_str] if isinstance(o.value, str) and o.code() in (5, 6) else [None]


def pairs_text_v1(r):
    if r.rpt is None:
        return [None]
    t = js_trim(r.rpt)
    if not t or (r.coded is not None and js_trim(r.coded)):
        return [None]
    typed_text = r.result_type is not None and js_trim(r.result_type).upper() == 'T'
    if not typed_text and (parse_number(t) is not None or pairs_inequality(t) is not None):
        return [None]
    return [r.rpt]


# The fields of `RESULT_FIELDS` whose `marks_aside` is set: in a text line, where the stored text
# does not match, they try again with the source's format marks set aside (`compare_field` in
# `src/check_results.rs`).
MARKS_FIELDS = ('result', 'text_value')

# `RESULT_FIELDS` in `src/check_results.rs`: (field, skip when both are empty, source, v1).
PAIRS_FIELDS = [
    ('result', False, pairs_result_source, pairs_result_v1),
    ('observation_desc', False, lambda o: ([o.desc] if o.desc is not None else []) + [o.param],
     lambda r: ([r.desc] if r.desc is not None else []) + [r.param]),
    ('numeric_value', True, lambda o: [o.value] if isinstance(o.value, float) else [None], pairs_numeric_v1),
    ('coded_value', True, pairs_coded_source, pairs_coded_v1),
    ('text_value', True, pairs_text_source, pairs_text_v1),
]


def pairs_value_text(v):
    return v if isinstance(v, str) else pairs_js_text(v)


def pairs_marked_panels(kept):
    """`synthesis_panels`: the panels a below-detection comment marks, first seen first."""
    out = []
    for o in kept:
        if o.param not in BELOW_COMMENTS or not o.resulted:
            continue
        if (js_trim(o.raw).upper() == 'TLINT' or js_trim(pairs_value_text(o.value)).lower().startswith('taqman log')) and o.panel not in out:
            out.append(o.panel)
    return out


def pairs_v1_synthesised(panel, param, r, panels):
    if panel not in panels or param not in BELOW_QUANTITATIVE:
        return False
    rpt = js_trim(r.rpt or '')
    return bool(rpt) and (pairs_inequality(rpt) is not None or parse_number(rpt) == 0.0)


def pairs_source_synthesised(panel, param, o, panels):
    if panel not in panels or param not in BELOW_QUANTITATIVE:
        return False
    return o.value == 0.0 if isinstance(o.value, float) else parse_number(o.value) == 0.0


def pairs_order(a, b):
    """`by_difference`: the sign of `a - b`, NaN as equal."""
    d = a - b
    return 1 if d > 0 else -1 if d < 0 else 0


def pairs_v1_level(a, b):
    """`v1_level`: None when equal (null and 0 differ), else `a - b` with null as 0."""
    return None if a == b else pairs_order(a or 0.0, b or 0.0)


def pairs_insertion_sort(items, cmp):
    """`insertion_sort`: stable, and it never fails, whatever the order says."""
    items = list(items)
    for i in range(1, len(items)):
        j = i
        while j > 0 and cmp(items[j - 1], items[j]) > 0:
            items[j - 1], items[j] = items[j], items[j - 1]
            j -= 1
    return items


def pairs_v1_cmp(x, y):
    for a, b in ((x.obr, y.obr), (x.obx, y.obx)):
        level = pairs_v1_level(a, b)
        if level is not None:
            return level
    return pairs_order(x.sub or 0.0, y.sub or 0.0)


def pairs_source_cmp(x, y):
    return pairs_order(x.panel_index, y.panel_index) or (x.order_index > y.order_index) - (x.order_index < y.order_index)


def pairs_result_match(d, r, aside):
    """The match test of `align_bucket`: the `result` field on the stored text
    (`result_matches`), or with `aside` by `compare_field`, the stored text first and in a text
    line the format marks set aside after that (`result_matches_marks_aside`, A23). Never v1's yen
    sign or the runs of spaces: the yen try is for a field of a pair only (A25)."""
    sc, vc = pairs_result_source(d), pairs_result_v1(r)
    return (pairs_field_marks('result', d, sc, vc) if aside else pairs_loose(sc, vc))[0] == 'match'


def pairs_align(source, v1, aside=False):
    """`align_bucket`: for each source row, the first unused v1 row whose `result` matches
    (`pairs_result_match`), else the first unused one; unused v1 rows follow."""
    used = [False] * len(v1)
    out = []
    for d in source:
        best = next((i for i in range(len(v1)) if not used[i] and pairs_result_match(d, v1[i], aside)), None)
        if best is None:
            best = next((i for i in range(len(v1)) if not used[i]), None)
        if best is None:
            out.append((d, None))
        else:
            used[best] = True
            out.append((d, v1[best]))
    return out + [(None, v1[i]) for i in range(len(v1)) if not used[i]]


def pairs_v1_rows_match(rows):
    """`v1_rows_match`: every row that holds a v1 row has the row status match (the rollup of its
    fields, or a synthesised or overflow match)."""
    return all(r['status'] == 'match' for r in rows if r['openldr_v1'] is not None)


def pairs_bucket(panel, param, source, v1, panels):
    """The rows of one sorted bucket as `diff_results` gives them, which attempt they are (None for
    the tool's pairing, PAIRS_FAULT, ASIDE_FAULT), and whether the tool's pairing leaves a row of
    v1 that is not a match. The tool's pairing first (`pairs_align` over the bucket). Where it
    leaves such a row: where 1 <= v1's N < the source's count, v1's N rows meet the last N source
    rows, each earlier source row first and alone (ruling P15); then, where that does not apply or
    does not win, `pairs_align` over the bucket with the format marks set aside in its match test
    (A23). A later attempt is taken only when every row of v1 then matches. Else the tool's
    pairing stands."""
    main = [pairs_row(panel, param, i, d, v, False, panels, source) for i, (d, v) in enumerate(pairs_align(source, v1))]
    if pairs_v1_rows_match(main):
        return main, None, False
    if 1 <= len(v1) < len(source):
        n = len(source) - len(v1)
        pairs = [(d, None) for d in source[:n]] + pairs_align(source[n:], v1)
        latest = [pairs_row(panel, param, i, d, v, i < n, panels, source) for i, (d, v) in enumerate(pairs)]
        if pairs_v1_rows_match(latest):
            return latest, PAIRS_FAULT, True
    aside = [pairs_row(panel, param, i, d, v, False, panels, source) for i, (d, v) in enumerate(pairs_align(source, v1, aside=True))]
    return (aside, ASIDE_FAULT, True) if pairs_v1_rows_match(aside) else (main, None, True)


def pairs_source_json(o):
    """`source_obs_json` in `src/check_results.rs`."""
    code = o.code()
    return {'panel_code': o.panel, 'panel_index': pairs_js_number(o.panel_index), 'order_index': o.item['orderIndex'], 'param_code': o.param,
            'param_desc': o.desc, 'value': o.value if isinstance(o.value, str) else pairs_js_number(o.value), 'type': o.type,
            'type_name': TYPE_NAMES.get(code, f'code:{code}'), 'is_resulted': o.resulted}


def pairs_cell(c):
    return pairs_js_number(c) if isinstance(c, float) else c


def pairs_row(panel, param, i, d, v, earlier, panels, source_bucket):
    """One row of `diff_results` in the tool's JSON form."""
    if d is None:
        synthesised = pairs_v1_synthesised(panel, param, v, panels)
    elif v is None:
        synthesised = pairs_source_synthesised(panel, param, d, panels)
    else:
        synthesised = False
    overflow = d is None and v is not None and not synthesised and bool(source_bucket)
    earlier = earlier and not synthesised
    fields = []
    for name, skip_when_empty, of_source, of_v1 in PAIRS_FIELDS:
        sc = of_source(d) if d is not None else [None]
        vc = of_v1(v) if v is not None else [None]
        if skip_when_empty:
            s_empty, v_empty = all(pairs_empty(c) for c in sc), all(pairs_empty(c) for c in vc)
            if (s_empty and v_empty) or (s_empty and d is not None and v is not None):
                continue
        if d is not None and v is not None:
            status, reason = pairs_field(name, d, sc, vc)
        elif d is None:
            reason = PAIRS_V1_SYNTHESISED if synthesised else PAIRS_OVERFLOW if overflow else None
            status = 'match' if reason else 'only_v1'
        else:
            reason = PAIRS_SOURCE_SYNTHESISED if synthesised else PAIRS_EARLIER if earlier else None
            status = 'match' if synthesised else 'only_disa'
        field = {'field': name, 'status': status, 'disa': pairs_cell(sc[0]), 'openldr_v1': pairs_cell(vc[0])}
        if reason is not None:
            field['reason'] = reason
        fields.append(field)
    if synthesised or overflow:
        status = 'match'
    elif d is None:
        status = 'only_v1'
    elif v is None:
        status = 'only_disa'
    else:
        status = next((s for s in ('mismatch', 'only_disa', 'only_v1') if any(x['status'] == s for x in fields)), 'match')
    row = {'panel_code': panel, 'param_code': param, 'occurrence': i, 'status': status,
           'disa': pairs_source_json(d) if d is not None else None, 'openldr_v1': v.json() if v is not None else None, 'fields': fields}
    if overflow or earlier:
        row['reason'] = PAIRS_OVERFLOW if overflow else PAIRS_EARLIER
    return row


def pairs_results(kept_items, v1_items, every=False):
    """The result level of the check with the plugin's pairing, worked out again from the kept
    rows and v1's rows: (rows, the (panel, param) of each gated bucket, one that takes the
    latest-rows pairing, and the gate of `pairs-marks-aside`). That gate maps the (panel, param) of
    each bucket that holds a marked line (`pairs_marked_line`) and whose tool's pairing leaves a row
    of v1 that is not a match to whether it takes the marks-aside pairing. The rows are those of
    the gated buckets only, or of every bucket with `every`; without `every` only the buckets
    where v1 holds fewer rows are read, and the marks-aside gate holds only those. None when a row
    cannot be read as the check reads it."""
    try:
        kept = [PairsObs(x) for x in kept_items]
        v1 = [PairsV1(x) for x in v1_items]
    except (KeyError, TypeError, ValueError, AttributeError):
        return None
    panels = pairs_marked_panels(kept)
    groups_s, groups_v = {}, {}
    for o in kept:
        groups_s.setdefault(f'{o.panel}\t{o.param}', []).append(o)
    for r in v1:
        groups_v.setdefault(f'{r.panel}\t{r.param}', []).append(r)
    keys = sorted(set(groups_s) | set(groups_v), key=lambda k: k.encode('utf-16-be', 'surrogatepass'))
    rows, gated, aside = [], set(), {}
    for k in keys:
        parts = k.split('\t')
        panel, param = parts[0], parts[1] if len(parts) > 1 else ''
        if not every and not 1 <= len(groups_v.get(k, [])) < len(groups_s.get(k, [])):
            continue
        source = pairs_insertion_sort(groups_s.get(k, []), pairs_source_cmp)
        v1_bucket = pairs_insertion_sort(groups_v.get(k, []), pairs_v1_cmp)
        bucket_rows, taken, tool_fails = pairs_bucket(panel, param, source, v1_bucket, panels)
        if taken == PAIRS_FAULT:
            gated.add((panel, param))
        if tool_fails and any(pairs_marked_line(o) for o in source):
            aside[(panel, param)] = taken == ASIDE_FAULT
        if taken == PAIRS_FAULT or every:
            rows += bucket_rows
    return rows, gated, aside


def pairs_summary(rows):
    """`ResultSummary` counted from the rows, in the tool's names."""
    out = dict.fromkeys(SUMMARY_KEYS, 0)
    for row in rows:
        out['observations_total'] += 1
        out[f"observations_{row.get('status')}"] = out.get(f"observations_{row.get('status')}", 0) + 1
        for x in row.get('fields') or []:
            out['fields_total'] += 1
            out[f"fields_{x.get('status')}"] = out.get(f"fields_{x.get('status')}", 0) + 1
    return out


def pairs_results_pass(summary):
    """`ResultDiff::passed`: no mismatch and nothing only in v1, at either level."""
    return all(summary.get(f'{level}_{s}') == 0 for level in ('observations', 'fields') for s in FAILING)


def pairs_request_pass(check):
    """`RequestDiff::passed`: nothing but matches, read from the check's request summary and from
    each of its request fields, so a summary that undercounts a field does not pass."""
    request = check.get('request') if isinstance(check.get('request'), dict) else {}
    summary = request.get('summary') if isinstance(request.get('summary'), dict) else {}
    fields = request.get('fields')
    return (all(summary.get(k) == 0 for k in ('mismatch', 'only_disa', 'only_v1'))
            and isinstance(fields, list) and all(isinstance(x, dict) and x.get('status') == 'match' for x in fields))


def pairs_check_rows(check):
    """The result rows of a check, or None when it has none to read."""
    results = check.get('results') if isinstance(check, dict) and isinstance(check.get('results'), dict) else None
    rows = results.get('observations') if results is not None else None
    return rows if isinstance(rows, list) and all(isinstance(r, dict) for r in rows) else None


def pairs_worked_out(f):
    """`pairs_results` (rows, gated buckets, marks-aside gate) worked out again for the request of
    the probe or field `f`, from the kept rows the check of its block was given and the tool's own
    check's v1 rows; None when they cannot be read or the tool found no twin. Cached on the
    request's two lines."""
    key = (f.rs_stage, id(f.tool_stages), id(f.own_stages), id(f.check_input))
    hit = PAIRS_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages and hit[2] is f.check_input:
        return hit[3]
    tool_check = (f.tool_stages or {}).get('check')
    v1 = tool_check.get('v1') if isinstance(tool_check, dict) else None
    v1_items = v1.get('observations') if isinstance(v1, dict) and v1.get('found') is True else None
    if f.rs_stage == 'check_alone':
        kept = (f.check_input or {}).get('kept') if isinstance(f.check_input, dict) else None
    else:
        obs = (f.own_stages or {}).get('observations')
        kept = obs.get('kept') if isinstance(obs, dict) else None
    out = None
    if f.rs_stage in CHECK_STAGES and isinstance(v1_items, list) and isinstance(kept, list):
        out = pairs_results(kept, v1_items)
    PAIRS_CACHE[key] = (f.tool_stages, f.own_stages, f.check_input, out)
    return out


PAIRS_CACHE = {}


def pairs_bucket_rows(rows, bucket):
    return [r for r in rows if (r.get('panel_code'), r.get('param_code')) == bucket]


def pairs_rebuilt(f):
    """The tool's check, flat, with each gated bucket's rows replaced by the rows worked out again,
    the summary counted again from the rows and `passed` decided again. None when nothing is gated,
    or the tool's check does not hold each gated bucket's source rows in place. Cached with
    `pairs_worked_out`."""
    worked = pairs_worked_out(f)
    if worked is None or not worked[1]:
        return None
    key = ('rebuilt', f.rs_stage, id(f.tool_stages), id(f.own_stages), id(f.check_input))
    hit = PAIRS_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages and hit[2] is f.check_input:
        return hit[3]
    rows, gated = worked[:2]
    tool_check = f.tool_stages.get('check')
    tool_rows = pairs_check_rows(tool_check)
    out = None
    if tool_rows is not None:
        new_rows = list(tool_rows)
        for bucket in gated:
            want = pairs_bucket_rows(rows, bucket)
            at = [i for i, r in enumerate(tool_rows) if (r.get('panel_code'), r.get('param_code')) == bucket]
            if len(at) != len(want) or not all(same_json(tool_rows[i].get('disa'), w['disa']) for i, w in zip(at, want)):
                break
            for i, w in zip(at, want):
                new_rows[i] = w
        else:
            summary = pairs_summary(new_rows)
            rebuilt = dict(tool_check)
            rebuilt['results'] = {**tool_check['results'], 'observations': new_rows, 'summary': summary}
            rebuilt['passed'] = pairs_request_pass(tool_check) and pairs_results_pass(summary)
            out = flatten(rebuilt, '', {})
    PAIRS_CACHE[key] = (f.tool_stages, f.own_stages, f.check_input, out)
    return out


def pairs_latest_runs(f):
    """A field of the check alone or of the whole plugin's check that the pairing moves: the
    rebuild of the tool's check (`pairs_rebuilt`) changes it, and the plugin holds the rebuilt
    value."""
    if f.rs_stage not in CHECK_STAGES:
        return False
    rebuilt = pairs_rebuilt(f)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    return pairs_holds(rebuilt.get(f.path, MISSING), f.b)


def pairs_holds(want, got):
    """Both missing, or both there and the same."""
    return (want is MISSING) == (got is MISSING) and (want is MISSING or same(want, got))


def pairs_check_wrong(check, rows, gated):
    """True when a check does not hold the result level worked out again for each gated bucket:
    no twin, a gated bucket's rows not those worked out, or a summary or verdict that its own rows
    do not give."""
    if not isinstance(check, dict) or not isinstance(check.get('v1'), dict) or check['v1'].get('found') is not True:
        return True
    own = pairs_check_rows(check)
    if own is None:
        return True
    for bucket in gated:
        want, got = pairs_bucket_rows(rows, bucket), pairs_bucket_rows(own, bucket)
        if len(want) != len(got) or not all(same_json(w, g) for w, g in zip(want, got)):
            return True
    summary = pairs_summary(own)
    if not same_json(check['results'].get('summary'), summary):
        return True
    return not held(check.get('passed', MISSING), pairs_request_pass(check) and pairs_results_pass(summary))


def pairs_wrong(f):
    """True when a request with a gated bucket does not hold the pairing worked out again
    (`pairs_check_wrong`), and in the check alone also when a field the rebuild of the tool's check
    moves does not hold its rebuilt value. `f` is a probe of the request; a rule runs only for a
    field that differs, so a request that did not move would pass without this."""
    worked = pairs_worked_out(f)
    if worked is None or not worked[1]:
        return False
    if pairs_check_wrong((f.own_stages or {}).get(f.rs_stage), *worked[:2]):
        return True
    if f.rs_stage != 'check_alone':
        return False
    # Where a bucket holds a marked text line (`format-marks`), the plugin's check moves there too:
    # the rebuild of both, worked out by the same port, is the one to hold.
    marks = marks_worked_out(f)
    rebuilt = marks_check_rebuilt(f) if marks is not None and (marks[1] or marks[5]) else pairs_rebuilt(f)
    if rebuilt is None:
        return True
    return any(number_touched(f.tool, rebuilt, p) and not pairs_holds(rebuilt.get(p, MISSING), f.plugin.get(p, MISSING))
               for p in set(rebuilt) | set(f.tool))


# ---- format-marks ----
#
# Cytology, histology and semen reports hold the format marks `^B`, `^S` and `^I` in their text
# results; v1 never has them. The plugin keeps them in the stored text. Two outputs move, and
# both are worked out again here:
# - the audit adds one finding, `result_text_format_marks` (`result_format_marks` in
#   `src/audit.rs`), info, after the result findings and before the patient findings, the dates
#   finding and the birth dates finding, as `detect` runs the rules. Its details hold the number of
#   text lines whose value holds a mark and the marks seen, sorted, each once. The payload's
#   `data_quality` block carries it, and comes with it where the tool had no finding. The rule
#   is gated on the request's own raw rows: a test run's slot of type 5 or 6 whose value, as
#   `result_item` in `src/request.rs` reads it (`marks_value`), holds a mark. It counts the lines
#   from those values, over the text lines of the plugin's own observations `kept` (the list the
#   audit reads, which the observations block holds to the tool's), each of which must be one of
#   those slots with that value (`marks_wanted`). The tool's side is rebuilt with the finding and
#   the worst severity (`marks_rebuilt`); a field it moves must hold the rebuilt value, or be a
#   change the rule of another fault allows on it (`marks_leaf_holds`). On a request in the gate of
#   `number-not-comment` too, the rebuild starts from that rule's rebuild (`marks_start`): the
#   finding the tool's number gave goes and this one comes, often at the same index, and a field
#   only this finding has is touched only against the rebuild of both.
# - the check, in a text line, compares the `result` and `text_value` fields on the stored text
#   first, as the tool does, and where that is no match tries again with the source's marks set
#   aside (`compare_field` in `src/check_results.rs`). The pairing reads the stored text first, as
#   the tool's does; only where that fails is the bucket paired again, with the latest rows and then
#   with the marks set aside in the match test (`pairs-marks-aside`, below). The port of the check's
#   result level above follows it (`pairs_field`, `pairs_aside_match`, `pairs_bucket`). In both
#   check blocks, a bucket holding a kept text line with a mark in a value it compares
#   (`marks_worked_out`) is worked out again with the port, and the tool's check rebuilt with it
#   (`marks_check_rebuilt`). Only these may move under this rule, each to the rebuilt value: the
#   status and reason of the `result` and `text_value` fields of a marked line, that line's row
#   status, the summary and `passed`. The v1 column, the printed values and every other row are the
#   tool's, but where `pairs-marks-aside` moves the pairing. The kept rows are those of
#   `pairs-latest-runs`.

MARKS_FAULT = 'format-marks'
MARKS_CLASS = 'result_text_format_marks'
# The classes `detect` in `src/audit.rs` gives after the format marks finding.
AFTER_MARKS = {'dob_future_dated', 'dob_after_specimen_date', 'sex_code_invalid', DATES_CLASS, BIRTHS_CLASS}
# A request in the gate whose lines cannot be worked out: its probe fails.
MARKS_UNKNOWN = object()


def marks_value(run, slot, texts, dictionary):
    """The value `result_item` in `src/request.rs` gives a slot that is not numeric, trimmed, NULs
    dropped. When the run's test code is not blank and the dictionary has the parameter (its lookup
    code, `sql_key`): the first text row of the slot (same test code by `sql_key`, same index, same
    frame) that is not blank replaces it, up to its first `º`; else a comment of the parameter's
    context whose code is the raw text trimmed with its NULs dropped, when the raw text is not blank
    and the comment is not. `run` and `slot` are as `number_rows` and `test_slots` give them."""
    code_text, index, _, _ = run
    _, lookup, ty, raw, frame = slot
    contexts, comments = dictionary.get('contexts') or {}, dictionary.get('comments') or {}
    result = raw
    if js_trim(code_text) and sql_key(lookup) in contexts:
        row = next((t for t in texts if sql_key(t[0]) == sql_key(code_text) and t[1] == index and t[2] == frame), None)
        if row is not None and js_trim(row[3]):
            result = row[3].split('º')[0]
        else:
            context = contexts[sql_key(lookup)]
            if ty not in NUMERIC_TYPES and context != -1 and js_trim(result) and js_trim(result.replace('\0', ' ')):
                found = comments.get((context, sql_key(js_trim(result).replace('\0', ''))))
                if found is not None and js_trim(found):
                    result = found
    return js_trim(result.replace('\0', ''))


def marks_wanted(f):
    """The gate of `format-marks` in the audit and the payload, and what it gives. None outside the
    gate: no slot of type 5 or 6 of the request's runs (`Facts.numbers`) has a value (`marks_value`)
    that holds a format mark. Else (lines, marks): over the text lines of the plugin's own
    observations `kept` (type 5 or 6, a text value), the count of those whose value holds a mark
    and the marks seen, sorted, each once. Each such line must be a slot of its run (test code,
    index, datestamp, place, parameter code and type, as `flatten` in `src/observations.rs` writes
    them) whose value is the line's `valueStr`; else MARKS_UNKNOWN, as with no dictionary or no
    kept list. A mark only in a run the plugin dropped gives (0, [])."""
    if not f.facts.readable or not f.facts.numbers:
        return None
    if 'marks' in f.facts.cache:
        return f.facts.cache['marks']
    runs, texts = f.facts.numbers
    dictionary = f.run.get('dictionary')
    slots = [(run, j, slot) for run in runs for j, slot in enumerate(run[3]) if slot[2] in (5, 6)]
    out = None
    if slots and dictionary is None:
        out = MARKS_UNKNOWN
    elif slots:
        values = [(run, j, slot, marks_value(run, slot, texts, dictionary)) for run, j, slot in slots]
        if any(FORMAT_MARK.search(v) for *_, v in values):
            out = marks_lines(f, values)
    f.facts.cache['marks'] = out
    return out


def marks_lines(f, values):
    """(lines, marks) of the plugin's own kept text lines, each worked out from its slot's value in
    `values`, or MARKS_UNKNOWN (see `marks_wanted`)."""
    obs = (f.own_stages or {}).get('observations')
    kept = obs.get('kept') if isinstance(obs, dict) else None
    if not isinstance(kept, list):
        return MARKS_UNKNOWN
    lines, seen = 0, set()
    for x in kept:
        t = x.get('type') if isinstance(x, dict) else None
        if not isinstance(t, str) or len(t) != 1:
            return MARKS_UNKNOWN
        if ord(t) not in (5, 6) or not isinstance(x.get('value'), str):
            continue
        found = {v for run, j, slot, v in values
                 if (js_trim(run[0]), run[2], slot[0], slot[2]) == (x.get('panelCode'), x.get('datestamp'), x.get('paramCode'), ord(t))
                 and same(x.get('orderIndex'), j) and same(x.get('panelIndex'), run[1] if pairs_finite(run[1]) else 0.0)}
        if len(found) != 1 or x.get('valueStr') not in found:
            return MARKS_UNKNOWN
        marks = FORMAT_MARK.findall(x['valueStr'])
        if marks:
            lines += 1
            seen.update(marks)
    return lines, sorted(seen)


def marks_finding(lines, marks):
    """The finding `result_format_marks` in `src/audit.rs` gives, flat, as `findings` gives it."""
    out = {'.class': MARKS_CLASS, '.severity': 'info', '.message': f'{lines} result line(s) hold format marks.',
           '.details.lines': lines, '.details.marks[#len]': len(marks)}
    for i, m in enumerate(marks):
        out[f'.details.marks[{i}]'] = m
    return out


def marks_start(f):
    """The side the marks rebuild starts from. Where the allowed file names `number-not-comment`
    for the stage and the request holds a slot in that fault's gate (`number_slots`), the tool's
    side rebuilt with the plugin's numbers (`number_rebuilt`), so a field is touched or not against
    the rebuild of both faults; None when that rebuild cannot be made. Else the tool's side."""
    if any(e['fault'] == NUMBER_FAULT and e['stage'] == f.stage for e in f.run.get('allowed') or ()):
        slots = number_slots(f)
        if slots:
            return number_rebuilt(f, slots)
    return f.tool


def marks_rebuilt(f, want):
    """The tool's side of the audit or the payload (`marks_start`) with the finding of `want` put
    before the first finding of a class in AFTER_MARKS, else last, and the worst severity of the
    list. In the payload, where that side has no `data_quality` block, the block comes with it,
    stamped with the `now` of run.json. The side as it is when `want` counts no line or the list
    already holds the finding. None when the block would come and run.json gives no `now`, or the
    side cannot be made."""
    start = marks_start(f)
    if start is None:
        return None
    base = FINDING_LISTS[f.stage]
    items = findings(start, base)
    lines, marks = want
    if not lines or any(x.get('.class') == MARKS_CLASS for x in items):
        return dict(start)
    at = next((i for i, x in enumerate(items) if x.get('.class') in AFTER_MARKS), len(items))
    items = items[:at] + [marks_finding(lines, marks)] + items[at:]
    out = replaced(start, base, items)
    if f.stage == 'payload' and not has_block(start):
        if not isinstance(f.now, str):
            return None
        out['.data_quality.audited_at'] = f.now
        out['.data_quality.max_severity'] = worst(items)
    elif SEVERITY_PATHS[f.stage] in start:
        out[SEVERITY_PATHS[f.stage]] = worst(items)
    return out


def marks_leaf_holds(f, rebuilt, p):
    """The plugin holds the rebuilt value at `p`, or the difference is one the rule of another
    fault allows on the rebuilt value: an entry of the --allowed file for this stage, not this
    fault's nor `runs-per-order`'s, lists the path, and its rule holds (as `number_leaf_holds`)."""
    want, got = rebuilt.get(p, MISSING), f.plugin.get(p, MISSING)
    if pairs_holds(want, got):
        return True
    field = Field(f.stage, p, rebuilt, f.plugin, f.births, f.context_codes, f.facts, f.run, f.request, f.payload, f.check,
                  f.tool_stages, f.own_stages)
    entries = [e for e in f.run.get('allowed') or () if e['stage'] == f.stage and e['fault'] not in (MARKS_FAULT, RUNS_FAULT)]
    return any(field.generic in e['paths'] and RULES[e['fault']](field) and (e['fault'] != CONTEXT_FAULT or context_value_holds(field))
               for e in entries)


MARKS_CACHE = {}


def marks_line_key(disa):
    """A kept row's place, from its `disa` as the check writes it, or from a `PairsObs`."""
    if isinstance(disa, PairsObs):
        return (disa.panel, float(disa.panel_index), float(disa.item['orderIndex']), disa.param)
    if not isinstance(disa, dict) or kind(disa.get('panel_index')) != 'number' or kind(disa.get('order_index')) != 'number':
        return None
    return (disa.get('panel_code'), float(disa['panel_index']), float(disa['order_index']), disa.get('param_code'))


def marks_worked_out(f):
    """(rows, marked, gated, lines, aside, yen) for the request of a check block's probe or field
    `f`: the rows of every bucket worked out again by the port (`pairs_results`), the (panel,
    param) of each bucket that holds a kept text line with a format mark in a text its `result` or
    `text_value` field compares (value, raw text, description, `pairs_marked_line`), the buckets
    `pairs-latest-runs` gates, the place (`marks_line_key`) of each such marked line, the gate
    of `pairs-marks-aside` (a marked bucket whose tool's pairing fails, mapped to whether it takes
    the marks-aside pairing), and the buckets `yen-and-spaces` gates (`yen_buckets`). The kept rows
    and v1's rows are those of `pairs_worked_out`. None when they cannot be read or the tool found
    no twin. Cached on the request's two lines."""
    key = (f.rs_stage, id(f.tool_stages), id(f.own_stages), id(f.check_input))
    hit = MARKS_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages and hit[2] is f.check_input:
        return hit[3]
    tool_check = (f.tool_stages or {}).get('check')
    v1 = tool_check.get('v1') if isinstance(tool_check, dict) else None
    v1_items = v1.get('observations') if isinstance(v1, dict) and v1.get('found') is True else None
    if f.rs_stage == 'check_alone':
        kept = (f.check_input or {}).get('kept') if isinstance(f.check_input, dict) else None
    else:
        obs = (f.own_stages or {}).get('observations')
        kept = obs.get('kept') if isinstance(obs, dict) else None
    out = None
    if f.rs_stage in CHECK_STAGES and isinstance(v1_items, list) and isinstance(kept, list):
        worked = pairs_results(kept, v1_items, every=True)
        if worked is not None:
            marked, lines = set(), set()
            objs = [PairsObs(x) for x in kept]
            for o in objs:
                if pairs_marked_line(o):
                    marked.add((o.panel, o.param))
                    lines.add(marks_line_key(o))
            out = (worked[0], marked, worked[1], lines, worked[2], yen_buckets(objs, [PairsV1(x) for x in v1_items]))
    MARKS_CACHE[key] = (f.tool_stages, f.own_stages, f.check_input, out)
    return out


def marks_check_rebuilt(f):
    """The tool's check, flat, with the rows of each marked, gated or yen-and-spaces bucket
    replaced by the rows worked out again, the summary counted again from the rows and `passed`
    decided again. None when nothing is marked or in the yen-and-spaces gate, or the tool's check
    does not hold each such bucket's source rows in place. Cached with `marks_worked_out`."""
    worked = marks_worked_out(f)
    if worked is None or not (worked[1] or worked[5]):
        return None
    key = ('rebuilt', f.rs_stage, id(f.tool_stages), id(f.own_stages), id(f.check_input))
    hit = MARKS_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages and hit[2] is f.check_input:
        return hit[3]
    rows, marked, gated = worked[:3]
    tool_check = f.tool_stages.get('check')
    tool_rows = pairs_check_rows(tool_check)
    out = None
    if tool_rows is not None:
        new_rows = list(tool_rows)
        for bucket in marked | gated | worked[5]:
            want = pairs_bucket_rows(rows, bucket)
            at = [i for i, r in enumerate(tool_rows) if (r.get('panel_code'), r.get('param_code')) == bucket]
            if len(at) != len(want) or not all(same_json(tool_rows[i].get('disa'), w['disa']) for i, w in zip(at, want)):
                break
            for i, w in zip(at, want):
                new_rows[i] = w
        else:
            summary = pairs_summary(new_rows)
            rebuilt = dict(tool_check)
            rebuilt['results'] = {**tool_check['results'], 'observations': new_rows, 'summary': summary}
            rebuilt['passed'] = pairs_request_pass(tool_check) and pairs_results_pass(summary)
            out = flatten(rebuilt, '', {})
    MARKS_CACHE[key] = (f.tool_stages, f.own_stages, f.check_input, out)
    return out


def marks_check_field(f):
    """A field of a check block that the marks move: the rebuild (`marks_check_rebuilt`) changes
    it, and the plugin holds the rebuilt value. It is `passed`, a count of the summary, the status
    of the row of a marked line, or the status or reason of that row's `result` or `text_value`
    field (the tool's row at that place names the field). Nothing else: the v1 column, the printed
    values and every other row must be the tool's. A row of a bucket only `pairs-latest-runs`
    gates is that rule's, and a row the marks-aside pairing moves is `pairs-marks-aside`'s. A
    request with no marked line is not this rule's, though the rebuild holds the buckets of
    `yen-and-spaces` too."""
    worked = marks_worked_out(f)
    if worked is None or not worked[1]:
        return False
    rebuilt = marks_check_rebuilt(f)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    m = re.fullmatch(r'\.results\.observations\[(\d+)\](?:\.status|\.fields\[(\d+)\]\.(?:status|reason))', f.path)
    if m:
        rows = pairs_check_rows(f.tool_stages.get('check'))
        i = int(m[1])
        if i >= len(rows) or marks_line_key(rows[i].get('disa')) not in marks_worked_out(f)[3]:
            return False
        if m[2] is not None:
            fields = rows[i].get('fields') if isinstance(rows[i].get('fields'), list) else []
            k = int(m[2])
            if k >= len(fields) or not isinstance(fields[k], dict) or fields[k].get('field') not in MARKS_FIELDS:
                return False
    elif f.path != '.passed' and not f.path.startswith('.results.summary.'):
        return False
    return pairs_holds(rebuilt.get(f.path, MISSING), f.b)


def marks_runs_vouch(f):
    """True when `runs-per-order` is allowed for the stage, the request is in its gate and every
    check of it holds (`runs_stage_holds`). That rule rebuilt the finding list and asked this one
    about each leaf of it that differs (`older_rules_allow`), so this one takes those leaves, the
    worst severity and the block's stamp as they are; its probe still holds the finding itself."""
    runs_here = any(e['fault'] == RUNS_FAULT and e['stage'] == f.stage for e in f.run.get('allowed') or ())
    return runs_here and f.facts.runs_gate and f.tool_stages is not None and runs_stage_holds(f)


def format_marks(f):
    """In the audit and the payload: the request is in the gate (`marks_wanted`), the field is one
    the rebuild of the tool's side with the finding moves (`marks_rebuilt`), and the plugin holds
    the rebuilt value there, or the rule of another fault allows the difference (`marks_leaf_holds`).
    Where `runs-per-order` vouches for the stage (`marks_runs_vouch`), a leaf of the finding list,
    the worst severity or the block's stamp. In a check block: `marks_check_field`."""
    if f.rs_stage in CHECK_STAGES:
        return marks_check_field(f)
    if f.stage not in FINDING_LISTS:
        return False
    want = marks_wanted(f)
    if want is None or want is MARKS_UNKNOWN:
        return False
    base = FINDING_LISTS[f.stage]
    if (under(f.path, base) or f.generic in (SEVERITY_PATHS[f.stage], '.data_quality.audited_at')) and marks_runs_vouch(f):
        f.finding_change = True
        return True
    rebuilt = marks_rebuilt(f, want)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path) or not marks_leaf_holds(f, rebuilt, f.path):
        return False
    f.finding_change = True
    return True


def marks_wrong(f):
    """True when a request in the gate does not hold what the marks give. In the audit and the
    payload (`marks_wanted`): the lines cannot be worked out; the plugin's list does not hold
    exactly the finding they give, once, or none when they give no line; its worst severity is not
    the worst of its list; in the payload its block is there without a finding or missing with one;
    or a field the rebuild of the tool's side moves does not hold (`marks_leaf_holds`). Where
    `runs-per-order` is allowed for the stage and every check of it holds, that rule has already
    asked this one about each finding it rebuilt, so the rebuild is not checked again. In a check
    block, with a marked bucket: the plugin's check does not hold the rows worked out again for each
    marked or gated bucket, or a summary or verdict its own rows give (`pairs_check_wrong`); in the
    check alone also a field the rebuild moves that does not hold its rebuilt value. `f` is a probe
    of the request; a rule runs only for a field that differs."""
    if f.rs_stage in CHECK_STAGES:
        worked = marks_worked_out(f)
        if worked is None or not worked[1]:
            return False
        rows, marked, gated = worked[:3]
        if pairs_check_wrong((f.own_stages or {}).get(f.rs_stage), rows, marked | gated):
            return True
        if f.rs_stage != 'check_alone':
            return False
        rebuilt = marks_check_rebuilt(f)
        return rebuilt is None or any(number_touched(f.tool, rebuilt, p) and not pairs_holds(rebuilt.get(p, MISSING), f.plugin.get(p, MISSING))
                                      for p in set(rebuilt) | set(f.tool))
    if f.stage not in FINDING_LISTS:
        return False
    want = marks_wanted(f)
    if want is None:
        return False
    if want is MARKS_UNKNOWN:
        return True
    base = FINDING_LISTS[f.stage]
    plugin = findings(f.plugin, base)
    if [x for x in plugin if x.get('.class') == MARKS_CLASS] != ([marks_finding(*want)] if want[0] else []):
        return True
    shown = f.plugin.get(SEVERITY_PATHS[f.stage], MISSING)
    if (None if absent(shown) else shown) != worst(plugin) or (f.stage == 'payload' and has_block(f.plugin) != bool(plugin)):
        return True
    if marks_runs_vouch(f):
        return False
    rebuilt = marks_rebuilt(f, want)
    return rebuilt is None or any(number_touched(f.tool, rebuilt, p) and not marks_leaf_holds(f, rebuilt, p) for p in set(rebuilt) | set(f.tool))


# ---- the rules that add or remove a finding, composed ----
#
# Three kinds of rule move the audit's finding list and the payload's `data_quality` block:
# - `number-not-comment` and `format-marks` rebuild the tool's side from the raw rows
#   (`number_rebuilt`, `marks_rebuilt`). The marks rebuild starts from the number rebuild
#   (`marks_start`). A field a rebuild touches holds the rebuilt value, or a change another fault's
#   rule allows on the rebuilt side (`number_leaf_holds`, `marks_leaf_holds`).
# - `runs-per-order` rebuilds the whole list and asks every other fault about each leaf of its
#   rebuild that differs (`older_rules_allow`); `format-marks` then takes its leaves as that rule
#   left them (`marks_runs_vouch`).
# - The date rules, `date-with-no-time`, `no-age-no-birth-date`, `dates-out-of-order`,
#   `age-in-days`, `birth-date-by-age` and `taken-date-by-collected`, rebuild nothing. Each holds
#   the plugin's list against the tool's: its own findings may appear, go or change, every other
#   finding must be the tool's, in order. Their findings come last or read the date of birth, so
#   they stand after the marks finding (AFTER_MARKS).
# So a date rule's finding at a place no rebuild touches, a place past the marks finding say, saw
# the rebuilt finding as a difference no rule of its own allows, and the rebuild did not touch the
# place to ask it. Now each date rule is also tried on the tool's side as the rebuilding rules
# rebuild it (`finding_start`), at a field of the list, the worst severity or the block where the
# plugin does not hold that rebuilt value (`composed`). Only rules whose own gate holds on the
# request are in that rebuild, and each works its part out from the raw rows. The rebuilding rules
# already ask the date rules on their rebuild, so each sees the other's.

# The faults RULES wraps in `composed`: each holds a finding list against the tool's and rebuilds nothing.
LIST_FAULTS = ('date-with-no-time', 'no-age-no-birth-date', 'dates-out-of-order', AGE_FAULT, BIRTHS_FAULT, TAKEN_FAULT)


def finding_start(f):
    """The tool's side of the audit or the payload as the rules that rebuild the finding list
    rebuild it, where their gates hold on the request: `number-not-comment` where the allowed file
    names it for the stage and the request holds a slot in its gate (`marks_start`), then
    `format-marks` where the allowed file names it and the request is in its gate with its lines
    worked out (`marks_wanted`, `marks_rebuilt`). None when neither gate holds or a rebuild cannot
    be made. `runs-per-order` is not in it: on a request in its gate it rebuilds the whole list and
    asks the other rules itself."""
    if f.stage not in FINDING_LISTS:
        return None
    named = {e['fault'] for e in f.run.get('allowed') or () if e['stage'] == f.stage}
    want = marks_wanted(f) if MARKS_FAULT in named else None
    if want is not None and want is not MARKS_UNKNOWN:
        return marks_rebuilt(f, want)
    if NUMBER_FAULT in named and number_slots(f):
        return marks_start(f)
    return None


def finding_part(f):
    """The field is in the finding list of its stage, is the worst severity, or is in the payload's
    `data_quality` block."""
    base = FINDING_LISTS.get(f.stage)
    return base is not None and (under(f.path, base) or f.generic == SEVERITY_PATHS[f.stage]
                                 or (f.stage == 'payload' and under(f.path, '.data_quality')))


def composed(rule):
    """`rule`, a rule of LIST_FAULTS, which also holds where it holds on a field whose tool side is
    `finding_start`: in the finding part of the stage (`finding_part`), where that side differs from
    the tool's and the plugin does not hold its value at the field. A field whose value the plugin
    holds as rebuilt is the rebuilding rule's own."""
    def holds(f):
        if rule(f):
            return True
        if not finding_part(f):
            return False
        start = finding_start(f)
        if start is None or start == f.tool or pairs_holds(start.get(f.path, MISSING), f.b):
            return False
        g = f.on(start)
        if not rule(g):
            return False
        f.finding_change = g.finding_change
        return True
    holds.__doc__ = rule.__doc__
    return holds


# ---- information-missing-kept ----
#
# The tool's `flattenDisa` dropped a result whose text is "information missing", trimmed, case
# ignored (`isInformationMissingSentinel`). v1 holds the row. The plugin keeps it (catalogue A22):
# `flatten` in `src/observations.rs` no longer drops it, so it is kept, superseded, counted, saved
# and sent on like any other result. The rule is gated on the request's own raw rows
# (`missing_rows`): a slot of a test run whose value, as `result_item` in `src/request.rs` reads it
# (`marks_value`), is that text. A number (types 1 and 2) is read from its bytes and a date or a time
# (7, 8) is no such text once kept, and the two rejection codes stay dropped, so those are left out.
# Each such slot must be an item of the tool's `observations.all` that the plugin's `flatten` keeps
# and the tool's dropped (`missing_worked_out`), whose run holds an item the tool kept; else the
# request is in the gate and cannot be worked out, and its probe fails. The kept and dropped runs
# are then `runs-per-order`'s recompute (`runs_recompute`), whose port of `flatten` follows the
# plugin (R12). What moves, each worked out again on the tool's side (`missing_rebuilt`):
# - the observations: the row in `kept`, in its place, where its run is kept, and the dropped
#   run's `observationCount` where it is not. On a request in the gate of `number-not-comment` too,
#   the rebuild starts from that rule's rebuild (`missing_start`): the row moves the items after it
#   down one place, so a number there is the plugin's only against the rebuild of both.
# - the audit: `scanned_observations`, and the `panel_iterations_superseded` and
#   `panel_specimen_mismatch` findings that count the row (`runs_expected_findings`). The payload's
#   `data_quality` block holds the same findings.
# - FHIR: the documentation, Questionnaires then QuestionnaireResponses (`docs_of`), where the row
#   is documentation, as all 3 such rows on the 20,000 are (VLID and EIDID).
# - the whole plugin's check: the groups that hold such a kept row are worked out again with the
#   port of the check's result level (`pairs_results`) from the plugin's own observations `kept`,
#   with the groups of `format-marks` and `pairs-latest-runs` in the same rebuild
#   (`missing_check_rebuilt`). The check alone reads the tool's kept rows, which lack the row, so it
#   does not move and the rule does not name it.
# A field the rebuild changes must hold the rebuilt value, or be a change the rule of another fault
# allows on it (`missing_leaf_holds`). It fails closed where the row would move what this rule does
# not work out: a kept row that is not documentation (a lab result, an Observation), a row whose
# parameter is an antibiotic or a microscopy count, or one whose parameter is kept in another
# panel too (the audit's per-observation and cross-panel findings). On a request in the gate of
# `runs-per-order`, that rule's recompute holds the row and decides the request.

MISSING_FAULT = 'information-missing-kept'
# A request in the gate whose rows cannot be worked out: its probe fails.
MISSING_UNKNOWN = object()
# The types whose value is never a kept text "Information missing" (see above).
MISSING_SKIPPED_TYPES = {1, 2, 7, 8}


def missing_key(o):
    """An observation's place, as `flatten` writes it: (test code, run index, datestamp, slot,
    parameter code, type). From a structured item, or from a flat one (`findings`)."""
    get = (lambda k: o.get('.' + k, MISSING)) if any(k.startswith('.') for k in o) else (lambda k: o.get(k, MISSING))
    index, place = get('panelIndex'), get('orderIndex')
    if kind(index) != 'number' or kind(place) != 'number':
        return None
    return (get('panelCode'), float(index), get('datestamp'), float(place), get('paramCode'), get('type'))


def missing_rows(f):
    """The gate: (key, value) of each slot of the request's runs (`Facts.numbers`) whose value
    (`marks_value`) is "Information missing" (`is_information_missing`), its type not in
    MISSING_SKIPPED_TYPES, its code not blank and not RJREA or RJREM. The key is `missing_key`'s,
    worked out from the run and the slot. Empty outside the gate."""
    if not f.facts.readable or not f.facts.numbers:
        return []
    if 'missing rows' in f.facts.cache:
        return f.facts.cache['missing rows']
    runs, texts = f.facts.numbers
    dictionary = f.run.get('dictionary') or {}
    out = []
    for run in runs:
        index = float(run[1]) if pairs_finite(run[1]) else 0.0
        for j, slot in enumerate(run[3]):
            code, _, ty, _, _ = slot
            if ty in MISSING_SKIPPED_TYPES or not code or code in ('RJREA', 'RJREM'):
                continue
            value = marks_value(run, slot, texts, dictionary)
            if is_information_missing(value):
                out.append(((js_trim(run[0]), index, run[2], float(j), code, chr(ty)), value))
    f.facts.cache['missing rows'] = out
    return out


class MissingFacts:
    """What the kept rows give a request in the gate: `r` the recompute of `runs-per-order`, `keys`
    the gated rows' places, `kept` those of them the plugin keeps (their run is kept)."""

    def __init__(self, r, keys):
        self.r, self.keys = r, keys
        self.kept = [o for o in r.kept if missing_key(o) in keys]


def missing_worked_out(f):
    """None outside the gate (`missing_rows`). MISSING_UNKNOWN when the request is in it and the
    rows cannot be worked out: no recompute (`runs_recompute`); the items of the tool's
    `observations.all` the plugin's `flatten` keeps and the tool's dropped are not exactly the gated
    rows, with their values; a gated row's run holds no item the tool kept (the row would add a run,
    which moves the dropped runs, the orders' statuses and the orphan and empty-record findings); or
    a kept gated row is of an antibiotic or a microscopy count (a finding of its own), or its
    parameter is kept in another panel (the cross-panel finding). Else `MissingFacts`. Cached."""
    if 'missing' in f.facts.cache:
        return f.facts.cache['missing']
    rows = missing_rows(f)
    out = None
    if rows:
        out = MISSING_UNKNOWN
        r = runs_recompute(f)
        keys = {k for k, _ in rows}
        if r is not None:
            added = [o for o in r.obs if not tool_flatten_keeps(o)]
            values = dict(rows)
            held = len(added) == len(rows) == len(keys) and all(
                missing_key(o) in keys and o['value'] == o['valueStr'] == values[missing_key(o)] for o in added)
            runs = {k[:3] for k in map(missing_key, r.tool_obs) if k is not None}
            if held and all(k[:3] in runs for k in keys):
                w = MissingFacts(r, keys)
                d = f.run.get('dictionary') or {}
                params, antibiotic = d.get('params') or {}, d.get('antibiotic') or set()
                alone = all(
                    o['paramCode'] not in antibiotic
                    and not (params.get(o['paramCode']) and MICROSCOPY_PARAM.search(params[o['paramCode']][0]))
                    and not any(x['paramCode'] == o['paramCode'] and x['panelCode'] != o['panelCode'] for x in r.tool_kept)
                    for o in w.kept)
                if alone:
                    out = w
    f.facts.cache['missing'] = out
    return out


def missing_start(f):
    """The side the observations rebuild starts from: where the allowed file names
    `number-not-comment` for the stage and the request holds a slot in that fault's gate, that rule's
    rebuild (`number_rebuilt`); the tool's side when that gives none, as on a side already rebuilt
    with the plugin's numbers. Else the tool's side."""
    if f.stage == 'observations' and any(e['fault'] == NUMBER_FAULT and e['stage'] == f.stage for e in f.run.get('allowed') or ()):
        slots = number_slots(f)
        if slots:
            return number_rebuilt(f, slots) or f.tool
    return f.tool


def missing_observations(f, w):
    """The tool's side of the observations (`missing_start`) with `kept` the recompute's, each item
    the side's own: a gated row from the side's `all`, any other from its `kept`, in order. The
    items of the side's `kept` that are not gated rows must be the tool's kept items in order. The
    dropped runs, where the side holds the list, are the recompute's, counting the gated rows."""
    start = missing_start(f)
    items = [x for x in findings(start, '.kept') if missing_key(x) not in w.keys]
    if [missing_key(x) for x in items] != [missing_key(o) for o in w.r.tool_kept]:
        return None
    every = findings(start, '.all')
    rest, out = iter(items), []
    for o in w.r.kept:
        k = missing_key(o)
        x = next((a for a in every if missing_key(a) == k), None) if k in w.keys else next(rest, None)
        if x is None or missing_key(x) != k:
            return None
        out.append(x)
    rebuilt = replaced(start, '.kept', out, holds_list(start, '.kept'))
    if holds_list(start, '.superseded'):
        rebuilt = replaced(rebuilt, '.superseded', [flatten(s, '', {}) for s in w.r.dropped])
    return rebuilt


def missing_findings(f, w):
    """The tool's side of the audit or the payload with the findings that count the rows worked
    out again (`runs_expected_findings`: the dropped runs' findings, each panel's mismatch counted
    again), the worst severity of the list, and in the audit `scanned_observations` the plugin's
    kept count, the tool's being its own. In the payload, only where every kept gated row is
    documentation (no lab result moves) and the block neither comes nor goes."""
    base = FINDING_LISTS[f.stage]
    want = runs_expected_findings(findings(f.tool, base), w.r)
    if want is None:
        return None
    out = replaced(f.tool, base, want, holds_list(f.tool, base))
    if SEVERITY_PATHS[f.stage] in f.tool:
        out[SEVERITY_PATHS[f.stage]] = worst(want)
    if f.stage == 'audit' and '.scanned_observations' in f.tool:
        if not same(f.tool['.scanned_observations'], len(w.r.tool_kept)):
            return None
        out['.scanned_observations'] = len(w.r.kept)
    if f.stage == 'payload' and (any(is_documentation(o, f) is not True for o in w.kept) or has_block(f.tool) != bool(want)):
        return None
    return out


DOC_KINDS = ('Questionnaire', 'QuestionnaireResponse')


def missing_fhir(f, w):
    """The tool's side of FHIR with its documentation, the resources from the first Questionnaire
    or QuestionnaireResponse on, `docs_of` the recompute's kept items, with the tool's patient, order
    and `authored` (`docs_head`). The tool's own documentation must be what `docs_of` gives the
    tool's kept items. Only where every kept gated row is documentation."""
    if any(is_documentation(o, f) is not True for o in w.kept):
        return None
    try:
        tool_fhir, tool_payload = f.tool_stages['fhir'], f.tool_stages['payload']
        resources = tool_fhir['resources']
        at = next((i for i, x in enumerate(resources) if x.get('resourceType') in DOC_KINDS), len(resources))
        tail = resources[at:]
        if any(x.get('resourceType') not in DOC_KINDS for x in tail):
            return None
        head = docs_head(tool_payload, tail, f.tz)
        if not same_json(tail, docs_of(f, w.r.tool_kept, head)):
            return None
        docs = docs_of(f, w.r.kept, head)
    except (TypeError, KeyError, AttributeError, IndexError):
        return None
    if docs is None:
        return None
    return replaced(f.tool, '.resources', findings(f.tool, '.resources')[:at] + [flatten(x, '', {}) for x in docs])


def missing_rebuilt(f, w):
    """The tool's side of the field's stage with the gated rows kept, or None (see each part)."""
    if f.stage == 'observations':
        return missing_observations(f, w)
    if f.stage in FINDING_LISTS:
        return missing_findings(f, w)
    if f.stage == 'fhir':
        return missing_fhir(f, w)
    return None


def missing_leaf_holds(f, rebuilt, p):
    """The plugin holds the rebuilt value at `p`, or the difference is one the rule of another
    fault allows on the rebuilt value: an entry of the --allowed file for this stage, not this
    fault's nor `runs-per-order`'s, lists the path, and its rule holds (as `marks_leaf_holds`)."""
    if pairs_holds(rebuilt.get(p, MISSING), f.plugin.get(p, MISSING)):
        return True
    field = Field(f.stage, p, rebuilt, f.plugin, f.births, f.context_codes, f.facts, f.run, f.request, f.payload, f.check,
                  f.tool_stages, f.own_stages)
    entries = [e for e in f.run.get('allowed') or () if e['stage'] == f.stage and e['fault'] not in (MISSING_FAULT, RUNS_FAULT)]
    return any(field.generic in e['paths'] and RULES[e['fault']](field) and (e['fault'] != CONTEXT_FAULT or context_value_holds(field))
               for e in entries)


MISSING_CACHE = {}


def missing_bucket_key(bucket):
    """A group's place in the check's result level, which sorts `panel\\tparam` by UTF-16 units."""
    return f'{bucket[0]}\t{bucket[1]}'.encode('utf-16-be', 'surrogatepass')


def missing_check_worked(f):
    """In the whole plugin's check (`check`): (rows, groups, others, lines), or None outside the
    gate: no kept row of the plugin's own observations `kept` is a text "Information missing" (the
    tool kept none), or the tool found no twin. `rows` are every group's rows worked out again by the
    port (`pairs_results`) from that `kept` and the tool's own check's v1 rows, `groups` the (panel,
    param) of each group with such a row, `others` the groups `format-marks` marks and
    `pairs-latest-runs` gates (`marks_worked_out`), and `lines` the places of the rows. MISSING_UNKNOWN
    when the rows cannot be read. Cached on the request's two lines."""
    if f.rs_stage != 'check':
        return None
    key = (id(f.tool_stages), id(f.own_stages))
    hit = MISSING_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages:
        return hit[2]
    tool_check = (f.tool_stages or {}).get('check')
    v1 = tool_check.get('v1') if isinstance(tool_check, dict) else None
    v1_items = v1.get('observations') if isinstance(v1, dict) and v1.get('found') is True else None
    obs = (f.own_stages or {}).get('observations')
    kept = obs.get('kept') if isinstance(obs, dict) else None
    out = None
    if isinstance(v1_items, list) and isinstance(kept, list):
        added = [x for x in kept if isinstance(x, dict) and is_information_missing(x.get('value'))]
        if added:
            worked = pairs_results(kept, v1_items, every=True)
            out = MISSING_UNKNOWN
            if worked is not None:
                marks = marks_worked_out(f)
                others = (marks[1] | marks[2] | marks[5]) if marks is not None else set()
                lines = {marks_line_key(PairsObs(x)) for x in added}
                out = (worked[0], {(x['panelCode'], x['paramCode']) for x in added}, others, lines)
    MISSING_CACHE[key] = (f.tool_stages, f.own_stages, out)
    return out


def missing_check_rebuilt(f):
    """The tool's check, flat, with the rows of each group of `missing_check_worked` (its own and
    the others) replaced by the rows worked out again, in the group's place (where the tool has no
    row of the group, in its sorted place), the summary counted again from the rows and `passed`
    decided again. The tool's rows of each group must hold the same source rows, but for the gated
    rows the tool did not keep. None outside the gate or when they do not."""
    worked = missing_check_worked(f)
    if worked is None or worked is MISSING_UNKNOWN:
        return None
    rows, groups, others, lines = worked
    tool_check = f.tool_stages.get('check')
    new_rows = pairs_check_rows(tool_check)
    if new_rows is None:
        return None
    new_rows = list(new_rows)
    bucket = lambda r: (r.get('panel_code'), r.get('param_code'))
    for g in sorted(groups | others, key=missing_bucket_key):
        want = pairs_bucket_rows(rows, g)
        at = [i for i, r in enumerate(new_rows) if bucket(r) == g]
        if at and at != list(range(at[0], at[-1] + 1)):
            return None
        held = [new_rows[i].get('disa') for i in at if new_rows[i].get('disa') is not None]
        given = [x['disa'] for x in want if x['disa'] is not None and marks_line_key(x['disa']) not in lines]
        if len(held) != len(given) or not all(same_json(a, b) for a, b in zip(held, given)):
            return None
        if at:
            new_rows[at[0]:at[-1] + 1] = want
        else:
            place = next((i for i, r in enumerate(new_rows) if missing_bucket_key(bucket(r)) > missing_bucket_key(g)), len(new_rows))
            new_rows[place:place] = want
    summary = pairs_summary(new_rows)
    rebuilt = dict(tool_check)
    rebuilt['results'] = {**tool_check['results'], 'observations': new_rows, 'summary': summary}
    rebuilt['passed'] = pairs_request_pass(tool_check) and pairs_results_pass(summary)
    return flatten(rebuilt, '', {})


def missing_check_field(f):
    """A field of the whole plugin's check that the kept rows move: the rebuild
    (`missing_check_rebuilt`) changes it, the plugin holds the rebuilt value, and it is `passed`, a
    count of the summary, the count of rows, or in a row of a group that holds a gated row."""
    rebuilt = missing_check_rebuilt(f)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    m = re.match(r'\.results\.observations\[(\d+)\]', f.path)
    if m:
        groups = missing_check_worked(f)[1]
        if (rebuilt.get(f'.results.observations[{m[1]}].panel_code'), rebuilt.get(f'.results.observations[{m[1]}].param_code')) not in groups:
            return False
    elif f.path not in ('.passed', '.results.observations[#len]') and not f.path.startswith('.results.summary.'):
        return False
    return pairs_holds(rebuilt.get(f.path, MISSING), f.b)


def missing_runs_vouch(f):
    """`runs-per-order` is allowed for the stage and every check of it holds on the request
    (`runs_stage_holds`): its recompute keeps the gated rows, as the plugin does, and it has decided
    the stage."""
    runs_here = any(e['fault'] == RUNS_FAULT and e['stage'] == f.stage for e in f.run.get('allowed') or ())
    return runs_here and f.tool_stages is not None and runs_stage_holds(f)


def information_missing_kept(f):
    """In the observations, the audit, the payload and FHIR: the request is in the gate with its rows
    worked out (`missing_worked_out`), outside the gate of `runs-per-order`, the field is one the
    rebuild of the tool's side with the gated rows kept changes (`missing_rebuilt`), and the plugin
    holds the rebuilt value there, or the rule of another fault allows the difference
    (`missing_leaf_holds`). In the whole plugin's check: `missing_check_field`."""
    if f.rs_stage in CHECK_STAGES:
        return f.rs_stage == 'check' and missing_check_field(f)
    w = missing_worked_out(f)
    if w is None or w is MISSING_UNKNOWN or f.facts.runs_gate:
        return False
    rebuilt = missing_rebuilt(f, w)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    return missing_leaf_holds(f, rebuilt, f.path)


def missing_wrong(f):
    """True when a request in the gate does not hold the gated rows kept. In the observations, the
    audit, the payload and FHIR: the rows cannot be worked out (`missing_worked_out`), the stage
    cannot be rebuilt (`missing_rebuilt`), or a field the rebuild changes does not hold
    (`missing_leaf_holds`); in the gate of `runs-per-order`, that rule does not hold the stage
    (`missing_runs_vouch`). In the whole plugin's check: the rows cannot be read, or the plugin's
    check does not hold the rows worked out again for each group with a gated row, or a summary or
    verdict its own rows give (`pairs_check_wrong`). `f` is a probe of the request; a rule runs only
    for a field that differs, so a request that did not move would pass without this."""
    if f.rs_stage in CHECK_STAGES:
        worked = missing_check_worked(f)
        if worked is None:
            return False
        return worked is MISSING_UNKNOWN or pairs_check_wrong((f.own_stages or {}).get(f.rs_stage), worked[0], worked[1])
    w = missing_worked_out(f)
    if w is None:
        return False
    if w is MISSING_UNKNOWN:
        return True
    if f.facts.runs_gate:
        return not missing_runs_vouch(f)
    rebuilt = missing_rebuilt(f, w)
    return rebuilt is None or any(number_touched(f.tool, rebuilt, p) and not missing_leaf_holds(f, rebuilt, p) for p in set(rebuilt) | set(f.tool))


# ---- pairs-marks-aside ----
#
# A text line with a format mark (A21) can fail to match its own v1 line on the stored text and
# meet another v1 line, and the lines after it shift: the tool's pairing (`align_bucket` with
# `result_matches`) then leaves a row of v1 that is not a match, even with the marks set aside in
# the fields. The plugin (catalogue A23, `diff_results` in `src/check_results.rs`) then tries the
# latest-rows pairing where it applies (`pairs-latest-runs`), and where that does not apply or does
# not win, pairs the bucket again with the marks set aside in the match test
# (`result_matches_marks_aside`), on the source side only. It takes that pairing only when every
# row of v1 then matches; else the tool's pairing stands, byte for byte. The port of the result
# level follows it (`pairs_bucket`, `pairs_align`). The rule is gated on a bucket that holds a
# marked line (`pairs_marked_line`) and whose tool's pairing leaves a row of v1 that is not a match
# (`marks_worked_out`, from `pairs_results`), in both check blocks. The kept rows and v1's rows are
# those of `pairs-latest-runs`. The tool's check is rebuilt with every marked or paired bucket
# worked out again (`marks_check_rebuilt`), or, in the whole plugin's check of a request in the
# gate of `information-missing-kept`, with that rule's groups too (`missing_check_rebuilt`), so a
# request in several gates is held to the rebuild of all. Only these may move under this rule, each
# to the rebuilt value: a field of a row of a bucket that takes the marks-aside pairing (its v1
# column, its fields, its status), the summary and `passed`. A bucket in the gate that does not
# take it must be the tool's pairing, as `format-marks` holds it.

ASIDE_FAULT = 'pairs-marks-aside'


def aside_check_rebuilt(f):
    """The tool's check, flat, rebuilt as the rule above says: in `check`, on a request in the gate
    of `information-missing-kept`, `missing_check_rebuilt` (None when its rows cannot be read);
    else `marks_check_rebuilt`."""
    if f.rs_stage == 'check':
        missing = missing_check_worked(f)
        if missing is MISSING_UNKNOWN:
            return None
        if missing is not None:
            return missing_check_rebuilt(f)
    return marks_check_rebuilt(f)


def pairs_marks_aside(f):
    """A field of a check block that the marks-aside pairing moves: a bucket of the request takes
    it (`marks_worked_out`), the rebuild (`aside_check_rebuilt`) changes the field, the field is
    `passed`, a count of the summary or in a row of such a bucket, and the plugin holds the rebuilt
    value."""
    if f.rs_stage not in CHECK_STAGES:
        return False
    worked = marks_worked_out(f)
    if worked is None or not any(worked[4].values()):
        return False
    rebuilt = aside_check_rebuilt(f)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    m = re.match(r'\.results\.observations\[(\d+)\]\.', f.path)
    if m:
        at = f'.results.observations[{m[1]}]'
        if not worked[4].get((rebuilt.get(f'{at}.panel_code'), rebuilt.get(f'{at}.param_code'))):
            return False
    elif f.path != '.passed' and not f.path.startswith('.results.summary.'):
        return False
    return pairs_holds(rebuilt.get(f.path, MISSING), f.b)


def aside_wrong(f):
    """True when a request with a bucket in the gate (`marks_worked_out`) does not hold the
    pairing worked out again: no twin, a gated bucket's rows not those worked out (the marks-aside
    pairing where it wins, else the tool's), or a summary or verdict that its own rows do not give
    (`pairs_check_wrong`); in the check alone also a field the rebuild of every marked or paired
    bucket (`marks_check_rebuilt`) moves that does not hold its rebuilt value. `f` is a probe of
    the request; a rule runs only for a field that differs, so a request that did not move would
    pass without this."""
    if f.rs_stage not in CHECK_STAGES:
        return False
    worked = marks_worked_out(f)
    if worked is None or not worked[4]:
        return False
    if pairs_check_wrong((f.own_stages or {}).get(f.rs_stage), worked[0], set(worked[4])):
        return True
    if f.rs_stage != 'check_alone':
        return False
    rebuilt = marks_check_rebuilt(f)
    return rebuilt is None or any(number_touched(f.tool, rebuilt, p) and not pairs_holds(rebuilt.get(p, MISSING), f.plugin.get(p, MISSING))
                                  for p in set(rebuilt) | set(f.tool))


# ---- panel-among-source-panels ----
#
# v1 can lack the source's first panel and hold another of the source's panels. The tool's check
# compared the first panel only (`TestOrders[0]`) with every panel code v1 holds, so the request
# field `panel_code` failed. The plugin (catalogue A24, `diff_record` in `src/check_request.rs`)
# keeps that comparison first. Only where it meets none of v1's codes does it try the source's
# other panels, in the request's order, each against v1's codes in order, with the same rule
# (`string_ci`: equal after a trim and lower-casing), and takes the first pair that matches. Its
# row then holds that panel and that v1 code, with the note of a source fallback, and of a v1
# fallback too when the code is not v1's first. Where no panel matches, the row is the tool's.
# The rule is gated on the request's own raw rows: the registration's test orders
# (`registration_orders`, the decoder's `ordered_panels`) whose first is not among the panel codes
# of the tool's own check (`v1.all_panel_codes`) and another is (`panel_worked_out`), in both
# check blocks. The tool's row must be the first panel against v1's first code, or the request
# cannot be worked out and its probe fails. The tool's check is rebuilt with the row worked out
# again, the request summary counted again from the rows, and `passed` decided again
# (`panel_rebuilt`), from the result level as the rules that move it rebuild it on the request
# (`panel_results`): a request in several gates is held to the rebuild of all. Only these may move
# under this rule, each to the rebuilt value: the panel row, the request summary and `passed`. Such
# a request failed in the tool, on the panel, so layer 3 cannot see it go from passed to failed.

PANEL_FAULT = 'panel-among-source-panels'
# A request in the gate whose tool's row is not the one the rows give: its probe fails.
PANEL_UNKNOWN = object()
# The notes of `diff_record`, word for word, in the tool's form.
PANEL_NOTES = {False: 'matched via DISA fallback candidate', True: 'matched via DISA + v1 fallback candidate'}
REQUEST_STATUSES = ('match', 'mismatch', 'only_disa', 'only_v1')


def panel_ci(source, v1):
    """`string_ci` in `src/check_cmp.rs`: (status, reason)."""
    if pairs_empty(source) or pairs_empty(v1):
        return ('match' if pairs_empty(source) and pairs_empty(v1) else 'only_v1' if pairs_empty(source) else 'only_disa'), None
    return ('match', None) if pairs_fold(source) == pairs_fold(v1) else ('mismatch', 'string differs')


def panel_worked_out(f):
    """In a check block: (index of the tool's panel row, the row worked out again), None outside the
    gate (no readable registration, no twin, a first order that matches one of v1's codes, or no
    order that does), or PANEL_UNKNOWN in the gate where the tool's row is not the first order
    against v1's first code, a status the rule gives on them."""
    if f.rs_stage not in CHECK_STAGES or not f.facts.readable:
        return None
    orders = f.facts.orders
    tool_check = (f.tool_stages or {}).get('check')
    v1 = tool_check.get('v1') if isinstance(tool_check, dict) else None
    codes = v1.get('all_panel_codes') if isinstance(v1, dict) and v1.get('found') is True else None
    if not orders or not isinstance(codes, list) or not codes or not all(isinstance(c, str) for c in codes):
        return None
    if any(panel_ci(orders[0], c)[0] == 'match' for c in codes):
        return None
    hit = next(((i, j) for i in range(1, len(orders)) for j in range(len(codes)) if panel_ci(orders[i], codes[j])[0] == 'match'), None)
    if hit is None:
        return None
    i, j = hit
    row = {'field': 'panel_code', 'status': 'match', 'disa': orders[i], 'openldr_v1': codes[j], 'note': PANEL_NOTES[j > 0]}
    status, reason = panel_ci(orders[0], codes[0])
    first = {'field': 'panel_code', 'status': status, 'disa': orders[0], 'openldr_v1': codes[0], **({'reason': reason} if reason else {})}
    request = tool_check.get('request') if isinstance(tool_check.get('request'), dict) else {}
    rows = request.get('fields') if isinstance(request.get('fields'), list) else []
    at = [k for k, r in enumerate(rows) if isinstance(r, dict) and r.get('field') == 'panel_code']
    if len(at) != 1 or not same_json(rows[at[0]], first):
        return PANEL_UNKNOWN
    return at[0], row


def panel_summary(rows):
    """The request summary counted from the request rows, in the tool's names; None when a row's
    status is none of the four."""
    out = dict.fromkeys(('total',) + REQUEST_STATUSES, 0)
    for r in rows:
        status = r.get('status') if isinstance(r, dict) else None
        if status not in REQUEST_STATUSES:
            return None
        out['total'] += 1
        out[status] += 1
    return out


def panel_results(f):
    """The result level's summary as the rules that move it rebuild it on the request: in `check`,
    in the gate of `information-missing-kept`, that rule's rebuild (`missing_check_rebuilt`); else
    with a marked group or one `yen-and-spaces` gates, the rebuild of every marked, paired or such
    group (`marks_check_rebuilt`); else
    with a group `pairs-latest-runs` gates, that rule's (`pairs_rebuilt`); else the tool's. None when
    a rebuild the request needs cannot be made."""
    flat = None
    if f.rs_stage == 'check':
        missing = missing_check_worked(f)
        if missing is MISSING_UNKNOWN:
            return None
        if missing is not None:
            flat = missing_check_rebuilt(f)
            if flat is None:
                return None
    if flat is None:
        marks = marks_worked_out(f)
        pairs = pairs_worked_out(f)
        if marks is not None and (marks[1] or marks[5]):
            flat = marks_check_rebuilt(f)
        elif pairs is not None and pairs[1]:
            flat = pairs_rebuilt(f)
        else:
            results = f.tool_stages['check'].get('results')
            summary = results.get('summary') if isinstance(results, dict) else None
            return summary if isinstance(summary, dict) else None
        if flat is None:
            return None
    return {k: flat.get('.results.summary.' + k) for k in SUMMARY_KEYS}


PANEL_CACHE = {}


def panel_rebuilt(f):
    """The tool's check, flat, with the panel row worked out again, the request summary counted
    again from the rows and `passed` decided again, from the result level as `panel_results` gives
    it. Where `yen-and-spaces` moves the `clinical_info` row (`yen_info_worked`), that row too, so a
    request in both gates is held to the rebuild of both. None outside the gate or when it cannot
    be made. Cached on the request's two lines."""
    worked = panel_worked_out(f)
    if worked is None or worked is PANEL_UNKNOWN:
        return None
    key = (f.rs_stage, id(f.tool_stages), id(f.own_stages), id(f.check_input))
    hit = PANEL_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages and hit[2] is f.check_input:
        return hit[3]
    k, row = worked
    tool_check = f.tool_stages['check']
    rows = list(tool_check['request']['fields'])
    rows[k] = row
    info = yen_info_worked(f)
    if info is not None and info is not YEN_UNKNOWN and info[2]:
        rows[info[0]] = info[1]
    summary, results = panel_summary(rows), panel_results(f)
    out = None
    if summary is not None and results is not None:
        rebuilt = dict(tool_check)
        rebuilt['request'] = {**tool_check['request'], 'fields': rows, 'summary': summary}
        rebuilt['passed'] = pairs_request_pass(rebuilt) and pairs_results_pass(results)
        out = flatten(rebuilt, '', {})
    PANEL_CACHE[key] = (f.tool_stages, f.own_stages, f.check_input, out)
    return out


def panel_among_source_panels(f):
    """A field of a check block that the panel moves: the request is in the gate with its row worked
    out (`panel_worked_out`), the rebuild (`panel_rebuilt`) changes the field, the field is in the
    panel row, a count of the request summary or `passed`, and the plugin holds the rebuilt value."""
    if f.rs_stage not in CHECK_STAGES:
        return False
    worked = panel_worked_out(f)
    if worked is None or worked is PANEL_UNKNOWN:
        return False
    rebuilt = panel_rebuilt(f)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    m = re.fullmatch(r'\.request\.fields\[(\d+)\]\.\w+', f.path)
    if m:
        if int(m[1]) != worked[0]:
            return False
    elif f.path != '.passed' and not f.path.startswith('.request.summary.'):
        return False
    return pairs_holds(rebuilt.get(f.path, MISSING), f.b)


# The keys of the request stage each request row of the check reads (`SourceFields` in
# `src/check_request.rs`). A row whose keys hold the same values on both sides reads the same source.
ROW_SOURCES = {
    'facility_code': ('.Facility.Code',), 'facility_name': ('.Facility.FacilityName',), 'ward': ('.WardClinic', '.WardClinicResolved'),
    'specimen_code': ('.Specimen',), 'taken_at': ('.TakenDateTime', '.CollectedDateTime'),
    'collected_at': ('.CollectedDateTime', '.TakenDateTime'), 'received_at': ('.ReceivedInLabDateTime', '.RegisteredDateTime'),
    'priority': ('.Priority',), 'sex': ('.Sex',), 'icd10': ('.ICD10',), 'therapy': ('.Therapy', '.TherapyText'),
    'clinical_info': ('.Notes', '.NotesText', '.ClinicalDiagnosis', '.ClinicalDiagnosisText'),
}
# The rows that take frame 11's texts where it holds clinical text (`frame-11-clinical-info`).
FRAME_ROWS = {'icd10', 'clinical_info'}


def panel_other_rows_wrong(f, rows, at):
    """True when a request row of the plugin's check other than the panel row (`at`) is not the
    tool's: the rows are not the tool's fields in the tool's order, a row's v1 column is not the
    tool's (each such row has one v1 candidate, from the same twin), or, in the check alone, any
    value of the row differs. In the whole plugin a row may differ from the tool's only where its
    source moved: the plugin's own request stage holds another value than the tool's at a key the row
    reads (ROW_SOURCES), or, for `icd10` and `clinical_info`, frame 11 holds clinical text
    (`Facts.clinical_frames`). Such a row is the fix's that moved it. In both blocks the
    `clinical_info` row that `yen-and-spaces` moves (`yen_info_worked`) may be that rule's row."""
    tool_request = f.tool_stages['check'].get('request') or {}
    tool_rows = tool_request.get('fields') if isinstance(tool_request.get('fields'), list) else []
    if len(rows) != len(tool_rows) or any(not isinstance(r, dict) or not isinstance(t, dict) or r.get('field') != t.get('field')
                                            for r, t in zip(rows, tool_rows)):
        return True
    side = lambda stages: flatten(stages.get('request'), '', {}) if isinstance((stages or {}).get('request'), dict) else {}
    tool_req, own_req = side(f.tool_stages), side(f.own_stages)
    info = yen_info_worked(f)
    for k, (r, t) in enumerate(zip(rows, tool_rows)):
        if k == at or same_json(r, t):
            continue
        # The `clinical_info` row `yen-and-spaces` moves, as that rule works it out again.
        if info is not None and info is not YEN_UNKNOWN and info[2] and k == info[0] and same_json(r, info[1]):
            continue
        if not pairs_holds(t.get('openldr_v1', MISSING), r.get('openldr_v1', MISSING)) or f.rs_stage == 'check_alone':
            return True
        name = r.get('field')
        moved = any(not pairs_holds(tool_req.get(p, MISSING), own_req.get(p, MISSING)) for p in ROW_SOURCES.get(name, ()))
        if not moved and not (name in FRAME_ROWS and f.facts.clinical_frames is not None):
            return True
    return False


def panel_wrong(f):
    """True when a request in the gate does not hold the panel worked out again: the tool's row is
    not the one the rows give (PANEL_UNKNOWN); the plugin's check has no twin, or its panel row,
    at the tool's place, is not the row worked out; another of its request rows is not the tool's
    (`panel_other_rows_wrong`); its request summary is not counted from its own rows (so a row
    another fix moves in the whole plugin, such as `clinical_info`, counts as the plugin holds it);
    or its `passed` is not what its own request rows and result summary give. In the check alone
    also a field the rebuild changes that does not hold its rebuilt value. `f` is a probe of the
    request; a rule runs only for a field that differs, so a request that did not move would pass
    without this. The probe holds the whole request level, so it does not lean on the field rule."""
    worked = panel_worked_out(f)
    if worked is None:
        return False
    if worked is PANEL_UNKNOWN:
        return True
    check = (f.own_stages or {}).get(f.rs_stage)
    if not isinstance(check, dict) or not isinstance(check.get('v1'), dict) or check['v1'].get('found') is not True:
        return True
    request = check.get('request') if isinstance(check.get('request'), dict) else {}
    rows = request.get('fields') if isinstance(request.get('fields'), list) else []
    at = [k for k, r in enumerate(rows) if isinstance(r, dict) and r.get('field') == 'panel_code']
    if at != [worked[0]] or not same_json(rows[at[0]], worked[1]) or panel_other_rows_wrong(f, rows, worked[0]):
        return True
    counted = panel_summary(rows)
    if counted is None or not same_json(request.get('summary'), counted):
        return True
    results = check.get('results') if isinstance(check.get('results'), dict) else {}
    summary = results.get('summary') if isinstance(results.get('summary'), dict) else {}
    if not held(check.get('passed', MISSING), pairs_request_pass(check) and pairs_results_pass(summary)):
        return True
    if f.rs_stage != 'check_alone':
        return False
    rebuilt = panel_rebuilt(f)
    return rebuilt is None or any(number_touched(f.tool, rebuilt, p) and not pairs_holds(rebuilt.get(p, MISSING), f.plugin.get(p, MISSING))
                                  for p in set(rebuilt) | set(f.tool))


# ---- yen-and-spaces ----
#
# v1 can hold a yen sign (U+00A5) where the source holds a backslash (byte 0x5C), and one space
# where the source holds a run of them. The plugin (catalogue A25) tries the loose text comparison
# once more where it found no match: v1's yen sign read as a backslash and, on both sides, each run
# of two or more spaces read as one (`yen_and_spaces_aside` in `src/check_cmp.rs`). Only v1's yen
# sign is read so. It takes that only on a match. Two places use it:
# - the result level, the `result` and `text_value` fields of any line, after the stored text and,
#   in a text line, the marks set aside, on the marks-aside text there and on the stored text in any
#   other line, of any type (`check_field` in `src/check_results.rs`, catalogue A25). The
#   pairing's match test does not read it. The port of the result level follows it (`pairs_field`,
#   `pairs_yen_match`), so every rule that rebuilds result rows sees it.
# - the request field `clinical_info`: where no pair matched as stored, every pair again in the same
#   order, the first match kept with its fallback note (`diff_record` in `src/check_request.rs`;
#   `yen_info_row`).
# The rule is gated, in both check blocks, on a group of kept rows where a text of `result` or
# `text_value` holds a run of spaces (the source's, in a text line with its marks set aside) or v1's
# a yen sign or a run of spaces (`yen_buckets`), and on a request whose v1 `clinical_info`
# holds a yen sign or a run of spaces, or whose source candidates a run of spaces
# (`yen_info_worked`). The source candidates are the ones the check of the block was given: the
# tool's `check_input.fields` in the check alone, the plugin's own request stage and frame 11's
# texts in the whole plugin. The tool's `clinical_info` row must be what its own inputs give with
# the stored text alone, or the request cannot be worked out and its probe fails. The tool's check
# is rebuilt (`yen_check_rebuilt`) with the result level as the other rules rebuild it on the
# request (`yen_results_flat`), so the gated groups worked out again with the port; the
# `clinical_info` row where the second try gives it, and the panel row where
# `panel-among-source-panels` moves it; the request summary counted again from those rows; and
# `passed` decided again. A request in several gates is held to the rebuild of all. Only these may
# move under this rule, each to the rebuilt value: the status of a row of a gated group and the
# status and reason of its `result` and `text_value` fields, the `clinical_info` row where the
# second try gives it, both summaries (the request summary's only-in-v1 count among them: a
# `clinical_info` whose first pair is only in v1 can become a match) and `passed`. No check change can turn a match into a
# mismatch, so layer 3 cannot see a request go from passed to failed through it.

YEN_FAULT = 'yen-and-spaces'
# A request in the gate whose `clinical_info` row cannot be worked out: its probe fails.
YEN_UNKNOWN = object()
# The keys of the request JSON `clinical_info` reads first (`SourceFields::from_toolchain_json`).
INFO_KEYS = ('Notes', 'NotesText', 'ClinicalDiagnosis', 'ClinicalDiagnosisText')
YEN_ROW = re.compile(r'\.results\.observations\[(\d+)\](?:\.status|\.fields\[(\d+)\]\.(?:status|reason))')
YEN_INFO = re.compile(r'\.request\.fields\[(\d+)\]\.(?:disa|note|reason|status)')


def yen_held(text, v1_side):
    """A text with a run of two or more spaces, or, on v1's side, a yen sign."""
    return isinstance(text, str) and (SPACE_RUN.search(text) is not None or (v1_side and YEN_SIGN in text))


def yen_buckets(kept, v1):
    """The (panel, param) of each group that holds a kept row and where a text the `result` or
    `text_value` field compares holds what the second try reads: on the source's side a run of
    spaces, in a text line once the marks are set aside; on v1's side a yen sign or a run of spaces.
    Any line, not only a text line (catalogue A25). `kept` are `PairsObs`, `v1` `PairsV1`."""
    lines = {(o.panel, o.param) for o in kept}
    fields = [(of_source, of_v1) for name, _, of_source, of_v1 in PAIRS_FIELDS if name in MARKS_FIELDS]
    out = set()
    for o in kept:
        aside = without_format_marks if pairs_text_line(o) else (lambda c: c)
        if any(yen_held(aside(c), False) for of_source, _ in fields for c in of_source(o) if isinstance(c, str)):
            out.add((o.panel, o.param))
    for r in v1:
        if (r.panel, r.param) in lines and any(yen_held(c, True) for _, of_v1 in fields for c in of_v1(r)):
            out.add((r.panel, r.param))
    return out


def yen_info_source(fields, frames):
    """The source candidates of `clinical_info` in `clinical_info` in `src/check_request.rs`: the
    four texts of the request JSON `fields` (a text, else none), then, where frame 11 holds
    clinical text (`frames`, `Facts.clinical_frames`), the frame 11 text and the frame 12 text when
    not blank. None when `fields` is no object."""
    if not isinstance(fields, dict):
        return None
    out = [fields.get(k) if isinstance(fields.get(k), str) else None for k in INFO_KEYS]
    return out + ([t for t in frames if t] if frames is not None else [])


def yen_info_row(source, v1, own_from, second=True):
    """`diff_record` on `clinical_info`, which has one v1 candidate: the first source candidate, in
    order, that `string_ci_loose` matches (`pairs_ci_loose`); else, with `second`, the first that
    the second try matches (`yen_ci_loose`); else the first. (The row in the tool's form, whether
    the second try gave it.) A later candidate is noted as a fallback, `registration text` from
    `own_from` on."""
    def row(i, status, reason):
        out = {'field': 'clinical_info', 'status': status, 'disa': source[i], 'openldr_v1': v1}
        if reason is not None:
            out['reason'] = reason
        if i > 0:
            out['note'] = f"matched via {'registration text' if i >= own_from else 'DISA'} fallback candidate"
        return out
    for i, s in enumerate(source):
        status, reason = pairs_ci_loose(s, v1)
        if status == 'match':
            return row(i, status, reason), False
    for i, s in enumerate(source if second else ()):
        hit = yen_ci_loose(s, v1)
        if hit:
            return row(i, *hit), True
    return row(0, *pairs_ci_loose(source[0], v1)), False


def yen_info_worked(f):
    """In a check block: (index of the tool's `clinical_info` row, the row the block's own
    candidates give (`yen_info_row`), whether the second try gave it). None outside the gate: no
    twin, not one such row, or neither v1's value (the tool's row's `openldr_v1`) holds a yen sign or
    a run of spaces nor a source candidate of the block a run of spaces. YEN_UNKNOWN in the gate
    where the candidates cannot be read, v1's value is not a text or null, or the tool's row is not
    what the tool's own inputs (`check_input.fields`) give with the stored text alone."""
    if f.rs_stage not in CHECK_STAGES:
        return None
    tool_check = (f.tool_stages or {}).get('check')
    v1 = tool_check.get('v1') if isinstance(tool_check, dict) else None
    if not isinstance(v1, dict) or v1.get('found') is not True:
        return None
    request = tool_check.get('request') if isinstance(tool_check.get('request'), dict) else {}
    rows = request.get('fields') if isinstance(request.get('fields'), list) else []
    at = [k for k, r in enumerate(rows) if isinstance(r, dict) and r.get('field') == 'clinical_info']
    if len(at) != 1:
        return None
    value = rows[at[0]].get('openldr_v1', MISSING)
    fields = (f.check_input or {}).get('fields') if isinstance(f.check_input, dict) else None
    tool_source = yen_info_source(fields, None)
    if f.rs_stage == 'check_alone':
        own = tool_source
    else:
        own = yen_info_source((f.own_stages or {}).get('request'), f.facts.clinical_frames)
    if not yen_held(value, True) and not any(yen_held(c, False) for c in own or ()):
        return None
    if own is None or tool_source is None or not (value is None or isinstance(value, str)):
        return YEN_UNKNOWN
    if not same_json(rows[at[0]], yen_info_row(tool_source, value, len(tool_source), second=False)[0]):
        return YEN_UNKNOWN
    row, moved = yen_info_row(own, value, len(INFO_KEYS))
    return at[0], row, moved


def yen_gate(f):
    """(the groups `yen_buckets` gates, `yen_info_worked`) for a check block's probe or field."""
    marks = marks_worked_out(f)
    return (marks[5] if marks is not None else set()), yen_info_worked(f)


def yen_results_flat(f):
    """The tool's check, flat, with the result level as the rules that move it rebuild it on the
    request, as `panel_results` reads it: in `check`, in the gate of `information-missing-kept`,
    `missing_check_rebuilt`; else with a marked group or one this rule gates,
    `marks_check_rebuilt`; else with a group `pairs-latest-runs` gates, `pairs_rebuilt`; else the
    tool's. None when a rebuild the request needs cannot be made."""
    if f.rs_stage == 'check':
        missing = missing_check_worked(f)
        if missing is MISSING_UNKNOWN:
            return None
        if missing is not None:
            return missing_check_rebuilt(f)
    marks, pairs = marks_worked_out(f), pairs_worked_out(f)
    if marks is not None and (marks[1] or marks[5]):
        return marks_check_rebuilt(f)
    if pairs is not None and pairs[1]:
        return pairs_rebuilt(f)
    return flatten(f.tool_stages['check'], '', {})


YEN_CACHE = {}


def yen_check_rebuilt(f):
    """The tool's check, flat, rebuilt as the rule above says (`yen_results_flat`, the
    `clinical_info` row where the second try gives it, the panel row where
    `panel-among-source-panels` moves it, the request summary and `passed`). None when it cannot
    be made. Cached on the request's two lines."""
    key = (f.rs_stage, id(f.tool_stages), id(f.own_stages), id(f.check_input))
    hit = YEN_CACHE.get(key)
    if hit is not None and hit[0] is f.tool_stages and hit[1] is f.own_stages and hit[2] is f.check_input:
        return hit[3]
    out = None
    flat = yen_results_flat(f)
    info, panel = yen_info_worked(f), panel_worked_out(f)
    request = f.tool_stages['check'].get('request')
    if flat is not None and info is not YEN_UNKNOWN and panel is not PANEL_UNKNOWN and isinstance(request, dict) and isinstance(request.get('fields'), list):
        rows = list(request['fields'])
        moved = [(info[0], info[1])] if info is not None and info[2] else []
        moved += [panel] if panel is not None else []
        for k, row in moved:
            rows[k] = row
        summary = panel_summary(rows) if moved else request.get('summary')
        if summary is not None:
            new = {**request, 'fields': rows, 'summary': summary}
            out = {p: v for p, v in flat.items() if not under(p, '.request') and p != '.passed'}
            out.update(flatten(new, '.request', {}))
            results = {k: out.get('.results.summary.' + k) for k in SUMMARY_KEYS}
            out['.passed'] = pairs_request_pass({'request': new}) and pairs_results_pass(results)
    YEN_CACHE[key] = (f.tool_stages, f.own_stages, f.check_input, out)
    return out


def yen_and_spaces(f):
    """A field of a check block that the second try moves: the request is in a gate (`yen_gate`),
    the rebuild (`yen_check_rebuilt`) changes the field, and the field is `passed`, a count of
    either summary, the status of a row of a gated group or the status or reason of that row's
    `result` or `text_value` field (the tool's row at that place names the field), or a field of
    the `clinical_info` row where the second try gives it; and the plugin holds the rebuilt value."""
    if f.rs_stage not in CHECK_STAGES:
        return False
    buckets, info = yen_gate(f)
    info = info if info is not None and info is not YEN_UNKNOWN and info[2] else None
    if not buckets and info is None:
        return False
    rebuilt = yen_check_rebuilt(f)
    if rebuilt is None or not number_touched(f.tool, rebuilt, f.path):
        return False
    row, field = YEN_ROW.fullmatch(f.path), YEN_INFO.fullmatch(f.path)
    if row:
        rows = pairs_check_rows(f.tool_stages.get('check')) or []
        i = int(row[1])
        if i >= len(rows) or (rows[i].get('panel_code'), rows[i].get('param_code')) not in buckets:
            return False
        if row[2] is not None:
            fields = rows[i].get('fields') if isinstance(rows[i].get('fields'), list) else []
            k = int(row[2])
            if k >= len(fields) or not isinstance(fields[k], dict) or fields[k].get('field') not in MARKS_FIELDS:
                return False
    elif field:
        if info is None or int(field[1]) != info[0]:
            return False
    elif f.path != '.passed' and not f.path.startswith('.results.summary.') and not f.path.startswith('.request.summary.'):
        return False
    return pairs_holds(rebuilt.get(f.path, MISSING), f.b)


def yen_wrong(f):
    """True when a request in a gate (`yen_gate`) does not hold what the second try gives: its
    `clinical_info` row cannot be worked out (YEN_UNKNOWN); the plugin's check has no twin, a gated
    group's rows are not those worked out, or its result summary or verdict is not what its own
    rows give (`pairs_check_wrong`); its `clinical_info` row, at the tool's place, is not the row
    worked out, or its request summary is not counted from its own request rows; or, in the check
    alone, a field the rebuild (`yen_check_rebuilt`) changes does not hold its rebuilt value. `f` is
    a probe of the request; a rule runs only for a field that differs, so a request that did not
    move would pass without this."""
    if f.rs_stage not in CHECK_STAGES:
        return False
    buckets, info = yen_gate(f)
    if not buckets and info is None:
        return False
    if info is YEN_UNKNOWN:
        return True
    check = (f.own_stages or {}).get(f.rs_stage)
    if pairs_check_wrong(check, marks_worked_out(f)[0] if buckets else [], buckets):
        return True
    if info is not None:
        request = check.get('request') if isinstance(check.get('request'), dict) else {}
        rows = request.get('fields') if isinstance(request.get('fields'), list) else []
        at = [k for k, r in enumerate(rows) if isinstance(r, dict) and r.get('field') == 'clinical_info']
        if at != [info[0]] or not same_json(rows[at[0]], info[1]):
            return True
        counted = panel_summary(rows)
        if counted is None or not same_json(request.get('summary'), counted):
            return True
    if f.rs_stage != 'check_alone':
        return False
    rebuilt = yen_check_rebuilt(f)
    return rebuilt is None or any(number_touched(f.tool, rebuilt, p) and not pairs_holds(rebuilt.get(p, MISSING), f.plugin.get(p, MISSING))
                                  for p in set(rebuilt) | set(f.tool))


RULES = {
    'exponent-zeros': exponent_zeros,
    'neutral-messages': neutral_messages,
    'birth-index-date': birth_index_date,
    'middle-name': middle_name,
    'organism-stems': organism_stems,
    'context-9-to-13': context_9_to_13,
    'date-with-no-time': composed(date_with_no_time),
    'no-age-no-birth-date': composed(no_age_no_birth_date),
    'dates-out-of-order': composed(dates_out_of_order),
    AGE_FAULT: composed(age_in_days),
    MARK_FAULT: birth_date_estimated,
    BIRTHS_FAULT: composed(birth_date_by_age),
    TAKEN_FAULT: composed(taken_date_by_collected),
    RUNS_FAULT: runs_per_order,
    FRAME11_FAULT: frame_11_clinical_info,
    NUMBER_FAULT: number_not_comment,
    PAIRS_FAULT: pairs_latest_runs,
    MARKS_FAULT: format_marks,
    MISSING_FAULT: information_missing_kept,
    ASIDE_FAULT: pairs_marks_aside,
    PANEL_FAULT: panel_among_source_panels,
    YEN_FAULT: yen_and_spaces,
}

# The faults whose rule lets a whole finding appear or go. Each prints a count of such requests.
FINDING_FAULTS = {'date-with-no-time', 'no-age-no-birth-date', 'dates-out-of-order', AGE_FAULT, BIRTHS_FAULT, RUNS_FAULT, TAKEN_FAULT, NUMBER_FAULT,
                  MARKS_FAULT}

# The contexts the fix reads as a context: 9 to 13 and 160, the bytes a JavaScript trim strips.
FIXED_CONTEXTS = set(range(9, 14)) | {160}


def context_codes(path):
    """The codes, upper-cased and trimmed, of the parameters in <dir>/dict.json whose record has
    byte 121 in FIXED_CONTEXTS. The code is bytes 4 to 10, Latin-1, NUL read as space. None when
    the file cannot be read."""
    try:
        with open(path, encoding='utf-8') as f:
            rows = json.load(f)['parameters']
        out = set()
        for row in rows:
            record = base64.b64decode(row['PARMDICT_STATUS'])
            if len(record) > 121 and record[121] in FIXED_CONTEXTS:
                out.add(record[4:11].decode('latin-1').replace('\0', ' ').strip().upper())
        return out
    except (OSError, ValueError, KeyError, TypeError):
        return None


class Field:
    """One differing field, as a rule sees it."""

    def __init__(self, stage, path, tool, plugin, births, codes, facts=NO_FACTS, run=None, request=None, payload=None, check=None,
                 tool_stages=None, own_stages=None, rs_stage=None, check_input=None):
        self.stage, self.path, self.generic = stage, path, generic(path)
        self.a, self.b = tool.get(path, MISSING), plugin.get(path, MISSING)
        self.tool, self.plugin, self.births, self.context_codes = tool, plugin, births, codes
        self.facts = facts
        self.run = run or {}
        # The plugin's own request stage for this request, as it is (None when it has none).
        self.request = request
        # The plugin's own payload stage for this request, as it is (None when it has none).
        self.payload = payload
        # The plugin's own check against v1 for this request, in a twin run (else None).
        self.check = check
        # Every stage of the request on each side, as it is: the tool's line and the plugin's.
        self.tool_stages, self.own_stages = tool_stages, own_stages
        # The block's stage on the Rust side (`check_alone` for the check alone), and the tool's
        # line's `check_input` (the kept rows the check alone was given). None outside a twin run.
        self.rs_stage, self.check_input = rs_stage or stage, check_input
        # The clock and the site's zone from run.json: what the plugin stamps and the offset FHIR
        # puts after a local time. None when run.json does not give them.
        self.now = self.run.get('now')
        self.tz = self.run.get('tz')
        self.finding_change = False

    def at(self, path):
        """The same request's field at another path of the same stage."""
        return Field(self.stage, path, self.tool, self.plugin, self.births, self.context_codes, self.facts, self.run, self.request, self.payload, self.check,
                     self.tool_stages, self.own_stages, self.rs_stage, self.check_input)

    def on(self, tool):
        """The same field with `tool` as the tool's side of the stage, a rebuild of it."""
        return Field(self.stage, self.path, tool, self.plugin, self.births, self.context_codes, self.facts, self.run, self.request, self.payload, self.check,
                     self.tool_stages, self.own_stages, self.rs_stage, self.check_input)


# The faults an --allowed entry may name for either check block.
CHECK_FAULTS = (PAIRS_FAULT, MARKS_FAULT, ASIDE_FAULT, PANEL_FAULT, YEN_FAULT)


def load_allowed(path):
    """(the allowed-differences list, None), or (None, why) when the file is not a list of
    { fault, stage, paths } or names a fault with no rule."""
    try:
        with open(path, encoding='utf-8') as f:
            entries = json.load(f)
    except (OSError, ValueError):
        entries = None
    if not isinstance(entries, list):
        return None, 'the --allowed file is not a list of { fault, stage, paths }'
    for e in entries:
        if not (
            isinstance(e, dict)
            and isinstance(e.get('fault'), str)
            and isinstance(e.get('stage'), str)
            and isinstance(e.get('paths'), list)
            and all(isinstance(p, str) for p in e['paths'])
        ):
            return None, 'the --allowed file is not a list of { fault, stage, paths }'
        if e['fault'] not in RULES:
            return None, f"the --allowed file names a fault with no rule in compare.py: {e['fault']}"
        if e['stage'] in CHECK_STAGES and e['fault'] not in CHECK_FAULTS and (e['fault'], e['stage']) != (MISSING_FAULT, 'check'):
            return None, f"the --allowed file names the stage {e['stage']}: the check stages cannot be allowed away"
    return entries, None


def stages_of(line):
    s = line.get('stages')
    return s if isinstance(s, dict) else {}


def field_name(path, a, b):
    """The name a differing check path is counted under. A row of the request level or of a
    result's fields gives its own `field`, such as `request.ward` or `results.coded_value`. Any
    other path is its generic path, such as `passed` or `v1.observations[].rptResult`."""
    m = re.match(r'(\.request\.fields\[\d+\]|\.results\.observations\[\d+\]\.fields\[\d+\])', path)
    if m:
        name = a.get(m[1] + '.field', b.get(m[1] + '.field'))
        if isinstance(name, str):
            return ('request.' if m[1].startswith('.request') else 'results.') + name
    return generic(path)[1:]


VERDICTS = [
    ((True, True), 'passed in both'),
    ((False, False), 'failed in both'),
    ((True, False), 'passed in the tool, failed in the plugin'),
    ((False, True), 'failed in the tool, passed in the plugin'),
]


def both_verdicts(pair):
    """True when both sides give a verdict: a bool each. A number 1 is not `true`."""
    return all(isinstance(v, bool) for v in pair)


def print_counts(counter, indent):
    """One line per name, most first, or `none`."""
    if not counter:
        print(f'{indent}none')
    for name, n in sorted(counter.items(), key=lambda kv: (-kv[1], kv[0])):
        print(f'{indent}{name}: {n}')


class ToolFailures:
    """What the tool's check found on the requests it failed: per request, each request field that
    is not a match (by field name and status), and whether any result is a mismatch or only in v1."""

    def __init__(self):
        self.requests = 0
        self.fields = collections.Counter()
        self.result_mismatch = 0
        self.result_only_v1 = 0

    def add(self, check):
        self.requests += 1
        request = check.get('request') if isinstance(check.get('request'), dict) else {}
        rows = request.get('fields') if isinstance(request.get('fields'), list) else []
        self.fields.update({
            f"{r.get('field')} {r.get('status')}" for r in rows if isinstance(r, dict) and r.get('status') != 'match'
        })
        results = check.get('results') if isinstance(check.get('results'), dict) else {}
        obs = results.get('observations') if isinstance(results.get('observations'), list) else []
        statuses = {o.get('status') for o in obs if isinstance(o, dict)}
        self.result_mismatch += 'mismatch' in statuses
        self.result_only_v1 += 'only_v1' in statuses

    def print(self):
        print(f'requests the tool failed: {self.requests}')
        print('  by request field that is not a match:')
        print_counts(self.fields, '    ')
        print(f'  with a result mismatch: {self.result_mismatch}')
        print(f'  with a result only in v1: {self.result_only_v1}')


def request_statuses(check):
    """field -> status of the request level of one check answer."""
    request = check.get('request') if isinstance(check, dict) and isinstance(check.get('request'), dict) else {}
    rows = request.get('fields') if isinstance(request.get('fields'), list) else []
    return {r.get('field'): r.get('status') for r in rows if isinstance(r, dict)}


def now_matching(tool_check, plugin_check):
    """The request fields that are not a match in the tool's check and a match in the plugin's."""
    tool, plugin = request_statuses(tool_check), request_statuses(plugin_check)
    return {str(k) for k, v in tool.items() if v != 'match' and plugin.get(k) == 'match'}


def print_verdicts(pairs, differing_names, failures, fixed):
    """The verdict table of layer 3, then the differing fields of the requests whose verdict
    differs, then what the tool's check found on the requests it failed. Under the requests the
    tool failed and the plugin passed, each request field that went from not a match to a match.
    Counts and names only. Returns True when no verdict is missing on a side and no request went
    from passed in the tool to failed in the plugin. Each such count above 0 gets its own line.
    Nothing is forgiven. `pairs-latest-runs`, `pairs-marks-aside`, `format-marks`,
    `yen-and-spaces` and `panel-among-source-panels` can each only turn a mismatch into a match. The last moves only a
    request the tool failed on its panel, so such a request cannot go from passed to failed. So where the tool and the plugin keep the same rows of a group, a
    request the tool passed cannot fail through them. Where `runs-per-order` gives the plugin more
    kept rows of a group than the tool had, the pairing starts from other rows, and a request the
    tool passed can still fail for it here; that fails closed and goes to the operator."""
    counted = collections.Counter(pairs)
    for pair, label in VERDICTS:
        print(f'verdict {label}: {counted[pair]}')
        if pair == (False, True):
            print('  by request field that went from not a match to a match:')
            print_counts(fixed, '    ')
    one_sided = sum(n for p, n in counted.items() if not both_verdicts(p))
    print(f'verdict missing on a side: {one_sided}')
    print('requests whose verdict differs, by differing field:')
    print_counts(differing_names, '  ')
    failures.print()
    # In a twin run every request has a twin, so a verdict on one side only is a request one
    # side did not check. A request the tool passed and the plugin failed goes to the operator.
    newly_failed = sum(n for p, n in counted.items() if both_verdicts(p) and p == (True, False))
    if one_sided:
        print(f'layer 3 fails: {one_sided} requests have a verdict on one side only')
    if newly_failed:
        print(f'layer 3 fails: {newly_failed} requests passed in the tool and failed in the plugin')
    return not one_sided and not newly_failed


# The request stage's three long dates and the record field each is read from.
ZERO_TIME_FIELDS = [('.CollectedDateTime', 'collected'), ('.ReceivedInLabDateTime', 'received'), ('.RegisteredDateTime', 'registered')]


def dates_finding_missing(field, plugin):
    """The plugin's own dates give a `dates_out_of_order` finding (`own_dates_finding`), and the
    plugin's list at FINDING_LISTS of the field's stage holds no item of that class. A rule runs
    only for a field that differs, so a finding missing on both sides would pass without this."""
    if own_dates_finding(field) is None:
        return False
    return not any(x.get('.class') == DATES_CLASS for x in findings(plugin, FINDING_LISTS[field.stage]))


def zero_time_date_missing(plugin, tool, facts, tz):
    """A request-stage date whose record field has a zero time, and whose plugin value is not that
    date with no time (`stage_text`). Checked where either side has the field. A rule runs only for
    a field that differs, so a date dropped on both sides would pass without this."""
    for path, name in ZERO_TIME_FIELDS:
        date = facts.zero_time.get(name)
        if date is None or (path not in plugin and path not in tool):
            continue
        if not same(plugin.get(path, MISSING), stage_text('request', path, date, tz)):
            return True
    return False


def compare_stage(stage, ts, rs, births, allowed, codes, rs_stage=None, note=None, verdicts=False, regs=None, run=None, explain=None):
    """Prints one stage's block. Returns True when the stage is clean.

    `rs_stage` is the stage's name on the Rust side, when it is not `stage`. `note` is a line
    printed under the heading. With `verdicts`, the block is layer 3: it also prints the verdict
    table, and its differences do not make it unclean. `regs` is `registration_facts`, `run` is
    `run_clock`. `explain`, an `Explainer`, is told each request on which a rule did not hold; it
    prints nothing."""
    rs_stage = rs_stage or stage
    regs = regs or {}
    print(f'== stage {rs_stage} ==')
    if note:
        print(note)
    if not any(rs_stage in stages_of(line) for line in rs.values()):
        print(f'{rs_stage}: not produced by the Rust side')
        return False

    identical_fields = collections.Counter()
    different_fields = collections.Counter()
    kinds = collections.defaultdict(collections.Counter)
    compared = identical = allowed_requests = allowed_fields = 0
    here = [e for e in allowed if e['stage'] == rs_stage]
    # A check block names only the faults allowed in it.
    faults = list(dict.fromkeys(e['fault'] for e in (here if rs_stage in CHECK_STAGES else allowed)))
    fault_requests = collections.Counter()
    fault_fields = collections.Counter()
    finding_requests = collections.Counter()
    missing_in_rust = rust_errors = not_in_rust_line = missing_in_ts = 0
    pairs = []
    differing_names = collections.Counter()
    fixed = collections.Counter()
    failures = ToolFailures()
    # A finding or a fix that stops appearing is the same on both sides, so no rule sees it.
    check_dates = stage in FINDING_LISTS and any(e['fault'] == 'dates-out-of-order' for e in here)
    check_zero_time = stage == 'request' and any(e['fault'] == 'date-with-no-time' for e in here)
    check_age = any(e['fault'] == AGE_FAULT for e in here)
    check_mark = any(e['fault'] == MARK_FAULT for e in here)
    check_births = any(e['fault'] == BIRTHS_FAULT for e in here)
    check_taken = any(e['fault'] == TAKEN_FAULT for e in here)
    check_runs = any(e['fault'] == RUNS_FAULT for e in here)
    check_frame11 = any(e['fault'] == FRAME11_FAULT for e in here)
    check_number = any(e['fault'] == NUMBER_FAULT for e in here)
    check_pairs = rs_stage in CHECK_STAGES and any(e['fault'] == PAIRS_FAULT for e in here)
    check_marks = any(e['fault'] == MARKS_FAULT for e in here)
    check_missing = any(e['fault'] == MISSING_FAULT for e in here)
    check_aside = rs_stage in CHECK_STAGES and any(e['fault'] == ASIDE_FAULT for e in here)
    check_panel = rs_stage in CHECK_STAGES and any(e['fault'] == PANEL_FAULT for e in here)
    check_yen = rs_stage in CHECK_STAGES and any(e['fault'] == YEN_FAULT for e in here)
    dates_missing = zero_time_missing = age_missing = mark_missing = births_missing = taken_missing = runs_missing = 0
    frame11_missing = number_missing = pairs_missing = marks_missing = kept_missing = aside_missing = panel_missing = 0
    yen_missing = 0

    for key, line in ts.items():
        if stage not in stages_of(line):
            missing_in_ts += 1
            continue
        other = rs.get(key)
        if other is None or 'error' in other:
            missing_in_rust += 1
            if other is not None:
                rust_errors += 1
            continue
        if rs_stage not in stages_of(other):
            # The Rust line has other stages but not this one: the request differs.
            not_in_rust_line += 1
            continue
        compared += 1
        a = flatten(stages_of(line)[stage], '', {})
        b = flatten(stages_of(other)[rs_stage], '', {})
        differing = [p for p in set(a) | set(b) if not (p in a and p in b and same(a[p], b[p]))]
        missing = False
        # The rules whose probe failed on this request, and the probe of the runs rule.
        failed_rules, runs_probe = set(), None
        if check_dates:
            probe = Field(stage, FINDING_LISTS[stage], a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, stages_of(other).get('request'), stages_of(other).get('payload'))
            if dates_finding_missing(probe, b):
                dates_missing += 1
                missing = True
                failed_rules.add('dates-out-of-order')
        if check_zero_time and zero_time_date_missing(b, a, regs.get(key, NO_FACTS), (run or {}).get('tz')):
            zero_time_missing += 1
            missing = True
            failed_rules.add('date-with-no-time')
        if check_age:
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, stages_of(other).get('request'), stages_of(other).get('payload'))
            if age_dob_wrong(probe):
                age_missing += 1
                missing = True
                failed_rules.add(AGE_FAULT)
        if check_mark:
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, stages_of(other).get('request'),
                          stages_of(other).get('payload'), None, stages_of(line), stages_of(other))
            if estimated_mark_wrong(probe):
                mark_missing += 1
                missing = True
                failed_rules.add(MARK_FAULT)
        if check_births or check_taken:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'))
            if check_births and births_dob_wrong(probe):
                births_missing += 1
                missing = True
                failed_rules.add(BIRTHS_FAULT)
            if check_taken and taken_wrong(probe):
                taken_missing += 1
                missing = True
                failed_rules.add(TAKEN_FAULT)
        if check_runs:
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, stages_of(other).get('request'),
                          stages_of(other).get('payload'), None, stages_of(line), stages_of(other))
            runs_probe = probe
            if runs_wrong(probe):
                runs_missing += 1
                missing = True
                failed_rules.add(RUNS_FAULT)
        if check_frame11:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'))
            if frame_11_wrong(probe):
                frame11_missing += 1
                missing = True
                failed_rules.add(FRAME11_FAULT)
        if check_number:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'),
                          stages_of(line), own)
            if number_wrong(probe):
                number_missing += 1
                missing = True
                failed_rules.add(NUMBER_FAULT)
        if check_pairs:
            pairs_probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, None, None, None,
                                stages_of(line), stages_of(other), rs_stage, line.get('check_input'))
            if pairs_wrong(pairs_probe):
                pairs_missing += 1
                missing = True
                failed_rules.add(PAIRS_FAULT)
        if check_marks:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'),
                          stages_of(line), own, rs_stage, line.get('check_input'))
            if marks_wrong(probe):
                marks_missing += 1
                missing = True
                failed_rules.add(MARKS_FAULT)
        if check_missing:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'),
                          stages_of(line), own, rs_stage, line.get('check_input'))
            if missing_wrong(probe):
                kept_missing += 1
                missing = True
                failed_rules.add(MISSING_FAULT)
        if check_aside:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'),
                          stages_of(line), own, rs_stage, line.get('check_input'))
            if aside_wrong(probe):
                aside_missing += 1
                missing = True
                failed_rules.add(ASIDE_FAULT)
        if check_panel:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'),
                          stages_of(line), own, rs_stage, line.get('check_input'))
            if panel_wrong(probe):
                panel_missing += 1
                missing = True
                failed_rules.add(PANEL_FAULT)
        if check_yen:
            own = stages_of(other)
            probe = Field(stage, '', a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, own.get('request'), own.get('payload'), own.get('check'),
                          stages_of(line), own, rs_stage, line.get('check_input'))
            if yen_wrong(probe):
                yen_missing += 1
                missing = True
                failed_rules.add(YEN_FAULT)
        if verdicts:
            pair = (a.get('.passed'), b.get('.passed'))
            pairs.append(pair)
            if pair[0] != pair[1] or not isinstance(pair[0], bool):
                differing_names.update({field_name(p, a, b) for p in differing})
            if pair[0] is False:
                failures.add(stages_of(line)[stage])
            if pair == (False, True):
                fixed.update(now_matching(stages_of(line)[stage], stages_of(other)[rs_stage]))
        # Each differing field goes to the first entry, in file order, that lists its path and
        # whose fault's rule holds for it.
        fault_of = {}
        finding_faults = set()
        # The faults that list a differing path no rule allowed, and so refused it.
        refused = set()
        for p in differing:
            field = Field(stage, p, a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS), run, stages_of(other).get('request'), stages_of(other).get('payload'),
                          None, stages_of(line), stages_of(other), rs_stage, line.get('check_input'))
            tried = []
            for e in here:
                if field.generic in e['paths']:
                    if RULES[e['fault']](field):
                        fault_of[p] = e['fault']
                        if field.finding_change:
                            finding_faults.add(e['fault'])
                        break
                    tried.append(e['fault'])
            else:
                refused.update(tried)
        rest = [p for p in differing if p not in fault_of]
        # In layer 3 a difference fails nothing, so only a rule whose probe failed gets a line there.
        if verdicts:
            refused = set()
        if explain is not None and (failed_rules or refused):
            explain.add(key, rs_stage, [x for x in faults if x in failed_rules | refused], a, b, differing, fault_of, runs_probe)
        elif explain is not None and rest and not verdicts:
            # It fails at a difference no rule lists, and no rule failed: a line with no rule.
            explain.add(key, rs_stage, [None], a, b, differing, fault_of, runs_probe)
        if differing and not rest and not missing:
            allowed_requests += 1
            allowed_fields += len(fault_of)
            fault_fields.update(fault_of.values())
            fault_requests.update(set(fault_of.values()))
            finding_requests.update(finding_faults)
            identical_fields.update(generic(p) for p in set(a) | set(b) if p not in differing)
            continue
        for path in set(a) | set(b):
            g = generic(path)
            if path in differing:
                different_fields[g] += 1
                kinds[g][(kind(a[path]) if path in a else 'missing') + ' vs ' + (kind(b[path]) if path in b else 'missing')] += 1
            else:
                identical_fields[g] += 1
        if not differing and not missing:
            identical += 1

    missing_in_ts += sum(1 for k, line in rs.items() if k not in ts and rs_stage in stages_of(line))
    n_ident = sum(identical_fields.values())
    n_diff = sum(different_fields.values())
    print(f'requests compared: {compared}')
    print(f'requests identical: {identical}')
    print(f'requests missing in the Rust output: {missing_in_rust} (of which Rust errors: {rust_errors})')
    print(f'requests whose Rust line lacks this stage: {not_in_rust_line}')
    print(f'requests missing in the toolchain output: {missing_in_ts}')
    if compared == 0:
        print('NOTHING WAS COMPARED: no request is in both files, so this is not a pass')
    print(f'fields compared: {n_ident + n_diff + allowed_fields}')
    print(f'fields identical: {n_ident}')
    for fault in faults:
        print(f'allowed {fault}: requests {fault_requests[fault]}, fields {fault_fields[fault]}')
        if fault in FINDING_FAULTS:
            print(f'  findings that appear or go: {finding_requests[fault]} requests')
    if check_dates:
        print(f'dates_out_of_order missing: {dates_missing} requests')
    if check_zero_time:
        print(f'zero-time date missing: {zero_time_missing} requests')
    if check_age:
        print(f'date of birth from the age days not held: {age_missing} requests')
    if check_mark:
        print(f'mark of a date of birth from the age not held: {mark_missing} requests')
    if check_births:
        print(f'date of birth from the birth rows not held: {births_missing} requests')
    if check_taken:
        print(f'taken date from two or more taken dates not held: {taken_missing} requests')
    if check_runs:
        print(f'kept runs of each order not held: {runs_missing} requests')
    if check_frame11:
        print(f'clinical text of frame 11 not held: {frame11_missing} requests')
    if check_number:
        print(f'number read from its own bytes not held: {number_missing} requests')
    if check_pairs:
        print(f'pairing of the latest runs not held: {pairs_missing} requests')
    if check_marks:
        print(f'format marks set aside and flagged not held: {marks_missing} requests')
    if check_missing:
        print(f'a result "Information missing" kept not held: {kept_missing} requests')
    if check_aside:
        print(f'pairing with the format marks set aside not held: {aside_missing} requests')
    if check_panel:
        print(f"panel among the source's panels not held: {panel_missing} requests")
    if check_yen:
        print(f'yen sign and runs of spaces read not held: {yen_missing} requests')
    print(f'fields different: {n_diff}')
    for path, n in different_fields.most_common():
        types = ', '.join(f'{t} x{c}' for t, c in kinds[path].most_common())
        print(f'  differs {n} of {n + identical_fields[path]}  {path}  [{types}]')
    verdicts_clean = print_verdicts(pairs, differing_names, failures, fixed) if verdicts else True
    return (
        compared > 0
        and verdicts_clean
        and (verdicts or identical + allowed_requests == compared)
        and not missing_in_rust
        and not not_in_rust_line
        and not missing_in_ts
        and not dates_missing
        and not zero_time_missing
        and not age_missing
        and not mark_missing
        and not births_missing
        and not taken_missing
        and not runs_missing
        and not frame11_missing
        and not number_missing
        and not pairs_missing
        and not marks_missing
        and not kept_missing
        and not aside_missing
        and not panel_missing
        and not yen_missing
    )


# ---- --explain ----
#
# With --explain <file>, each request on which a value rule did not hold gets one JSON line per
# stage and rule: the rule's probe failed, or the rule was listed for a differing path and refused
# it. A line holds the shape of the case, so it can be built again with made-up data. It holds no
# value of the request, no key and no lab number: the request is a running number, and a path is
# its generic form with its type pair, as the stage block prints it. A text against a text at a
# result value path adds only its type code, whether the lengths differ, whether they differ only in
# case, and the class of each side (`text_class`). The runs rule adds the shape of the runs
# (`runs_shape`): panel codes, run indexes, counts, positions, ranks and booleans.

# A result value path per stage: the result item, and the key of the item's type code (none in FHIR).
VALUE_PATHS = {
    'request': (re.compile(r'(\.TestResults\[\d+\]\.ORDER\.ORDERS\[\d+\])\.(?:Value|RawValue)'), '.Type'),
    'observations': (re.compile(r'(\.(?:all|kept)\[\d+\])\.(?:value|valueStr|rawValue)'), '.type'),
    'payload': (re.compile(r'(\.(?:lab_results|susceptibility_tests)\[\d+\])\.(?:result_value|coded_value|text_value|raw_result\.raw_value)'),
                '.raw_result.disa_type_code'),
    'fhir': (re.compile(r'(\.resources\[\d+\])\.(?:valueString|valueCodeableConcept\.text|valueCodeableConcept\.coding\[\d+\]\.(?:code|display))'), None),
}


def text_class(text):
    """`empty`, `space` (white space only), `digits` (0 to 9 only), `letters` (letters only), else
    `mixed`."""
    if text == '':
        return 'empty'
    if text.isspace():
        return 'space'
    if all('0' <= c <= '9' for c in text):
        return 'digits'
    if text.isalpha():
        return 'letters'
    return 'mixed'


def value_type_code(stage, path, a, b):
    """The type code of the result that holds a value path, as a number: the type character's code
    in the request and the observations, `disa_type_code` in the payload. None at another path, in
    FHIR, or when neither side gives one."""
    spec = VALUE_PATHS.get(stage)
    m = spec[0].fullmatch(path) if spec else None
    if m is None or spec[1] is None:
        return None
    t = a.get(m[1] + spec[1], b.get(m[1] + spec[1]))
    if isinstance(t, str) and len(t) == 1:
        return ord(t)
    return t if kind(t) == 'number' else None


def path_shapes(stage, a, b, differing, fault_of):
    """The differing paths of one request's stage, by generic path, type pair and the fault that
    allowed it (None for none), with a count. A text against a text at a result value path also
    gives `type_code`, `length_differs`, `case_only` and the two `classes`."""
    counted = collections.Counter()
    for p in differing:
        types = (kind(a[p]) if p in a else 'missing') + ' vs ' + (kind(b[p]) if p in b else 'missing')
        extra = ()
        spec = VALUE_PATHS.get(stage)
        if types == 'string vs string' and spec and spec[0].fullmatch(p):
            x, y = a[p], b[p]
            extra = (('type_code', value_type_code(stage, p, a, b)), ('length_differs', len(x) != len(y)),
                     ('case_only', x != y and x.lower() == y.lower()), ('classes', (text_class(x), text_class(y))))
        counted[(generic(p), types, fault_of.get(p), extra)] += 1
    out = []
    for (path, types, by, extra), n in counted.items():
        entry = {'path': path, 'types': types, 'count': n, 'allowed_by': by}
        entry.update((k, list(v) if isinstance(v, tuple) else v) for k, v in extra)
        out.append(entry)
    return sorted(out, key=lambda e: json.dumps(e, sort_keys=True))


def js_index(n):
    """A run index as JSON writes a whole number: 1, not 1.0. Anything that is not a number, as its
    kind, so no text gets through."""
    if kind(n) != 'number' or n != n or n in (float('inf'), float('-inf')):
        return kind(n)
    return int(n) if float(n).is_integer() else n


# A test code the file may hold as it is: 1 to 8 ASCII letters, digits or `-`.
CODE_SHAPE = re.compile(r'[A-Za-z0-9-]{1,8}', re.ASCII)


def code_namer(seen):
    """A function that writes a test code for the file. A code of `CODE_SHAPE` is written as it is.
    Any other text is `unusual_code#<n>:<class>:<length>`: `n` numbers the distinct unusual codes
    of one request in the order first written (`seen` keeps them, per request), the class is
    `text_class`, and the length is `0`, `1-8` or `9+`. Anything that is not text is its kind."""
    def name(v):
        if not isinstance(v, str):
            return kind(v)
        if CODE_SHAPE.fullmatch(v):
            return v
        n = seen.setdefault(v, len(seen) + 1)
        return f'unusual_code#{n}:{text_class(v)}:{"0" if not v else "1-8" if len(v) <= 8 else "9+"}'
    return name


def run_list(items, code):
    """The distinct runs of a kept list, in order, as { code, index }. `code` is a `code_namer`."""
    out = []
    for o in items:
        if isinstance(o, dict):
            run = {'code': code(o.get('panelCode')), 'index': js_index(o.get('panelIndex'))}
            if run not in out:
                out.append(run)
    return out


def dropped_list(items, code):
    """A dropped list as { code, index, superseded_by, count }. `code` is a `code_namer`."""
    return [{'code': code(s.get('panelCode')), 'index': js_index(s.get('panelIndex')),
             'superseded_by': js_index(s.get('supersededBy')), 'count': s.get('observationCount') if kind(s.get('observationCount')) == 'number' else None}
            for s in items if isinstance(s, dict)]


def obs_lists(stages):
    """The `all`, `kept` and `superseded` lists of a side's observations stage, empty when absent."""
    st = (stages or {}).get('observations')
    get = lambda k: [o for o in st.get(k) if isinstance(o, dict)] if isinstance(st, dict) and isinstance(st.get(k), list) else []
    return get('all'), get('kept'), get('superseded')


def rank_of(value, values):
    """The place of `value` among the distinct texts of `values`, sorted; None for a value that is
    not text."""
    texts = sorted({v for v in values if isinstance(v, str)})
    return texts.index(value) if isinstance(value, str) else None


def is_run(o, code, index):
    return o.get('panelCode') == code and kind(o.get('panelIndex')) == 'number' and o.get('panelIndex') == index


def kept_item_match(want, got):
    """Each kept item of the recompute matched to the plugin's kept item of the same run, slot and
    parameter. Returns (the item keys that differ in a matched pair, sorted; the count of the
    recompute's items with no match; the count of the plugin's)."""
    ident = lambda o: (o.get('panelCode'), js_index(o.get('panelIndex')), o.get('orderIndex'), o.get('paramCode'))
    left = list(got)
    keys, unmatched = set(), 0
    for w in want:
        g = next((x for x in left if ident(x) == ident(w)), None)
        if g is None:
            unmatched += 1
            continue
        left.remove(g)
        fw, fg = flatten(w, '', {}), flatten(g, '', {})
        keys.update(k for k in set(fw) | set(fg) if not (k in fw and k in fg and same(fw[k], fg[k])))
    return sorted(keys), unmatched, len(left)


def runs_shape(f, code):
    """The shape of the runs rule on one request's stage: the registration's orders, each test
    code's runs, the kept and dropped runs of the recompute, of the plugin and of the tool, and the
    rule's checks as booleans or codes. Every test code is written by `code`, a `code_namer`."""
    facts = f.facts
    t_all, t_kept, t_dropped = obs_lists(f.tool_stages)
    p_all, p_kept, p_dropped = obs_lists(f.own_stages)
    new, old = OrderLinks(facts.orders, facts.runs, True), OrderLinks(facts.orders, facts.runs, False)
    slots = HEADER_SLOTS.get(f.run.get('site'))
    name_of_code = code
    orders = [name_of_code(c) for c in facts.orders]
    codes = {}
    for code, index in dict.fromkeys(facts.runs):
        mine = [o for o in t_all if is_run(o, code, index)]
        rows = [it for it in facts.iterations if it[0] == code and it[1] == index]
        stamps = [o.get('datestamp') for o in t_all if o.get('panelCode') == code]
        row_stamps = [it[2] for it in facts.iterations if it[0] == code]
        header = rows[0][3] if rows else None
        given = lambda name: header is not None and slots is not None and (
            header_initials(header, slots[name]) is not None if isinstance(slots[name], tuple) else header_time(header, slots[name]) is not None)
        try:
            resulted = any(flatten_keeps(o) for o in mine)
        except (TypeError, KeyError, AttributeError):
            resulted = None
        codes.setdefault(name_of_code(code), []).append({
            'index': js_index(index), 'rows': len(rows), 'has_result': resulted,
            'tool_all': len(mine), 'plugin_all': sum(1 for o in p_all if is_run(o, code, index)),
            'rejected': any(o.get('paramCode') == 'RJREA' for o in mine),
            'position': new.position(code, index), 'tool_position': old.position(code, index),
            'stamp_rank': rank_of(mine[0].get('datestamp'), stamps) if mine else None,
            'row_stamp_rank': rank_of(rows[0][2], row_stamps) if rows else None,
            'header': {name: given(name) for name in ('reviewer', 'tester', 'analyzer', 'analysis_at', 'reviewed_at')},
        })
    r, why = recompute_runs_why(f)
    checks = {'gate': facts.runs_gate, 'site_known': slots is not None, 'dictionary_read': f.run.get('dictionary') is not None,
              'tool_lists': why, 'stage_holds': runs_stage_holds(f) if f.stage in RUNS_PARTS else None}
    shape = {'orders': orders, 'codes': codes, 'expected': None,
             'plugin': {'kept': run_list(p_kept, name_of_code), 'dropped': dropped_list(p_dropped, name_of_code)},
             'tool': {'kept': run_list(t_kept, name_of_code), 'dropped': dropped_list(t_dropped, name_of_code)}, 'checks': checks}
    if r is not None:
        shape['expected'] = {'kept': run_list(r.kept, name_of_code), 'dropped': dropped_list(r.dropped, name_of_code)}
        checks['kept_runs_match'] = shape['expected']['kept'] == shape['plugin']['kept']
        checks['dropped_match'] = same_json(r.dropped, p_dropped)
        differs, unmatched, extra = kept_item_match(r.kept, p_kept)
        checks['kept_differs_at'], checks['kept_unmatched'] = differs, [unmatched, extra]
        checks['moved_orders'] = sorted(r.moved)
        if f.stage in FINDING_LISTS:
            checks['findings_built'] = runs_expected_findings(findings(f.tool, FINDING_LISTS[f.stage]), r) is not None
            checks['findings_hold'] = runs_findings_hold(f, r)
        if f.stage in ('payload', 'fhir'):
            o, checks['orders'] = orders_of_why(f, r)
            if o is not None:
                checks['moved_orders'] = sorted(o.moved)
                if f.stage == 'payload':
                    checks['results_hold'] = runs_results_hold(f, r, o)
                else:
                    checks['fhir_holds'] = runs_fhir_holds(f, o, r)
    return shape


class Explainer:
    """Collects the lines --explain writes, and writes them with a summary line last."""

    def __init__(self, path):
        self.path = path
        self.numbers = {}
        self.lines = []
        self.counts = {}
        # Per stage, the requests that fail at a difference no rule lists, with no rule that failed.
        self.unlisted = {}
        # Per request, its unusual test codes, so each keeps one number on all its lines.
        self.unusual = {}

    def add(self, key, stage, rules, a, b, differing, fault_of, runs_probe):
        """One line per rule in `rules`. A rule of None is a request that fails at a difference no
        rule lists: its line has its paths only, and it is counted under `unlisted`."""
        n = self.numbers.setdefault(key, len(self.numbers) + 1)
        paths = path_shapes(stage, a, b, differing, fault_of)
        for rule in rules:
            line = {'n': n, 'stage': stage, 'rule': rule, 'paths': paths}
            if rule == RUNS_FAULT and runs_probe is not None:
                try:
                    line['runs'] = runs_shape(runs_probe, code_namer(self.unusual.setdefault(key, {})))
                except (TypeError, KeyError, AttributeError, ValueError, IndexError):
                    line['runs'] = {'error': 'shape_unreadable'}
            self.lines.append(line)
            per = self.unlisted if rule is None else self.counts.setdefault(stage, {})
            name = stage if rule is None else rule
            per[name] = per.get(name, 0) + 1

    def write(self):
        """Every line, then the summary line last. A number that is not finite is written as its
        kind, and the JSON is strict."""
        summary = {'summary': {'requests': len(self.numbers), 'lines': self.counts, 'unlisted': self.unlisted}}
        with open(self.path, 'w', encoding='utf-8') as f:
            for line in self.lines + [summary]:
                f.write(json.dumps(finite(line), allow_nan=False) + '\n')


def finite(v):
    """`v` with every number that is not finite written as its kind, `number`."""
    if isinstance(v, float) and (v != v or v in (float('inf'), float('-inf'))):
        return 'number'
    if isinstance(v, dict):
        return {k: finite(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [finite(x) for x in v]
    return v


def options_of(args):
    """{ dir, --allowed, --explain } from the arguments: the folder first, then each option at most
    once, with its file, in either order. None when they are not that."""
    if not args or args[0] in ('--allowed', '--explain'):
        return None
    out, rest = {'dir': args[0]}, args[1:]
    while rest:
        if len(rest) < 2 or rest[0] not in ('--allowed', '--explain') or rest[0] in out:
            return None
        out[rest[0]], rest = rest[1], rest[2:]
    return out


def main():
    options = options_of(sys.argv[1:])
    if options is None:
        print('usage: compare.py <dir> [--allowed <file>] [--explain <file>]', file=sys.stderr)
        return 2
    allowed = []
    if '--allowed' in options:
        allowed, why = load_allowed(options['--allowed'])
        if allowed is None:
            print(why, file=sys.stderr)
            return 2
    explain = None
    if '--explain' in options:
        explain = Explainer(options['--explain'])
        try:
            open(explain.path, 'w', encoding='utf-8').close()
        except OSError:
            print('the --explain file cannot be written', file=sys.stderr)
            return 2
    d = options['dir']
    codes = set()
    if any(e['fault'] == 'context-9-to-13' for e in allowed):
        codes = context_codes(d + '/dict.json')
        if codes is None:
            print(f'the --allowed file names context-9-to-13, and {d}/dict.json cannot be read', file=sys.stderr)
            return 2
    ts, ts_unreadable, _ = load(d + '/ts.ndjson')
    rs, rs_unreadable, rs_errors = load(d + '/rs.ndjson')
    births = birth_counts(d + '/raw.ndjson')
    regs = registration_facts(d + '/raw.ndjson')
    run = run_clock(d + '/run.json')
    # The runs rule asks the rules of the other faults about the values it works out again.
    run['allowed'] = allowed
    if any(e['fault'] == RUNS_FAULT for e in allowed):
        run['dictionary'] = dictionary_facts(d + '/dict.json')
        if run['dictionary'] is None:
            print(f'the --allowed file names {RUNS_FAULT}, and {d}/dict.json cannot be read', file=sys.stderr)
            return 2
    if any(e['fault'] == MARKS_FAULT for e in allowed):
        run['dictionary'] = run.get('dictionary') or dictionary_facts(d + '/dict.json')
        if run['dictionary'] is None:
            print(f'the --allowed file names {MARKS_FAULT}, and {d}/dict.json cannot be read', file=sys.stderr)
            return 2
    if any(e['fault'] == NUMBER_FAULT for e in allowed):
        run['dictionary'] = run.get('dictionary') or dictionary_facts(d + '/dict.json')
        run['limits'] = parameter_limits(d + '/dict.json', run.get('site'))
        if run['dictionary'] is None or run['limits'] is None:
            print(f'the --allowed file names {NUMBER_FAULT}, and {d}/dict.json cannot be read', file=sys.stderr)
            return 2
    if any(e['fault'] == MISSING_FAULT for e in allowed):
        run['dictionary'] = run.get('dictionary') or dictionary_facts(d + '/dict.json')
        if run['dictionary'] is None:
            print(f'the --allowed file names {MISSING_FAULT}, and {d}/dict.json cannot be read', file=sys.stderr)
            return 2

    print(f'requests in the toolchain output: {len(ts)}')
    print(f'requests in the Rust output: {len(rs)}')
    print(f'rs.ndjson error or bad-line entries: {rs_errors}')
    print(f'lines that could not be read: ts.ndjson {ts_unreadable}, rs.ndjson {rs_unreadable}')
    failed = toolchain_failed(d + '/run.json')
    if failed is None:
        print('run.json has no failed count: the toolchain may have failed on requests that are in neither file')
    else:
        print(f'failed in the toolchain: {failed}')
    prefixed = prefixed_count(d + '/run.json')
    if prefixed is not None:
        print(f'lab numbers that already start with the prefix: {prefixed} (outside the sample)')
    twin_run = any('check' in stages_of(line) for line in ts.values()) or os.path.exists(d + '/rs-check.ndjson')
    if twin_run:
        alone, alone_unreadable, alone_errors = load(d + '/rs-check.ndjson')
        print('a twin run: the check is compared alone and as part of the whole plugin')
        print(f'requests in the check-alone output: {len(alone)}')
        print(f'rs-check.ndjson error or bad-line entries: {alone_errors}')
        print(f'lines that could not be read: rs-check.ndjson {alone_unreadable}')
    clean = not ts_unreadable and not rs_unreadable and not rs_errors and failed == 0
    for stage in STAGES:
        clean = compare_stage(stage, ts, rs, births, allowed, codes, regs=regs, run=run, explain=explain) and clean
    if twin_run:
        clean = not alone_unreadable and not alone_errors and clean
        # Layer 2: nothing is allowed but the pairings, the format marks and the panel, each worked
        # out again.
        note = "the check alone, on the tool's own inputs (rs-check.ndjson)"
        clean = compare_stage('check', ts, alone, births, allowed, set(), rs_stage='check_alone', note=note, regs=regs, explain=explain) and clean
        # Layer 3: differences are reported; a missing request, or a probe of those rules that
        # fails, still fails.
        clean = compare_stage('check', ts, rs, births, allowed, set(), note='the whole plugin (rs.ndjson)', verdicts=True, regs=regs, explain=explain) and clean
    print('result: ' + ('pass' if clean else 'FAIL'))
    if explain is not None:
        explain.write()
    return 0 if clean else 1


if __name__ == '__main__':
    sys.exit(main())
