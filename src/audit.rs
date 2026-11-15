//! The audit: 18 rules that look at one decoded request and report what is wrong with it, and
//! the decision to hold the request back.
//!
//! Ported from cdr-toolchain `apps/cli/src/audit/detector.ts` and `apps/cli/src/audit/types.ts`.
//! Message texts are copied from the TypeScript character for character.

use crate::audit_vocab::{
    contains_control_chars, escape_control_bytes_for_display, extract_kinds, has_inline_units, is_coded_type_char,
    is_invalid_decoded_sentinel, is_microscopy_count_param, is_microscopy_panel, is_numeric_type_char, is_unrealistic_numeric,
    is_valid_microscopy_count, kinds_compatible, list_control_chars,
};
use crate::codebook::Codebook;
use crate::observations::{flatten, parse_number, rejection, supersede, Obs, ObsValue, Superseded};
use crate::request::{js_number, Request};
use crate::text::js_trim;
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Severity {
    Info,
    Warn,
    Error,
}

impl Severity {
    /// The toolchain's name: `info`, `warn` or `error`.
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Info => "info",
            Severity::Warn => "warn",
            Severity::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Anomaly {
    pub class: &'static str,
    pub severity: Severity,
    pub message: String,
    pub panel_code: Option<String>,
    pub panel_index: Option<f64>,
    pub observation_code: Option<String>,
    pub details: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AuditReport {
    pub lab_number: String,
    pub request_id: String,
    pub scanned_panels: usize,
    pub scanned_observations: usize,
    pub anomalies: Vec<Anomaly>,
    pub max_severity: Option<Severity>,
}

/// `AuditInputs` at `detector.ts:30-62`, with the clock added.
struct Inputs<'a> {
    specimen_code: Option<String>,
    ordered_panels: Vec<String>,
    observations: Vec<Obs>,
    superseded: Vec<Superseded>,
    dob_raw: Option<String>,
    taken_at_raw: Option<String>,
    collected_at_raw: Option<String>,
    received_at_raw: Option<String>,
    sex: Option<String>,
    rejected: bool,
    rejection_reason: Option<String>,
    doc_panels: &'a [&'a str],
    now_ms: i64,
}

// ---- small helpers ----

fn anomaly(class: &'static str, severity: Severity, message: String, details: Map<String, Value>) -> Anomaly {
    Anomaly { class, severity, message, panel_code: None, panel_index: None, observation_code: None, details }
}

/// A details object from (key, value) pairs.
fn details(pairs: Vec<(&str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

fn strings<S: AsRef<str>>(list: &[S]) -> Value {
    Value::Array(list.iter().map(|s| Value::String(s.as_ref().to_string())).collect())
}

/// `describePanel` at `detector.ts:71-73`.
fn describe_panel<'c>(cb: &'c Codebook, code: &str) -> &'c str {
    cb.panel_entry(code).map_or("", |p| p.description.as_str())
}

/// `describeSpecimen` at `detector.ts:75-78`.
fn describe_specimen<'c>(cb: &'c Codebook, code: Option<&str>) -> &'c str {
    match code {
        Some(c) if !c.is_empty() => cb.specimen_entry(c).map_or("", |e| e.description.as_str()),
        _ => "",
    }
}

/// JavaScript's `String(n)`, for the numbers in messages.
fn js_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if n == 0.0 {
        return "0".into();
    }
    let abs = n.abs();
    if abs >= 1e21 || abs < 1e-6 {
        let s = format!("{n:e}");
        return match s.split_once('e') {
            Some((m, e)) if !e.starts_with('-') => format!("{m}e+{e}"),
            _ => s,
        };
    }
    format!("{n}")
}

// ---- the rules ----

/// `detectPanelSpecimenMismatch` at `detector.ts:80-181`: rules 1, 4, then 3 or 2 per panel.
fn panel_specimen_mismatch(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    let mut out = Vec::new();
    let specimen_code = input.specimen_code.as_deref();
    let specimen_desc = describe_specimen(cb, specimen_code);
    let specimen_kinds = extract_kinds(specimen_desc);
    let missing = specimen_code.is_none_or(str::is_empty) || specimen_desc.is_empty();
    let is_doc = |p: &String| input.doc_panels.contains(&p.as_str());
    let real: Vec<&String> = input.ordered_panels.iter().filter(|p| !is_doc(p)).collect();
    let docs: Vec<&String> = input.ordered_panels.iter().filter(|p| is_doc(p)).collect();

    if missing && !real.is_empty() {
        let first = real[0];
        let mut a = anomaly(
            "specimen_missing",
            Severity::Error,
            format!("Lab has {} ordered test panel(s) but no specimen recorded. Quarantined: v2 storage rejects this, but OpenLDR CE would silently accept it \u{2014} its Specimen schema requires only resourceType. On the CE path this gate is the only thing catching it. Fix the source data before re-attempting.", real.len()),
            details(vec![
                ("ordered_panels", strings(&real)),
                ("first_panel_description", Value::from(describe_panel(cb, first))),
                ("specimen_code", Value::from(specimen_code)),
            ]),
        );
        a.panel_code = Some(first.clone());
        out.push(a);
    }

    if !docs.is_empty() {
        let mut a = anomaly(
            "routed_as_form",
            Severity::Info,
            format!("{} documentation panel(s) routed to the forms feed (no specimen required).", docs.len()),
            details(vec![("documentation_panels", strings(&docs))]),
        );
        a.panel_code = Some(docs[0].clone());
        out.push(a);
    }

    if missing {
        return out;
    }

    for panel in &input.ordered_panels {
        let panel_desc = describe_panel(cb, panel);
        let panel_kinds = extract_kinds(panel_desc);
        if panel_kinds.is_empty() {
            continue;
        }
        if specimen_kinds.is_empty() {
            let mut a = anomaly(
                "specimen_description_vague",
                Severity::Info,
                format!("Panel \"{panel_desc}\" implies a specimen kind but specimen description \"{specimen_desc}\" is too vague to confirm."),
                details(vec![
                    ("panel_description", Value::from(panel_desc)),
                    ("panel_kinds", strings(&panel_kinds)),
                    ("specimen_code", Value::from(specimen_code)),
                    ("specimen_description", Value::from(specimen_desc)),
                ]),
            );
            a.panel_code = Some(panel.clone());
            out.push(a);
            continue;
        }
        if !kinds_compatible(&panel_kinds, &specimen_kinds) {
            let count = input.observations.iter().filter(|o| &o.panel_code == panel).count();
            let corroborated = count > 0;
            let (pk, sk) = (panel_kinds.join("/"), specimen_kinds.join("/"));
            let message = if corroborated {
                format!("Panel \"{panel_desc}\" implies {pk} but the recorded specimen \"{specimen_desc}\" is {sk}; the panel has {count} resulted observation(s), so the test was performed \u{2014} likely DISA's single-specimen-per-request limitation. Migrating with the recorded specimen.")
            } else {
                format!("Panel \"{panel_desc}\" implies {pk}, but specimen \"{specimen_desc}\" is {sk}.")
            };
            let mut a = anomaly(
                "panel_specimen_mismatch",
                if corroborated { Severity::Warn } else { Severity::Error },
                message,
                details(vec![
                    ("panel_description", Value::from(panel_desc)),
                    ("panel_kinds", strings(&panel_kinds)),
                    ("specimen_code", Value::from(specimen_code)),
                    ("specimen_description", Value::from(specimen_desc)),
                    ("specimen_kinds", strings(&specimen_kinds)),
                    ("corroborated", Value::from(corroborated)),
                    ("observation_count", Value::from(count)),
                ]),
            );
            a.panel_code = Some(panel.clone());
            out.push(a);
        }
    }
    out
}

/// Distinct values in the order first seen.
fn distinct<'s>(items: impl Iterator<Item = &'s str>) -> Vec<&'s str> {
    let mut out: Vec<&str> = Vec::new();
    for x in items {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// `detectObservationWrongPanel` at `detector.ts:274-347`: rule 5 per panel, then rule 6 per
/// parameter, each in the order first seen.
fn observation_wrong_panel(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    let mut out = Vec::new();
    let obs = &input.observations;

    for panel in distinct(obs.iter().map(|o| o.panel_code.as_str())) {
        let panel_desc = describe_panel(cb, panel);
        if !is_microscopy_panel(panel_desc) {
            continue;
        }
        let ast = distinct(obs.iter().filter(|o| o.panel_code == panel && cb.is_antibiotic(&o.param_code)).map(|o| o.param_code.as_str()));
        if ast.is_empty() {
            continue;
        }
        let mut a = anomaly(
            "observation_wrong_panel",
            Severity::Error,
            format!("Microscopy panel \"{panel_desc}\" contains antibiotic-susceptibility observations."),
            details(vec![("panel_description", Value::from(panel_desc)), ("ast_param_codes", strings(&ast))]),
        );
        a.panel_code = Some(panel.to_string());
        out.push(a);
    }

    for param in distinct(obs.iter().map(|o| o.param_code.as_str())) {
        let panels = distinct(obs.iter().filter(|o| o.param_code == param).map(|o| o.panel_code.as_str()));
        if panels.len() < 2 {
            continue;
        }
        let kinds: Vec<Vec<&str>> = panels.iter().map(|p| extract_kinds(describe_panel(cb, p))).collect();
        let mut pair = None;
        'outer: for i in 0..panels.len() {
            for j in i + 1..panels.len() {
                let (ki, kj) = (&kinds[i], &kinds[j]);
                if ki.is_empty() || kj.is_empty() {
                    continue;
                }
                if !ki.iter().any(|k| kj.contains(k)) {
                    pair = Some([panels[i], panels[j]]);
                    break 'outer;
                }
            }
        }
        let Some(pair) = pair else { continue };
        let mut a = anomaly(
            "cross_panel_duplicate_observation",
            Severity::Warn,
            format!("Observation \"{param}\" reported under multiple panels with different specimen kinds."),
            details(vec![("panels", strings(&panels)), ("first_disjoint_pair", strings(&pair))]),
        );
        a.observation_code = Some(param.to_string());
        out.push(a);
    }
    out
}

/// `detectOrphanPanels` at `detector.ts:349-370`: rule 7.
fn orphan_panels(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    let mut out = Vec::new();
    for panel in &input.ordered_panels {
        if input.doc_panels.contains(&panel.as_str()) || input.observations.iter().any(|o| &o.panel_code == panel) {
            continue;
        }
        let mut a = anomaly(
            "orphan_ordered_panel",
            Severity::Info,
            format!("Panel \"{panel}\" was ordered but has no observations."),
            details(vec![("panel_description", Value::from(describe_panel(cb, panel)))]),
        );
        a.panel_code = Some(panel.clone());
        out.push(a);
    }
    out
}

/// `detectEmptyRecord` at `detector.ts:377-418`: rule 9 or rule 8.
fn empty_record(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    let panels = &input.ordered_panels;
    if !input.observations.is_empty() || panels.is_empty() || panels.iter().all(|p| input.doc_panels.contains(&p.as_str())) {
        return Vec::new();
    }
    let ordered = Value::Array(
        panels.iter().map(|p| serde_json::json!({ "panel_code": p, "panel_description": describe_panel(cb, p) })).collect(),
    );
    if input.rejected {
        let reason = input.rejection_reason.as_deref();
        let shown = reason.map_or(String::new(), |r| format!(" ({r})"));
        return vec![anomaly(
            "record_rejected",
            Severity::Info,
            format!("Record has {} ordered panel(s) and no observations because the sample was rejected{shown} \u{2014} expected for rejected requests.", panels.len()),
            details(vec![("ordered_panels", ordered), ("rejection_reason", Value::from(reason))]),
        )];
    }
    vec![anomaly(
        "record_has_no_observations",
        Severity::Error,
        format!("Record has {} ordered panel(s) but no observations \u{2014} clinically empty.", panels.len()),
        details(vec![("ordered_panels", ordered)]),
    )]
}

/// `detectSupersededIterations` at `detector.ts:519-536`: rule 10.
fn superseded_iterations(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    input
        .superseded
        .iter()
        .map(|s| {
            let plural = if s.observation_count == 1 { "" } else { "s" };
            let mut a = anomaly(
                "panel_iterations_superseded",
                Severity::Info,
                format!(
                    "Panel \"{}\" iteration {} ({} observation{plural}) was superseded by iteration {}.",
                    s.panel_code,
                    js_string(s.panel_index),
                    s.observation_count,
                    js_string(s.superseded_by)
                ),
                details(vec![
                    ("superseded_by_panel_index", js_number(s.superseded_by)),
                    ("observation_count", Value::from(s.observation_count)),
                    ("panel_description", Value::from(describe_panel(cb, &s.panel_code))),
                ]),
            );
            a.panel_code = Some(s.panel_code.clone());
            a.panel_index = Some(s.panel_index);
            a
        })
        .collect()
}

/// `detectResultFormatIssues` at `detector.ts:420-517`: rules 11 to 15, per observation.
fn result_formats(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    let mut out = Vec::new();
    for o in &input.observations {
        if o.value_str.is_empty() {
            continue;
        }
        let param = cb.param_entry(&o.param_code);
        let code = o.param_code.as_str();
        let value = o.value_str.as_str();
        let mut push = |mut a: Anomaly| {
            a.panel_code = Some(o.panel_code.clone());
            a.observation_code = Some(o.param_code.clone());
            out.push(a);
        };

        if contains_control_chars(value) {
            let stray = list_control_chars(value);
            let list = stray.iter().map(|(index, c)| serde_json::json!({ "index": index, "code": format!("0x{c:02x}") })).collect();
            push(anomaly(
                "result_contains_control_chars",
                Severity::Warn,
                format!("Observation \"{code}\" value contains stray control bytes ({} byte(s)).", stray.len()),
                details(vec![("value", Value::from(escape_control_bytes_for_display(value))), ("control_chars", Value::Array(list))]),
            ));
        }

        if is_coded_type_char(o.type_char) && !cb.is_antibiotic(code) && is_invalid_decoded_sentinel(value) {
            push(anomaly(
                "result_format_invalid_decoded",
                Severity::Warn,
                format!("Observation \"{code}\" decoded as \"Invalid\" outside an AST context \u{2014} likely a COMMDICT description typo."),
                details(vec![("value", Value::from(value)), ("raw_value", Value::from(o.raw_value.as_str()))]),
            ));
        }

        if let Some(p) = param {
            if !cb.is_antibiotic(code) && is_microscopy_count_param(&p.description) && !is_valid_microscopy_count(value) {
                push(anomaly(
                    "result_format_microscopy_count",
                    Severity::Warn,
                    format!("Microscopy count \"{}\" has unexpected value \"{value}\".", p.description),
                    details(vec![
                        ("param_description", Value::from(p.description.as_str())),
                        ("value", Value::from(value)),
                        ("param_units", Value::from(p.units.as_str())),
                    ]),
                ));
            }
        }

        let numeric = match &o.value {
            ObsValue::Number(n) => Some(*n),
            ObsValue::Text(t) => parse_number(t),
        };
        if is_numeric_type_char(o.type_char) && is_unrealistic_numeric(numeric) {
            let mut d = details(vec![
                ("value", Value::from(value)),
                ("numeric_value", match &o.value {
                    ObsValue::Number(n) => js_number(*n),
                    ObsValue::Text(_) => Value::Null,
                }),
            ]);
            // `param?.description` is undefined, so absent from the JSON, when there is no entry.
            if let Some(p) = param {
                d.insert("param_description".into(), Value::from(p.description.as_str()));
                d.insert("param_units".into(), Value::from(p.units.as_str()));
            }
            push(anomaly(
                "result_unrealistic_numeric",
                Severity::Warn,
                format!("Numeric observation \"{code}\" has value {value} outside plausible range \u{2014} likely uninitialised-float garbage from a misdecoded DISA blob slot."),
                d,
            ));
            continue;
        }

        if let Some(p) = param {
            if !p.units.is_empty() && is_numeric_type_char(o.type_char) && has_inline_units(value) {
                push(anomaly(
                    "result_format_units_inline",
                    Severity::Info,
                    format!("Numeric observation \"{code}\" has units typed inline; PARMDICT already supplies \"{}\".", p.units),
                    details(vec![("value", Value::from(value)), ("dictionary_units", Value::from(p.units.as_str()))]),
                ));
            }
        }
    }
    out
}

const ONE_DAY_MS: i64 = 86_400_000;

/// `detectPatientAnomalies` at `detector.ts:210-272`: rules 16, 17 and 18.
fn patient(input: &Inputs) -> Vec<Anomaly> {
    let mut out = Vec::new();
    let dob = input.dob_raw.as_deref();
    if let Some(dob_ms) = parse_disa_date(dob) {
        let shown = dob.unwrap_or_default();
        if dob_ms.saturating_sub(input.now_ms) > ONE_DAY_MS {
            out.push(anomaly(
                "dob_future_dated",
                Severity::Error,
                format!("Patient DOB \"{shown}\" is in the future."),
                details(vec![("dob_raw", Value::from(dob))]),
            ));
        }
        let events = [&input.taken_at_raw, &input.collected_at_raw, &input.received_at_raw];
        if let Some(earliest) = events.iter().filter_map(|e| parse_disa_date(e.as_deref())).min() {
            if dob_ms.saturating_sub(earliest) > ONE_DAY_MS {
                out.push(anomaly(
                    "dob_after_specimen_date",
                    Severity::Error,
                    format!("Patient DOB \"{shown}\" is after the earliest specimen-event date."),
                    details(vec![
                        ("dob_raw", Value::from(dob)),
                        ("taken_at_raw", Value::from(input.taken_at_raw.as_deref())),
                        ("collected_at_raw", Value::from(input.collected_at_raw.as_deref())),
                        ("received_at_raw", Value::from(input.received_at_raw.as_deref())),
                    ]),
                ));
            }
        }
    }
    if let Some(sex) = input.sex.as_deref() {
        let trimmed = js_trim(sex);
        // Sex codes from `detector.ts:260`.
        if !trimmed.is_empty() && !["M", "F", "U", "I"].contains(&trimmed.to_uppercase().as_str()) {
            out.push(anomaly(
                "sex_code_invalid",
                Severity::Warn,
                format!("Sex code \"{sex}\" is not \"M\" / \"F\" / \"U\" / \"I\" / blank."),
                details(vec![("sex_raw", Value::from(sex))]),
            ));
        }
    }
    out
}

/// `detectAnomalies` at `detector.ts:538-548`.
fn detect(input: &Inputs, cb: &Codebook) -> Vec<Anomaly> {
    let mut out = panel_specimen_mismatch(input, cb);
    out.extend(observation_wrong_panel(input, cb));
    out.extend(orphan_panels(input, cb));
    out.extend(empty_record(input, cb));
    out.extend(superseded_iterations(input, cb));
    out.extend(result_formats(input, cb));
    out.extend(patient(input));
    out
}

// ---- dates ----

/// Days from 1970-01-01 to a civil date. `m` is 1 to 12.
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// `MakeDate(MakeDay(y, m0, d), MakeTime(h, mi, s, ms))`: every field may roll over.
fn make_date(y: i64, m0: i64, d: i64, h: i64, mi: i64, s: i64, ms: i64) -> i64 {
    let days = days_from_civil(y + m0.div_euclid(12), m0.rem_euclid(12) + 1, 1) + d - 1;
    days * ONE_DAY_MS + h * 3_600_000 + mi * 60_000 + s * 1000 + ms
}

/// Fixed-width ASCII digits at `at`.
fn digits(b: &[u8], at: usize, n: usize) -> Option<i64> {
    let part = b.get(at..at.checked_add(n)?)?;
    if !part.iter().all(u8::is_ascii_digit) {
        return None;
    }
    part.iter().try_fold(0i64, |v, c| v.checked_mul(10)?.checked_add((c - b'0') as i64))
}

/// `^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$`, read through `Date.UTC`,
/// which also turns years 0 to 99 into 1900 to 1999.
fn disa_date(t: &str) -> Option<i64> {
    let b = t.as_bytes();
    let (mm, dd, yyyy) = (digits(b, 0, 2)?, digits(b, 3, 2)?, digits(b, 6, 4)?);
    if b.get(2) != Some(&b'/') || b.get(5) != Some(&b'/') {
        return None;
    }
    let (mut h, mut mi, mut s) = (0, 0, 0);
    if b.len() > 10 {
        let rest = &t[10..];
        let time = rest.trim_start_matches(|c: char| js_trim(c.encode_utf8(&mut [0u8; 4])).is_empty());
        if time.len() == rest.len() {
            return None;
        }
        let tb = time.as_bytes();
        if !(tb.len() == 5 || tb.len() == 8) || tb[2] != b':' || (tb.len() == 8 && tb[5] != b':') {
            return None;
        }
        h = digits(tb, 0, 2)?;
        mi = digits(tb, 3, 2)?;
        if tb.len() == 8 {
            s = digits(tb, 6, 2)?;
        }
    }
    let year = if (0..=99).contains(&yyyy) { 1900 + yyyy } else { yyyy };
    Some(make_date(year, mm - 1, dd, h, mi, s, 0))
}

/// The part of `Date.parse` the decoded request can reach: `YYYY-MM-DD`, optionally followed by
/// `T`, `t` or a space and `HH:MM`, `:SS`, a fraction and `Z`, read as UTC; and the
/// `Date.prototype.toString` text of a UTC date. V8 rolls a day up to 31 over the month's end.
/// Anything else is not a date here, though V8's fallback parser reads more.
fn date_parse(t: &str) -> Option<i64> {
    let b = t.as_bytes();
    if b.len() >= 10 && b[4] == b'-' && b[7] == b'-' {
        let (y, m, d) = (digits(b, 0, 4)?, digits(b, 5, 2)?, digits(b, 8, 2)?);
        if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
            return None;
        }
        if b.len() == 10 {
            return Some(make_date(y, m - 1, d, 0, 0, 0, 0));
        }
        if !matches!(b[10], b'T' | b't' | b' ') {
            return None;
        }
        let mut rest = &b[11..];
        if let Some(r) = rest.strip_suffix(b"Z").or_else(|| rest.strip_suffix(b"z")) {
            rest = r;
        }
        let (h, mi) = (digits(rest, 0, 2)?, digits(rest, 3, 2)?);
        if rest.get(2) != Some(&b':') {
            return None;
        }
        let (mut s, mut ms) = (0, 0);
        let mut i = 5;
        if rest.len() > 5 {
            if rest[5] != b':' {
                return None;
            }
            s = digits(rest, 6, 2)?;
            i = 8;
            if rest.len() > 8 {
                let frac = &rest[9..];
                if rest[8] != b'.' || frac.is_empty() || !frac.iter().all(u8::is_ascii_digit) {
                    return None;
                }
                ms = frac.iter().take(3).enumerate().map(|(k, c)| (c - b'0') as i64 * [100, 10, 1][k]).sum();
                i = rest.len();
            }
        }
        if i != rest.len() || mi > 59 || s > 59 || h > 24 || (h == 24 && (mi, s, ms) != (0, 0, 0)) {
            return None;
        }
        return Some(make_date(y, m - 1, d, h, mi, s, ms));
    }
    date_string_parse(t)
}

const WEEKDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE_STRING_ZONE: &str = " GMT+0000 (Coordinated Universal Time)";

/// The text `date_string` writes, read back: `Www Mmm DD YYYY HH:MM:SS GMT+0000 (...)`.
fn date_string_parse(t: &str) -> Option<i64> {
    let body = t.strip_suffix(DATE_STRING_ZONE)?;
    let mut parts = body.split(' ');
    let (wd, mon, day, year, time) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() || !WEEKDAYS.contains(&wd) || day.len() != 2 || time.len() != 8 {
        return None;
    }
    let m0 = MONTHS.iter().position(|m| *m == mon)? as i64;
    let d = digits(day.as_bytes(), 0, 2)?;
    let (neg, y) = match year.strip_prefix('-') {
        Some(y) => (true, y),
        None => (false, year),
    };
    // JavaScript dates reach year 275760, six digits.
    if !(4..=6).contains(&y.len()) {
        return None;
    }
    let y = digits(y.as_bytes(), 0, y.len())?;
    let tb = time.as_bytes();
    if tb[2] != b':' || tb[5] != b':' {
        return None;
    }
    let (h, mi, s) = (digits(tb, 0, 2)?, digits(tb, 3, 2)?, digits(tb, 6, 2)?);
    Some(make_date(if neg { -y } else { y }, m0, d, h, mi, s, 0))
}

/// `String(date)` for a UTC date: `Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)`.
fn date_string(ms: i64) -> String {
    let days = ms.div_euclid(ONE_DAY_MS);
    let secs = ms.rem_euclid(ONE_DAY_MS) / 1000;
    // Civil from days, the inverse of `days_from_civil`.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let weekday = WEEKDAYS[(days + 4).rem_euclid(7) as usize];
    let year = if y < 0 { format!("-{:04}", -y) } else { format!("{y:04}") };
    format!(
        "{weekday} {} {d:02} {year} {:02}:{:02}:{:02}{DATE_STRING_ZONE}",
        MONTHS[(m - 1) as usize],
        secs / 3600,
        (secs / 60) % 60,
        secs % 60
    )
}

/// `parseDisaDate` at `detector.ts:187-206`.
fn parse_disa_date(raw: Option<&str>) -> Option<i64> {
    let t = js_trim(raw?);
    if t.is_empty() {
        return None;
    }
    if t.len() >= 10 && t.as_bytes()[2] == b'/' {
        if let Some(ms) = disa_date(t) {
            return Some(ms);
        }
    }
    date_parse(t)
}

/// The text the toolchain audits for `DobAge`. A birth row's date is a JavaScript `Date` there,
/// which the decoded request writes as `YYYY-MM-DDTHH:MM:SS.sssZ`. `nullIfEmpty` turns it into
/// `String(date)`, which drops the milliseconds. A registration value is text and stays as it is.
fn dob_text(raw: &str) -> String {
    let b = raw.as_bytes();
    let date_shaped = b.len() == 24 && b[23] == b'Z' && b[10] == b'T' && b[19] == b'.';
    match date_shaped.then(|| date_parse(raw)).flatten() {
        Some(ms) => date_string(ms),
        None => raw.to_string(),
    }
}

/// `nullIfEmpty` at `detector.ts:550-557`.
fn null_if_empty(v: Option<&str>) -> Option<String> {
    let t = js_trim(v?);
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

/// `collectOrderedPanels` at `export/panels.ts:8-19`: trimmed, blanks and repeats dropped, in order.
fn ordered_panels(req: &Request) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in &req.test_orders {
        let code = js_trim(t);
        if !code.is_empty() && !out.iter().any(|c| c == code) {
            out.push(code.to_string());
        }
    }
    out
}

/// `auditFromSpecimen` at `detector.ts:559-603`. `doc_panels` are the site's documentation panels.
/// `now_ms` is the clock, in milliseconds since 1970.
pub fn audit(req: &Request, prefix: &str, cb: &Codebook, doc_panels: &[&str], now_ms: i64) -> AuditReport {
    let (observations, superseded) = supersede(flatten(req, false));
    let rejection = rejection(req);
    let lab_number = null_if_empty(Some(&req.lab_number)).unwrap_or_default();
    let input = Inputs {
        specimen_code: null_if_empty(req.specimen.as_deref()),
        ordered_panels: ordered_panels(req),
        observations,
        superseded,
        dob_raw: null_if_empty(req.dob_age.as_deref().map(dob_text).as_deref()),
        taken_at_raw: null_if_empty(req.taken.as_deref()),
        collected_at_raw: null_if_empty(req.collected.as_deref()),
        received_at_raw: null_if_empty(req.received_in_lab.as_deref()),
        sex: null_if_empty(req.sex.as_deref()),
        rejected: rejection.rejected,
        rejection_reason: rejection.reason,
        doc_panels,
        now_ms,
    };
    let anomalies = detect(&input, cb);
    AuditReport {
        request_id: format!("{prefix}{lab_number}"),
        lab_number,
        scanned_panels: input.ordered_panels.len(),
        scanned_observations: input.observations.len(),
        max_severity: max_severity(&anomalies),
        anomalies,
    }
}

/// `maxSeverity` at `types.ts:50-58`: the worst severity, or none when there is no anomaly.
fn max_severity(anomalies: &[Anomaly]) -> Option<Severity> {
    anomalies.iter().map(|a| a.severity).max()
}

impl Anomaly {
    /// `JSON.stringify` of the toolchain's `Anomaly`. An unset optional field is absent.
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("class".into(), Value::from(self.class));
        m.insert("severity".into(), Value::from(self.severity.as_str()));
        m.insert("message".into(), Value::from(self.message.as_str()));
        if let Some(p) = &self.panel_code {
            m.insert("panel_code".into(), Value::from(p.as_str()));
        }
        if let Some(i) = self.panel_index {
            m.insert("panel_index".into(), js_number(i));
        }
        if let Some(o) = &self.observation_code {
            m.insert("observation_code".into(), Value::from(o.as_str()));
        }
        m.insert("details".into(), Value::Object(self.details.clone()));
        Value::Object(m)
    }
}

impl AuditReport {
    /// `JSON.stringify` of the toolchain's `AuditReport`. `elapsed_ms` is always 0: no clock is read.
    pub fn to_json(&self) -> Value {
        serde_json::json!({
            "lab_number": self.lab_number,
            "request_id": self.request_id,
            "source": "disa",
            "scanned_panels": self.scanned_panels,
            "scanned_observations": self.scanned_observations,
            "anomalies": self.anomalies.iter().map(Anomaly::to_json).collect::<Vec<_>>(),
            "max_severity": self.max_severity.map(Severity::as_str),
            "elapsed_ms": 0,
        })
    }

    /// Held back when the worst finding is an error, the toolchain's default threshold
    /// (`export-batch.ts:568-609`).
    pub fn held(&self) -> bool {
        self.max_severity == Some(Severity::Error)
    }

    /// `hasCorroboratedSpecimenMismatch` at `v2-transform.ts:751-756`.
    pub fn specimen_mismatch_with_results(&self) -> bool {
        self.anomalies.iter().any(|a| a.class == "panel_specimen_mismatch" && a.severity == Severity::Warn)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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

    /// A PARMDICT row: code at 4, description at 12, context at 121, units at 126.
    fn parm(code: &str, description: &str, context: u8, units: &str) -> Value {
        let mut b = vec![0u8; 300];
        let mut put = |at: usize, bytes: &[u8]| b[at..at + bytes.len()].copy_from_slice(bytes);
        put(4, code.as_bytes());
        put(12, description.as_bytes());
        put(121, &[context]);
        put(126, units.as_bytes());
        json!({ "CODE": code, "DESCRIPTION": description, "PARMDICT_STATUS": b64(&b) })
    }

    fn book() -> Codebook {
        let panel = |c: &str, d: &str| json!({ "CODE": c, "DESCRIPTION": d, "ABBREV": "", "SECTION": "" });
        let spec = |c: &str, d: &str| json!({ "CONTEXT": 97, "CODE": c, "DESCRIPTION": d });
        let v = json!({
            "panels": [
                panel("PNO", "Chemistry"), panel("PBL", "Blood culture"), panel("PUR", "Urine culture"),
                panel("PMI", "Microscopy"), panel("DOC", "Art form"), panel("PSW", "Wound swab"),
                panel("PPU", "Pus culture"),
            ],
            "comments": [
                spec("SBL", "Blood sample"), spec("SUR", "Urine sample"), spec("SVG", "Container"),
                spec("SSP", "Pus swab"),
            ],
            "parameters": [
                parm("N01", "Count", 1, "g/L"), parm("T01", "Text", 1, ""), parm("AB1", "Ampicillin", 79, "mm"),
                parm("TB1", "Isoniazid", 60, ""), parm("WBC", "Leucocytes", 1, "/hpf"), parm("C01", "Coded", 52, ""),
            ],
        });
        Codebook::from_rows(&v, None).unwrap()
    }

    // ---- inputs ----

    fn obs(panel: &str, param: &str, value: ObsValue, type_char: char) -> Obs {
        let value_str = match &value {
            ObsValue::Text(s) => crate::text::js_trim(s).to_string(),
            ObsValue::Number(n) => crate::observations::stringify_num(*n),
        };
        Obs {
            panel_code: panel.into(),
            panel_index: 1.0,
            datestamp: None,
            order_index: 0,
            param_code: param.into(),
            param_desc: None,
            raw_value: value_str.clone(),
            value,
            value_str,
            type_char,
            resulted: true,
        }
    }

    fn number(panel: &str, param: &str, n: f64) -> Obs {
        obs(panel, param, ObsValue::Number(n), '\u{1}')
    }

    fn text(panel: &str, param: &str, s: &str) -> Obs {
        obs(panel, param, ObsValue::Text(s.into()), '\u{6}')
    }

    const NO_DOCS: &[&str] = &[];
    /// 2026-01-01T00:00:00.000Z, the fixtures' pinned clock.
    const NOW: i64 = 1_767_225_600_000;

    /// A request with a blood specimen and one result on a panel that implies no specimen kind.
    /// No rule fires on it.
    fn clean() -> Inputs<'static> {
        Inputs {
            specimen_code: Some("SBL".into()),
            ordered_panels: vec!["PNO".into()],
            observations: vec![number("PNO", "N01", 5.0)],
            superseded: Vec::new(),
            dob_raw: None,
            taken_at_raw: None,
            collected_at_raw: None,
            received_at_raw: None,
            sex: None,
            rejected: false,
            rejection_reason: None,
            doc_panels: NO_DOCS,
            now_ms: NOW,
        }
    }

    fn run(input: &Inputs) -> Vec<Anomaly> {
        detect(input, &book())
    }

    fn classes(a: &[Anomaly]) -> Vec<&'static str> {
        a.iter().map(|x| x.class).collect()
    }

    fn keys(a: &Anomaly) -> Vec<&str> {
        let mut k: Vec<&str> = a.details.keys().map(String::as_str).collect();
        k.sort();
        k
    }

    /// Exactly one anomaly, of this class and severity, with these of panel_code, panel_index and
    /// observation_code set, and these detail keys.
    fn only(input: &Inputs, class: &str, severity: Severity, set: [bool; 3], detail_keys: &[&str]) -> Anomaly {
        let got = run(input);
        assert_eq!(classes(&got), vec![class], "{got:#?}");
        let a = got.into_iter().next().unwrap();
        assert_eq!(a.severity, severity);
        assert_eq!([a.panel_code.is_some(), a.panel_index.is_some(), a.observation_code.is_some()], set, "{a:#?}");
        let mut want = detail_keys.to_vec();
        want.sort();
        assert_eq!(keys(&a), want);
        a
    }

    const NONE: [bool; 3] = [false, false, false];
    const PANEL: [bool; 3] = [true, false, false];
    const PANEL_AND_INDEX: [bool; 3] = [true, true, false];
    const OBSERVATION: [bool; 3] = [false, false, true];
    const PANEL_AND_OBSERVATION: [bool; 3] = [true, false, true];

    // ---- one test per rule ----

    #[test]
    fn rule_1_specimen_missing() {
        let mut i = clean();
        i.specimen_code = None;
        let a = only(&i, "specimen_missing", Severity::Error, PANEL, &["ordered_panels", "first_panel_description", "specimen_code"]);
        assert_eq!(a.panel_code.as_deref(), Some("PNO"));
        assert_eq!(a.details["specimen_code"], Value::Null);
        assert_eq!(a.details["ordered_panels"], json!(["PNO"]));
        assert_eq!(a.details["first_panel_description"], json!("Chemistry"));
        assert_eq!(a.message, "Lab has 1 ordered test panel(s) but no specimen recorded. Quarantined: v2 storage rejects this, but OpenLDR CE would silently accept it \u{2014} its Specimen schema requires only resourceType. On the CE path this gate is the only thing catching it. Fix the source data before re-attempting.");
        // A specimen code with no dictionary entry is missing too, and keeps its code.
        i.specimen_code = Some("ZZZ".into());
        let a = only(&i, "specimen_missing", Severity::Error, PANEL, &["ordered_panels", "first_panel_description", "specimen_code"]);
        assert_eq!(a.details["specimen_code"], json!("ZZZ"));
    }

    #[test]
    fn rule_2_panel_specimen_mismatch() {
        let mut i = clean();
        i.ordered_panels = vec!["PUR".into()];
        i.observations = vec![number("PUR", "N01", 5.0)];
        let a = only(&i, "panel_specimen_mismatch", Severity::Warn, PANEL, &[
            "panel_description", "panel_kinds", "specimen_code", "specimen_description", "specimen_kinds", "corroborated", "observation_count",
        ]);
        assert_eq!(a.details["panel_kinds"], json!(["urine"]));
        assert_eq!(a.details["specimen_kinds"], json!(["blood"]));
    }

    #[test]
    fn rule_3_specimen_description_vague() {
        let mut i = clean();
        i.specimen_code = Some("SVG".into());
        i.ordered_panels = vec!["PBL".into()];
        i.observations = vec![number("PBL", "N01", 5.0)];
        let a = only(&i, "specimen_description_vague", Severity::Info, PANEL, &["panel_description", "panel_kinds", "specimen_code", "specimen_description"]);
        assert_eq!(a.message, "Panel \"Blood culture\" implies a specimen kind but specimen description \"Container\" is too vague to confirm.");
    }

    #[test]
    fn rule_4_routed_as_form() {
        let mut i = clean();
        i.ordered_panels = vec!["PNO".into(), "DOC".into()];
        i.doc_panels = &["DOC"];
        let a = only(&i, "routed_as_form", Severity::Info, PANEL, &["documentation_panels"]);
        assert_eq!(a.panel_code.as_deref(), Some("DOC"));
        assert_eq!(a.message, "1 documentation panel(s) routed to the forms feed (no specimen required).");
    }

    #[test]
    fn rule_5_observation_wrong_panel() {
        let mut i = clean();
        i.ordered_panels = vec!["PMI".into()];
        let s = |p: &str| obs("PMI", p, ObsValue::Text("S".into()), '\0');
        i.observations = vec![s("AB1"), s("TB1"), s("AB1")];
        let a = only(&i, "observation_wrong_panel", Severity::Error, PANEL, &["panel_description", "ast_param_codes"]);
        assert_eq!(a.details["ast_param_codes"], json!(["AB1", "TB1"]));
        assert_eq!(a.message, "Microscopy panel \"Microscopy\" contains antibiotic-susceptibility observations.");
    }

    #[test]
    fn rule_6_cross_panel_duplicate_observation() {
        let mut i = clean();
        i.specimen_code = Some("SSP".into());
        i.ordered_panels = vec!["PSW".into(), "PPU".into()];
        i.observations = vec![number("PSW", "N01", 5.0), number("PPU", "N01", 6.0)];
        let a = only(&i, "cross_panel_duplicate_observation", Severity::Warn, OBSERVATION, &["panels", "first_disjoint_pair"]);
        assert_eq!(a.observation_code.as_deref(), Some("N01"));
        assert_eq!(a.details["panels"], json!(["PSW", "PPU"]));
        assert_eq!(a.details["first_disjoint_pair"], json!(["PSW", "PPU"]));
    }

    #[test]
    fn rule_7_orphan_ordered_panel() {
        let mut i = clean();
        i.ordered_panels = vec!["PNO".into(), "PBL".into()];
        let a = only(&i, "orphan_ordered_panel", Severity::Info, PANEL, &["panel_description"]);
        assert_eq!(a.message, "Panel \"PBL\" was ordered but has no observations.");
    }

    #[test]
    fn rule_8_record_has_no_observations_comes_with_an_orphan_for_each_panel() {
        let mut i = clean();
        i.observations.clear();
        let got = run(&i);
        assert_eq!(classes(&got), vec!["orphan_ordered_panel", "record_has_no_observations"]);
        let a = &got[1];
        assert_eq!(a.severity, Severity::Error);
        assert_eq!([a.panel_code.is_some(), a.panel_index.is_some(), a.observation_code.is_some()], NONE);
        assert_eq!(keys(a), vec!["ordered_panels"]);
        assert_eq!(a.details["ordered_panels"], json!([{ "panel_code": "PNO", "panel_description": "Chemistry" }]));
        assert_eq!(a.message, "Record has 1 ordered panel(s) but no observations \u{2014} clinically empty.");
        // Only documentation panels: a form, not an empty record.
        i.ordered_panels = vec!["DOC".into()];
        i.doc_panels = &["DOC"];
        assert_eq!(classes(&run(&i)), vec!["routed_as_form"]);
    }

    #[test]
    fn rule_9_record_rejected() {
        let mut i = clean();
        i.observations.clear();
        i.rejected = true;
        let got = run(&i);
        assert_eq!(classes(&got), vec!["orphan_ordered_panel", "record_rejected"]);
        let a = &got[1];
        assert_eq!(a.severity, Severity::Info);
        assert_eq!(keys(a), vec!["ordered_panels", "rejection_reason"]);
        assert_eq!(a.details["rejection_reason"], Value::Null);
        assert_eq!(a.message, "Record has 1 ordered panel(s) and no observations because the sample was rejected \u{2014} expected for rejected requests.");
        i.rejection_reason = Some("Leaked".into());
        let a = run(&i).remove(1);
        assert_eq!(a.message, "Record has 1 ordered panel(s) and no observations because the sample was rejected (Leaked) \u{2014} expected for rejected requests.");
    }

    #[test]
    fn rule_10_panel_iterations_superseded() {
        let mut i = clean();
        i.superseded = vec![Superseded { panel_code: "PNO".into(), panel_index: 1.0, superseded_by: 2.0, observation_count: 2 }];
        let a = only(&i, "panel_iterations_superseded", Severity::Info, PANEL_AND_INDEX, &["superseded_by_panel_index", "observation_count", "panel_description"]);
        assert_eq!(a.panel_index, Some(1.0));
        assert_eq!(a.message, "Panel \"PNO\" iteration 1 (2 observations) was superseded by iteration 2.");
    }

    #[test]
    fn rule_11_result_contains_control_chars() {
        let mut i = clean();
        i.observations = vec![text("PNO", "T01", "Z\u{1}Z")];
        let a = only(&i, "result_contains_control_chars", Severity::Warn, PANEL_AND_OBSERVATION, &["value", "control_chars"]);
        assert_eq!(a.details["value"], json!("Z\\x01Z"));
        assert_eq!(a.details["control_chars"], json!([{ "index": 1, "code": "0x01" }]));
        assert_eq!(a.message, "Observation \"T01\" value contains stray control bytes (1 byte(s)).");
    }

    #[test]
    fn rule_12_result_format_invalid_decoded() {
        let mut i = clean();
        i.observations = vec![obs("PNO", "C01", ObsValue::Text("Invalid".into()), '\0')];
        let a = only(&i, "result_format_invalid_decoded", Severity::Warn, PANEL_AND_OBSERVATION, &["value", "raw_value"]);
        assert_eq!(a.message, "Observation \"C01\" decoded as \"Invalid\" outside an AST context \u{2014} likely a COMMDICT description typo.");
        // Not for an antibiotic.
        i.observations = vec![obs("PNO", "AB1", ObsValue::Text("Invalid".into()), '\0')];
        assert!(run(&i).is_empty());
    }

    #[test]
    fn rule_13_result_format_microscopy_count() {
        let mut i = clean();
        i.observations = vec![text("PNO", "WBC", "lots")];
        let a = only(&i, "result_format_microscopy_count", Severity::Warn, PANEL_AND_OBSERVATION, &["param_description", "value", "param_units"]);
        assert_eq!(a.details["param_units"], json!("/hpf"));
        assert_eq!(a.message, "Microscopy count \"Leucocytes\" has unexpected value \"lots\".");
        i.observations = vec![text("PNO", "WBC", "5-10 /hpf")];
        assert!(run(&i).is_empty());
    }

    #[test]
    fn rule_14_result_unrealistic_numeric() {
        let mut i = clean();
        i.observations = vec![number("PNO", "N01", 1e13)];
        let a = only(&i, "result_unrealistic_numeric", Severity::Warn, PANEL_AND_OBSERVATION, &["value", "numeric_value", "param_description", "param_units"]);
        assert_eq!(a.details["numeric_value"], json!(10_000_000_000_000i64));
        assert_eq!(a.message, "Numeric observation \"N01\" has value 10000000000000 outside plausible range \u{2014} likely uninitialised-float garbage from a misdecoded DISA blob slot.");
        // A text value gives a null number. A parameter with no entry leaves its two keys out.
        i.observations = vec![obs("PNO", "ZZZ", ObsValue::Text("1e13".into()), '\u{2}')];
        let a = only(&i, "result_unrealistic_numeric", Severity::Warn, PANEL_AND_OBSERVATION, &["value", "numeric_value"]);
        assert_eq!(a.details["numeric_value"], Value::Null);
    }

    #[test]
    fn rule_15_result_format_units_inline() {
        // No real row can fire this rule (task 3 report): a numeric slot's value is always a number.
        let mut i = clean();
        i.observations = vec![obs("PNO", "N01", ObsValue::Text("5 g/L".into()), '\u{1}')];
        let a = only(&i, "result_format_units_inline", Severity::Info, PANEL_AND_OBSERVATION, &["value", "dictionary_units"]);
        assert_eq!(a.details["dictionary_units"], json!("g/L"));
        assert_eq!(a.message, "Numeric observation \"N01\" has units typed inline; PARMDICT already supplies \"g/L\".");
        // Not when the dictionary has no units.
        i.observations = vec![obs("PNO", "T01", ObsValue::Text("5 g/L".into()), '\u{1}')];
        assert!(run(&i).is_empty());
    }

    #[test]
    fn rule_16_dob_future_dated() {
        let mut i = clean();
        i.dob_raw = Some("01/03/2026".into());
        let a = only(&i, "dob_future_dated", Severity::Error, NONE, &["dob_raw"]);
        assert_eq!(a.message, "Patient DOB \"01/03/2026\" is in the future.");
    }

    #[test]
    fn rule_17_dob_after_specimen_date() {
        let mut i = clean();
        i.dob_raw = Some("06/01/2020".into());
        i.collected_at_raw = Some("03/04/2019 07:05".into());
        i.received_at_raw = Some("not a date".into());
        let a = only(&i, "dob_after_specimen_date", Severity::Error, NONE, &["dob_raw", "taken_at_raw", "collected_at_raw", "received_at_raw"]);
        assert_eq!(a.details["taken_at_raw"], Value::Null);
        assert_eq!(a.details["received_at_raw"], json!("not a date"));
        assert_eq!(a.message, "Patient DOB \"06/01/2020\" is after the earliest specimen-event date.");
        // The earliest event counts.
        i.taken_at_raw = Some("2021-01-01".into());
        assert_eq!(classes(&run(&i)), vec!["dob_after_specimen_date"]);
        i.collected_at_raw = None;
        assert!(run(&i).is_empty());
    }

    #[test]
    fn rule_18_sex_code_invalid() {
        let mut i = clean();
        i.sex = Some("X".into());
        let a = only(&i, "sex_code_invalid", Severity::Warn, NONE, &["sex_raw"]);
        assert_eq!(a.message, "Sex code \"X\" is not \"M\" / \"F\" / \"U\" / \"I\" / blank.");
        for ok in ["m", "F", "u", "I"] {
            i.sex = Some(ok.into());
            assert!(run(&i).is_empty(), "{ok}");
        }
    }

    // ---- the named tests ----

    #[test]
    fn rules_run_in_the_toolchains_order() {
        let mut i = clean();
        i.specimen_code = None;
        i.ordered_panels = vec!["PMI".into(), "PNO".into()];
        i.observations = vec![obs("PMI", "AB1", ObsValue::Text("S".into()), '\0'), text("PMI", "T01", "a\u{1f}")];
        i.superseded = vec![Superseded { panel_code: "PMI".into(), panel_index: 1.0, superseded_by: 3.0, observation_count: 1 }];
        i.sex = Some("Q".into());
        assert_eq!(
            classes(&run(&i)),
            vec![
                "specimen_missing",
                "observation_wrong_panel",
                "orphan_ordered_panel",
                "panel_iterations_superseded",
                "result_contains_control_chars",
                "sex_code_invalid",
            ]
        );
    }

    #[test]
    fn a_mismatch_with_results_is_a_warning_and_without_is_an_error() {
        let mut i = clean();
        i.ordered_panels = vec!["PUR".into(), "PNO".into()];
        i.observations = vec![number("PUR", "N01", 5.0), number("PUR", "N01", 6.0)];
        let got = run(&i);
        let a = got.iter().find(|a| a.class == "panel_specimen_mismatch").unwrap();
        assert_eq!(a.severity, Severity::Warn);
        assert_eq!(a.details["corroborated"], json!(true));
        assert_eq!(a.details["observation_count"], json!(2));
        assert_eq!(a.message, "Panel \"Urine culture\" implies urine but the recorded specimen \"Blood sample\" is blood; the panel has 2 resulted observation(s), so the test was performed \u{2014} likely DISA's single-specimen-per-request limitation. Migrating with the recorded specimen.");
        assert!(report_of(got).specimen_mismatch_with_results());

        i.observations = vec![number("PNO", "N01", 5.0)];
        let got = run(&i);
        let a = got.iter().find(|a| a.class == "panel_specimen_mismatch").unwrap();
        assert_eq!(a.severity, Severity::Error);
        assert_eq!(a.details["corroborated"], json!(false));
        assert_eq!(a.details["observation_count"], json!(0));
        assert_eq!(a.message, "Panel \"Urine culture\" implies urine, but specimen \"Blood sample\" is blood.");
        let r = report_of(got);
        assert!(!r.specimen_mismatch_with_results());
        assert!(r.held());
    }

    #[test]
    fn an_unrealistic_number_is_not_also_reported_for_inline_units() {
        // Hex text is a number to JavaScript's Number(), and its "x" reads as an inline unit.
        let mut i = clean();
        i.observations = vec![obs("PNO", "N01", ObsValue::Text("0x1000000000000".into()), '\u{1}')];
        let got = run(&i);
        assert_eq!(classes(&got), vec!["result_unrealistic_numeric"]);
        assert!(crate::audit_vocab::has_inline_units("0x1000000000000"));
    }

    #[test]
    fn a_birth_date_one_day_after_now_is_not_future_and_two_days_is() {
        let mut i = clean();
        i.dob_raw = Some("01/02/2026".into());
        assert!(run(&i).is_empty());
        i.dob_raw = Some("01/02/2026 00:00:01".into());
        assert_eq!(classes(&run(&i)), vec!["dob_future_dated"]);
        i.dob_raw = Some("01/03/2026".into());
        assert_eq!(classes(&run(&i)), vec!["dob_future_dated"]);
        i.now_ms = NOW + 86_400_000;
        assert!(run(&i).is_empty());
    }

    fn report_of(anomalies: Vec<Anomaly>) -> AuditReport {
        AuditReport {
            lab_number: "L1".into(),
            request_id: "PL1".into(),
            scanned_panels: 1,
            scanned_observations: 1,
            max_severity: max_severity(&anomalies),
            anomalies,
        }
    }

    #[test]
    fn held_only_when_the_worst_finding_is_an_error() {
        let mut i = clean();
        i.sex = Some("X".into());
        let warn = report_of(run(&i));
        assert_eq!(warn.max_severity, Some(Severity::Warn));
        assert!(!warn.held());
        i.dob_raw = Some("01/03/2026".into());
        let error = report_of(run(&i));
        assert_eq!(error.max_severity, Some(Severity::Error));
        assert!(error.held());
        i = clean();
        i.ordered_panels.push("PBL".into());
        let info = report_of(run(&i));
        assert_eq!(info.max_severity, Some(Severity::Info));
        assert!(!info.held());
    }

    #[test]
    fn a_request_with_no_findings_has_no_max_severity() {
        let r = report_of(run(&clean()));
        assert!(r.anomalies.is_empty());
        assert_eq!(r.max_severity, None);
        assert!(!r.held());
        let j = r.to_json();
        assert_eq!(j["max_severity"], Value::Null);
        assert_eq!(j["anomalies"], json!([]));
        assert_eq!(j["source"], json!("disa"));
        assert_eq!(j["elapsed_ms"], json!(0));
        assert_eq!(j["request_id"], json!("PL1"));
    }

    // ---- the report as JSON ----

    #[test]
    fn unset_fields_are_absent_and_set_ones_present() {
        let mut i = clean();
        i.sex = Some("X".into());
        i.superseded = vec![Superseded { panel_code: "PNO".into(), panel_index: 1.0, superseded_by: 2.0, observation_count: 1 }];
        let j = report_of(run(&i)).to_json();
        let sup = j["anomalies"][0].as_object().unwrap();
        let mut k: Vec<&str> = sup.keys().map(String::as_str).collect();
        k.sort();
        assert_eq!(k, vec!["class", "details", "message", "panel_code", "panel_index", "severity"]);
        assert_eq!(sup["panel_index"], json!(1));
        let sex = j["anomalies"][1].as_object().unwrap();
        let mut k: Vec<&str> = sex.keys().map(String::as_str).collect();
        k.sort();
        assert_eq!(k, vec!["class", "details", "message", "severity"]);
        assert_eq!(sex["severity"], json!("warn"));
        assert_eq!(j["max_severity"], json!("warn"));
    }

    // ---- dates ----

    #[test]
    fn disa_dates_read_as_utc_with_javascripts_rollover_and_two_digit_years() {
        assert_eq!(parse_disa_date(Some("01/01/2026")), Some(NOW));
        assert_eq!(parse_disa_date(Some(" 03/04/2019 07:00 ")), Some(1_551_682_800_000));
        assert_eq!(parse_disa_date(Some("03/04/2019 07:00:05")), Some(1_551_682_805_000));
        assert_eq!(parse_disa_date(Some("03/04/2019\t\t07:00")), Some(1_551_682_800_000));
        // Month 13 is next January; day 0 is the last day of the month before.
        assert_eq!(parse_disa_date(Some("13/01/2019")), Some(1_577_836_800_000));
        assert_eq!(parse_disa_date(Some("03/00/2019")), Some(1_551_312_000_000));
        // Date.UTC reads years 0 to 99 as 1900 to 1999.
        assert_eq!(parse_disa_date(Some("01/01/0050")), Some(-631_152_000_000));
        for bad in [None, Some(""), Some("  "), Some("3/4/2019"), Some("03/04/19"), Some("03/04/2019 7:00"), Some("03/04/2019T07:00")] {
            assert_eq!(parse_disa_date(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn other_dates_go_through_a_date_parse_subset() {
        assert_eq!(parse_disa_date(Some("2019-03-04")), Some(1_551_657_600_000));
        assert_eq!(parse_disa_date(Some("2019-03-04T07:00:00")), Some(1_551_682_800_000));
        assert_eq!(parse_disa_date(Some("2019-03-04T07:00")), Some(1_551_682_800_000));
        assert_eq!(parse_disa_date(Some("2019-03-04T07:00:00.000Z")), Some(1_551_682_800_000));
        assert_eq!(parse_disa_date(Some("2019-03-04T07:00:00.1234")), Some(1_551_682_800_123));
        assert_eq!(parse_disa_date(Some("2019-03-04T24:00:00")), Some(1_551_744_000_000));
        // V8 rolls a day up to 31 over; 32 is not a date.
        assert_eq!(parse_disa_date(Some("2020-04-31")), Some(1_588_291_200_000));
        assert_eq!(
            parse_disa_date(Some("Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)")),
            Some(1_801_440_000_000)
        );
        for bad in ["2020-02-32", "2020-00-10", "2020-13-01", "2019-03-04T24:00:01", "2019-03-04T23:60:00", "2019-03-04T07:00:00.", "x"] {
            assert_eq!(parse_disa_date(Some(bad)), None, "{bad}");
        }
    }

    #[test]
    fn a_birth_row_date_reads_as_javascripts_date_string() {
        assert_eq!(dob_text("2027-02-01T00:00:00.000Z"), "Mon Feb 01 2027 00:00:00 GMT+0000 (Coordinated Universal Time)");
        assert_eq!(dob_text("2020-06-01T13:04:05.678Z"), "Mon Jun 01 2020 13:04:05 GMT+0000 (Coordinated Universal Time)");
        assert_eq!(dob_text("0999-02-01T00:00:00.000Z"), "Fri Feb 01 0999 00:00:00 GMT+0000 (Coordinated Universal Time)");
        // A registration value is a string in the toolchain and stays as it is.
        assert_eq!(dob_text("03/04/2019"), "03/04/2019");
        assert_eq!(dob_text("2027-02-01"), "2027-02-01");
        // The date string has no milliseconds.
        assert_eq!(parse_disa_date(Some(&dob_text("2020-06-01T13:04:05.678Z"))), Some(1_591_016_645_000));
    }
}
