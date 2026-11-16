//! The audit: 18 rules that look at one decoded request and report what is wrong with it, and
//! the decision to hold the request back. Three findings are not the toolchain's: the dates out of
//! order, the birth dates the age does not confirm, and the format marks in text results.
//!
//! Ported from cdr-toolchain `apps/cli/src/audit/detector.ts` and `apps/cli/src/audit/types.ts`.
//! Message texts are copied from the TypeScript character for character, except four that named
//! the source system (fault 8). `tests/overrides/` lists them.

use crate::audit_vocab::{
    contains_control_chars, escape_control_bytes_for_display, extract_kinds, has_inline_units, is_coded_type_char,
    is_invalid_decoded_sentinel, is_microscopy_count_param, is_microscopy_panel, is_numeric_type_char, is_unrealistic_numeric,
    is_valid_microscopy_count, kinds_compatible, list_control_chars,
};
use crate::check_results::is_text_line;
use crate::codebook::Codebook;
use crate::dates::{date_parse, fixed_digits, time_value, DAY_MS};
use crate::observations::{flatten, js_string, parse_number, rejection, supersede, Obs, ObsValue, Superseded};
use crate::payload::{order_row_times, payload_time, run_keys, OrderRowTimes};
use crate::request::{js_number, BirthDatesDisagree, Request};
use crate::site::SiteProfile;
use crate::text::{format_marks, js_trim};
use serde_json::{Map, Value};
use std::collections::BTreeSet;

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
    registered_at_raw: Option<String>,
    /// The order rows with their analysis and authorisation times, as the payload reads them.
    order_rows: Vec<OrderRowTimes>,
    sex: Option<String>,
    rejected: bool,
    rejection_reason: Option<String>,
    doc_panels: &'a [&'a str],
    /// The site's collection information panels. Only the dates rule reads them.
    info_panels: &'a [&'a str],
    /// The request's birth dates when its stored age confirms none of them.
    birth_dates_disagree: Option<BirthDatesDisagree>,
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
                format!("Panel \"{panel_desc}\" implies {pk} but the recorded specimen \"{specimen_desc}\" is {sk}; the panel has {count} resulted observation(s), so the test was performed. The source system records one specimen per request. Migrating with the recorded specimen.")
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
                format!("Observation \"{code}\" decoded as \"Invalid\" outside a susceptibility test. The coded-value dictionary likely holds a typing error."),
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
                format!("Numeric observation \"{code}\" has value {value} outside the plausible range. The source record likely holds an unset number here."),
                d,
            ));
            continue;
        }

        if let Some(p) = param {
            if !p.units.is_empty() && is_numeric_type_char(o.type_char) && has_inline_units(value) {
                push(anomaly(
                    "result_format_units_inline",
                    Severity::Info,
                    format!("Numeric observation \"{code}\" has units typed inline; the parameter dictionary already supplies \"{}\".", p.units),
                    details(vec![("value", Value::from(value)), ("dictionary_units", Value::from(p.units.as_str()))]),
                ));
            }
        }
    }
    out
}

/// Not in the toolchain (catalogue A21). A text line (`is_text_line`: a kept text result of type 5
/// or 6) whose value holds a format mark (`format_marks` in `src/text.rs`): one info finding for
/// the request, after the result findings. Its details hold the number of such lines and the marks
/// seen, sorted, each once. It names no value and never holds the request. The text keeps its marks.
fn result_format_marks(input: &Inputs) -> Vec<Anomaly> {
    let mut lines = 0usize;
    let mut seen = BTreeSet::new();
    for o in input.observations.iter().filter(|o| is_text_line(o)) {
        let (_, marks) = format_marks(&o.value_str);
        if !marks.is_empty() {
            lines += 1;
            seen.extend(marks);
        }
    }
    if lines == 0 {
        return Vec::new();
    }
    vec![anomaly(
        "result_text_format_marks",
        Severity::Info,
        format!("{lines} result line(s) hold format marks."),
        details(vec![("lines", Value::from(lines)), ("marks", strings(&seen.into_iter().collect::<Vec<_>>()))]),
    )]
}

/// `detectPatientAnomalies` at `detector.ts:210-272`: rules 16, 17 and 18.
fn patient(input: &Inputs) -> Vec<Anomaly> {
    let mut out = Vec::new();
    let dob = input.dob_raw.as_deref();
    if let Some(dob_ms) = parse_disa_date(dob) {
        let shown = dob.unwrap_or_default();
        if dob_ms.saturating_sub(input.now_ms) > DAY_MS {
            out.push(anomaly(
                "dob_future_dated",
                Severity::Error,
                format!("Patient DOB \"{shown}\" is in the future."),
                details(vec![("dob_raw", Value::from(dob))]),
            ));
        }
        let events = [&input.taken_at_raw, &input.collected_at_raw, &input.received_at_raw];
        if let Some(earliest) = events.iter().filter_map(|e| parse_disa_date(e.as_deref())).min() {
            if dob_ms.saturating_sub(earliest) > DAY_MS {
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
    out.extend(result_format_marks(input));
    out.extend(patient(input));
    out.extend(dates_out_of_order(input));
    out.extend(birth_dates_disagree(input));
    out
}

/// Not in the toolchain. The birth rows give two or more dates and the stored age confirms none
/// of them (`birth_dates_disagree` in `src/request.rs`): one warning, the last finding. Its details
/// hold the dates, `YYYY-MM-DD`, earliest first, and the stored age in days, or null.
fn birth_dates_disagree(input: &Inputs) -> Vec<Anomaly> {
    let Some(d) = &input.birth_dates_disagree else { return Vec::new() };
    vec![anomaly(
        "birth_dates_disagree",
        Severity::Warn,
        "The request has more than one date of birth and its stored age confirms none of them.".to_string(),
        details(vec![("dates", strings(&d.dates)), ("age_days", d.age_days.map_or(Value::Null, Value::from))]),
    )]
}

/// One step of a request's dates: its name, its value as the request or the payload holds it,
/// and the instant it reads as. `timed` is false for a date with no time of day.
pub(crate) struct DateStep {
    pub(crate) name: &'static str,
    pub(crate) value: String,
    ms: i64,
    timed: bool,
}

/// A request date, read by `parse_disa_date` as the other date rules read it. A text that does
/// not read as a date is no step. It has a time when its text holds one: `MM/DD/YYYY HH:MM`, or
/// an ISO text with `T` and a time; a date only (`MM/DD/YYYY`, `YYYY-MM-DD`) has none.
pub(crate) fn text_step(name: &'static str, raw: Option<&str>) -> Option<DateStep> {
    let value = raw?;
    let ms = parse_disa_date(Some(value))?;
    Some(DateStep { name, value: value.to_string(), ms, timed: value.contains(':') })
}

/// A step from a wall clock as the check reads it (`check_cmp::to_wall_clock`): year, month 1 to
/// 12, day, hour, minute. `timed` is false for a date with no time of day.
pub(crate) fn wall_clock_step(name: &'static str, value: &str, w: (i64, u32, u32, u32, u32), timed: bool) -> Option<DateStep> {
    let ms = time_value(w.0 as i128, w.1 as i128 - 1, w.2 as i128, w.3 as i128, w.4 as i128, 0, 0)?;
    Some(DateStep { name, value: value.to_string(), ms, timed })
}

/// An order row's time, printed as the payload prints it. It always has a time of day.
fn time_step(name: &'static str, at: Option<&crate::dates::Civil>) -> Option<DateStep> {
    let c = at?;
    let ms = time_value(c.year as i128, c.month0 as i128, c.day as i128, c.hour as i128, c.minute as i128, c.second as i128, 0)?;
    Some(DateStep { name, value: payload_time(c), ms, timed: true })
}

/// Two timed steps may be this many minutes out before the pair counts. Decided on 2026-11-16.
const ALLOWED_MINUTES: i64 = 10;

/// The later step is before the earlier. When both have a time, compared to the minute, and out
/// of order only when the later is more than `ALLOWED_MINUTES` before the earlier. When either has
/// none, by calendar day. Equal is in order.
pub(crate) fn out_of_order(earlier: &DateStep, later: &DateStep) -> bool {
    if earlier.timed && later.timed {
        return earlier.ms.div_euclid(60_000) - later.ms.div_euclid(60_000) > ALLOWED_MINUTES;
    }
    later.ms.div_euclid(DAY_MS) < earlier.ms.div_euclid(DAY_MS)
}

/// The dates rule. Not in the toolchain. The steps, in order: the specimen (the collected date,
/// else the taken date), received in lab, registered, then per order row its analysis time and
/// its authorisation time. Every pair of steps that are both set is compared, the earlier step
/// against the later, request pairs first, then each order row's in row order. An order row on a
/// form panel (`doc_panels`) or a collection information panel (`info_panels`) gives no pair. One
/// finding per request lists each pair that is out of order.
fn dates_out_of_order(input: &Inputs) -> Vec<Anomaly> {
    let specimen =
        text_step("specimen", input.collected_at_raw.as_deref()).or_else(|| text_step("specimen", input.taken_at_raw.as_deref()));
    let request: Vec<DateStep> = [
        specimen,
        text_step("received", input.received_at_raw.as_deref()),
        text_step("registered", input.registered_at_raw.as_deref()),
    ]
    .into_iter()
    .flatten()
    .collect();

    let mut pairs = Vec::new();
    let mut compare = |earlier: &DateStep, later: &DateStep, test_code: Option<&str>| {
        if !out_of_order(earlier, later) {
            return;
        }
        let mut p = Map::new();
        p.insert("earlier".into(), Value::from(earlier.name));
        p.insert("later".into(), Value::from(later.name));
        p.insert("earlier_value".into(), Value::from(earlier.value.as_str()));
        p.insert("later_value".into(), Value::from(later.value.as_str()));
        if let Some(code) = test_code {
            p.insert("test_code".into(), Value::from(code));
        }
        pairs.push(Value::Object(p));
    };
    for (i, earlier) in request.iter().enumerate() {
        for later in &request[i + 1..] {
            compare(earlier, later, None);
        }
    }
    let skipped = |code: &str| input.doc_panels.contains(&code) || input.info_panels.contains(&code);
    for row in input.order_rows.iter().filter(|r| !skipped(&r.test_code)) {
        let steps: Vec<DateStep> =
            [time_step("analysed", row.analysed.as_ref()), time_step("authorised", row.authorised.as_ref())].into_iter().flatten().collect();
        let code = Some(row.test_code.as_str());
        for earlier in &request {
            for later in &steps {
                compare(earlier, later, code);
            }
        }
        if let [analysed, authorised] = &steps[..] {
            compare(analysed, authorised, code);
        }
    }
    if pairs.is_empty() {
        return Vec::new();
    }
    vec![anomaly(
        "dates_out_of_order",
        Severity::Warn,
        format!("{} pair(s) of dates are out of order.", pairs.len()),
        details(vec![("pairs", Value::Array(pairs))]),
    )]
}

// ---- dates ----

/// `^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$`, read through `Date.UTC`,
/// which also turns years 0 to 99 into 1900 to 1999.
fn disa_date(t: &str) -> Option<i64> {
    let b = t.as_bytes();
    let (mm, dd, yyyy) = (fixed_digits(b, 0, 2)?, fixed_digits(b, 3, 2)?, fixed_digits(b, 6, 4)?);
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
        h = fixed_digits(tb, 0, 2)?;
        mi = fixed_digits(tb, 3, 2)?;
        if tb.len() == 8 {
            s = fixed_digits(tb, 6, 2)?;
        }
    }
    let year = if (0..=99).contains(&yyyy) { 1900 + yyyy } else { yyyy };
    time_value(year, mm - 1, dd, h, mi, s, 0)
}

/// `parseDisaDate` at `detector.ts:187-206`: the four-digit pattern first, then `Date.parse`.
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

/// `auditFromSpecimen` at `detector.ts:559-603`, with the dates rule added. The site gives its
/// documentation panels and where a test record's header holds the analysis and authorisation
/// times. `now_ms` is the clock, in milliseconds since 1970.
pub fn audit(req: &Request, prefix: &str, cb: &Codebook, site: &SiteProfile, now_ms: i64) -> AuditReport {
    let (observations, superseded) = supersede(flatten(req, false), &req.test_orders, &run_keys(req));
    let order_rows = order_row_times(req, &observations, site);
    let rejection = rejection(req);
    let lab_number = null_if_empty(Some(&req.lab_number)).unwrap_or_default();
    let input = Inputs {
        specimen_code: null_if_empty(req.specimen.as_deref()),
        ordered_panels: ordered_panels(req),
        observations,
        superseded,
        dob_raw: null_if_empty(req.dob_age.as_deref()),
        taken_at_raw: null_if_empty(req.taken.as_deref()),
        collected_at_raw: null_if_empty(req.collected.as_deref()),
        received_at_raw: null_if_empty(req.received_in_lab.as_deref()),
        registered_at_raw: null_if_empty(req.registered.as_deref()),
        order_rows,
        sex: null_if_empty(req.sex.as_deref()),
        rejected: rejection.rejected,
        rejection_reason: rejection.reason,
        doc_panels: site.doc_panels,
        info_panels: site.info_panels,
        birth_dates_disagree: req.birth_dates_disagree.clone(),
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
            registered_at_raw: None,
            order_rows: Vec::new(),
            sex: None,
            rejected: false,
            rejection_reason: None,
            doc_panels: NO_DOCS,
            info_panels: NO_DOCS,
            birth_dates_disagree: None,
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
        assert_eq!(a.message, "Observation \"C01\" decoded as \"Invalid\" outside a susceptibility test. The coded-value dictionary likely holds a typing error.");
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
        assert_eq!(a.message, "Numeric observation \"N01\" has value 10000000000000 outside the plausible range. The source record likely holds an unset number here.");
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
        assert_eq!(a.message, "Numeric observation \"N01\" has units typed inline; the parameter dictionary already supplies \"g/L\".");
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
    fn the_time_of_day_of_a_birth_row_does_not_count() {
        // A birth row's date reaches the audit as `MM/DD/YYYY`, with no time, so the one-day
        // test runs from midnight. 03/05/2019 00:00 is 17 hours after 03/04/2019 07:00.
        let mut i = clean();
        i.dob_raw = Some("03/05/2019".into());
        i.taken_at_raw = Some("03/04/2019 07:00".into());
        assert!(run(&i).is_empty());
        // A day later is 41 hours after, and is held.
        i.dob_raw = Some("03/06/2019".into());
        assert_eq!(classes(&run(&i)), vec!["dob_after_specimen_date"]);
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
        assert_eq!(a.message, "Panel \"Urine culture\" implies urine but the recorded specimen \"Blood sample\" is blood; the panel has 2 resulted observation(s), so the test was performed. The source system records one specimen per request. Migrating with the recorded specimen.");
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
    fn a_date_with_no_time_reads_as_its_midnight() {
        // The texts the decoder writes for a zero-time date, beside the 00:00 it wrote before:
        // the date-of-birth rules read the same instant from each, damaged years included.
        for (date, at_midnight) in [
            ("03/04/2019", "03/04/2019 00:00"),
            ("06/15/219", "06/15/219 00:00"),
            ("06/15/20190", "06/15/20190 00:00"),
            ("11/10/65556", "11/10/65556 00:00"),
        ] {
            let ms = parse_disa_date(Some(date));
            assert!(ms.is_some(), "{date}");
            assert_eq!(ms, parse_disa_date(Some(at_midnight)), "{date}");
        }
        assert_eq!(parse_disa_date(Some("03/04/2019")), Some(1_551_657_600_000));
    }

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
        for bad in [None, Some(""), Some("  "), Some("03/04/2019T07:00")] {
            assert_eq!(parse_disa_date(bad), None, "{bad:?}");
        }
        // Outside the four-digit pattern, V8's own parser reads these. Values from Node, TZ=UTC.
        assert_eq!(parse_disa_date(Some("03/04/19")), Some(1_551_657_600_000));
        assert_eq!(parse_disa_date(Some("3/4/2019")), Some(1_551_657_600_000));
        assert_eq!(parse_disa_date(Some("03/04/2019 7:00")), Some(1_551_682_800_000));
    }

    #[test]
    fn a_year_that_is_not_four_digits_reads_as_v8_reads_it() {
        // `Date.parse` in Node 24 with TZ=UTC. NaN is none.
        let cases: [(&str, Option<i64>); 16] = [
            ("01/01/500", Some(-46_388_678_400_000)),
            ("01/01/219 10:30", Some(-55_256_218_200_000)),
            ("01/01/20190", Some(574_967_721_600_000)),
            ("01/01/20190 08:15", Some(574_967_751_300_000)),
            ("12/31/10000 23:59", Some(253_433_923_140_000)),
            ("01/01/65535 00:00", Some(2_005_917_609_600_000)),
            ("11/10/65556 15:15", Some(2_006_607_482_100_000)),
            ("01/01/100", Some(-59_011_459_200_000)),
            ("01/01/50", Some(-631_152_000_000)),
            ("06/15/49", Some(2_507_328_000_000)),
            ("06/15/5", Some(1_118_793_600_000)),
            ("02/31/20190", Some(574_972_992_000_000)),
            ("06/15/275760", Some(8_639_992_224_000_000)),
            ("12/15/275760", None),
            ("06/15/999999", None),
            ("01/01/-5", None),
        ];
        for (text, want) in cases {
            assert_eq!(parse_disa_date(Some(text)), want, "{text}");
        }
    }

    #[test]
    fn a_birth_date_with_a_long_or_short_year_is_audited_as_the_toolchain_audits_it() {
        let mut i = clean();
        i.dob_raw = Some("06/15/20160".into());
        i.collected_at_raw = Some("06/15/20190 10:30".into());
        i.received_at_raw = Some("01/05/2019 09:00".into());
        // The collected year 20190 is after the received date, so the dates rule fires too.
        assert_eq!(classes(&run(&i)), vec!["dob_future_dated", "dob_after_specimen_date", "dates_out_of_order"]);

        let mut i = clean();
        i.dob_raw = Some("11/10/65556".into());
        i.collected_at_raw = Some("11/10/65556 15:15".into());
        assert_eq!(classes(&run(&i)), vec!["dob_future_dated"]);

        let mut i = clean();
        i.dob_raw = Some("05/05/1990".into());
        i.collected_at_raw = Some("06/15/219 10:30".into());
        assert_eq!(classes(&run(&i)), vec!["dob_after_specimen_date"]);

        let mut i = clean();
        i.dob_raw = Some("05/05/1990".into());
        i.collected_at_raw = Some("06/15/2019 10:30".into());
        i.received_at_raw = Some("06/16/219 08:00".into());
        // The received year 219 is before the collected date, so the dates rule fires too.
        assert_eq!(classes(&run(&i)), vec!["dob_after_specimen_date", "dates_out_of_order"]);
    }

    #[test]
    fn birth_dates_disagree_is_a_warning_and_comes_last() {
        let mut i = clean();
        i.birth_dates_disagree = Some(BirthDatesDisagree { dates: vec!["2017-01-01".into(), "2018-06-01".into()], age_days: Some(300) });
        let a = only(&i, "birth_dates_disagree", Severity::Warn, NONE, &["dates", "age_days"]);
        assert_eq!(a.message, "The request has more than one date of birth and its stored age confirms none of them.");
        assert_eq!(a.details["dates"], json!(["2017-01-01", "2018-06-01"]));
        assert_eq!(a.details["age_days"], json!(300));
        assert_eq!(a.to_json(), json!({
            "class": "birth_dates_disagree", "severity": "warn",
            "message": "The request has more than one date of birth and its stored age confirms none of them.",
            "details": { "dates": ["2017-01-01", "2018-06-01"], "age_days": 300 },
        }));
        // No days stored: null.
        i.birth_dates_disagree = Some(BirthDatesDisagree { dates: vec!["1990-05-06".into(), "1991-01-01".into()], age_days: None });
        let a = only(&i, "birth_dates_disagree", Severity::Warn, NONE, &["dates", "age_days"]);
        assert_eq!(a.details["age_days"], Value::Null);
        // After every other finding, the dates finding too, and the date-of-birth findings.
        i.dob_raw = Some("01/01/2030".into());
        i.received_at_raw = Some("03/05/2019 09:20".into());
        i.registered_at_raw = Some("03/05/2019 08:15".into());
        assert_eq!(classes(&run(&i)), vec!["dob_future_dated", "dob_after_specimen_date", "dates_out_of_order", "birth_dates_disagree"]);
        // None noted, no finding.
        i.birth_dates_disagree = None;
        assert_eq!(classes(&run(&i)), vec!["dob_future_dated", "dob_after_specimen_date", "dates_out_of_order"]);
    }

    // ---- format marks in text results (`format-marks`) ----

    #[test]
    fn a_request_with_marks_gets_one_info_finding() {
        let mut i = clean();
        i.observations = vec![
            obs("PNO", "T01", ObsValue::Text("Smear ^Bnegative^S".into()), '\u{5}'),
            text("PNO", "T02", "^BDiagnosis"),
            obs("PNO", "T03", ObsValue::Text("Plain words".into()), '\u{5}'),
            // A coded result is not a text line, so its mark is neither counted nor seen.
            obs("PNO", "C01", ObsValue::Text("^IPositive".into()), '\u{4}'),
        ];
        let a = only(&i, "result_text_format_marks", Severity::Info, NONE, &["lines", "marks"]);
        assert_eq!(a.to_json(), json!({
            "class": "result_text_format_marks", "severity": "info",
            "message": "2 result line(s) hold format marks.",
            "details": { "lines": 2, "marks": ["^B", "^S"] },
        }));
        // An info finding never holds the request.
        let anomalies = run(&i);
        let report = AuditReport {
            lab_number: "L1".into(),
            request_id: "PXL1".into(),
            scanned_panels: 1,
            scanned_observations: 4,
            max_severity: max_severity(&anomalies),
            anomalies,
        };
        assert_eq!(report.max_severity, Some(Severity::Info));
        assert!(!report.held());
        assert!(!report.specimen_mismatch_with_results());
        // The stored values keep their marks.
        assert_eq!(i.observations[0].value, ObsValue::Text("Smear ^Bnegative^S".into()));
        // Each mark once, sorted; one line with three marks is one line.
        i.observations = vec![text("PNO", "T01", "^S^I^S x ^B")];
        let a = only(&i, "result_text_format_marks", Severity::Info, NONE, &["lines", "marks"]);
        assert_eq!((a.message.as_str(), &a.details["lines"], &a.details["marks"]), ("1 result line(s) hold format marks.", &json!(1), &json!(["^B", "^I", "^S"])));
    }

    #[test]
    fn a_request_without_marks_gets_no_finding() {
        let mut i = clean();
        i.observations = vec![
            text("PNO", "T01", "Plain words"),
            text("PNO", "T02", "Grade ^X two, 2^3, ^b lower case"),
            obs("PNO", "C01", ObsValue::Text("^BPositive".into()), '\u{4}'),
            number("PNO", "N01", 5.0),
        ];
        assert!(run(&i).is_empty(), "{:#?}", run(&i));
    }

    /// The finding follows the result findings and comes before the patient findings, the dates
    /// finding and the birth dates finding, as `detect` runs the rules.
    #[test]
    fn the_format_marks_finding_comes_after_the_result_findings() {
        let mut i = clean();
        i.observations = vec![text("PNO", "T01", "Z\u{1}Z"), text("PNO", "T02", "^BDiagnosis")];
        i.sex = Some("X".into());
        i.dob_raw = Some("01/01/2030".into());
        i.received_at_raw = Some("03/05/2019 09:20".into());
        i.registered_at_raw = Some("03/05/2019 08:15".into());
        i.birth_dates_disagree = Some(BirthDatesDisagree { dates: vec!["2017-01-01".into(), "2018-06-01".into()], age_days: Some(300) });
        assert_eq!(
            classes(&run(&i)),
            vec![
                "result_contains_control_chars",
                "result_text_format_marks",
                "dob_future_dated",
                "dob_after_specimen_date",
                "sex_code_invalid",
                "dates_out_of_order",
                "birth_dates_disagree"
            ]
        );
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
        // Shapes the payload's reader read and this one did not. V8 reads all three.
        assert_eq!(parse_disa_date(Some("2019")), Some(1_546_300_800_000));
        assert_eq!(parse_disa_date(Some("2019-03")), Some(1_551_398_400_000));
        assert_eq!(parse_disa_date(Some("2019-03-04T07:00:00+03:00")), Some(1_551_672_000_000));
        for bad in ["2020-02-32", "2020-00-10", "2020-13-01", "2019-03-04T24:00:01", "2019-03-04T23:60:00", "2019-03-04T07:00:00.", "x"] {
            assert_eq!(parse_disa_date(Some(bad)), None, "{bad}");
        }
    }

    #[test]
    fn no_finding_message_names_the_source_system() {
        use crate::codebook::Codebook;
        use crate::decode::parse_now;
        use crate::dict::Dictionaries;
        use crate::options::parse_decode_options;
        use crate::request::{decode_request, PageRows};
        const BANNED: [&str; 6] = ["disa", "commdict", "parmdict", "testdict", "regdat", "testdata"];
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        let mut fixtures = 0;
        let mut messages = 0;
        let mut classes = std::collections::BTreeSet::new();
        for entry in std::fs::read_dir(&dir).expect("tests/fixtures exists") {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            let fixture: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let input = &fixture["input"];
            let options = parse_decode_options(&input["options"]).unwrap_or_else(|e| panic!("{name}: options: {e:?}"));
            let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap_or_else(|e| panic!("{name}: dictionaries: {e:?}"));
            let cb = Codebook::from_rows(&input["dictionaries"], options.site.limits).unwrap_or_else(|e| panic!("{name}: code book: {e:?}"));
            let key = input["key"].as_str().unwrap_or_else(|| panic!("{name}: no key"));
            let now = input["now"].as_str().and_then(parse_now).unwrap_or_else(|| panic!("{name}: no clock"));
            let req = decode_request(key, &PageRows::new(&input["rows"]), &dict).unwrap_or_else(|e| panic!("{name}: request: {e:?}"));
            fixtures += 1;
            for a in audit(&req, &options.prefix, &cb, options.site, now).anomalies {
                messages += 1;
                classes.insert(a.class);
                let lower = a.message.to_lowercase();
                for word in BANNED {
                    assert!(!lower.contains(word), "{name}: {} names {word}: {}", a.class, a.message);
                }
            }
        }
        assert_eq!(fixtures, 51, "every fixture is checked");
        assert!(messages > 0, "no finding was checked");
        for class in ["panel_specimen_mismatch", "result_format_invalid_decoded", "result_unrealistic_numeric", "dates_out_of_order"] {
            assert!(classes.contains(class), "no fixture produced {class}");
        }
    }

    // ---- the dates rule ----

    /// A request with these four dates and these order rows, and nothing else any rule reads.
    fn dated(taken: Option<&str>, collected: Option<&str>, received: Option<&str>, registered: Option<&str>) -> Inputs<'static> {
        let mut i = clean();
        i.taken_at_raw = taken.map(String::from);
        i.collected_at_raw = collected.map(String::from);
        i.received_at_raw = received.map(String::from);
        i.registered_at_raw = registered.map(String::from);
        i
    }

    /// A time from a test record's header, as `status_by_obr` gives it.
    fn at(month: i64, day: i64, hour: i64, minute: i64) -> Option<crate::dates::Civil> {
        Some(crate::dates::js_date(2019, month - 1, day, hour, minute, 0))
    }

    fn row(code: &str, analysed: Option<crate::dates::Civil>, authorised: Option<crate::dates::Civil>) -> OrderRowTimes {
        OrderRowTimes { test_code: code.into(), analysed, authorised }
    }

    /// The pairs of the one dates finding, or none when there is no such finding.
    fn pairs(input: &Inputs) -> Option<Value> {
        let got = run(input);
        let found: Vec<&Anomaly> = got.iter().filter(|a| a.class == "dates_out_of_order").collect();
        assert!(found.len() <= 1, "one finding per request: {got:#?}");
        found.first().map(|a| a.details["pairs"].clone())
    }

    fn pair(earlier: &str, later: &str, earlier_value: &str, later_value: &str) -> Value {
        json!({ "earlier": earlier, "later": later, "earlier_value": earlier_value, "later_value": later_value })
    }

    fn row_pair(earlier: &str, later: &str, earlier_value: &str, later_value: &str, code: &str) -> Value {
        json!({ "earlier": earlier, "later": later, "earlier_value": earlier_value, "later_value": later_value, "test_code": code })
    }

    #[test]
    fn dates_in_order_give_no_finding() {
        let mut i = dated(Some("03/04/2019 07:00"), Some("03/04/2019 07:05"), Some("03/05/2019 09:20"), Some("03/05/2019 09:30"));
        i.order_rows = vec![row("FXP01", at(3, 6, 10, 5), at(3, 6, 14, 30))];
        assert!(run(&i).is_empty(), "{:#?}", run(&i));
        // Equal is in order: every step at the same minute.
        let mut i = dated(None, Some("03/06/2019 10:05"), Some("03/06/2019 10:05"), Some("03/06/2019 10:05"));
        i.order_rows = vec![row("FXP01", at(3, 6, 10, 5), at(3, 6, 10, 5))];
        assert!(run(&i).is_empty(), "{:#?}", run(&i));
    }

    #[test]
    fn every_pair_that_is_out_of_order_is_listed_once_with_both_values() {
        let i = dated(None, Some("03/04/2019 10:00"), Some("03/03/2019 09:00"), Some("03/03/2019 08:00"));
        let a = only(&i, "dates_out_of_order", Severity::Warn, NONE, &["pairs"]);
        assert_eq!(a.message, "3 pair(s) of dates are out of order.");
        assert_eq!(
            a.details["pairs"],
            json!([
                pair("specimen", "received", "03/04/2019 10:00", "03/03/2019 09:00"),
                pair("specimen", "registered", "03/04/2019 10:00", "03/03/2019 08:00"),
                pair("received", "registered", "03/03/2019 09:00", "03/03/2019 08:00"),
            ])
        );
    }

    #[test]
    fn an_order_row_pair_names_its_test_code() {
        let mut i = dated(None, Some("03/04/2019 07:05"), Some("03/05/2019 09:20"), Some("03/05/2019 09:30"));
        i.order_rows = vec![row("FXP02", at(3, 6, 10, 5), at(3, 6, 14, 30)), row("FXP01", at(3, 6, 10, 5), at(3, 6, 9, 0))];
        let a = only(&i, "dates_out_of_order", Severity::Warn, NONE, &["pairs"]);
        assert_eq!(a.message, "1 pair(s) of dates are out of order.");
        assert_eq!(a.details["pairs"], json!([row_pair("analysed", "authorised", "2019-03-06T10:05:00", "2019-03-06T09:00:00", "FXP01")]));
        // An analysis time before each request step: one pair per step, in step order, then the row's own pair.
        i.order_rows = vec![row("FXP01", at(3, 1, 8, 0), at(3, 1, 7, 0))];
        assert_eq!(
            pairs(&i),
            Some(json!([
                row_pair("specimen", "analysed", "03/04/2019 07:05", "2019-03-01T08:00:00", "FXP01"),
                row_pair("specimen", "authorised", "03/04/2019 07:05", "2019-03-01T07:00:00", "FXP01"),
                row_pair("received", "analysed", "03/05/2019 09:20", "2019-03-01T08:00:00", "FXP01"),
                row_pair("received", "authorised", "03/05/2019 09:20", "2019-03-01T07:00:00", "FXP01"),
                row_pair("registered", "analysed", "03/05/2019 09:30", "2019-03-01T08:00:00", "FXP01"),
                row_pair("registered", "authorised", "03/05/2019 09:30", "2019-03-01T07:00:00", "FXP01"),
                row_pair("analysed", "authorised", "2019-03-01T08:00:00", "2019-03-01T07:00:00", "FXP01"),
            ]))
        );
        assert_eq!(run(&i)[0].message, "7 pair(s) of dates are out of order.");
    }

    #[test]
    fn two_order_rows_with_one_test_code_are_both_listed_in_row_order() {
        let mut i = dated(None, Some("03/04/2019 07:05"), None, None);
        i.order_rows = vec![row("FXP01", at(3, 3, 8, 0), None), row("FXP01", at(3, 2, 8, 0), None)];
        assert_eq!(
            pairs(&i),
            Some(json!([
                row_pair("specimen", "analysed", "03/04/2019 07:05", "2019-03-03T08:00:00", "FXP01"),
                row_pair("specimen", "analysed", "03/04/2019 07:05", "2019-03-02T08:00:00", "FXP01"),
            ]))
        );
    }

    #[test]
    fn request_pairs_come_before_order_row_pairs() {
        let mut i = dated(None, Some("03/04/2019 07:05"), Some("03/03/2019 09:20"), None);
        i.order_rows = vec![row("FXP01", None, at(3, 2, 8, 0))];
        assert_eq!(
            pairs(&i),
            Some(json!([
                pair("specimen", "received", "03/04/2019 07:05", "03/03/2019 09:20"),
                row_pair("specimen", "authorised", "03/04/2019 07:05", "2019-03-02T08:00:00", "FXP01"),
                row_pair("received", "authorised", "03/03/2019 09:20", "2019-03-02T08:00:00", "FXP01"),
            ]))
        );
    }

    #[test]
    fn the_finding_is_a_warning_and_never_holds_the_request() {
        // A fixture with no finding of its own and resources, with its three registration dates
        // set: collected 03/04/2019 10:00, received in lab 03/03/2019 09:00, registered
        // 03/05/2019 08:00. A long date is day, month, year low byte, year high byte; a long time
        // is minute, then hour.
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join("organism-no-growth.json");
        let f: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let mut input = f["input"].clone();
        let field = &mut input["rows"]["registration"][0]["REGDAT4_STATUS"];
        let mut bytes = crate::text::base64_decode(field.as_str().unwrap());
        for (offset, piece) in [
            (159, &[4u8, 3, 0xe3, 0x07][..]),
            (163, &[0, 10][..]),
            (666, &[3, 3, 0xe3, 0x07][..]),
            (154, &[0, 9][..]),
            (126, &[5, 3, 0xe3, 0x07][..]),
            (132, &[0, 8][..]),
        ] {
            bytes[offset..offset + piece.len()].copy_from_slice(piece);
        }
        *field = json!(b64(&bytes));
        let call = json!({
            "options": input["options"], "now": input["now"], "dictionaries": input["dictionaries"],
            "keys": [input["key"]], "rows": input["rows"], "twins": { "requests": [], "results": [] },
        });
        let out = crate::decode::source_decode(&call).unwrap();
        let g = &out["groups"][0];
        assert_eq!(g["held"], json!(false), "{g}");
        assert!(g["resources"].as_array().is_some_and(|r| !r.is_empty()), "{g}");
        assert!(g.get("error").is_none(), "{g}");
        assert_eq!(
            g["findings"],
            json!([{
                "class": "dates_out_of_order",
                "severity": "warn",
                "message": "1 pair(s) of dates are out of order.",
                "details": { "pairs": [pair("specimen", "received", "03/04/2019 10:00", "03/03/2019 09:00")] },
            }])
        );
    }

    #[test]
    fn the_specimen_step_is_the_collected_date_else_the_taken_date() {
        // The taken date is after the received date, but the collected date is set and in order.
        let i = dated(Some("03/06/2019 08:00"), Some("03/04/2019 07:05"), Some("03/05/2019 09:20"), None);
        assert_eq!(pairs(&i), None);
        // With no collected date, the taken date is the specimen's.
        let i = dated(Some("03/06/2019 08:00"), None, Some("03/05/2019 09:20"), None);
        assert_eq!(pairs(&i), Some(json!([pair("specimen", "received", "03/06/2019 08:00", "03/05/2019 09:20")])));
        // A collected text that is not a date is no date: the taken date is used.
        let i = dated(Some("03/06/2019 08:00"), Some("not a date"), Some("03/05/2019 09:20"), None);
        assert_eq!(pairs(&i), Some(json!([pair("specimen", "received", "03/06/2019 08:00", "03/05/2019 09:20")])));
        // A taken date read from the taken rows is `YYYY-MM-DD`, with no time: compared by day.
        let i = dated(Some("2019-03-06"), None, Some("03/05/2019 09:20"), None);
        assert_eq!(pairs(&i), Some(json!([pair("specimen", "received", "2019-03-06", "03/05/2019 09:20")])));
        let i = dated(Some("2019-03-05"), None, Some("03/05/2019 09:20"), None);
        assert_eq!(pairs(&i), None);
    }

    #[test]
    fn a_date_with_no_time_beside_a_timed_date_compares_by_day() {
        let i = dated(None, Some("03/04/2019 10:00"), Some("03/04/2019"), None);
        assert_eq!(pairs(&i), None);
        let i = dated(None, Some("03/04/2019 10:00"), Some("03/03/2019"), None);
        assert_eq!(pairs(&i), Some(json!([pair("specimen", "received", "03/04/2019 10:00", "03/03/2019")])));
        // With an order row: an analysis time on the same day as a registered date with no time.
        let mut i = dated(None, None, None, Some("03/06/2019"));
        i.order_rows = vec![row("FXP01", at(3, 6, 0, 1), None)];
        assert_eq!(pairs(&i), None);
        i.order_rows = vec![row("FXP01", at(3, 5, 23, 59), None)];
        assert_eq!(pairs(&i), Some(json!([row_pair("registered", "analysed", "03/06/2019", "2019-03-05T23:59:00", "FXP01")])));
    }

    #[test]
    fn two_timed_request_dates_are_allowed_ten_minutes() {
        // One minute before, or ten, is in order. Eleven is out of order.
        let i = dated(None, None, Some("03/04/2019 10:00"), Some("03/04/2019 09:59"));
        assert_eq!(pairs(&i), None);
        let i = dated(None, None, Some("03/04/2019 10:00"), Some("03/04/2019 09:50"));
        assert_eq!(pairs(&i), None);
        let i = dated(None, None, Some("03/04/2019 10:00"), Some("03/04/2019 09:49"));
        assert_eq!(pairs(&i), Some(json!([pair("received", "registered", "03/04/2019 10:00", "03/04/2019 09:49")])));
        let i = dated(None, None, Some("03/04/2019 10:00"), Some("03/04/2019 10:00"));
        assert_eq!(pairs(&i), None);
        // Seconds inside one minute do not count: compared to the minute. 10:10:30 is minute 610,
        // 10:00 is minute 600: ten apart, in order.
        let i = dated(None, None, Some("03/04/2019 10:10:30"), Some("03/04/2019 10:00"));
        assert_eq!(pairs(&i), None);
    }

    #[test]
    fn two_timed_steps_ten_minutes_apart_are_in_order() {
        let mut i = dated(None, None, None, Some("03/04/2019 08:10"));
        i.order_rows = vec![row("FXP01", at(3, 4, 8, 0), None)];
        assert_eq!(pairs(&i), None);
        // Inside one order row: authorised ten minutes before analysed.
        let mut i = dated(None, None, None, None);
        i.order_rows = vec![row("FXP01", at(3, 4, 8, 10), at(3, 4, 8, 0))];
        assert_eq!(pairs(&i), None);
    }

    #[test]
    fn two_timed_steps_eleven_minutes_apart_are_out_of_order() {
        let mut i = dated(None, None, None, Some("03/04/2019 08:11"));
        i.order_rows = vec![row("FXP01", at(3, 4, 8, 0), None)];
        assert_eq!(pairs(&i), Some(json!([row_pair("registered", "analysed", "03/04/2019 08:11", "2019-03-04T08:00:00", "FXP01")])));
        let mut i = dated(None, None, None, None);
        i.order_rows = vec![row("FXP01", at(3, 4, 8, 11), at(3, 4, 8, 0))];
        assert_eq!(pairs(&i), Some(json!([row_pair("analysed", "authorised", "2019-03-04T08:11:00", "2019-03-04T08:00:00", "FXP01")])));
    }

    #[test]
    fn a_step_with_no_time_is_still_compared_by_day() {
        // Received the day after a timed analysis: a pair, though midnight is one minute after it.
        let mut i = dated(None, None, Some("03/05/2019"), None);
        i.order_rows = vec![row("FXP01", at(3, 4, 23, 59), None)];
        assert_eq!(pairs(&i), Some(json!([row_pair("received", "analysed", "03/05/2019", "2019-03-04T23:59:00", "FXP01")])));
        // The same day: no pair, however early the analysis.
        let mut i = dated(None, None, Some("03/04/2019"), None);
        i.order_rows = vec![row("FXP01", at(3, 4, 0, 1), None)];
        assert_eq!(pairs(&i), None);
    }

    #[test]
    fn an_order_row_on_a_form_panel_gives_no_pair() {
        let mut i = dated(None, None, None, Some("03/05/2019 08:00"));
        i.doc_panels = &["DOC"];
        // Analysed two days before registration, and authorised before analysed.
        i.order_rows = vec![row("DOC", at(3, 3, 8, 0), at(3, 3, 7, 0))];
        assert_eq!(pairs(&i), None);
        // The code is matched as the audit matches its form panels: exactly.
        i.order_rows = vec![row("doc", at(3, 3, 8, 0), None)];
        assert_eq!(pairs(&i), Some(json!([row_pair("registered", "analysed", "03/05/2019 08:00", "2019-03-03T08:00:00", "doc")])));
    }

    #[test]
    fn an_order_row_on_a_collection_information_panel_gives_no_pair() {
        let mut i = dated(None, None, None, Some("03/05/2019 08:00"));
        i.info_panels = &["INF"];
        i.order_rows = vec![row("INF", at(3, 3, 8, 0), at(3, 3, 7, 0))];
        assert_eq!(pairs(&i), None);
        // A collection information panel is still an ordered panel to every other rule.
        let mut i = clean();
        i.info_panels = &["PNO"];
        assert!(run(&i).is_empty(), "{:#?}", run(&i));
        i.ordered_panels.push("PBL".into());
        assert_eq!(classes(&run(&i)), vec!["orphan_ordered_panel"]);
    }

    #[test]
    fn a_skipped_panel_does_not_hide_another_rows_pair() {
        let mut i = dated(None, None, Some("03/05/2019 09:20"), Some("03/05/2019 08:15"));
        i.doc_panels = &["DOC"];
        i.info_panels = &["INF"];
        i.order_rows = vec![row("DOC", at(3, 3, 8, 0), None), row("FXP01", at(3, 3, 8, 0), None), row("INF", at(3, 3, 8, 0), None)];
        assert_eq!(
            pairs(&i),
            Some(json!([
                // The request's own pair does not change.
                pair("received", "registered", "03/05/2019 09:20", "03/05/2019 08:15"),
                row_pair("received", "analysed", "03/05/2019 09:20", "2019-03-03T08:00:00", "FXP01"),
                row_pair("registered", "analysed", "03/05/2019 08:15", "2019-03-03T08:00:00", "FXP01"),
            ]))
        );
    }

    /// The fixture `reviewed-run-header`, decoded, with its specimen set to `FXSBL`, a code its
    /// dictionary describes, so that no error holds it. Its first order row, FXP01, has analysis
    /// 2019-03-06T10:05:00 and authorisation 2019-03-06T14:30:00 in its test record's header.
    /// Neither of its panels, FXP01 and FXPVL, is a form or collection information panel.
    fn header_fixture() -> Value {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join("reviewed-run-header.json");
        serde_json::from_str::<Value>(&std::fs::read_to_string(path).unwrap()).unwrap()["input"].clone()
    }

    /// The two pairs a registration at 03/07/2019 08:00 gives against FXP01's header times.
    fn header_pairs() -> Value {
        json!([
            row_pair("registered", "analysed", "03/07/2019 08:00", "2019-03-06T10:05:00", "FXP01"),
            row_pair("registered", "authorised", "03/07/2019 08:00", "2019-03-06T14:30:00", "FXP01"),
        ])
    }

    #[test]
    fn an_order_row_pair_goes_from_the_header_bytes_through_the_audit() {
        use crate::dict::Dictionaries;
        use crate::options::parse_decode_options;
        use crate::request::{decode_request, PageRows};
        let input = header_fixture();
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let mut req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        req.specimen = Some("FXSBL".into());
        req.registered = Some("03/07/2019 08:00".into());
        let report = audit(&req, &opts.prefix, &cb, opts.site, NOW);
        assert_eq!(classes(&report.anomalies), vec!["dates_out_of_order"], "{:#?}", report.anomalies);
        let a = &report.anomalies[0];
        assert_eq!(a.severity, Severity::Warn);
        assert_eq!(a.message, "2 pair(s) of dates are out of order.");
        assert_eq!(a.details["pairs"], header_pairs());
        assert_eq!(report.max_severity, Some(Severity::Warn));
    }

    #[test]
    fn an_order_row_pair_from_the_header_bytes_reaches_the_decode_and_does_not_hold() {
        // The same request through `source_decode`, with the registration record's bytes set:
        // the specimen code at 148 to 152, the registered date at 126 (day, month, year low
        // byte, year high byte) and its time at 132 (minute, then hour).
        let mut input = header_fixture();
        let field = &mut input["rows"]["registration"][0]["REGDAT4_STATUS"];
        let mut bytes = crate::text::base64_decode(field.as_str().unwrap());
        for (offset, piece) in [(148, &b"FXSBL"[..]), (126, &[7u8, 3, 0xe3, 0x07][..]), (132, &[0, 8][..])] {
            bytes[offset..offset + piece.len()].copy_from_slice(piece);
        }
        *field = json!(b64(&bytes));
        let call = json!({
            "options": input["options"], "now": input["now"], "dictionaries": input["dictionaries"],
            "keys": [input["key"]], "rows": input["rows"], "twins": { "requests": [], "results": [] },
        });
        let out = crate::decode::source_decode(&call).unwrap();
        let g = &out["groups"][0];
        assert_eq!(g["held"], json!(false), "{g}");
        assert!(g.get("error").is_none(), "{g}");
        assert!(g["resources"].as_array().is_some_and(|r| !r.is_empty()), "{g}");
        assert_eq!(
            g["findings"],
            json!([{
                "class": "dates_out_of_order",
                "severity": "warn",
                "message": "2 pair(s) of dates are out of order.",
                "details": { "pairs": header_pairs() },
            }])
        );
    }

    #[test]
    fn a_request_with_one_date_or_none_gives_no_finding() {
        assert_eq!(pairs(&dated(None, None, None, None)), None);
        assert_eq!(pairs(&dated(None, None, Some("03/04/2019 10:00"), None)), None);
        let mut i = dated(None, None, None, None);
        i.order_rows = vec![row("FXP01", None, None), row("FXP02", at(3, 4, 10, 0), None)];
        assert_eq!(pairs(&i), None);
    }

    #[test]
    fn an_order_row_with_one_time_compares_only_what_is_set() {
        let mut i = dated(None, Some("03/04/2019 10:00"), None, None);
        i.order_rows = vec![row("FXP01", at(3, 4, 9, 0), None)];
        assert_eq!(pairs(&i), Some(json!([row_pair("specimen", "analysed", "03/04/2019 10:00", "2019-03-04T09:00:00", "FXP01")])));
        i.order_rows = vec![row("FXP01", None, at(3, 4, 9, 0))];
        assert_eq!(pairs(&i), Some(json!([row_pair("specimen", "authorised", "03/04/2019 10:00", "2019-03-04T09:00:00", "FXP01")])));
    }

    #[test]
    fn a_text_that_is_not_a_date_is_no_step() {
        let i = dated(None, Some("03/04/2019 10:00"), Some("zzz"), Some("03/03/2019 08:00"));
        assert_eq!(pairs(&i), Some(json!([pair("specimen", "registered", "03/04/2019 10:00", "03/03/2019 08:00")])));
    }

    #[test]
    fn the_dates_finding_comes_after_every_other_finding() {
        let mut i = dated(None, Some("03/04/2019 10:00"), Some("03/03/2019 09:00"), None);
        i.sex = Some("X".into());
        i.ordered_panels.push("PBL".into());
        assert_eq!(classes(&run(&i)), vec!["orphan_ordered_panel", "sex_code_invalid", "dates_out_of_order"]);
    }

    #[test]
    fn the_audit_reads_the_order_row_times_the_payload_prints() {
        use crate::dict::Dictionaries;
        use crate::options::parse_decode_options;
        use crate::payload::PayloadCtx;
        use crate::request::{decode_request, PageRows};
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        let mut times = 0;
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let fixture: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            let input = &fixture["input"];
            let opts = parse_decode_options(&input["options"]).unwrap();
            let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
            let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
            let req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
            let ctx = PayloadCtx { opts: &opts, cb: &cb, audit: None, now_iso: input["now"].as_str().unwrap() };
            let payload = crate::payload_results::to_payload(&req, &ctx);
            let printed: Vec<(Value, Value, Value)> = payload["lab_requests"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| (r["panel_code"]["concept_code"].clone(), r["analysis_at"].clone(), r["authorised_at"].clone()))
                .collect();
            let (kept, _) = supersede(flatten(&req, false), &req.test_orders, &run_keys(&req));
            let read: Vec<(Value, Value, Value)> = order_row_times(&req, &kept, opts.site)
                .iter()
                .map(|r| {
                    let t = |c: &Option<crate::dates::Civil>| c.as_ref().map_or(Value::Null, |c| Value::from(payload_time(c)));
                    (Value::from(r.test_code.as_str()), t(&r.analysed), t(&r.authorised))
                })
                .collect();
            assert_eq!(read, printed, "{}", path.display());
            times += read.iter().filter(|r| !r.1.is_null() || !r.2.is_null()).count();
        }
        assert!(times > 0, "no fixture has an order row with a time");
    }
}
