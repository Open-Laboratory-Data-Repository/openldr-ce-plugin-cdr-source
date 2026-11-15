#!/usr/bin/env python3
"""Compares the toolchain's requests with the Rust decode, field by field.

    python3 compare.py <dir>

Reads <dir>/ts.ndjson and <dir>/rs.ndjson, joined by key. Prints counts, field paths and value
types. Never a value and never a key. Exit code 0 when every request is identical or a known
case, 1 otherwise.
"""
import collections
import json
import re
import sys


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


# Known case. The toolchain reads the two birth rows of a request in no fixed order, so its own
# answer for `.DobAge` changes between runs. A request whose only difference is this field, and
# which has two or more rows in `births`, is counted apart. Any other field, or a request with
# fewer birth rows, still counts as a difference.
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


def main():
    if len(sys.argv) != 2:
        print('usage: compare.py <dir>', file=sys.stderr)
        return 2
    d = sys.argv[1]
    ts, ts_unreadable, _ = load(d + '/ts.ndjson')
    rs, rs_unreadable, rs_errors = load(d + '/rs.ndjson')
    births = birth_counts(d + '/raw.ndjson')

    identical_fields = collections.Counter()
    different_fields = collections.Counter()
    kinds = collections.defaultdict(collections.Counter)
    compared = identical = known = known_fields = 0
    missing_in_rust = rust_errors = 0

    for key, line in ts.items():
        other = rs.get(key)
        if other is None or 'request' not in other:
            missing_in_rust += 1
            if other is not None:
                rust_errors += 1
            continue
        compared += 1
        a = flatten(line.get('request'), '', {})
        b = flatten(other['request'], '', {})
        differing = [p for p in set(a) | set(b) if not (p in a and p in b and same(a[p], b[p]))]
        if differing == [KNOWN_PATH] and births.get(key, 0) >= 2:
            known += 1
            known_fields += 1
            identical_fields.update(generic(p) for p in set(a) | set(b) if p != KNOWN_PATH)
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

    missing_in_ts = sum(1 for k in rs if k not in ts)
    n_ident = sum(identical_fields.values())
    n_diff = sum(different_fields.values())
    print(f'requests compared: {compared}')
    print(f'requests identical: {identical}')
    print(f'requests known, two birth rows: {known}')
    print(f'requests missing in the Rust output: {missing_in_rust} (of which Rust errors: {rust_errors})')
    print(f'requests missing in the toolchain output: {missing_in_ts}')
    print(f'rs.ndjson error or bad-line entries: {rs_errors}')
    print(f'lines that could not be read: ts.ndjson {ts_unreadable}, rs.ndjson {rs_unreadable}')
    if compared == 0:
        print('NOTHING WAS COMPARED: no request is in both files, so this is not a pass')
    print(f'fields compared: {n_ident + n_diff + known_fields}')
    print(f'fields identical: {n_ident}')
    print(f'fields known, two birth rows: {known_fields}')
    print(f'fields different: {n_diff}')
    for path, n in different_fields.most_common():
        types = ', '.join(f'{t} x{c}' for t, c in kinds[path].most_common())
        print(f'  differs {n} of {n + identical_fields[path]}  {path}  [{types}]')
    clean = (
        compared > 0
        and identical + known == compared
        and not missing_in_rust
        and not missing_in_ts
        and not ts_unreadable
        and not rs_unreadable
        and not rs_errors
    )
    return 0 if clean else 1


if __name__ == '__main__':
    sys.exit(main())
