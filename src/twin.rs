//! The v1 twin of a source request: which v1 rows belong to it, and what shape they take.
//!
//! Ported from the toolchain's check: `compare/lab-number.ts` (the key), `openldr.ts:150-184`
//! (the request row and its panel codes), `openldr.ts:327-377` (point of care) and
//! `compare/result-mapping.ts:714-777` (the result rows). The toolchain read these rows with
//! SQL. Here the caller hands them over, so the matching and the order the SQL gave are done
//! in this file.
//!
//! A row is a JSON object as CE hands a row to a plugin. A column that is missing, or of a type
//! the toolchain's driver would not give, reads as null. Nothing here panics on any row.

use crate::observations::{js_string, parse_number};
use crate::sqlcmp::sql_key;
use crate::text::js_trim;
use serde_json::{json, Map, Number, Value};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// `normalizeLabNumber` (`lab-number.ts:10-29`), v1 side: the `RequestID` to look for. A lab
/// number that already starts with the prefix, in any case, is kept as typed. Otherwise the
/// prefix goes in front. None when the lab number is empty after a JavaScript trim.
pub fn twin_key(lab_no: &str, prefix: &str) -> Option<String> {
    let trimmed = js_trim(lab_no);
    if trimmed.is_empty() {
        return None;
    }
    if !prefix.is_empty() && trimmed.to_uppercase().starts_with(&prefix.to_uppercase()) {
        return Some(trimmed.to_string());
    }
    Some(format!("{prefix}{trimmed}"))
}

/// How `LIMSPointOfCareDesc` is laid out (`openldr.ts:327-343`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PocFormat {
    FacilityWard,
    DistrictFacilityWard,
}

/// Reads the site option `poc_format`. Left out, it is `facility_ward`.
pub fn parse_poc_format(s: Option<&str>) -> Result<PocFormat, String> {
    match s {
        None | Some("facility_ward") => Ok(PocFormat::FacilityWard),
        Some("district_facility_ward") => Ok(PocFormat::DistrictFacilityWard),
        Some(_) => Err("poc_format must be facility_ward or district_facility_ward".to_string()),
    }
}

/// `splitPointOfCare` (`openldr.ts:345-377`): facility, then ward. The district is not used by
/// the check, so it is not returned. Every `\x06` goes first. Parts are split on `~` and
/// trimmed. Extra parts rejoin into the ward.
pub fn split_point_of_care(text: Option<&str>, format: PocFormat) -> (Option<String>, Option<String>) {
    let Some(raw) = text else { return (None, None) };
    let cleaned = raw.replace('\u{6}', "");
    if js_trim(&cleaned).is_empty() {
        return (None, None);
    }
    let parts: Vec<&str> = cleaned.split('~').map(js_trim).collect();
    let non_empty = |s: &str| (!s.is_empty()).then(|| s.to_string());
    if parts.len() == 1 {
        return (non_empty(parts[0]), None);
    }
    let (facility, ward_from) = match format {
        PocFormat::DistrictFacilityWard => (parts[1], 2),
        PocFormat::FacilityWard => (parts[0], 1),
    };
    let ward = parts.get(ward_from..).filter(|p| !p.is_empty()).and_then(|p| non_empty(js_trim(&p.join("~"))));
    (non_empty(facility), ward)
}

/// One v1 `LabResults` row after `flattenV1` (`result-mapping.ts:37-73`, `:753-777`).
#[derive(Debug, Clone, PartialEq)]
pub struct V1Obs {
    pub panel_code: String,
    pub obr_set_id: Option<f64>,
    pub obx_set_id: Option<f64>,
    pub obx_sub_id: Option<f64>,
    pub param_code: String,
    pub param_desc: Option<String>,
    pub rpt_result: Option<String>,
    pub coded_value: Option<String>,
    pub result_type: Option<String>,
    pub abnormal_flag: Option<String>,
    pub rpt_range: Option<String>,
    pub si_value: Option<f64>,
    pub si_units: Option<String>,
}

/// The v1 side of one check: the lowest-order request row, every distinct panel code of the
/// request, and the result rows that are not placeholders.
#[derive(Debug, Clone)]
pub struct Twin<'a> {
    pub request: &'a Value,
    pub all_panel_codes: Vec<String>,
    pub observations: Vec<V1Obs>,
}

/// The key a row answers to: its `RequestID`, or `__key` when the row has no `RequestID` at all.
/// A `RequestID` that is null or not text matches nothing.
pub(crate) fn row_key(row: &Value) -> Option<&str> {
    match row.get("RequestID") {
        None => row.get("__key").and_then(Value::as_str),
        Some(v) => v.as_str(),
    }
}

/// A text column. Anything but text reads as null.
fn text_of<'a>(row: &'a Value, col: &str) -> Option<&'a str> {
    row.get(col).and_then(Value::as_str)
}

/// A number column. Anything but a number reads as null.
fn number_of(row: &Value, col: &str) -> Option<f64> {
    row.get(col).and_then(Value::as_f64)
}

/// `String(x ?? "")` for the columns the toolchain reads that way. Text and numbers print as
/// JavaScript prints them. Any other type reads as null, which gives "".
fn js_text_of(row: &Value, col: &str) -> String {
    match row.get(col) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.as_f64().map(js_string).unwrap_or_default(),
        _ => String::new(),
    }
}

/// The sort key of an integer column. SQL Server's `ORDER BY` puts NULL first, so a null or
/// wrong-typed value sorts first. It also keeps the order total, which Rust's sort needs.
fn order_key(row: &Value, col: &str) -> f64 {
    number_of(row, col).unwrap_or(f64::NEG_INFINITY)
}

/// Rows in the order of SQL `ORDER BY` on these columns. Rows that tie keep the order they came in.
fn sorted_by<'a>(rows: Vec<&'a Value>, cols: &[&str]) -> Vec<&'a Value> {
    let mut rows = rows;
    rows.sort_by(|a, b| {
        for c in cols {
            let ord = order_key(a, c).total_cmp(&order_key(b, c));
            if ord != Ordering::Equal {
                return ord;
            }
        }
        Ordering::Equal
    });
    rows
}

/// `isSiValuePlausible` (`result-mapping.ts:726-731`): finite, and from 1e-6 to 1e12.
fn si_plausible(v: Option<f64>) -> bool {
    v.is_some_and(|n| n.is_finite() && (1e-6..=1e12).contains(&n.abs()))
}

/// `isV1RowEmpty` (`result-mapping.ts:733-750`).
fn is_empty_row(row: &Value) -> bool {
    let rpt = text_of(row, "LIMSRptResult").map_or("", js_trim);
    let coded = text_of(row, "LIMSCodedValue").map_or("", js_trim);
    let si = number_of(row, "SIValue");
    if rpt.is_empty() && coded.is_empty() {
        return !si_plausible(si);
    }
    if coded.is_empty() && !rpt.is_empty() {
        if let Some(n) = parse_number(rpt) {
            if n.is_finite() && n == 0.0 && !si_plausible(si) {
                return true;
            }
        }
    }
    false
}

/// `flattenV1`: a row with no parameter code, or an empty row, is dropped. Each result row comes
/// with the request row it joined to; the panel code is that request row's `LIMSPanelCode`.
fn flatten_v1(rows: &[(&Value, &Value)]) -> Vec<V1Obs> {
    let mut out = Vec::new();
    for (row, req) in rows {
        let param_code = js_trim(&js_text_of(row, "LIMSObservationCode")).to_string();
        if param_code.is_empty() || is_empty_row(row) {
            continue;
        }
        let own = |col: &str| text_of(row, col).map(str::to_string);
        out.push(V1Obs {
            panel_code: js_trim(&js_text_of(req, "LIMSPanelCode")).to_string(),
            obr_set_id: number_of(row, "OBRSetID"),
            obx_set_id: number_of(row, "OBXSetID"),
            obx_sub_id: number_of(row, "OBXSubID"),
            param_code,
            param_desc: own("LIMSObservationDesc"),
            rpt_result: own("LIMSRptResult"),
            coded_value: own("LIMSCodedValue"),
            result_type: own("HL7ResultTypeCode"),
            abnormal_flag: own("HL7AbnormalFlagCodes"),
            rpt_range: own("LIMSRptRange"),
            si_value: number_of(row, "SIValue"),
            si_units: own("SIUnits"),
        });
    }
    out
}

/// The panel codes of the request rows (`openldr.ts:163-174`): not null, `String()`, trimmed,
/// not empty, first seen first, no repeats.
fn panel_codes(ordered: &[&Value]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for row in ordered {
        let code = js_trim(&js_text_of(row, "LIMSPanelCode")).to_string();
        if !code.is_empty() && !out.contains(&code) {
            out.push(code);
        }
    }
    out
}

/// The v1 rows of a page, grouped once by the key each row answers to. A row belongs to a key by
/// SQL Server's equality on its `RequestID`, so the group's key is `sql_key` of it. Each group
/// keeps its rows in arrival order. A row that answers to no key is in no group. The map is only
/// looked up by key, so its order never reaches the output.
pub struct TwinIndex<'a> {
    groups: BTreeMap<String, (Vec<&'a Value>, Vec<&'a Value>)>,
}

impl<'a> TwinIndex<'a> {
    pub fn new(requests: &'a [Value], results: &'a [Value]) -> Self {
        let mut groups: BTreeMap<String, (Vec<&'a Value>, Vec<&'a Value>)> = BTreeMap::new();
        for row in requests {
            if let Some(k) = row_key(row) {
                groups.entry(sql_key(k)).or_default().0.push(row);
            }
        }
        for row in results {
            if let Some(k) = row_key(row) {
                groups.entry(sql_key(k)).or_default().1.push(row);
            }
        }
        TwinIndex { groups }
    }

    /// The twin of `key`. A result row also needs a request row of the same `OBRSetID`, which
    /// gives it its panel code. None when no request row matches.
    pub fn find(&self, key: &str) -> Option<Twin<'a>> {
        let (own_requests, own_results) = self.groups.get(&sql_key(key))?;
        // `ORDER BY [OBRSetID]` (`openldr.ts:146`).
        let ordered = sorted_by(own_requests.clone(), &["OBRSetID"]);
        let request = *ordered.first()?;
        // `ORDER BY lr.[OBRSetID], lr.[OBXSetID], lr.[OBXSubID]` (`openldr.ts:290`).
        let result_rows = sorted_by(own_results.clone(), &["OBRSetID", "OBXSetID", "OBXSubID"]);
        // The query joins `LabResults` to `Requests` on `RequestID` and `OBRSetID` (`openldr.ts:280-292`).
        // The result row takes its panel from that request row. A result with no such request row is
        // dropped. v1 has a unique index on (RequestID, OBRSetID), so a result has at most one request
        // row. If a caller hands two, the first in arrival order is taken and the result is not doubled:
        // `ordered` is a stable sort by `OBRSetID`, so its first row of a number is the first to arrive.
        // NULL equals nothing in SQL, so a row with no numeric `OBRSetID` joins nothing.
        let joined: Vec<(&Value, &Value)> = result_rows
            .into_iter()
            .filter_map(|r| {
                let obr = number_of(r, "OBRSetID")?;
                let req = ordered.iter().copied().find(|q| number_of(q, "OBRSetID") == Some(obr))?;
                Some((r, req))
            })
            .collect();
        Some(Twin { request, all_panel_codes: panel_codes(&ordered), observations: flatten_v1(&joined) })
    }
}

/// Finds the twin of `key` among the v1 rows the caller handed over, as `TwinIndex::find` does.
/// For one request. A page builds one index and looks each key up in it.
pub fn find_twin<'a>(key: &str, requests: &'a [Value], results: &'a [Value]) -> Option<Twin<'a>> {
    TwinIndex::new(requests, results).find(key)
}

/// A number as JSON: a whole number prints without a decimal point. A number JSON cannot hold
/// is null.
fn num_json(n: Option<f64>) -> Value {
    match n {
        Some(x) if x.fract() == 0.0 && x.abs() < 9e15 => json!(x as i64),
        Some(x) => Number::from_f64(x).map_or(Value::Null, Value::Number),
        None => Value::Null,
    }
}

fn opt_json(s: &Option<String>) -> Value {
    s.as_ref().map_or(Value::Null, |v| json!(v))
}

impl V1Obs {
    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("panelCode".into(), json!(self.panel_code));
        m.insert("obrSetId".into(), num_json(self.obr_set_id));
        m.insert("obxSetId".into(), num_json(self.obx_set_id));
        m.insert("obxSubId".into(), num_json(self.obx_sub_id));
        m.insert("paramCode".into(), json!(self.param_code));
        m.insert("paramDesc".into(), opt_json(&self.param_desc));
        m.insert("rptResult".into(), opt_json(&self.rpt_result));
        m.insert("codedValue".into(), opt_json(&self.coded_value));
        m.insert("resultType".into(), opt_json(&self.result_type));
        m.insert("abnormalFlag".into(), opt_json(&self.abnormal_flag));
        m.insert("rptRange".into(), opt_json(&self.rpt_range));
        m.insert("siValue".into(), num_json(self.si_value));
        m.insert("siUnits".into(), opt_json(&self.si_units));
        Value::Object(m)
    }
}

impl Twin<'_> {
    /// The `expected.v1` object of a check fixture, for a twin that was found. Where there is no
    /// twin the toolchain writes `{ "found": false }` and nothing else.
    pub fn to_toolchain_json(&self, format: PocFormat) -> Value {
        let (facility, ward) = split_point_of_care(text_of(self.request, "LIMSPointOfCareDesc"), format);
        json!({
            "found": true,
            "all_panel_codes": self.all_panel_codes,
            "facility": facility,
            "ward": ward,
            "observations": self.observations.iter().map(V1Obs::to_json).collect::<Vec<_>>(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_twin_is_found_whatever_the_case_or_trailing_spaces() {
        let rows = [json!({ "__key": "tzdisa0000000001  ", "RequestID": "tzdisa0000000001  ", "OBRSetID": 1 })];
        assert!(find_twin("TZDISA0000000001", &rows, &[]).is_some());
    }

    #[test]
    fn a_twin_row_of_the_wrong_shape_reads_as_nulls_and_never_panics() {
        for bad in [json!(null), json!(7), json!([]), json!({ "RequestID": 5, "OBRSetID": "x", "LIMSPanelCode": [1] })] {
            let one = std::slice::from_ref(&bad);
            assert!(find_twin("K", one, one).is_none());
        }
    }

    #[test]
    fn the_lab_number_that_already_starts_with_the_prefix_is_kept_as_typed() {
        assert_eq!(twin_key("tzdisa00001", "TZDISA").as_deref(), Some("tzdisa00001"));
        assert_eq!(twin_key("0000000001", "TZDISA").as_deref(), Some("TZDISA0000000001"));
        assert_eq!(twin_key("   ", "TZDISA"), None);
    }

    // The expected values of the tests below were taken from the toolchain's own functions in
    // Node (normalizeLabNumber, splitPointOfCare, flattenV1) with TZ=UTC.

    #[test]
    fn a_twin_key_trims_and_puts_the_prefix_in_front() {
        assert_eq!(twin_key("  0001 ", "TZDISA").as_deref(), Some("TZDISA0001"));
        assert_eq!(twin_key("x", "").as_deref(), Some("x"));
        assert_eq!(twin_key("TZDIS", "TZDISA").as_deref(), Some("TZDISATZDIS"));
    }

    #[test]
    fn point_of_care_splits_as_the_toolchain_splits_it() {
        use PocFormat::{DistrictFacilityWard as D, FacilityWard as F};
        let own = |f: Option<&str>, w: Option<&str>| (f.map(String::from), w.map(String::from));
        let cases = [
            ("A~B", F, own(Some("A"), Some("B"))),
            ("A~B~C", D, own(Some("B"), Some("C"))),
            ("A~B", D, own(Some("B"), None)),
            ("a\u{6}b~c", F, own(Some("ab"), Some("c"))),
            ("  ", F, own(None, None)),
            ("~W", F, own(None, Some("W"))),
            ("A~", F, own(Some("A"), None)),
            ("A~B~C~D", F, own(Some("A"), Some("B~C~D"))),
            ("A~B~C~D", D, own(Some("B"), Some("C~D"))),
            ("\u{6}", F, own(None, None)),
            (" X ", D, own(Some("X"), None)),
            ("~~", D, own(None, None)),
            ("A~ ~C", D, own(None, Some("C"))),
        ];
        for (text, format, want) in cases {
            assert_eq!(split_point_of_care(Some(text), format), want, "{text:?} {format:?}");
        }
        assert_eq!(split_point_of_care(None, F), (None, None));
    }

    #[test]
    fn the_poc_format_defaults_and_refuses_other_names() {
        assert_eq!(parse_poc_format(None), Ok(PocFormat::FacilityWard));
        assert_eq!(parse_poc_format(Some("district_facility_ward")), Ok(PocFormat::DistrictFacilityWard));
        assert_eq!(
            parse_poc_format(Some("ward")),
            Err("poc_format must be facility_ward or district_facility_ward".to_string())
        );
    }

    #[test]
    fn placeholder_result_rows_are_dropped_and_a_number_panel_code_is_text() {
        let base = json!({ "RequestID": "K", "OBRSetID": 1, "OBXSetID": 1, "OBXSubID": 1, "LIMSPanelCode": " P1 ",
            "LIMSObservationCode": "C1", "LIMSRptResult": null, "LIMSCodedValue": null, "SIValue": null });
        let row = |patch: Value| {
            let mut r = base.clone();
            for (k, v) in patch.as_object().unwrap() {
                r[k] = v.clone();
            }
            r
        };
        let results = [
            row(json!({ "OBRSetID": 0, "LIMSRptResult": "1.5" })),
            row(json!({ "OBXSetID": 2, "LIMSRptResult": "0.00" })),
            row(json!({ "OBXSetID": 3, "LIMSRptResult": "0x0" })),
            row(json!({ "OBXSetID": 4, "SIValue": 1e13 })),
            row(json!({ "OBXSetID": 5, "SIValue": 2.5 })),
            row(json!({ "OBXSetID": 6, "LIMSObservationCode": "  ", "LIMSRptResult": "1" })),
            row(json!({ "OBXSetID": 7, "LIMSRptResult": "0.00", "SIValue": 3 })),
            row(json!({ "OBXSetID": 8, "LIMSRptResult": " ", "LIMSCodedValue": "X" })),
            row(json!({ "OBXSetID": 9, "SIValue": 1e-7 })),
            row(json!({ "OBXSetID": 10, "LIMSRptResult": "abc" })),
        ];
        let requests = [base.clone(), json!({ "RequestID": "K", "OBRSetID": 0, "LIMSPanelCode": 5 })];
        let twin = find_twin("K", &requests, &results).unwrap();
        let kept: Vec<(f64, &str)> =
            twin.observations.iter().map(|o| (o.obx_set_id.unwrap(), o.panel_code.as_str())).collect();
        assert_eq!(kept, [(1.0, "5"), (5.0, "P1"), (7.0, "P1"), (8.0, "P1"), (10.0, "P1")]);
    }

    #[test]
    fn the_lowest_order_row_wins_and_a_tie_keeps_arrival_order() {
        let requests = [
            json!({ "RequestID": "K", "OBRSetID": 2, "LIMSPanelCode": "B" }),
            json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": " A " }),
            json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "C" }),
            json!({ "RequestID": "K", "OBRSetID": 3, "LIMSPanelCode": "A" }),
            json!({ "RequestID": "OTHER", "OBRSetID": 0, "LIMSPanelCode": "Z" }),
        ];
        let twin = find_twin("k", &requests, &[]).unwrap();
        assert_eq!(twin.request["LIMSPanelCode"], json!(" A "));
        assert_eq!(twin.all_panel_codes, ["A", "C", "B"]);
    }

    #[test]
    fn a_row_with_no_request_id_answers_to_its_hidden_key_and_no_twin_is_none() {
        let rows = [json!({ "__key": "K", "OBRSetID": 1 }), json!({ "RequestID": null, "__key": "K2", "OBRSetID": 1 })];
        assert!(find_twin("K", &rows, &[]).is_some());
        assert!(find_twin("K2", &rows, &[]).is_none());
        assert!(find_twin("nope", &rows, &[]).is_none());
    }

    fn lr(req: &str, obr: i64, obx: i64) -> Value {
        json!({ "RequestID": req, "OBRSetID": obr, "OBXSetID": obx, "OBXSubID": 1, "LIMSObservationCode": "C",
            "LIMSRptResult": "1.5" })
    }

    #[test]
    fn a_result_with_no_order_row_is_dropped() {
        let requests = [json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "A" })];
        let results = [lr("K", 1, 1), lr("K", 2, 1)];
        let twin = find_twin("K", &requests, &results).unwrap();
        assert_eq!(twin.observations.len(), 1);
        assert_eq!(twin.observations[0].obr_set_id, Some(1.0));
    }

    #[test]
    fn each_result_takes_the_panel_of_its_own_order_row() {
        let requests = [
            json!({ "RequestID": "K", "OBRSetID": 2, "LIMSPanelCode": " B " }),
            json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "A" }),
        ];
        let results = [lr("K", 2, 1), lr("K", 1, 1), lr("K", 1, 2)];
        let twin = find_twin("K", &requests, &results).unwrap();
        let seen: Vec<(f64, &str)> =
            twin.observations.iter().map(|o| (o.obr_set_id.unwrap(), o.panel_code.as_str())).collect();
        assert_eq!(seen, [(1.0, "A"), (1.0, "A"), (2.0, "B")]);
    }

    #[test]
    fn two_order_rows_with_one_number_give_the_first_and_never_double_a_result() {
        let requests = [
            json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "FIRST" }),
            json!({ "RequestID": "K", "OBRSetID": 1.0, "LIMSPanelCode": "SECOND" }),
        ];
        let results = [lr("K", 1, 1)];
        let twin = find_twin("K", &requests, &results).unwrap();
        assert_eq!(twin.observations.len(), 1);
        assert_eq!(twin.observations[0].panel_code, "FIRST");
    }

    #[test]
    fn a_result_row_of_another_request_is_not_taken() {
        let requests = [json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "A" })];
        let results = [lr("K", 1, 1), lr("OTHER", 1, 2)];
        let twin = find_twin("K", &requests, &results).unwrap();
        assert_eq!(twin.observations.len(), 1);
    }

    #[test]
    fn a_result_row_differing_only_in_case_or_trailing_spaces_is_taken() {
        let requests = [json!({ "RequestID": "K", "OBRSetID": 1, "LIMSPanelCode": "A" })];
        let results = [lr("k  ", 1, 1)];
        let twin = find_twin("K", &requests, &results).unwrap();
        assert_eq!(twin.observations.len(), 1);
    }

    /// A twin as plain values, so two twins found from different lists can be compared.
    fn plain(t: &Twin) -> Value {
        json!({ "request": t.request, "codes": t.all_panel_codes,
            "obs": t.observations.iter().map(V1Obs::to_json).collect::<Vec<_>>() })
    }

    #[test]
    fn a_page_index_gives_the_same_twins_as_one_request_at_a_time() {
        let a_req = [
            json!({ "RequestID": "A", "OBRSetID": 2, "LIMSPanelCode": "A2" }),
            json!({ "RequestID": "a ", "OBRSetID": 1, "LIMSPanelCode": "A1" }),
        ];
        let b_req = [
            json!({ "RequestID": "B", "OBRSetID": 1, "LIMSPanelCode": "B1" }),
            json!({ "RequestID": "B", "OBRSetID": 1, "LIMSPanelCode": "B1-SECOND" }),
        ];
        let a_res = [lr("A", 2, 1), lr("a", 1, 2), lr("A  ", 1, 1), lr("A", 3, 1)];
        let b_res = [lr("B", 1, 2), lr("b", 1, 1)];
        // The page interleaves the two requests in both lists.
        let requests = [b_req[0].clone(), a_req[0].clone(), b_req[1].clone(), a_req[1].clone(), json!(5)];
        let results =
            [a_res[0].clone(), b_res[0].clone(), a_res[1].clone(), b_res[1].clone(), a_res[2].clone(), a_res[3].clone()];
        let index = TwinIndex::new(&requests, &results);
        for (key, own_req, own_res) in [("A", &a_req[..], &a_res[..]), ("B", &b_req[..], &b_res[..])] {
            let alone = find_twin(key, own_req, own_res).unwrap();
            let paged = index.find(key).unwrap();
            assert_eq!(plain(&paged), plain(&alone), "{key}");
            assert_eq!(plain(&find_twin(key, &requests, &results).unwrap()), plain(&alone), "{key}");
        }
        assert_eq!(index.find("a").unwrap().all_panel_codes, ["A1", "A2"]);
        assert_eq!(index.find("B").unwrap().observations.len(), 2);
        assert!(index.find("C").is_none());
    }

    #[test]
    fn a_null_order_column_sorts_first_as_sql_server_sorts_null() {
        let requests = [
            json!({ "RequestID": "K", "OBRSetID": 2, "LIMSPanelCode": "B" }),
            json!({ "RequestID": "K", "OBRSetID": null, "LIMSPanelCode": "N" }),
        ];
        let twin = find_twin("K", &requests, &[]).unwrap();
        assert_eq!(twin.request["LIMSPanelCode"], json!("N"));
    }
}
