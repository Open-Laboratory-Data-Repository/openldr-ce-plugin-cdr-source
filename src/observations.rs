//! The observation set: a request's results flattened into one list, with older runs of a panel
//! dropped. This is the toolchain's `flattenDisa`, `supersedePanelIterations` and
//! `detectDisaRejection` (`apps/cli/src/compare/result-mapping.ts`).

use crate::collate::js_locale_compare;
use crate::payload::{base_index, code_bases, obr_sets, order_count, order_of_base, run_keys};
use crate::request::{js_number, ItemValue, Request};
use crate::text::js_trim;
use serde_json::{json, Value};
use std::cmp::Ordering;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub enum ObsValue {
    Text(String),
    Number(f64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Obs {
    pub panel_code: String,
    pub panel_index: f64,
    pub datestamp: Option<String>,
    pub order_index: usize,
    pub param_code: String,
    pub param_desc: Option<String>,
    pub value: ObsValue,
    pub value_str: String,
    pub raw_value: String,
    pub type_char: char,
    pub resulted: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Superseded {
    pub panel_code: String,
    pub panel_index: f64,
    pub superseded_by: f64,
    pub observation_count: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rejection {
    pub rejected: bool,
    pub reason: Option<String>,
}

// ---- numbers ----

fn digits_value(digits: &str, radix: u32) -> Option<f64> {
    if digits.is_empty() {
        return Option::None;
    }
    // Exact while it fits 128 bits, then rounded once to a double, as JavaScript rounds.
    let mut exact: Option<u128> = Some(0);
    let mut approx = 0f64;
    for c in digits.chars() {
        let d = c.to_digit(radix)?;
        exact = exact.and_then(|v| v.checked_mul(radix as u128)).and_then(|v| v.checked_add(d as u128));
        approx = approx * radix as f64 + d as f64;
    }
    Some(exact.map_or(approx, |v| v as f64))
}

/// True for JavaScript's `StrDecimalLiteral` without the sign and without `Infinity`:
/// `1`, `1.`, `.5`, `1.5`, each with an optional exponent.
fn is_unsigned_decimal(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    let int = b.iter().take_while(|c| c.is_ascii_digit()).count();
    i += int;
    let mut frac = 0;
    if b.get(i) == Some(&b'.') {
        i += 1;
        frac = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        i += frac;
    }
    if int + frac == 0 {
        return false;
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let exp = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        if exp == 0 {
            return false;
        }
        i += exp;
    }
    i == b.len()
}

/// `parseNumber` at `result-mapping.ts:155-162`: JavaScript's `Number()` of the trimmed text,
/// finite only. Empty text is none.
pub fn parse_number(s: &str) -> Option<f64> {
    let t = js_trim(s);
    if t.is_empty() {
        return Option::None;
    }
    let lower = t.get(..2).map(str::to_ascii_lowercase);
    let n = match lower.as_deref() {
        Some("0x") => digits_value(&t[2..], 16)?,
        Some("0o") => digits_value(&t[2..], 8)?,
        Some("0b") => digits_value(&t[2..], 2)?,
        _ => {
            let unsigned = t.strip_prefix(['+', '-']).unwrap_or(t);
            if unsigned == "Infinity" {
                return Option::None;
            }
            if !is_unsigned_decimal(unsigned) {
                return Option::None;
            }
            t.parse::<f64>().ok()?
        }
    };
    if n.is_finite() {
        Some(n)
    } else {
        Option::None
    }
}

/// The significant digits and the power of ten of `{:e}` text: `5.78e2` gives ("578", 2).
fn sci_parts(s: &str) -> Option<(String, i32)> {
    let (m, e) = s.split_once('e')?;
    Some((m.chars().filter(|c| *c != '.').collect(), e.parse().ok()?))
}

/// Adds one unit in the last place of a digit string. None when it carries past the first digit.
fn digits_plus_one(d: &str) -> Option<String> {
    let mut b = d.as_bytes().to_vec();
    for i in (0..b.len()).rev() {
        if b[i] == b'9' {
            b[i] = b'0';
        } else {
            b[i] += 1;
            return String::from_utf8(b).ok();
        }
    }
    Option::None
}

/// The shortest digits JavaScript picks for a positive finite `abs`, and their power of ten.
///
/// Rust's shortest digits are used, except on a tie: when the exact value lies exactly halfway
/// between two shortest digit strings, ECMAScript `Number::toString` takes the one whose last
/// digit is even, and Rust's `Display` takes the upper one. 578.46 as a float widened to a double
/// is exactly 578.46002197265625, so JavaScript prints ...562 and Rust ...563. The even one is
/// used only when it reads back to the same double.
fn js_digits(abs: f64) -> (String, i32) {
    let shortest = sci_parts(&format!("{abs:e}"));
    let Some((digits, exp)) = shortest else { return (String::new(), 0) };
    // 800 places hold every double's exact expansion; the longest has 767 significant digits.
    let Some((exact, exact_exp)) = sci_parts(&format!("{abs:.800e}")) else { return (digits, exp) };
    let exact = exact.trim_end_matches('0');
    let k = digits.len();
    if exact_exp != exp || exact.len() != k + 1 || !exact.ends_with('5') {
        return (digits, exp);
    }
    let lower = &exact[..k];
    let Some(upper) = digits_plus_one(lower) else { return (digits, exp) };
    let even = if (lower.as_bytes()[k - 1] - b'0').is_multiple_of(2) { lower.to_string() } else { upper };
    if even == digits || even.ends_with('0') {
        return (digits, exp);
    }
    let reads_back = format!("{}.{}e{exp}", &even[..1], &even[1..]).parse::<f64>().ok() == Some(abs);
    if reads_back {
        (even, exp)
    } else {
        (digits, exp)
    }
}

/// JavaScript's `String(n)`.
pub(crate) fn js_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if n == 0.0 {
        return "0".into();
    }
    let sign = if n < 0.0 { "-" } else { "" };
    let abs = n.abs();
    let (d, exp) = js_digits(abs);
    if abs >= 1e21 || abs < 1e-6 {
        // JavaScript writes an exponent here, with a sign on a positive one.
        let mantissa = if d.len() > 1 { format!("{}.{}", &d[..1], &d[1..]) } else { d.clone() };
        let exp_sign = if exp >= 0 { "+" } else { "" };
        return format!("{sign}{mantissa}e{exp_sign}{exp}");
    }
    // Plain digits, the point placed by the power of ten.
    let point = exp + 1;
    let body = if point <= 0 {
        format!("0.{}{d}", "0".repeat(point.unsigned_abs() as usize))
    } else if (point as usize) >= d.len() {
        format!("{d}{}", "0".repeat(point as usize - d.len()))
    } else {
        format!("{}.{}", &d[..point as usize], &d[point as usize..])
    };
    format!("{sign}{body}")
}

/// `stringifyNum` at `result-mapping.ts:178-183`: `String(n)`, then `/\.?0+$/` removed when the
/// text has a dot. The toolchain also ate the zeros of an exponent (`1.5e+100` gave `1.5e+1`).
/// That fault is fixed here: only the part before `e` loses its trailing zeros.
pub fn stringify_num(n: f64) -> String {
    let s = js_string(n);
    if !n.is_finite() || !s.contains('.') {
        return s;
    }
    let (mantissa, exponent) = match s.find('e') {
        Some(at) => s.split_at(at),
        None => (s.as_str(), ""),
    };
    let kept = mantissa.trim_end_matches('0');
    let kept = kept.strip_suffix('.').unwrap_or(kept);
    format!("{kept}{exponent}")
}

// ---- flatten ----

/// The type bytes whose value is a code, from `result-mapping.ts:94` and `:593`.
fn is_coded_type(t: u32) -> bool {
    matches!(t, 0 | 3 | 4 | 11 | 12)
}

/// `isDisaValueEmpty` at `result-mapping.ts:42-51`.
fn is_value_empty(v: &ObsValue) -> bool {
    match v {
        ObsValue::Number(n) => !n.is_finite(),
        ObsValue::Text(s) => s.chars().all(|c| (c as u32) <= 32 || c == '\u{7f}'),
    }
}

/// `^\d{2}\/\d{2}\/\d{4}$`, from `result-mapping.ts:89`.
fn is_date_shape(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| if i == 2 || i == 5 { *c == b'/' } else { c.is_ascii_digit() })
}

/// `^\d{2}(?::\d{2}(?::\d{2})?)?$`, from `result-mapping.ts:89`.
fn is_time_shape(s: &str) -> bool {
    let b = s.as_bytes();
    matches!(b.len(), 2 | 5 | 8)
        && b.iter().enumerate().all(|(i, c)| if i == 2 || i == 5 { *c == b':' } else { c.is_ascii_digit() })
}

/// A text line: a text value of type 5 (Text) or 6 (Graphic), the value the check's `text_value`
/// field reads. One line is one kept observation. Format marks are read in it (catalogue A21).
pub fn is_text_line(o: &Obs) -> bool {
    matches!(o.value, ObsValue::Text(_)) && matches!(o.type_char as u32, 5 | 6)
}

/// `isObservationStructurallyEmpty` at `result-mapping.ts:71-98`.
fn is_structurally_empty(t: u32, value: &ObsValue, raw_value: &str) -> bool {
    let value_empty = is_value_empty(value);
    if t == 7 || t == 8 {
        if value_empty {
            return true;
        }
        if let ObsValue::Text(s) = value {
            if s.chars().any(|c| (c as u32) < 0x20) {
                return true;
            }
            let trimmed = js_trim(s);
            let shaped = if t == 7 { is_date_shape(trimmed) } else { is_time_shape(trimmed) };
            if !shaped {
                return true;
            }
        }
        return false;
    }
    if is_coded_type(t) {
        return value_empty && is_value_empty(&ObsValue::Text(raw_value.to_string()));
    }
    value_empty
}

/// `isStrayStatusFlag` at `result-mapping.ts:114-125`. Length counts UTF-16 units.
fn is_stray_status_flag(t: u32, value: &ObsValue, raw_value: &str) -> bool {
    let ObsValue::Text(s) = value else { return false };
    let trimmed = js_trim(s);
    if trimmed.encode_utf16().count() > 1 {
        return false;
    }
    (t == 5 || t == 6) && trimmed == js_trim(raw_value)
}

/// The two rejection codes, from `result-mapping.ts:601` and `:675-678`.
const REJECTION_REASON: &str = "RJREA";
const REJECTION_MEMO: &str = "RJREM";

/// `flattenDisa` at `result-mapping.ts:567-619`: one observation per result item, in run order.
/// Unless `include_empty`, the items the toolchain drops are left out, but one: the toolchain also
/// dropped a result whose text is "Information missing" (`isInformationMissingSentinel` at
/// `result-mapping.ts:133-136`), and v1 holds that row. It is kept here like any other result
/// (catalogue A22).
pub fn flatten(req: &Request, include_empty: bool) -> Vec<Obs> {
    let mut out = Vec::new();
    for run in &req.test_runs {
        let panel_code = js_trim(&run.test_code).to_string();
        let panel_index = if run.test_index.is_finite() { run.test_index } else { 0.0 };
        for (order_index, item) in run.items.iter().enumerate() {
            let param_code = js_trim(&item.code).to_string();
            if param_code.is_empty() {
                continue;
            }
            let value = match &item.value {
                ItemValue::Text(s) => ObsValue::Text(s.clone()),
                ItemValue::Number(n) => ObsValue::Number(*n),
                ItemValue::NotFinite(n) => ObsValue::Number(*n),
            };
            let t = item.type_byte;
            if !include_empty {
                if is_structurally_empty(t, &value, &item.raw_value) {
                    continue;
                }
                let coded_fallback = is_coded_type(t) && !js_trim(&item.raw_value).is_empty();
                if !item.resulted && !coded_fallback {
                    continue;
                }
                if is_stray_status_flag(t, &value, &item.raw_value) {
                    continue;
                }
                if param_code == REJECTION_REASON || param_code == REJECTION_MEMO {
                    continue;
                }
            }
            let value_str = match &value {
                ObsValue::Number(n) => stringify_num(*n),
                ObsValue::Text(s) => js_trim(s).to_string(),
            };
            out.push(Obs {
                panel_code: panel_code.clone(),
                panel_index,
                datestamp: run.datestamp.clone(),
                order_index,
                param_code,
                param_desc: item.description.clone(),
                value,
                value_str,
                raw_value: item.raw_value.clone(),
                // A type byte is below 256, so it is always a char.
                type_char: char::from_u32(t).unwrap_or('\0'),
                resulted: item.resulted,
            });
        }
    }
    out
}

// ---- supersede ----

/// One run of a panel: its index and its datestamp. The datestamps are texts of one shape, so
/// they order as their instants do. None is earliest.
#[derive(Clone, PartialEq)]
struct RunKey {
    panel_index: f64,
    datestamp: Option<String>,
}

impl RunKey {
    fn of(o: &Obs) -> RunKey {
        RunKey { panel_index: o.panel_index, datestamp: o.datestamp.clone() }
    }

    /// `isLater` at `result-mapping.ts:495-500`: the later datestamp, then the higher index.
    fn is_later(&self, other: &RunKey) -> bool {
        if self.datestamp != other.datestamp {
            return self.datestamp > other.datestamp;
        }
        self.panel_index > other.panel_index
    }
}

/// What the runs of a test code compete under: the code, and the position among the code's
/// orders of the order the run belongs to (`order_of_base`). A code with no order on the
/// registration has no position, so all its runs compete, as in the toolchain.
type OrderKey = (String, Option<usize>);

/// `supersedePanelIterations` at `result-mapping.ts:487-552`, with fault `runs-per-order` fixed
/// (catalogue A12): per test code and order, only the latest run is kept. `orders` is the
/// registration's test orders (`Request::test_orders`) and `runs` every run of the request
/// (`run_keys`), also a run with no result, so a run's order is the one `Linker::new` links it
/// to. The dropped runs are listed in Node's order of panel codes, then by index, and each names
/// the winner of its own order.
pub fn supersede(obs: Vec<Obs>, orders: &[String], runs: &[(String, f64)]) -> (Vec<Obs>, Vec<Superseded>) {
    let sets = obr_sets(orders);
    let bases = code_bases(runs);
    let order_key = |o: &Obs| -> OrderKey {
        let list = bases.iter().find(|(c, _)| *c == o.panel_code).map_or(&[][..], |(_, l)| l.as_slice());
        (o.panel_code.clone(), order_of_base(list, order_count(&sets, &o.panel_code), base_index(o.panel_index)))
    };
    let keys: Vec<OrderKey> = obs.iter().map(order_key).collect();

    let mut winner: HashMap<OrderKey, RunKey> = HashMap::new();
    for (o, key) in obs.iter().zip(&keys) {
        let k = RunKey::of(o);
        match winner.get(key) {
            Some(cur) if !k.is_later(cur) => {}
            _ => {
                winner.insert(key.clone(), k);
            }
        }
    }

    let mut kept = Vec::new();
    // Each dropped run in the order first seen, with its count. The order reaches the output.
    let mut dropped: Vec<(OrderKey, RunKey, usize)> = Vec::new();
    for (o, key) in obs.into_iter().zip(keys) {
        let k = RunKey::of(&o);
        if winner.get(&key) == Some(&k) {
            kept.push(o);
            continue;
        }
        match dropped.iter_mut().find(|(at, run, _)| *at == key && *run == k) {
            Some(entry) => entry.2 += 1,
            Option::None => dropped.push((key, k, 1)),
        }
    }

    let mut superseded: Vec<Superseded> = dropped
        .into_iter()
        .map(|(key, k, count)| Superseded {
            superseded_by: winner.get(&key).map_or(0.0, |w| w.panel_index),
            panel_code: key.0,
            panel_index: k.panel_index,
            observation_count: count,
        })
        .collect();
    // A stable sort, as Node's is.
    superseded.sort_by(|a, b| {
        js_locale_compare(&a.panel_code, &b.panel_code)
            .then(a.panel_index.partial_cmp(&b.panel_index).unwrap_or(Ordering::Equal))
    });
    (kept, superseded)
}

// ---- rejection ----

/// `detectDisaRejection` at `result-mapping.ts:660-712`: rejected when any run holds an RJREA or
/// RJREM value. The reason is the distinct RJREA values joined by `; `, else the RJREM ones.
pub fn rejection(req: &Request) -> Rejection {
    let mut reasons: Vec<String> = Vec::new();
    let mut memos: Vec<String> = Vec::new();
    for o in flatten(req, true) {
        let list = match o.param_code.as_str() {
            REJECTION_REASON => &mut reasons,
            REJECTION_MEMO => &mut memos,
            _ => continue,
        };
        let v = js_trim(&o.value_str);
        if !v.is_empty() && !list.iter().any(|x| x == v) {
            list.push(v.to_string());
        }
    }
    let rejected = !reasons.is_empty() || !memos.is_empty();
    let reason = if !reasons.is_empty() {
        Some(reasons.join("; "))
    } else if !memos.is_empty() {
        Some(memos.join("; "))
    } else {
        Option::None
    };
    Rejection { rejected, reason }
}

// ---- the toolchain's JSON ----

impl Obs {
    /// `JSON.stringify` of the toolchain's `DisaObs`.
    pub fn to_toolchain_json(&self) -> Value {
        let value = match &self.value {
            ObsValue::Text(s) => Value::String(s.clone()),
            ObsValue::Number(n) => js_number(*n),
        };
        json!({
            "panelCode": self.panel_code,
            "panelIndex": js_number(self.panel_index),
            "datestamp": self.datestamp,
            "orderIndex": self.order_index,
            "paramCode": self.param_code,
            "paramDesc": self.param_desc,
            "value": value,
            "valueStr": self.value_str,
            "rawValue": self.raw_value,
            "type": self.type_char.to_string(),
            "isResulted": self.resulted,
        })
    }
}

/// Reads back one observation the toolchain wrote with `JSON.stringify` (the shape
/// `Obs::to_toolchain_json` gives). None when a field is missing or of the wrong type, or when
/// `type` is not one character.
///
/// JSON cannot carry a number that is not finite: `JSON.stringify` writes NaN and both
/// infinities as null. A null `value` therefore reads as NaN, and which of the three it was is
/// lost. It writes back as null, so the JSON round trip still holds. A kept observation never has
/// such a number in practice: `flattenDisa` drops a number that is not finite as empty.
pub fn obs_from_toolchain_json(v: &Value) -> Option<Obs> {
    let text = |k: &str| v.get(k)?.as_str().map(str::to_string);
    let text_or_null = |k: &str| match v.get(k)? {
        Value::Null => Some(None),
        Value::String(s) => Some(Some(s.clone())),
        _ => None,
    };
    let value = match v.get("value")? {
        Value::String(s) => ObsValue::Text(s.clone()),
        Value::Number(n) => ObsValue::Number(n.as_f64()?),
        Value::Null => ObsValue::Number(f64::NAN),
        _ => return None,
    };
    let type_text = text("type")?;
    let mut type_chars = type_text.chars();
    let type_char = type_chars.next()?;
    if type_chars.next().is_some() {
        return None;
    }
    Some(Obs {
        panel_code: text("panelCode")?,
        panel_index: v.get("panelIndex")?.as_f64()?,
        datestamp: text_or_null("datestamp")?,
        order_index: usize::try_from(v.get("orderIndex")?.as_u64()?).ok()?,
        param_code: text("paramCode")?,
        param_desc: text_or_null("paramDesc")?,
        value,
        value_str: text("valueStr")?,
        raw_value: text("rawValue")?,
        type_char,
        resulted: v.get("isResulted")?.as_bool()?,
    })
}

impl Superseded {
    /// `JSON.stringify` of the toolchain's `SupersededPanelIteration`.
    pub fn to_toolchain_json(&self) -> Value {
        json!({
            "panelCode": self.panel_code,
            "panelIndex": js_number(self.panel_index),
            "supersededBy": js_number(self.superseded_by),
            "observationCount": self.observation_count,
        })
    }
}

/// The `observations` stage: `kept` and `superseded` from `supersede` of `flatten(req, false)` with
/// the request's orders and runs, and `all` from `flatten(req, true)`.
pub fn observations_json(req: &Request) -> Value {
    let (kept, superseded) = supersede(flatten(req, false), &req.test_orders, &run_keys(req));
    let list = |o: &[Obs]| Value::Array(o.iter().map(Obs::to_toolchain_json).collect());
    json!({
        "kept": list(&kept),
        "superseded": Value::Array(superseded.iter().map(Superseded::to_toolchain_json).collect()),
        "all": list(&flatten(req, true)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dict::Dictionaries;
    use crate::request::{decode_request, PageRows, ResultItem, TestRun};
    use serde_json::json;

    #[test]
    fn parse_number_reads_what_javascript_reads() {
        assert_eq!(parse_number("0x10"), Some(16.0));
        assert_eq!(parse_number("1e3"), Some(1000.0));
        assert_eq!(parse_number(" 5 "), Some(5.0));
        assert_eq!(parse_number(""), None);
        assert_eq!(parse_number("   "), None);
        assert_eq!(parse_number("Infinity"), None);
        assert_eq!(parse_number("5 mg"), None);
    }

    #[test]
    fn parse_number_follows_the_rest_of_javascripts_grammar() {
        for (s, want) in [
            ("-1.5", Some(-1.5)),
            ("+2", Some(2.0)),
            (".5", Some(0.5)),
            ("5.", Some(5.0)),
            ("1E-2", Some(0.01)),
            ("1e+2", Some(100.0)),
            ("0X1f", Some(31.0)),
            ("0o17", Some(15.0)),
            ("0B101", Some(5.0)),
            ("007", Some(7.0)),
            ("\u{a0}\t4\n", Some(4.0)),
            ("-Infinity", None),
            ("+Infinity", None),
            ("1e400", None),
            ("-0x10", None),
            ("0x", None),
            ("0b2", None),
            (".", None),
            ("e5", None),
            ("1e", None),
            ("1_000", None),
            ("inf", None),
            ("NaN", None),
            ("1,5", None),
            ("--1", None),
        ] {
            assert_eq!(parse_number(s), want, "{s:?}");
        }
        assert!(parse_number("-0").unwrap().is_sign_negative());
    }

    #[test]
    fn stringify_num_strips_trailing_zeros_after_a_dot() {
        assert_eq!(stringify_num(4.5), "4.5");
        assert_eq!(stringify_num(40.0), "40");
        assert_eq!(stringify_num(1e21), "1e+21");
        assert_eq!(stringify_num(f64::INFINITY), "Infinity");
    }

    #[test]
    fn a_number_keeps_its_whole_exponent() {
        assert_eq!(stringify_num(1e30_f32 as f64), "1.0000000150474662e+30");
        assert_eq!(stringify_num(2e-10_f32 as f64), "2.000000026702864e-10");
        assert_eq!(stringify_num(3e-30_f32 as f64), "3.0000000095132306e-30");
        assert_eq!(stringify_num(-2e-10_f32 as f64), "-2.000000026702864e-10");
        assert_eq!(stringify_num(1.5e100), "1.5e+100");
        assert_eq!(stringify_num(1e21), "1e+21");
    }

    #[test]
    fn a_plain_number_still_loses_its_trailing_zeros() {
        assert_eq!(stringify_num(4.5), "4.5");
        assert_eq!(stringify_num(5.0), "5");
        assert_eq!(stringify_num(0.1 + 0.2), "0.30000000000000004");
    }

    #[test]
    fn stringify_num_prints_as_javascript_prints() {
        assert_eq!(stringify_num(f64::NAN), "NaN");
        assert_eq!(stringify_num(f64::NEG_INFINITY), "-Infinity");
        assert_eq!(stringify_num(-0.0), "0");
        assert_eq!(stringify_num(1e-7), "1e-7");
        assert_eq!(stringify_num(1.2e-10), "1.2e-10");
        assert_eq!(stringify_num(0.000001), "0.000001");
        assert_eq!(stringify_num(1e20), "100000000000000000000");
        assert_eq!(stringify_num(0.1 + 0.2), "0.30000000000000004");
        assert_eq!(stringify_num(12.5f32 as f64), "12.5");
        assert_eq!(stringify_num(0.1f32 as f64), "0.10000000149011612");
        assert_eq!(stringify_num(-3.25), "-3.25");
    }

    /// Floats widened to doubles whose two shortest texts are equally close. Toolchain text first,
    /// then Rust's `Display`. Node's `String(Math.fround(x))` gives the first, checked 2026-11-15.
    const TIES: [(f32, &str, &str); 12] = [
        (578.46, "578.4600219726562", "578.4600219726563"),
        (854.17, "854.1699829101562", "854.1699829101563"),
        (642.96, "642.9600219726562", "642.9600219726563"),
        (21.58815, "21.588150024414062", "21.588150024414063"),
        (974.42, "974.4199829101562", "974.4199829101563"),
        (709.44, "709.4400024414062", "709.4400024414063"),
        (732.41, "732.4099731445312", "732.4099731445313"),
        (632.43, "632.4299926757812", "632.4299926757813"),
        (106.4147, "106.41470336914062", "106.41470336914063"),
        (91.3085, "91.30850219726562", "91.30850219726563"),
        (525.16, "525.1599731445312", "525.1599731445313"),
        (22.11, "22.110000610351562", "22.110000610351563"),
    ];

    #[test]
    fn a_tie_between_two_shortest_texts_takes_the_even_one() {
        for (x, toolchain, rust) in TIES {
            let n = x as f64;
            assert_eq!(format!("{n}"), rust, "the value is built as the report gives it");
            assert_eq!(toolchain.parse::<f64>().unwrap(), n, "both texts read back to one double");
            assert_eq!(js_string(n), toolchain);
            assert_eq!(js_string(-n), format!("-{toolchain}"));
            assert_eq!(stringify_num(n), toolchain);
        }
    }

    #[test]
    fn a_number_with_no_tie_prints_as_before() {
        for (n, want) in [
            (0.1 + 0.2, "0.30000000000000004"),
            (4.5, "4.5"),
            (1e21, "1e+21"),
            (1.5e100, "1.5e+100"),
            (5e-324, "5e-324"),
            (1.7976931348623157e308, "1.7976931348623157e+308"),
            (0.1f32 as f64, "0.10000000149011612"),
        ] {
            assert_eq!(js_string(n), want, "{n:e}");
        }
    }

    /// The first float at or above `from` whose double has two equally close shortest texts and
    /// whose lower one ends in an odd digit. Found with Rust's `Display` and the exact expansion,
    /// not with `js_string`.
    fn first_tie_with_odd_lower(from: f32) -> f64 {
        let mut bits = from.to_bits();
        loop {
            let n = f32::from_bits(bits) as f64;
            bits += 1;
            let shortest = format!("{n:e}");
            let (m, e) = shortest.split_once('e').unwrap();
            let digits: String = m.chars().filter(|c| *c != '.').collect();
            let exact = format!("{n:.800e}");
            let (xm, xe) = exact.split_once('e').unwrap();
            let x: String = xm.chars().filter(|c| *c != '.').collect();
            let x = x.trim_end_matches('0');
            if xe != e || x.len() != digits.len() + 1 || !x.ends_with('5') {
                continue;
            }
            let lower_last = x.as_bytes()[digits.len() - 1] - b'0';
            if lower_last % 2 == 1 {
                return n;
            }
        }
    }

    #[test]
    fn a_tie_whose_lower_text_is_odd_keeps_the_upper_one() {
        let n = first_tie_with_odd_lower(578.46);
        // Exactly 578.46014404296875: the lower text ends in 7, the upper in 8.
        assert_eq!(n, 578.4601440429688);
        assert_eq!(format!("{n:.14}"), "578.46014404296875");
        // Node 24: String(Math.fround(578.4601440429688)) is "578.4601440429688".
        assert_eq!(js_string(n), "578.4601440429688");
        assert_eq!(js_string(n), format!("{n}"));
    }

    fn obs(panel: &str, index: f64, datestamp: Option<&str>) -> Obs {
        Obs {
            panel_code: panel.into(),
            panel_index: index,
            datestamp: datestamp.map(str::to_string),
            order_index: 0,
            param_code: "X".into(),
            param_desc: Option::None,
            value: ObsValue::Text("v".into()),
            value_str: "v".into(),
            raw_value: "v".into(),
            type_char: '\u{5}',
            resulted: true,
        }
    }

    fn sup(panel: &str, index: f64, by: f64, count: usize) -> Superseded {
        Superseded { panel_code: panel.into(), panel_index: index, superseded_by: by, observation_count: count }
    }

    const DAY1: &str = "2019-01-01T08:00:00.000Z";
    const DAY2: &str = "2019-01-02T08:00:00.000Z";

    /// Every run of `obs` as a run key, in order, repeats kept: what `run_keys` gives for a request
    /// whose runs all hold a result.
    fn keys_of(obs: &[Obs]) -> Vec<(String, f64)> {
        obs.iter().map(|o| (o.panel_code.clone(), o.panel_index)).collect()
    }

    fn texts(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    /// `supersede` with the registration's `orders` and a run key for every observation's run.
    fn supersede_ordered(orders: &[&str], obs: Vec<Obs>) -> (Vec<Obs>, Vec<Superseded>) {
        let runs = keys_of(&obs);
        supersede(obs, &texts(orders), &runs)
    }

    /// The test codes and indexes of a list of observations.
    fn runs_of(obs: &[Obs]) -> Vec<(&str, f64)> {
        obs.iter().map(|o| (o.panel_code.as_str(), o.panel_index)).collect()
    }

    #[test]
    fn a_code_ordered_twice_keeps_each_orders_latest_run() {
        let (kept, superseded) = supersede_ordered(&["P", "P"], vec![obs("P", 1.0, Some(DAY1)), obs("P", 2.0, Some(DAY2))]);
        assert_eq!(runs_of(&kept), vec![("P", 1.0), ("P", 2.0)]);
        assert_eq!(superseded, vec![]);
    }

    #[test]
    fn a_rerun_of_one_order_leaves_one_run() {
        let (kept, superseded) = supersede_ordered(&["P"], vec![obs("P", 1.0, Some(DAY1)), obs("P", 101.0, Some(DAY2))]);
        assert_eq!(runs_of(&kept), vec![("P", 101.0)]);
        assert_eq!(superseded, vec![sup("P", 1.0, 101.0, 1)]);
    }

    #[test]
    fn two_orders_each_rerun_keep_one_run_each() {
        let input = vec![obs("P", 1.0, Some(DAY1)), obs("P", 101.0, Some(DAY2)), obs("P", 2.0, Some(DAY1)), obs("P", 102.0, Some(DAY2))];
        let (kept, superseded) = supersede_ordered(&["P", "P"], input);
        assert_eq!(runs_of(&kept), vec![("P", 101.0), ("P", 102.0)]);
        // Each dropped run names the winner of its own order.
        assert_eq!(superseded, vec![sup("P", 1.0, 101.0, 1), sup("P", 2.0, 102.0, 1)]);
    }

    #[test]
    fn a_spare_run_joins_the_last_order() {
        let (kept, superseded) = supersede_ordered(&["P"], vec![obs("P", 1.0, Some(DAY1)), obs("P", 2.0, Some(DAY2))]);
        assert_eq!(runs_of(&kept), vec![("P", 2.0)]);
        assert_eq!(superseded, vec![sup("P", 1.0, 2.0, 1)]);
    }

    #[test]
    fn a_spare_run_competes_only_with_the_last_order() {
        // Run 1 is the latest of all. It still wins only its own order: runs 2 and 3 share the
        // last order, where the tie of datestamps goes to the higher index.
        let input = vec![obs("P", 1.0, Some(DAY2)), obs("P", 2.0, Some(DAY1)), obs("P", 3.0, Some(DAY1))];
        let (kept, superseded) = supersede_ordered(&["P", "P"], input);
        assert_eq!(runs_of(&kept), vec![("P", 1.0), ("P", 3.0)]);
        assert_eq!(superseded, vec![sup("P", 2.0, 3.0, 1)]);
    }

    #[test]
    fn a_code_not_on_the_registration_keeps_the_old_rule() {
        // P has no order, so its key is the code alone: one latest run of the code.
        let (kept, superseded) = supersede_ordered(&["Q"], vec![obs("P", 1.0, Some(DAY1)), obs("P", 2.0, Some(DAY2))]);
        assert_eq!(runs_of(&kept), vec![("P", 2.0)]);
        assert_eq!(superseded, vec![sup("P", 1.0, 2.0, 1)]);
        // With no order at all, the same.
        let (kept, superseded) = supersede_ordered(&[], vec![obs("P", 1.0, Some(DAY1)), obs("P", 2.0, Some(DAY2))]);
        assert_eq!(runs_of(&kept), vec![("P", 2.0)]);
        assert_eq!(superseded, vec![sup("P", 1.0, 2.0, 1)]);
    }

    #[test]
    fn one_codes_spare_run_does_not_change_another_code() {
        let input = vec![obs("P", 1.0, Some(DAY1)), obs("Q", 1.0, Some(DAY1)), obs("P", 2.0, Some(DAY2)), obs("Q", 2.0, Some(DAY2))];
        let (kept, superseded) = supersede_ordered(&["P", "P", "Q"], input);
        assert_eq!(runs_of(&kept), vec![("P", 1.0), ("P", 2.0), ("Q", 2.0)]);
        assert_eq!(superseded, vec![sup("Q", 1.0, 2.0, 1)]);
    }

    #[test]
    fn index_100_and_200_share_an_order_number() {
        // `base_index` keeps 100 as 100 and takes 200 to 100 (catalogue A14), so both are one
        // order number, with one order or two. The tie of datestamps goes to the higher index.
        for orders in [&["P"][..], &["P", "P"][..]] {
            let (kept, superseded) = supersede_ordered(orders, vec![obs("P", 100.0, Option::None), obs("P", 200.0, Option::None)]);
            assert_eq!(runs_of(&kept), vec![("P", 200.0)], "{orders:?}");
            assert_eq!(superseded, vec![sup("P", 100.0, 200.0, 1)], "{orders:?}");
        }
    }

    #[test]
    fn the_dropped_list_is_sorted_by_code_then_index() {
        let input = vec![obs("P", 1.0, Some(DAY1)), obs("P", 101.0, Some(DAY2)), obs("A", 2.0, Some(DAY1)), obs("A", 102.0, Some(DAY2))];
        let (kept, superseded) = supersede_ordered(&["P", "P", "A", "A"], input);
        assert_eq!(runs_of(&kept), vec![("P", 101.0), ("A", 102.0)]);
        assert_eq!(superseded, vec![sup("A", 2.0, 102.0, 1), sup("P", 1.0, 101.0, 1)]);
    }

    #[test]
    fn a_run_with_no_result_still_holds_its_order() {
        // Runs 1, 2 and 3 of a code ordered twice: order numbers 1, 2, 3 go to orders 0, 1, 1.
        // Run 1 holds no result, so it gives no observation, but it still holds the first
        // order. Runs 2 and 3 share the last order, and 3 wins it.
        let runs = vec![("P".to_string(), 1.0), ("P".to_string(), 2.0), ("P".to_string(), 3.0)];
        let (kept, superseded) = supersede(vec![obs("P", 2.0, Some(DAY1)), obs("P", 3.0, Some(DAY2))], &texts(&["P", "P"]), &runs);
        assert_eq!(runs_of(&kept), vec![("P", 3.0)]);
        assert_eq!(superseded, vec![sup("P", 2.0, 3.0, 1)]);
    }

    #[test]
    fn the_orders_are_counted_trimmed_and_blanks_skipped() {
        // " P " and "P" are two orders of P; "  " is none. So runs 1 and 2 each keep an order.
        let runs = vec![("P".to_string(), 1.0), ("P".to_string(), 2.0)];
        let (kept, superseded) = supersede(vec![obs("P", 1.0, Some(DAY1)), obs("P", 2.0, Some(DAY2))], &texts(&[" P ", "  ", "P"]), &runs);
        assert_eq!(runs_of(&kept), vec![("P", 1.0), ("P", 2.0)]);
        assert_eq!(superseded, vec![]);
    }

    #[test]
    fn the_latest_run_of_a_panel_wins_and_a_tie_goes_to_the_higher_index() {
        let input = vec![
            obs("P1", 1.0, Some(DAY2)),
            obs("P1", 2.0, Some(DAY1)),
            obs("P2", 5.0, Option::None),
            obs("P1", 3.0, Some(DAY2)),
            obs("P1", 1.0, Some(DAY2)),
            obs("P2", 4.0, Option::None),
            obs("P3", 1.0, Option::None),
            obs("P3", 0.0, Some(DAY1)),
            obs("P4", 7.0, Some(DAY1)),
        ];
        // Each code ordered once: every run of a code is one order, so the latest run of the code
        // wins, as the toolchain had it.
        let (kept, superseded) = supersede_ordered(&["P1", "P2", "P3", "P4"], input.clone());
        // Kept observations keep their order.
        assert_eq!(kept, vec![input[2].clone(), input[3].clone(), input[7].clone(), input[8].clone()]);
        assert_eq!(superseded, vec![sup("P1", 1.0, 3.0, 2), sup("P1", 2.0, 3.0, 1), sup("P2", 4.0, 5.0, 1), sup("P3", 1.0, 0.0, 1)]);

        // Same index, different dates: the later date wins and the other is its own dropped run.
        let (kept, superseded) = supersede_ordered(&["P"], vec![obs("P", 1.0, Some(DAY1)), obs("P", 1.0, Some(DAY2)), obs("P", 1.0, Option::None)]);
        assert_eq!(kept, vec![obs("P", 1.0, Some(DAY2))]);
        assert_eq!(superseded, vec![sup("P", 1.0, 1.0, 1), sup("P", 1.0, 1.0, 1)]);

        assert_eq!(supersede(Vec::new(), &[], &[]), (Vec::new(), Vec::new()));
    }

    #[test]
    fn superseded_runs_are_sorted_as_node_sorts_panel_codes() {
        let mut input = Vec::new();
        for code in ["b", "A1", "B", "a", "A-1"] {
            input.push(obs(code, 3.0, Option::None));
            input.push(obs(code, 9.0, Option::None));
        }
        input.push(obs("A1", 2.0, Option::None));
        let (_, superseded) = supersede_ordered(&["b", "A1", "B", "a", "A-1"], input);
        let order: Vec<(&str, f64)> = superseded.iter().map(|s| (s.panel_code.as_str(), s.panel_index)).collect();
        assert_eq!(order, vec![("a", 3.0), ("A-1", 3.0), ("A1", 2.0), ("A1", 3.0), ("b", 3.0), ("B", 3.0)]);
    }

    /// A made-up request: the `two-runs` fixture with its runs replaced.
    fn request_with(runs: Vec<TestRun>) -> Request {
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/two-runs.json")).unwrap();
        let input = &f["input"];
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let mut r = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        r.test_runs = runs;
        r
    }

    fn item(code: &str, ty: u32, value: ItemValue, raw: &str, resulted: bool) -> ResultItem {
        ResultItem { code: code.into(), type_byte: ty, value, raw_value: raw.into(), description: Some(format!("{code} desc")), resulted }
    }

    fn text(s: &str) -> ItemValue {
        ItemValue::Text(s.into())
    }

    fn run(code: &str, index: f64, datestamp: Option<&str>, items: Vec<ResultItem>) -> TestRun {
        TestRun { datestamp: datestamp.map(str::to_string), lab_no: "L".into(), test_code: code.into(), test_index: index, header: Vec::new(), items }
    }

    fn codes(o: &[Obs]) -> Vec<&str> {
        o.iter().map(|o| o.param_code.as_str()).collect()
    }

    #[test]
    fn flatten_drops_what_the_toolchain_drops() {
        let items = vec![
            item("  ", 1, ItemValue::Number(1.0), "", true),
            item(" A ", 1, ItemValue::Number(4.5), "\u{1}", true),
            item("B", 1, ItemValue::NotFinite(f64::NAN), "", true),
            item("C", 5, text("F"), " F ", true),
            item("C2", 5, text("C"), "\u{a}", true),
            item("D", 3, text(""), "CC", false),
            item("E", 2, text(" Information MISSING "), "x", true),
            item("RJREA", 3, text("Unsuitable"), "U", true),
            item("RJREM", 5, text("memo"), "memo", true),
            item("T1", 7, text("01/02/2019"), "\u{1}\u{2}\u{3}\u{4}", true),
            item("T2", 7, text("1/2/2019"), "", true),
            item("U1", 8, text("12:3"), "", true),
            item("U2", 8, text("12:30"), "", true),
            item("U3", 8, text("12\u{1}"), "", true),
            item("V", 4, text("Yes"), "Y", false),
            item("W", 5, text("text"), "text", false),
            item("X", 0, text(" "), "\u{1e}", true),
        ];
        let req = request_with(vec![run(" P1 ", f64::NAN, Option::None, items)]);
        let kept = flatten(&req, false);
        // `E`, the text "Information missing", is kept now (catalogue A22); the toolchain dropped it.
        assert_eq!(codes(&kept), vec!["A", "C2", "D", "E", "T1", "U2", "V"]);
        let a = &kept[0];
        assert_eq!((a.panel_code.as_str(), a.panel_index, a.order_index), ("P1", 0.0, 1));
        assert_eq!((a.value.clone(), a.value_str.as_str(), a.raw_value.as_str()), (ObsValue::Number(4.5), "4.5", "\u{1}"));
        assert_eq!((a.type_char, a.resulted, a.param_desc.as_deref()), ('\u{1}', true, Some(" A  desc")));
        assert_eq!(kept[2].order_index, 5);
        assert_eq!((kept[3].order_index, kept[3].value_str.as_str()), (6, "Information MISSING"));

        let all = flatten(&req, true);
        assert_eq!(all.len(), 16);
        let b = &all[1];
        assert_eq!(b.param_code, "B");
        assert!(matches!(b.value, ObsValue::Number(n) if n.is_nan()));
        assert_eq!(b.value_str, "NaN");
        assert_eq!(all[5].value_str, "Information MISSING");
    }

    /// One run of `items` through `flatten(req, false)`.
    fn kept_of(items: Vec<ResultItem>) -> Vec<Obs> {
        flatten(&request_with(vec![run("P", 1.0, Option::None, items)]), false)
    }

    #[test]
    fn information_missing_is_kept() {
        // Catalogue A22: the text is kept as stored, trimmed as every text is.
        let kept = kept_of(vec![item("IM", 5, text(" Information MISSING "), "x", true)]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].param_code, "IM");
        assert_eq!(kept[0].value_str, "Information MISSING");
        assert_eq!(kept[0].value, ObsValue::Text(" Information MISSING ".into()));
    }

    #[test]
    fn information_missing_in_a_coded_slot_is_kept() {
        let kept = kept_of(vec![item("IC", 3, text("Information missing"), "12", true)]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].raw_value, "12");
        assert_eq!(kept[0].value_str, "Information missing");
        assert_eq!(kept[0].type_char, '\u{3}');
    }

    #[test]
    fn an_unresulted_information_missing_is_still_dropped() {
        // Not resulted and not coded: dropped by the unresulted rule, as any such text is.
        assert!(kept_of(vec![item("IU", 5, text("Information missing"), "", false)]).is_empty());
    }

    #[test]
    fn a_stray_status_flag_is_still_dropped() {
        // One character of type 5 that is its own raw text, trimmed: the existing case `C`.
        assert!(kept_of(vec![item("C", 5, text("F"), " F ", true)]).is_empty());
    }

    #[test]
    fn rejection_reads_rjrea_first_then_rjrem() {
        let rej = |items: Vec<ResultItem>| rejection(&request_with(vec![run("P", 1.0, Option::None, items)]));
        let r = rej(vec![
            item("RJREM", 5, text(" F "), "F", false),
            item("RJREA", 3, text(" Unsuitable "), "U", true),
            item("RJREA", 3, text("Unsuitable"), "U", true),
            item("RJREA", 3, text("Clotted"), "C", true),
            item("RJREA", 3, text("  "), "", false),
        ]);
        assert_eq!(r, Rejection { rejected: true, reason: Some("Unsuitable; Clotted".into()) });
        let r = rej(vec![item("RJREM", 5, text(" F "), "F", false), item("RJREM", 5, text("G"), "G", false)]);
        assert_eq!(r, Rejection { rejected: true, reason: Some("F; G".into()) });
        let r = rej(vec![item("RJREA", 3, text(""), "", false), item("A", 1, ItemValue::Number(1.0), "", true)]);
        assert_eq!(r, Rejection { rejected: false, reason: Option::None });
    }

    #[test]
    fn observations_json_writes_the_toolchains_field_names() {
        let req = request_with(vec![
            run("P", 1.0, Option::None, vec![item("B", 1, ItemValue::NotFinite(f64::NAN), "", true)]),
            run("P", 2.0, Some(DAY1), vec![item("A", 1, ItemValue::Number(2.0), "r", true)]),
        ]);
        let v = observations_json(&req);
        assert_eq!(v["kept"], json!([{
            "panelCode": "P", "panelIndex": 2, "datestamp": DAY1, "orderIndex": 0, "paramCode": "A",
            "paramDesc": "A desc", "value": 2, "valueStr": "2", "rawValue": "r", "type": "\u{1}", "isResulted": true,
        }]));
        assert_eq!(v["superseded"], json!([]));
        assert_eq!(v["all"][0]["value"], Value::Null);
        assert_eq!(v["all"][0]["valueStr"], "NaN");
        assert_eq!(v["all"][0]["datestamp"], Value::Null);
        assert_eq!(v["all"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn an_infinite_number_prints_as_infinity_and_writes_as_null() {
        // `String(Infinity)` and `JSON.stringify(Infinity)` in the toolchain.
        let req = request_with(vec![run("P", 1.0, Option::None, vec![
            item("A", 1, ItemValue::NotFinite(f64::INFINITY), "", true),
            item("B", 1, ItemValue::NotFinite(f64::NEG_INFINITY), "", true),
        ])]);
        let v = observations_json(&req);
        assert_eq!(v["all"][0]["valueStr"], "Infinity");
        assert_eq!(v["all"][1]["valueStr"], "-Infinity");
        assert_eq!(v["all"][0]["value"], Value::Null);
        assert_eq!(v["all"][1]["value"], Value::Null);
    }

    /// Every kept observation of every golden fixture, as the toolchain wrote it.
    fn fixture_kept() -> Vec<(String, Value)> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let mut out = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let fixture: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            for item in fixture["expected"]["observations"]["kept"].as_array().unwrap() {
                out.push((name.clone(), item.clone()));
            }
        }
        out
    }

    #[test]
    fn every_fixtures_kept_list_reads_back_to_the_same_json() {
        let kept = fixture_kept();
        assert!(kept.len() > 50, "only {} kept observations", kept.len());
        for (name, item) in &kept {
            let obs = obs_from_toolchain_json(item).unwrap_or_else(|| panic!("{name}: {item}"));
            assert_eq!(&obs.to_toolchain_json(), item, "{name}");
        }
        // Both kinds of value are in the fixtures.
        assert!(kept.iter().any(|(_, o)| o["value"].is_string()));
        assert!(kept.iter().any(|(_, o)| o["value"].is_number()));
    }

    #[test]
    fn an_observation_of_the_wrong_shape_reads_as_none() {
        let good = fixture_kept().remove(0).1;
        assert!(obs_from_toolchain_json(&good).is_some());
        for (field, bad) in [
            ("panelCode", json!(1)),
            ("panelIndex", json!("1")),
            ("datestamp", json!(5)),
            ("orderIndex", json!(-1)),
            ("orderIndex", json!(1.5)),
            ("paramCode", Value::Null),
            ("paramDesc", json!(2)),
            ("value", json!([])),
            ("valueStr", Value::Null),
            ("rawValue", json!({})),
            ("type", json!("ab")),
            ("type", json!("")),
            ("isResulted", json!(1)),
        ] {
            let mut item = good.clone();
            item[field] = bad.clone();
            assert_eq!(obs_from_toolchain_json(&item), None, "{field} = {bad}");
            item.as_object_mut().unwrap().remove(field);
            assert_eq!(obs_from_toolchain_json(&item), None, "{field} missing");
        }
        assert_eq!(obs_from_toolchain_json(&json!([])), None);
    }

    #[test]
    fn a_null_value_reads_as_a_number_that_is_not_finite() {
        let mut item = fixture_kept().into_iter().find(|(_, o)| o["value"].is_number()).unwrap().1;
        item["value"] = Value::Null;
        let obs = obs_from_toolchain_json(&item).unwrap();
        assert!(matches!(obs.value, ObsValue::Number(n) if !n.is_finite()));
        assert_eq!(obs.to_toolchain_json(), item);
    }
}
