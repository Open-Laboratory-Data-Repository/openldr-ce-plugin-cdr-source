//! The decode entrypoint: a page of requests in, findings, a hold flag and FHIR resources out.
//!
//! Layer proven by the tests here: the joined stages, natively, on the made-up fixtures. Not
//! proven: the wasm build, CE's call into it, and real rows.

use crate::audit::audit;
use crate::codebook::Codebook;
use crate::dict::Dictionaries;
use crate::fhir::resources;
use crate::options::{parse_decode_options, DecodeOptions};
use crate::payload::PayloadCtx;
use crate::payload_results::to_payload;
use crate::request::{decode_request, PageRows};
use serde_json::{json, Value};

const NOW_MESSAGE: &str = "now must be a time like 2026-01-01T00:00:00.000Z";

/// Milliseconds since 1970 of `YYYY-MM-DDTHH:MM:SS`, an optional fraction of 1 to 9 digits and
/// `Z`. A fraction finer than a millisecond is cut, as JavaScript's `Date` cuts it.
pub fn parse_now(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    let body = b.strip_suffix(b"Z")?;
    if body.len() < 19 {
        return None;
    }
    let (main, rest) = body.split_at(19);
    let digits = |from: usize, to: usize| -> Option<i64> {
        let part = main.get(from..to)?;
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    if main[4] != b'-' || main[7] != b'-' || main[10] != b'T' || main[13] != b':' || main[16] != b':' {
        return None;
    }
    let (y, mo, d) = (digits(0, 4)?, digits(5, 7)?, digits(8, 10)?);
    let (h, mi, sec) = (digits(11, 13)?, digits(14, 16)?, digits(17, 19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 59 {
        return None;
    }
    let ms = match rest {
        [] => 0,
        [b'.', frac @ ..] if (1..=9).contains(&frac.len()) && frac.iter().all(u8::is_ascii_digit) => {
            let mut v = 0i64;
            for i in 0..3 {
                v = v * 10 + frac.get(i).map_or(0, |c| i64::from(c - b'0'));
            }
            v
        }
        _ => return None,
    };
    let days = crate::dates::days_from_civil(i128::from(y), i128::from(mo), i128::from(d)) as i64;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + sec * 1000 + ms)
}

/// The dictionary sets a decode call must be given, as the copy names them.
const SETS: [&str; 6] = ["parameters", "panels", "locations", "users", "comments", "wards"];
/// The details of a request a decode call must be given, as the copy names them.
const DETAILS: [&str; 6] = ["registration", "tests", "texts", "audit", "births", "taken"];

/// True when `v` is an object that holds a list under every name.
fn holds_lists(v: Option<&Value>, names: &[&str]) -> bool {
    v.and_then(Value::as_object).is_some_and(|m| names.iter().all(|n| m.get(*n).is_some_and(Value::is_array)))
}

/// Decodes one page. See the README for the input and the output.
///
/// A bad option, dictionary set, `now`, `keys` or `rows` fails the call with a fixed message. A
/// missing set or detail fails it too, so a host that leaves one out learns of it. A request that
/// fails gives its own group an `error` code. Neither holds a row value.
pub fn source_decode(input: &Value) -> Result<Value, String> {
    let options = parse_decode_options(input.get("options").unwrap_or(&Value::Null))?;
    let now = input.get("now").and_then(Value::as_str).ok_or(NOW_MESSAGE)?;
    let now_ms = parse_now(now).ok_or(NOW_MESSAGE)?;
    if !holds_lists(input.get("dictionaries"), &SETS) {
        return Err("dictionaries must hold the six sets".into());
    }
    let dictionaries = input.get("dictionaries").unwrap_or(&Value::Null);
    let dict = Dictionaries::from_rows(dictionaries)?;
    let cb = Codebook::from_rows(dictionaries, options.site.limits)?;
    let keys: Vec<&str> = match input.get("keys") {
        Some(Value::Array(list)) => list.iter().map(Value::as_str).collect::<Option<_>>(),
        _ => None,
    }
    .ok_or("keys must be a list of texts")?;
    if !holds_lists(input.get("rows"), &DETAILS) {
        return Err("rows must hold the six details".into());
    }
    let page = PageRows::new(input.get("rows").unwrap_or(&Value::Null));

    let groups: Vec<Value> = keys.iter().map(|key| decode_one(key, &page, &dict, &cb, &options, now, now_ms)).collect();
    Ok(json!({ "groups": groups }))
}

fn decode_one(key: &str, page: &PageRows, dict: &Dictionaries, cb: &Codebook, options: &DecodeOptions, now: &str, now_ms: i64) -> Value {
    let req = match decode_request(key, page, dict) {
        Ok(r) => r,
        Err(code) => return json!({ "key": key, "held": false, "findings": [], "error": code }),
    };
    let report = audit(&req, &options.prefix, cb, options.site.doc_panels, now_ms);
    let findings = report.to_json()["anomalies"].take();
    if report.held() {
        return json!({ "key": key, "held": true, "findings": findings });
    }
    let ctx = PayloadCtx { opts: options, cb, audit: Some(&report), now_iso: now };
    let payload = to_payload(&req, &ctx);
    match resources(&req, &payload, &ctx) {
        Ok(list) => json!({ "key": key, "held": false, "findings": findings, "resources": list }),
        Err(code) => json!({ "key": key, "held": false, "findings": findings, "error": code }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    const NOW: &str = "2026-01-01T00:00:00.000Z";

    fn fixtures() -> Vec<(String, Value)> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        let mut out = Vec::new();
        for entry in fs::read_dir(&dir).expect("tests/fixtures exists") {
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

    fn fixture(name: &str) -> Value {
        fixtures().into_iter().find(|(n, _)| n == name).unwrap_or_else(|| panic!("no fixture {name}")).1
    }

    /// One page from the named fixtures: every key, every detail's rows joined. The fixtures'
    /// options, `now` and dictionaries are the same in all of them (checked by the page test).
    fn page(names: &[&str]) -> Value {
        let mut keys = Vec::new();
        let mut rows = serde_json::Map::new();
        let mut first: Option<Value> = None;
        for name in names {
            let f = fixture(name);
            let input = &f["input"];
            keys.push(input["key"].clone());
            for (detail, list) in input["rows"].as_object().unwrap() {
                let slot = rows.entry(detail.clone()).or_insert(json!([]));
                slot.as_array_mut().unwrap().extend(list.as_array().unwrap().iter().cloned());
            }
            if first.is_none() {
                first = Some(input.clone());
            }
        }
        let first = first.unwrap();
        json!({ "options": first["options"], "now": first["now"], "dictionaries": first["dictionaries"], "keys": keys, "rows": rows })
    }

    fn groups(out: &Value) -> &Vec<Value> {
        out["groups"].as_array().expect("groups is a list")
    }

    #[test]
    fn one_group_per_key_in_the_order_given() {
        let input = page(&["plain-numeric", "two-runs", "no-test-rows"]);
        let out = source_decode(&input).unwrap();
        let keys: Vec<&str> = groups(&out).iter().map(|g| g["key"].as_str().unwrap()).collect();
        let want: Vec<&str> = input["keys"].as_array().unwrap().iter().map(|k| k.as_str().unwrap()).collect();
        assert_eq!(keys, want);
        let mut reversed = input.clone();
        reversed["keys"].as_array_mut().unwrap().reverse();
        let out = source_decode(&reversed).unwrap();
        let keys: Vec<&str> = groups(&out).iter().map(|g| g["key"].as_str().unwrap()).collect();
        assert_eq!(keys, want.iter().rev().cloned().collect::<Vec<_>>());
    }

    /// The first fixture whose expected audit is (or is not) held.
    fn first_with(held: bool) -> String {
        fixtures()
            .into_iter()
            .find(|(_, f)| (f["expected"]["audit"]["max_severity"] == "error") == held && (held || f["expected"]["fhir"]["resources"].is_array()))
            .unwrap()
            .0
    }

    #[test]
    fn a_held_request_has_findings_and_no_resources() {
        let name = first_with(true);
        let f = fixture(&name);
        let out = source_decode(&page(&[&name])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["held"], json!(true));
        assert_eq!(g["findings"], f["expected"]["audit"]["anomalies"]);
        assert!(g.as_object().unwrap().get("resources").is_none(), "{name}");
        assert!(g.as_object().unwrap().get("error").is_none(), "{name}");
    }

    #[test]
    fn a_clean_request_has_resources_and_held_false() {
        let name = first_with(false);
        let f = fixture(&name);
        let out = source_decode(&page(&[&name])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["held"], json!(false));
        assert_eq!(g["resources"], f["expected"]["fhir"]["resources"]);
        assert!(!g["resources"].as_array().unwrap().is_empty());
        assert!(g.as_object().unwrap().get("error").is_none());
    }

    #[test]
    fn one_bad_request_does_not_fail_its_page() {
        let clean: Vec<String> = fixtures()
            .into_iter()
            .filter(|(_, f)| f["expected"]["audit"]["max_severity"] != "error" && f["expected"]["fhir"]["resources"].is_array())
            .map(|(n, _)| n)
            .collect();
        assert!(clean.len() >= 2, "{clean:?}");
        let mut input = page(&[&clean[0], &clean[1]]);
        let keys = input["keys"].as_array_mut().unwrap();
        keys.insert(1, json!("ZZNOSUCHKEY"));
        let out = source_decode(&input).unwrap();
        let g = groups(&out);
        assert_eq!(g.len(), 3);
        assert_eq!(g[1], json!({ "key": "ZZNOSUCHKEY", "held": false, "findings": [], "error": "NO_REGISTRATION" }));
        for i in [0usize, 2] {
            assert_eq!(g[i]["held"], json!(false));
            assert!(g[i]["resources"].as_array().is_some_and(|r| !r.is_empty()));
        }
    }

    #[test]
    fn a_request_with_no_ordered_panels_is_an_error_not_a_panic() {
        let f = fixture("no-ordered-panels");
        assert_eq!(f["expected"]["fhir"]["error"], json!(true));
        let out = source_decode(&page(&["no-ordered-panels"])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["held"], json!(false));
        assert_eq!(g["error"], json!("NO_LAB_REQUESTS"));
        assert!(g.as_object().unwrap().get("resources").is_none());
        assert_eq!(g["findings"], f["expected"]["audit"]["anomalies"]);
    }

    #[test]
    fn a_missing_now_fails_the_call() {
        let want = Err("now must be a time like 2026-01-01T00:00:00.000Z".to_string());
        let mut input = page(&["plain-numeric"]);
        input.as_object_mut().unwrap().remove("now");
        assert_eq!(source_decode(&input), want);
        for bad in [json!(null), json!(5), json!(""), json!("2026-01-01"), json!("2026-01-01T00:00:00"), json!("2026-01-01 00:00:00Z"), json!("2026-13-01T00:00:00Z"), json!("2026-01-01T24:00:00Z"), json!("2026-01-01T00:00:00.Z"), json!("2026-01-01T00:00:00.1234567890Z"), json!("2026-01-01T00:00:00+00:00")] {
            input["now"] = bad.clone();
            assert_eq!(source_decode(&input), want, "{bad}");
        }
    }

    #[test]
    fn now_reads_as_utc_milliseconds() {
        assert_eq!(parse_now("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(parse_now("2026-01-01T00:00:00.000Z"), Some(1_767_225_600_000));
        assert_eq!(parse_now("2019-03-04T07:00:05.250Z"), Some(1_551_682_805_250));
        assert_eq!(parse_now("2026-01-01T00:00:00Z"), Some(1_767_225_600_000));
        assert_eq!(parse_now("2026-01-01T00:00:00.5Z"), Some(1_767_225_600_500));
        assert_eq!(parse_now("2026-01-01T00:00:00.123456789Z"), Some(1_767_225_600_123));
        assert_eq!(parse_now("2026-01-01T00:00:00.000z"), None);
        assert_eq!(parse_now("+026-01-01T00:00:00Z"), None);
    }

    #[test]
    fn an_unknown_site_fails_the_call() {
        let mut input = page(&["plain-numeric"]);
        input["options"]["site"] = json!("nowhere");
        assert_eq!(source_decode(&input), Err("site must name a known site".to_string()));
        input["options"] = json!(null);
        assert_eq!(source_decode(&input), Err("site must name a known site".to_string()));
    }

    #[test]
    fn a_bad_dictionary_set_fails_the_call() {
        let mut input = page(&["plain-numeric"]);
        input["dictionaries"]["parameters"] = json!(["ZZ-SECRET-VALUE"]);
        let e = source_decode(&input).unwrap_err();
        assert_eq!(e, "parameters must be a list of rows");
        assert!(!e.contains("ZZ-SECRET"));
    }

    #[test]
    fn a_missing_dictionary_set_fails_the_call() {
        let want = Err("dictionaries must hold the six sets".to_string());
        let good = page(&["plain-numeric"]);
        for set in ["parameters", "panels", "locations", "users", "comments", "wards"] {
            let mut input = good.clone();
            input["dictionaries"].as_object_mut().unwrap().remove(set);
            assert_eq!(source_decode(&input), want, "{set} missing");
            for bad in [json!(null), json!("ZZ-SECRET-VALUE"), json!({})] {
                input["dictionaries"][set] = bad.clone();
                assert_eq!(source_decode(&input), want, "{set} = {bad}");
            }
        }
        for bad in [json!(null), json!([]), json!("x"), json!({})] {
            let mut input = good.clone();
            input["dictionaries"] = bad.clone();
            assert_eq!(source_decode(&input), want, "{bad}");
        }
        let mut input = good.clone();
        input.as_object_mut().unwrap().remove("dictionaries");
        assert_eq!(source_decode(&input), want);
        // A set name the plugin does not use is ignored.
        let mut input = good.clone();
        input["dictionaries"]["extra"] = json!(5);
        assert!(source_decode(&input).is_ok());
    }

    #[test]
    fn a_missing_detail_fails_the_call() {
        let want = Err("rows must hold the six details".to_string());
        let good = page(&["plain-numeric"]);
        for detail in ["registration", "tests", "texts", "audit", "births", "taken"] {
            let mut input = good.clone();
            input["rows"].as_object_mut().unwrap().remove(detail);
            assert_eq!(source_decode(&input), want, "{detail} missing");
            for bad in [json!(null), json!("ZZ-SECRET-VALUE"), json!({})] {
                input["rows"][detail] = bad.clone();
                assert_eq!(source_decode(&input), want, "{detail} = {bad}");
            }
        }
    }

    #[test]
    fn keys_must_be_a_list_of_texts() {
        let want = Err("keys must be a list of texts".to_string());
        let mut input = page(&["plain-numeric"]);
        for bad in [json!(5), json!("ZZFIX00001"), json!(null), json!([1]), json!(["ZZFIX00001", null]), json!({})] {
            input["keys"] = bad;
            assert_eq!(source_decode(&input), want);
        }
        input.as_object_mut().unwrap().remove("keys");
        assert_eq!(source_decode(&input), want);
        input["keys"] = json!([]);
        assert_eq!(source_decode(&input), Ok(json!({ "groups": [] })));
    }

    #[test]
    fn odd_input_never_panics() {
        let good = page(&["plain-numeric"]);
        for input in [json!(null), json!([]), json!("x"), json!(7), json!({})] {
            assert!(source_decode(&input).is_err());
        }
        let mut no_rows = good.clone();
        no_rows.as_object_mut().unwrap().remove("rows");
        for rows in [None, Some(json!(null)), Some(json!([])), Some(json!("x")), Some(json!({ "registration": 5, "tests": [1, null, "x"] }))] {
            let mut input = no_rows.clone();
            if let Some(r) = rows {
                input["rows"] = r;
            }
            assert_eq!(source_decode(&input), Err("rows must hold the six details".to_string()));
        }
        // Six lists that hold odd items, or no row for the key, give the request an error.
        let empty = json!({ "registration": [], "tests": [], "texts": [], "audit": [], "births": [], "taken": [] });
        let mut odd = empty.clone();
        odd["registration"] = json!([5, null, "x", {}]);
        odd["tests"] = json!([1, null, "x"]);
        for rows in [empty, odd] {
            let mut input = no_rows.clone();
            input["rows"] = rows;
            let out = source_decode(&input).unwrap();
            assert_eq!(groups(&out)[0]["error"], json!("NO_REGISTRATION"));
        }
        let mut no_dict = good.clone();
        no_dict.as_object_mut().unwrap().remove("dictionaries");
        let _ = source_decode(&no_dict);
        no_dict["dictionaries"] = json!([1]);
        let _ = source_decode(&no_dict);
        let mut odd_key = good.clone();
        odd_key["keys"] = json!(["", "\u{0}", "é\u{1F600}", "x".repeat(5000)]);
        let out = source_decode(&odd_key).unwrap();
        assert_eq!(groups(&out).len(), 4);
    }

    #[test]
    fn an_error_carries_a_code_and_no_row_value() {
        let mut input = page(&["plain-numeric"]);
        input["keys"] = json!(["ZZ-NOT-A-KEY"]);
        let out = source_decode(&input).unwrap();
        let g = &groups(&out)[0];
        let code = g["error"].as_str().unwrap();
        assert!(code.bytes().all(|b| b.is_ascii_uppercase() || b == b'_'), "{code}");
    }

    #[test]
    fn the_page_equals_the_stages_run_one_by_one() {
        let all = fixtures();
        assert!(all.len() >= 36, "fixtures went missing: {}", all.len());
        // Every fixture carries the same made-up dictionaries, options and clock, so one page can
        // use the first fixture's. If a fixture ever differs, this test must be reworked.
        for (name, f) in &all {
            assert_eq!(f["input"]["dictionaries"], all[0].1["input"]["dictionaries"], "{name}");
            assert_eq!(f["input"]["options"], all[0].1["input"]["options"], "{name}");
            assert_eq!(f["input"]["now"], all[0].1["input"]["now"], "{name}");
        }
        assert_eq!(all[0].1["input"]["now"], json!(NOW));
        let names: Vec<&str> = all.iter().map(|(n, _)| n.as_str()).collect();
        let out = source_decode(&page(&names)).unwrap();
        let g = groups(&out);
        assert_eq!(g.len(), all.len());
        let (mut held, mut clean, mut errors) = (0, 0, 0);
        for ((name, f), group) in all.iter().zip(g) {
            assert_eq!(group["key"], f["input"]["key"], "{name}");
            let audit = crate::fixture_overrides::expected(name, "audit", f);
            let fhir = crate::fixture_overrides::expected(name, "fhir", f);
            let is_held = audit["max_severity"] == "error";
            assert_eq!(group["held"], json!(is_held), "{name}");
            assert_eq!(group["findings"], audit["anomalies"], "{name}");
            let obj = group.as_object().unwrap();
            if is_held {
                held += 1;
                assert!(!obj.contains_key("resources") && !obj.contains_key("error"), "{name}");
            } else if fhir["error"] == json!(true) {
                errors += 1;
                assert!(obj.contains_key("error") && !obj.contains_key("resources"), "{name}");
            } else {
                clean += 1;
                assert!(fhir["resources"].is_array(), "{name}");
                assert_eq!(group["resources"], fhir["resources"], "{name}");
                assert!(!obj.contains_key("error"), "{name}");
            }
        }
        assert_eq!((held, clean, errors), (39, 6, 1));
    }
}
