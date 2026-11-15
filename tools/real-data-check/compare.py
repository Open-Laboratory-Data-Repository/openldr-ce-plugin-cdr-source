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
with every [n] written []. A request whose differing paths in that stage are all listed counts as
allowed. Without the argument nothing is allowed. A file that is not such a list exits with 2.
"""
import collections
import json
import re
import sys

STAGES = ['request', 'observations', 'audit', 'payload', 'fhir']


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


def load_allowed(path):
    """The allowed-differences list, or None when the file is not a list of { fault, stage, paths }."""
    try:
        with open(path, encoding='utf-8') as f:
            entries = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(entries, list):
        return None
    for e in entries:
        if not (
            isinstance(e, dict)
            and isinstance(e.get('fault'), str)
            and isinstance(e.get('stage'), str)
            and isinstance(e.get('paths'), list)
            and all(isinstance(p, str) for p in e['paths'])
        ):
            return None
    return entries


def stages_of(line):
    s = line.get('stages')
    return s if isinstance(s, dict) else {}


def compare_stage(stage, ts, rs, births, allowed):
    """Prints one stage's block. Returns True when the stage is clean."""
    print(f'== stage {stage} ==')
    if not any(stage in stages_of(line) for line in rs.values()):
        print(f'{stage}: not produced by the Rust side')
        return False

    identical_fields = collections.Counter()
    different_fields = collections.Counter()
    kinds = collections.defaultdict(collections.Counter)
    compared = identical = known = known_fields = allowed_requests = allowed_fields = 0
    here = [e for e in allowed if e['stage'] == stage]
    matched = {i: [0, 0] for i in range(len(here))}
    missing_in_rust = rust_errors = not_in_rust_line = missing_in_ts = 0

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
        if stage not in stages_of(other):
            # The Rust line has other stages but not this one: the request differs.
            not_in_rust_line += 1
            continue
        compared += 1
        a = flatten(stages_of(line)[stage], '', {})
        b = flatten(stages_of(other)[stage], '', {})
        differing = [p for p in set(a) | set(b) if not (p in a and p in b and same(a[p], b[p]))]
        if stage == KNOWN_STAGE and differing == [KNOWN_PATH] and births.get(key, 0) >= 2:
            known += 1
            known_fields += 1
            identical_fields.update(generic(p) for p in set(a) | set(b) if p != KNOWN_PATH)
            continue
        listed = set()
        for e in here:
            listed.update(e['paths'])
        if differing and all(generic(p) in listed for p in differing):
            allowed_requests += 1
            allowed_fields += len(differing)
            for i, e in enumerate(here):
                hits = [p for p in differing if generic(p) in e['paths']]
                if hits:
                    matched[i][0] += 1
                    matched[i][1] += len(hits)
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

    missing_in_ts += sum(1 for k, line in rs.items() if k not in ts and stage in stages_of(line))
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
    for i, e in enumerate(here):
        if matched[i][0]:
            print(f"allowed {e['fault']}: requests {matched[i][0]}, fields {matched[i][1]}")
    print(f'fields different: {n_diff}')
    for path, n in different_fields.most_common():
        types = ', '.join(f'{t} x{c}' for t, c in kinds[path].most_common())
        print(f'  differs {n} of {n + identical_fields[path]}  {path}  [{types}]')
    return (
        compared > 0
        and identical + known + allowed_requests == compared
        and not missing_in_rust
        and not not_in_rust_line
        and not missing_in_ts
    )


def main():
    args = sys.argv[1:]
    allowed = []
    if len(args) == 3 and args[1] == '--allowed':
        allowed = load_allowed(args[2])
        if allowed is None:
            print('the --allowed file is not a list of { fault, stage, paths }', file=sys.stderr)
            return 2
        args = args[:1]
    if len(args) != 1:
        print('usage: compare.py <dir> [--allowed <file>]', file=sys.stderr)
        return 2
    d = args[0]
    ts, ts_unreadable, _ = load(d + '/ts.ndjson')
    rs, rs_unreadable, rs_errors = load(d + '/rs.ndjson')
    births = birth_counts(d + '/raw.ndjson')

    print(f'requests in the toolchain output: {len(ts)}')
    print(f'requests in the Rust output: {len(rs)}')
    print(f'rs.ndjson error or bad-line entries: {rs_errors}')
    print(f'lines that could not be read: ts.ndjson {ts_unreadable}, rs.ndjson {rs_unreadable}')
    failed = toolchain_failed(d + '/run.json')
    if failed is None:
        print('run.json has no failed count: the toolchain may have failed on requests that are in neither file')
    else:
        print(f'failed in the toolchain: {failed}')
    clean = not ts_unreadable and not rs_unreadable and not rs_errors and failed == 0
    for stage in STAGES:
        clean = compare_stage(stage, ts, rs, births, allowed) and clean
    print('result: ' + ('pass' if clean else 'FAIL'))
    return 0 if clean else 1


if __name__ == '__main__':
    sys.exit(main())
