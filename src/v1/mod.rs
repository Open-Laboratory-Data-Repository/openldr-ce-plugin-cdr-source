//! An OpenLDR v1 database as a source: its read statements, and its decode.
//!
//! `mapping`, `rules` and `text` are ported from CE's `wasm/openldr-v1-import`. They stay apart
//! from the lab-system decoder's helpers, so a later diff against the original stays readable.
//!
//! Layer proven by the tests here: the decode, natively, on the ten ported golden fixtures and on
//! made-up rows. Not proven: the wasm build, CE's call into it, and real rows.

pub mod mapping;
pub mod read;
pub mod rules;
pub mod text;

use serde_json::{json, Map, Value};

use self::text::{is_tz_offset, js_trim, Row};
use crate::audit::{out_of_order, wall_clock_step, DateStep};
use crate::check_cmp::{is_empty, is_midnight, to_wall_clock, Cell};

const STEPS: [(&str, &str); 5] = [
    ("specimen", "SpecimenDateTime"),
    ("received", "ReceivedDateTime"),
    ("registered", "RegisteredDateTime"),
    ("analysed", "AnalysisDateTime"),
    ("authorised", "AuthorisedDateTime"),
];

/// The time zone the check gives, with the original's rule and message.
fn tz_of(options: &Value) -> Result<String, String> {
    let tz = options.get("tz").and_then(Value::as_str).map(js_trim).unwrap_or("");
    if is_tz_offset(tz) {
        Ok(tz.to_string())
    } else {
        Err("option tz is required: the site's UTC offset, like +02:00, or Z".to_string())
    }
}

fn list<'a>(rows: &'a Value, name: &str) -> Option<&'a Vec<Value>> {
    rows.get(name).and_then(Value::as_array)
}

/// The laboratory code of an order row: its receiving facility code, trimmed, when it is 1 to 32
/// letters, digits, dots, underscores or hyphens.
fn laboratory(row: &Row) -> Value {
    let code = row.get("ReceivingFacilityCode").and_then(Value::as_str).map(js_trim).unwrap_or("");
    let fits = (1..=32).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    json!({ "code": fits.then_some(code) })
}

/// SQL Server stores an empty text written to a `DATETIME` as 1900-01-01 at midnight. A year
/// before 1901 is that placeholder, not a date.
const FIRST_REAL_YEAR: i64 = 1901;

/// One v1 date, read as the check against v1 reads it (`check_cmp::to_wall_clock`). A value the
/// check reads as empty, a value that is not a date, and the placeholder are no step. A midnight
/// is a date with no time, as the check forgives it (`check_cmp::datetime`), so it is compared by
/// day.
fn v1_step(name: &'static str, raw: Option<&str>) -> Option<DateStep> {
    let cell = Cell::Text(raw?.to_string());
    if is_empty(&cell) {
        return None;
    }
    let w = to_wall_clock(&cell)?;
    if w.0 < FIRST_REAL_YEAR {
        return None;
    }
    wall_clock_step(name, raw?, w, !is_midnight(w))
}

/// The pairs of dates out of order in the order rows of one request. Each row's steps are
/// compared in the order of `STEPS`, every pair that is set, with the lab-system rule's
/// comparison. No panel is skipped. Equal pairs from several order rows are listed once, with
/// the order rows they came from, in the order first seen.
fn date_pairs(order_rows: &[&Row]) -> Vec<Value> {
    let mut pairs: Vec<Map<String, Value>> = Vec::new();
    for row in order_rows {
        let steps: Vec<DateStep> = STEPS.iter().filter_map(|(name, col)| v1_step(name, row.get(*col).and_then(Value::as_str))).collect();
        let set = row.get("OBRSetID").cloned().unwrap_or(Value::Null);
        for (i, earlier) in steps.iter().enumerate() {
            for later in &steps[i + 1..] {
                if !out_of_order(earlier, later) {
                    continue;
                }
                let same = |p: &&mut Map<String, Value>| {
                    p["earlier"] == earlier.name && p["later"] == later.name && p["earlier_value"] == earlier.value.as_str() && p["later_value"] == later.value.as_str()
                };
                if let Some(p) = pairs.iter_mut().find(|p| same(p)) {
                    if let Some(Value::Array(sets)) = p.get_mut("obr_set_ids") {
                        if !sets.contains(&set) {
                            sets.push(set.clone());
                        }
                    }
                    continue;
                }
                let mut p = Map::new();
                p.insert("earlier".into(), Value::from(earlier.name));
                p.insert("later".into(), Value::from(later.name));
                p.insert("earlier_value".into(), Value::from(earlier.value.as_str()));
                p.insert("later_value".into(), Value::from(later.value.as_str()));
                p.insert("obr_set_ids".into(), Value::Array(vec![set.clone()]));
                pairs.push(p);
            }
        }
    }
    for p in &mut pairs {
        if let Some(Value::Array(sets)) = p.get_mut("obr_set_ids") {
            sets.sort_by(|a, b| match (a.as_f64(), b.as_f64()) {
                (Some(x), Some(y)) => x.total_cmp(&y),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            });
        }
    }
    pairs.into_iter().map(Value::Object).collect()
}

fn dates_finding(pairs: Vec<Value>) -> Value {
    json!({
        "class": "dates_out_of_order",
        "severity": "error",
        "message": format!("{} pair(s) of dates are out of order.", pairs.len()),
        "details": { "pairs": pairs },
    })
}

/// Decodes a page of an OpenLDR v1 source: one group per key, in key order. The mapping is
/// CE's own, ported. Nothing is compared. A request that maps is held only when a pair of its
/// dates is out of order, otherwise it is saved as `unchecked`. A request that cannot be mapped
/// has the mapping's reason code in `error`. Messages and codes hold no row value.
pub fn decode(input: &Value) -> Result<Value, String> {
    let tz = tz_of(input.get("options").unwrap_or(&Value::Null))?;
    let keys: Vec<&str> = match input.get("keys") {
        Some(Value::Array(k)) => k.iter().map(Value::as_str).collect::<Option<_>>(),
        _ => None,
    }
    .ok_or("keys must be a list of texts")?;
    let rows = input.get("rows").unwrap_or(&Value::Null);
    let (Some(requests), Some(_)) = (list(rows, "requests"), list(rows, "results")) else {
        return Err("rows must hold the lists requests and results".into());
    };
    let owned: Vec<String> = keys.iter().map(|k| (*k).to_string()).collect();
    // A person's corrections (CE design 2026-11-18-held-corrections) replace order-row dates before
    // the dates rule and the mapping read them. The rows as read stay for the values a held group shows.
    let mut corrected_rows = rows.clone();
    let mut by_key: Vec<Vec<crate::corrections::Correction>> = Vec::with_capacity(keys.len());
    let mut bad: Vec<bool> = Vec::with_capacity(keys.len());
    for key in &keys {
        let list = crate::corrections::for_key(input, key).unwrap_or_default();
        let ok = crate::corrections::for_key(input, key).is_ok()
            && corrected_rows.get_mut("requests").and_then(Value::as_array_mut)
                .map(|reqs| crate::corrections::apply_to_v1_rows(reqs, key, &list).is_ok())
                .unwrap_or(false);
        bad.push(!ok);
        by_key.push(list);
    }
    let rows_as_read = rows;
    let rows = &corrected_rows;
    let requests = list(rows, "requests").expect("checked above");
    let mapped = mapping::map_page(&owned, rows, &tz);
    let groups: Vec<Value> = mapped
        .into_iter()
        .zip(&keys)
        .enumerate()
        .map(|(i, (group, key))| {
            let order_rows: Vec<&Row> = requests.iter().filter_map(Value::as_object).filter(|r| r.get("RequestID").and_then(Value::as_str) == Some(*key)).collect();
            let lab = order_rows.first().map(|r| laboratory(r));
            let mut out = if bad[i] {
                json!({ "key": key, "held": false, "findings": [], "error": "BAD_CORRECTION" })
            } else {
                match group.get("error") {
                    Some(code) => json!({ "key": key, "held": false, "findings": [], "error": code }),
                    None => {
                        let pairs = date_pairs(&order_rows);
                        if pairs.is_empty() {
                            let mut resources = group["resources"].clone();
                            if let Some(list) = resources.as_array_mut() {
                                crate::corrections::add_to_resources(list, &by_key[i]);
                            }
                            json!({ "key": key, "held": false, "findings": [], "check": null, "resources": resources, "label": "unchecked" })
                        } else {
                            // The values as read, from the first order row as the source holds it.
                            let as_read = list(rows_as_read, "requests").into_iter().flatten().filter_map(Value::as_object)
                                .find(|r| r.get("RequestID").and_then(Value::as_str) == Some(*key))
                                .map(crate::corrections::v1_fields).unwrap_or(Value::Null);
                            json!({ "key": key, "held": true, "findings": [dates_finding(pairs)], "check": null, "label": "held_rules", "fields": as_read })
                        }
                    }
                }
            };
            if let Some(lab) = lab {
                out["laboratory"] = lab;
            }
            out
        })
        .collect();
    Ok(json!({ "groups": groups }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Map};
    use std::fs;
    use std::path::PathBuf;

    fn fixtures() -> Vec<(String, Value)> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("v1-fixtures");
        let mut out = Vec::new();
        for entry in fs::read_dir(&dir).expect("tests/v1-fixtures exists") {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            out.push((name, serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap()));
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    /// First difference between two JSON values, as a path. Numbers compare by value (40 == 40.0)
    /// and object key order does not matter; array order does.
    fn diff(path: &str, expected: &Value, actual: &Value) -> Option<String> {
        match (expected, actual) {
            (Value::Number(a), Value::Number(b)) => (a.as_f64() != b.as_f64()).then(|| format!("{path}: expected {a}, got {b}")),
            (Value::Object(a), Value::Object(b)) => {
                for (k, v) in a {
                    match b.get(k) {
                        None => return Some(format!("{path}.{k}: missing")),
                        Some(w) => {
                            if let Some(d) = diff(&format!("{path}.{k}"), v, w) {
                                return Some(d);
                            }
                        }
                    }
                }
                b.keys().find(|k| !a.contains_key(*k)).map(|k| format!("{path}.{k}: unexpected"))
            }
            (Value::Array(a), Value::Array(b)) => {
                if a.len() != b.len() {
                    return Some(format!("{path}: expected {} items, got {}", a.len(), b.len()));
                }
                a.iter().zip(b).enumerate().find_map(|(i, (v, w))| diff(&format!("{path}[{i}]"), v, w))
            }
            (a, b) => (a != b).then(|| format!("{path}: expected {a}, got {b}")),
        }
    }

    fn v1_input(keys: &Value, rows: &Value, tz: &str) -> Value {
        json!({ "options": { "kind": "openldr-v1", "tz": tz }, "keys": keys, "rows": rows })
    }

    #[test]
    fn the_resources_equal_the_ported_fixtures_for_every_fixture() {
        let (mut cases, mut requests, mut errors) = (0, 0, 0);
        let mut failures = Vec::new();
        for (name, f) in fixtures() {
            if name == "attribute-rules" {
                continue;
            }
            cases += 1;
            let tz = f["input"]["options"]["tz"].as_str().unwrap();
            let out = crate::source_decode(&v1_input(&f["input"]["keys"], &f["input"]["rows"], tz)).unwrap_or_else(|e| panic!("{name}: {e}"));
            let (want, got) = (f["expected"]["groups"].as_array().unwrap(), out["groups"].as_array().unwrap());
            assert_eq!(want.len(), got.len(), "{name}: group count");
            for (e, a) in want.iter().zip(got) {
                requests += 1;
                let key = e["key"].as_str().unwrap();
                assert_eq!(a["key"], e["key"], "{name}");
                if let Some(code) = e.get("error") {
                    errors += 1;
                    assert_eq!(a["error"], *code, "{name}/{key}");
                    assert!(a.get("resources").is_none(), "{name}/{key}");
                    assert_eq!((&a["held"], &a["findings"]), (&json!(false), &json!([])), "{name}/{key}");
                    continue;
                }
                assert_eq!(a["held"], json!(false), "{name}/{key}: held by the dates rule");
                assert_eq!(a["label"], json!("unchecked"), "{name}/{key}");
                assert_eq!(a["check"], Value::Null, "{name}/{key}");
                if let Some(d) = diff(&format!("{name}/{key}"), &e["resources"], &a["resources"]) {
                    failures.push(d);
                }
            }
        }
        assert!(cases >= 10, "expected 10 fixtures, found {cases}");
        assert!(requests >= 31, "expected 31 requests, found {requests}");
        assert_eq!(errors, 4);
        assert!(failures.is_empty(), "{} differ:\n{}", failures.len(), failures.join("\n"));
    }

    #[test]
    fn the_error_fixture_gives_its_four_codes() {
        let f = fixtures().into_iter().find(|(n, _)| n == "errors").unwrap().1;
        let out = crate::source_decode(&v1_input(&f["input"]["keys"], &f["input"]["rows"], "+02:00")).unwrap();
        let codes: Vec<_> = out["groups"].as_array().unwrap().iter().map(|g| g.get("error").and_then(Value::as_str).unwrap_or("-").to_string()).collect();
        assert_eq!(codes, ["-", "NO_REQUEST_ROWS", "NO_OBR_SET_ID", "NO_OBX_ID", "BAD_REQUEST_ID"]);
    }

    // ---- a base request to change ----

    fn plain() -> Value {
        fixtures().into_iter().find(|(n, _)| n == "plain-vl").unwrap().1["input"].clone()
    }
    /// The plain request with its order row's five dates and facility code set from `f`.
    fn with_row(f: impl FnOnce(&mut Map<String, Value>)) -> Value {
        let mut input = plain();
        f(input["rows"]["requests"][0].as_object_mut().unwrap());
        v1_input(&input["keys"], &input["rows"], "+02:00")
    }
    fn dates(set: &[(&str, Value)]) -> Value {
        let set: Vec<(String, Value)> = set.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
        with_row(move |r| {
            for k in ["SpecimenDateTime", "ReceivedDateTime", "RegisteredDateTime", "AnalysisDateTime", "AuthorisedDateTime"] {
                r.insert(k.into(), Value::Null);
            }
            for (k, v) in set {
                r.insert(k, v);
            }
        })
    }
    fn first(input: &Value) -> Value {
        crate::source_decode(input).unwrap()["groups"][0].clone()
    }
    fn pairs(g: &Value) -> Vec<Value> {
        g["findings"][0]["details"]["pairs"].as_array().unwrap().clone()
    }

    #[test]
    fn a_request_in_order_is_saved_unchecked_with_the_group_shape() {
        let g = first(&with_row(|_| {}));
        let mut keys: Vec<_> = g.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["check", "findings", "held", "key", "label", "laboratory", "resources"]);
        assert_eq!((&g["held"], &g["findings"], &g["check"], &g["label"]), (&json!(false), &json!([]), &Value::Null, &json!("unchecked")));
        assert!(!g["resources"].as_array().unwrap().is_empty());
    }

    const STEPS: [(&str, &str); 5] = [
        ("specimen", "SpecimenDateTime"),
        ("received", "ReceivedDateTime"),
        ("registered", "RegisteredDateTime"),
        ("analysed", "AnalysisDateTime"),
        ("authorised", "AuthorisedDateTime"),
    ];

    #[test]
    fn each_pair_out_of_order_holds_the_request_with_one_finding() {
        for (i, (en, ec)) in STEPS.iter().enumerate() {
            for (ln, lc) in &STEPS[i + 1..] {
                let g = first(&dates(&[(*ec, json!("2024-03-05T10:00:00.000")), (*lc, json!("2024-03-04T10:00:00.000"))]));
                assert_eq!((&g["held"], &g["label"], &g["check"]), (&json!(true), &json!("held_rules"), &Value::Null), "{en} {ln}");
                assert!(g.get("resources").is_none(), "{en} {ln}");
                assert_eq!(
                    g["findings"],
                    json!([{
                        "class": "dates_out_of_order",
                        "severity": "error",
                        "message": "1 pair(s) of dates are out of order.",
                        "details": { "pairs": [{ "earlier": en, "later": ln, "earlier_value": "2024-03-05T10:00:00.000", "later_value": "2024-03-04T10:00:00.000", "obr_set_ids": [1] }] }
                    }]),
                    "{en} {ln}"
                );
            }
        }
    }

    #[test]
    fn a_held_v1_request_reports_its_dates_as_read_and_a_correction_saves_it() {
        let input = dates(&[
            ("SpecimenDateTime", json!("2024-03-05T10:00:00.000")),
            ("ReceivedDateTime", json!("2024-03-04T10:00:00.000")),
        ]);
        let g = first(&input);
        assert_eq!(g["held"], json!(true));
        assert_eq!(g["fields"]["collected"], json!("2024-03-05T10:00:00.000"));
        assert_eq!(g["fields"]["received_in_lab"], json!("2024-03-04T10:00:00.000"));
        assert_eq!(g["fields"]["registered"], Value::Null);
        let key = input["keys"][0].as_str().unwrap().to_string();
        let mut fixed = input.clone();
        fixed["corrections"] = json!({ key.clone(): [{ "field": "collected", "value": "2024-03-03T10:00:00.000", "original": "2024-03-05T10:00:00.000", "reason": "year typed wrong", "by": "amina", "at": "2026-11-18T09:00:00.000Z" }] });
        let g = first(&fixed);
        assert_eq!((&g["held"], &g["label"]), (&json!(false), &json!("unchecked")));
        let sr = g["resources"].as_array().unwrap().iter().find(|r| r["resourceType"] == "ServiceRequest").unwrap();
        let code = |e: &Value| e["extension"][0]["valueCoding"]["code"].as_str().map(str::to_string);
        let codes: Vec<Option<String>> = sr["extension"].as_array().unwrap().iter().map(code).collect();
        assert!(codes.contains(&Some("v1-corrected".into())) && codes.contains(&Some("v1-corrections".into())), "{codes:?}");
        // A field v1 has no column for is an error group.
        let mut bad = input.clone();
        bad["corrections"] = json!({ key.clone(): [{ "field": "sex", "value": "F", "reason": "r", "by": "amina", "at": "t" }] });
        assert_eq!(first(&bad)["error"], json!("BAD_CORRECTION"));
    }

    #[test]
    fn several_pairs_in_one_finding_are_counted_and_listed_in_step_order() {
        let g = first(&dates(&[
            ("SpecimenDateTime", json!("2024-03-05T10:00:00.000")),
            ("ReceivedDateTime", json!("2024-03-04T10:00:00.000")),
            ("RegisteredDateTime", json!("2024-03-03T10:00:00.000")),
        ]));
        assert_eq!(g["findings"].as_array().unwrap().len(), 1);
        assert_eq!(g["findings"][0]["message"], "3 pair(s) of dates are out of order.");
        let names: Vec<_> = pairs(&g).iter().map(|p| format!("{}>{}", p["earlier"].as_str().unwrap(), p["later"].as_str().unwrap())).collect();
        assert_eq!(names, ["specimen>received", "specimen>registered", "received>registered"]);
    }

    #[test]
    fn dates_in_order_or_equal_do_not_hold() {
        let g = first(&dates(&[
            ("SpecimenDateTime", json!("2024-03-04T09:15:00.000")),
            ("ReceivedDateTime", json!("2024-03-04T09:15:00.000")),
            ("RegisteredDateTime", json!("2024-03-05T14:30:07.120")),
            ("AnalysisDateTime", json!("2024-03-06T10:00:00.000")),
            ("AuthorisedDateTime", json!("2024-03-06T16:45:30.000")),
        ]));
        assert_eq!(g["held"], json!(false));
    }

    #[test]
    fn the_allowance_and_the_day_rule_match_the_lab_system_rule() {
        let held = |a: &str, b: &str| first(&dates(&[("SpecimenDateTime", json!(a)), ("ReceivedDateTime", json!(b))]))["held"] == json!(true);
        // Both timed: ten minutes early is allowed, eleven is not.
        assert!(!held("2024-03-05T10:00:00.000", "2024-03-05T09:50:00.000"));
        assert!(held("2024-03-05T10:00:00.000", "2024-03-05T09:49:00.000"));
        // A date with no time on both sides: compared by day.
        assert!(!held("2024-03-05", "2024-03-05"));
        assert!(held("2024-03-05", "2024-03-04"));
        // A date with no time on one side: compared by day, so the same day is in order.
        assert!(!held("2024-03-05T23:00:00.000", "2024-03-05"));
        assert!(!held("2024-03-05", "2024-03-05T00:01:00.000"));
        assert!(held("2024-03-05T00:01:00.000", "2024-03-04"));
    }

    // ---- the forms CE stores: ISO with `Z`, a midnight, a date only, the placeholder ----

    fn held_pair(specimen: &str, received: &str) -> bool {
        first(&dates(&[("SpecimenDateTime", json!(specimen)), ("ReceivedDateTime", json!(received))]))["held"] == json!(true)
    }

    #[test]
    fn a_timed_value_with_z_is_read_with_and_without_a_fraction() {
        // Ten minutes early is allowed, eleven is not, as for a value with no `Z`.
        assert!(!held_pair("2024-03-05T10:00:00.000Z", "2024-03-05T09:50:00.000Z"));
        assert!(held_pair("2024-03-05T10:00:00.000Z", "2024-03-05T09:49:00.000Z"));
        assert!(!held_pair("2024-03-05T10:00:00Z", "2024-03-05T09:50:00Z"));
        assert!(held_pair("2024-03-05T10:00:00Z", "2024-03-05T09:49:00Z"));
        assert!(held_pair("2024-03-06T10:00:00.000Z", "2024-03-05T10:00:00Z"));
    }

    #[test]
    fn a_midnight_is_a_date_with_no_time_and_is_compared_by_day() {
        // The pair the real run showed: a timed specimen, a received value at midnight.
        assert!(!held_pair("2024-03-05T09:15:00.000Z", "2024-03-05T00:00:00.000Z"));
        assert!(held_pair("2024-03-06T09:15:00.000Z", "2024-03-05T00:00:00.000Z"));
        assert!(!held_pair("2024-03-05T09:15:00Z", "2024-03-05T00:00:00Z"));
        assert!(!held_pair("2024-03-05T09:15:00.000", "2024-03-05T00:00:00.000"));
        // A midnight on the earlier side is compared by day too.
        assert!(!held_pair("2024-03-05T00:00:00.000Z", "2024-03-05T00:00:00.000Z"));
        assert!(held_pair("2024-03-06T00:00:00.000Z", "2024-03-05T23:59:00.000Z"));
        // A date only, as before.
        assert!(!held_pair("2024-03-05T09:15:00.000Z", "2024-03-05"));
        assert!(held_pair("2024-03-06T09:15:00.000Z", "2024-03-05"));
    }

    #[test]
    fn the_placeholder_date_is_no_step() {
        for placeholder in ["1900-01-01T00:00:00.000Z", "1900-01-01T00:00:00Z", "1900-01-01T00:00:00.000", "1900-01-01"] {
            assert!(!held_pair("2024-03-05T09:15:00.000Z", placeholder), "{placeholder}");
            let g = first(&dates(&[
                ("SpecimenDateTime", json!("2024-03-05T10:00:00.000Z")),
                ("ReceivedDateTime", json!(placeholder)),
                ("AuthorisedDateTime", json!("2024-03-01T10:00:00.000Z")),
            ]));
            let p = pairs(&g);
            assert_eq!(p.len(), 1, "{placeholder}");
            assert_eq!((&p[0]["earlier"], &p[0]["later"]), (&json!("specimen"), &json!("authorised")), "{placeholder}");
        }
    }

    #[test]
    fn a_value_the_check_reads_as_empty_is_no_step() {
        for empty in ["", "   ", "\u{a0}"] {
            assert!(!held_pair("2024-03-05T09:15:00.000Z", empty), "{empty:?}");
        }
    }

    #[test]
    fn an_equal_pair_on_several_order_rows_is_listed_once_with_its_rows() {
        let mut input = plain();
        let row = input["rows"]["requests"][0].as_object_mut().unwrap();
        for k in ["SpecimenDateTime", "ReceivedDateTime", "RegisteredDateTime", "AnalysisDateTime", "AuthorisedDateTime"] {
            row.insert(k.into(), Value::Null);
        }
        row.insert("SpecimenDateTime".into(), json!("2024-03-06T09:15:00.000Z"));
        row.insert("ReceivedDateTime".into(), json!("2024-03-05T00:00:00.000Z"));
        let base = input["rows"]["requests"][0].clone();
        let result = input["rows"]["results"][0].clone();
        for set in [3, 2] {
            let mut r = base.clone();
            r["OBRSetID"] = json!(set);
            input["rows"]["requests"].as_array_mut().unwrap().push(r);
            let mut res = result.clone();
            res["OBRSetID"] = json!(set);
            input["rows"]["results"].as_array_mut().unwrap().push(res);
        }
        // A fourth row whose pair differs in a value stays its own pair.
        let mut other = base.clone();
        other["OBRSetID"] = json!(4);
        other["SpecimenDateTime"] = json!("2024-03-07T09:15:00.000Z");
        input["rows"]["requests"].as_array_mut().unwrap().push(other);
        let mut res = result.clone();
        res["OBRSetID"] = json!(4);
        input["rows"]["results"].as_array_mut().unwrap().push(res);
        let g = first(&v1_input(&input["keys"], &input["rows"], "+02:00"));
        assert_eq!(g["held"], json!(true), "{g}");
        assert_eq!(g["findings"][0]["message"], "2 pair(s) of dates are out of order.");
        assert_eq!(
            g["findings"][0]["details"]["pairs"],
            json!([
                { "earlier": "specimen", "later": "received", "earlier_value": "2024-03-06T09:15:00.000Z", "later_value": "2024-03-05T00:00:00.000Z", "obr_set_ids": [1, 2, 3] },
                { "earlier": "specimen", "later": "received", "earlier_value": "2024-03-07T09:15:00.000Z", "later_value": "2024-03-05T00:00:00.000Z", "obr_set_ids": [4] }
            ])
        );
    }

    #[test]
    fn a_missing_step_makes_no_pair() {
        for set in [
            vec![],
            vec![("SpecimenDateTime", json!("2024-03-05T10:00:00.000"))],
            vec![("SpecimenDateTime", json!("2024-03-05T10:00:00.000")), ("RegisteredDateTime", json!("2024-03-06T10:00:00.000"))],
            vec![("AuthorisedDateTime", json!("2024-03-01T10:00:00.000"))],
        ] {
            assert_eq!(first(&dates(&set))["held"], json!(false), "{set:?}");
        }
    }

    #[test]
    fn a_value_that_is_not_a_date_is_skipped_not_an_error() {
        let g = first(&dates(&[
            ("SpecimenDateTime", json!("2024-03-05T10:00:00.000")),
            ("ReceivedDateTime", json!("not a date")),
            ("RegisteredDateTime", json!(20240301)),
            ("AnalysisDateTime", json!("")),
            ("AuthorisedDateTime", json!("2024-03-06T10:00:00.000")),
        ]));
        assert_eq!(g["held"], json!(false));
        assert!(g.get("error").is_none());
        // The readable pair still counts beside an unreadable step.
        let g = first(&dates(&[
            ("SpecimenDateTime", json!("2024-03-05T10:00:00.000")),
            ("ReceivedDateTime", json!("not a date")),
            ("AuthorisedDateTime", json!("2024-03-01T10:00:00.000")),
        ]));
        assert_eq!(pairs(&g).len(), 1);
        assert_eq!(pairs(&g)[0]["later"], "authorised");
    }

    #[test]
    fn two_order_rows_with_one_bad_hold_the_request_naming_that_row() {
        let mut input = plain();
        let mut second = input["rows"]["requests"][0].clone();
        second["OBRSetID"] = json!(2);
        second["AnalysisDateTime"] = json!("2024-03-06T10:00:00.000");
        second["AuthorisedDateTime"] = json!("2024-03-06T09:00:00.000");
        let mut result = input["rows"]["results"][0].clone();
        result["OBRSetID"] = json!(2);
        input["rows"]["requests"].as_array_mut().unwrap().push(second);
        input["rows"]["results"].as_array_mut().unwrap().push(result);
        let g = first(&v1_input(&input["keys"], &input["rows"], "+02:00"));
        assert_eq!(g["held"], json!(true), "{g}");
        let p = pairs(&g);
        assert_eq!(p.len(), 1);
        assert_eq!((&p[0]["obr_set_ids"], &p[0]["earlier"], &p[0]["later"]), (&json!([2]), &json!("analysed"), &json!("authorised")));
    }

    #[test]
    fn the_rule_runs_only_on_a_request_that_mapped() {
        let g = first(&with_row(|r| {
            r.remove("OBRSetID");
            r.insert("SpecimenDateTime".into(), json!("2024-03-05T10:00:00.000"));
            r.insert("ReceivedDateTime".into(), json!("2024-03-01T10:00:00.000"));
        }));
        assert_eq!(g["error"], "NO_OBR_SET_ID");
        assert_eq!((&g["held"], &g["findings"]), (&json!(false), &json!([])));
        assert!(g.get("resources").is_none() && g.get("label").is_none() && g.get("check").is_none());
    }

    #[test]
    fn the_dates_stay_in_the_finding_and_the_fields_and_nowhere_else() {
        // `fields` carries the values as read for a person to correct (CE design
        // 2026-11-18-held-corrections). CE keeps it with `findings`, in the held store only.
        let input = dates(&[("SpecimenDateTime", json!("2024-03-05T10:00:00.000")), ("ReceivedDateTime", json!("2024-03-04T10:00:00.000"))]);
        let g = first(&input);
        let mut other = g.clone();
        other.as_object_mut().unwrap().remove("findings");
        other.as_object_mut().unwrap().remove("fields");
        assert!(!other.to_string().contains("2024-03-0"));
    }

    // ---- the laboratory ----

    fn lab(code: Value) -> Value {
        first(&with_row(move |r| {
            r.insert("ReceivingFacilityCode".into(), code);
        }))["laboratory"]
            .clone()
    }

    #[test]
    fn the_laboratory_is_the_trimmed_receiving_code_when_it_fits() {
        assert_eq!(lab(json!("LAB1")), json!({ "code": "LAB1" }));
        assert_eq!(lab(json!("  Lab-1.a_b ")), json!({ "code": "Lab-1.a_b" }));
        assert_eq!(lab(json!("A".repeat(32))), json!({ "code": "A".repeat(32) }));
    }

    #[test]
    fn the_laboratory_is_none_when_it_does_not_fit() {
        for bad in [json!(""), json!("   "), json!("A".repeat(33)), json!("LA B"), json!("LAB/1"), json!("LAB\u{e9}"), json!(null), json!(7)] {
            assert_eq!(lab(bad.clone()), json!({ "code": null }), "{bad}");
        }
        let g = first(&with_row(|r| {
            r.remove("ReceivingFacilityCode");
        }));
        assert_eq!(g["laboratory"], json!({ "code": null }));
    }

    #[test]
    fn the_first_order_row_gives_the_laboratory() {
        let mut input = plain();
        let mut second = input["rows"]["requests"][0].clone();
        second["OBRSetID"] = json!(2);
        input["rows"]["requests"][0]["ReceivingFacilityCode"] = json!("FIRST");
        second["ReceivingFacilityCode"] = json!("SECOND");
        input["rows"]["requests"].as_array_mut().unwrap().push(second);
        assert_eq!(first(&v1_input(&input["keys"], &input["rows"], "Z"))["laboratory"], json!({ "code": "FIRST" }));
    }

    #[test]
    fn an_error_group_with_an_order_row_carries_the_laboratory() {
        let g = first(&with_row(|r| {
            r.remove("OBRSetID");
            r.insert("ReceivingFacilityCode".into(), json!("LAB9"));
        }));
        assert_eq!(g["error"], "NO_OBR_SET_ID");
        assert_eq!(g["laboratory"], json!({ "code": "LAB9" }));
        let g = first(&with_row(|r| {
            r.remove("OBRSetID");
            r.insert("ReceivingFacilityCode".into(), json!("LA B"));
        }));
        assert_eq!(g["laboratory"], json!({ "code": null }));
    }

    #[test]
    fn an_error_group_with_no_order_row_has_no_laboratory() {
        let input = v1_input(&json!(["NOSUCH"]), &json!({ "requests": [], "results": [] }), "Z");
        let g = first(&input);
        assert_eq!(g, json!({ "key": "NOSUCH", "held": false, "findings": [], "error": "NO_REQUEST_ROWS" }));
    }

    #[test]
    fn a_held_group_has_exactly_its_keys_and_the_laboratory() {
        let g = first(&dates(&[("SpecimenDateTime", json!("2024-03-05T10:00:00.000")), ("ReceivedDateTime", json!("2024-03-04T10:00:00.000"))]));
        let mut keys: Vec<_> = g.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["check", "fields", "findings", "held", "key", "label", "laboratory"]);
        assert_eq!(g["held"], json!(true));
        assert!(g["laboratory"].get("code").is_some(), "{g}");
    }

    #[test]
    fn patients_or_ast_that_is_not_a_list_counts_as_empty() {
        for bad in [json!(null), json!({}), json!("x"), json!(5)] {
            let f = plain();
            for name in ["patients", "ast"] {
                let mut rows = f["rows"].clone();
                rows[name] = bad.clone();
                let mut empty = f["rows"].clone();
                empty[name] = json!([]);
                let got = crate::source_decode(&v1_input(&f["keys"], &rows, "+02:00")).unwrap();
                assert_eq!(got, crate::source_decode(&v1_input(&f["keys"], &empty, "+02:00")).unwrap(), "{name} {bad}");
            }
        }
    }

    #[test]
    fn a_kind_that_is_not_openldr_v1_does_not_take_the_v1_path() {
        for kind in [json!("x"), json!(5), json!(null), json!("lab-system")] {
            let mut input = v1_input(&json!([]), &json!({ "requests": [], "results": [] }), "Z");
            input["options"]["kind"] = kind.clone();
            // The lab-system path asks for a site first; the v1 path would have answered.
            assert_eq!(crate::source_decode(&input).unwrap_err(), "site must name a known site", "{kind}");
        }
    }

    #[test]
    fn a_repeated_key_gives_one_group_each_and_they_are_equal() {
        let f = plain();
        let key = f["keys"][0].clone();
        let out = crate::source_decode(&v1_input(&json!([key, key]), &f["rows"], "+02:00")).unwrap();
        let groups = out["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0], groups[1]);
    }

    #[test]
    fn a_no_break_space_round_a_laboratory_code_is_trimmed() {
        assert_eq!(lab(json!("\u{a0}LAB1\u{a0}")), json!({ "code": "LAB1" }));
    }

    // ---- the call ----

    #[test]
    fn groups_come_back_one_per_key_in_key_order() {
        let f = fixtures().into_iter().find(|(n, _)| n == "errors").unwrap().1;
        let out = crate::source_decode(&v1_input(&f["input"]["keys"], &f["input"]["rows"], "+02:00")).unwrap();
        let got: Vec<_> = out["groups"].as_array().unwrap().iter().map(|g| g["key"].clone()).collect();
        assert_eq!(Value::Array(got), f["input"]["keys"]);
    }

    #[test]
    fn tz_is_required_with_the_originals_message() {
        let msg = "option tz is required: the site's UTC offset, like +02:00, or Z";
        for tz in [json!(null), json!(""), json!("UTC"), json!("+2:00"), json!(3)] {
            let mut input = v1_input(&json!([]), &json!({ "requests": [], "results": [] }), "Z");
            input["options"]["tz"] = tz.clone();
            assert_eq!(crate::source_decode(&input).unwrap_err(), msg, "{tz}");
        }
        let mut input = v1_input(&json!([]), &json!({ "requests": [], "results": [] }), "Z");
        input["options"].as_object_mut().unwrap().remove("tz");
        assert_eq!(crate::source_decode(&input).unwrap_err(), msg);
        input["options"]["tz"] = json!(" +03:00 ");
        assert!(crate::source_decode(&input).is_ok());
    }

    #[test]
    fn requests_and_results_must_be_lists_and_patients_and_ast_may_be_missing() {
        let bad = |rows: Value| crate::source_decode(&v1_input(&json!([]), &rows, "Z")).unwrap_err();
        for rows in [json!(null), json!({}), json!({ "requests": [] }), json!({ "results": [] }), json!({ "requests": {}, "results": [] }), json!({ "requests": [], "results": "x" })] {
            assert_eq!(bad(rows.clone()), "rows must hold the lists requests and results", "{rows}");
        }
        assert!(crate::source_decode(&v1_input(&json!([]), &json!({ "requests": [], "results": [] }), "Z")).is_ok());
        let f = plain();
        let mut rows = f["rows"].clone();
        rows.as_object_mut().unwrap().remove("patients");
        rows.as_object_mut().unwrap().remove("ast");
        let g = first(&v1_input(&f["keys"], &rows, "+02:00"));
        assert!(g.get("error").is_none(), "{g}");
    }

    #[test]
    fn keys_must_be_a_list_of_texts() {
        for keys in [json!(null), json!("a"), json!([1]), json!(["a", null])] {
            let e = crate::source_decode(&v1_input(&keys, &json!({ "requests": [], "results": [] }), "Z")).unwrap_err();
            assert_eq!(e, "keys must be a list of texts", "{keys}");
        }
    }

    #[test]
    fn twins_dictionaries_and_now_are_ignored() {
        let mut input = v1_input(&plain()["keys"], &plain()["rows"], "+02:00");
        let want = crate::source_decode(&input).unwrap();
        input["twins"] = json!("junk");
        input["dictionaries"] = json!(5);
        input["now"] = json!("not a time");
        assert_eq!(crate::source_decode(&input).unwrap(), want);
    }

    #[test]
    fn no_kind_or_lab_system_runs_the_lab_system_path() {
        for kind in [None, Some("lab-system")] {
            let mut input = json!({ "options": { "tz": "Z" } });
            if let Some(k) = kind {
                input["options"]["kind"] = json!(k);
            }
            assert_eq!(crate::source_decode(&input).unwrap_err(), "site must name a known site");
        }
    }

    #[test]
    fn the_ported_attribute_rules_match_the_fixture_they_came_from() {
        let (_, f) = fixtures().into_iter().find(|(n, _)| n == "attribute-rules").unwrap();
        let want: Vec<(String, String, String)> = f["rules"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["column"].as_str().unwrap().into(), r["code"].as_str().unwrap().into(), r["kind"].as_str().unwrap().into()))
            .collect();
        let got: Vec<(String, String, String)> = rules::RULES.iter().map(|r| (r.column.into(), r.code.into(), r.kind.name().into())).collect();
        assert_eq!(want, got);
    }
}
