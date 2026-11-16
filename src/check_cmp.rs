//! The check's comparators: each decides whether one value from the source and one from OpenLDR v1
//! are a match, a mismatch, only in the source, or only in v1.
//!
//! Ported from cdr-toolchain `apps/cli/src/compare/comparators.ts`. The TypeScript is the
//! reference, loose rules included. The toolchain runs with `TZ=UTC` and nothing here reads a
//! zone, a clock or a locale.
//!
//! A reason text is kept word for word, source name and all, because the fixtures compare it.
//! `output_reason` gives the text that leaves the plugin.

use crate::dates::{civil_of, date_parse};
use crate::observations::js_string;
use crate::text::{format_marks, js_trim};

/// The four answers. `comparators.ts:1` names them `match`, `mismatch`, `only_disa`, `only_v1`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Match,
    Mismatch,
    OnlySource,
    OnlyV1,
}

impl Status {
    /// The toolchain's text, which the fixtures hold.
    pub fn toolchain(self) -> &'static str {
        match self {
            Status::Match => "match",
            Status::Mismatch => "mismatch",
            Status::OnlySource => "only_disa",
            Status::OnlyV1 => "only_v1",
        }
    }

    /// The text that leaves the plugin: the source's name is `source`.
    pub fn output(self) -> &'static str {
        match self {
            Status::OnlySource => "only_source",
            other => other.toolchain(),
        }
    }
}

/// A comparator's answer. `reason` is the toolchain's text, source name included.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub status: Status,
    pub reason: Option<String>,
}

impl Outcome {
    fn bare(status: Status) -> Outcome {
        Outcome { status, reason: None }
    }

    fn with(status: Status, reason: &str) -> Outcome {
        Outcome { status, reason: Some(reason.to_string()) }
    }
}

/// A compared value. A datetime is `Text`: a v1 one arrives as `YYYY-MM-DDTHH:MM:SS.mmm` with no
/// zone, which stands for the `Date` whose UTC fields hold the wall clock.
#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Null,
    Text(String),
    Number(f64),
}

/// The text of a reason as it leaves the plugin: the source system's name is `source`.
/// The two texts that name it are at `comparators.ts:164` and `:169`.
pub fn output_reason(reason: &str) -> String {
    reason.replace("DISA", "source")
}

/// `isEmpty` at `comparators.ts:8-12`: null, or text that is only whitespace. A number never is.
pub fn is_empty(c: &Cell) -> bool {
    match c {
        Cell::Null => true,
        Cell::Text(s) => js_trim(s).is_empty(),
        Cell::Number(_) => false,
    }
}

/// `String(x)`.
fn js_text(c: &Cell) -> String {
    match c {
        Cell::Null => "null".to_string(),
        Cell::Text(s) => s.clone(),
        Cell::Number(n) => js_string(*n),
    }
}

/// `String(x).trim().toLowerCase()`. Rust's `to_lowercase` is the same full Unicode mapping, the
/// final sigma included. It follows a newer Unicode table than Node 24.1 for 28 code points (see
/// the Task 3 report); no source or v1 text holds one.
fn fold(c: &Cell) -> String {
    js_trim(&js_text(c)).to_lowercase()
}

/// `asymmetric` at `comparators.ts:14-21`.
fn asymmetric(source: &Cell, v1: &Cell) -> Option<Outcome> {
    match (is_empty(source), is_empty(v1)) {
        (true, true) => Some(Outcome::bare(Status::Match)),
        (true, false) => Some(Outcome::bare(Status::OnlyV1)),
        (false, true) => Some(Outcome::bare(Status::OnlySource)),
        (false, false) => None,
    }
}

/// `stringCi` at `comparators.ts:23-29`.
pub fn string_ci(source: &Cell, v1: &Cell) -> Outcome {
    if let Some(a) = asymmetric(source, v1) {
        return a;
    }
    if fold(source) == fold(v1) {
        Outcome::bare(Status::Match)
    } else {
        Outcome::with(Status::Mismatch, "string differs")
    }
}

/// `stringCiStripV1Prefix` at `comparators.ts:37-47`: like `string_ci`, after a text v1 value
/// loses a leading `prefix` (compared upper-cased, cut by UTF-16 units as `slice` does).
pub fn string_ci_strip_v1_prefix(prefix: &str) -> impl Fn(&Cell, &Cell) -> Outcome {
    let upper = prefix.to_uppercase();
    let units = prefix.encode_utf16().count();
    move |source, v1| {
        let stripped;
        let v1 = match v1 {
            Cell::Text(s) => {
                let trimmed = js_trim(s);
                if trimmed.to_uppercase().starts_with(&upper) {
                    let u: Vec<u16> = trimmed.encode_utf16().collect();
                    // A cut inside a surrogate pair cannot be held in a Rust string; it reads as
                    // U+FFFD, which no source text equals, as the lone surrogate would not.
                    stripped = Cell::Text(String::from_utf16_lossy(u.get(units..).unwrap_or(&[])));
                    &stripped
                } else {
                    v1
                }
            }
            _ => v1,
        };
        string_ci(source, v1)
    }
}

/// The text with the format marks `^B`, `^S` and `^I` set aside (`format_marks` in `src/text.rs`),
/// for the check's string comparison of a text result line only. Not the tool's: catalogue A21.
/// Nothing that stores or prints a result calls it. The stored text keeps its marks.
pub fn without_format_marks(text: &str) -> String {
    format_marks(text).0
}

/// Not the tool's (catalogue A25). The two texts of a loose comparison with v1's yen sign
/// (U+00A5) read as a backslash (U+005C), and on both sides each run of two or more spaces (U+0020)
/// read as one space. Only v1's yen sign is read so; the source's stays as it is. For the check's
/// second try only: nothing that stores or prints a value calls it.
pub fn yen_and_spaces_aside(source: &str, v1: &str) -> (String, String) {
    (spaces_as_one(source), spaces_as_one(&v1.replace('\u{a5}', "\\")))
}

/// The text with each run of two or more U+0020 written as one. No other space is touched.
fn spaces_as_one(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c != ' ' || !out.ends_with(' ') {
            out.push(c);
        }
    }
    out
}

/// Not the tool's (catalogue A25). The second try of a loose text comparison that did not match as
/// stored: `string_ci_loose` on the texts `yen_and_spaces_aside` gives (a number or null is left
/// as it is). The match, with a reason that says so, or none, and then the first answer stands.
pub fn loose_yen_and_spaces(source: &Cell, v1: &Cell) -> Option<Outcome> {
    let (source, v1) = match (source, v1) {
        (Cell::Text(s), Cell::Text(v)) => {
            let (s, v) = yen_and_spaces_aside(s, v);
            (Cell::Text(s), Cell::Text(v))
        }
        (Cell::Text(s), other) => (Cell::Text(yen_and_spaces_aside(s, "").0), other.clone()),
        (other, Cell::Text(v)) => (other.clone(), Cell::Text(yen_and_spaces_aside("", v).1)),
        (s, v) => (s.clone(), v.clone()),
    };
    let r = string_ci_loose(&source, &v1);
    (r.status == Status::Match).then(|| {
        let how = r.reason.as_deref().unwrap_or("equal");
        Outcome::with(Status::Match, &format!("{how} once a yen sign or a run of spaces is set aside"))
    })
}

/// `stringCiLoose` at `comparators.ts:123-130`: equal, or one inside the other.
pub fn string_ci_loose(source: &Cell, v1: &Cell) -> Outcome {
    if let Some(a) = asymmetric(source, v1) {
        return a;
    }
    let (s, v) = (fold(source), fold(v1));
    if s == v {
        Outcome::bare(Status::Match)
    } else if s.contains(&v) || v.contains(&s) {
        Outcome::with(Status::Match, "substring match")
    } else {
        Outcome::with(Status::Mismatch, "string differs (no substring overlap)")
    }
}

/// The shape of `ward`, `facility_name` and `icd10`: a source value with an empty v1 value is
/// forgiven with a reason, and both set goes to `both`.
fn forgive_dropped(source: &Cell, v1: &Cell, reason: &str, both: fn(&Cell, &Cell) -> Outcome) -> Outcome {
    match (is_empty(source), is_empty(v1)) {
        (true, true) => Outcome::bare(Status::Match),
        (true, false) => Outcome::bare(Status::OnlyV1),
        (false, true) => Outcome::with(Status::Match, reason),
        (false, false) => both(source, v1),
    }
}

/// `wardComparator` at `comparators.ts:62-75`.
pub fn ward(source: &Cell, v1: &Cell) -> Outcome {
    forgive_dropped(source, v1, "v1 dropped ward (no separator in LIMSPointOfCareDesc)", string_ci_loose)
}

/// `facilityNameComparator` at `comparators.ts:85-103`.
pub fn facility_name(source: &Cell, v1: &Cell) -> Outcome {
    forgive_dropped(source, v1, "v1 dropped facility name (LIMSPointOfCareDesc null/empty)", string_ci_loose)
}

/// `icd10Comparator` at `comparators.ts:111-122`.
pub fn icd10(source: &Cell, v1: &Cell) -> Outcome {
    forgive_dropped(source, v1, "v1 dropped ICD10 code", string_ci)
}

/// `datetime` at `comparators.ts:132-176`: the wall clock to the minute, with a midnight on either
/// side forgiven when the day is the same.
pub fn datetime(source: &Cell, v1: &Cell) -> Outcome {
    if let Some(a) = asymmetric(source, v1) {
        return a;
    }
    let (Some(d), Some(v)) = (to_wall_clock(source), to_wall_clock(v1)) else {
        return Outcome::with(Status::Mismatch, "unparseable date on one or both sides");
    };
    if d == v {
        return Outcome::bare(Status::Match);
    }
    let same_date = d.0 == v.0 && d.1 == v.1 && d.2 == v.2;
    let v1_midnight = is_midnight(v);
    let source_midnight = is_midnight(d);
    if same_date && (v1_midnight || source_midnight) {
        return Outcome::with(
            Status::Match,
            if v1_midnight { "same date; v1 stored as date-only (midnight)" } else { "same date; DISA stored as date-only (midnight)" },
        );
    }
    Outcome::with(Status::Mismatch, &format!("wall clock differs: DISA={} v1={}", fmt_wall_clock(d), fmt_wall_clock(v)))
}

pub type WallClock = (i64, u32, u32, u32, u32);

/// A wall clock at midnight, to the minute: v1 stores a date with no time this way.
pub fn is_midnight(w: WallClock) -> bool {
    w.3 == 0 && w.4 == 0
}

/// `fmtWc` at `comparators.ts:244-246`. The year is not padded. The month is printed as it is
/// held, 1 to 12 for a real date.
fn fmt_wall_clock(w: WallClock) -> String {
    format!("{}-{:02}-{:02} {:02}:{:02}", w.0, w.1, w.2, w.3, w.4)
}

fn digit(b: &[u8], i: usize) -> Option<u32> {
    b.get(i).filter(|c| c.is_ascii_digit()).map(|c| u32::from(c - b'0'))
}

/// Two ASCII digits at `i`, as JavaScript's `\d{2}`.
fn two(b: &[u8], i: usize) -> Option<u32> {
    Some(digit(b, i)? * 10 + digit(b, i + 1)?)
}

fn four(b: &[u8], i: usize) -> Option<i64> {
    Some(i64::from(two(b, i)? * 100 + two(b, i + 2)?))
}

/// `toWallClock` at `comparators.ts:195-242`, for the text a cell holds: year, month, day, hour,
/// minute. The month is 1 to 12 for a real date (the tool's `getUTCMonth()` plus one, which is
/// what it prints). A text with no range check keeps what it was given. It reads no zone.
///
/// In order: `MM/dd/yyyy HH:mm`, `MM/dd/yyyy`, an ISO text with no zone read as written, and
/// otherwise `Date.parse` at UTC (`dates::date_parse`). A number or null is none.
pub fn to_wall_clock(c: &Cell) -> Option<WallClock> {
    let Cell::Text(s) = c else { return None };
    let b = s.as_bytes();
    // `^(\d{2})/(\d{2})/(\d{4})( (\d{2}):(\d{2}))?$`, lines 207-217.
    if b.get(2) == Some(&b'/') && b.get(5) == Some(&b'/') {
        if let (Some(mm), Some(dd), Some(yyyy)) = (two(b, 0), two(b, 3), four(b, 6)) {
            if b.len() == 10 {
                return Some((yyyy, mm, dd, 0, 0));
            }
            if b.len() == 16 && b[10] == b' ' && b[13] == b':' {
                if let (Some(hh), Some(mi)) = (two(b, 11), two(b, 14)) {
                    return Some((yyyy, mm, dd, hh, mi));
                }
            }
        }
    }
    if let Some(w) = iso_local(b) {
        return Some(w);
    }
    // Every other text names an instant, or none (lines 233-241).
    let c = civil_of(date_parse(s)?);
    Some((c.year, u32::try_from(c.month0 + 1).ok()?, u32::try_from(c.day).ok()?, u32::try_from(c.hour).ok()?, u32::try_from(c.minute).ok()?))
}

/// `^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$`, line 231. A capital
/// `T` or a space only; a zone or an offset does not match and goes to `date_parse`.
fn iso_local(b: &[u8]) -> Option<WallClock> {
    let year = four(b, 0)?;
    if b.get(4) != Some(&b'-') || b.get(7) != Some(&b'-') {
        return None;
    }
    let (month, day) = (two(b, 5)?, two(b, 8)?);
    if b.len() == 10 {
        return Some((year, month, day, 0, 0));
    }
    if !matches!(b[10], b'T' | b' ') || b.get(13) != Some(&b':') {
        return None;
    }
    let (hour, minute) = (two(b, 11)?, two(b, 14)?);
    let mut i = 16;
    if b.get(i) == Some(&b':') {
        two(b, i + 1)?;
        i += 3;
        if b.get(i) == Some(&b'.') {
            let n = b[i + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
            if n == 0 {
                return None;
            }
            i += 1 + n;
        }
    }
    (i == b.len()).then_some((year, month, day, hour, minute))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Cell {
        Cell::Text(s.to_string())
    }

    fn num(n: f64) -> Cell {
        Cell::Number(n)
    }

    #[test]
    fn without_format_marks_removes_only_the_three_marks() {
        assert_eq!(without_format_marks("Smear ^Bnegative^S for cells"), "Smear negative for cells");
        assert_eq!(without_format_marks("^BDiagnosis^I"), "Diagnosis");
        for t in ["Grade ^X two", "2^3", "^b^s^i", "^", ""] {
            assert_eq!(without_format_marks(t), t, "{t:?}");
        }
        assert_eq!(without_format_marks("^^BS"), "^S");
    }

    // ---- yen sign and runs of spaces (`yen-and-spaces`, A25) ----
    //
    // `\` is U+005C and `¥` U+00A5. Each expected pair is worked out by hand: in v1's text each
    // U+00A5 becomes U+005C; on both sides each run of two or more U+0020 becomes one.

    #[test]
    fn yen_and_spaces_aside_reads_only_v1_yen_and_runs_of_spaces() {
        let s = |a: &str, b: &str| (a.to_string(), b.to_string());
        // The eight inputs of the brief's table.
        assert_eq!(yen_and_spaces_aside("1\\2", "1\u{a5}2"), s("1\\2", "1\\2"));
        assert_eq!(yen_and_spaces_aside("Word\\", "Word\u{a5} "), s("Word\\", "Word\\ "));
        assert_eq!(yen_and_spaces_aside("1\u{a5}2", "1\\2"), s("1\u{a5}2", "1\\2"));
        assert_eq!(yen_and_spaces_aside("a   b  c", "a b c"), s("a b c", "a b c"));
        assert_eq!(yen_and_spaces_aside("a b", "a   b"), s("a b", "a b"));
        assert_eq!(yen_and_spaces_aside("a b", "a b"), s("a b", "a b"));
        assert_eq!(yen_and_spaces_aside("a?b", "a\u{ba}b"), s("a?b", "a\u{ba}b"));
        assert_eq!(yen_and_spaces_aside("^B1\\2", "1\u{a5}2"), s("^B1\\2", "1\\2"));
        // A text with neither comes back unchanged.
        for t in ["", " ", "Plain words", " lead and trail ", "\t\ttabs\t", "a\u{a0}\u{a0}b", "1\\2"] {
            assert_eq!(yen_and_spaces_aside(t, t), s(t, t), "{t:?}");
        }
        // A lone yen sign is a text with a yen: only v1's moves.
        assert_eq!(yen_and_spaces_aside("\u{a5}", "\u{a5}"), s("\u{a5}", "\\"));
        // Every yen of v1, and every run, wherever it stands; a tab or a no-break space is no space.
        assert_eq!(yen_and_spaces_aside("  x    y  ", "\u{a5}\u{a5} z  "), s(" x y ", "\\\\ z "));
        assert_eq!(yen_and_spaces_aside("a \t b", "a\u{a0} b"), s("a \t b", "a\u{a0} b"));
    }

    #[test]
    fn loose_yen_and_spaces_matches_only_through_the_yen_sign_or_the_spaces() {
        let equal = Some("equal once a yen sign or a run of spaces is set aside");
        let inside = Some("substring match once a yen sign or a run of spaces is set aside");
        let got = |a: &str, b: &str| loose_yen_and_spaces(&text(a), &text(b)).map(|o| (o.status, o.reason));
        assert_eq!(got("1\\2", "1\u{a5}2"), Some((Status::Match, equal.map(str::to_string))));
        // v1's trailing space is trimmed as the fold trims it.
        assert_eq!(got("Word\\", "Word\u{a5} "), Some((Status::Match, equal.map(str::to_string))));
        assert_eq!(got("a   b  c", "a b c"), Some((Status::Match, equal.map(str::to_string))));
        assert_eq!(got("a b", "a   b"), Some((Status::Match, equal.map(str::to_string))));
        // One inside the other once the runs are one space.
        assert_eq!(got("Big  cells", "Seen: big cells, many"), Some((Status::Match, inside.map(str::to_string))));
        // No other character is read as another, and the source's yen is not a backslash.
        assert_eq!(got("1\u{a5}2", "1\\2"), None);
        assert_eq!(got("a?b", "a\u{ba}b"), None);
        assert_eq!(got("a'b", "a`b"), None);
        // An empty side stays empty: no match comes of it.
        assert_eq!(loose_yen_and_spaces(&Cell::Null, &text("x")), None);
        assert_eq!(loose_yen_and_spaces(&text("   "), &text("\u{a5}")), None);
    }

    type Cmp = fn(&Cell, &Cell) -> Outcome;

    fn expect(f: Cmp, a: &Cell, b: &Cell, status: Status, reason: Option<&str>) {
        let o = f(a, b);
        assert_eq!((o.status, o.reason.as_deref()), (status, reason), "for {a:?} and {b:?}");
    }

    /// The six shapes every comparator answers the same way, up to the one only-in-source row.
    fn empties(f: Cmp, only_source: (Status, Option<&str>)) {
        expect(f, &Cell::Null, &Cell::Null, Status::Match, None);
        expect(f, &text("  "), &Cell::Null, Status::Match, None);
        expect(f, &Cell::Null, &text("  "), Status::Match, None);
        expect(f, &text(""), &text(""), Status::Match, None);
        expect(f, &text("\u{a0}"), &Cell::Null, Status::Match, None);
        expect(f, &Cell::Null, &text("x"), Status::OnlyV1, None);
        expect(f, &text("  x"), &Cell::Null, only_source.0, only_source.1);
        expect(f, &text("x"), &text("  "), only_source.0, only_source.1);
    }

    // ---- the Review Focus tests, as the brief gives them ----

    #[test]
    fn midnight_on_either_side_forgives_the_time() {
        let a = datetime(&text("03/04/2019 07:15"), &text("2019-03-04T00:00:00.000"));
        assert_eq!((a.status, a.reason.as_deref()), (Status::Match, Some("same date; v1 stored as date-only (midnight)")));
        assert_eq!(datetime(&text("03/04/2019 07:15"), &text("2019-03-04T07:16:00.000")).status, Status::Mismatch);
        assert_eq!(datetime(&text("not a date"), &text("2019-03-04T07:15:00.000")).status, Status::Mismatch);
    }

    #[test]
    fn text_is_trimmed_and_lowered_as_javascript_does() {
        assert_eq!(string_ci(&text("\u{feff}Abc\u{a0}"), &text("ABC")).status, Status::Match);
        assert_eq!(string_ci(&text("Abc\u{85}"), &text("ABC")).status, Status::Mismatch);
        assert_eq!(string_ci(&text("STRASSE İ"), &text("strasse i\u{307}")).status, Status::Match);
    }

    // ---- status and reason forms ----

    #[test]
    fn status_prints_in_the_toolchain_form_and_the_output_form() {
        assert_eq!(Status::Match.toolchain(), "match");
        assert_eq!(Status::Mismatch.toolchain(), "mismatch");
        assert_eq!(Status::OnlySource.toolchain(), "only_disa");
        assert_eq!(Status::OnlyV1.toolchain(), "only_v1");
        assert_eq!(Status::Match.output(), "match");
        assert_eq!(Status::Mismatch.output(), "mismatch");
        assert_eq!(Status::OnlySource.output(), "only_source");
        assert_eq!(Status::OnlyV1.output(), "only_v1");
    }

    #[test]
    fn output_reason_replaces_the_source_name_and_nothing_else() {
        // The two texts in comparators.ts that name DISA (lines 164 and 169).
        assert_eq!(
            output_reason("wall clock differs: DISA=2019-03-04 07:15 v1=2019-03-04 07:16"),
            "wall clock differs: source=2019-03-04 07:15 v1=2019-03-04 07:16"
        );
        assert_eq!(output_reason("same date; DISA stored as date-only (midnight)"), "same date; source stored as date-only (midnight)");
        // Every other text of comparators.ts is left as it is.
        for r in [
            "string differs",
            "substring match",
            "string differs (no substring overlap)",
            "v1 dropped ward (no separator in LIMSPointOfCareDesc)",
            "v1 dropped facility name (LIMSPointOfCareDesc null/empty)",
            "v1 dropped ICD10 code",
            "same date; v1 stored as date-only (midnight)",
            "unparseable date on one or both sides",
        ] {
            assert_eq!(output_reason(r), r);
        }
    }

    #[test]
    fn no_reason_a_comparator_gives_names_the_source_once_rewritten() {
        let cells = [text("03/04/2019 07:15"), text("03/04/2019"), text("2019-03-04T07:15:00.000"), text("2019-03-04T00:00:00.000"), text("2019-03-05T07:15:00.000"), text("x"), text("abc"), text("not a date"), Cell::Null, num(1.0)];
        let strip: Cmp = |a, b| string_ci_strip_v1_prefix("DISA")(a, b);
        let all: [Cmp; 7] = [string_ci, string_ci_loose, ward, facility_name, icd10, datetime, strip];
        let mut seen = 0;
        for f in all {
            for a in &cells {
                for b in &cells {
                    if let Some(r) = f(a, b).reason {
                        seen += 1;
                        assert!(!output_reason(&r).contains("DISA"), "{r}");
                    }
                }
            }
        }
        assert!(seen > 10);
    }

    // ---- emptiness ----

    #[test]
    fn empty_is_null_or_blank_text_and_never_a_number() {
        assert!(is_empty(&Cell::Null));
        assert!(is_empty(&text("")));
        assert!(is_empty(&text(" \t\r\n\u{a0}\u{feff}\u{2028}")));
        assert!(!is_empty(&text("\u{85}")));
        assert!(!is_empty(&text("0")));
        assert!(!is_empty(&num(0.0)));
        assert!(!is_empty(&num(f64::NAN)));
    }

    // ---- string_ci ----

    #[test]
    fn string_ci_empties_equal_and_different() {
        empties(string_ci, (Status::OnlySource, None));
        expect(string_ci, &text("Abc"), &text("abc"), Status::Match, None);
        expect(string_ci, &text("  Abc "), &text("aBC"), Status::Match, None);
        expect(string_ci, &text("a"), &text("b"), Status::Mismatch, Some("string differs"));
        expect(string_ci, &text("ab"), &text("abc"), Status::Mismatch, Some("string differs"));
    }

    #[test]
    fn string_ci_does_not_look_inside_a_string() {
        // Only string_ci_loose forgives a substring.
        expect(string_ci, &text("KCMC CLINICAL LABORATORY"), &text("KCMC"), Status::Mismatch, Some("string differs"));
    }

    #[test]
    fn string_ci_lowers_the_way_javascript_does_where_the_length_changes() {
        // Each pair was run through the toolchain's stringCi.
        expect(string_ci, &text("İ"), &text("i\u{307}"), Status::Match, None);
        expect(string_ci, &text("İ"), &text("i"), Status::Mismatch, Some("string differs"));
        // Final sigma: JavaScript writes the word-final capital as the final form.
        expect(string_ci, &text("ΟΣ"), &text("ος"), Status::Match, None);
        expect(string_ci, &text("ΟΣ"), &text("οσ"), Status::Mismatch, Some("string differs"));
        expect(string_ci, &text("ΑΣ Β"), &text("ας β"), Status::Match, None);
        expect(string_ci, &text("ΑΣ."), &text("ας."), Status::Match, None);
        expect(string_ci, &text("Σ"), &text("σ"), Status::Match, None);
        // Lower-casing keeps ß, so it never meets "ss".
        expect(string_ci, &text("ß"), &text("SS"), Status::Mismatch, Some("string differs"));
        expect(string_ci, &text("ß"), &text("ss"), Status::Mismatch, Some("string differs"));
        expect(string_ci, &text("\u{1e9e}"), &text("ß"), Status::Match, None);
        expect(string_ci, &text("ǅ"), &text("ǆ"), Status::Match, None);
    }

    #[test]
    fn string_ci_trims_as_javascript_does() {
        expect(string_ci, &text("\u{feff}Abc\u{a0}"), &text("ABC"), Status::Match, None);
        expect(string_ci, &text("Abc\u{85}"), &text("ABC"), Status::Mismatch, Some("string differs"));
    }

    #[test]
    fn a_number_is_printed_as_javascript_prints_it() {
        // Node: String(1e21), String(0.1 + 0.2), String(-0), String(NaN), String(1e-7).
        expect(string_ci, &num(5.0), &text("5"), Status::Match, None);
        expect(string_ci, &num(1e21), &text("1e+21"), Status::Match, None);
        expect(string_ci, &num(0.1 + 0.2), &text("0.30000000000000004"), Status::Match, None);
        expect(string_ci, &num(-0.0), &text("0"), Status::Match, None);
        expect(string_ci, &num(f64::NAN), &text("nan"), Status::Match, None);
        expect(string_ci, &num(1e-7), &text("1e-7"), Status::Match, None);
        expect(string_ci, &num(123456789012345680000.0), &text("123456789012345680000"), Status::Match, None);
        expect(string_ci, &num(5.0), &num(6.0), Status::Mismatch, Some("string differs"));
        expect(string_ci, &num(5.0), &Cell::Null, Status::OnlySource, None);
        expect(string_ci, &Cell::Null, &num(5.0), Status::OnlyV1, None);
        expect(string_ci, &num(0.0), &Cell::Null, Status::OnlySource, None);
    }

    // ---- string_ci_strip_v1_prefix ----

    #[test]
    fn strip_prefix_empties_equal_and_different() {
        let f: Cmp = |a, b| string_ci_strip_v1_prefix("DISA")(a, b);
        empties(f, (Status::OnlySource, None));
        expect(f, &text("FAC1"), &text("DISAFAC1"), Status::Match, None);
        expect(f, &text("FAC1"), &text(" disafac1 "), Status::Match, None);
        expect(f, &text("FAC1"), &text("Disa FAC1"), Status::Match, None);
        expect(f, &text("FAC1"), &text("FAC1"), Status::Match, None);
        expect(f, &text("FAC1"), &text("\u{feff}DISAFAC1"), Status::Match, None);
        expect(f, &text("FAC1"), &text("DISAFAC2"), Status::Mismatch, Some("string differs"));
        // The prefix is removed from the front only.
        expect(f, &text("x"), &text("xDISA1"), Status::Mismatch, Some("string differs"));
        // U+0085 is not trimmed, so it is not the prefix's neighbour but a character of the value.
        expect(f, &text("FAC1"), &text("DISA\u{85}FAC1"), Status::Mismatch, Some("string differs"));
    }

    #[test]
    fn strip_prefix_leaving_nothing_reads_as_empty() {
        let f: Cmp = |a, b| string_ci_strip_v1_prefix("DISA")(a, b);
        expect(f, &text("FAC1"), &text("DISA"), Status::OnlySource, None);
        expect(f, &Cell::Null, &text("DISA"), Status::Match, None);
        expect(f, &text("DISA"), &text("DISA"), Status::OnlySource, None);
    }

    #[test]
    fn strip_prefix_leaves_a_number_alone() {
        let f: Cmp = |a, b| string_ci_strip_v1_prefix("DISA")(a, b);
        expect(f, &num(5.0), &num(5.0), Status::Match, None);
        expect(f, &text("5"), &num(5.0), Status::Match, None);
    }

    #[test]
    fn strip_prefix_upper_cases_and_cuts_by_utf16_units_as_javascript_does() {
        // Node: stripV1Prefix('SS')('x', 'ßx') is only_disa, because "ßx".toUpperCase() is "SSX"
        // and slice(2) cuts "ßx" to nothing.
        let ss: Cmp = |a, b| string_ci_strip_v1_prefix("SS")(a, b);
        expect(ss, &text("x"), &text("ßx"), Status::OnlySource, None);
        expect(ss, &text("x"), &text("ssx"), Status::Match, None);
        expect(ss, &text(""), &text("ßx"), Status::Match, None);
        expect(ss, &text("x"), &text("Ssx"), Status::Match, None);
        expect(ss, &text("ß"), &text("ß"), Status::OnlySource, None);
        // A prefix of one astral character is two units long.
        let emoji: Cmp = |a, b| string_ci_strip_v1_prefix("😀")(a, b);
        expect(emoji, &text("x"), &text("😀x"), Status::Match, None);
        expect(emoji, &text("x"), &text("x"), Status::Match, None);
        expect(emoji, &text("😀x"), &text("😀x"), Status::Mismatch, Some("string differs"));
        // An empty prefix strips nothing but still trims.
        let none: Cmp = |a, b| string_ci_strip_v1_prefix("")(a, b);
        expect(none, &text("x"), &text(" X "), Status::Match, None);
        expect(none, &text("x"), &Cell::Null, Status::OnlySource, None);
    }

    // ---- string_ci_loose ----

    #[test]
    fn loose_empties_equal_and_different() {
        empties(string_ci_loose, (Status::OnlySource, None));
        expect(string_ci_loose, &text("abc"), &text("ABC"), Status::Match, None);
        expect(string_ci_loose, &text("A"), &text("B"), Status::Mismatch, Some("string differs (no substring overlap)"));
        expect(string_ci_loose, &num(12.0), &num(13.0), Status::Mismatch, Some("string differs (no substring overlap)"));
    }

    #[test]
    fn loose_forgives_one_side_inside_the_other() {
        let r = Some("substring match");
        expect(string_ci_loose, &text("Serviço Amigo de Adolescentes"), &text("Serviço Amigo de Adoles"), Status::Match, r);
        expect(string_ci_loose, &text("Adoles"), &text("Serviço Amigo de Adolescentes"), Status::Match, r);
        expect(string_ci_loose, &text("KCMC CLINICAL LABORATORY"), &text("kcmc"), Status::Match, r);
        // Map section 7, oddity 4: a one-letter value matches any text holding the letter.
        expect(string_ci_loose, &text("x"), &text("a x b"), Status::Match, r);
        expect(string_ci_loose, &num(12345.0), &text("234"), Status::Match, r);
    }

    // ---- ward ----

    #[test]
    fn ward_empties_equal_and_different() {
        let dropped = (Status::Match, Some("v1 dropped ward (no separator in LIMSPointOfCareDesc)"));
        empties(ward, dropped);
        expect(ward, &text("A"), &text("a"), Status::Match, None);
        expect(ward, &text("A"), &text("B"), Status::Mismatch, Some("string differs (no substring overlap)"));
    }

    #[test]
    fn ward_forgives_a_dropped_ward_and_a_truncated_one() {
        let dropped = Some("v1 dropped ward (no separator in LIMSPointOfCareDesc)");
        expect(ward, &text("Ward 1"), &Cell::Null, Status::Match, dropped);
        expect(ward, &text("Ward 1"), &text("  "), Status::Match, dropped);
        expect(ward, &num(7.0), &Cell::Null, Status::Match, dropped);
        // Only the source side set forgives; a value only in v1 stays only in v1, with no reason.
        expect(ward, &Cell::Null, &text("Ward 1"), Status::OnlyV1, None);
        let r = Some("substring match");
        expect(ward, &text("Serviço Amigo de Adolescentes"), &text("Serviço Amigo de Adoles"), Status::Match, r);
        expect(ward, &text("x"), &text("z x z"), Status::Match, r);
    }

    // ---- facility name ----

    #[test]
    fn facility_name_empties_equal_and_different() {
        let dropped = (Status::Match, Some("v1 dropped facility name (LIMSPointOfCareDesc null/empty)"));
        empties(facility_name, dropped);
        expect(facility_name, &text("A"), &text("a"), Status::Match, None);
        expect(facility_name, &text("A"), &text("B"), Status::Mismatch, Some("string differs (no substring overlap)"));
    }

    #[test]
    fn facility_name_forgives_a_dropped_name_and_a_short_form() {
        let dropped = Some("v1 dropped facility name (LIMSPointOfCareDesc null/empty)");
        expect(facility_name, &text("KCMC"), &Cell::Null, Status::Match, dropped);
        expect(facility_name, &num(7.0), &text(""), Status::Match, dropped);
        expect(facility_name, &Cell::Null, &text("KCMC"), Status::OnlyV1, None);
        expect(facility_name, &text("KCMC CLINICAL LABORATORY"), &text("KCMC"), Status::Match, Some("substring match"));
    }

    // ---- icd10 ----

    #[test]
    fn icd10_empties_equal_and_different() {
        empties(icd10, (Status::Match, Some("v1 dropped ICD10 code")));
        expect(icd10, &text("B50.9"), &text("b50.9"), Status::Match, None);
        expect(icd10, &text("B50.9"), &text("B50.9 "), Status::Match, None);
        expect(icd10, &text("B50.9"), &text("C1"), Status::Mismatch, Some("string differs"));
    }

    #[test]
    fn icd10_forgives_a_dropped_code_but_not_a_shorter_one() {
        expect(icd10, &text("B50.9"), &text(""), Status::Match, Some("v1 dropped ICD10 code"));
        expect(icd10, &Cell::Null, &text("B50.9"), Status::OnlyV1, None);
        // Not a substring rule: strict equality after the fold.
        expect(icd10, &text("B50.9"), &text("B50"), Status::Mismatch, Some("string differs"));
    }

    // ---- datetime ----

    const MIDNIGHT_V1: &str = "same date; v1 stored as date-only (midnight)";
    const MIDNIGHT_DISA: &str = "same date; DISA stored as date-only (midnight)";
    const UNPARSEABLE: &str = "unparseable date on one or both sides";

    #[test]
    fn datetime_empties() {
        empties(datetime, (Status::OnlySource, None));
        expect(datetime, &text("03/04/2019 07:15"), &Cell::Null, Status::OnlySource, None);
        expect(datetime, &Cell::Null, &text("2019-03-04T07:15:00.000"), Status::OnlyV1, None);
        // An empty side is decided before any date is read.
        expect(datetime, &text("not a date"), &Cell::Null, Status::OnlySource, None);
    }

    #[test]
    fn datetime_equal_and_different_clocks() {
        let v1 = text("2019-03-04T07:15:00.000");
        expect(datetime, &text("03/04/2019 07:15"), &v1, Status::Match, None);
        expect(
            datetime,
            &text("03/04/2019 07:15"),
            &text("2019-03-04T07:16:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-03-04 07:15 v1=2019-03-04 07:16"),
        );
        // Seconds are not read.
        expect(datetime, &text("03/04/2019 07:15:30"), &v1, Status::Match, None);
        expect(datetime, &text("2019-03-04T07:15:30.123456"), &v1, Status::Match, None);
        // Midnight on both sides and the same day is plain equality, with no reason.
        expect(datetime, &text("03/04/2019 00:00"), &text("2019-03-04T00:00:00.000"), Status::Match, None);
    }

    #[test]
    fn datetime_midnight_on_the_v1_side_forgives_the_time() {
        expect(datetime, &text("03/04/2019 07:15"), &text("2019-03-04T00:00:00.000"), Status::Match, Some(MIDNIGHT_V1));
    }

    #[test]
    fn datetime_midnight_on_the_source_side_forgives_the_time() {
        let v1 = text("2019-03-04T07:15:00.000");
        expect(datetime, &text("03/04/2019 00:00"), &v1, Status::Match, Some(MIDNIGHT_DISA));
        expect(datetime, &text("03/04/2019"), &v1, Status::Match, Some(MIDNIGHT_DISA));
        expect(datetime, &text("2019-03-04"), &v1, Status::Match, Some(MIDNIGHT_DISA));
    }

    #[test]
    fn datetime_midnight_forgives_only_the_same_day() {
        expect(
            datetime,
            &text("03/04/2019 00:00"),
            &text("2019-03-05T00:00:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-03-04 00:00 v1=2019-03-05 00:00"),
        );
        expect(
            datetime,
            &text("03/04/2019 00:00"),
            &text("2019-03-05T07:15:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-03-04 00:00 v1=2019-03-05 07:15"),
        );
    }

    #[test]
    fn datetime_unparseable_on_either_side_is_a_mismatch() {
        let v1 = text("2019-03-04T07:15:00.000");
        expect(datetime, &text("not a date"), &v1, Status::Mismatch, Some(UNPARSEABLE));
        expect(datetime, &text("03/04/2019 07:15"), &text("garbage"), Status::Mismatch, Some(UNPARSEABLE));
        expect(datetime, &text("bad"), &text("garbage"), Status::Mismatch, Some(UNPARSEABLE));
        expect(datetime, &text("２019-03-04T07:15:00"), &v1, Status::Mismatch, Some(UNPARSEABLE));
        expect(datetime, &text("2019-03-04T25:00:00Z"), &v1, Status::Mismatch, Some(UNPARSEABLE));
        // A number is not a date, and is not empty.
        expect(datetime, &num(5.0), &v1, Status::Mismatch, Some(UNPARSEABLE));
        expect(datetime, &text("03/04/2019 07:15"), &num(5.0), Status::Mismatch, Some(UNPARSEABLE));
    }

    #[test]
    fn datetime_reads_the_other_shapes_the_tool_reads() {
        let v1 = text("2019-03-04T07:15:00.000");
        // ISO with no zone is read as written, with a space, with no seconds, with a fraction.
        for d in ["2019-03-04T07:15:00", "2019-03-04 07:15", "2019-03-04T07:15", "2019-03-04T07:15:00.5", "2019-03-04T07:15:00.000"] {
            expect(datetime, &text(d), &v1, Status::Match, None);
        }
        // A zone or an offset names an instant: the UTC clock is read.
        expect(datetime, &text("2019-03-04T07:15:00Z"), &v1, Status::Match, None);
        expect(datetime, &text("2019-03-04T07:15:00+03:00"), &text("2019-03-04T04:15:00.000"), Status::Match, None);
        expect(datetime, &text("2019-03-04T07:15:00-05:30"), &text("2019-03-04T12:45:00.000"), Status::Match, None);
        expect(datetime, &text("2019-03-04T01:15:00+03:00"), &text("2019-03-03T22:15:00.000"), Status::Match, None);
        // MM/dd/yyyy HH:mm:ss goes to Date.parse, read at UTC, and the seconds are dropped.
        expect(datetime, &text("03/04/2019 07:15:30"), &v1, Status::Match, None);
        expect(
            datetime,
            &text("03/04/2019 07:15:30"),
            &text("2019-03-04T07:16:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-03-04 07:15 v1=2019-03-04 07:16"),
        );
        expect(datetime, &text("3/4/2019 7:15"), &v1, Status::Match, None);
        // The text Date.prototype.toString gives.
        expect(datetime, &text("Mon Mar 04 2019 07:15:00 GMT+0000 (Coordinated Universal Time)"), &v1, Status::Match, None);
    }

    #[test]
    fn datetime_reads_a_five_digit_year_as_a_date() {
        expect(
            datetime,
            &text("11/10/65556 15:15"),
            &text("2019-03-04T07:15:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=65556-11-10 15:15 v1=2019-03-04 07:15"),
        );
    }

    #[test]
    fn datetime_reads_the_clock_as_written_with_no_check_of_its_range() {
        // The tool never checks a field, so a month 13 or a day 30 of February prints as written.
        expect(datetime, &text("2019-13-01T00:00:00"), &text("2019-13-01T00:00:00"), Status::Match, None);
        expect(datetime, &text("00/04/2019 07:15"), &text("2019-00-04T07:15:00"), Status::Match, None);
        expect(
            datetime,
            &text("13/04/2019 07:15"),
            &text("2019-03-04T07:15:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-13-04 07:15 v1=2019-03-04 07:15"),
        );
        expect(
            datetime,
            &text("2019-02-30T07:15:00"),
            &text("2019-03-02T07:15:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-02-30 07:15 v1=2019-03-02 07:15"),
        );
        // Hour 24 with no zone is read as 24, not rolled to the next day.
        expect(
            datetime,
            &text("2019-03-04T24:00:00"),
            &text("2019-03-05T00:00:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-03-04 24:00 v1=2019-03-05 00:00"),
        );
        // With a zone it is an instant, and rolls over.
        expect(datetime, &text("2019-03-04T24:00:00Z"), &text("2019-03-05T00:00:00.000"), Status::Match, None);
    }

    #[test]
    fn datetime_prints_a_short_year_without_padding() {
        // A v1 date of year 1 reaches the clock as "0001-...", and the tool prints the number 1.
        expect(
            datetime,
            &text("03/04/2019 07:15"),
            &text("0001-01-01T00:00:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=2019-03-04 07:15 v1=1-01-01 00:00"),
        );
        expect(
            datetime,
            &text("+012019-03-04T07:15:00Z"),
            &text("2019-03-04T07:15:00.000"),
            Status::Mismatch,
            Some("wall clock differs: DISA=12019-03-04 07:15 v1=2019-03-04 07:15"),
        );
    }

    // ---- to_wall_clock ----

    /// Each input was run through `datetime(x, new Date('1900-01-01T05:05:00Z'))` in the tool, and
    /// its `DISA=` clock is what is written here. The month is 1 to 12 (the tool prints it so).
    #[test]
    fn to_wall_clock_reads_each_branch_as_the_tool_does() {
        let cases: &[(&str, Option<WallClock>)] = &[
            ("03/04/2019 07:15", Some((2019, 3, 4, 7, 15))),
            ("03/04/2019 00:00", Some((2019, 3, 4, 0, 0))),
            ("03/04/2019", Some((2019, 3, 4, 0, 0))),
            ("2019-03-04T07:15:00", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04 07:15", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04T07:15", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04T07:15:00.5", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04T07:15:30.123456", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04", Some((2019, 3, 4, 0, 0))),
            ("2019-03-04T07:15:00Z", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04T07:15:00z", Some((2019, 3, 4, 7, 15))),
            ("2019-03-04T07:15:00+03:00", Some((2019, 3, 4, 4, 15))),
            ("2019-03-04T07:15:00-05:30", Some((2019, 3, 4, 12, 45))),
            ("2019-03-04T01:15:00+03:00", Some((2019, 3, 3, 22, 15))),
            ("2019-03-04T24:00:00Z", Some((2019, 3, 5, 0, 0))),
            ("2019-03-04T24:00:00", Some((2019, 3, 4, 24, 0))),
            ("03/04/2019 07:15:30", Some((2019, 3, 4, 7, 15))),
            ("11/10/65556 15:15", Some((65556, 11, 10, 15, 15))),
            ("12/31/99999 23:59", Some((99999, 12, 31, 23, 59))),
            ("3/4/2019 7:15", Some((2019, 3, 4, 7, 15))),
            ("3/4/2019", Some((2019, 3, 4, 0, 0))),
            ("03/04/2019 7:5", Some((2019, 3, 4, 7, 5))),
            ("03/04/19 07:15", Some((2019, 3, 4, 7, 15))),
            ("03/04/0019 07:15", Some((19, 3, 4, 7, 15))),
            ("03/04/2019  07:15", Some((2019, 3, 4, 7, 15))),
            ("1/1/1", Some((2001, 1, 1, 0, 0))),
            ("2019-03", Some((2019, 3, 1, 0, 0))),
            ("2019", Some((2019, 1, 1, 0, 0))),
            ("Mon Mar 04 2019 07:15:00 GMT+0000 (Coordinated Universal Time)", Some((2019, 3, 4, 7, 15))),
            ("+012019-03-04T07:15:00Z", Some((12019, 3, 4, 7, 15))),
            ("-000001-01-01T00:00:00Z", Some((-1, 1, 1, 0, 0))),
            ("+275760-09-13T00:00:00Z", Some((275760, 9, 13, 0, 0))),
            // The literal branches check no range.
            ("13/04/2019 07:15", Some((2019, 13, 4, 7, 15))),
            ("00/04/2019 07:15", Some((2019, 0, 4, 7, 15))),
            ("99/99/9999 99:99", Some((9999, 99, 99, 99, 99))),
            ("00/00/0000 00:00", Some((0, 0, 0, 0, 0))),
            ("12/31/9999 23:59", Some((9999, 12, 31, 23, 59))),
            ("02/31/2019 07:15", Some((2019, 2, 31, 7, 15))),
            ("0000-00-00", Some((0, 0, 0, 0, 0))),
            ("9999-99-99T99:99:99", Some((9999, 99, 99, 99, 99))),
            ("2019-13-01T00:00:00", Some((2019, 13, 1, 0, 0))),
            ("2019-02-30T07:15:00", Some((2019, 2, 30, 7, 15))),
            ("03/04/2019 24:00", Some((2019, 3, 4, 24, 0))),
            ("03/04/2019 24:01", Some((2019, 3, 4, 24, 1))),
            // Unparseable.
            ("", None),
            ("x", None),
            ("/", None),
            ("not a date", None),
            ("Z", None),
            ("😀", None),
            ("é/é/éééé", None),
            ("２019-03-04T07:15:00", None),
            ("2019-03-04T07:15:00.", None),
            ("2019-03-04T07:15:00.Z", None),
            ("2019-03-04T25:00:00Z", None),
            ("2019-03-04T07:15:60Z", None),
            ("2019-03-04T07:15:00+24:00", None),
            ("-000000-01-01T00:00:00Z", None),
            ("+275760-09-13T00:00:00.001Z", None),
            ("99/99/99 99:99:99", None),
            ("12/31/999999 23:59", None),
            ("12/31/1000000 23:59", None),
        ];
        let wrong: Vec<_> = cases.iter().filter(|(input, want)| to_wall_clock(&text(input)) != *want).map(|(input, want)| (input, want, to_wall_clock(&text(input)))).collect();
        assert!(wrong.is_empty(), "input, expected, got: {wrong:?}");
    }

    #[test]
    fn to_wall_clock_reads_a_v1_datetime_text_as_written() {
        assert_eq!(to_wall_clock(&text("2019-03-04T07:15:00.000")), Some((2019, 3, 4, 7, 15)));
        assert_eq!(to_wall_clock(&text("2019-03-04T00:00:00.000")), Some((2019, 3, 4, 0, 0)));
        assert_eq!(to_wall_clock(&text("0001-01-01T00:00:00.000")), Some((1, 1, 1, 0, 0)));
    }

    #[test]
    fn to_wall_clock_is_none_for_a_number_and_for_null() {
        assert_eq!(to_wall_clock(&Cell::Null), None);
        assert_eq!(to_wall_clock(&num(20190304.0)), None);
        assert_eq!(to_wall_clock(&num(f64::NAN)), None);
    }

    #[test]
    fn to_wall_clock_does_not_panic_on_odd_text() {
        let long = "9".repeat(5000);
        let odd = [long.as_str(), "\u{0}", "//", "99/99/99999999999999999999", "-", "+", "+99999999999999", "T", "2019-03-04T", "\u{10ffff}/\u{10ffff}"];
        for s in odd {
            assert_eq!(to_wall_clock(&text(s)), None, "for {s:?}");
        }
    }
}
