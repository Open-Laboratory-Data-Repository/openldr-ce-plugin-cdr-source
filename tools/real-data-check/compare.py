#!/usr/bin/env python3
"""Compares the toolchain's stages with the Rust stages, request by request, field by field.

    python3 compare.py <dir> [--allowed <file>]

Reads <dir>/ts.ndjson and <dir>/rs.ndjson, joined by key, and <dir>/run.json. Each line holds a `stages` object with
one value per stage. Each stage is compared apart and gets its own block of counts. Prints
counts, field paths and value types. Never a value and never a key. Exit code 0 when every
stage of every request is identical, a known case or an allowed difference, 1 otherwise. A stage that no Rust line
carries is reported as not produced by the Rust side, and fails the run. A request the toolchain
failed on is in neither file, so run.json must give `failed`, the count of them, and the run fails
when it is above 0 or missing.

--allowed <file> names a JSON list of { fault, stage, paths }, where each path is a compare path
with every [n] written []. A differing field is allowed when its path is listed for the stage and
the rule of that entry's fault, in RULES below, holds for the field's two values. A request whose
differing fields are all allowed counts as allowed. Without the argument nothing is allowed. A file
that is not such a list, or that names a fault with no rule, exits with 2. The context-9-to-13
rule reads <dir>/dict.json, and exits with 2 when that file cannot be read. The date-with-no-time
and no-age-no-birth-date rules read each request's registration record in <dir>/raw.ndjson.

A twin run (dump-twins.mjs) is one where a ts.ndjson line has a `check` stage or
<dir>/rs-check.ndjson exists. It compares two more blocks. `check_alone` compares the tool's
`check` with `check_alone` in rs-check.ndjson, the Rust check run alone on the tool's own inputs
(layer 2). It must be identical for every request, with no exception of any kind. `check`
compares the tool's `check` with the `check` of rs.ndjson, the whole plugin (layer 3). Its
differences are reported, with a table of verdicts and, for the requests whose verdict differs,
the differing fields by name. Under the requests the tool failed and the plugin passed, it counts
each request field that went from not a match to a match. They do not fail the run. A request
missing on either side does, and so does one with a verdict on one side only, or one that passed in
the tool and failed in the plugin. An --allowed entry naming either check stage exits with 2.
"""
import base64
import collections
import json
import os
import re
import sys

STAGES = ['request', 'observations', 'audit', 'payload', 'fhir']

# The two blocks of a twin run. Neither can be allowed away.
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


def zero_time_dates(record):
    """name -> (year, month, day) of each long date that holds a date and a time of two NUL bytes:
    the dates the toolchain drops and the plugin reads at 00:00."""
    out = {}
    for name, date_at, time_at in LONG_DATES:
        c = long_date_of(record, date_at)
        if c is not None and record[time_at:time_at + 2] == b'\0\0':
            out[name] = (c[0], c[1] + 1, c[2])
    return out


def age_of(record):
    """(years, days, hours) at bytes 414, 416 and 418. A byte past the record's end counts as 0."""
    return tuple(record[i] if i < len(record) else 0 for i in (414, 416, 418))


def dob_from_age(collected, age):
    """`dob_or_age` in `src/records.rs`: the collected date at 00:00 minus the years off the year,
    then the days off the day, then the hours off the hour. Returns (year, month, day)."""
    years, days, hours = age
    c = (collected[0], collected[1] - 1, collected[2], 0, 0)
    if years > 0:
        c = js_build(c[0] - years, c[1], c[2], c[3], c[4])
    if days > 0:
        c = js_build(c[0], c[1], c[2] - days, c[3], c[4])
    if hours > 0:
        c = js_build(c[0], c[1], c[2], c[3] - hours, c[4])
    return (c[0], c[1] + 1, c[2])


def dated_birth(rows):
    """True when the request's first birth row holds a date: a `DOBDATE` text that starts with
    YYYY-MM-DD, month 1 to 12 and day 1 to 31. Only that row reaches the date of birth
    (`request.rs:470-475`); a row without such a date leaves the record's own value."""
    births = rows.get('births') if isinstance(rows, dict) else None
    if not isinstance(births, list) or not births or not isinstance(births[0], dict):
        return False
    text = births[0].get('DOBDATE')
    m = re.match(r'(\d{4})-(\d{2})-(\d{2})', text) if isinstance(text, str) else None
    return m is not None and 1 <= int(m[2]) <= 12 and 1 <= int(m[3]) <= 31


class Facts:
    """What the request's own registration record and birth rows hold."""

    def __init__(self, zero_time=None, age=(1, 0, 0), dated=True, readable=False):
        self.zero_time = zero_time or {}
        self.age, self.dated_birth, self.readable = age, dated, readable

    @property
    def no_age(self):
        return self.readable and self.age == (0, 0, 0) and not self.dated_birth

    @property
    def gained_dob(self):
        """The date of birth the plugin now works out from a zero-time collected date, else None."""
        c = self.zero_time.get('collected')
        if not self.readable or c is None or self.dated_birth or self.age == (0, 0, 0):
            return None
        return dob_from_age(c, self.age)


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
                out[obj['key']] = Facts(zero_time_dates(record), age_of(record), dated_birth(rows), True)
            except (ValueError, KeyError, TypeError, IndexError):
                continue
    return out


# Known case, in the request stage only. The toolchain reads the two birth rows of a request in
# no fixed order, so its own answer for `.DobAge` changes between runs. A request whose only
# difference is this field, and which has two or more rows in `births`, is counted apart. Any
# other field, or a request with fewer birth rows, still counts as a difference.
KNOWN_STAGE = 'request'
KNOWN_PATH = '.DobAge'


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


def birth_index_date(f):
    if f.births < 1:
        return False
    name = name_of(f.generic)
    if name == 'DobAge':
        m = ISO_DATE.fullmatch(f.a) if isinstance(f.a, str) else None
        return m is not None and f.b == f'{m[2]}/{m[3]}/{m[1]}'
    if name in ('message', 'dob_raw'):
        return isinstance(f.a, str) and isinstance(f.b, str) and long_dates_as_mdy(f.a) == f.b
    if name in BIRTH_DERIVED:
        return f.a is None or f.a is MISSING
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

MIDNIGHT = re.compile(r'(\d{2})/(\d{2})/(\d+) 00:00|(\d{4,})-(\d{2})-(\d{2})T00:00:00(?:[+-]\d{2}:\d{2}|Z)?')
YMD = re.compile(r'\s*(?:(\d{2})/(\d{2})/(\d+)|(\d{4,})-(\d{2})-(\d{2}))')


def midnight_date(value):
    """(year, month, day) of a text at 00:00 in either form, else None."""
    m = MIDNIGHT.fullmatch(value) if isinstance(value, str) else None
    if m is None:
        return None
    return (int(m[3]), int(m[1]), int(m[2])) if m[1] else (int(m[4]), int(m[5]), int(m[6]))


def calendar_date(value):
    """(year, month, day) a text starts with, in either form, else None."""
    m = YMD.match(value) if isinstance(value, str) else None
    if m is None:
        return None
    return (int(m[3]), int(m[1]), int(m[2])) if m[1] else (int(m[4]), int(m[5]), int(m[6]))


def absent(v):
    return v is None or v is MISSING


def date_field_holds(f):
    """A date field of DATE_PATHS whose plugin value is one of the record's zero-time dates, from a
    field that can reach it, at 00:00. The tool had none, or, where the field replaces a
    fallback, another text."""
    entry = DATE_PATHS.get((f.stage, f.generic))
    if entry is None:
        return False
    sources, fallback = entry
    date = midnight_date(f.b)
    if date is None or date not in {f.facts.zero_time[s] for s in sources if s in f.facts.zero_time}:
        return False
    return absent(f.a) or (fallback and isinstance(f.a, str))


def dob_paths_in(f):
    """The paths of this stage's flat fields that hold the date of birth."""
    return [p for p in set(f.tool) | set(f.plugin) if (f.stage, generic(p)) in DOB_PATHS]


def gained_dob_holds(f):
    """A date of birth the tool had not and the plugin works out from the age: the record's
    collected date has a zero time, no birth row holds a date, the age is not all 0, and the
    plugin's date is the collected date minus that age."""
    want = f.facts.gained_dob
    return want is not None and absent(f.a) and calendar_date(f.b) == want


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


def findings_appear_or_go(f):
    """A path of a finding list, or the worst severity, on a request whose two lists differ only
    in findings that read the date of birth, and differ in which of those there are. The worst
    severity must be the worst of each side's own list. Sets `f.finding_change`."""
    base = FINDING_LISTS.get(f.stage)
    if base is None or not (f.generic.startswith(base + '[') or f.generic == SEVERITY_PATHS[f.stage]):
        return False
    tool, plugin = findings(f.tool, base), findings(f.plugin, base)
    rest = lambda items: [x for x in items if x.get('.class') not in DOB_FINDINGS]
    dob = lambda items: [x.get('.class') for x in items if x.get('.class') in DOB_FINDINGS]
    if rest(tool) != rest(plugin) or dob(tool) == dob(plugin):
        return False
    if f.generic == SEVERITY_PATHS[f.stage]:
        if f.a != worst(tool) or f.b != worst(plugin):
            return False
    f.finding_change = True
    return True


def date_with_no_time(f):
    """The record holds a date with a zero time. A date field now holds that date at 00:00, a date
    of birth is now worked out from it and the age, an age follows a date that moved, or a finding
    that reads the date of birth appears or goes."""
    if not f.facts.zero_time:
        return False
    key = (f.stage, f.generic)
    if key in DATE_PATHS:
        # A date inside a finding that appears or goes is checked with the whole finding.
        return date_field_holds(f) or findings_appear_or_go(f)
    if key in DOB_PATHS:
        return gained_dob_holds(f)
    if key in AGE_PATHS:
        return (kind(f.b) in ('number', 'null') or f.b is MISSING) and (stage_dob_gained(f) or stage_date_moved(f))
    if key == EMPTY_PATIENT_DATA:
        return f.a == 0 and f.b is MISSING and stage_dob_gained(f)
    return findings_appear_or_go(f)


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
    return findings_appear_or_go(f)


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


RULES = {
    'exponent-zeros': exponent_zeros,
    'neutral-messages': neutral_messages,
    'birth-index-date': birth_index_date,
    'middle-name': middle_name,
    'organism-stems': organism_stems,
    'context-9-to-13': context_9_to_13,
    'date-with-no-time': date_with_no_time,
    'no-age-no-birth-date': no_age_no_birth_date,
}

# The faults whose rule lets a whole finding appear or go. Each prints a count of such requests.
FINDING_FAULTS = {'date-with-no-time', 'no-age-no-birth-date'}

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

    def __init__(self, stage, path, tool, plugin, births, codes, facts=NO_FACTS):
        self.stage, self.path, self.generic = stage, path, generic(path)
        self.a, self.b = tool.get(path, MISSING), plugin.get(path, MISSING)
        self.tool, self.plugin, self.births, self.context_codes = tool, plugin, births, codes
        self.facts = facts
        self.finding_change = False

    def at(self, path):
        """The same request's field at another path of the same stage."""
        return Field(self.stage, path, self.tool, self.plugin, self.births, self.context_codes, self.facts)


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
        if e['stage'] in CHECK_STAGES:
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
    from passed in the tool to failed in the plugin. Each such count above 0 gets its own line."""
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


def compare_stage(stage, ts, rs, births, allowed, codes, rs_stage=None, note=None, verdicts=False, regs=None):
    """Prints one stage's block. Returns True when the stage is clean.

    `rs_stage` is the stage's name on the Rust side, when it is not `stage`. `note` is a line
    printed under the heading. With `verdicts`, the block is layer 3: it also prints the verdict
    table, and its differences do not make it unclean. `regs` is `registration_facts`."""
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
    compared = identical = known = known_fields = allowed_requests = allowed_fields = 0
    here = [e for e in allowed if e['stage'] == stage]
    faults = list(dict.fromkeys(e['fault'] for e in allowed))
    fault_requests = collections.Counter()
    fault_fields = collections.Counter()
    finding_requests = collections.Counter()
    missing_in_rust = rust_errors = not_in_rust_line = missing_in_ts = 0
    pairs = []
    differing_names = collections.Counter()
    fixed = collections.Counter()
    failures = ToolFailures()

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
        for p in differing:
            field = Field(stage, p, a, b, births.get(key, 0), codes, regs.get(key, NO_FACTS))
            for e in here:
                if field.generic in e['paths'] and RULES[e['fault']](field):
                    fault_of[p] = e['fault']
                    if field.finding_change:
                        finding_faults.add(e['fault'])
                    break
        rest = [p for p in differing if p not in fault_of]
        is_known = stage == KNOWN_STAGE and rest == [KNOWN_PATH] and births.get(key, 0) >= 2
        if differing and (not rest or is_known):
            if is_known:
                known += 1
                known_fields += 1
            else:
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
        if not differing:
            identical += 1

    missing_in_ts += sum(1 for k, line in rs.items() if k not in ts and rs_stage in stages_of(line))
    n_ident = sum(identical_fields.values())
    n_diff = sum(different_fields.values())
    print(f'requests compared: {compared}')
    print(f'requests identical: {identical}')
    if stage == KNOWN_STAGE:
        print(f'requests known, two birth rows: {known}')
    print(f'requests missing in the Rust output: {missing_in_rust} (of which Rust errors: {rust_errors})')
    print(f'requests whose Rust line lacks this stage: {not_in_rust_line}')
    print(f'requests missing in the toolchain output: {missing_in_ts}')
    if compared == 0:
        print('NOTHING WAS COMPARED: no request is in both files, so this is not a pass')
    print(f'fields compared: {n_ident + n_diff + known_fields + allowed_fields}')
    print(f'fields identical: {n_ident}')
    if stage == KNOWN_STAGE:
        print(f'fields known, two birth rows: {known_fields}')
    for fault in faults:
        print(f'allowed {fault}: requests {fault_requests[fault]}, fields {fault_fields[fault]}')
        if fault in FINDING_FAULTS:
            print(f'  findings that appear or go: {finding_requests[fault]} requests')
    print(f'fields different: {n_diff}')
    for path, n in different_fields.most_common():
        types = ', '.join(f'{t} x{c}' for t, c in kinds[path].most_common())
        print(f'  differs {n} of {n + identical_fields[path]}  {path}  [{types}]')
    verdicts_clean = print_verdicts(pairs, differing_names, failures, fixed) if verdicts else True
    return (
        compared > 0
        and verdicts_clean
        and (verdicts or identical + known + allowed_requests == compared)
        and not missing_in_rust
        and not not_in_rust_line
        and not missing_in_ts
    )


def main():
    args = sys.argv[1:]
    allowed = []
    if len(args) == 3 and args[1] == '--allowed':
        allowed, why = load_allowed(args[2])
        if allowed is None:
            print(why, file=sys.stderr)
            return 2
        args = args[:1]
    if len(args) != 1:
        print('usage: compare.py <dir> [--allowed <file>]', file=sys.stderr)
        return 2
    d = args[0]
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
        clean = compare_stage(stage, ts, rs, births, allowed, codes, regs=regs) and clean
    if twin_run:
        clean = not alone_unreadable and not alone_errors and clean
        # Layer 2: nothing is allowed and no case is known.
        note = "the check alone, on the tool's own inputs (rs-check.ndjson)"
        clean = compare_stage('check', ts, alone, births, [], set(), rs_stage='check_alone', note=note) and clean
        # Layer 3: differences are reported; a missing request still fails.
        clean = compare_stage('check', ts, rs, births, [], set(), note='the whole plugin (rs.ndjson)', verdicts=True) and clean
    print('result: ' + ('pass' if clean else 'FAIL'))
    return 0 if clean else 1


if __name__ == '__main__':
    sys.exit(main())
