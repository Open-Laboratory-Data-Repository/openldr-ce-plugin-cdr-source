//! The decode entrypoint: a page of requests in, findings, a hold flag and FHIR resources out.
//!
//! Layer proven by the tests here: the joined stages, natively, on the made-up fixtures. Not
//! proven: the wasm build, CE's call into it, and real rows.

use crate::audit::{audit, Anomaly, AuditReport};
use crate::check::{check, Check};
use crate::check_request::SourceFields;
use crate::codebook::Codebook;
use crate::dict::Dictionaries;
use crate::fhir::resources;
use crate::options::{parse_decode_options, DecodeOptions};
use crate::payload::{run_keys, PayloadCtx};
use crate::observations::{flatten, supersede};
use crate::payload_results::to_payload;
use crate::request::{decode_request, PageRows};
use crate::twin::{row_key, twin_key, TwinIndex};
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
/// Each request is checked against its twin in `twins` and carries the mark of the check.
///
/// A bad option, dictionary set, `now`, `keys` or `rows` fails the call with a fixed message. A
/// missing set or detail fails it too, so a host that leaves one out learns of it. A request that
/// fails gives its own group an `error` code. Neither holds a row value.
/// The values a person may pick for each correctable field that has a fixed list (CE's `choices`
/// entrypoint, demo.4 item 11). Input: `options`, `dictionaries` and `fields`, the correctable
/// fields CE asks about. Only `specimen` has a list: the source's specimens, COMMDICT context 97.
/// An OpenLDR v1 source has none.
pub fn source_choices(input: &Value) -> Result<Value, String> {
    let fields: Vec<&str> = match input.get("fields") {
        Some(Value::Array(list)) => list.iter().map(Value::as_str).collect::<Option<_>>(),
        _ => None,
    }
    .ok_or("fields must be a list of texts")?;
    let mut choices = serde_json::Map::new();
    let v1 = input.get("options").and_then(|o| o.get("kind")).and_then(Value::as_str) == Some("openldr-v1");
    if fields.contains(&"specimen") && !v1 {
        let options = parse_decode_options(input.get("options").unwrap_or(&Value::Null))?;
        let cb = Codebook::from_rows(input.get("dictionaries").unwrap_or(&Value::Null), options.site.limits)?;
        let list: Vec<Value> = cb.specimens_sorted().iter().map(|e| json!({ "code": e.code, "description": e.description })).collect();
        choices.insert("specimen".into(), Value::Array(list));
    }
    Ok(json!({ "choices": choices }))
}

pub fn source_decode(input: &Value) -> Result<Value, String> {
    if input.get("options").and_then(|o| o.get("kind")).and_then(Value::as_str) == Some("openldr-v1") {
        return crate::v1::decode(input);
    }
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
    let twins_in = input.get("twins");
    let twin_list = |name: &str| twins_in.and_then(|t| t.get(name)).and_then(Value::as_array);
    let (Some(twin_requests), Some(twin_results)) = (twin_list("requests"), twin_list("results")) else {
        return Err("twins must hold requests and results".into());
    };
    check_twin_rows(twin_requests, twin_results)?;
    let ctx = PageCtx { dict: &dict, cb: &cb, twins: TwinIndex::new(twin_requests, twin_results), options: &options, now, now_ms, input };

    let groups: Vec<Value> = keys.iter().map(|key| with_laboratory(decode_one(key, &page, &ctx), key, options.site.lab_code_len)).collect();
    Ok(json!({ "groups": groups }))
}

/// The laboratory a request comes from: the first `len` characters of its lab number, trimmed.
/// None unless that is 1 to 32 letters, digits, dots, underscores or hyphens. A key shorter than
/// `len` gives `{ "code": null }`: no whole code, so CE counts it as unassigned. It comes from the
/// key alone, so a group with an error carries it too. Only CE's counts read it.
fn laboratory(key: &str, len: usize) -> Option<Value> {
    let lead: String = key.chars().take(len).collect();
    if len > 0 && lead.chars().count() < len {
        return Some(json!({ "code": null }));
    }
    let code = lead.trim();
    let fits = (1..=32).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    fits.then(|| json!({ "code": code }))
}

fn with_laboratory(mut group: Value, key: &str, len: usize) -> Value {
    if let Some(lab) = laboratory(key, len) {
        group["laboratory"] = lab;
    }
    group
}

/// Fails the call on a twin row the check cannot read. A row that is not an object, or that
/// answers to no text key, would match no request, and its request would be saved as unchecked.
/// An order column that is not a number or null would join nothing, and every result of its
/// request would pass as only in the source. Missing columns read as null. Either message is
/// fixed and holds no row value.
fn check_twin_rows(requests: &[Value], results: &[Value]) -> Result<(), String> {
    let keyed = |row: &Value| row.is_object() && row_key(row).is_some();
    if !requests.iter().chain(results).all(keyed) {
        return Err("twins rows must each be an object with a text RequestID".into());
    }
    let numbers = |row: &Value, cols: &[&str]| cols.iter().all(|c| row.get(*c).is_none_or(|v| v.is_number() || v.is_null()));
    let orders_read = requests.iter().all(|r| numbers(r, &["OBRSetID"]))
        && results.iter().all(|r| numbers(r, &["OBRSetID", "OBXSetID", "OBXSubID"]));
    if !orders_read {
        return Err("twins rows must hold numbers in their order columns".into());
    }
    Ok(())
}

/// What every request of a page is decoded with: the dictionaries, the v1 rows grouped by key,
/// the options and the clock.
struct PageCtx<'a> {
    dict: &'a Dictionaries,
    cb: &'a Codebook,
    twins: TwinIndex<'a>,
    options: &'a DecodeOptions,
    now: &'a str,
    now_ms: i64,
    /** The decode input, for the corrections of each key (`crate::corrections`). */
    input: &'a Value,
}

/// The finding classes of a report, each once, sorted, joined by commas: what `v1-flags` holds.
fn flags_value(anomalies: &[Anomaly]) -> String {
    let mut classes: Vec<&str> = anomalies.iter().map(|a| a.class).collect();
    classes.sort_unstable();
    classes.dedup();
    classes.join(",")
}

/// Adds the audit's findings to every ServiceRequest as two request attributes: `v1-flags` to
/// filter on, and `v1-findings` with each finding in full, as the toolchain's `data_quality`
/// block carried them (design 2026-11-18-anomaly-flags). A request with no finding gets neither.
fn add_findings(list: &mut [Value], report: &AuditReport) {
    if report.anomalies.is_empty() {
        return;
    }
    let findings = Value::Array(report.anomalies.iter().map(Anomaly::to_json).collect()).to_string();
    let attribute = |code: &str, value: String| json!({
        "url": "urn:openldr:ext:request-attribute",
        "extension": [
            { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": code } },
            { "url": "value", "valueString": value },
        ],
    });
    for r in list.iter_mut().filter(|r| r["resourceType"] == "ServiceRequest") {
        let added = [attribute("v1-flags", flags_value(&report.anomalies)), attribute("v1-findings", findings.clone())];
        match r.get_mut("extension").and_then(Value::as_array_mut) {
            Some(ext) => ext.extend(added),
            None => r["extension"] = Value::Array(added.to_vec()),
        }
    }
}

/// Adds the mark of the check to every ServiceRequest, in the shape of any request attribute.
fn add_mark(list: &mut [Value], value: &str) {
    for r in list.iter_mut().filter(|r| r["resourceType"] == "ServiceRequest") {
        let mark = json!({
            "url": "urn:openldr:ext:request-attribute",
            "extension": [
                { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": "v1-check" } },
                { "url": "value", "valueString": value },
            ],
        });
        match r.get_mut("extension").and_then(Value::as_array_mut) {
            Some(ext) => ext.push(mark),
            None => r["extension"] = json!([mark]),
        }
    }
}

/// The label CE counts a group by. A group with an error has none. `rules_held` is true when a
/// finding is an error. Not held, the label is the check's status: `passed` or `unchecked`.
fn label(rules_held: bool, status: &'static str) -> &'static str {
    match (rules_held, status == "failed") {
        (true, true) => "held_both",
        (true, false) => "held_rules",
        (false, true) => "held_check",
        (false, false) => status,
    }
}

/// The classes of the error findings, each once, in the order found. Only an error holds a request.
fn error_codes(findings: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for f in findings.as_array().map(Vec::as_slice).unwrap_or(&[]) {
        if f.get("severity").and_then(Value::as_str) != Some("error") { continue; }
        if let Some(c) = f.get("class").and_then(Value::as_str) {
            if !out.iter().any(|x| x == c) { out.push(c.to_string()); }
        }
    }
    out
}

/// The finding of a request registered with no tests, shaped as the audit's findings are. On the
/// Tanzania source 155,209 requests are such (demo.4 test, 2026-11-19).
fn no_tests_finding() -> Value {
    json!({
        "class": "no_tests_registered",
        "severity": "error",
        "message": "Registered with no tests. The source holds this request but no test for it, so there is nothing to save.",
        "details": {},
    })
}

fn decode_one(key: &str, page: &PageRows, ctx: &PageCtx) -> Value {
    let PageCtx { dict, cb, twins, options, now, now_ms, input } = ctx;
    let req = match decode_request(key, page, dict) {
        Ok(r) => r,
        Err(code) => return json!({ "key": key, "held": false, "findings": [], "error": code }),
    };
    // A person's corrections (CE design 2026-11-18-held-corrections). The comparison with the
    // reference reads the request as the source holds it; the rules and the saved request read it
    // corrected.
    let Ok(corrections) = crate::corrections::for_key(input, key) else {
        return json!({ "key": key, "held": false, "findings": [], "error": "BAD_CORRECTION" });
    };
    let (kept, _) = supersede(flatten(&req, false), &req.test_orders, &run_keys(&req));
    let twin = twin_key(key, &options.prefix).and_then(|k| twins.find(&k));
    let verdict: Check = check(&SourceFields::from_request(&req), &kept, twin.as_ref(), options.poc_format);
    let check_json = verdict.to_json();
    let mut fixed = req.clone();
    if let Err(code) = crate::corrections::apply_to_request(&mut fixed, &corrections) {
        return json!({ "key": key, "held": false, "findings": [], "error": code });
    }
    let report = audit(&fixed, &options.prefix, cb, options.site, *now_ms);
    let mut findings = report.to_json()["anomalies"].take();
    // A request with no test code has nothing to save: the FHIR step would fail with
    // NO_LAB_REQUESTS, which a lab user cannot act on. It is held back by the rules with a reason
    // instead (demo.4 item 14, operator decision 2026-11-19). The audit itself is unchanged.
    let no_tests = crate::payload::obr_sets(&fixed.test_orders).is_empty();
    if no_tests {
        if let Some(list) = findings.as_array_mut() {
            list.insert(0, no_tests_finding());
        }
    }
    let rules_held = report.held() || no_tests;
    let label = label(rules_held, verdict.status());
    if rules_held || verdict.status() == "failed" {
        // The values as read, so a person can correct them on the page.
        // The codes of the findings that held it, each once, for CE's filter by finding (demo.4 item 10).
        let codes = error_codes(&findings);
        return json!({ "key": key, "held": true, "findings": findings, "check": check_json, "label": label, "fields": crate::corrections::request_fields(&req), "codes": codes });
    }
    let payload_ctx = PayloadCtx { opts: options, cb, audit: Some(&report), now_iso: now };
    let payload = to_payload(&fixed, &payload_ctx);
    match resources(&fixed, &payload, &payload_ctx) {
        Ok(mut list) => {
            add_findings(&mut list, &report);
            crate::corrections::add_to_resources(&mut list, &corrections);
            add_mark(&mut list, verdict.status());
            json!({ "key": key, "held": false, "findings": findings, "check": check_json, "resources": list, "label": label })
        }
        Err(code) => json!({ "key": key, "held": false, "findings": findings, "check": check_json, "error": code }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::check::source_twin_keys;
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
        json!({ "options": first["options"], "now": first["now"], "dictionaries": first["dictionaries"], "keys": keys, "rows": rows, "twins": { "requests": [], "results": [] } })
    }

    /// The made-up check fixtures: each holds the rows and the twin's rows of one request.
    fn check_fixtures() -> Vec<(String, Value)> {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("check-fixtures");
        let mut out = Vec::new();
        for entry in fs::read_dir(&dir).expect("tests/check-fixtures exists") {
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

    /// The call input of one check fixture: its page of one key, with its twin's rows.
    fn check_input(f: &Value) -> Value {
        let i = &f["input"];
        json!({ "options": i["options"], "now": i["now"], "dictionaries": i["dictionaries"], "keys": [i["key"]], "rows": i["rows"], "twins": i["twins"] })
    }

    /// The mark of design 6.4, as the plugin's other request attributes are written.
    fn mark(value: &str) -> Value {
        json!({ "url": "urn:openldr:ext:request-attribute", "extension": [
            { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": "v1-check" } },
            { "url": "value", "valueString": value }] })
    }

    /// A request attribute as the plugin writes them.
    fn attribute(code: &str, value: &str) -> Value {
        json!({ "url": "urn:openldr:ext:request-attribute", "extension": [
            { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": code } },
            { "url": "value", "valueString": value }] })
    }

    /// `resources` with, on every ServiceRequest, the group's findings as `v1-flags` and
    /// `v1-findings` when there are any, then the mark.
    fn marked(resources: &Value, findings: &Value, value: &str) -> Value {
        let list = findings.as_array().cloned().unwrap_or_default();
        let mut classes: Vec<&str> = list.iter().map(|f| f["class"].as_str().unwrap()).collect();
        classes.sort_unstable();
        classes.dedup();
        let mut out = resources.clone();
        for r in out.as_array_mut().unwrap() {
            if r["resourceType"] == "ServiceRequest" {
                if !r["extension"].is_array() {
                    r["extension"] = json!([]);
                }
                let ext = r["extension"].as_array_mut().unwrap();
                if !list.is_empty() {
                    ext.push(attribute("v1-flags", &classes.join(",")));
                    ext.push(attribute("v1-findings", &Value::Array(list.clone()).to_string()));
                }
                ext.push(mark(value));
            }
        }
        out
    }

    fn service_requests(g: &Value) -> Vec<&Value> {
        g["resources"].as_array().unwrap().iter().filter(|r| r["resourceType"] == "ServiceRequest").collect()
    }

    fn groups(out: &Value) -> &Vec<Value> {
        out["groups"].as_array().expect("groups is a list")
    }

    #[test]
    fn a_number_whose_bytes_spell_a_comment_code_reaches_every_stage_as_its_own_number() {
        // The `result-si-value-only` check fixture, whose FXN01 slot holds 00 00 48 41 00: 12.5 as
        // a float32, and `HA` once the NULs are dropped. Its parameter is moved to comment context
        // 2, and context 2 gets a comment `HA`, `Clumped`. Before the fix the result was the
        // comment, read as the float of `Clum`, about 4.7e27. Its twin holds 12.5.
        let f = check_fixtures().into_iter().find(|(n, _)| n == "result-si-value-only").unwrap().1;
        let mut input = check_input(&f);
        for p in input["dictionaries"]["parameters"].as_array_mut().unwrap() {
            if p["CODE"] == "FXN01" {
                let mut b = crate::text::base64_decode(p["PARMDICT_STATUS"].as_str().unwrap());
                b[121] = 2;
                p["PARMDICT_STATUS"] = json!(b64(&b));
            }
        }
        input["dictionaries"]["comments"].as_array_mut().unwrap().push(json!({ "CONTEXT": 2, "CODE": "HA", "DESCRIPTION": "Clumped" }));

        let options = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], options.site.limits).unwrap();
        let req = decode_request(input["keys"][0].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let request = req.to_toolchain_json();
        let item = request["TestResults"][0]["ORDER"]["ORDERS"].as_array().unwrap().iter().find(|i| i["Code"] == "FXN01").unwrap().clone();
        assert_eq!((&item["Value"], &item["RawValue"]), (&json!(12.5), &json!("HA")));

        let now = input["now"].as_str().unwrap();
        let report = audit(&req, &options.prefix, &cb, options.site, parse_now(now).unwrap());
        assert!(!report.anomalies.iter().any(|a| a.class == "result_unrealistic_numeric"));
        let ctx = PayloadCtx { opts: &options, cb: &cb, audit: Some(&report), now_iso: now };
        let payload = to_payload(&req, &ctx);
        let result = payload["lab_results"].as_array().unwrap().iter().find(|r| r["observation_code"]["concept_code"] == "FXN01").unwrap().clone();
        assert_eq!((&result["numeric_value"], &result["result_value"], &result["raw_result"]["raw_value"]), (&json!(12.5), &json!("12.5"), &json!("HA")));
        let list = resources(&req, &payload, &ctx).unwrap();
        let obs = list.iter().find(|r| r["resourceType"] == "Observation" && r["code"]["coding"][0]["code"] == "FXN01").unwrap();
        assert_eq!(obs["valueQuantity"]["value"], json!(12.5));

        // The check compares 12.5 with the twin's 12.5.
        let out = source_decode(&input).unwrap();
        let check = &groups(&out)[0]["check"];
        assert_eq!((&check["status"], &check["results"]["mismatch"]), (&json!("passed"), &json!(0)));
    }

    #[test]
    fn a_frame_11_text_reaches_the_payload_the_note_of_each_order_and_the_check() {
        // The `clinical_info-match` check fixture with a made-up clinical text in frame 11, and a
        // twin that holds that text as its clinical information and no ICD-10 code. Its frame 12
        // text stays, so the diagnosis text is frame 11, `; `, frame 12.
        let f = check_fixtures().into_iter().find(|(n, _)| n == "clinical_info-match").unwrap().1;
        let mut input = check_input(&f);
        for r in input["rows"]["texts"].as_array_mut().unwrap() {
            if r["TESTCODE"] == "....." && r["FRAMEREF"] == 11 {
                let mut b = crate::text::base64_decode(r["TXT1DATA_STATUS"].as_str().unwrap());
                b[16..].fill(0);
                b[16..31].copy_from_slice(b"Fever and cough");
                r["TXT1DATA_STATUS"] = json!(b64(&b));
            }
        }
        input["twins"]["requests"][0]["ClinicalInfo"] = json!("Fever and cough");
        input["twins"]["requests"][0]["ICD10ClinicalInfoCodes"] = Value::Null;
        let joined = "Fever and cough; Made up diagnosis \u{e9}";

        // The payload and FHIR, built as `decode_one` builds them for a request it does not hold.
        let options = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], options.site.limits).unwrap();
        let req = decode_request(input["keys"][0].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let now = input["now"].as_str().unwrap();
        let report = audit(&req, &options.prefix, &cb, options.site, parse_now(now).unwrap());
        let ctx = PayloadCtx { opts: &options, cb: &cb, audit: Some(&report), now_iso: now };
        let payload = to_payload(&req, &ctx);
        let lab_requests = payload["lab_requests"].as_array().unwrap();
        assert!(!lab_requests.is_empty());
        for lr in lab_requests {
            assert_eq!((&lr["clinical_info"], &lr["icd10_codes"]), (&json!(joined), &Value::Null));
        }
        let list = resources(&req, &payload, &ctx).unwrap();
        let notes: Vec<&Value> = list.iter().filter(|r| r["resourceType"] == "ServiceRequest").map(|r| &r["note"]).collect();
        assert_eq!(notes.len(), lab_requests.len());
        for n in notes {
            assert_eq!(n, &json!([{ "text": joined }]));
        }

        // The check reads the joined text as a candidate for v1's clinical information.
        let out = source_decode(&input).unwrap();
        let check = &groups(&out)[0]["check"];
        let row = |name: &str| check["fields"].as_array().unwrap().iter().find(|r| r["field"] == name).unwrap().clone();
        assert_eq!(row("icd10"), json!({ "field": "icd10", "status": "match", "source": null, "v1": null }));
        assert_eq!(
            row("clinical_info"),
            json!({ "field": "clinical_info", "status": "match", "source": joined, "v1": "Fever and cough", "reason": "substring match" })
        );
        assert_eq!(check["status"], "passed");
    }

    #[test]
    fn the_stored_value_keeps_its_marks() {
        // The `result-text-match` check fixture. Its FXT01 text slot is the run's third, so frame
        // 4; a made-up text row for that frame replaces the slot's own text. The twin holds the
        // same words without the marks.
        let f = check_fixtures().into_iter().find(|(n, _)| n == "result-text-match").unwrap().1;
        let mut input = check_input(&f);
        let marked = "Smear ^Bnegative^S";
        let mut b = vec![0u8; 16];
        b[..5].copy_from_slice(b"ZZPRE");
        b.extend_from_slice(marked.as_bytes());
        let key = input["keys"][0].clone();
        input["rows"]["texts"].as_array_mut().unwrap().push(json!({ "__key": key, "TESTCODE": "FXP01", "TESTINDEX": 1, "FRAMEREF": 4, "TXT1DATA_STATUS": b64(&b) }));
        for r in input["twins"]["results"].as_array_mut().unwrap() {
            if r["LIMSObservationCode"] == "FXT01" {
                r["LIMSRptResult"] = json!("Smear negative");
            }
        }

        let options = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], options.site.limits).unwrap();
        let req = decode_request(input["keys"][0].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let request = req.to_toolchain_json();
        let item = request["TestResults"][0]["ORDER"]["ORDERS"].as_array().unwrap().iter().find(|i| i["Code"] == "FXT01").unwrap().clone();
        assert_eq!(item["Value"], json!(marked));

        let now = input["now"].as_str().unwrap();
        let report = audit(&req, &options.prefix, &cb, options.site, parse_now(now).unwrap());
        let ctx = PayloadCtx { opts: &options, cb: &cb, audit: Some(&report), now_iso: now };
        let payload = to_payload(&req, &ctx);
        let result = payload["lab_results"].as_array().unwrap().iter().find(|r| r["observation_code"]["concept_code"] == "FXT01").unwrap().clone();
        assert_eq!((&result["result_value"], &result["text_value"]), (&json!(marked), &json!(marked)));
        let list = resources(&req, &payload, &ctx).unwrap();
        let obs = list.iter().find(|r| r["resourceType"] == "Observation" && r["code"]["coding"][0]["code"] == "FXT01").unwrap();
        assert_eq!(obs["valueString"], json!(marked));
        // The finding names the line count and the marks, and the payload's block carries it.
        let finding = json!({ "class": "result_text_format_marks", "severity": "info", "message": "1 result line(s) hold format marks.", "details": { "lines": 1, "marks": ["^B", "^S"] } });
        assert!(payload["data_quality"]["anomalies"].as_array().unwrap().contains(&finding));

        // The check sets the marks aside and passes. The finding is info: the request is held or
        // labelled exactly as the same request with no mark in its text (this fixture's rules
        // hold it for an error of their own).
        let out = source_decode(&input).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["check"]["status"], json!("passed"));
        assert!(g["findings"].as_array().unwrap().contains(&finding));
        let mut plain = input.clone();
        let mut b = vec![0u8; 16];
        b[..5].copy_from_slice(b"ZZPRE");
        b.extend_from_slice(b"Smear negative");
        plain["rows"]["texts"].as_array_mut().unwrap().last_mut().unwrap()["TXT1DATA_STATUS"] = json!(b64(&b));
        let plain_out = source_decode(&plain).unwrap();
        let p = &groups(&plain_out)[0];
        assert!(!p["findings"].as_array().unwrap().iter().any(|x| x["class"] == "result_text_format_marks"));
        assert_eq!((&g["held"], &g["label"]), (&p["held"], &p["label"]));
        let mut without = g["findings"].as_array().unwrap().clone();
        without.retain(|x| x != &finding);
        assert_eq!(&json!(without), &p["findings"]);
        // A row that matches is not returned.
        assert!(!g["check"]["results"]["rows"].as_array().unwrap().iter().any(|r| r["param_code"] == "FXT01"));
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

    /// A clean page with a twin, and the corrections of its one key.
    fn corrected(name: &str, list: Value) -> Value {
        let mut input = clean_page_with_twin(name);
        let key = input["keys"][0].as_str().unwrap().to_string();
        input["corrections"] = json!({ key: list });
        groups(&source_decode(&input).unwrap())[0].clone()
    }
    fn correction(field: &str, value: Value) -> Value {
        json!({ "field": field, "value": value, "original": "as read", "reason": "typed wrong", "by": "amina", "at": "2026-11-18T09:00:00.000Z" })
    }

    #[test]
    fn a_held_request_reports_its_correctable_fields_as_read() {
        let name = first_with(true);
        let out = source_decode(&page(&[&name])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["held"], json!(true));
        let keys: Vec<&String> = g["fields"].as_object().expect("fields").keys().collect();
        assert_eq!(keys.len(), 7, "{name}");
        for f in crate::corrections::REQUEST_FIELDS {
            assert!(g["fields"].get(f).is_some(), "{name}: {f}");
        }
    }

    #[test]
    fn a_correction_reaches_the_rules_but_not_the_comparison_with_the_reference() {
        let name = &clean_names()[0];
        // Clearing the specimen trips the specimen_missing rule, an error: the request is held.
        let g = corrected(name, json!([correction("specimen", Value::Null)]));
        assert_eq!(g["held"], json!(true), "{name}");
        assert!(g["findings"].as_array().unwrap().iter().any(|f| f["class"] == "specimen_missing"), "{name}: {}", g["findings"]);
        // The comparison with the reference saw the specimen as read, so it still passes.
        assert_eq!(g["check"]["status"], json!("passed"), "{name}");
    }

    #[test]
    fn a_corrected_request_that_passes_is_saved_with_what_was_corrected() {
        let name = &clean_names()[0];
        let as_read = groups(&source_decode(&clean_page_with_twin(name)).unwrap())[0].clone();
        let specimen = {
            let input = clean_page_with_twin(name);
            let dict = crate::dict::Dictionaries::from_rows(&input["dictionaries"]).unwrap();
            let key = input["keys"][0].as_str().unwrap().to_string();
            crate::request::decode_request(&key, &crate::request::PageRows::new(&input["rows"]), &dict).unwrap().specimen
        };
        let g = corrected(name, json!([correction("specimen", json!(specimen))]));
        assert_eq!(g["held"], json!(false), "{name}");
        for sr in service_requests(&g) {
            let codes: Vec<Option<&str>> = sr["extension"].as_array().unwrap().iter().map(attribute_code).collect();
            assert_eq!(codes.last(), Some(&Some("v1-check")), "{name}: the mark stays last");
            assert_eq!(attribute_value(sr, "v1-corrected"), Some(&json!("specimen")));
            let full: Value = serde_json::from_str(attribute_value(sr, "v1-corrections").and_then(Value::as_str).unwrap()).unwrap();
            assert_eq!(full[0]["reason"], json!("typed wrong"));
        }
        // Nothing else changed: the same resources less the two attributes.
        let strip = |v: &Value| {
            let mut v = v.clone();
            for r in v.as_array_mut().unwrap() {
                if let Some(ext) = r.get_mut("extension").and_then(Value::as_array_mut) {
                    ext.retain(|e| !matches!(attribute_code(e), Some("v1-corrected" | "v1-corrections")));
                }
            }
            v
        };
        assert_eq!(strip(&g["resources"]), as_read["resources"], "{name}");
    }

    #[test]
    fn a_correction_of_a_field_the_request_lacks_is_an_error_group() {
        let name = &clean_names()[0];
        let g = corrected(name, json!([correction("analysed", json!("2024-01-01"))]));
        assert_eq!((&g["held"], &g["error"]), (&json!(false), &json!("BAD_CORRECTION")));
    }

    #[test]
    fn a_held_request_has_findings_and_no_resources() {
        let name = first_with(true);
        let f = fixture(&name);
        let out = source_decode(&page(&[&name])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["held"], json!(true));
        assert_eq!(g["findings"], crate::fixture_overrides::expected(&name, "audit", &f)["anomalies"]);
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
        assert_eq!(g["resources"], marked(&crate::fixture_overrides::expected(&name, "fhir", &f)["resources"], &g["findings"], "unchecked"));
        assert!(!g["resources"].as_array().unwrap().is_empty());
        assert!(g.as_object().unwrap().get("error").is_none());
    }

    /// Standard base64 of `bytes`, with padding.
    fn b64(bytes: &[u8]) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
            for i in 0..4 {
                out.push(if i <= chunk.len() { A[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
            }
        }
        out
    }

    #[test]
    fn two_birth_dates_the_age_does_not_confirm_are_a_warning_that_does_not_hold_the_request() {
        // Every fixture is registered at 08:15, before it is received at 09:20, so each carries a
        // dates warning. Registered at 09:30 instead (bytes 132 and 133, minute then hour), the
        // first fixture with resources whose findings are then none above info.
        let in_order = |name: &str| {
            let mut input = page(&[name]);
            let reg = &mut input["rows"]["registration"][0];
            let mut record = crate::text::base64_decode(reg["REGDAT4_STATUS"].as_str().unwrap_or_default());
            if record.len() < 134 {
                return None;
            }
            record[132..134].copy_from_slice(&[30, 9]);
            reg["REGDAT4_STATUS"] = json!(b64(&record));
            Some(input)
        };
        let (name, mut input) = fixtures()
            .into_iter()
            .filter_map(|(n, _)| in_order(&n).map(|i| (n, i)))
            .find(|(_, input)| {
                let out = source_decode(input).unwrap();
                let g = &groups(&out)[0];
                g["resources"].is_array() && g["findings"].as_array().unwrap().iter().all(|a| a["severity"] == "info")
            })
            .expect("a fixture with no finding above info");
        let key = input["keys"][0].clone();
        input["rows"]["births"] = json!([
            { "__key": key, "DOBDATE": "1991-01-01T00:00:00.000" },
            { "__key": key, "DOBDATE": "1990-05-06T00:00:00.000" },
        ]);
        let out = source_decode(&input).unwrap();
        let g = &groups(&out)[0];
        let findings = g["findings"].as_array().unwrap();
        let last = findings.last().unwrap();
        assert_eq!(last["class"], json!("birth_dates_disagree"), "{name}");
        assert_eq!(last["severity"], json!("warn"));
        assert!(findings[..findings.len() - 1].iter().all(|a| a["severity"] == "info"), "{name}: {findings:?}");
        assert_eq!(g["held"], json!(false), "{name}");
        assert!(g["resources"].as_array().is_some_and(|r| !r.is_empty()), "{name}");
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
        assert_eq!(g[1], json!({ "key": "ZZNOSUCHKEY", "held": false, "findings": [], "error": "NO_REGISTRATION", "laboratory": { "code": "ZZN" } }));
        for i in [0usize, 2] {
            assert_eq!(g[i]["held"], json!(false));
            assert!(g[i]["resources"].as_array().is_some_and(|r| !r.is_empty()));
        }
    }

    // demo.4 item 10: a held group names the codes of the findings that held it, so CE can filter
    // the Held back list by one and count them. Only errors hold, so only errors are named.
    #[test]
    fn a_held_group_names_the_codes_of_its_error_findings_once_each() {
        let out = source_decode(&page(&["no-ordered-panels"])).unwrap();
        let g = &groups(&out)[0];
        let errors: Vec<String> = g["findings"].as_array().unwrap().iter()
            .filter(|f| f["severity"] == "error").map(|f| f["class"].as_str().unwrap().to_string()).collect();
        let mut want: Vec<String> = Vec::new();
        for c in errors { if !want.contains(&c) { want.push(c); } }
        assert!(!want.is_empty());
        assert_eq!(g["codes"], json!(want));
        // A warning is not named: dates_out_of_order is a warning on this fixture.
        assert!(!g["codes"].as_array().unwrap().iter().any(|c| c == "dates_out_of_order"));
    }

    // demo.4 item 11: a person correcting a held specimen picks from the source's specimen list
    // (COMMDICT context 97), not free text. A code such as BM is also used in other contexts, so
    // only context 97 counts. Only the fields asked for are answered.
    #[test]
    fn choices_offer_the_specimen_list_of_context_97_only_sorted_by_code() {
        let mut input = page(&["plain-numeric"]);
        input["dictionaries"]["comments"] = json!([
            { "CONTEXT": 97, "CODE": "FNA", "DESCRIPTION": "Fine needle aspirate" },
            { "CONTEXT": 50, "CODE": "BM", "DESCRIPTION": "Some organism" },
            { "CONTEXT": 97, "CODE": "BM", "DESCRIPTION": "Bone marrow" },
            { "CONTEXT": 97, "CODE": " ", "DESCRIPTION": "blank" },
        ]);
        input["fields"] = json!(["specimen", "sex"]);
        let out = crate::decode::source_choices(&input).unwrap();
        assert_eq!(out, json!({ "choices": { "specimen": [
            { "code": "BM", "description": "Bone marrow" },
            { "code": "FNA", "description": "Fine needle aspirate" },
        ] } }));
        input["fields"] = json!(["sex"]);
        assert_eq!(crate::decode::source_choices(&input).unwrap(), json!({ "choices": {} }));
    }

    // demo.4 item 14 (operator decision 2026-11-19): a request registered with no tests used to
    // fail with NO_LAB_REQUESTS, which a lab user cannot act on. It is held back by the rules now,
    // with a finding that says why, and it never reaches the FHIR step.
    #[test]
    fn a_request_registered_with_no_tests_is_held_back_with_a_reason() {
        let f = fixture("no-ordered-panels");
        assert_eq!(f["expected"]["fhir"]["error"], json!(true));
        let out = source_decode(&page(&["no-ordered-panels"])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["held"], json!(true));
        assert_eq!(g["label"], json!("held_rules"));
        assert!(g.as_object().unwrap().get("error").is_none());
        assert!(g.as_object().unwrap().get("resources").is_none());
        let findings = g["findings"].as_array().unwrap();
        let no_tests: Vec<_> = findings.iter().filter(|a| a["class"] == "no_tests_registered").collect();
        assert_eq!(no_tests.len(), 1);
        assert_eq!(no_tests[0]["severity"], json!("error"));
        assert_eq!(no_tests[0]["message"], json!("Registered with no tests. The source holds this request but no test for it, so there is nothing to save."));
        // The audit's own findings follow, as the fixture expects them.
        let audit = crate::fixture_overrides::expected("no-ordered-panels", "audit", &f)["anomalies"].clone();
        assert_eq!(json!(findings[1..]), audit);
        assert_eq!(findings[0]["class"], json!("no_tests_registered"));
        assert_eq!(g["check"], json!({ "status": "unchecked" }));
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
    fn every_group_names_the_laboratory_from_its_lab_number() {
        let all = fixtures();
        let names: Vec<&str> = all.iter().map(|(n, _)| n.as_str()).collect();
        let out = source_decode(&page(&names)).unwrap();
        for g in groups(&out) {
            let key = g["key"].as_str().unwrap();
            let want: String = key.chars().take(3).collect::<String>().trim().to_string();
            assert_eq!(g["laboratory"], json!({ "code": want }), "{key}");
        }
    }

    #[test]
    fn the_laboratory_code_is_trimmed_and_checked() {
        let mut input = page(&["plain-numeric"]);
        input["keys"] = json!([" AB-1", "TDS0001", "ab", "A B9", "x.y_z", "", "   9", "\u{e9}AB1", "A;B1"]);
        let out = source_decode(&input).unwrap();
        let got: Vec<Value> = groups(&out).iter().map(|g| g.get("laboratory").cloned().unwrap_or(Value::Null)).collect();
        assert_eq!(
            got,
            [
                json!({ "code": "AB" }),
                json!({ "code": "TDS" }),
                json!({ "code": null }),
                Value::Null,
                json!({ "code": "x.y" }),
                json!({ "code": null }),
                Value::Null,
                Value::Null,
                Value::Null
            ]
        );
    }

    #[test]
    fn a_profile_with_no_code_length_names_no_laboratory() {
        assert_eq!(laboratory("TDS0001", 0), None);
        assert_eq!(laboratory("TDS0001", 3), Some(json!({ "code": "TDS" })));
        // A key shorter than the length has no whole code: the request is unassigned, not given a short one.
        assert_eq!(laboratory("TDS0001", 40), Some(json!({ "code": null })));
        assert_eq!(laboratory("TD", 3), Some(json!({ "code": null })));
        assert_eq!(laboratory("9", 3), Some(json!({ "code": null })));
        assert_eq!(laboratory(&"A".repeat(40), 32), Some(json!({ "code": "A".repeat(32) })));
        assert_eq!(laboratory(&"A".repeat(40), 33), None);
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
            // A request with no tests adds its own finding before the audit's (demo.4 item 14).
            let no_tests = fhir["error"] == json!(true) && group["findings"][0]["class"] == "no_tests_registered";
            let is_held = audit["max_severity"] == "error" || no_tests;
            assert_eq!(group["held"], json!(is_held), "{name}");
            let findings = group["findings"].as_array().unwrap();
            assert_eq!(json!(findings[usize::from(no_tests)..]), audit["anomalies"], "{name}");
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
                assert_eq!(group["resources"], marked(&fhir["resources"], &group["findings"], "unchecked"), "{name}");
                assert!(!obj.contains_key("error"), "{name}");
            }
        }
        // The one fixture that failed in the FHIR step, no-ordered-panels, is held back now (demo.4
        // item 14).
        assert_eq!((held, clean, errors), (45, 6, 0));
    }

    #[test]
    fn a_call_without_twins_fails() {
        let want = Err("twins must hold requests and results".to_string());
        let good = page(&["plain-numeric"]);
        let mut input = good.clone();
        input.as_object_mut().unwrap().remove("twins");
        assert_eq!(source_decode(&input), want);
        for bad in [json!({}), json!({ "requests": [] }), json!({ "results": [] }), json!(null), json!([]), json!("x"), json!({ "requests": [], "results": null }), json!({ "requests": {}, "results": [] })] {
            let mut input = good.clone();
            input["twins"] = bad.clone();
            assert_eq!(source_decode(&input), want, "{bad}");
        }
    }

    #[test]
    fn a_twin_row_the_plugin_cannot_read_fails_the_call() {
        let want = Err("twins rows must each be an object with a text RequestID".to_string());
        let good = page(&["plain-numeric"]);
        let bad_rows = [
            json!(5),
            json!(null),
            json!([]),
            json!({}),
            json!({ "RequestID": 16, "OBRSetID": 1 }),
            json!({ "RequestID": null, "__key": "TZDISA0000000001" }),
            json!({ "__key": 7 }),
        ];
        for list in ["requests", "results"] {
            for bad in &bad_rows {
                let mut input = good.clone();
                input["twins"][list] = json!([{ "RequestID": "TZDISA0000000001", "OBRSetID": 1 }, bad]);
                assert_eq!(source_decode(&input), want, "{list}: {bad}");
            }
        }
        // A row with no `RequestID` answers to its `__key`, so it is read.
        let mut input = good.clone();
        input["twins"]["requests"] = json!([{ "__key": "TZDISA0000000001", "OBRSetID": 1 }]);
        assert!(source_decode(&input).is_ok());
    }

    #[test]
    fn a_twin_row_with_an_order_column_that_is_not_a_number_fails_the_call() {
        let want = Err("twins rows must hold numbers in their order columns".to_string());
        let good = page(&["plain-numeric"]);
        let row = |col: &str, v: Value| {
            let mut r = json!({ "RequestID": "TZDISA0000000001", "OBRSetID": 1, "OBXSetID": 1, "OBXSubID": 1 });
            r[col] = v;
            r
        };
        let bad_values = [json!("1"), json!(true), json!([1]), json!({})];
        for bad in &bad_values {
            let mut input = good.clone();
            input["twins"]["requests"] = json!([row("OBRSetID", bad.clone())]);
            assert_eq!(source_decode(&input), want, "requests OBRSetID {bad}");
            for col in ["OBRSetID", "OBXSetID", "OBXSubID"] {
                let mut input = good.clone();
                input["twins"]["results"] = json!([row(col, bad.clone())]);
                assert_eq!(source_decode(&input), want, "results {col} {bad}");
            }
        }
        // A number or a null reads. A missing column reads as null. The order columns of a
        // result row are not looked at on a request row.
        for ok in [json!(1), json!(2.5), json!(null)] {
            for col in ["OBRSetID", "OBXSetID", "OBXSubID"] {
                let mut input = good.clone();
                input["twins"]["requests"] = json!([row(col, ok.clone())]);
                input["twins"]["results"] = json!([row(col, ok.clone())]);
                assert!(source_decode(&input).is_ok(), "{col} {ok}");
            }
        }
        let mut input = good.clone();
        input["twins"]["requests"] = json!([{ "RequestID": "TZDISA0000000001", "OBXSetID": "x" }]);
        input["twins"]["results"] = json!([{ "RequestID": "TZDISA0000000001" }]);
        assert!(source_decode(&input).is_ok());
    }

    #[test]
    fn a_request_with_no_twin_is_unchecked_and_carries_the_mark() {
        let name = first_with(false);
        let out = source_decode(&page(&[&name])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(g["check"], json!({ "status": "unchecked" }));
        assert_eq!(g["held"], json!(false));
        let srs = service_requests(g);
        assert!(!srs.is_empty());
        for sr in srs {
            assert_eq!(sr["extension"].as_array().unwrap().last().unwrap(), &mark("unchecked"));
        }
    }

    /// The label of a group, or None when it has none.
    fn label_of(g: &Value) -> Option<&str> {
        g.get("label").map(|l| l.as_str().expect("label is text"))
    }

    #[test]
    fn a_request_not_held_and_not_checked_is_labelled_unchecked() {
        let out = source_decode(&page(&[&first_with(false)])).unwrap();
        assert_eq!(label_of(&groups(&out)[0]), Some("unchecked"));
    }

    #[test]
    fn a_request_that_passes_is_labelled_passed() {
        let out = source_decode(&clean_page_with_twin(&clean_names()[0])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!((g["held"].as_bool(), label_of(g)), (Some(false), Some("passed")));
    }

    #[test]
    fn a_request_held_only_by_the_check_is_labelled_held_check() {
        let mut input = clean_page_with_twin(&clean_names()[0]);
        input["twins"]["requests"][0]["HL7SexCode"] = json!("QQ");
        let out = source_decode(&input).unwrap();
        let g = &groups(&out)[0];
        assert_eq!((g["check"]["status"].as_str(), label_of(g)), (Some("failed"), Some("held_check")));
    }

    #[test]
    fn a_request_held_only_by_the_rules_is_labelled_held_rules() {
        let out = source_decode(&page(&[&first_with(true)])).unwrap();
        let g = &groups(&out)[0];
        assert_eq!((g["check"]["status"].as_str(), label_of(g)), (Some("unchecked"), Some("held_rules")));
    }

    #[test]
    fn a_request_held_by_both_is_labelled_held_both() {
        // The first failing check fixture is also held by the rules (asserted by the label count test).
        let (name, _, g) = first_check_group("failed");
        assert!(g["findings"].as_array().unwrap().iter().any(|f| f["severity"] == "error"), "{name}");
        assert_eq!(label_of(&g), Some("held_both"), "{name}");
    }

    #[test]
    fn a_group_with_an_error_has_no_label() {
        let mut input = page(&["no-ordered-panels"]);
        input["keys"].as_array_mut().unwrap().push(json!("ZZNOSUCHKEY"));
        let out = source_decode(&input).unwrap();
        let gs = groups(&out);
        // A request with no tests is held back now (demo.4 item 14), so it has a label.
        assert_eq!(label_of(&gs[0]), Some("held_rules"));
        assert!(gs[1].get("error").is_some() && gs[1].get("label").is_none(), "{}", gs[1]["key"]);
    }

    /// The count of groups per label, `none` for a group with no label.
    fn label_counts(gs: &[Value]) -> std::collections::BTreeMap<String, usize> {
        let mut out = std::collections::BTreeMap::new();
        for g in gs {
            *out.entry(label_of(g).unwrap_or("none").to_string()).or_insert(0) += 1;
        }
        out
    }

    #[test]
    fn every_fixture_group_has_its_label() {
        let all = fixtures();
        let names: Vec<&str> = all.iter().map(|(n, _)| n.as_str()).collect();
        let out = source_decode(&page(&names)).unwrap();
        let want: std::collections::BTreeMap<String, usize> = [("held_rules", 45), ("unchecked", 6)].map(|(k, n)| (k.to_string(), n)).into();
        assert_eq!(label_counts(groups(&out)), want);
        let checked: Vec<Value> = check_fixtures().iter().map(|(_, f)| groups(&source_decode(&check_input(f)).unwrap())[0].clone()).collect();
        for g in &checked {
            let rules = g["findings"].as_array().unwrap().iter().any(|f| f["severity"] == "error");
            let want = match (g.get("error").is_some(), rules, g["check"]["status"].as_str()) {
                (true, _, _) => "none",
                (false, true, Some("failed")) => "held_both",
                (false, true, _) => "held_rules",
                (false, false, Some("failed")) => "held_check",
                (false, false, Some(s)) => s,
                (false, false, None) => panic!("a group with no error and no check"),
            };
            assert_eq!(label_of(g).unwrap_or("none"), want, "{}", g["key"]);
        }
        // ZZFIX00035, the no-tests request, also fails the check: held by both now (demo.4 item 14).
        let want: std::collections::BTreeMap<String, usize> = [("held_both", 51), ("held_rules", 68)].map(|(k, n)| (k.to_string(), n)).into();
        assert_eq!(label_counts(&checked), want);
    }

    /// The first check fixture whose check gives `status` and whose request has no decode error.
    /// Every check fixture lacks a specimen, so the audit holds each one: this reads the check.
    fn first_check_group(status: &str) -> (String, Value, Value) {
        for (name, f) in check_fixtures() {
            let out = source_decode(&check_input(&f)).unwrap();
            let g = groups(&out)[0].clone();
            if g["check"]["status"] == json!(status) && g.get("error").is_none() {
                return (name, f, g);
            }
        }
        panic!("no check fixture gives {status}");
    }

    /// A call for one clean fixture with a made-up twin that agrees with it on every compared
    /// field and holds no result rows. A row only in the source passes the result level.
    fn clean_page_with_twin(name: &str) -> Value {
        use crate::check_request::SourceFields;
        use crate::dict::Dictionaries;
        use crate::request::{decode_request, PageRows};
        let mut input = page(&[name]);
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let key = input["keys"][0].as_str().unwrap().to_string();
        let req = decode_request(&key, &PageRows::new(&input["rows"]), &dict).unwrap();
        let s = SourceFields::from_request(&req);
        let text = |o: &Option<String>| o.as_ref().map_or(Value::Null, |v| json!(v));
        let facility_and_ward = match &s.ward_resolved.clone().or(s.ward.clone()) {
            Some(w) => format!("{}~{}", s.facility_name.clone().unwrap_or_default(), w),
            None => s.facility_name.clone().unwrap_or_default(),
        };
        let row = json!({
            "__key": format!("TZDISA{key}"), "RequestID": format!("TZDISA{key}"), "OBRSetID": 1,
            "RequestingFacilityCode": s.facility_code, "LIMSPointOfCareDesc": facility_and_ward,
            "LIMSPanelCode": text(&s.first_panel), "LIMSSpecimenSourceCode": text(&s.specimen),
            "SpecimenDateTime": text(&s.taken.clone().or(s.collected.clone())),
            "ReceivedDateTime": text(&s.received_in_lab.clone().or(s.registered.clone())),
            "HL7PriorityCode": text(&s.priority), "HL7SexCode": text(&s.sex), "ICD10ClinicalInfoCodes": text(&s.icd10),
            "Therapy": text(&s.therapy.clone().or(s.therapy_text.clone())),
            "ClinicalInfo": text(&s.notes.clone().or(s.notes_text.clone()).or(s.clinical_diagnosis.clone()).or(s.clinical_diagnosis_text.clone())),
        });
        input["twins"] = json!({ "requests": [row], "results": [] });
        input
    }

    fn clean_names() -> Vec<String> {
        fixtures()
            .into_iter()
            .filter(|(_, f)| f["expected"]["audit"]["max_severity"] != "error" && f["expected"]["fhir"]["resources"].is_array())
            .map(|(n, _)| n)
            .collect()
    }

    #[test]
    fn a_request_that_passes_carries_the_mark_passed() {
        let names = clean_names();
        assert!(!names.is_empty());
        for name in &names {
            let out = source_decode(&clean_page_with_twin(name)).unwrap();
            let g = &groups(&out)[0];
            assert_eq!(g["check"]["status"], json!("passed"), "{name}: {}", g["check"]);
            assert_eq!(g["held"], json!(false), "{name}");
            assert!(g["check"]["fields"].as_array().is_some_and(|l| l.len() == 13), "{name}");
            let srs = service_requests(g);
            assert!(!srs.is_empty(), "{name}");
            for sr in srs {
                let marks: Vec<&Value> = sr["extension"].as_array().unwrap().iter().filter(|e| e["url"] == "urn:openldr:ext:request-attribute" && e["extension"][0]["valueCoding"]["code"] == "v1-check").collect();
                assert_eq!(marks, vec![&mark("passed")], "{name}");
            }
            // The resources are the stored ones plus the mark and nothing else.
            let f = fixture(name);
            let want = marked(&crate::fixture_overrides::expected(name, "fhir", &f)["resources"], &g["findings"], "passed");
            assert_eq!(g["resources"], want, "{name}");
        }
    }

    /// The code of a request attribute extension, else None.
    fn attribute_code(e: &Value) -> Option<&str> {
        if e["url"] != "urn:openldr:ext:request-attribute" {
            return None;
        }
        e["extension"][0]["valueCoding"]["code"].as_str()
    }

    /// A request attribute's string value by code, else None.
    fn attribute_value<'a>(sr: &'a Value, code: &str) -> Option<&'a Value> {
        sr["extension"].as_array()?.iter().find(|e| attribute_code(e) == Some(code)).map(|e| &e["extension"][1]["valueString"])
    }

    #[test]
    fn a_saved_request_carries_its_findings_as_flags_and_findings_and_none_without() {
        // The toolchain sent each saved request's findings in a data_quality block; CE keeps them as
        // two request attributes before the check mark (design 2026-11-18-anomaly-flags).
        let (mut with, mut without) = (0, 0);
        for name in clean_names() {
            let out = source_decode(&clean_page_with_twin(&name)).unwrap();
            let g = &groups(&out)[0];
            if g["held"] != json!(false) {
                continue;
            }
            let findings = g["findings"].as_array().cloned().unwrap_or_default();
            for sr in service_requests(g) {
                let codes: Vec<Option<&str>> = sr["extension"].as_array().unwrap().iter().map(attribute_code).collect();
                assert_eq!(codes.last(), Some(&Some("v1-check")), "{name}: the check mark stays last: {codes:?}");
                if findings.is_empty() {
                    without += 1;
                    assert_eq!((attribute_value(sr, "v1-flags"), attribute_value(sr, "v1-findings")), (None, None), "{name}");
                    continue;
                }
                with += 1;
                let mut classes: Vec<&str> = findings.iter().map(|f| f["class"].as_str().unwrap()).collect();
                classes.sort_unstable();
                classes.dedup();
                assert_eq!(attribute_value(sr, "v1-flags"), Some(&json!(classes.join(","))), "{name}");
                let text = attribute_value(sr, "v1-findings").and_then(Value::as_str).expect("v1-findings is text");
                assert_eq!(serde_json::from_str::<Value>(text).unwrap(), json!(findings), "{name}");
                let at = |c: &str| codes.iter().position(|x| *x == Some(c)).unwrap();
                assert_eq!((at("v1-flags"), at("v1-findings")), (codes.len() - 3, codes.len() - 2), "{name}: {codes:?}");
            }
        }
        assert!(with > 0, "a clean fixture has a finding: {with} with, {without} without");
    }

    #[test]
    fn a_report_with_no_finding_adds_nothing() {
        let report = AuditReport {
            lab_number: "1".into(), request_id: "X1".into(), scanned_panels: 0, scanned_observations: 0, anomalies: Vec::new(), max_severity: None,
        };
        let mut list = vec![json!({ "resourceType": "ServiceRequest", "id": "sr1" })];
        add_findings(&mut list, &report);
        assert_eq!(list, vec![json!({ "resourceType": "ServiceRequest", "id": "sr1" })]);
    }

    #[test]
    fn flags_name_each_class_once_in_order() {
        use crate::audit::{Anomaly, Severity};
        let a = |class: &'static str| Anomaly {
            class, severity: Severity::Info, message: String::new(), panel_code: None, panel_index: None, observation_code: None, details: serde_json::Map::new(),
        };
        assert_eq!(flags_value(&[a("dob_future_dated"), a("dates_out_of_order"), a("dob_future_dated")]), "dates_out_of_order,dob_future_dated");
    }

    #[test]
    fn the_estimated_birth_date_mark_comes_before_the_check_mark() {
        // A clean fixture with no birth rows and 100 whole days stored at bytes 417 and 418: its
        // date of birth is worked out from the age, so each lab request carries the
        // `birth-date-estimated` attribute, and each ServiceRequest the extension, then the check's
        // mark last (README, "the v1 check").
        let estimated = |name: &str| {
            let mut input = page(&[name]);
            input["rows"]["births"] = json!([]);
            let reg = &mut input["rows"]["registration"][0];
            let mut record = crate::text::base64_decode(reg["REGDAT4_STATUS"].as_str().unwrap_or_default());
            if record.len() < 419 {
                return None;
            }
            record[417..419].copy_from_slice(&[100, 0]);
            reg["REGDAT4_STATUS"] = json!(b64(&record));
            let out = source_decode(&input).unwrap();
            let g = groups(&out)[0].clone();
            let marked = g["resources"].is_array() && service_requests(&g).iter().any(|sr| {
                sr["extension"].as_array().is_some_and(|l| l.iter().any(|e| attribute_code(e) == Some("birth-date-estimated")))
            });
            marked.then_some(g)
        };
        let (name, g) = clean_names().into_iter().find_map(|n| estimated(&n).map(|g| (n, g))).expect("a clean fixture whose date of birth is worked out from the age");
        let srs = service_requests(&g);
        assert!(!srs.is_empty(), "{name}");
        for sr in srs {
            let codes: Vec<Option<&str>> = sr["extension"].as_array().unwrap().iter().map(attribute_code).collect();
            let at = |code: &str| codes.iter().position(|c| *c == Some(code));
            let (born, check) = (at("birth-date-estimated"), at("v1-check"));
            assert!(born.is_some() && check.is_some(), "{name}: {codes:?}");
            assert!(born < check, "{name}: the estimate comes before the check mark: {codes:?}");
            assert_eq!(check, Some(codes.len() - 1), "{name}: the check mark is last: {codes:?}");
            // The findings' two attributes, when there are findings, sit between the estimate and the mark.
            let between = if at("v1-flags").is_some() { 2 } else { 0 };
            assert_eq!(born, Some(codes.len() - 2 - between), "{name}: the estimate is the last attribute before them: {codes:?}");
        }
    }

    #[test]
    fn a_failed_check_holds_the_request_and_still_returns_the_findings() {
        // A clean request whose twin differs in one field: the audit does not hold it, the check does.
        let name = &clean_names()[0];
        let mut input = clean_page_with_twin(name);
        input["twins"]["requests"][0]["HL7SexCode"] = json!("QQ");
        let clean = source_decode(&page(&[name])).unwrap();
        let out = source_decode(&input).unwrap();
        let g = &groups(&out)[0];
        assert_eq!(groups(&clean)[0]["held"], json!(false));
        assert_eq!(g["check"]["status"], json!("failed"), "{}", g["check"]);
        assert_eq!(g["held"], json!(true));
        assert!(g.as_object().unwrap().get("resources").is_none());
        assert_eq!(g["findings"], groups(&clean)[0]["findings"]);
        let differing: Vec<&Value> = g["check"]["fields"].as_array().unwrap().iter().filter(|r| r["status"] != "match").collect();
        assert_eq!(differing.len(), 1);
        assert_eq!(differing[0]["field"], json!("sex"));
        assert_eq!(differing[0]["status"], json!("mismatch"));
        assert_eq!(differing[0]["v1"], json!("QQ"));
        assert!(differing[0]["source"].is_string());
        // A check fixture that fails also keeps the audit's findings and carries its rows.
        let (fname, f, fg) = first_check_group("failed");
        assert_eq!(fg["held"], json!(true), "{fname}");
        assert!(fg.as_object().unwrap().get("resources").is_none(), "{fname}");
        let src = &f["input"];
        let plain = source_decode(&json!({ "options": src["options"], "now": src["now"], "dictionaries": src["dictionaries"], "keys": [src["key"]], "rows": src["rows"], "twins": { "requests": [], "results": [] } })).unwrap();
        assert_eq!(fg["findings"], groups(&plain)[0]["findings"], "{fname}");
        let any_row = fg["check"]["fields"].as_array().unwrap().iter().any(|r| r["status"] != "match") || fg["check"]["results"]["rows"].as_array().is_some_and(|r| !r.is_empty());
        assert!(any_row, "{fname}");
    }

    #[test]
    fn only_the_rows_that_differ_are_returned_for_results() {
        let mut saw_rows = false;
        for (name, f) in check_fixtures() {
            let out = source_decode(&check_input(&f)).unwrap();
            let g = &groups(&out)[0];
            if g["check"]["status"] == json!("unchecked") || g.get("error").is_some() {
                continue;
            }
            let r = &g["check"]["results"];
            let n = |k: &str| r[k].as_u64().unwrap();
            let rows = r["rows"].as_array().unwrap();
            assert_eq!(rows.len() as u64, n("mismatch") + n("only_source") + n("only_v1"), "{name}");
            assert_eq!(n("total"), n("match") + n("mismatch") + n("only_source") + n("only_v1"), "{name}");
            assert!(rows.iter().all(|row| ["mismatch", "only_source", "only_v1"].contains(&row["status"].as_str().unwrap())), "{name}");
            for row in rows {
                assert!(row["panel_code"].is_string() && row["param_code"].is_string() && row["fields"].is_array(), "{name}");
            }
            saw_rows |= !rows.is_empty();
        }
        assert!(saw_rows, "no fixture has a row that differs");
    }

    #[test]
    fn the_twin_keys_come_back_in_order() {
        let options = json!({ "site": "tanzania", "labCode": "TDS", "tz": "+03:00", "requestIdPrefix": "TZDISA" });
        let out = source_twin_keys(&json!({ "options": options, "keys": ["0000000001", "", "0000000002"] })).unwrap();
        assert_eq!(out, json!({ "keys": ["TZDISA0000000001", null, "TZDISA0000000002"] }));
        assert_eq!(source_twin_keys(&json!({ "options": options, "keys": [] })), Ok(json!({ "keys": [] })));
        assert_eq!(source_twin_keys(&json!({ "options": null, "keys": [] })), Err("site must name a known site".to_string()));
        for bad in [json!(null), json!(5), json!(["a", 1]), json!("x")] {
            assert_eq!(source_twin_keys(&json!({ "options": options, "keys": bad })), Err("keys must be a list of texts".to_string()));
        }
        assert_eq!(source_twin_keys(&json!({ "options": options })), Err("keys must be a list of texts".to_string()));
    }

    /// Every key, status and reason text in a check's output form.
    fn texts_of(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Object(m) => {
                for (k, w) in m {
                    out.push(k.clone());
                    if k == "reason" || k == "status" {
                        if let Some(s) = w.as_str() {
                            out.push(s.to_string());
                        }
                    }
                    texts_of(w, out);
                }
            }
            Value::Array(l) => l.iter().for_each(|w| texts_of(w, out)),
            _ => {}
        }
    }

    /// Every reason text in a check's output form.
    fn reasons_of(v: &Value, out: &mut Vec<String>) {
        match v {
            Value::Object(m) => {
                for (k, w) in m {
                    match w.as_str() {
                        Some(s) if k == "reason" => out.push(s.to_string()),
                        _ => reasons_of(w, out),
                    }
                }
            }
            Value::Array(l) => l.iter().for_each(|w| reasons_of(w, out)),
            _ => {}
        }
    }

    #[test]
    fn no_check_output_names_the_source_system() {
        let all = check_fixtures();
        assert!(all.len() >= 100, "only {} check fixtures", all.len());
        let (mut reasons, mut checked) = (0, 0);
        for (name, f) in &all {
            let out = source_decode(&check_input(f)).unwrap();
            let g = &groups(&out)[0];
            let Some(check) = g.get("check") else { continue };
            checked += 1;
            let mut texts = Vec::new();
            texts_of(check, &mut texts);
            for t in &texts {
                assert!(!t.to_lowercase().contains("disa"), "{name}: {t}");
            }
            let mut found = Vec::new();
            reasons_of(check, &mut found);
            reasons += found.iter().filter(|r| r.contains("source")).count();
        }
        // The rewrite puts `source` where the tool's reasons name the system. A count of 0 would
        // mean no reason was rewritten, so the test above would check nothing.
        assert!(checked >= 100 && reasons > 0, "{checked} {reasons}");
    }
}
