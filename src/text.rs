//! Bytes to text the way JavaScript does it.

pub type Chars = Vec<char>;

/// Decodes base64. Characters outside the alphabet, including `=`, are skipped.
pub fn base64_decode(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}

/// One character per byte, U+0000 to U+00FF. Lossless, unlike windows-1252.
pub fn latin1(bytes: &[u8]) -> Chars {
    bytes.iter().map(|&b| b as char).collect()
}

/// NUL becomes a space.
pub fn fix_bytes(s: &[char]) -> Chars {
    s.iter().map(|&c| if c == '\0' { ' ' } else { c }).collect()
}

/// JavaScript `String.prototype.substring`: bounds clamp to the length and swap when reversed.
pub fn substring(s: &[char], start: usize, end: usize) -> &[char] {
    let n = s.len();
    let (mut a, mut b) = (start.min(n), end.min(n));
    if a > b {
        std::mem::swap(&mut a, &mut b);
    }
    &s[a..b]
}

fn is_js_whitespace(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// JavaScript `String.prototype.trim`. It does not strip U+0085.
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// A text field: substring, controls (U+0000 to U+001F) and DEL to space, then trim.
pub fn fix_text(data: &[char], start: usize, end: usize) -> String {
    let v: String = substring(data, start, end)
        .iter()
        .map(|&c| if (c as u32) <= 0x1f || (c as u32) == 0x7f { ' ' } else { c })
        .collect();
    js_trim(&v).to_string()
}

/// True when `js_trim` leaves nothing.
pub fn is_empty(s: &str) -> bool {
    js_trim(s).is_empty()
}

/// True when the text has at least one part and every part is shaped like an ICD-10 code: one
/// ASCII letter of either case, two digits, then nothing or a point and one or two digits. Parts
/// are split on commas, semicolons, slashes and spaces.
pub fn is_icd10_shaped(text: &str) -> bool {
    fn code(p: &[u8]) -> bool {
        match p {
            [l, a, b, rest @ ..] if l.is_ascii_alphabetic() && a.is_ascii_digit() && b.is_ascii_digit() => match rest {
                [] => true,
                [b'.', d @ ..] => (1..=2).contains(&d.len()) && d.iter().all(u8::is_ascii_digit),
                _ => false,
            },
            _ => false,
        }
    }
    let mut parts = text.split([',', ';', '/', ' ']).filter(|p| !p.is_empty()).peekable();
    parts.peek().is_some() && parts.all(|p| code(p.as_bytes()))
}

/// The text with its format marks set aside, and the marks, in the order they stand. A format
/// mark is a caret and one of the capitals `B`, `S` and `I` (`^B`, `^S`, `^I`). The text is read
/// once from the left, so a caret is part of at most one mark. Any other caret is text.
pub fn format_marks(text: &str) -> (String, Vec<&'static str>) {
    let mut kept = String::with_capacity(text.len());
    let mut marks = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        let mark = match (c, chars.peek()) {
            ('^', Some('B')) => Some("^B"),
            ('^', Some('S')) => Some("^S"),
            ('^', Some('I')) => Some("^I"),
            _ => None,
        };
        match mark {
            Some(m) => {
                chars.next();
                marks.push(m);
            }
            None => kept.push(c),
        }
    }
    (kept, marks)
}

// ---- FHIR primitives ----
//
// Copied from openldr_ce `wasm/openldr-v1-import/src/text.rs` (`text` :32, `fhir_id` :126,
// `is_tz_offset` :151, `fhir_datetime` :191, `parse_range` :309), which ports cdr-toolchain
// `packages/ce-fhir/src/fhir-primitives.ts` and the range pattern at `fhir-transform.ts:450`.

/// `fhirText` at `fhir-primitives.ts:99-103`: trimmed text, with an empty string as None.
pub fn fhir_text(raw: Option<&str>) -> Option<String> {
    let t = js_trim(raw?);
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

/// `fhirId` at `fhir-primitives.ts:6-15`, CE's id rule `[A-Za-z0-9.-]{1,64}`. Other characters
/// become hyphens, runs collapse, the result is cut to 64 and then stripped of leading and
/// trailing hyphens.
pub fn fhir_id(raw: &str) -> Option<String> {
    let mut out = String::new();
    let mut last_hyphen = false;
    for c in js_trim(raw).chars() {
        let c = if c.is_ascii_alphanumeric() || c == '.' { c } else { '-' };
        if c == '-' {
            if last_hyphen {
                continue;
            }
            last_hyphen = true;
        } else {
            last_hyphen = false;
        }
        out.push(c);
    }
    out.truncate(64);
    let cleaned = out.trim_matches('-');
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

/// `TZ_RE` at `fhir-primitives.ts:18`: "Z", "+HH:MM" or "-HH:MM".
pub fn is_tz_offset(tz: &str) -> bool {
    if tz == "Z" {
        return true;
    }
    let b = tz.as_bytes();
    b.len() == 6
        && (b[0] == b'+' || b[0] == b'-')
        && b[1].is_ascii_digit()
        && b[2].is_ascii_digit()
        && b[3] == b':'
        && b[4].is_ascii_digit()
        && b[5].is_ascii_digit()
}

fn all_digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}

fn digits(s: &str, n: usize) -> Option<u32> {
    if s.len() == n && all_digits(s) {
        s.parse().ok()
    } else {
        None
    }
}

fn days_in_month(y: u32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        _ => {
            if (y.is_multiple_of(4) && !y.is_multiple_of(100)) || y.is_multiple_of(400) {
                29
            } else {
                28
            }
        }
    }
}

/// `isRealDate` at `fhir-primitives.ts:30-39`. Its `Date.UTC` round trip refuses a day past the
/// end of its month, with the Gregorian leap rule; that is what `days_in_month` checks.
fn is_real_date(y: u32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> bool {
    y >= 1000 && (1..=12).contains(&mo) && d >= 1 && d <= days_in_month(y, mo) && h <= 23 && mi <= 59 && s <= 59
}

/// True for an optional ".digits" fraction (or nothing).
fn is_fraction(s: &str) -> bool {
    s.is_empty() || (s.starts_with('.') && all_digits(&s[1..]))
}

/// `fhirDateTime` at `fhir-primitives.ts:54-96`, without its throw: the caller has already checked
/// `tz` with `is_tz_offset`. A real date stays a date. A real local date and time gets the
/// offset, with a space turned into `T`. An already zoned value passes through unchecked.
/// Anything else is None.
pub fn fhir_datetime(raw: Option<&str>, tz: &str) -> Option<String> {
    let s = js_trim(raw?);
    if s.is_empty() || !s.is_ascii() {
        return None;
    }

    // Date only: YYYY, YYYY-MM or YYYY-MM-DD.
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() <= 3 && digits(parts[0], 4).is_some() && parts[1..].iter().all(|p| digits(p, 2).is_some()) {
        let y = digits(parts[0], 4)?;
        let mo = parts.get(1).and_then(|p| digits(p, 2)).unwrap_or(1);
        let d = parts.get(2).and_then(|p| digits(p, 2)).unwrap_or(1);
        return if is_real_date(y, mo, d, 0, 0, 0) { Some(s.to_string()) } else { None };
    }

    if s.len() < 19 {
        return None;
    }
    let (head, tail) = s.split_at(19);
    let sep = &head[10..11];
    let y = digits(&head[0..4], 4);
    let mo = digits(&head[5..7], 2);
    let d = digits(&head[8..10], 2);
    let h = digits(&head[11..13], 2);
    let mi = digits(&head[14..16], 2);
    let sec = digits(&head[17..19], 2);
    let shape = &head[4..5] == "-" && &head[7..8] == "-" && &head[13..14] == ":" && &head[16..17] == ":";
    let (Some(y), Some(mo), Some(d), Some(h), Some(mi), Some(sec), true) = (y, mo, d, h, mi, sec, shape) else {
        return None;
    };

    // Already zoned: left alone, as ce-fhir does.
    if sep == "T" {
        if let Some(i) = tail.find(['Z', '+', '-']) {
            if is_fraction(&tail[..i]) && is_tz_offset(&tail[i..]) {
                return Some(s.to_string());
            }
        }
    }

    // Local wall clock: stamp it with the offset, if it is a real instant.
    if (sep == "T" || sep == " ") && is_fraction(tail) {
        if !is_real_date(y, mo, d, h, mi, sec) {
            return None;
        }
        return Some(format!("{}{}", s.replacen(' ', "T", 1), tz));
    }
    None
}

/// Scan `-?digits(.digits)?` from the start of `s`. Returns the byte length, or None.
fn scan_plain(s: &str) -> Option<usize> {
    let b = s.as_bytes();
    let mut i = 0;
    if b.first() == Some(&b'-') {
        i += 1;
    }
    let start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i == start {
        return None;
    }
    if i + 1 < b.len() && b[i] == b'.' && b[i + 1].is_ascii_digit() {
        i += 1;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
    }
    Some(i)
}

/// `/^\s*(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)\s*$/` at `fhir-transform.ts:450`: "4.0-11.0"
/// as (4, 11).
pub fn parse_range(s: &str) -> Option<(f64, f64)> {
    let s = js_trim(s);
    let n1 = scan_plain(s)?;
    let low: f64 = s[..n1].parse().ok()?;
    let rest = s[n1..].trim_start_matches(is_js_whitespace);
    let rest = rest.strip_prefix('-')?.trim_start_matches(is_js_whitespace);
    let n2 = scan_plain(rest)?;
    if n2 != rest.len() {
        return None;
    }
    Some((low, rest.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_marks_are_exactly_a_caret_and_b_s_or_i() {
        assert_eq!(format_marks("Smear ^Bnegative^S for cells"), ("Smear negative for cells".to_string(), vec!["^B", "^S"]));
        assert_eq!(format_marks("^I^B^S"), (String::new(), vec!["^I", "^B", "^S"]));
        // A caret alone, a caret before another letter, a lower-case letter: text.
        for t in ["2^3", "Grade ^X two", "^b^s^i", "^", "end^", "^ B"] {
            assert_eq!(format_marks(t), (t.to_string(), vec![]), "{t:?}");
        }
        // One pass from the left: a caret before a mark is text, and what the pass leaves is not
        // read again.
        assert_eq!(format_marks("^^B"), ("^".to_string(), vec!["^B"]));
        assert_eq!(format_marks("^^BS"), ("^S".to_string(), vec!["^B"]));
        assert_eq!(format_marks("a^\u{e9}^Bb"), ("a^\u{e9}b".to_string(), vec!["^B"]));
    }
    #[test] fn trim_strips_what_javascript_strips() { assert_eq!(js_trim("\u{a0}\t a\u{85} \u{feff}"), "a\u{85}"); }
    #[test] fn substring_clamps_and_swaps() { let s: Chars = "abcdef".chars().collect(); assert_eq!(substring(&s, 4, 2), &['c', 'd']); assert_eq!(substring(&s, 4, 99), &['e', 'f']); assert_eq!(substring(&s, 9, 12), &[] as &[char]); }
    #[test] fn fix_text_turns_controls_into_spaces_then_trims() { let s = latin1(b"\x01AB\x00C\x7f "); assert_eq!(fix_text(&s, 0, 7), "AB C"); }
    #[test] fn latin1_keeps_every_byte() { let s = latin1(&[0x90, 0xff, 0x00]); assert_eq!(s, vec!['\u{90}', '\u{ff}', '\0']); }
    #[test] fn base64_round_trip() { assert_eq!(base64_decode("AAEC/w=="), vec![0, 1, 2, 255]); }
    #[test] fn substring_and_fix_text_on_empty_input() {
        let e: Chars = Vec::new();
        assert_eq!(substring(&e, 0, 5), &[] as &[char]);
        assert_eq!(substring(&e, 3, 0), &[] as &[char]);
        assert_eq!(fix_text(&e, 0, 5), "");
        assert_eq!(fix_text(&e, usize::MAX, 0), "");
    }
    #[test] fn fix_bytes_turns_nul_into_space() { assert_eq!(fix_bytes(&latin1(&[0, 65, 0])), vec![' ', 'A', ' ']); }
    #[test]
    fn is_icd10_shaped_takes_only_texts_whose_every_part_is_a_code() {
        for t in ["A09", "a09", "B20.1", "B20.12", "A09;B20"] {
            assert!(is_icd10_shaped(t), "{t:?} is code-shaped");
        }
        for t in ["", "A9", "A091", "B20.", "B20.123", "AB1", "A09 fever", "09A"] {
            assert!(!is_icd10_shaped(t), "{t:?} is not code-shaped");
        }
        // Every separator, and empty parts between them; a tab is not a separator.
        assert!(is_icd10_shaped("A09, B20.1"));
        assert!(is_icd10_shaped("A09/B20 C99.9;"));
        assert!(!is_icd10_shaped("A09\tB20"));
        assert!(!is_icd10_shaped(" , ;/"));
    }
    #[test] fn is_empty_follows_js_trim() { assert!(is_empty("")); assert!(is_empty(" \t\u{a0}\u{feff}")); assert!(!is_empty("\u{85}")); assert!(!is_empty(" a ")); }
    // The next four are copied from openldr_ce `wasm/openldr-v1-import/src/text.rs`, with the
    // calendar and range checks added.
    #[test]
    fn fhir_text_trims_and_drops_empty() {
        assert_eq!(fhir_text(Some("  a b \u{feff}")), Some("a b".to_string()));
        assert_eq!(fhir_text(Some("   ")), None);
        assert_eq!(fhir_text(None), None);
    }

    #[test]
    fn fhir_id_cleans_and_cuts() {
        assert_eq!(fhir_id("MZ/2024_000 12"), Some("MZ-2024-000-12".to_string()));
        assert_eq!(fhir_id("___"), None);
        assert_eq!(fhir_id(&format!("{}-x", "A".repeat(64))), Some("A".repeat(64)));
        assert_eq!(fhir_id(&format!("{}-spec", "A".repeat(63))), Some("A".repeat(63)));
        // An astral character is two UTF-16 units in JavaScript; both become one hyphen there too.
        assert_eq!(fhir_id("a\u{1f600}b"), Some("a-b".to_string()));
    }

    #[test]
    fn datetime_gets_the_offset_and_refuses_what_is_not_a_date() {
        assert_eq!(fhir_datetime(Some("2024-03-05T14:30:07"), "+02:00"), Some("2024-03-05T14:30:07+02:00".to_string()));
        assert_eq!(fhir_datetime(Some("2024-03-05 14:30:07.120"), "Z"), Some("2024-03-05T14:30:07.120Z".to_string()));
        assert_eq!(fhir_datetime(Some("1990-01-15"), "+02:00"), Some("1990-01-15".to_string()));
        assert_eq!(fhir_datetime(Some("2024-03-05T14:30:07-05:00"), "+02:00"), Some("2024-03-05T14:30:07-05:00".to_string()));
        assert_eq!(fhir_datetime(Some("2023-02-29"), "+02:00"), None);
        assert_eq!(fhir_datetime(Some("2024-13-45T99:99:99"), "+02:00"), None);
        assert_eq!(fhir_datetime(Some("07/20/2024"), "+02:00"), None);
        assert_eq!(fhir_datetime(Some("0024-01-01"), "+02:00"), None);
        assert_eq!(fhir_datetime(None, "+02:00"), None);
        // The calendar check of `isRealDate`: leap years by the Gregorian rule, month ends.
        assert_eq!(fhir_datetime(Some("2024-02-29"), "Z"), Some("2024-02-29".to_string()));
        assert_eq!(fhir_datetime(Some("1900-02-29"), "Z"), None);
        assert_eq!(fhir_datetime(Some("2000-02-29T23:59:59"), "Z"), Some("2000-02-29T23:59:59Z".to_string()));
        assert_eq!(fhir_datetime(Some("2024-04-31T00:00:00"), "Z"), None);
        assert_eq!(fhir_datetime(Some("2024-01-01T24:00:00"), "Z"), None);
        assert_eq!(fhir_datetime(Some("2024"), "Z"), Some("2024".to_string()));
        assert_eq!(fhir_datetime(Some("2024-13"), "Z"), None);
        assert_eq!(fhir_datetime(Some("2024-"), "Z"), None);
        // A zoned value is not checked against the calendar, as the TypeScript does not check it.
        assert_eq!(fhir_datetime(Some("2024-02-30T10:00:00Z"), "+03:00"), Some("2024-02-30T10:00:00Z".to_string()));
        // A space with a zone, a dot with no digits, or text after the time is nothing.
        assert_eq!(fhir_datetime(Some("2024-03-05 14:30:07Z"), "Z"), None);
        assert_eq!(fhir_datetime(Some("2024-03-05T14:30:07."), "Z"), None);
        assert_eq!(fhir_datetime(Some("2024-03-05T14:30:07x"), "Z"), None);
    }

    #[test]
    fn tz_offsets() {
        for good in ["Z", "+02:00", "-05:30", "+99:99"] {
            assert!(is_tz_offset(good), "{good}");
        }
        for bad in ["", "z", "+2:00", "02:00", "+0200", "UTC", " +03:00"] {
            assert!(!is_tz_offset(bad), "{bad}");
        }
    }

    #[test]
    fn ranges() {
        assert_eq!(parse_range("4.0-11.0"), Some((4.0, 11.0)));
        assert_eq!(parse_range(" -1.5 - 2 "), Some((-1.5, 2.0)));
        assert_eq!(parse_range("0 - 1 made up"), None);
        assert_eq!(parse_range("10-20-30"), None);
        assert_eq!(parse_range("1.-2"), None);
        assert_eq!(parse_range("see note"), None);
    }

    #[test] fn base64_ignores_padding_and_unknown_characters() { assert_eq!(base64_decode(""), Vec::<u8>::new()); assert_eq!(base64_decode("QQ=="), vec![b'A']); assert_eq!(base64_decode("QU\nJD"), b"ABC".to_vec()); }
}
