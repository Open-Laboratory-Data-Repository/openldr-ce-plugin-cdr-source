//! The payload's lab results, isolates and susceptibility tests, the age fallback and the data
//! quality block: steps 13 to 17 of the toolchain's `toV2` (`apps/cli/src/export/v2-transform.ts:420-913`),
//! with `numeric-censoring.ts`. `to_payload` runs all 17 steps in the toolchain's order.

use crate::audit::{Anomaly, AuditReport};
use crate::collate::js_locale_compare;
use crate::observations::{flatten, js_string, parse_number, supersede, Obs, ObsValue};
use crate::payload::{
    age_days_between, age_years_between, concept, is_documentation, lab_requests, nz, patient, request_linker, run_keys,
    text_or_null, Linker, PayloadCtx, ANTIBIOTIC_SYSTEM_ID, DEFAULT_GUIDELINE, OBSERVATION_SYSTEM_ID,
    ORGANISM_SYSTEM_ID,
};
use crate::request::{js_number, Request};
use crate::site::SiteProfile;
use crate::text::js_trim;
use serde_json::{json, Map, Value};
use std::cmp::Ordering;

/// The organism parameter, from `v2-transform.ts:529` and `:597`.
const ORGANISM_PARAM: &str = "ORGS";

// ---- numbers ----

/// `censorNumeric` at `numeric-censoring.ts:21-26`: below the low limit gives the low limit and
/// `<`, above the high limit gives the high limit and `>`. Equal to a limit is not censored. The
/// value is compared with the limit as stored, and the limit sent is tidied.
pub fn censor(value: f64, low: Option<f64>, high: Option<f64>) -> Option<(f64, &'static str)> {
    if let Some(l) = low {
        if value < l {
            return Some((tidy_limit(l), "<"));
        }
    }
    if let Some(h) = high {
        if value > h {
            return Some((tidy_limit(h), ">"));
        }
    }
    None
}

/// `tidyLimit` at `numeric-censoring.ts:13-15`: `Number(limit.toPrecision(7))`. `toPrecision`
/// rounds to the nearest 7 significant digits and, on an exact tie, takes the larger digits.
fn tidy_limit(limit: f64) -> f64 {
    if !limit.is_finite() || limit == 0.0 {
        return limit;
    }
    // A double's exact decimal expansion has at most 767 significant digits, so this is exact.
    let exact = format!("{:.800e}", limit.abs());
    let Some((mantissa, exp)) = exact.split_once('e') else { return limit };
    let Ok(mut exp) = exp.parse::<i32>() else { return limit };
    let digits: Vec<u8> = mantissa.bytes().filter(u8::is_ascii_digit).map(|b| b - b'0').collect();
    let (Some(kept), Some(&next)) = (digits.get(..7), digits.get(7)) else { return limit };
    let mut kept = kept.to_vec();
    if next >= 5 {
        let mut i = kept.len();
        loop {
            if i == 0 {
                // 9999999 rounded up: one digit more, so drop the last and raise the exponent.
                kept.insert(0, 1);
                kept.pop();
                exp += 1;
                break;
            }
            i -= 1;
            if kept[i] == 9 {
                kept[i] = 0;
            } else {
                kept[i] += 1;
                break;
            }
        }
    }
    let rest: String = kept[1..].iter().map(|d| char::from(b'0' + d)).collect();
    let sign = if limit < 0.0 { "-" } else { "" };
    format!("{sign}{}.{rest}e{exp}", kept[0]).parse().unwrap_or(limit)
}

/// A run index comparison, `a.panelIndex - b.panelIndex` as a sort reads it. Every observation's
/// index is finite (`flatten` makes a non-finite one 0, as `result-mapping.ts` does), so this is
/// a total order; NaN would count as equal, as JavaScript's sort treats a NaN comparison.
fn by_index(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

// ---- type bytes ----

/// `isNumericTypeChar`, `isCodedTypeChar`, `isTextTypeChar` at `v2-transform.ts:78-96`.
fn is_numeric_type(t: u32) -> bool {
    matches!(t, 1 | 2)
}

fn is_coded_type(t: u32) -> bool {
    matches!(t, 0 | 3 | 4 | 11 | 12)
}

fn is_text_type(t: u32) -> bool {
    matches!(t, 5 | 6)
}

/// `v2ResultTypeFromDisaType` at `v2-transform.ts:98-108`.
fn result_type(t: u32) -> Option<&'static str> {
    if is_numeric_type(t) {
        Some("NM")
    } else if is_coded_type(t) {
        Some("CE")
    } else if is_text_type(t) {
        Some("TX")
    } else {
        match t {
            7 => Some("DT"),
            8 => Some("TM"),
            _ => None,
        }
    }
}

// ---- antibiotics and isolates ----

/// `susceptibilitySIR` at `v2-transform.ts:427-431`: the raw value, trimmed and upper-cased.
fn sir(o: &Obs) -> Option<&'static str> {
    match js_trim(&o.raw_value).to_uppercase().as_str() {
        "S" => Some("S"),
        "I" => Some("I"),
        "R" => Some("R"),
        _ => None,
    }
}

/// `inferTestMethod` at `v2-transform.ts:646-652`. The micro sign is U+00B5, as in the source.
fn test_method(units: &str) -> &'static str {
    let u = units.to_lowercase();
    if u.is_empty() || u.contains("mm") {
        "DISK"
    } else if u.contains("mg") || u.contains("ug") || u.contains("\u{b5}g") {
        "MIC"
    } else {
        "DISK"
    }
}

fn isolate_run(iso: &Value) -> Option<f64> {
    iso.get("raw_result")?.get("panel_index")?.as_f64()
}

/// `findIsolateForOrgs` at `v2-transform.ts:436-444`: the isolate made from this very row.
fn isolate_of(o: &Obs, isolates: &[Value]) -> Option<u64> {
    isolates
        .iter()
        .find(|iso| {
            isolate_run(iso) == Some(o.panel_index)
                && iso["raw_result"]["order_index"].as_u64() == Some(o.order_index as u64)
        })
        .and_then(|iso| iso["isolate_index"].as_u64())
}

/// `nearestGrowthPositiveIsolate` at `v2-transform.ts:449-463`: the isolate with growth whose run
/// is nearest, and on a tie the lower run.
fn nearest_isolate(panel_index: f64, isolates: &[Value]) -> Option<u64> {
    let candidates: Vec<(f64, u64)> = isolates
        .iter()
        .filter(|iso| iso["organism_type"].as_str() != Some("none"))
        .filter_map(|iso| Some((isolate_run(iso)?, iso["isolate_index"].as_u64()?)))
        .collect();
    let &(mut best_run, mut best) = candidates.first()?;
    let mut best_delta = (best_run - panel_index).abs();
    for &(run, index) in &candidates {
        let delta = (run - panel_index).abs();
        if delta < best_delta || (delta == best_delta && run < best_run) {
            (best_run, best, best_delta) = (run, index, delta);
        }
    }
    Some(best)
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `buildIsolates` at `v2-transform.ts:583-642`: one per linked organism row with a value, in run
/// then slot order. `first_request` gives the dates, the ward and the sex; with none there are no
/// isolates (`:882-885`).
pub fn isolates(obs: &[Obs], ctx: &PayloadCtx, first_request: Option<&Value>, birth_iso: Option<&str>, linker: &Linker) -> Vec<Value> {
    let Some(request) = first_request else { return Vec::new() };
    let mut orgs: Vec<(&Obs, u32)> = obs
        .iter()
        .filter(|o| o.param_code == ORGANISM_PARAM && !o.value_str.is_empty())
        .filter_map(|o| Some((o, linker.obr(&o.panel_code, o.panel_index)?)))
        .collect();
    orgs.sort_by(|(a, _), (b, _)| by_index(a.panel_index, b.panel_index).then(a.order_index.cmp(&b.order_index)));

    let date = |key: &str| request.get(key).and_then(Value::as_str);
    let ref_iso = date("received_at").or_else(|| date("collected_datetime")).or_else(|| date("taken_datetime"));
    let age_days = birth_iso.zip(ref_iso).and_then(|(b, r)| age_days_between(b, r));
    let ward = request.get("source_payload").and_then(|p| p.get("ward")).cloned().unwrap_or(Value::Null);
    let sex = request.get("sex").cloned().unwrap_or(Value::Null);

    orgs.iter()
        .enumerate()
        .map(|(i, (o, obr))| {
            let code = nz(Some(&o.raw_value)).unwrap_or_else(|| o.value_str.clone());
            let display = match &o.value {
                ObsValue::Text(s) => nz(Some(s)),
                ObsValue::Number(_) => None,
            };
            let display = display.or_else(|| ctx.cb.organism_entry(&code).map(|e| e.description.clone()));
            object(vec![
                ("isolate_index", Value::from(i + 1)),
                ("obr_set_id", Value::from(*obr)),
                ("source_test_code", Value::from(o.panel_code.as_str())),
                ("organism_code", Value::Object(concept(ORGANISM_SYSTEM_ID, &code, display.as_deref(), "organism"))),
                ("organism_type", Value::from(ctx.cb.organism_category(&code).as_str())),
                ("isolate_number", Value::from((i + 1).to_string())),
                ("serotype", Value::Null),
                ("patient_age_days", age_days.map_or(Value::Null, Value::from)),
                ("patient_sex", sex.clone()),
                ("ward", ward.clone()),
                ("ward_type", Value::Null),
                ("origin", Value::Null),
                ("beta_lactamase", Value::Null),
                ("esbl", Value::Null),
                ("carbapenemase", Value::Null),
                ("mrsa_screen", Value::Null),
                ("inducible_clinda", Value::Null),
                ("custom_fields", Value::Null),
                ("raw_result", json!({ "panel_index": js_number(o.panel_index), "order_index": o.order_index })),
            ])
        })
        .collect()
}

// ---- lab results ----

/// `observationSystemId` at `v2-transform.ts:162-166`.
fn observation_system(param_code: &str, ctx: &PayloadCtx) -> &'static str {
    if ctx.cb.is_pathogen_id_param(param_code) {
        ORGANISM_SYSTEM_ID
    } else if ctx.cb.is_antibiotic(param_code) {
        ANTIBIOTIC_SYSTEM_ID
    } else {
        OBSERVATION_SYSTEM_ID
    }
}

/// `buildLabResults` at `v2-transform.ts:465-579`: every linked observation, sorted by run index,
/// then panel code as Node's `localeCompare` orders it, then slot. The result number restarts
/// when the panel code or run index changes.
pub fn lab_results(obs: &[Obs], ctx: &PayloadCtx, isolates: &[Value], linker: &Linker) -> Vec<Value> {
    let mut sorted: Vec<&Obs> = obs.iter().collect();
    sorted.sort_by(|a, b| {
        if a.panel_index != b.panel_index {
            return by_index(a.panel_index, b.panel_index);
        }
        if a.panel_code != b.panel_code {
            return js_locale_compare(&a.panel_code, &b.panel_code);
        }
        a.order_index.cmp(&b.order_index)
    });

    let mut out = Vec::new();
    let mut prev_key = String::new();
    let mut obx_set_id = 0u32;
    for o in sorted {
        let Some(obr) = linker.obr(&o.panel_code, o.panel_index) else { continue };
        let key = format!("{}#{}", o.panel_code, js_string(o.panel_index));
        if key != prev_key {
            obx_set_id = 0;
            prev_key = key;
        }
        obx_set_id += 1;

        let t = o.type_char as u32;
        let is_numeric = is_numeric_type(t);
        // A number value is kept as it is, NaN included, which JSON then writes as null.
        let mut numeric = match &o.value {
            ObsValue::Number(n) if is_numeric => Some(*n),
            ObsValue::Number(_) => None,
            ObsValue::Text(s) => parse_number(s),
        };
        let coded_value = is_coded_type(t)
            .then(|| {
                nz(Some(&o.raw_value)).or_else(|| match &o.value {
                    ObsValue::Text(s) => nz(Some(s)),
                    ObsValue::Number(_) => None,
                })
            })
            .flatten();
        let text_value = match &o.value {
            ObsValue::Text(s) if is_text_type(t) => nz(Some(s)),
            _ => None,
        };
        let isolate_index = if o.param_code == ORGANISM_PARAM {
            isolate_of(o, isolates)
        } else if ctx.cb.is_antibiotic(&o.param_code) && sir(o).is_some() {
            nearest_isolate(o.panel_index, isolates)
        } else {
            None
        };

        let parm = ctx.cb.param_entry(&o.param_code);
        let mut result_value = nz(Some(&o.value_str));
        let mut comparator = None;
        if let (true, Some(n)) = (is_numeric, numeric) {
            if let Some((limit, sign)) = censor(n, parm.and_then(|p| p.low_limit), parm.and_then(|p| p.high_limit)) {
                numeric = Some(limit);
                comparator = Some(sign);
                // A template literal prints the number as `String(n)` (`:545`).
                result_value = Some(format!("{sign} {}", js_string(limit)));
            }
        }
        let display = o.param_desc.as_deref().or(parm.map(|p| p.description.as_str()));
        let units = nz(parm.map(|p| p.units.as_str()));

        let mut raw = Map::new();
        raw.insert("disa_type_code".into(), Value::from(t));
        if !o.raw_value.is_empty() && o.raw_value != o.value_str {
            raw.insert("raw_value".into(), Value::from(o.raw_value.as_str()));
        }
        if let Some(sign) = comparator {
            raw.insert("numeric_comparator".into(), Value::from(sign));
        }

        out.push(object(vec![
            ("source_test_code", Value::from(o.panel_code.as_str())),
            ("obr_set_id", Value::from(obr)),
            ("obx_set_id", Value::from(obx_set_id)),
            ("obx_sub_id", Value::from(0)),
            ("observation_code", Value::Object(concept(observation_system(&o.param_code, ctx), &o.param_code, display, "test"))),
            ("result_value", text_or_null(result_value)),
            ("result_type", result_type(t).map_or(Value::Null, Value::from)),
            ("numeric_value", numeric.map_or(Value::Null, js_number)),
            ("coded_value", text_or_null(coded_value)),
            ("text_value", text_or_null(text_value)),
            ("numeric_units", text_or_null(units.clone())),
            ("abnormal_flag", Value::Null),
            ("rpt_units", text_or_null(units)),
            ("rpt_flag", Value::Null),
            ("rpt_range", text_or_null(nz(parm.map(|p| p.reference.as_str())))),
            ("result_timestamp", Value::Null),
            ("isolate_index", isolate_index.map_or(Value::Null, Value::from)),
            ("is_resulted", Value::Bool(true)),
            ("raw_result", Value::Object(raw)),
        ]));
    }
    out
}

// ---- susceptibility tests ----

/// `buildSusceptibilityTests` at `v2-transform.ts:654-703`: one per linked antibiotic row with an
/// S, I or R, in observation order.
pub fn susceptibility_tests(obs: &[Obs], ctx: &PayloadCtx, isolates: &[Value], linker: &Linker) -> Vec<Value> {
    obs.iter()
        .filter_map(|o| {
            if !ctx.cb.is_antibiotic(&o.param_code) {
                return None;
            }
            let sir = sir(o)?;
            let obr = linker.obr(&o.panel_code, o.panel_index)?;
            let parm = ctx.cb.param_entry(&o.param_code);
            let units = parm.map_or("", |p| p.units.as_str());
            let numeric = match &o.value {
                ObsValue::Number(n) => Some(*n),
                ObsValue::Text(s) => parse_number(s),
            };
            let display = parm.map(|p| p.description.as_str());
            Some(object(vec![
                ("isolate_index", nearest_isolate(o.panel_index, isolates).map_or(Value::Null, Value::from)),
                ("obr_set_id", Value::from(obr)),
                ("source_test_code", Value::from(o.panel_code.as_str())),
                ("antibiotic_code", Value::Object(concept(ANTIBIOTIC_SYSTEM_ID, &o.param_code, display, "antibiotic"))),
                ("test_method", Value::from(test_method(units))),
                ("disk_potency", Value::Null),
                ("result_raw", Value::from(o.value_str.as_str())),
                ("result_numeric", numeric.map_or(Value::Null, js_number)),
                ("susceptibility_value", Value::from(sir)),
                // `String(numeric)` (`:693`), not `stringifyNum`.
                ("quantitative_value", text_or_null(numeric.map(js_string))),
                ("guideline", Value::from(DEFAULT_GUIDELINE)),
                ("guideline_version", Value::Null),
                (
                    "raw_result",
                    json!({ "units": units, "panel_index": js_number(o.panel_index), "decoded_value": o.value_str }),
                ),
            ]))
        })
        .collect()
}

// ---- age fallback and data quality ----

/// Step 16 at `v2-transform.ts:892-901`. Only for a site with neither age byte: each request with
/// a received time and no age gets both ages from the birth date.
fn age_fallback(requests: &mut [Value], birth_iso: Option<&str>, site: &SiteProfile) {
    let Some(dob) = birth_iso else { return };
    if site.age_years.is_some() || site.age_days.is_some() {
        return;
    }
    for r in requests.iter_mut() {
        let Some(m) = r.as_object_mut() else { continue };
        let Some(received) = m.get("received_at").and_then(Value::as_str).map(str::to_string) else { continue };
        let set = |k: &str| m.get(k).is_some_and(|v| !v.is_null());
        if set("age_years") || set("age_days") {
            continue;
        }
        m.insert("age_years".into(), age_years_between(dob, &received).map_or(Value::Null, Value::from));
        m.insert("age_days".into(), age_days_between(dob, &received).map_or(Value::Null, Value::from));
    }
}

/// `buildDataQualityBlock` at `v2-transform.ts:729-744`, stamped with the pinned clock. Each
/// finding keeps class, severity, message, the three optional fields when set, and details.
fn data_quality(audit: Option<&AuditReport>, now_iso: &str) -> Option<Value> {
    let report = audit?;
    if report.anomalies.is_empty() {
        return None;
    }
    let max = report.max_severity?;
    Some(json!({
        "max_severity": max.as_str(),
        "audited_at": now_iso,
        "anomalies": report.anomalies.iter().map(Anomaly::to_json).collect::<Vec<_>>(),
    }))
}

// ---- the whole ----

/// `toV2` at `v2-transform.ts:758-913`, in its order. Step 3, `detectDisaRejection`, is left out:
/// `buildLabRequest` never reads it (`:265`).
pub fn to_payload(req: &Request, ctx: &PayloadCtx) -> Value {
    // 1. Flatten and supersede.
    let (kept_all, _) = supersede(flatten(req, false), &req.test_orders, &run_keys(req));
    // 2. The documentation split.
    let obs: Vec<Obs> = kept_all.iter().filter(|o| !is_documentation(o, ctx)).cloned().collect();
    // 4 to 11. The specimen flag, ordered panels, linking, counts, rejections, registration
    // facts, status and the lab requests, all inside `lab_requests`.
    let mut requests = lab_requests(req, ctx, &kept_all);
    let linker = request_linker(req);
    // 12. The patient.
    let patient = patient(req, ctx, requests.first());
    let dob = patient.get("date_of_birth").and_then(Value::as_str).map(str::to_string);
    // 13 to 15. Isolates first, so results and tests can join them.
    let isolates = isolates(&obs, ctx, requests.first(), dob.as_deref(), &linker);
    let lab_results = lab_results(&obs, ctx, &isolates, &linker);
    let susceptibility_tests = susceptibility_tests(&obs, ctx, &isolates, &linker);
    // 16. The age fallback.
    age_fallback(&mut requests, dob.as_deref(), ctx.opts.site);
    // 17. Data quality.
    let mut fields = vec![
        ("patient", patient),
        ("lab_requests", Value::Array(requests)),
        ("lab_results", Value::Array(lab_results)),
        ("isolates", Value::Array(isolates)),
        ("susceptibility_tests", Value::Array(susceptibility_tests)),
    ];
    if let Some(dq) = data_quality(ctx.audit, ctx.now_iso) {
        fields.push(("data_quality", dq));
    }
    object(fields)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audit::Severity;
    use crate::codebook::Codebook;
    use crate::options::DecodeOptions;
    use crate::payload::obr_sets;
    use crate::site::{site, BLANK};

    // ---- a code book ----

    fn b64(bytes: &[u8]) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::new();
        for chunk in bytes.chunks(3) {
            let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
            out.push(A[(n >> 18) as usize & 63] as char);
            out.push(A[(n >> 12) as usize & 63] as char);
            out.push(if chunk.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
            out.push(if chunk.len() > 2 { A[n as usize & 63] as char } else { '=' });
        }
        out
    }

    /// Where the test code book reads the high and the low limit, as Tanzania does.
    const LIMITS: Option<(usize, usize)> = Some((103, 107));

    /// A PARMDICT row: code at 4, description at 12, limits at 103 and 107, context at 121, units at 126.
    fn parm(code: &str, description: &str, context: u8, units: &str, low: Option<f32>, high: Option<f32>) -> Value {
        let mut b = vec![0u8; 300];
        let mut put = |at: usize, bytes: &[u8]| b[at..at + bytes.len()].copy_from_slice(bytes);
        put(4, code.as_bytes());
        put(12, description.as_bytes());
        if let Some(h) = high {
            put(103, &h.to_le_bytes());
        }
        if let Some(l) = low {
            put(107, &l.to_le_bytes());
        }
        put(121, &[context]);
        put(126, units.as_bytes());
        json!({ "CODE": code, "DESCRIPTION": description, "PARMDICT_STATUS": b64(&b) })
    }

    fn book() -> Codebook {
        let org = |c: &str, d: &str| json!({ "CONTEXT": 50, "CODE": c, "DESCRIPTION": d });
        let v = json!({
            "comments": [org("ECO", "Escherichia coli"), org("CAN", "Candida albicans"), org("NG", "No growth")],
            "parameters": [
                parm("ORGS", "Organism", 50, "", None, None),
                parm("AB1", "Disk drug", 79, "mm", None, None),
                parm("AB2", "Dilution drug", 79, "mg/L", None, None),
                parm("TB1", "Tb drug", 60, "", None, None),
                parm("N01", "Count", 1, "g/L", Some(40.0), Some(1e7)),
                parm("N02", "Small", 1, "", Some(6.7), None),
            ],
        });
        Codebook::from_rows(&v, LIMITS).unwrap()
    }

    fn options(site: &'static SiteProfile) -> DecodeOptions {
        DecodeOptions { site, lab_code: "LAB".into(), lab_name: None, tz: "+03:00".into(), prefix: "PX".into(), poc_format: crate::twin::PocFormat::FacilityWard }
    }

    const NOW: &str = "2026-01-01T00:00:00.000Z";

    fn ctx<'a>(opts: &'a DecodeOptions, cb: &'a Codebook) -> PayloadCtx<'a> {
        PayloadCtx { opts, cb, audit: None, now_iso: NOW }
    }

    // ---- observations ----

    fn obs(panel: &str, index: f64, order: usize, param: &str, value: ObsValue, raw: &str, type_byte: u32) -> Obs {
        let value_str = match &value {
            ObsValue::Text(s) => crate::text::js_trim(s).to_string(),
            ObsValue::Number(n) => crate::observations::stringify_num(*n),
        };
        Obs {
            panel_code: panel.into(),
            panel_index: index,
            datestamp: None,
            order_index: order,
            param_code: param.into(),
            param_desc: None,
            value,
            value_str,
            raw_value: raw.into(),
            type_char: char::from_u32(type_byte).unwrap(),
            resulted: true,
        }
    }

    fn number(panel: &str, index: f64, order: usize, param: &str, n: f64) -> Obs {
        obs(panel, index, order, param, ObsValue::Number(n), "", 1)
    }

    fn coded(panel: &str, index: f64, order: usize, param: &str, decoded: &str, raw: &str) -> Obs {
        obs(panel, index, order, param, ObsValue::Text(decoded.into()), raw, 3)
    }

    /// A linker where every run given has its own order, in the order given.
    fn linker_for(runs: &[(&str, f64)]) -> Linker {
        let orders: Vec<String> = runs.iter().map(|(c, _)| c.to_string()).collect();
        let runs: Vec<(String, f64)> = runs.iter().map(|(c, i)| (c.to_string(), *i)).collect();
        Linker::new(&obr_sets(&orders), &runs)
    }

    fn field<'v>(list: &'v [Value], key: &str) -> Vec<&'v Value> {
        list.iter().map(|v| &v[key]).collect()
    }

    // ---- censoring ----

    #[test]
    fn a_value_past_a_limit_becomes_the_limit_with_a_sign() {
        assert_eq!(censor(5.0, Some(40.0), None), Some((40.0, "<")));
        assert_eq!(censor(2e7, None, Some(1e7)), Some((1e7, ">")));
        assert_eq!(censor(50.0, Some(40.0), Some(1e7)), None);
        // Equal to a limit is not censored, and the low limit is checked first.
        assert_eq!(censor(40.0, Some(40.0), Some(1e7)), None);
        assert_eq!(censor(1e7, Some(40.0), Some(1e7)), None);
        assert_eq!(censor(5.0, Some(40.0), Some(1.0)), Some((40.0, "<")));
        // NaN compares false with every limit.
        assert_eq!(censor(f64::NAN, Some(40.0), Some(1e7)), None);
    }

    #[test]
    fn a_limit_is_tidied_to_seven_digits() {
        assert_eq!(tidy_limit(6.699999809265137), 6.7);
        assert_eq!(tidy_limit(10000000.0), 10000000.0);
        assert_eq!(tidy_limit(0.14000000059604645), 0.14);
        assert_eq!(censor(1.0, Some(6.699999809265137), None), Some((6.7, "<")));
        assert_eq!(censor(2e7, None, Some(10000000.0)), Some((10000000.0, ">")));
        // `toPrecision` picks the larger digits on an exact tie: (1234566.5).toPrecision(7) is "1234567".
        assert_eq!(tidy_limit(1234566.5), 1234567.0);
        assert_eq!(tidy_limit(-1234566.5), -1234567.0);
        // A carry past the last digit: (9999999.5).toPrecision(7) is "1.000000e+7".
        assert_eq!(tidy_limit(9999999.5), 1e7);
        assert_eq!(tidy_limit(123456789.0), 123456800.0);
        assert_eq!(tidy_limit(1.23456749e-10), 1.234567e-10);
        assert!(tidy_limit(f64::NAN).is_nan());
    }

    // ---- lab results ----

    #[test]
    fn results_sort_by_run_then_panel_code_as_node_sorts_then_slot() {
        let (opts, cb) = (options(&BLANK), book());
        let c = ctx(&opts, &cb);
        let l = linker_for(&[("B", 1.0), ("a", 1.0), ("b", 1.0), ("a", 2.0)]);
        let input = vec![
            number("a", 2.0, 0, "N01", 50.0),
            number("B", 1.0, 1, "N01", 51.0),
            number("b", 1.0, 0, "N01", 52.0),
            number("a", 1.0, 3, "N01", 53.0),
            number("a", 1.0, 1, "N01", 54.0),
            number("B", 1.0, 0, "N01", 55.0),
        ];
        let got = lab_results(&input, &c, &[], &l);
        let order: Vec<(String, f64)> = got
            .iter()
            .map(|r| (r["source_test_code"].as_str().unwrap().to_string(), r["numeric_value"].as_f64().unwrap()))
            .collect();
        // Node's `localeCompare` puts "a" before "b" before "B"; code-point order would start with "B".
        let want: Vec<(String, f64)> =
            [("a", 54.0), ("a", 53.0), ("b", 52.0), ("B", 55.0), ("B", 51.0), ("a", 50.0)].iter().map(|(c, n)| (c.to_string(), *n)).collect();
        assert_eq!(order, want);
    }

    #[test]
    fn the_result_number_restarts_for_each_run() {
        let (opts, cb) = (options(&BLANK), book());
        let c = ctx(&opts, &cb);
        // Two orders of P, so its runs 1 and 2 link to OBRs 1 and 2. Q was never ordered.
        let l = linker_for(&[("P", 1.0), ("P", 2.0)]);
        let input = vec![
            number("P", 1.0, 0, "N01", 50.0),
            number("P", 1.0, 1, "N01", 51.0),
            number("Q", 1.0, 0, "N01", 52.0),
            number("P", 1.0, 2, "N01", 53.0),
            number("P", 2.0, 0, "N01", 54.0),
            number("P", 2.0, 1, "N01", 55.0),
        ];
        let got = lab_results(&input, &c, &[], &l);
        assert_eq!(field(&got, "obx_set_id"), vec![&json!(1), &json!(2), &json!(3), &json!(1), &json!(2)]);
        assert_eq!(field(&got, "obr_set_id"), vec![&json!(1), &json!(1), &json!(1), &json!(2), &json!(2)]);
        assert_eq!(field(&got, "obx_sub_id"), vec![&json!(0); 5]);
    }

    #[test]
    fn a_coded_value_that_reads_as_a_number_also_gets_a_numeric_value() {
        let (opts, cb) = (options(&BLANK), book());
        let c = ctx(&opts, &cb);
        let l = linker_for(&[("P", 1.0)]);
        // N01 has a low limit of 40, but a coded slot is never censored.
        let got = lab_results(&[coded("P", 1.0, 0, "N01", " 5 ", "5")], &c, &[], &l);
        let r = &got[0];
        assert_eq!(r["numeric_value"], json!(5));
        assert_eq!(r["coded_value"], json!("5"));
        assert_eq!(r["result_value"], json!("5"));
        assert_eq!(r["result_type"], json!("CE"));
        assert_eq!(r["text_value"], Value::Null);
        // The raw value equals the trimmed value text, so it is left out.
        assert_eq!(r["raw_result"], json!({ "disa_type_code": 3 }));
        // A coded value that is not a number has none.
        let got = lab_results(&[coded("P", 1.0, 0, "N01", "Positive", "POS")], &c, &[], &l);
        assert_eq!(got[0]["numeric_value"], Value::Null);
        assert_eq!(got[0]["coded_value"], json!("POS"));
        assert_eq!(got[0]["raw_result"], json!({ "disa_type_code": 3, "raw_value": "POS" }));
        // A numeric slot past its limit is censored, and the text is printed as `String(n)`.
        let got = lab_results(&[number("P", 1.0, 0, "N01", 5.0), number("P", 1.0, 1, "N02", 1.0)], &c, &[], &l);
        assert_eq!(got[0]["numeric_value"], json!(40));
        assert_eq!(got[0]["result_value"], json!("< 40"));
        assert_eq!(got[0]["raw_result"], json!({ "disa_type_code": 1, "numeric_comparator": "<" }));
        assert_eq!(got[0]["numeric_units"], json!("g/L"));
        assert_eq!(got[0]["observation_code"]["display_name"], json!("Count"));
        assert_eq!(got[1]["numeric_value"], json!(6.7));
        assert_eq!(got[1]["result_value"], json!("< 6.7"));
        assert_eq!(got[1]["numeric_units"], Value::Null);
    }

    #[test]
    fn a_coded_answer_whose_code_is_a_digit_is_not_a_number_once_it_has_a_description() {
        let (opts, cb) = (options(&BLANK), book());
        let c = ctx(&opts, &cb);
        let l = linker_for(&[("P", 1.0)]);
        // Described: the value is the description, so no number is read from it.
        let got = lab_results(&[coded("P", 1.0, 0, "N01", "Made up reactive", "1    ")], &c, &[], &l);
        let r = &got[0];
        assert_eq!(r["result_value"], json!("Made up reactive"));
        assert_eq!(r["numeric_value"], Value::Null);
        assert_eq!(r["coded_value"], json!("1"));
        assert_eq!(r["result_type"], json!("CE"));
        assert_eq!(r["text_value"], Value::Null);
        assert_eq!(r["raw_result"], json!({ "disa_type_code": 3, "raw_value": "1    " }));
        // Not described (a parameter with no context): the code is read as the number 1.
        let got = lab_results(&[coded("P", 1.0, 0, "N01", "1", "1    ")], &c, &[], &l);
        let r = &got[0];
        assert_eq!(r["result_value"], json!("1"));
        assert_eq!(r["numeric_value"], json!(1));
        assert_eq!(r["coded_value"], json!("1"));
        assert_eq!(r["raw_result"], json!({ "disa_type_code": 3, "raw_value": "1    " }));
    }

    // ---- isolates and susceptibility tests ----

    #[test]
    fn an_antibiotic_result_joins_the_nearest_isolate_and_a_tie_goes_to_the_lower_run() {
        let (opts, cb) = (options(&BLANK), book());
        let c = ctx(&opts, &cb);
        let l = linker_for(&[("P", 1.0), ("P", 2.0), ("P", 3.0), ("P", 4.0)]);
        let request = json!({ "received_at": "2020-01-02T10:00:00", "sex": "F", "source_payload": { "ward": "Ward A" } });
        let input = vec![
            obs("P", 3.0, 0, "ORGS", ObsValue::Number(1.0), "ECO", 3),
            coded("P", 1.0, 0, "ORGS", "Escherichia", "ECO"),
            coded("P", 4.0, 0, "ORGS", "No growth", "NG"),
            coded("P", 2.0, 1, "AB1", "Susceptible", "s"),
            coded("P", 4.0, 1, "AB2", "Resistant", "R"),
            coded("P", 4.0, 2, "AB2", "Invalid", "X"),
        ];
        let iso = isolates(&input, &c, Some(&request), Some("2020-01-01"), &l);
        assert_eq!(field(&iso, "isolate_index"), vec![&json!(1), &json!(2), &json!(3)]);
        assert_eq!(iso[0]["raw_result"], json!({ "panel_index": 1, "order_index": 0 }));
        assert_eq!(iso[0]["organism_code"]["display_name"], json!("Escherichia"));
        // A value that is not text falls back to the organism's description.
        assert_eq!(iso[1]["organism_code"]["display_name"], json!("Escherichia coli"));
        assert_eq!(field(&iso, "organism_type"), vec![&json!("bacteria"), &json!("bacteria"), &json!("none")]);
        assert_eq!(iso[0]["patient_age_days"], json!(1));
        assert_eq!(iso[0]["ward"], json!("Ward A"));
        assert_eq!(iso[0]["isolate_number"], json!("1"));
        // No request, no isolates.
        assert!(isolates(&input, &c, None, Some("2020-01-01"), &l).is_empty());

        // Run 2 is one away from runs 1 and 3: the lower run wins. Run 4 has a no-growth isolate,
        // which is never a candidate, so run 3's isolate is nearest.
        assert_eq!(nearest_isolate(2.0, &iso), Some(1));
        assert_eq!(nearest_isolate(4.0, &iso), Some(2));
        assert_eq!(nearest_isolate(4.0, &iso[2..]), None);

        let ast = susceptibility_tests(&input, &c, &iso, &l);
        assert_eq!(field(&ast, "isolate_index"), vec![&json!(1), &json!(2)]);
        assert_eq!(field(&ast, "susceptibility_value"), vec![&json!("S"), &json!("R")]);
        assert_eq!(field(&ast, "test_method"), vec![&json!("DISK"), &json!("MIC")]);
        assert_eq!(ast[0]["raw_result"], json!({ "units": "mm", "panel_index": 2, "decoded_value": "Susceptible" }));
        assert_eq!(ast[0]["result_numeric"], Value::Null);
        assert_eq!(ast[0]["quantitative_value"], Value::Null);

        let results = lab_results(&input, &c, &iso, &l);
        let idx: Vec<&Value> = field(&results, "isolate_index");
        // In run order: ORGS 1 -> 1, AB1 -> 1, ORGS 3 -> 2, ORGS 4 -> 3, AB2 R -> 2, AB2 X -> none.
        assert_eq!(idx, vec![&json!(1), &json!(1), &json!(2), &json!(3), &json!(2), &Value::Null]);
    }

    #[test]
    fn a_numeric_antibiotic_result_prints_its_number_as_javascript_does() {
        let (opts, cb) = (options(&BLANK), book());
        let c = ctx(&opts, &cb);
        let l = linker_for(&[("P", 1.0)]);
        let ast = susceptibility_tests(&[obs("P", 1.0, 0, "AB2", ObsValue::Number(0.25), "S", 1)], &c, &[], &l);
        assert_eq!(ast[0]["result_numeric"], json!(0.25));
        assert_eq!(ast[0]["quantitative_value"], json!("0.25"));
        assert_eq!(ast[0]["result_raw"], json!("0.25"));
        assert_eq!(ast[0]["isolate_index"], Value::Null);
        let ast = susceptibility_tests(&[coded("P", 1.0, 0, "AB2", "1e-7", "S")], &c, &[], &l);
        assert_eq!(ast[0]["quantitative_value"], json!("1e-7"));
    }

    #[test]
    fn the_test_method_comes_from_the_units() {
        assert_eq!(test_method(""), "DISK");
        assert_eq!(test_method("mm"), "DISK");
        assert_eq!(test_method("mg/L"), "MIC");
        assert_eq!(test_method("ug/mL"), "MIC");
        assert_eq!(test_method("x"), "DISK");
        assert_eq!(test_method("\u{b5}g/mL"), "MIC");
        assert_eq!(test_method("MG/L"), "MIC");
        // "mm" is checked before "mg".
        assert_eq!(test_method("mm mg"), "DISK");
    }

    #[test]
    fn a_birth_row_date_reaches_an_isolates_age() {
        use crate::dict::Dictionaries;
        use crate::options::parse_decode_options;
        use crate::request::{decode_request, PageRows};
        let f: Value = serde_json::from_str(include_str!("../tests/fixtures/organism-two-antibiotics.json")).unwrap();
        let input = &f["input"];
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let c = PayloadCtx { opts: &opts, cb: &cb, audit: None, now_iso: input["now"].as_str().unwrap() };
        let key = input["key"].as_str().unwrap();
        let age = |births: Value| {
            let mut rows = input["rows"].clone();
            rows["births"] = births;
            let payload = to_payload(&decode_request(key, &PageRows::new(&rows), &dict).unwrap(), &c);
            assert_eq!(payload["isolates"].as_array().map(Vec::len), Some(1));
            payload["isolates"][0]["patient_age_days"].clone()
        };
        // No birth row and no stored age: no date of birth, so no age. The toolchain worked one
        // out from the collected date, 2019-03-04, and gave 1 day.
        assert_eq!(age(json!([])), Value::Null);
        // Born 2019-01-01, received 2019-03-05: 31 days to 02-01, 28 more to 03-01, 4 more to
        // 03-05. 31 + 28 + 4 = 63.
        assert_eq!(age(json!([{ "__key": key, "DOBDATE": "2019-01-01T00:00:00.000", "LABNO": key }])), json!(63));
    }

    // ---- age fallback and data quality ----

    #[test]
    fn ages_are_filled_from_the_birth_date_only_when_the_site_has_no_age_bytes() {
        let blank_requests = || {
            vec![
                json!({ "received_at": "2020-06-01T10:00:00", "age_years": null, "age_days": null }),
                json!({ "received_at": null, "age_years": null, "age_days": null }),
                json!({ "received_at": "2020-06-01T10:00:00", "age_years": null, "age_days": 3 }),
            ]
        };
        let mut r = blank_requests();
        age_fallback(&mut r, Some("2000-01-15"), &BLANK);
        assert_eq!(r[0]["age_years"], json!(20));
        assert_eq!(r[0]["age_days"], json!(7443));
        assert_eq!(r[1], blank_requests()[1]);
        assert_eq!(r[2], blank_requests()[2]);
        // No birth date, nothing.
        let mut r = blank_requests();
        age_fallback(&mut r, None, &BLANK);
        assert_eq!(r, blank_requests());
        // Tanzania reads ages from the registration bytes, so it never falls back.
        let mut r = blank_requests();
        age_fallback(&mut r, Some("2000-01-15"), site("tanzania").unwrap());
        assert_eq!(r, blank_requests());
    }

    fn report(anomalies: Vec<Anomaly>) -> AuditReport {
        let max_severity = anomalies.iter().map(|a| a.severity).max();
        AuditReport { lab_number: "L1".into(), request_id: "PXL1".into(), scanned_panels: 1, scanned_observations: 1, anomalies, max_severity }
    }

    #[test]
    fn data_quality_is_absent_with_no_findings_and_carries_now_otherwise() {
        assert_eq!(data_quality(None, NOW), None);
        assert_eq!(data_quality(Some(&report(Vec::new())), NOW), None);
        let mut details = Map::new();
        details.insert("k".into(), json!(1));
        let a = Anomaly {
            class: "orphan_panel",
            severity: Severity::Warn,
            message: "m".into(),
            panel_code: Some("P".into()),
            panel_index: Some(2.0),
            observation_code: None,
            details,
        };
        let b = Anomaly { severity: Severity::Info, panel_code: None, panel_index: None, ..a.clone() };
        let got = data_quality(Some(&report(vec![a, b])), NOW).unwrap();
        assert_eq!(
            got,
            json!({
                "max_severity": "warn",
                "audited_at": NOW,
                "anomalies": [
                    { "class": "orphan_panel", "severity": "warn", "message": "m", "panel_code": "P", "panel_index": 2, "details": { "k": 1 } },
                    { "class": "orphan_panel", "severity": "info", "message": "m", "details": { "k": 1 } },
                ],
            })
        );
    }
}
