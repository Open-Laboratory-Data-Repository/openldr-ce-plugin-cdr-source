//! The result level of the check: each kept source observation paired with a v1 observation,
//! and five fields of each pair compared. Port of `compare/result-diff.ts` (pairing, the
//! below-detection rule, the summary) and `compare/result-mapping.ts:195-443` (numbers, bounds,
//! the loose compare of many candidates, the five fields).
//!
//! The code is the reference, not its comments. The header comment of `result-diff.ts:263-276`
//! says results pair by position; the code pairs by best match (`alignBucket`, `:175-206`).
//!
//! Three deliberate differences from the tool. Fault `pairs-latest-runs`, catalogue A12: each panel
//! and parameter is paired as the tool pairs it first. Where it holds more kept source rows than
//! v1 rows, v1 holds at least one, and that pairing leaves a row of v1 that is not a match, v1's
//! rows meet the latest source rows instead (`latest_pairs`), but only when every row of v1 then
//! matches (ruling P15).
//! Fault `format-marks`, catalogue A21: in a text line (`is_text_line`) a `result` or
//! `text_value` field that does not match on the stored text is tried once more with the source's
//! format marks set aside (`marks_aside_match`). So a mark can turn a mismatch into a match and
//! nothing else. The values the check prints keep their marks.
//! Fault `pairs-marks-aside`, catalogue A23: where neither pairing above makes every row of v1 a
//! match, the bucket is paired again by `align_bucket` with the marks set aside in its match test
//! (`result_matches_marks_aside`), and takes that only when every row of v1 then matches. The
//! first pairing reads the stored text, as the tool's does. So for the same kept rows the pairing
//! can turn a failing bucket into a passing one, never the reverse.
//! Fault `yen-and-spaces`, catalogue A25: a `result` or `text_value` field that matches neither
//! as stored nor, in a text line, with the marks set aside is tried once more, on the marks-aside
//! text in a text line and on the stored text otherwise, with v1's yen sign read as a backslash and
//! each run of two or more spaces as one (`check_field`). It is taken only on a match. The
//! pairing's match test does not read it.
//!
//! A reason text is kept word for word in the tool form, source name and all, because the
//! fixtures compare it. The output form runs every reason through `output_reason`.

use crate::check_cmp::{is_empty, loose_yen_and_spaces, output_reason, string_ci_loose, without_format_marks, Cell, Outcome, Status};
use crate::check_request::OutputField;
use crate::observations::{is_text_line, js_string, parse_number, stringify_num, Obs, ObsValue};
use crate::request::js_number;
use crate::text::js_trim;
use crate::twin::{Twin, V1Obs};
use serde_json::{json, Map, Value};
use std::cmp::Ordering;

// ---- numbers ----

/// JavaScript's `Math.round`: a half goes toward positive infinity, so -2.5 gives -2. Rust's
/// `f64::round` takes a half away from zero. `x + 0.5` then `floor` is wrong for
/// 0.49999999999999994, where the sum rounds up to 1.
pub fn js_round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 {
        f + 1.0
    } else {
        f
    }
}

/// `numbersMatch` (`result-mapping.ts:234-247`): equal; or less than 1e-6 apart; or less than
/// 0.5% apart; or the same after rounding to a hundredth; or the same whole number and less
/// than 10% apart.
pub fn numbers_match(a: f64, b: f64) -> bool {
    if a == b {
        return true;
    }
    let abs = (a - b).abs();
    if abs < 1e-6 {
        return true;
    }
    let scale = a.abs().max(b.abs());
    if scale == 0.0 {
        return abs < 1e-6;
    }
    if abs / scale < 5e-3 {
        return true;
    }
    if js_round(a * 100.0) == js_round(b * 100.0) {
        return true;
    }
    js_round(a) == js_round(b) && abs / scale < 0.1
}

/// The four bounds a v1 result can carry, as in "< 40".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Lt,
    Le,
    Gt,
    Ge,
}

impl Op {
    fn text(self) -> &'static str {
        match self {
            Op::Lt => "<",
            Op::Le => "<=",
            Op::Gt => ">",
            Op::Ge => ">=",
        }
    }

    /// `inequalitySatisfied` (`result-mapping.ts:219-226`).
    fn holds(self, x: f64, bound: f64) -> bool {
        match self {
            Op::Lt => x < bound,
            Op::Le => x <= bound,
            Op::Gt => x > bound,
            Op::Ge => x >= bound,
        }
    }
}

/// True for a character JavaScript's `\s` matches. That set is the one `trim` strips.
fn is_js_space(c: char) -> bool {
    let mut buf = [0u8; 4];
    js_trim(c.encode_utf8(&mut buf)).is_empty()
}

/// `parseInequality` (`result-mapping.ts:210-217`): after a JavaScript trim, the whole text is
/// `^(<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)$`, with ASCII digits.
pub fn parse_inequality(s: &str) -> Option<(Op, f64)> {
    let t = js_trim(s);
    let (op, rest) = if let Some(r) = t.strip_prefix("<=") {
        (Op::Le, r)
    } else if let Some(r) = t.strip_prefix(">=") {
        (Op::Ge, r)
    } else if let Some(r) = t.strip_prefix('<') {
        (Op::Lt, r)
    } else {
        (Op::Gt, t.strip_prefix('>')?)
    };
    let num = rest.trim_start_matches(is_js_space);
    let digits = num.strip_prefix('-').unwrap_or(num);
    let (int, frac) = match digits.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (digits, None),
    };
    let all_digits = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit());
    if !all_digits(int) || frac.is_some_and(|f| !all_digits(f)) {
        return None;
    }
    let bound: f64 = num.parse().ok()?;
    bound.is_finite().then_some((op, bound))
}

/// `parseNumber` of a candidate: a finite number, or text that `Number()` reads as one.
fn number_of(c: &Cell) -> Option<f64> {
    match c {
        Cell::Number(n) => n.is_finite().then_some(*n),
        Cell::Text(s) => parse_number(s),
        Cell::Null => None,
    }
}

/// `parseInequality` of a candidate. A number is not text, so it is no bound.
fn bound_of(c: &Cell) -> Option<(Op, f64)> {
    match c {
        Cell::Text(s) => parse_inequality(s),
        _ => None,
    }
}

/// `normalizeText` (`result-mapping.ts:256-258`): a backtick reads as an apostrophe.
fn normalize_text(c: &Cell) -> Cell {
    match c {
        Cell::Text(s) => Cell::Text(s.replace('`', "'")),
        other => other.clone(),
    }
}

/// A source text with its format marks set aside, for the string comparison only.
fn marks_set_aside(c: &Cell) -> Cell {
    match c {
        Cell::Text(s) => Cell::Text(without_format_marks(s)),
        other => other.clone(),
    }
}

/// `looseMultiCandidate` (`result-mapping.ts:268-305`). Empty candidates are dropped first.
/// Then every source candidate against every v1 candidate, and the first of these that holds
/// wins: numbers within tolerance, a source number inside a v1 bound, a v1 number inside a
/// source bound, `stringCiLoose`. With none, the last `stringCiLoose` answer.
fn loose_multi_candidate(source: &[Cell], v1: &[Cell]) -> Outcome {
    let source: Vec<&Cell> = source.iter().filter(|c| !is_empty(c)).collect();
    let v1: Vec<&Cell> = v1.iter().filter(|c| !is_empty(c)).collect();
    let status = |status| Outcome { status, reason: None };
    match (source.is_empty(), v1.is_empty()) {
        (true, true) => return status(Status::Match),
        (true, false) => return status(Status::OnlyV1),
        (false, true) => return status(Status::OnlySource),
        (false, false) => {}
    }
    let matched = |reason: String| Outcome { status: Status::Match, reason: Some(reason) };
    let mut last = Outcome { status: Status::Mismatch, reason: Some("no candidate pair matched".to_string()) };
    for d in &source {
        let (d_num, d_bound) = (number_of(d), bound_of(d));
        for v in &v1 {
            let (v_num, v_bound) = (number_of(v), bound_of(v));
            if let (Some(a), Some(b)) = (d_num, v_num) {
                if numbers_match(a, b) {
                    return matched("numeric match within tolerance".to_string());
                }
            }
            if let (Some(x), Some((op, bound))) = (d_num, v_bound) {
                if op.holds(x, bound) {
                    return matched(format!("DISA {} satisfies v1 bound {}{}", js_string(x), op.text(), js_string(bound)));
                }
            }
            if let (Some(x), Some((op, bound))) = (v_num, d_bound) {
                if op.holds(x, bound) {
                    return matched(format!("v1 {} satisfies DISA bound {}{}", js_string(x), op.text(), js_string(bound)));
                }
            }
            let r = string_ci_loose(&normalize_text(d), &normalize_text(v));
            if r.status == Status::Match {
                return r;
            }
            last = r;
        }
    }
    last
}

/// Not the tool's (catalogue A21). The second try of a text line's `result` or `text_value` field
/// that did not match on the stored text: every non-empty source candidate with its format marks
/// set aside against every non-empty v1 candidate, by `stringCiLoose` only, the first match
/// winning. Its reason says the marks were set aside. None when no pair matches, and then the
/// stored text's answer stands.
fn marks_aside_match(source: &[Cell], v1: &[Cell]) -> Option<Outcome> {
    let v1: Vec<&Cell> = v1.iter().filter(|c| !is_empty(c)).collect();
    for d in source.iter().filter(|c| !is_empty(c)) {
        let d = marks_set_aside(d);
        for v in &v1 {
            let r = string_ci_loose(&normalize_text(&d), &normalize_text(v));
            if r.status == Status::Match {
                let reason = match r.reason {
                    Some(how) => format!("{how} once format marks are set aside"),
                    None => "equal once format marks are set aside".to_string(),
                };
                return Some(Outcome { status: Status::Match, reason: Some(reason) });
            }
        }
    }
    None
}

/// Not the tool's (catalogue A25). The last try of a `result` or `text_value` field that matched
/// neither on the stored text nor, in a text line, with the marks set aside: every non-empty source
/// candidate, with its format marks set aside where `marks` (a text line), against every non-empty
/// v1 candidate, with v1's yen sign read as a backslash and runs of spaces as one
/// (`loose_yen_and_spaces`), the first match winning. None when no pair matches, and then the
/// answer before it stands.
fn yen_and_spaces_match(source: &[Cell], v1: &[Cell], marks: bool) -> Option<Outcome> {
    let v1: Vec<&Cell> = v1.iter().filter(|c| !is_empty(c)).collect();
    for d in source.iter().filter(|c| !is_empty(c)) {
        let d = normalize_text(&if marks { marks_set_aside(d) } else { d.clone() });
        for v in &v1 {
            if let Some(r) = loose_yen_and_spaces(&d, &normalize_text(v)) {
                return Some(r);
            }
        }
    }
    None
}

// ---- the five fields ----

/// `isSiValuePlausible` (`result-mapping.ts:726-731`): finite, and from 1e-6 to 1e12.
fn si_plausible(v: Option<f64>) -> bool {
    v.is_some_and(|n| n.is_finite() && (1e-6..=1e12).contains(&n.abs()))
}

fn text(s: &str) -> Cell {
    Cell::Text(s.to_string())
}

fn opt_text(s: &Option<String>) -> Cell {
    s.as_deref().map_or(Cell::Null, text)
}

/// The first UTF-16 unit of the type, as `charCodeAt(0)`. A type byte is below 256.
fn type_code(o: &Obs) -> u32 {
    o.type_char.encode_utf16(&mut [0u16; 2])[0] as u32
}

/// `result` (`result-mapping.ts:317-339`).
fn result_source(o: &Obs) -> Vec<Cell> {
    let mut out = vec![text(&o.value_str)];
    if !o.raw_value.is_empty() && o.raw_value != o.value_str {
        out.push(text(&o.raw_value));
    }
    if let Some(d) = o.param_desc.as_deref().filter(|d| !d.is_empty()) {
        out.push(text(d));
    }
    out
}

fn result_v1(r: &V1Obs) -> Vec<Cell> {
    let mut out = Vec::new();
    if let Some(s) = &r.rpt_result {
        out.push(text(s));
    }
    if let Some(s) = &r.coded_value {
        out.push(text(s));
    }
    if let Some(n) = r.si_value.filter(|_| si_plausible(r.si_value)) {
        out.push(Cell::Text(stringify_num(n)));
    }
    if out.is_empty() {
        out.push(Cell::Null);
    }
    out
}

/// `observation_desc` (`result-mapping.ts:341-355`).
fn desc_source(o: &Obs) -> Vec<Cell> {
    o.param_desc.iter().map(|d| text(d)).chain([text(&o.param_code)]).collect()
}

fn desc_v1(r: &V1Obs) -> Vec<Cell> {
    r.param_desc.iter().map(|d| text(d)).chain([text(&r.param_code)]).collect()
}

/// `numeric_value` (`result-mapping.ts:362-387`).
fn numeric_source(o: &Obs) -> Vec<Cell> {
    match o.value {
        ObsValue::Number(n) => vec![Cell::Number(n)],
        ObsValue::Text(_) => vec![Cell::Null],
    }
}

fn numeric_v1(r: &V1Obs) -> Vec<Cell> {
    let mut out = Vec::new();
    if let Some(n) = r.si_value.filter(|_| si_plausible(r.si_value)) {
        out.push(Cell::Number(n));
    }
    if let Some(rpt) = &r.rpt_result {
        let trimmed = js_trim(rpt);
        if !trimmed.is_empty() && (parse_number(trimmed).is_some() || parse_inequality(trimmed).is_some()) {
            out.push(text(trimmed));
        }
    }
    if out.is_empty() {
        out.push(Cell::Null);
    }
    out
}

/// `coded_value` (`result-mapping.ts:388-407`).
fn coded_source(o: &Obs) -> Vec<Cell> {
    let ObsValue::Text(_) = o.value else { return vec![Cell::Null] };
    if !matches!(type_code(o), 0 | 3 | 4 | 11 | 12) {
        return vec![Cell::Null];
    }
    let mut out = vec![text(&o.value_str)];
    if !o.raw_value.is_empty() && o.raw_value != o.value_str {
        out.push(text(&o.raw_value));
    }
    out
}

fn coded_v1(r: &V1Obs) -> Vec<Cell> {
    match &r.coded_value {
        Some(c) if !js_trim(c).is_empty() => vec![opt_text(&r.rpt_result), text(c)],
        _ => vec![Cell::Null],
    }
}

/// `text_value` (`result-mapping.ts:408-442`).
fn text_source(o: &Obs) -> Vec<Cell> {
    if is_text_line(o) {
        vec![text(&o.value_str)]
    } else {
        vec![Cell::Null]
    }
}

fn text_v1(r: &V1Obs) -> Vec<Cell> {
    let Some(rpt) = &r.rpt_result else { return vec![Cell::Null] };
    let trimmed = js_trim(rpt);
    if trimmed.is_empty() || r.coded_value.as_deref().is_some_and(|c| !js_trim(c).is_empty()) {
        return vec![Cell::Null];
    }
    // A row v1 types "T" is text even when it reads as a number.
    let typed_text = r.result_type.as_deref().is_some_and(|t| js_trim(t).to_uppercase() == "T");
    if !typed_text && (parse_number(trimmed).is_some() || parse_inequality(trimmed).is_some()) {
        return vec![Cell::Null];
    }
    vec![text(rpt)]
}

/// One `ResultFieldDef` (`result-mapping.ts:59-73`). Every field uses `looseMultiCandidate`.
/// `marks_aside`: in a text line a field that does not match on the stored text is tried again
/// with the source's format marks set aside (`marks_aside_match`). Not the tool's (catalogue A21).
/// It also marks the fields of the loose text comparison that take the yen try (`check_field`,
/// catalogue A25): `result` and `text_value`, in any line, not only a text line.
struct FieldDef {
    field: &'static str,
    skip_when_both_empty: bool,
    marks_aside: bool,
    source: fn(&Obs) -> Vec<Cell>,
    v1: fn(&V1Obs) -> Vec<Cell>,
}

/// `RESULT_FIELDS` (`result-mapping.ts:307-443`), in its order.
const RESULT_FIELDS: [FieldDef; 5] = [
    FieldDef { field: "result", skip_when_both_empty: false, marks_aside: true, source: result_source, v1: result_v1 },
    FieldDef { field: "observation_desc", skip_when_both_empty: false, marks_aside: false, source: desc_source, v1: desc_v1 },
    FieldDef { field: "numeric_value", skip_when_both_empty: true, marks_aside: false, source: numeric_source, v1: numeric_v1 },
    FieldDef { field: "coded_value", skip_when_both_empty: true, marks_aside: false, source: coded_source, v1: coded_v1 },
    FieldDef { field: "text_value", skip_when_both_empty: true, marks_aside: true, source: text_source, v1: text_v1 },
];

/// One field of a pair: `looseMultiCandidate` on the candidates as stored, as the tool compares
/// them. Where that is not a match and the field sets marks aside in a text line, the second try
/// (`marks_aside_match`). So the marks can only turn a mismatch into a match.
fn compare_field(def: &FieldDef, d: &Obs, sc: &[Cell], vc: &[Cell]) -> Outcome {
    let r = loose_multi_candidate(sc, vc);
    if r.status == Status::Match || !def.marks_aside || !is_text_line(d) {
        return r;
    }
    marks_aside_match(sc, vc).unwrap_or(r)
}

/// One field of a pair as the check prints it: `compare_field`, and where that is not a match in
/// `result` or `text_value`, the try with the yen sign and the spaces read (`yen_and_spaces_match`),
/// on the marks-aside source text in a text line and on the stored text in any other line, of any
/// type (catalogue A25). So the yen sign and the spaces can only turn a mismatch into a match. The
/// pairing's match test does not read them: `result_matches_marks_aside` calls `compare_field`.
fn check_field(def: &FieldDef, d: &Obs, sc: &[Cell], vc: &[Cell]) -> Outcome {
    let r = compare_field(def, d, sc, vc);
    if r.status == Status::Match || !def.marks_aside {
        return r;
    }
    yen_and_spaces_match(sc, vc, is_text_line(d)).unwrap_or(r)
}

/// The candidates of one side, or `[null]` when the observation is missing.
fn candidates<T>(of: Option<&T>, get: fn(&T) -> Vec<Cell>) -> Vec<Cell> {
    of.map_or_else(|| vec![Cell::Null], get)
}

/// `shouldSkipField` (`result-diff.ts:236-254`): a typed field is left out when both sides are
/// empty, and when the source side is empty while both observations exist.
fn should_skip(def: &FieldDef, d: Option<&Obs>, v: Option<&V1Obs>) -> bool {
    if !def.skip_when_both_empty {
        return false;
    }
    let source_empty = candidates(d, def.source).iter().all(is_empty);
    let v1_empty = candidates(v, def.v1).iter().all(is_empty);
    (source_empty && v1_empty) || (source_empty && d.is_some() && v.is_some())
}

// ---- the below-detection rule ----

/// The codes of the below-detection rule. They are literals in the tool. A panel is marked when
/// a resulted comment observation has the raw value or starts with the text; in a marked panel
/// a lone quantitative row on either side is forgiven.
struct BelowDetection {
    /// `result-diff.ts:290`.
    comment_codes: [&'static str; 2],
    /// `result-diff.ts:294`, compared after trim and upper-casing.
    raw_value: &'static str,
    /// `result-diff.ts:294`, compared after trim and lower-casing.
    text_start: &'static str,
    /// `result-diff.ts:308` and `:330`.
    quantitative_codes: [&'static str; 4],
}

const BELOW_DETECTION: BelowDetection = BelowDetection {
    comment_codes: ["SCOM", "VCOM"],
    raw_value: "TLINT",
    text_start: "taqman log",
    quantitative_codes: ["HIVVQ", "HIVVM", "HIVTL", "HIVTM"],
};

/// `String(o.value)`.
fn value_text(v: &ObsValue) -> String {
    match v {
        ObsValue::Text(s) => s.clone(),
        ObsValue::Number(n) => js_string(*n),
    }
}

/// `detectSynthesisPanels` (`result-diff.ts:287-299`). First seen first, no repeats.
fn synthesis_panels(kept: &[Obs]) -> Vec<String> {
    let rule = &BELOW_DETECTION;
    let mut out: Vec<String> = Vec::new();
    for o in kept {
        if !rule.comment_codes.contains(&o.param_code.as_str()) || !o.resulted {
            continue;
        }
        let raw = js_trim(&o.raw_value).to_uppercase();
        let decoded = js_trim(&value_text(&o.value)).to_lowercase();
        if (raw == rule.raw_value || decoded.starts_with(rule.text_start)) && !out.contains(&o.panel_code) {
            out.push(o.panel_code.clone());
        }
    }
    out
}

fn in_marked_panel(panel: &str, param: &str, panels: &[String]) -> bool {
    panels.iter().any(|p| p == panel) && BELOW_DETECTION.quantitative_codes.contains(&param)
}

/// `isSynthesisedV1Obs` (`result-diff.ts:301-315`): a bound, or zero.
fn v1_synthesised(panel: &str, param: &str, v: &V1Obs, panels: &[String]) -> bool {
    if !in_marked_panel(panel, param, panels) {
        return false;
    }
    let rpt = js_trim(v.rpt_result.as_deref().unwrap_or(""));
    !rpt.is_empty() && (parse_inequality(rpt).is_some() || parse_number(rpt) == Some(0.0))
}

/// `isSynthesisedDisaObs` (`result-diff.ts:323-334`): the value is zero.
fn source_synthesised(panel: &str, param: &str, d: &Obs, panels: &[String]) -> bool {
    if !in_marked_panel(panel, param, panels) {
        return false;
    }
    match &d.value {
        ObsValue::Number(n) => *n == 0.0,
        ObsValue::Text(s) => parse_number(s) == Some(0.0),
    }
}

// ---- pairing ----

/// JavaScript's default `Array.prototype.sort()` on texts: by UTF-16 code units, which puts a
/// character outside the Basic Multilingual Plane before U+E000 to U+FFFF. Rust's own string
/// order is by code point.
pub fn sort_utf16(keys: &mut [String]) {
    keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}

/// `scoreMatch` (`result-diff.ts:161-166`): does the `result` field match on the stored text. The
/// format marks are never set aside here, so the pairing is the tool's.
fn result_matches(d: &Obs, v: &V1Obs) -> bool {
    let def = &RESULT_FIELDS[0];
    loose_multi_candidate(&(def.source)(d), &(def.v1)(v)).status == Status::Match
}

/// Not the tool's (catalogue A23). The second match test of the pairing: does the `result` field
/// match by `compare_field`, on the stored text first and, in a text line, with the source's
/// format marks set aside after that. It never reads v1's yen sign or the runs of spaces: the
/// yen try is for a field of a pair only (A25). Where no source row of a bucket is a text line
/// with a mark, it answers as `result_matches` does.
fn result_matches_marks_aside(d: &Obs, v: &V1Obs) -> bool {
    let def = &RESULT_FIELDS[0];
    compare_field(def, d, &(def.source)(d), &(def.v1)(v)).status == Status::Match
}

/// One pair of a bucket: a source row, a v1 row, or both.
type Pair<'a> = (Option<&'a Obs>, Option<&'a V1Obs>);

/// `alignBucket` (`result-diff.ts:175-206`): for each source row in order, the first unused v1
/// row for which `matches` holds, else the first unused v1 row, else none. Unused v1 rows follow.
/// The tool's match test is `result_matches`.
fn align_bucket<'a>(source: &[&'a Obs], v1: &[&'a V1Obs], matches: fn(&Obs, &V1Obs) -> bool) -> Vec<Pair<'a>> {
    let mut used = vec![false; v1.len()];
    let mut pairs = Vec::new();
    for &d in source {
        let best = (0..v1.len()).find(|&i| !used[i] && matches(d, v1[i]));
        match best.or_else(|| used.iter().position(|u| !u)) {
            Some(i) => {
                used[i] = true;
                pairs.push((Some(d), Some(v1[i])));
            }
            None => pairs.push((Some(d), None)),
        }
    }
    pairs.extend((0..v1.len()).filter(|&i| !used[i]).map(|i| (None, Some(v1[i]))));
    pairs
}

/// The latest-rows pairing of one sorted bucket where the source keeps more rows than v1 and v1
/// holds at least one (ruling P15): v1's N rows meet the source's last N rows by `align_bucket`,
/// and each earlier row stands alone, first. With it, how many of its first pairs are those
/// earlier rows. None in any other bucket.
fn latest_pairs<'a>(source: &[&'a Obs], v1: &[&'a V1Obs]) -> Option<(Vec<Pair<'a>>, usize)> {
    if v1.is_empty() || v1.len() >= source.len() {
        return None;
    }
    let (earlier, latest) = source.split_at(source.len() - v1.len());
    let pairs = earlier.iter().map(|&d| (Some(d), None)).chain(align_bucket(latest, v1, result_matches)).collect();
    Some((pairs, earlier.len()))
}

/// Every row that holds a v1 row has the row status match, as `rollup` and the synthesised and
/// overflow rules give it. So nothing of v1 in the bucket fails the check.
fn v1_rows_match(rows: &[ObservationRow]) -> bool {
    rows.iter().filter(|r| r.v1.is_some()).all(|r| r.status == Status::Match)
}

/// `a - b` as a sort answer. NaN, which JavaScript reads as equal, is equal.
fn by_difference(a: f64, b: f64) -> Ordering {
    (a - b).partial_cmp(&0.0).unwrap_or(Ordering::Equal)
}

/// One level of the v1 bucket sort (`result-diff.ts:358-362`): `a !== b` first, so null and 0
/// differ, then `a - b`, where null counts as 0. So null and 0 are told apart and then found
/// equal, and the order is not transitive: (null, 5) ties (0, 1), (0, 1) ties (null, 1), yet
/// (null, 5) sorts after (null, 1). Where that happens the order can differ from V8's sort.
fn v1_level(a: Option<f64>, b: Option<f64>) -> Option<Ordering> {
    (a != b).then(|| by_difference(a.unwrap_or(0.0), b.unwrap_or(0.0)))
}

/// A stable sort that never panics, whatever the order says. Rust's `sort_by` may panic when an
/// order is not total, and the tool's v1 order is not (see `v1_level`). A bucket is small.
fn insertion_sort<T>(v: &mut [T], cmp: impl Fn(&T, &T) -> Ordering) {
    for i in 1..v.len() {
        let mut j = i;
        while j > 0 && cmp(&v[j - 1], &v[j]) == Ordering::Greater {
            v.swap(j - 1, j);
            j -= 1;
        }
    }
}

/// `groupBy` (`result-diff.ts:141-150`): buckets in the order first seen.
fn group_by<T>(items: &[T], key: impl Fn(&T) -> String) -> Vec<(String, Vec<&T>)> {
    let mut out: Vec<(String, Vec<&T>)> = Vec::new();
    for item in items {
        let k = key(item);
        match out.iter_mut().find(|(have, _)| *have == k) {
            Some((_, bucket)) => bucket.push(item),
            None => out.push((k, vec![item])),
        }
    }
    out
}

fn bucket<'a, 'b, T>(groups: &'b [(String, Vec<&'a T>)], key: &str) -> &'b [&'a T] {
    groups.iter().find(|(k, _)| k == key).map_or(&[], |(_, b)| b.as_slice())
}

// ---- the diff ----

/// One field of one pair. `source` and `v1` are the first candidate of each side, as printed.
#[derive(Clone, Debug, PartialEq)]
pub struct ResultFieldRow {
    pub field: &'static str,
    pub status: Status,
    pub source: Cell,
    pub v1: Cell,
    pub reason: Option<String>,
}

/// One pair: a source observation, a v1 observation, or both.
#[derive(Clone, Debug, PartialEq)]
pub struct ObservationRow {
    pub panel_code: String,
    pub param_code: String,
    /// The pair's place in its bucket's list of pairs.
    pub occurrence: usize,
    pub status: Status,
    pub source: Option<Obs>,
    pub v1: Option<V1Obs>,
    pub fields: Vec<ResultFieldRow>,
    /// Set only for a v1 overflow row (`result-diff.ts:455`), and for an earlier source row where
    /// v1 holds fewer rows (`EARLIER_RUN`).
    pub reason: Option<String>,
}

/// The ten counts of `ResultSummary` (`result-diff.ts:41-52`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ResultSummary {
    pub observations_total: usize,
    pub observations_match: usize,
    pub observations_mismatch: usize,
    pub observations_only_source: usize,
    pub observations_only_v1: usize,
    pub fields_total: usize,
    pub fields_match: usize,
    pub fields_mismatch: usize,
    pub fields_only_source: usize,
    pub fields_only_v1: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ResultDiff {
    pub observations: Vec<ObservationRow>,
    pub summary: ResultSummary,
}

/// One pair as the plugin's caller sees it. The source system is called `source`.
#[derive(Clone, Debug, PartialEq)]
pub struct OutputObservation {
    pub panel_code: String,
    pub param_code: String,
    pub occurrence: usize,
    pub status: &'static str,
    pub source: Value,
    pub v1: Value,
    pub fields: Vec<OutputField>,
    pub reason: Option<String>,
}

const OVERFLOW: &str = "v1 multi-occurrence overflow row (DISA stored single final value)";
const V1_SYNTHESISED: &str = "v1 below-detection synthesis from DISA SCOM";
const SOURCE_SYNTHESISED: &str = "DISA below-detection zero; v1 dropped per SCOM";
/// An earlier source row of a panel and parameter where v1 holds fewer rows. The rows may be
/// earlier runs or rows of one run, so the text says neither. Not the tool's: it names no source
/// system, so it leaves the plugin as it is.
const EARLIER_RUN: &str = "earlier row of this test; v1 holds fewer rows";

fn first(cs: Vec<Cell>) -> Cell {
    cs.into_iter().next().unwrap_or(Cell::Null)
}

/// `rollupStatus` (`result-diff.ts:256-261`): mismatch, then only in the source, then only in v1.
fn rollup(fields: &[ResultFieldRow]) -> Status {
    [Status::Mismatch, Status::OnlySource, Status::OnlyV1]
        .into_iter()
        .find(|s| fields.iter().any(|f| f.status == *s))
        .unwrap_or(Status::Match)
}

fn count(status: Status, m: &mut usize, mm: &mut usize, s: &mut usize, v: &mut usize) {
    match status {
        Status::Match => *m += 1,
        Status::Mismatch => *mm += 1,
        Status::OnlySource => *s += 1,
        Status::OnlyV1 => *v += 1,
    }
}

/// The rows of one bucket's `pairs`, of which the first `earlier_runs` are earlier source rows
/// where v1 holds fewer (`EARLIER_RUN`). The body of the tool's loop over a bucket's pairs.
fn bucket_rows(panel: &str, param: &str, pairs: Vec<Pair<'_>>, earlier_runs: usize, source_bucket: &[&Obs], panels: &[String]) -> Vec<ObservationRow> {
    let mut observations = Vec::new();
    for (i, (d, v)) in pairs.into_iter().enumerate() {
        let synthesised = match (d, v) {
            (None, Some(v)) => v1_synthesised(panel, param, v, panels),
            (Some(d), None) => source_synthesised(panel, param, d, panels),
            _ => false,
        };
        let overflow = d.is_none() && v.is_some() && !synthesised && !source_bucket.is_empty();
        // A below-detection zero keeps its own reason, as the tool gives it.
        let earlier = i < earlier_runs && !synthesised;
        let mut fields = Vec::new();
        for def in &RESULT_FIELDS {
            if should_skip(def, d, v) {
                continue;
            }
            let row = match (d, v) {
                (Some(d), Some(v)) => {
                    let (sc, vc) = ((def.source)(d), (def.v1)(v));
                    // The candidates are compared, and the first printed, as stored.
                    let r = check_field(def, d, &sc, &vc);
                    ResultFieldRow { field: def.field, status: r.status, source: first(sc), v1: first(vc), reason: r.reason }
                }
                (None, v) => {
                    let reason = if synthesised {
                        Some(V1_SYNTHESISED)
                    } else if overflow {
                        Some(OVERFLOW)
                    } else {
                        None
                    };
                    ResultFieldRow {
                        field: def.field,
                        status: if reason.is_some() { Status::Match } else { Status::OnlyV1 },
                        source: Cell::Null,
                        v1: first(candidates(v, def.v1)),
                        reason: reason.map(str::to_string),
                    }
                }
                (Some(d), None) => ResultFieldRow {
                    field: def.field,
                    status: if synthesised { Status::Match } else { Status::OnlySource },
                    source: first((def.source)(d)),
                    v1: Cell::Null,
                    reason: if synthesised {
                        Some(SOURCE_SYNTHESISED.to_string())
                    } else {
                        earlier.then(|| EARLIER_RUN.to_string())
                    },
                },
            };
            fields.push(row);
        }
        let status = if synthesised || overflow {
            Status::Match
        } else if d.is_none() {
            Status::OnlyV1
        } else if v.is_none() {
            Status::OnlySource
        } else {
            rollup(&fields)
        };
        observations.push(ObservationRow {
            panel_code: panel.to_string(),
            param_code: param.to_string(),
            occurrence: i,
            status,
            source: d.cloned(),
            v1: v.cloned(),
            fields,
            reason: if overflow {
                Some(OVERFLOW.to_string())
            } else {
                earlier.then(|| EARLIER_RUN.to_string())
            },
        });
    }
    observations
}

/// `diffResults` (`result-diff.ts:336-472`) on the kept source observations
/// (`supersede(flatten(req, false))`) and the twin's v1 observations. Each bucket is paired in up
/// to three attempts, and the first in which every row holding a v1 row is a match wins:
/// 1. `align_bucket` with the tool's match test (`result_matches`), as the tool pairs.
/// 2. The latest-rows pairing (`latest_pairs`, ruling P15), where it applies.
/// 3. `align_bucket` with the format marks set aside in the match test
///    (`result_matches_marks_aside`, catalogue A23).
///
/// A later attempt runs only where the ones before it leave such a row that is not a match. If
/// none wins, the first stands, byte for byte. So for the same kept rows a later attempt can turn
/// a failing bucket into a passing one, and never the reverse. Where the plugin keeps more rows
/// of a bucket than the tool did (`runs-per-order`), the first attempt is not the tool's pairing
/// of the tool's rows, and a request the tool passed can still fail there.
pub fn diff_results(kept: &[Obs], twin: &Twin) -> ResultDiff {
    let panels = synthesis_panels(kept);
    let key = |panel: &str, param: &str| format!("{panel}\t{param}");
    let mut source_groups = group_by(kept, |o| key(&o.panel_code, &o.param_code));
    let mut v1_groups = group_by(&twin.observations, |o| key(&o.panel_code, &o.param_code));
    for (_, b) in &mut source_groups {
        insertion_sort(b, |x, y| by_difference(x.panel_index, y.panel_index).then(x.order_index.cmp(&y.order_index)));
    }
    for (_, b) in &mut v1_groups {
        insertion_sort(b, |x, y| {
            v1_level(x.obr_set_id, y.obr_set_id)
                .or_else(|| v1_level(x.obx_set_id, y.obx_set_id))
                .unwrap_or_else(|| by_difference(x.obx_sub_id.unwrap_or(0.0), y.obx_sub_id.unwrap_or(0.0)))
        });
    }
    let mut keys: Vec<String> = Vec::new();
    for k in source_groups.iter().map(|(k, _)| k).chain(v1_groups.iter().map(|(k, _)| k)) {
        if !keys.contains(k) {
            keys.push(k.clone());
        }
    }
    sort_utf16(&mut keys);

    let mut observations = Vec::new();
    let mut s = ResultSummary::default();
    for k in &keys {
        // `key.split("\t")` then the first two parts: a code holding a tab is cut there.
        let mut parts = k.split('\t');
        let panel = parts.next().unwrap_or("").to_string();
        let param = parts.next().unwrap_or("").to_string();
        let source_bucket = bucket(&source_groups, k);
        let v1_bucket = bucket(&v1_groups, k);
        let mut rows = bucket_rows(&panel, &param, align_bucket(source_bucket, v1_bucket, result_matches), 0, source_bucket, &panels);
        if !v1_rows_match(&rows) {
            let latest = || {
                let (pairs, earlier_runs) = latest_pairs(source_bucket, v1_bucket)?;
                Some(bucket_rows(&panel, &param, pairs, earlier_runs, source_bucket, &panels))
            };
            let marks_aside = || {
                let aside = bucket_rows(&panel, &param, align_bucket(source_bucket, v1_bucket, result_matches_marks_aside), 0, source_bucket, &panels);
                v1_rows_match(&aside).then_some(aside)
            };
            if let Some(won) = latest().filter(|r| v1_rows_match(r)).or_else(marks_aside) {
                rows = won;
            }
        }
        for row in &rows {
            s.observations_total += 1;
            count(row.status, &mut s.observations_match, &mut s.observations_mismatch, &mut s.observations_only_source, &mut s.observations_only_v1);
            for f in &row.fields {
                s.fields_total += 1;
                count(f.status, &mut s.fields_match, &mut s.fields_mismatch, &mut s.fields_only_source, &mut s.fields_only_v1);
            }
        }
        observations.extend(rows);
    }
    ResultDiff { observations, summary: s }
}

// ---- JSON ----

/// `valueForOutput` of a candidate.
fn cell_json(c: &Cell) -> Value {
    match c {
        Cell::Null => Value::Null,
        Cell::Text(s) => Value::String(s.clone()),
        Cell::Number(n) => js_number(*n),
    }
}

/// `typeName` (`result-diff.ts:71-90`).
fn type_name(code: u32) -> String {
    let name = match code {
        0 => "Extended",
        1 => "Real/Integer",
        2 => "Accounting",
        3 => "Coded Comment",
        4 => "Short Text",
        5 => "Text",
        6 => "Graphic",
        7 => "Date",
        8 => "Time",
        9 => "Header",
        11 => "Snomed",
        12 => "ICD10",
        _ => return format!("code:{code}"),
    };
    name.to_string()
}

/// `disaOut` (`result-diff.ts:108-120`).
fn source_obs_json(o: &Obs) -> Value {
    json!({
        "panel_code": o.panel_code,
        "panel_index": js_number(o.panel_index),
        "order_index": o.order_index,
        "param_code": o.param_code,
        "param_desc": o.param_desc,
        "value": match &o.value { ObsValue::Number(n) => js_number(*n), ObsValue::Text(t) => json!(t) },
        "type": o.type_char.to_string(),
        "type_name": type_name(type_code(o)),
        "is_resulted": o.resulted,
    })
}

fn opt_number(n: Option<f64>) -> Value {
    n.map_or(Value::Null, js_number)
}

/// `v1Out` (`result-diff.ts:122-138`).
fn v1_obs_json(o: &V1Obs) -> Value {
    json!({
        "panel_code": o.panel_code,
        "obr_set_id": opt_number(o.obr_set_id),
        "obx_set_id": opt_number(o.obx_set_id),
        "obx_sub_id": opt_number(o.obx_sub_id),
        "param_code": o.param_code,
        "param_desc": o.param_desc,
        "rpt_result": o.rpt_result,
        "coded_value": o.coded_value,
        "result_type": o.result_type,
        "abnormal_flag": o.abnormal_flag,
        "rpt_range": o.rpt_range,
        "si_value": opt_number(o.si_value),
        "si_units": o.si_units,
    })
}

impl ResultDiff {
    /// `isResultPerfectMatch` (`result-diff.ts:486-493`): no mismatch and nothing only in v1, at
    /// either level. Only in the source passes here, unlike the request level.
    pub fn passed(&self) -> bool {
        let s = &self.summary;
        s.observations_mismatch == 0 && s.observations_only_v1 == 0 && s.fields_mismatch == 0 && s.fields_only_v1 == 0
    }

    /// The toolchain's `ResultDiff`.
    pub fn to_toolchain_json(&self) -> Value {
        let observations: Vec<Value> = self
            .observations
            .iter()
            .map(|o| {
                let fields: Vec<Value> = o
                    .fields
                    .iter()
                    .map(|f| {
                        let mut m = Map::new();
                        m.insert("field".into(), json!(f.field));
                        m.insert("status".into(), json!(f.status.toolchain()));
                        m.insert("disa".into(), cell_json(&f.source));
                        m.insert("openldr_v1".into(), cell_json(&f.v1));
                        if let Some(r) = &f.reason {
                            m.insert("reason".into(), json!(r));
                        }
                        Value::Object(m)
                    })
                    .collect();
                let mut m = Map::new();
                m.insert("panel_code".into(), json!(o.panel_code));
                m.insert("param_code".into(), json!(o.param_code));
                m.insert("occurrence".into(), json!(o.occurrence));
                if let Some(r) = &o.reason {
                    m.insert("reason".into(), json!(r));
                }
                m.insert("status".into(), json!(o.status.toolchain()));
                m.insert("disa".into(), o.source.as_ref().map_or(Value::Null, source_obs_json));
                m.insert("openldr_v1".into(), o.v1.as_ref().map_or(Value::Null, v1_obs_json));
                m.insert("fields".into(), Value::Array(fields));
                Value::Object(m)
            })
            .collect();
        let s = &self.summary;
        json!({
            "observations": observations,
            "summary": {
                "observations_total": s.observations_total,
                "observations_match": s.observations_match,
                "observations_mismatch": s.observations_mismatch,
                "observations_only_disa": s.observations_only_source,
                "observations_only_v1": s.observations_only_v1,
                "fields_total": s.fields_total,
                "fields_match": s.fields_match,
                "fields_mismatch": s.fields_mismatch,
                "fields_only_disa": s.fields_only_source,
                "fields_only_v1": s.fields_only_v1,
            },
        })
    }

    /// Each pair as the plugin's caller sees it. Every reason goes through `output_reason`.
    pub fn output_observations(&self) -> Vec<OutputObservation> {
        self.observations
            .iter()
            .map(|o| OutputObservation {
                panel_code: o.panel_code.clone(),
                param_code: o.param_code.clone(),
                occurrence: o.occurrence,
                status: o.status.output(),
                source: o.source.as_ref().map_or(Value::Null, source_obs_json),
                v1: o.v1.as_ref().map_or(Value::Null, v1_obs_json),
                fields: o
                    .fields
                    .iter()
                    .map(|f| OutputField {
                        field: f.field,
                        status: f.status.output(),
                        source: cell_json(&f.source),
                        v1: cell_json(&f.v1),
                        reason: f.reason.as_deref().map(output_reason),
                        note: None,
                    })
                    .collect(),
                reason: o.reason.as_deref().map(output_reason),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::check_cmp::Status;
    use crate::observations::{stringify_num, Obs, ObsValue};
    use crate::text::js_trim;
    use crate::twin::{find_twin, Twin, V1Obs};
    use serde_json::{json, Value};

    #[test]
    fn rounding_takes_a_half_up_as_javascript_does() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(-0.5), 0.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        // Checked in Node with the brief's four (task-5-node-probe1.out).
        assert_eq!(js_round(1.5), 2.0);
        assert_eq!(js_round(-1.5), -1.0);
        assert_eq!(js_round(4503599627370495.5), 4503599627370496.0);
        assert_eq!(js_round(-4503599627370495.5), -4503599627370495.0);
        assert_eq!(js_round(1e300), 1e300);
    }

    #[test]
    fn numbers_match_by_each_of_the_five_rules() {
        assert!(numbers_match(1.0, 1.0));
        assert!(numbers_match(1.0, 1.0000005));
        assert!(numbers_match(200.0, 200.9)); // within 0.5%
        assert!(numbers_match(0.014, 0.0149)); // same hundredth after rounding
        assert!(numbers_match(9.6, 10.4)); // same whole number, within 10%
        assert!(!numbers_match(1.0, 10.0));
        // A half rounds up: -10.5 and -10 are the same whole number (fixture
        // result-half-rounds-up-within-a-tenth).
        assert!(numbers_match(-10.5, -10.0));
        assert!(!numbers_match(2.5, 3.4));
        assert!(!numbers_match(-2.5, -2.0));
    }

    #[test]
    fn a_bound_reads_only_in_its_exact_form() {
        assert!(parse_inequality("< 40").is_some());
        assert!(parse_inequality("<=20.5").is_some());
        assert!(parse_inequality("<40 copies").is_none());
        assert!(parse_inequality("40").is_none());
        assert_eq!(parse_inequality("< 40"), Some((Op::Lt, 40.0)));
        assert_eq!(parse_inequality("<=20.5"), Some((Op::Le, 20.5)));
        assert_eq!(parse_inequality(" >= 10000000 "), Some((Op::Ge, 10000000.0)));
        assert_eq!(parse_inequality("<-1.5"), Some((Op::Lt, -1.5)));
        assert_eq!(parse_inequality("< .5"), None);
        assert_eq!(parse_inequality("<1."), None);
        assert_eq!(parse_inequality("=5"), None);
    }

    /// The order of `Array.prototype.sort()` in Node (task-5-node-probe1.out): UTF-16 code units,
    /// so a letter outside the Basic Multilingual Plane comes before U+FF21.
    #[test]
    fn keys_sort_by_utf16_code_units() {
        let mut keys: Vec<String> = ["P\tb", "P\tB", "P\ta", "P\tA", "P\t\u{c4}", "P\t\u{e4}", "P\t\u{ff21}", "P\t\u{1d400}", "p\ta", "P\tA2", "P \tA", "P\t"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        sort_utf16(&mut keys);
        let want = ["P\t", "P\tA", "P\tA2", "P\tB", "P\ta", "P\tb", "P\t\u{c4}", "P\t\u{e4}", "P\t\u{1d400}", "P\t\u{ff21}", "P \tA", "p\ta"];
        assert_eq!(keys, want);
    }

    // ---- hand-made observations ----
    //
    // The expected values below are the tool's own `diffResults` run in Node on the same
    // observations, built as a plain request object (task-5-node-probe2.mts and .out).

    fn obs(panel: &str, order_index: usize, code: &str, t: u32, value: ObsValue, raw: &str, desc: Option<&str>) -> Obs {
        let value_str = match &value {
            ObsValue::Number(n) => stringify_num(*n),
            ObsValue::Text(s) => js_trim(s).to_string(),
        };
        Obs {
            panel_code: panel.to_string(),
            panel_index: 1.0,
            datestamp: None,
            order_index,
            param_code: code.to_string(),
            param_desc: desc.map(str::to_string),
            value,
            value_str,
            raw_value: raw.to_string(),
            type_char: char::from_u32(t).unwrap(),
            resulted: true,
        }
    }

    fn v1(panel: &str, obr: f64, obx: f64, code: &str, rpt: Option<&str>) -> V1Obs {
        V1Obs {
            panel_code: panel.to_string(),
            obr_set_id: Some(obr),
            obx_set_id: Some(obx),
            obx_sub_id: Some(1.0),
            param_code: code.to_string(),
            param_desc: None,
            rpt_result: rpt.map(str::to_string),
            coded_value: None,
            result_type: None,
            abnormal_flag: None,
            rpt_range: None,
            si_value: None,
            si_units: None,
        }
    }

    fn run(kept: &[Obs], observations: Vec<V1Obs>) -> ResultDiff {
        let req = json!({});
        let twin = Twin { request: &req, all_panel_codes: vec![], observations };
        diff_results(kept, &twin)
    }

    /// The rows of the tool form, in the shape the Node script printed.
    fn rows(d: &ResultDiff) -> Value {
        let j = d.to_toolchain_json();
        let rows: Vec<Value> = j["observations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| {
                let fields: Vec<Value> = o["fields"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|f| json!([f["field"], f["status"], f["disa"], f["openldr_v1"], f.get("reason").cloned().unwrap_or(Value::Null)]))
                    .collect();
                json!([o["panel_code"], o["param_code"], o["occurrence"], o["status"], o.get("reason").cloned().unwrap_or(Value::Null), fields])
            })
            .collect();
        Value::Array(rows)
    }

    fn summary(d: &ResultDiff) -> Value {
        d.to_toolchain_json()["summary"].clone()
    }

    /// No fixture can hold this trigger: the made-up dictionary has no description that starts
    /// with "taqman log". Checked against the tool's `diffResults` on these hand-made observations
    /// in Node, not on real data; real twins check it later.
    #[test]
    fn a_comment_starting_taqman_log_marks_a_below_detection_panel() {
        let kept = [
            obs("VLP", 0, "VCOM", 3, ObsValue::Text("Taqman Log interpretation".into()), "XX", Some("Made up comment")),
            obs("VLP", 1, "HIVTL", 1, ObsValue::Number(0.0), "", Some("Made up log")),
            obs("OTH", 0, "FXN01", 1, ObsValue::Number(5.0), "", Some("Made up count")),
        ];
        let mut fxn = v1("OTH", 2.0, 2.0, "FXN01", Some("5"));
        fxn.si_value = Some(5.0);
        fxn.param_desc = Some("Made up count".into());
        let d = run(
            &kept,
            vec![v1("VLP", 1.0, 1.0, "HIVVQ", Some("< 40")), v1("VLP", 1.0, 2.0, "HIVTM", Some("abc")), v1("OTH", 2.0, 1.0, "HIVVM", Some("< 20")), fxn],
        );
        let syn_v1 = "v1 below-detection synthesis from DISA SCOM";
        let syn_src = "DISA below-detection zero; v1 dropped per SCOM";
        let num = "numeric match within tolerance";
        assert_eq!(
            rows(&d),
            json!([
                ["OTH","FXN01",0,"match",null,[["result","match","5","5",num],["observation_desc","match","Made up count","Made up count",null],["numeric_value","match",5,5,num]]],
                ["OTH","HIVVM",0,"only_v1",null,[["result","only_v1",null,"< 20",null],["observation_desc","only_v1",null,"HIVVM",null],["numeric_value","only_v1",null,"< 20",null]]],
                ["VLP","HIVTL",0,"match",null,[["result","match","0",null,syn_src],["observation_desc","match","Made up log",null,syn_src],["numeric_value","match",0,null,syn_src]]],
                ["VLP","HIVTM",0,"only_v1",null,[["result","only_v1",null,"abc",null],["observation_desc","only_v1",null,"HIVTM",null],["text_value","only_v1",null,"abc",null]]],
                ["VLP","HIVVQ",0,"match",null,[["result","match",null,"< 40",syn_v1],["observation_desc","match",null,"HIVVQ",syn_v1],["numeric_value","match",null,"< 40",syn_v1]]],
                ["VLP","VCOM",0,"only_disa",null,[["result","only_disa","Taqman Log interpretation",null,null],["observation_desc","only_disa","Made up comment",null,null],["coded_value","only_disa","Taqman Log interpretation",null,null]]]
            ])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":6,"observations_match":3,"observations_mismatch":0,"observations_only_disa":1,"observations_only_v1":2,"fields_total":18,"fields_match":9,"fields_mismatch":0,"fields_only_disa":3,"fields_only_v1":6})
        );
        assert!(!d.passed());

        // "taqman logs" starts with "taqman log": the rule fires on the start, not the whole text.
        let kept = [obs("VLP", 0, "VCOM", 3, ObsValue::Text("taqman logs".into()), "XX", Some("Made up comment"))];
        let d = run(&kept, vec![v1("VLP", 1.0, 1.0, "HIVVQ", Some("< 40"))]);
        assert_eq!(
            summary(&d),
            json!({"observations_total":2,"observations_match":1,"observations_mismatch":0,"observations_only_disa":1,"observations_only_v1":0,"fields_total":6,"fields_match":3,"fields_mismatch":0,"fields_only_disa":3,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    #[test]
    fn only_in_the_source_passes_and_a_mismatch_or_only_in_v1_fails() {
        let kept = [obs("P1", 0, "FXA", 1, ObsValue::Number(5.0), "", Some("Made up a"))];
        let with_si = |obx: f64, code: &str, rpt: &str, si: f64| {
            let mut o = v1("P1", 1.0, obx, code, Some(rpt));
            o.si_value = Some(si);
            o
        };

        let d = run(&kept, vec![]);
        assert_eq!(
            summary(&d),
            json!({"observations_total":1,"observations_match":0,"observations_mismatch":0,"observations_only_disa":1,"observations_only_v1":0,"fields_total":3,"fields_match":0,"fields_mismatch":0,"fields_only_disa":3,"fields_only_v1":0})
        );
        assert!(d.passed());
        assert_eq!(d.observations[0].status, Status::OnlySource);

        let d = run(&kept, vec![with_si(1.0, "FXA", "5", 5.0), with_si(2.0, "FXC", "3", 3.0)]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"match",null,[["result","match","5","5","numeric match within tolerance"],["observation_desc","match","Made up a","FXA",null],["numeric_value","match",5,5,"numeric match within tolerance"]]],
                ["P1","FXC",0,"only_v1",null,[["result","only_v1",null,"3",null],["observation_desc","only_v1",null,"FXC",null],["numeric_value","only_v1",null,3,null]]]
            ])
        );
        assert!(!d.passed());

        let d = run(&kept, vec![with_si(1.0, "FXA", "9", 9.0)]);
        let differs = "string differs (no substring overlap)";
        assert_eq!(
            rows(&d),
            json!([["P1","FXA",0,"mismatch",null,[["result","mismatch","5","9",differs],["observation_desc","match","Made up a","FXA",null],["numeric_value","mismatch",5,9,differs]]]])
        );
        assert!(!d.passed());
    }

    /// v1 rows with odd values: numbers where text is expected (read as null by the twin), a
    /// parameter code of only spaces, texts that look half like numbers. Node was run on the same
    /// rows with the number columns set to null, which is how the twin reads them; the tool
    /// itself would throw on a number in `LIMSRptResult`.
    #[test]
    fn a_twin_with_odd_values_does_not_panic() {
        let requests = [
            json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "P1" }),
            json!({ "RequestID": "K", "OBRSetID": 2, "LIMSPanelCode": "P2" }),
        ];
        let r = |obr: i64, obx: i64, code: Value, extra: Value| {
            let mut row = json!({ "RequestID": "K", "OBRSetID": obr, "OBXSetID": obx, "OBXSubID": 1, "LIMSObservationCode": code });
            for (k, v) in extra.as_object().unwrap() {
                row[k] = v.clone();
            }
            row
        };
        let results = [
            r(1, 1, json!("FXA"), json!({ "LIMSRptResult": "<" })),
            r(1, 2, json!("FXA"), json!({ "LIMSRptResult": "1e999" })),
            r(1, 3, json!("FXA"), json!({ "LIMSRptResult": "0x10", "LIMSObservationDesc": 7 })),
            r(1, 4, json!("FXA"), json!({ "LIMSRptResult": "   ", "LIMSCodedValue": "X" })),
            r(1, 5, json!("FXA"), json!({ "LIMSRptResult": 5, "SIValue": 2 })),
            r(1, 6, json!("   "), json!({ "LIMSRptResult": "zz" })),
            r(2, 1, json!("FXB"), json!({ "LIMSRptResult": "-", "HL7ResultTypeCode": "t", "SIValue": "x" })),
        ];
        let twin = find_twin("K", &requests, &results).unwrap();
        let kept = [obs("P1", 0, "FXA", 5, ObsValue::Text("abc".into()), "abc", None)];
        let d = diff_results(&kept, &twin);
        let overflow = "v1 multi-occurrence overflow row (DISA stored single final value)";
        let differs = "string differs (no substring overlap)";
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"mismatch",null,[["result","mismatch","abc","<",differs],["observation_desc","match","FXA","FXA",null],["text_value","mismatch","abc","<",differs]]],
                ["P1","FXA",1,"match",overflow,[["result","match",null,"1e999",overflow],["observation_desc","match",null,"FXA",overflow],["text_value","match",null,"1e999",overflow]]],
                ["P1","FXA",2,"match",overflow,[["result","match",null,"0x10",overflow],["observation_desc","match",null,"FXA",overflow],["numeric_value","match",null,"0x10",overflow]]],
                ["P1","FXA",3,"match",overflow,[["result","match",null,"   ",overflow],["observation_desc","match",null,"FXA",overflow],["coded_value","match",null,"   ",overflow]]],
                ["P1","FXA",4,"match",overflow,[["result","match",null,"2",overflow],["observation_desc","match",null,"FXA",overflow],["numeric_value","match",null,2,overflow]]],
                ["P2","FXB",0,"only_v1",null,[["result","only_v1",null,"-",null],["observation_desc","only_v1",null,"FXB",null],["text_value","only_v1",null,"-",null]]]
            ])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":6,"observations_match":4,"observations_mismatch":1,"observations_only_disa":0,"observations_only_v1":1,"fields_total":18,"fields_match":13,"fields_mismatch":2,"fields_only_disa":0,"fields_only_v1":3})
        );

        let empty = run(&[], vec![]);
        assert!(empty.observations.is_empty());
        assert!(empty.passed());
        assert_eq!(summary(&empty)["fields_total"], 0);
    }

    /// The v1 bucket sort reads null and 0 as different at a level, then subtracts with null as
    /// 0, as the tool does. That order is not transitive, and Rust's own sort may panic on such an
    /// order. Only that nothing panics is asserted: the order the tool's sort gives here depends on
    /// V8's sort and is not checked.
    #[test]
    fn a_v1_bucket_mixing_null_and_zero_does_not_panic() {
        // A fixed pseudo-random sequence of OBRSetID and OBXSetID values. With Rust's `sort_by`
        // it panicked with "user-provided comparison function does not correctly implement a
        // total order" (task-5-red-sort.txt).
        let mut seed: u64 = 1;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as u32
        };
        let kept = [obs("P1", 0, "FXA", 1, ObsValue::Number(1.0), "", None)];
        for n in [20, 50, 100, 1000] {
            for _ in 0..50 {
                let mut rows = Vec::new();
                for _ in 0..n {
                    let mut o = v1("P1", 1.0, 1.0, "FXA", Some("1"));
                    o.obr_set_id = match next() % 3 {
                        0 => None,
                        1 => Some(0.0),
                        _ => Some(f64::from(next() % 3)),
                    };
                    o.obx_set_id = match next() % 3 {
                        0 => None,
                        1 => Some(0.0),
                        _ => Some(f64::from(next() % 5)),
                    };
                    rows.push(o);
                }
                assert_eq!(run(&kept, rows).summary.observations_total, n);
            }
        }
    }

    // ---- the pairing of v1's rows with the latest runs (`pairs-latest-runs`) ----
    //
    // One panel and parameter, made-up numbers. Each run is its own panel iteration: the bucket
    // sorts by panel index, so the runs are in the order given. Expected rows worked out by hand
    // from `align_bucket`, the five field definitions and `loose_multi_candidate`.

    const EARLIER: &str = "earlier row of this test; v1 holds fewer rows";
    const NUM: &str = "numeric match within tolerance";

    /// One run of P1/FXA holding `n`, in panel iteration `iteration`.
    fn run_of(iteration: f64, n: f64) -> Obs {
        let mut o = obs("P1", 0, "FXA", 1, ObsValue::Number(n), "", None);
        o.panel_index = iteration;
        o
    }

    /// A v1 row of P1/FXA holding `n` as its text and its SI value.
    fn v1_of(obx: f64, text: &str, n: f64) -> V1Obs {
        let mut o = v1("P1", 1.0, obx, "FXA", Some(text));
        o.si_value = Some(n);
        o
    }

    #[test]
    fn v1_with_one_row_meets_the_latest_run() {
        let d = run(&[run_of(1.0, 4.1), run_of(2.0, 5.2)], vec![v1_of(1.0, "5.2", 5.2)]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"only_disa",EARLIER,[["result","only_disa","4.1",null,EARLIER],["observation_desc","only_disa","FXA",null,EARLIER],["numeric_value","only_disa",4.1,null,EARLIER]]],
                ["P1","FXA",1,"match",null,[["result","match","5.2","5.2",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",5.2,5.2,NUM]]]
            ])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":2,"observations_match":1,"observations_mismatch":0,"observations_only_disa":1,"observations_only_v1":0,"fields_total":6,"fields_match":3,"fields_mismatch":0,"fields_only_disa":3,"fields_only_v1":0})
        );
        assert!(d.passed());
        // The reason leaves the plugin as it is: it names no source system.
        let out = d.output_observations();
        assert_eq!(out[0].status, "only_source");
        assert_eq!(out[0].reason.as_deref(), Some(EARLIER));
        assert_eq!(out[0].fields[0].reason.as_deref(), Some(EARLIER));
    }

    #[test]
    fn v1_with_two_rows_meets_the_last_two_of_three() {
        let d = run(&[run_of(1.0, 1.0), run_of(2.0, 2.0), run_of(3.0, 3.0)], vec![v1_of(1.0, "2", 2.0), v1_of(2.0, "3", 3.0)]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"only_disa",EARLIER,[["result","only_disa","1",null,EARLIER],["observation_desc","only_disa","FXA",null,EARLIER],["numeric_value","only_disa",1,null,EARLIER]]],
                ["P1","FXA",1,"match",null,[["result","match","2","2",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",2,2,NUM]]],
                ["P1","FXA",2,"match",null,[["result","match","3","3",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",3,3,NUM]]]
            ])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":3,"observations_match":2,"observations_mismatch":0,"observations_only_disa":1,"observations_only_v1":0,"fields_total":9,"fields_match":6,"fields_mismatch":0,"fields_only_disa":3,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    #[test]
    fn the_same_count_pairs_as_before() {
        let d = run(&[run_of(1.0, 1.0), run_of(2.0, 2.0)], vec![v1_of(1.0, "1", 1.0), v1_of(2.0, "2", 2.0)]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"match",null,[["result","match","1","1",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",1,1,NUM]]],
                ["P1","FXA",1,"match",null,[["result","match","2","2",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",2,2,NUM]]]
            ])
        );
        assert!(d.passed());
    }

    /// Pinned from today's code (the commit before this fix), as the plan's row asks: v1's extra
    /// row is an overflow row, forgiven, after the pair.
    #[test]
    fn v1_with_more_rows_pairs_as_before() {
        let d = run(&[run_of(1.0, 5.0)], vec![v1_of(1.0, "4", 4.0), v1_of(2.0, "5", 5.0)]);
        let overflow = "v1 multi-occurrence overflow row (DISA stored single final value)";
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"match",null,[["result","match","5","5",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",5,5,NUM]]],
                ["P1","FXA",1,"match",overflow,[["result","match",null,"4",overflow],["observation_desc","match",null,"FXA",overflow],["numeric_value","match",null,4,overflow]]]
            ])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":2,"observations_match":2,"observations_mismatch":0,"observations_only_disa":0,"observations_only_v1":0,"fields_total":6,"fields_match":6,"fields_mismatch":0,"fields_only_disa":0,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    /// Both pairings fail: 6 is neither 4.1 nor 5.2. The main pairing stands, byte for byte as the
    /// tool pairs: v1's row meets the first run (no match, so the first unused row), and the
    /// latest run stands alone with no reason. Before ruling P15 this test pinned the latest
    /// pairing (4.1 alone with the earlier-row reason, 5.2 against 6).
    #[test]
    fn a_latest_run_that_differs_still_fails() {
        let d = run(&[run_of(1.0, 4.1), run_of(2.0, 5.2)], vec![v1_of(1.0, "6", 6.0)]);
        let differs = "string differs (no substring overlap)";
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"mismatch",null,[["result","mismatch","4.1","6",differs],["observation_desc","match","FXA","FXA",null],["numeric_value","mismatch",4.1,6,differs]]],
                ["P1","FXA",1,"only_disa",null,[["result","only_disa","5.2",null,null],["observation_desc","only_disa","FXA",null,null],["numeric_value","only_disa",5.2,null,null]]]
            ])
        );
        assert!(!d.passed());
    }

    /// Ruling P15, shape A (made-up values): a coded comment held twice in one panel iteration,
    /// at places 25 and 26, and v1 holding one row equal to the first. The main pairing meets v1's
    /// row with the first and passes, so it stands; the latest pairing would meet it with the
    /// second, a mismatch. Worked out by hand: `result` and `coded_value` both have the candidates
    /// "Yes", "ZY" on each side and match on "Yes"; the numeric and text fields are empty on the
    /// source side and left out; the second row stands alone with no reason.
    #[test]
    fn two_rows_of_one_iteration_with_v1_holding_the_first_pair_as_before() {
        let kept = [obs("P1", 25, "FXC", 3, ObsValue::Text("Yes".into()), "ZY", None), obs("P1", 26, "FXC", 3, ObsValue::Text("No".into()), "ZN", None)];
        let mut v = v1("P1", 1.0, 1.0, "FXC", Some("Yes"));
        v.coded_value = Some("ZY".into());
        let d = run(&kept, vec![v]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXC",0,"match",null,[["result","match","Yes","Yes",null],["observation_desc","match","FXC","FXC",null],["coded_value","match","Yes","Yes",null]]],
                ["P1","FXC",1,"only_disa",null,[["result","only_disa","No",null,null],["observation_desc","only_disa","FXC",null,null],["coded_value","only_disa","No",null,null]]]
            ])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":2,"observations_match":1,"observations_mismatch":0,"observations_only_disa":1,"observations_only_v1":0,"fields_total":6,"fields_match":3,"fields_mismatch":0,"fields_only_disa":3,"fields_only_v1":0})
        );
        assert!(d.passed());
        assert_eq!(d.observations[0].source.as_ref().map(|o| o.order_index), Some(25));
    }

    /// Ruling P15, shape A as the real request had it (made-up values): the second row's `result`
    /// matches v1, through its parameter description, and only its coded value differs. v1 holds
    /// one row, "Yes" with the code "ZY", equal to the first row. The latest pairing would meet it
    /// with the second row and give a `coded_value` mismatch alone ("No", "ZN" against "Yes",
    /// "ZY"; `result` matches on the description "Yes", `observation_desc` on the code). The main
    /// pairing meets it with the first row, matches on everything, and stands. Worked out by
    /// hand, and the second row alone against the same v1 row shows what the latest pairing gives.
    #[test]
    fn a_second_row_that_differs_only_in_its_coded_value_pairs_as_before() {
        let first = obs("P1", 25, "FXC", 3, ObsValue::Text("Yes".into()), "ZY", None);
        let second = obs("P1", 26, "FXC", 3, ObsValue::Text("No".into()), "ZN", Some("Yes"));
        let v1_row = || {
            let mut v = v1("P1", 1.0, 1.0, "FXC", Some("Yes"));
            v.coded_value = Some("ZY".into());
            v
        };
        // What the latest pairing would give: the second row against v1's row.
        let alone = run(std::slice::from_ref(&second), vec![v1_row()]);
        let by_field: Vec<(String, String)> = alone.observations[0].fields.iter().map(|f| (f.field.to_string(), format!("{:?}", f.status))).collect();
        assert_eq!(
            by_field,
            [("result", "Match"), ("observation_desc", "Match"), ("coded_value", "Mismatch")].map(|(a, b)| (a.to_string(), b.to_string()))
        );
        assert!(!alone.passed());
        // The two rows, as the check pairs them: the first meets v1's row, the second stands alone.
        let d = run(&[first, second], vec![v1_row()]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXC",0,"match",null,[["result","match","Yes","Yes",null],["observation_desc","match","FXC","FXC",null],["coded_value","match","Yes","Yes",null]]],
                ["P1","FXC",1,"only_disa",null,[["result","only_disa","No",null,null],["observation_desc","only_disa","Yes",null,null],["coded_value","only_disa","No",null,null]]]
            ])
        );
        assert!(d.passed());
        assert_eq!(d.observations[0].source.as_ref().map(|o| o.order_index), Some(25));
    }

    /// Ruling P15, shape B (made-up values): one row in panel iteration 1 (type 2, Accounting) and
    /// one in iteration 5 (type 1, Real/Integer), and v1 holding one row equal to the earlier. The
    /// main pairing meets it with the earlier and passes, so it stands; the latest pairing would
    /// give a `result` and `numeric_value` mismatch (30 against 12).
    #[test]
    fn two_iterations_with_v1_holding_the_earlier_pair_as_before() {
        let mut first = obs("P1", 0, "FXN", 2, ObsValue::Number(12.0), "", None);
        first.panel_index = 1.0;
        let mut fifth = obs("P1", 0, "FXN", 1, ObsValue::Number(30.0), "", None);
        fifth.panel_index = 5.0;
        let mut v = v1("P1", 1.0, 1.0, "FXN", Some("12"));
        v.si_value = Some(12.0);
        let d = run(&[fifth, first], vec![v]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXN",0,"match",null,[["result","match","12","12",NUM],["observation_desc","match","FXN","FXN",null],["numeric_value","match",12,12,NUM]]],
                ["P1","FXN",1,"only_disa",null,[["result","only_disa","30",null,null],["observation_desc","only_disa","FXN",null,null],["numeric_value","only_disa",30,null,null]]]
            ])
        );
        assert!(d.passed());
        assert_eq!(d.observations[0].source.as_ref().map(|o| o.panel_index), Some(1.0));
    }

    /// Where both pairings match, the main pairing stands: the latest pairing is tried only where
    /// the main pairing leaves a pair that is not a match.
    #[test]
    fn where_the_main_pairing_matches_it_stands() {
        let d = run(&[run_of(1.0, 5.0), run_of(2.0, 5.0)], vec![v1_of(1.0, "5", 5.0)]);
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXA",0,"match",null,[["result","match","5","5",NUM],["observation_desc","match","FXA","FXA",null],["numeric_value","match",5,5,NUM]]],
                ["P1","FXA",1,"only_disa",null,[["result","only_disa","5",null,null],["observation_desc","only_disa","FXA",null,null],["numeric_value","only_disa",5,null,null]]]
            ])
        );
        assert!(d.passed());
    }

    /// A gated bucket whose earlier run is a below-detection zero keeps the synthesised status, as
    /// today; nothing else in it moves.
    #[test]
    fn an_earlier_below_detection_zero_stays_synthesised() {
        let mut zero = obs("VLP", 1, "HIVTL", 1, ObsValue::Number(0.0), "", None);
        zero.panel_index = 1.0;
        let mut later = obs("VLP", 1, "HIVTL", 1, ObsValue::Number(5.0), "", None);
        later.panel_index = 2.0;
        let mut comment = obs("VLP", 0, "SCOM", 3, ObsValue::Text("x".into()), "TLINT", None);
        comment.panel_index = 2.0;
        let mut v = v1("VLP", 1.0, 2.0, "HIVTL", Some("5"));
        v.si_value = Some(5.0);
        let d = run(&[comment, zero, later], vec![v]);
        let syn = "DISA below-detection zero; v1 dropped per SCOM";
        let hivtl: Vec<Value> = rows(&d).as_array().unwrap().iter().filter(|r| r[1] == "HIVTL").cloned().collect();
        assert_eq!(
            Value::Array(hivtl),
            json!([
                ["VLP","HIVTL",0,"match",null,[["result","match","0",null,syn],["observation_desc","match","HIVTL",null,syn],["numeric_value","match",0,null,syn]]],
                ["VLP","HIVTL",1,"match",null,[["result","match","5","5",NUM],["observation_desc","match","HIVTL","HIVTL",null],["numeric_value","match",5,5,NUM]]]
            ])
        );
    }

    // ---- format marks set aside in a text line (`format-marks`) ----
    //
    // One panel and parameter, P1/FXT01, a text result of type 5 and v1 rows with only a reported
    // text. Expected rows worked out by hand from the five field definitions, `loose_multi_candidate`
    // on the stored text, then `marks_aside_match` where that is no match: the numeric and coded
    // fields are empty on both sides and left out; `result` and `text_value` each have one
    // candidate a side; the description is the code.

    const DIFFERS: &str = "string differs (no substring overlap)";
    const ASIDE: &str = "equal once format marks are set aside";

    /// A kept text line of P1/FXT01 at place `order_index`.
    fn line(order_index: usize, s: &str) -> Obs {
        obs("P1", order_index, "FXT01", 5, ObsValue::Text(s.into()), "", None)
    }

    /// One line against one v1 row: the rows of the tool form.
    fn one_line(source: &str, v1_text: &str) -> ResultDiff {
        run(&[line(0, source)], vec![v1("P1", 1.0, 1.0, "FXT01", Some(v1_text))])
    }

    #[test]
    fn a_mark_inside_a_line_is_set_aside() {
        let d = one_line("Smear ^Bnegative^S for cells", "Smear negative for cells");
        // Printed as stored, marks and all. No match on the stored text; equal once the marks are
        // set aside, and the reason says so.
        let s = "Smear ^Bnegative^S for cells";
        let v = "Smear negative for cells";
        assert_eq!(
            rows(&d),
            json!([["P1","FXT01",0,"match",null,[["result","match",s,v,ASIDE],["observation_desc","match","FXT01","FXT01",null],["text_value","match",s,v,ASIDE]]]])
        );
        assert_eq!(
            summary(&d),
            json!({"observations_total":1,"observations_match":1,"observations_mismatch":0,"observations_only_disa":0,"observations_only_v1":0,"fields_total":3,"fields_match":3,"fields_mismatch":0,"fields_only_disa":0,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    /// The tool passed this line already, as v1's text is inside the source's: the stored text
    /// matches first, so the row is the tool's, reason and all.
    #[test]
    fn a_mark_at_the_start_still_matches() {
        let d = one_line("^BDiagnosis", "Diagnosis");
        let sub = "substring match";
        assert_eq!(
            rows(&d),
            json!([["P1","FXT01",0,"match",null,[["result","match","^BDiagnosis","Diagnosis",sub],["observation_desc","match","FXT01","FXT01",null],["text_value","match","^BDiagnosis","Diagnosis",sub]]]])
        );
        assert!(d.passed());
    }

    /// A match on the stored text that setting the mark aside would break still matches: the
    /// stored text is tried first. Without the mark, "xy" holds no "by".
    #[test]
    fn a_match_on_the_stored_text_stands_where_the_marks_would_break_it() {
        let d = one_line("X^BY", "by");
        let sub = "substring match";
        assert_eq!(
            rows(&d),
            json!([["P1","FXT01",0,"match",null,[["result","match","X^BY","by",sub],["observation_desc","match","FXT01","FXT01",null],["text_value","match","X^BY","by",sub]]]])
        );
        assert!(d.passed());
    }

    #[test]
    fn only_the_three_marks_are_set_aside() {
        let d = one_line("Grade ^X two", "Grade two");
        assert_eq!(
            rows(&d),
            json!([["P1","FXT01",0,"mismatch",null,[["result","mismatch","Grade ^X two","Grade two",DIFFERS],["observation_desc","match","FXT01","FXT01",null],["text_value","mismatch","Grade ^X two","Grade two",DIFFERS]]]])
        );
        assert!(!d.passed());
    }

    /// v1's "23" reads as a number, so it is no text value: the source's text is only in the source
    /// there. A caret alone is text, so "2^3" is not "23".
    #[test]
    fn a_caret_alone_is_text() {
        let d = one_line("2^3", "23");
        assert_eq!(
            rows(&d),
            json!([["P1","FXT01",0,"mismatch",null,[["result","mismatch","2^3","23",DIFFERS],["observation_desc","match","FXT01","FXT01",null],["text_value","only_disa","2^3",null,null]]]])
        );
        assert!(!d.passed());
    }

    #[test]
    fn text_that_differs_still_fails() {
        let d = one_line("^BBenign", "Malignant");
        assert_eq!(
            rows(&d),
            json!([["P1","FXT01",0,"mismatch",null,[["result","mismatch","^BBenign","Malignant",DIFFERS],["observation_desc","match","FXT01","FXT01",null],["text_value","mismatch","^BBenign","Malignant",DIFFERS]]]])
        );
        assert!(!d.passed());
    }

    /// The first pairing reads the stored text, as the tool's does. The first line matches no v1
    /// row on its stored text and takes the first one, as in the tool; the second takes the other.
    /// Neither pair matches with the marks set aside either, so that pairing fails. Before
    /// `pairs-marks-aside` this test pinned it. Now the bucket is paired again with the marks set
    /// aside in the match test: the first line meets `Smear negative` and the second `Smear
    /// positive`, both match, and the bucket takes that pairing.
    #[test]
    fn the_first_pairing_reads_the_stored_text_and_the_marks_aside_pairing_follows() {
        let d = run(
            &[line(0, "Smear ^Bnegative"), line(1, "Smear positive")],
            vec![v1("P1", 1.0, 1.0, "FXT01", Some("Smear positive")), v1("P1", 1.0, 2.0, "FXT01", Some("Smear negative"))],
        );
        let (s1, s2, p, n) = ("Smear ^Bnegative", "Smear positive", "Smear positive", "Smear negative");
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXT01",0,"match",null,[["result","match",s1,n,ASIDE],["observation_desc","match","FXT01","FXT01",null],["text_value","match",s1,n,ASIDE]]],
                ["P1","FXT01",1,"match",null,[["result","match",s2,p,null],["observation_desc","match","FXT01","FXT01",null],["text_value","match",s2,p,null]]]
            ])
        );
        let obx: Vec<Option<f64>> = d.observations.iter().map(|o| o.v1.as_ref().and_then(|v| v.obx_set_id)).collect();
        assert_eq!(obx, vec![Some(2.0), Some(1.0)]);
        assert!(d.passed());
    }

    /// The review's shape, made-up values: a line opening with a mark is inside an earlier v1 line
    /// once the mark is set aside. The tool pairs it with v1's second row ("cells" is inside
    /// "^bcells") and the other line with the first, and passes. So does the plugin.
    #[test]
    fn a_marked_line_inside_an_earlier_v1_line_passes_as_in_the_tool() {
        let d = run(
            &[line(0, "^BCells"), line(1, "Seen in smear")],
            vec![v1("P1", 1.0, 1.0, "FXT01", Some("Cells seen in smear")), v1("P1", 1.0, 2.0, "FXT01", Some("Cells"))],
        );
        let sub = "substring match";
        assert_eq!(
            rows(&d),
            json!([
                ["P1","FXT01",0,"match",null,[["result","match","^BCells","Cells",sub],["observation_desc","match","FXT01","FXT01",null],["text_value","match","^BCells","Cells",sub]]],
                ["P1","FXT01",1,"match",null,[["result","match","Seen in smear","Cells seen in smear",sub],["observation_desc","match","FXT01","FXT01",null],["text_value","match","Seen in smear","Cells seen in smear",sub]]]
            ])
        );
        let obx: Vec<Option<f64>> = d.observations.iter().map(|o| o.v1.as_ref().and_then(|v| v.obx_set_id)).collect();
        assert_eq!(obx, vec![Some(2.0), Some(1.0)]);
        assert!(d.passed());
    }

    /// Only a text line (type 5 or 6) has its marks set aside, and only on the source side.
    #[test]
    fn a_mark_is_set_aside_only_in_a_text_line_and_only_on_the_source_side() {
        // A coded result (type 4) holding a mark is compared as it is.
        let coded = run(&[obs("P1", 0, "FXC01", 4, ObsValue::Text("^BPositive".into()), "", None)], vec![v1("P1", 1.0, 1.0, "FXC01", Some("Positive"))]);
        assert_eq!(rows(&coded)[0][5][0], json!(["result", "match", "^BPositive", "Positive", "substring match"]));
        // A mark in v1's text is not set aside: "Smear" is inside "^BSmear" only as it stands.
        let v1_mark = one_line("Smear negative", "Smear ^Bnegative");
        assert_eq!(rows(&v1_mark)[0][5][0], json!(["result", "mismatch", "Smear negative", "Smear ^Bnegative", DIFFERS]));
        // A line of marks only is empty once they are set aside: no second match, the stored
        // text's answer stands.
        let marks_only = one_line("^B^S", "x");
        assert_eq!(rows(&marks_only)[0][5][0], json!(["result", "mismatch", "^B^S", "x", DIFFERS]));
        // Inside a substring, as found: the reason names both.
        let inside = one_line("Smear ^Bneg", "Smear negative today");
        assert_eq!(rows(&inside)[0][5][0], json!(["result", "match", "Smear ^Bneg", "Smear negative today", "substring match once format marks are set aside"]));
        // A graphic result (type 6) is a text line too.
        let graphic = run(&[obs("P1", 0, "FXT01", 6, ObsValue::Text("A ^Ibig^S one".into()), "", None)], vec![v1("P1", 1.0, 1.0, "FXT01", Some("A big one"))]);
        assert!(graphic.passed());
    }

    // ---- the pairing of text lines with the format marks set aside (`pairs-marks-aside`) ----
    //
    // One panel and parameter, P1/FXT01, text lines of type 5 and v1 rows of one OBX with sub ids
    // 1, 2, ... and only a reported text, as `line` and `one_line` above. Expected rows worked out
    // by hand: `align_bucket` on the stored text first; where that leaves a v1 row not a match and
    // the latest-rows pairing does not apply or fails, `align_bucket` again with the marks set aside
    // in its match test, taken only when every v1 row then matches. Each pair's fields as in the
    // format-marks tests: `result` and `text_value` with one candidate a side, the description the
    // code, the numeric and coded fields empty on both sides and left out.

    /// v1's text line at sub id `sub` of P1/FXT01.
    fn v1_line(sub: f64, text: &str) -> V1Obs {
        let mut v = v1("P1", 1.0, 1.0, "FXT01", Some(text));
        v.obx_sub_id = Some(sub);
        v
    }

    /// The bucket of the lines `source`, in order, against v1's lines `v1_texts`, by sub id.
    fn lines(source: &[&str], v1_texts: &[&str]) -> ResultDiff {
        let kept: Vec<Obs> = source.iter().enumerate().map(|(j, s)| line(j, s)).collect();
        run(&kept, v1_texts.iter().enumerate().map(|(k, t)| v1_line((k + 1) as f64, t)).collect())
    }

    /// One row of a line paired with a v1 line, as `rows` prints it.
    fn paired(i: usize, s: &str, v: &str, status: &str, reason: Option<&str>) -> Value {
        json!(["P1","FXT01",i,status,null,[["result",status,s,v,reason],["observation_desc","match","FXT01","FXT01",null],["text_value",status,s,v,reason]]])
    }

    /// The sub id of the v1 line each row holds, in row order.
    fn subs(d: &ResultDiff) -> Vec<Option<f64>> {
        d.observations.iter().map(|o| o.v1.as_ref().and_then(|v| v.obx_sub_id)).collect()
    }

    /// `^BBeta` already matches `Beta` on the stored text ("beta" is inside "^bbeta"), so today's
    /// pairing passes and stands.
    #[test]
    fn a_marked_line_keeps_its_own_v1_line() {
        let d = lines(&["Alpha", "^BBeta", "Gamma", "Delta"], &["Alpha", "Beta", "Gamma", "Delta"]);
        let sub = Some("substring match");
        assert_eq!(
            rows(&d),
            json!([
                paired(0, "Alpha", "Alpha", "match", None),
                paired(1, "^BBeta", "Beta", "match", sub),
                paired(2, "Gamma", "Gamma", "match", None),
                paired(3, "Delta", "Delta", "match", None)
            ])
        );
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0), Some(3.0), Some(4.0)]);
        assert_eq!(
            summary(&d),
            json!({"observations_total":4,"observations_match":4,"observations_mismatch":0,"observations_only_disa":0,"observations_only_v1":0,"fields_total":12,"fields_match":12,"fields_mismatch":0,"fields_only_disa":0,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    #[test]
    fn a_marked_first_line_keeps_its_own() {
        let d = lines(&["^BAlpha", "Beta"], &["Alpha", "Beta"]);
        assert_eq!(rows(&d), json!([paired(0, "^BAlpha", "Alpha", "match", Some("substring match")), paired(1, "Beta", "Beta", "match", None)]));
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0)]);
        assert!(d.passed());
    }

    #[test]
    fn equal_lines_once_marks_are_aside_use_each_v1_row_once() {
        let d = lines(&["^BSame", "Same"], &["Same", "Same"]);
        assert_eq!(rows(&d), json!([paired(0, "^BSame", "Same", "match", Some("substring match")), paired(1, "Same", "Same", "match", None)]));
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0)]);
        assert!(d.passed());
    }

    /// The marks-aside pairing uses each v1 row once, where v1 holds two equal lines. Today's
    /// pairing: `Beta ^Bone` matches neither `Beta one` but holds "bone", so it takes v1's third
    /// line, `Bone`; `Beta one` takes the first; `Bone` matches the second `Beta one` neither
    /// way and is left it, a mismatch. No latest rows (as many source rows as v1's). With the
    /// marks set aside `Beta ^Bone` equals the first `Beta one` and takes it, `Beta one` takes
    /// the second, and `Bone` takes `Bone`: every row a match, so that pairing wins.
    #[test]
    fn the_marks_aside_pairing_uses_each_of_two_equal_v1_lines_once() {
        let d = lines(&["Beta ^Bone", "Beta one", "Bone"], &["Beta one", "Beta one", "Bone"]);
        assert_eq!(
            rows(&d),
            json!([
                paired(0, "Beta ^Bone", "Beta one", "match", Some(ASIDE)),
                paired(1, "Beta one", "Beta one", "match", None),
                paired(2, "Bone", "Bone", "match", None)
            ])
        );
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0), Some(3.0)]);
        assert!(d.passed());
    }

    #[test]
    fn a_bucket_that_passes_today_is_not_touched() {
        let d = lines(&["Alpha", "Beta"], &["Alpha", "Beta"]);
        assert_eq!(rows(&d), json!([paired(0, "Alpha", "Alpha", "match", None), paired(1, "Beta", "Beta", "match", None)]));
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0)]);
        assert_eq!(
            summary(&d),
            json!({"observations_total":2,"observations_match":2,"observations_mismatch":0,"observations_only_disa":0,"observations_only_v1":0,"fields_total":6,"fields_match":6,"fields_mismatch":0,"fields_only_disa":0,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    /// `^BBeta` is not `Other`, with or without its mark: no pairing makes every v1 row a match, so
    /// today's pairing stands.
    #[test]
    fn a_line_that_differs_still_fails() {
        let d = lines(&["Alpha", "^BBeta"], &["Alpha", "Other"]);
        assert_eq!(rows(&d), json!([paired(0, "Alpha", "Alpha", "match", None), paired(1, "^BBeta", "Other", "mismatch", Some(DIFFERS))]));
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0)]);
        assert!(!d.passed());
    }

    /// A marks-aside pairing that differs from today's and still fails is not taken. Today's:
    /// `Beta ^Bone` holds "bone" and takes v1's `Bone`, a match; `Gamma` is left `Beta one`, a
    /// mismatch. With the marks aside `Beta ^Bone` takes `Beta one` and `Gamma` is left `Bone`, a
    /// mismatch too. So today's pairing stands, byte for byte.
    #[test]
    fn a_marks_aside_pairing_that_still_fails_is_not_taken() {
        let d = lines(&["Beta ^Bone", "Gamma"], &["Beta one", "Bone"]);
        assert_eq!(rows(&d), json!([paired(0, "Beta ^Bone", "Bone", "match", Some("substring match")), paired(1, "Gamma", "Beta one", "mismatch", Some(DIFFERS))]));
        assert_eq!(subs(&d), vec![Some(2.0), Some(1.0)]);
        assert!(!d.passed());
    }

    /// Three lines of one run against two v1 lines. Today's pairing: `Beta ^Bone` holds "bone", so
    /// it takes v1's `Bone`, and `Bone` is left v1's `Beta one`, a mismatch. The latest-rows
    /// pairing (the last two lines against v1's two) makes both v1 rows a match, and so would the
    /// marks-aside pairing (`Beta ^Bone` with `Beta one`, `Bone` with `Bone`, the third line alone).
    /// The latest rows are tried first, so they win. The numeric P15 case stands as today.
    #[test]
    fn the_latest_rows_pairing_still_wins_where_it_fits() {
        let d = lines(&["Beta ^Bone", "Bone", "Beta one"], &["Beta one", "Bone"]);
        let lone = |i: usize, s: &str| {
            json!(["P1","FXT01",i,"only_disa",EARLIER,[["result","only_disa",s,null,EARLIER],["observation_desc","only_disa","FXT01",null,EARLIER],["text_value","only_disa",s,null,EARLIER]]])
        };
        assert_eq!(rows(&d), json!([lone(0, "Beta ^Bone"), paired(1, "Bone", "Bone", "match", None), paired(2, "Beta one", "Beta one", "match", None)]));
        assert_eq!(subs(&d), vec![None, Some(2.0), Some(1.0)]);
        assert!(d.passed());
        // The P15 case of `v1_with_one_row_meets_the_latest_run`, as today.
        let n = run(&[run_of(1.0, 4.1), run_of(2.0, 5.2)], vec![v1_of(1.0, "5.2", 5.2)]);
        assert_eq!(n.observations[0].reason.as_deref(), Some(EARLIER));
        assert_eq!(n.observations[1].source.as_ref().map(|o| o.panel_index), Some(2.0));
        assert!(n.passed());
    }

    /// Where the latest-rows pairing applies and fails, the marks-aside pairing is tried after it.
    /// Three lines against two: today's pairing gives `Beta ^Bone` v1's `Bone` (it holds "bone")
    /// and `Bone` v1's `Beta one`, a mismatch; the latest rows give `Bone` v1's `Bone` and `Extra`
    /// v1's `Beta one`, a mismatch; the marks aside give `Beta ^Bone` v1's `Beta one` and `Bone`
    /// v1's `Bone`, with `Extra` alone (no earlier-row reason: it is not the latest-rows pairing).
    #[test]
    fn the_marks_aside_pairing_follows_a_latest_rows_pairing_that_fails() {
        let d = lines(&["Beta ^Bone", "Bone", "Extra"], &["Beta one", "Bone"]);
        let lone = json!(["P1","FXT01",2,"only_disa",null,[["result","only_disa","Extra",null,null],["observation_desc","only_disa","FXT01",null,null],["text_value","only_disa","Extra",null,null]]]);
        assert_eq!(rows(&d), json!([paired(0, "Beta ^Bone", "Beta one", "match", Some(ASIDE)), paired(1, "Bone", "Bone", "match", None), lone]));
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0), None]);
        assert!(d.passed());
    }

    /// The real shape (made-up words): five lines, the second holds a mark. On the stored text
    /// `Beta ^Bone` does not match its own `Beta one` but holds v1's third line, `Bone`, so it takes
    /// it; `Bone` then takes v1's fourth, `Bone again`, which holds it; `Bone again` is left v1's
    /// `Beta one`, a mismatch. With the marks set aside each line meets its own v1 line, all five
    /// match, and the bucket takes that pairing.
    #[test]
    fn a_marked_line_that_shifts_the_lines_after_it_pairs_with_the_marks_aside() {
        let d = lines(&["Alpha", "Beta ^Bone", "Bone", "Bone again", "Epsilon"], &["Alpha", "Beta one", "Bone", "Bone again", "Epsilon"]);
        assert_eq!(
            rows(&d),
            json!([
                paired(0, "Alpha", "Alpha", "match", None),
                paired(1, "Beta ^Bone", "Beta one", "match", Some(ASIDE)),
                paired(2, "Bone", "Bone", "match", None),
                paired(3, "Bone again", "Bone again", "match", None),
                paired(4, "Epsilon", "Epsilon", "match", None)
            ])
        );
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0), Some(3.0), Some(4.0), Some(5.0)]);
        assert_eq!(
            summary(&d),
            json!({"observations_total":5,"observations_match":5,"observations_mismatch":0,"observations_only_disa":0,"observations_only_v1":0,"fields_total":15,"fields_match":15,"fields_mismatch":0,"fields_only_disa":0,"fields_only_v1":0})
        );
        assert!(d.passed());
    }

    // ---- v1's yen sign read as a backslash, and runs of spaces as one (`yen-and-spaces`) ----
    //
    // One text line of P1/FXT01 against one v1 row, as `one_line` above. `\` is U+005C and `¥`
    // U+00A5. Expected rows worked out by hand: `loose_multi_candidate` on the stored text, then the
    // marks set aside (`marks_aside_match`), then, on that, v1's yen sign read as a backslash and
    // each run of two or more spaces read as one (`yen_and_spaces_aside`), by `string_ci_loose`. The
    // printed values are as stored. The numeric and coded fields are empty on both sides and left
    // out.

    const YEN: &str = "equal once a yen sign or a run of spaces is set aside";

    /// One line against one v1 row, every field of it with `status` and `reason`, as `rows` prints it.
    fn one_row(s: &str, v: &str, status: &str, reason: Option<&str>) -> Value {
        json!([["P1","FXT01",0,status,null,[["result",status,s,v,reason],["observation_desc","match","FXT01","FXT01",null],["text_value",status,s,v,reason]]]])
    }

    #[test]
    fn a_yen_sign_in_v1_is_a_backslash() {
        let d = one_line("1\\2", "1\u{a5}2");
        assert_eq!(rows(&d), one_row("1\\2", "1\u{a5}2", "match", Some(YEN)));
        assert!(d.passed());
    }

    #[test]
    fn a_trailing_yen_and_space_in_v1() {
        // The clinical-info shape: the yen sign is v1's last character and a space follows it, which
        // the fold trims. Printed as stored, the space too.
        let d = one_line("Word\\", "Word\u{a5} ");
        assert_eq!(rows(&d), one_row("Word\\", "Word\u{a5} ", "match", Some(YEN)));
        assert!(d.passed());
    }

    #[test]
    fn a_yen_sign_in_the_source_is_not_a_backslash() {
        let d = one_line("1\u{a5}2", "1\\2");
        assert_eq!(rows(&d), one_row("1\u{a5}2", "1\\2", "mismatch", Some(DIFFERS)));
        assert!(!d.passed());
    }

    #[test]
    fn runs_of_spaces_are_one_space() {
        let d = one_line("a   b  c", "a b c");
        assert_eq!(rows(&d), one_row("a   b  c", "a b c", "match", Some(YEN)));
        assert!(d.passed());
    }

    #[test]
    fn runs_of_spaces_in_v1_too() {
        let d = one_line("a b", "a   b");
        assert_eq!(rows(&d), one_row("a b", "a   b", "match", Some(YEN)));
        assert!(d.passed());
    }

    /// Pinned from the code before this change (task-4-red-rust.txt): the whole result level of
    /// the tool form, as a string.
    #[test]
    fn a_match_as_stored_is_not_touched() {
        let d = one_line("a b", "a b");
        assert_eq!(rows(&d), one_row("a b", "a b", "match", None));
        assert_eq!(serde_json::to_string(&d.to_toolchain_json()).unwrap(), PINNED_A_B);
    }

    const PINNED_A_B: &str = r#"{"observations":[{"disa":{"is_resulted":true,"order_index":0,"panel_code":"P1","panel_index":1,"param_code":"FXT01","param_desc":null,"type":"\u0005","type_name":"Text","value":"a b"},"fields":[{"disa":"a b","field":"result","openldr_v1":"a b","status":"match"},{"disa":"FXT01","field":"observation_desc","openldr_v1":"FXT01","status":"match"},{"disa":"a b","field":"text_value","openldr_v1":"a b","status":"match"}],"occurrence":0,"openldr_v1":{"abnormal_flag":null,"coded_value":null,"obr_set_id":1,"obx_set_id":1,"obx_sub_id":1,"panel_code":"P1","param_code":"FXT01","param_desc":null,"result_type":null,"rpt_range":null,"rpt_result":"a b","si_units":null,"si_value":null},"panel_code":"P1","param_code":"FXT01","status":"match"}],"summary":{"fields_match":3,"fields_mismatch":0,"fields_only_disa":0,"fields_only_v1":0,"fields_total":3,"observations_match":1,"observations_mismatch":0,"observations_only_disa":0,"observations_only_v1":0,"observations_total":1}}"#;

    #[test]
    fn another_character_is_still_a_mismatch() {
        let d = one_line("a?b", "a\u{ba}b");
        assert_eq!(rows(&d), one_row("a?b", "a\u{ba}b", "mismatch", Some(DIFFERS)));
        assert!(!d.passed());
    }

    #[test]
    fn a_marked_line_with_a_yen_sign() {
        // No match as stored, none with the mark set aside; with the mark set aside and v1's yen
        // read as a backslash, `1\2` against `1\2`.
        let d = one_line("^B1\\2", "1\u{a5}2");
        assert_eq!(rows(&d), one_row("^B1\\2", "1\u{a5}2", "match", Some(YEN)));
        assert!(d.passed());
    }

    /// The yen try reaches every loose result text (catalogue A25): the `result` field of a line
    /// that is no text line takes the yen sign and the spaces too, on its stored text (no marks
    /// are set aside there). A short-text result (type 4)
    /// whose text holds a backslash, against v1's text with a yen sign there: `result` matches once
    /// read; the description matches on the code; `coded_value` is the source's text against no v1
    /// code, so only in the source; `text_value` is empty on the source side and left out. The row
    /// is then only in the source, which does not fail the check.
    #[test]
    fn a_yen_sign_is_read_in_a_result_that_is_not_a_text_line() {
        let short = run(&[obs("P1", 0, "FXC01", 4, ObsValue::Text("1\\2".into()), "", None)], vec![v1("P1", 1.0, 1.0, "FXC01", Some("1\u{a5}2"))]);
        assert_eq!(
            rows(&short),
            json!([["P1","FXC01",0,"only_disa",null,[["result","match","1\\2","1\u{a5}2",YEN],["observation_desc","match","FXC01","FXC01",null],["coded_value","only_disa","1\\2",null,null]]]])
        );
        assert!(short.passed());
        // A runs-of-spaces result of a coded comment (type 3), likewise.
        let coded = run(&[obs("P1", 0, "FXC01", 3, ObsValue::Text("Seen  here".into()), "", None)], vec![v1("P1", 1.0, 1.0, "FXC01", Some("Seen here"))]);
        assert_eq!(rows(&coded)[0][5][0], json!(["result", "match", "Seen  here", "Seen here", YEN]));
        // The source holds the yen sign and v1 the backslash: still a mismatch.
        let back = run(&[obs("P1", 0, "FXC01", 4, ObsValue::Text("1\u{a5}2".into()), "", None)], vec![v1("P1", 1.0, 1.0, "FXC01", Some("1\\2"))]);
        assert_eq!(
            rows(&back),
            json!([["P1","FXC01",0,"mismatch",null,[["result","mismatch","1\u{a5}2","1\\2",DIFFERS],["observation_desc","match","FXC01","FXC01",null],["coded_value","only_disa","1\u{a5}2",null,null]]]])
        );
        assert!(!back.passed());
        // A substring once the runs are one space, with the reason that says both.
        let inside = one_line("Big  cells", "Seen: big cells, many");
        assert_eq!(rows(&inside)[0][5][0], json!(["result", "match", "Big  cells", "Seen: big cells, many", "substring match once a yen sign or a run of spaces is set aside"]));
    }

    /// The pairing's match test reads the stored text and the marks only, never the yen
    /// sign or the spaces. Today's pairing gives `1\2` v1's first line, `Same`, and `Same` the
    /// second, `1¥2`; neither pair matches, with or without the yen read as a backslash. The other
    /// two attempts give the same pairing or do not apply, so it stands and fails.
    #[test]
    fn the_pairing_does_not_read_a_yen_sign_as_a_backslash() {
        let d = lines(&["1\\2", "Same"], &["Same", "1\u{a5}2"]);
        assert_eq!(rows(&d), json!([paired(0, "1\\2", "Same", "mismatch", Some(DIFFERS)), paired(1, "Same", "1\u{a5}2", "mismatch", Some(DIFFERS))]));
        assert_eq!(subs(&d), vec![Some(1.0), Some(2.0)]);
        assert!(!d.passed());
        // In its own place the line meets its own v1 line and matches there.
        let d = lines(&["Same", "1\\2"], &["Same", "1\u{a5}2"]);
        assert_eq!(rows(&d), json!([paired(0, "Same", "Same", "match", None), paired(1, "1\\2", "1\u{a5}2", "match", Some(YEN))]));
        assert!(d.passed());
    }

    /// Two runs of a line, v1 holds the latest. Today's pairing gives v1's line the first run,
    /// `Other`, a mismatch; the latest-rows pairing gives it the second, `1\2`, which matches once
    /// v1's yen is read as a backslash, so that pairing wins.
    #[test]
    fn a_latest_run_that_matches_once_the_yen_is_read_wins() {
        let mut first = line(0, "Other");
        let mut second = line(0, "1\\2");
        first.panel_index = 1.0;
        second.panel_index = 2.0;
        let d = run(&[first, second], vec![v1_line(1.0, "1\u{a5}2")]);
        let lone = json!(["P1","FXT01",0,"only_disa",EARLIER,[["result","only_disa","Other",null,EARLIER],["observation_desc","only_disa","FXT01",null,EARLIER],["text_value","only_disa","Other",null,EARLIER]]]);
        assert_eq!(rows(&d), json!([lone, paired(1, "1\\2", "1\u{a5}2", "match", Some(YEN))]));
        assert!(d.passed());
    }

    /// The other way: the yen try can keep today's pairing where the latest rows won before.
    /// Two runs of a line, `a  b` then `a b`, and v1 one line `a b`. Today's pairing gives v1's
    /// line the first run: no match as stored, but a match once each run of spaces is one, so
    /// every v1 row is a match and that pairing wins. The latest run stands alone, only in the
    /// source, with no reason. Without the yen try the latest rows would win (the first run
    /// alone with the earlier-row reason, the second an exact match). Both pass; the rows shown
    /// differ.
    #[test]
    fn an_earlier_run_that_matches_once_the_spaces_are_read_keeps_todays_pairing() {
        let mut first = line(0, "a  b");
        let mut second = line(0, "a b");
        first.panel_index = 1.0;
        second.panel_index = 2.0;
        let d = run(&[first, second], vec![v1_line(1.0, "a b")]);
        let lone = json!(["P1","FXT01",1,"only_disa",null,[["result","only_disa","a b",null,null],["observation_desc","only_disa","FXT01",null,null],["text_value","only_disa","a b",null,null]]]);
        assert_eq!(rows(&d), json!([paired(0, "a  b", "a b", "match", Some(YEN)), lone]));
        assert_eq!(subs(&d), vec![Some(1.0), None]);
        assert!(d.passed());
    }

    #[test]
    fn the_output_form_says_source() {
        let kept = [obs("VLP", 0, "SCOM", 3, ObsValue::Text("x".into()), "TLINT", None), obs("VLP", 1, "HIVTL", 1, ObsValue::Number(0.0), "", None)];
        let d = run(&kept, vec![]);
        let out = d.output_observations();
        let hivtl = out.iter().find(|o| o.param_code == "HIVTL").unwrap();
        assert_eq!(hivtl.status, "match");
        assert_eq!(hivtl.fields[0].reason.as_deref(), Some("source below-detection zero; v1 dropped per SCOM"));
        let scom = out.iter().find(|o| o.param_code == "SCOM").unwrap();
        assert_eq!(scom.status, "only_source");
        assert_eq!(scom.fields[0].status, "only_source");
        assert_eq!(scom.fields[0].source, json!("x"));
        assert_eq!(scom.v1, Value::Null);
    }
}
