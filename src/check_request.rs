//! The request level of the check: 13 fields of a decoded request, each compared with its v1
//! counterpart. Port of `compare/mapping.ts:88-215` (the fields) and `compare/diff.ts` (how
//! candidates are tried and what is kept). The toolchain's reading of each rule is the
//! reference, where the map and its own comments say otherwise.

use crate::check_cmp::{
    datetime, facility_name, icd10, is_empty, loose_yen_and_spaces, output_reason, string_ci, string_ci_loose, string_ci_strip_v1_prefix,
    ward, Cell, Outcome, Status,
};
use crate::observations::js_string;
use crate::request::Request;
use crate::twin::{split_point_of_care, PocFormat, Twin};
use serde_json::{json, Map, Number, Value};

/// The 19 values the check reads from a request. `Facility.Code ?? null` and the rest of
/// `mapping.ts`'s `getDisa` calls read these and nothing else.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SourceFields {
    pub facility_code: Option<String>,
    pub facility_name: Option<String>,
    pub ward: Option<String>,
    pub ward_resolved: Option<String>,
    /// `String(TestOrders[0])`, or none when there is no order.
    pub first_panel: Option<String>,
    /// The orders after the first, in the request's order (`TestOrders[1..]`). Candidates of
    /// `panel_code` after the first panel, which the old tool did not have.
    pub other_panels: Vec<String>,
    pub specimen: Option<String>,
    pub taken: Option<String>,
    pub collected: Option<String>,
    pub received_in_lab: Option<String>,
    pub registered: Option<String>,
    pub priority: Option<String>,
    pub sex: Option<String>,
    pub icd10: Option<String>,
    pub therapy: Option<String>,
    pub therapy_text: Option<String>,
    pub notes: Option<String>,
    pub notes_text: Option<String>,
    pub clinical_diagnosis: Option<String>,
    pub clinical_diagnosis_text: Option<String>,
    /// The frame 11 text, only when it is clinical information, and the frame 12 text beside it
    /// when not blank (`Request::frame_11_clinical`). Two more candidates of `clinical_info`, after
    /// the old tool's four. The old tool's request JSON has neither, so they read as none there.
    pub frame_11_clinical: Option<String>,
    pub frame_12_clinical: Option<String>,
}

impl SourceFields {
    pub fn from_request(r: &Request) -> Self {
        SourceFields {
            facility_code: Some(r.facility.code.clone()),
            facility_name: Some(r.facility.name.clone()),
            ward: r.ward_clinic.clone(),
            ward_resolved: r.ward_resolved.clone(),
            first_panel: r.test_orders.first().cloned(),
            other_panels: r.test_orders.iter().skip(1).cloned().collect(),
            specimen: r.specimen.clone(),
            taken: r.taken.clone(),
            collected: r.collected.clone(),
            received_in_lab: r.received_in_lab.clone(),
            registered: r.registered.clone(),
            priority: r.priority.clone(),
            sex: r.sex.clone(),
            icd10: r.icd10.clone(),
            therapy: r.therapy.clone(),
            therapy_text: r.therapy_text.clone(),
            notes: r.notes.clone(),
            notes_text: r.notes_text.clone(),
            clinical_diagnosis: r.clinical_diagnosis.clone(),
            clinical_diagnosis_text: r.clinical_diagnosis_text.clone(),
            frame_11_clinical: r.frame_11_clinical.clone(),
            frame_12_clinical: r.frame_12_clinical.clone(),
        }
    }

    /// Reads the toolchain's request JSON (`Request::to_toolchain_json`). A missing or non-text
    /// value reads as none, as `?? null` would give for a missing one.
    pub fn from_toolchain_json(v: &Value) -> Self {
        let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
        let facility = |k: &str| v.get("Facility").and_then(|f| f.get(k)).and_then(Value::as_str).map(str::to_string);
        SourceFields {
            facility_code: facility("Code"),
            facility_name: facility("FacilityName"),
            ward: text("WardClinic"),
            ward_resolved: text("WardClinicResolved"),
            first_panel: v.get("TestOrders").and_then(|t| t.get(0)).and_then(js_string_of),
            other_panels: match v.get("TestOrders") {
                Some(Value::Array(list)) => list.iter().skip(1).filter_map(js_string_of).collect(),
                _ => Vec::new(),
            },
            specimen: text("Specimen"),
            taken: text("TakenDateTime"),
            collected: text("CollectedDateTime"),
            received_in_lab: text("ReceivedInLabDateTime"),
            registered: text("RegisteredDateTime"),
            priority: text("Priority"),
            sex: text("Sex"),
            icd10: text("ICD10"),
            therapy: text("Therapy"),
            therapy_text: text("TherapyText"),
            notes: text("Notes"),
            notes_text: text("NotesText"),
            clinical_diagnosis: text("ClinicalDiagnosis"),
            clinical_diagnosis_text: text("ClinicalDiagnosisText"),
            frame_11_clinical: None,
            frame_12_clinical: None,
        }
    }
}

/// `String(x)` of a JSON value, for `String(TestOrders[0])`.
fn js_string_of(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => n.as_f64().map(js_string),
        Value::Bool(b) => Some(b.to_string()),
        Value::Null => Some("null".to_string()),
        _ => None,
    }
}

/// One of the 13 rows. `v1_is_date` marks a v1 value that came from a datetime column, which
/// the toolchain holds as a `Date` and prints with `toISOString`.
#[derive(Clone, Debug, PartialEq)]
pub struct FieldRow {
    pub field: &'static str,
    pub status: Status,
    pub source: Cell,
    pub v1: Cell,
    pub v1_is_date: bool,
    pub reason: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Summary {
    pub total: usize,
    pub matched: usize,
    pub mismatch: usize,
    pub only_source: usize,
    pub only_v1: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RequestDiff {
    pub fields: Vec<FieldRow>,
    pub summary: Summary,
}

/// A row for the plugin's caller: the source system is called `source`.
#[derive(Clone, Debug, PartialEq)]
pub struct OutputField {
    pub field: &'static str,
    pub status: &'static str,
    pub source: Value,
    pub v1: Value,
    pub reason: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Copy)]
enum Rule {
    FacilityCode,
    FacilityName,
    Ward,
    StringCi,
    Datetime,
    Icd10,
    Loose,
}

impl Rule {
    fn apply(self, source: &Cell, v1: &Cell) -> Outcome {
        match self {
            // `mapping.ts:91-98`: v1 prepends "DISA" to a facility code.
            Rule::FacilityCode => string_ci_strip_v1_prefix("DISA")(source, v1),
            Rule::FacilityName => facility_name(source, v1),
            Rule::Ward => ward(source, v1),
            Rule::StringCi => string_ci(source, v1),
            Rule::Datetime => datetime(source, v1),
            Rule::Icd10 => icd10(source, v1),
            Rule::Loose => string_ci_loose(source, v1),
        }
    }
}

/// One `FieldDef` (`mapping.ts:20-45`) with its candidates already read.
struct Def {
    field: &'static str,
    rule: Rule,
    source: Vec<Cell>,
    v1: Vec<Cell>,
    v1_is_date: bool,
    allow_source_empty: bool,
    /// The source candidates from this index on are the plugin's own, which the old tool did not
    /// have. A match on one is noted as a `registration text` fallback.
    own_from: usize,
}

/// The label of a source fallback the old tool did not have. It never names the source system.
const OWN_FALLBACK: &str = "registration text";

fn cell_of(v: &Option<String>) -> Cell {
    v.as_ref().map_or(Cell::Null, |s| Cell::Text(s.clone()))
}

/// A v1 column. Text and numbers read as they are; anything else, or no such column, as null.
fn v1_cell(row: &Value, col: &str) -> Cell {
    match row.get(col) {
        Some(Value::String(s)) => Cell::Text(s.clone()),
        Some(Value::Number(n)) => n.as_f64().map_or(Cell::Null, Cell::Number),
        _ => Cell::Null,
    }
}

/// `getRequestFields` (`mapping.ts:88-215`), in its order.
fn defs(src: &SourceFields, twin: &Twin, format: PocFormat) -> Vec<Def> {
    let row = twin.request;
    let (poc_facility, poc_ward) = split_point_of_care(row.get("LIMSPointOfCareDesc").and_then(Value::as_str), format);
    let one = |c: &Option<String>| vec![cell_of(c)];
    let many = |cs: &[&Option<String>]| cs.iter().map(|c| cell_of(c)).collect::<Vec<_>>();
    let def = |field, rule, source, v1: Vec<Cell>, v1_is_date, allow_source_empty| Def { field, rule, source, v1, v1_is_date, allow_source_empty, own_from: usize::MAX };
    let col = |c: &str| vec![v1_cell(row, c)];
    // `WardClinicResolved ?? WardClinic` (`mapping.ts:127`).
    let ward_source = src.ward_resolved.clone().or_else(|| src.ward.clone());
    vec![
        def("facility_code", Rule::FacilityCode, one(&src.facility_code), col("RequestingFacilityCode"), false, false),
        def("facility_name", Rule::FacilityName, one(&src.facility_name), vec![cell_of(&poc_facility)], false, false),
        def("ward", Rule::Ward, one(&ward_source), vec![cell_of(&poc_ward)], false, false),
        // v1 splits a panel into one order row per sub-test: every code is a candidate (`:129-139`).
        // The first panel is compared first, as the old tool does; only where it meets none of
        // v1's codes are the source's other panels tried, in the request's order (catalogue A24).
        def("panel_code", Rule::StringCi, panels(src), twin.all_panel_codes.iter().map(|c| Cell::Text(c.clone())).collect(), false, false),
        def("specimen_code", Rule::StringCi, one(&src.specimen), col("LIMSSpecimenSourceCode"), false, false),
        def("taken_at", Rule::Datetime, many(&[&src.taken, &src.collected]), col("SpecimenDateTime"), true, false),
        def("collected_at", Rule::Datetime, many(&[&src.collected, &src.taken]), col("SpecimenDateTime"), true, false),
        def("received_at", Rule::Datetime, many(&[&src.received_in_lab, &src.registered]), col("ReceivedDateTime"), true, true),
        def("priority", Rule::StringCi, one(&src.priority), col("HL7PriorityCode"), false, false),
        def("sex", Rule::StringCi, one(&src.sex), col("HL7SexCode"), false, false),
        def("icd10", Rule::Icd10, one(&src.icd10), col("ICD10ClinicalInfoCodes"), false, false),
        def("therapy", Rule::StringCi, many(&[&src.therapy, &src.therapy_text]), col("Therapy"), false, false),
        clinical_info(src, def("clinical_info", Rule::Loose, many(&[&src.notes, &src.notes_text, &src.clinical_diagnosis, &src.clinical_diagnosis_text]), col("ClinicalInfo"), false, false)),
    ]
}

/// The source candidates of `panel_code`: the first panel, then the other orders. A match on a
/// later one is noted as a source fallback, as the old tool notes a later candidate of its own.
fn panels(src: &SourceFields) -> Vec<Cell> {
    let mut out = vec![cell_of(&src.first_panel)];
    out.extend(src.other_panels.iter().map(|p| Cell::Text(p.clone())));
    out
}

/// `clinical_info` with the old tool's four candidates, then, only where frame 11 is clinical
/// information, the frame 11 text and the frame 12 text beside it (when not blank), each on its
/// own. v1 may hold both frames' texts joined another way, or one of them alone.
fn clinical_info(src: &SourceFields, mut def: Def) -> Def {
    if let Some(f11) = &src.frame_11_clinical {
        def.own_from = def.source.len();
        def.source.push(Cell::Text(f11.clone()));
        if let Some(f12) = &src.frame_12_clinical {
            def.source.push(Cell::Text(f12.clone()));
        }
    }
    def
}

/// Not the tool's (catalogue A25). The first pair of `def`, source candidate by source candidate,
/// that `loose_yen_and_spaces` makes a match: its answer and the two indexes.
fn yen_and_spaces_pair(def: &Def) -> Option<(Outcome, usize, usize)> {
    def.source.iter().enumerate().find_map(|(i, s)| def.v1.iter().enumerate().find_map(|(j, v)| loose_yen_and_spaces(s, v).map(|o| (o, i, j))))
}

/// `diffRecord` (`diff.ts:36-115`). For each field, pair (0,0) is tried first. Then every other
/// pair, source candidate by source candidate, until one matches. The loop checks for a match
/// only after finishing a source candidate's v1 candidates, so when pair (0,0) already matches, a
/// later v1 candidate that also matches still replaces it. The printed values are the pair that
/// was kept: the first pair, unless a later one matched.
pub fn diff_record(src: &SourceFields, twin: &Twin, format: PocFormat) -> RequestDiff {
    let mut fields = Vec::new();
    let mut summary = Summary::default();
    for def in defs(src, twin, format) {
        let first = |cs: &Vec<Cell>| cs.first().cloned().unwrap_or(Cell::Null);
        let mut result = def.rule.apply(&first(&def.source), &first(&def.v1));
        let (mut chosen_source, mut chosen_v1) = (first(&def.source), first(&def.v1));
        let (mut source_fallback, mut v1_fallback, mut own) = (false, false, false);
        'outer: for (i, s) in def.source.iter().enumerate() {
            for (j, v) in def.v1.iter().enumerate() {
                if i == 0 && j == 0 {
                    continue;
                }
                let alt = def.rule.apply(s, v);
                if alt.status == Status::Match {
                    result = alt;
                    chosen_source = s.clone();
                    chosen_v1 = v.clone();
                    source_fallback = i > 0;
                    v1_fallback = j > 0;
                    own = i >= def.own_from;
                    break 'outer;
                }
            }
            if result.status == Status::Match {
                break;
            }
        }
        // Not the tool's (catalogue A25): a loose field (`clinical_info`) that no pair matched is
        // tried again pair by pair in the same order, v1's yen sign read as a backslash and runs of
        // spaces as one. Only a match is taken, so a field that matched as stored is untouched.
        if result.status != Status::Match && matches!(def.rule, Rule::Loose) {
            if let Some((alt, i, j)) = yen_and_spaces_pair(&def) {
                result = alt;
                chosen_source = def.source[i].clone();
                chosen_v1 = def.v1[j].clone();
                source_fallback = i > 0;
                v1_fallback = j > 0;
                own = i >= def.own_from;
            }
        }
        // `diff.ts:80-93`: the comment says every source candidate, the code looks at the first.
        if def.allow_source_empty && result.status == Status::OnlyV1 && def.source.first().is_none_or(is_empty) {
            result = Outcome { status: Status::Match, reason: Some("DISA has no source for this field; v1-only value not gated".to_string()) };
        }
        summary.total += 1;
        match result.status {
            Status::Match => summary.matched += 1,
            Status::Mismatch => summary.mismatch += 1,
            Status::OnlySource => summary.only_source += 1,
            Status::OnlyV1 => summary.only_v1 += 1,
        }
        let note = (source_fallback || v1_fallback).then(|| {
            let source = if own { OWN_FALLBACK } else { "DISA" };
            let sides: Vec<&str> = [(source_fallback, source), (v1_fallback, "v1")].iter().filter(|(on, _)| *on).map(|(_, n)| *n).collect();
            format!("matched via {} fallback candidate", sides.join(" + "))
        });
        fields.push(FieldRow {
            field: def.field,
            status: result.status,
            source: chosen_source,
            v1: chosen_v1,
            v1_is_date: def.v1_is_date,
            reason: result.reason,
            note,
        });
    }
    RequestDiff { fields, summary }
}

/// A compared value as JSON. A v1 datetime is a `Date` in the toolchain and prints as
/// `toISOString`: the stored text with `Z`.
fn cell_json(c: &Cell, v1_date: bool) -> Value {
    match c {
        Cell::Null => Value::Null,
        Cell::Text(s) if v1_date => Value::String(format!("{s}Z")),
        Cell::Text(s) => Value::String(s.clone()),
        Cell::Number(n) if n.fract() == 0.0 && n.abs() < 9e15 => json!(*n as i64),
        Cell::Number(n) => Number::from_f64(*n).map_or(Value::Null, Value::Number),
    }
}

impl RequestDiff {
    /// `isPerfectMatch` (`diff.ts:117-119`): `only_source` fails here.
    pub fn passed(&self) -> bool {
        self.summary.mismatch == 0 && self.summary.only_source == 0 && self.summary.only_v1 == 0
    }

    /// The toolchain's `DiffResult`.
    pub fn to_toolchain_json(&self) -> Value {
        let fields: Vec<Value> = self
            .fields
            .iter()
            .map(|f| {
                let mut m = Map::new();
                m.insert("field".into(), json!(f.field));
                m.insert("status".into(), json!(f.status.toolchain()));
                m.insert("disa".into(), cell_json(&f.source, false));
                m.insert("openldr_v1".into(), cell_json(&f.v1, f.v1_is_date));
                if let Some(r) = &f.reason {
                    m.insert("reason".into(), json!(r));
                }
                if let Some(n) = &f.note {
                    m.insert("note".into(), json!(n));
                }
                Value::Object(m)
            })
            .collect();
        let s = &self.summary;
        json!({
            "fields": fields,
            "summary": { "total": s.total, "match": s.matched, "mismatch": s.mismatch, "only_disa": s.only_source, "only_v1": s.only_v1 },
        })
    }

    /// Each row as the plugin's caller sees it. The source system's name is `source`.
    pub fn output_fields(&self) -> Vec<OutputField> {
        self.fields
            .iter()
            .map(|f| OutputField {
                field: f.field,
                status: f.status.output(),
                source: cell_json(&f.source, false),
                v1: cell_json(&f.v1, f.v1_is_date),
                reason: f.reason.as_deref().map(output_reason),
                note: f.note.as_deref().map(output_reason),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dict::Dictionaries;
    use crate::request::{decode_request, PageRows};
    use crate::twin::{PocFormat, Twin};
    use serde_json::{json, Value};
    use std::fs;
    use std::path::PathBuf;

    /// The 50 normal fixtures: the tool's request JSON must read the same as the decoded request.
    #[test]
    fn source_fields_agree_on_every_fixture() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures");
        let mut names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("json"))
            .filter_map(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
            .collect();
        names.sort();
        assert!(names.len() >= 50, "only {} normal fixtures", names.len());
        let mut failures = Vec::new();
        for name in &names {
            let f: Value = serde_json::from_str(&fs::read_to_string(dir.join(format!("{name}.json"))).unwrap()).unwrap();
            let input = &f["input"];
            let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
            let req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
            let want = SourceFields::from_toolchain_json(&crate::fixture_overrides::expected(name, "request", &f));
            let got = SourceFields::from_request(&req);
            if want != got {
                failures.push(format!("{name}:\n  tool: {want:?}\n  rust: {got:?}"));
            }
        }
        assert!(failures.is_empty(), "{} of {} differ:\n{}", failures.len(), names.len(), failures.join("\n"));
    }

    fn base_source() -> SourceFields {
        let s = |v: &str| Some(v.to_string());
        SourceFields {
            facility_code: s("FX001"),
            facility_name: s("Fake clinic"),
            ward: s("W1"),
            first_panel: s("A"),
            specimen: s("S1"),
            taken: s("03/04/2019 07:00"),
            collected: s("03/04/2019 07:00"),
            received_in_lab: s("03/05/2019 09:20"),
            priority: s("R"),
            sex: s("F"),
            ..SourceFields::default()
        }
    }

    fn base_row() -> Value {
        json!({
            "RequestingFacilityCode": "FX001", "LIMSPointOfCareDesc": "Fake clinic~W1",
            "LIMSSpecimenSourceCode": "S1", "SpecimenDateTime": "2019-03-04T07:00:00.000",
            "ReceivedDateTime": "2019-03-05T09:20:00.000", "HL7PriorityCode": "R", "HL7SexCode": "F",
            "ICD10ClinicalInfoCodes": null, "Therapy": null, "ClinicalInfo": null,
        })
    }

    fn run(src: &SourceFields, panels: &[&str], row: &Value) -> Value {
        let twin = Twin { request: row, all_panel_codes: panels.iter().map(|p| p.to_string()).collect(), observations: vec![] };
        diff_record(src, &twin, PocFormat::FacilityWard).to_toolchain_json()
    }

    fn field(diff: &Value, name: &str) -> Value {
        diff["fields"].as_array().unwrap().iter().find(|f| f["field"] == name).unwrap().clone()
    }

    // The expected values of the next tests are the output of `diffRecord` in the toolchain, run
    // by the throwaway script recorded in task-4-node-cases.txt.

    #[test]
    fn a_later_v1_candidate_that_also_matches_replaces_the_first() {
        let d = run(&base_source(), &["A", "a"], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"match","disa":"A","openldr_v1":"a","note":"matched via v1 fallback candidate"}));
    }

    #[test]
    fn a_second_v1_candidate_can_match() {
        let d = run(&base_source(), &["B", "a"], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"match","disa":"A","openldr_v1":"a","note":"matched via v1 fallback candidate"}));
    }

    #[test]
    fn no_pair_matching_keeps_the_first_pair() {
        let d = run(&base_source(), &["B", "C"], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"mismatch","disa":"A","openldr_v1":"B","reason":"string differs"}));
        assert_eq!(d["summary"], json!({"total":13,"match":12,"mismatch":1,"only_disa":0,"only_v1":0}));
    }

    #[test]
    fn no_v1_candidates_print_null() {
        let d = run(&base_source(), &[], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"only_disa","disa":"A","openldr_v1":null}));
        assert_eq!(d["summary"], json!({"total":13,"match":12,"mismatch":0,"only_disa":1,"only_v1":0}));
    }

    // ---- panel-among-source-panels ----
    //
    // The source's panels are its `TestOrders`, in the request's order. Each expected row is worked
    // out by hand from the loop of `diff_record`: pair (0,0) first; then, source candidate by source
    // candidate, each v1 candidate, the first match kept; `string_ci` is equal after a trim and
    // lower-casing. Rows marked "as today" were pinned by running the code before the fix
    // (task-3-red-rust.txt).

    /// `base_source` with the source's panels `panels`, read as the tool's request JSON gives them.
    fn with_panels(panels: &[&str]) -> SourceFields {
        let b = base_source();
        let v = json!({
            "Facility": { "Code": b.facility_code, "FacilityName": b.facility_name },
            "WardClinic": b.ward, "TestOrders": panels, "Specimen": b.specimen, "TakenDateTime": b.taken,
            "CollectedDateTime": b.collected, "ReceivedInLabDateTime": b.received_in_lab, "Priority": b.priority, "Sex": b.sex,
        });
        SourceFields::from_toolchain_json(&v)
    }

    fn all_match() -> Value {
        serde_json::from_str(ALL_MATCH).unwrap()
    }

    #[test]
    fn the_first_panel_in_v1_matches_as_today() {
        let d = run(&with_panels(&["A", "B"]), &["a", "b"], &base_row());
        // As today: pair (0,0) `A` with `a` matches, `A` against `b` does not replace it.
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"match","disa":"A","openldr_v1":"a"}));
        assert_eq!(d["summary"], all_match());
        // Byte for byte the output of the first panel alone.
        let alone = run(&with_panels(&["A"]), &["a", "b"], &base_row());
        assert_eq!(serde_json::to_string(&d).unwrap(), serde_json::to_string(&alone).unwrap());
    }

    #[test]
    fn a_later_panel_in_v1_matches() {
        let d = run(&with_panels(&["A", "B", "C"]), &["b", "c"], &base_row());
        // `A` meets neither `b` nor `c`; `B` meets `b`, the first v1 candidate, so only the source
        // side fell back.
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"match","disa":"B","openldr_v1":"b","note":"matched via DISA fallback candidate"}));
        assert_eq!(d["summary"], all_match());
    }

    #[test]
    fn no_panel_in_v1_is_a_mismatch_on_the_first() {
        let d = run(&with_panels(&["A", "B"]), &["x"], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"mismatch","disa":"A","openldr_v1":"x","reason":"string differs"}));
        assert_eq!(d["summary"], json!({"total":13,"match":12,"mismatch":1,"only_disa":0,"only_v1":0}));
    }

    #[test]
    fn no_v1_panel_is_only_in_the_source() {
        let d = run(&with_panels(&["A", "B"]), &[], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"only_disa","disa":"A","openldr_v1":null}));
        assert_eq!(d["summary"], json!({"total":13,"match":12,"mismatch":0,"only_disa":1,"only_v1":0}));
    }

    #[test]
    fn no_source_panel_is_as_today() {
        let s = with_panels(&[]);
        let d = run(&s, &["x"], &base_row());
        // As today: no order is a null first panel, only in v1.
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"only_v1","disa":null,"openldr_v1":"x"}));
        assert_eq!(d["summary"], json!({"total":13,"match":12,"mismatch":0,"only_disa":0,"only_v1":1}));
    }

    #[test]
    fn the_source_order_decides_and_the_v1_candidate_is_the_one_that_matched() {
        // `A` meets neither; `B` is tried against `c` then `b`, and meets `b`, the second v1
        // candidate. `C` is never tried, though it would meet `c` first.
        let d = run(&with_panels(&["A", "B", "C"]), &["c", "b"], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"match","disa":"B","openldr_v1":"b","note":"matched via DISA + v1 fallback candidate"}));
        assert_eq!(d["summary"], all_match());
        // Only the third panel is in v1.
        let d = run(&with_panels(&["A", "B", "C"]), &["x", "C"], &base_row());
        assert_eq!(field(&d, "panel_code"), json!({"field":"panel_code","status":"match","disa":"C","openldr_v1":"C","note":"matched via DISA + v1 fallback candidate"}));
    }

    /// The output fields keep the note, with the source system's name replaced. The plugin's JSON
    /// drops it later (`field_json` in `src/check.rs`), which this test does not reach.
    #[test]
    fn a_later_panel_reaches_the_output_fields_with_its_note_naming_the_source() {
        let row = base_row();
        let codes = vec!["b".to_string()];
        let twin = Twin { request: &row, all_panel_codes: codes, observations: vec![] };
        let diff = diff_record(&with_panels(&["A", "B"]), &twin, PocFormat::FacilityWard);
        assert!(diff.passed());
        let out = diff.output_fields();
        let panel = out.iter().find(|f| f.field == "panel_code").unwrap();
        assert_eq!((panel.status, &panel.source, &panel.v1), ("match", &json!("B"), &json!("b")));
        assert_eq!(panel.note.as_deref(), Some("matched via source fallback candidate"));
        assert_eq!(panel.reason, None);
    }

    #[test]
    fn the_panels_read_from_the_tool_json_are_its_test_orders_in_order() {
        assert_eq!(with_panels(&["A"]), base_source());
        let s = with_panels(&["A", "B", "C"]);
        assert_eq!(s.first_panel.as_deref(), Some("A"));
        assert_eq!(with_panels(&[]).first_panel, None);
    }

    #[test]
    fn received_at_checks_only_the_first_candidate_for_empty() {
        let mut s = base_source();
        s.received_in_lab = None;
        s.registered = Some("03/09/2019 01:00".to_string());
        let d = run(&s, &["A"], &base_row());
        assert_eq!(field(&d, "received_at"), json!({"field":"received_at","status":"match","disa":null,"openldr_v1":"2019-03-05T09:20:00.000Z","reason":"DISA has no source for this field; v1-only value not gated"}));
        s.received_in_lab = Some(String::new());
        s.registered = None;
        let d = run(&s, &["A"], &base_row());
        assert_eq!(field(&d, "received_at"), json!({"field":"received_at","status":"match","disa":"","openldr_v1":"2019-03-05T09:20:00.000Z","reason":"DISA has no source for this field; v1-only value not gated"}));
    }

    #[test]
    fn a_collected_date_with_no_time_matches_v1_midnight_of_the_same_day_only() {
        let mut s = base_source();
        s.collected = Some("03/04/2019".to_string());
        let mut row = base_row();
        row["SpecimenDateTime"] = json!("2019-03-04T00:00:00.000");
        let d = run(&s, &["A"], &row);
        assert_eq!(field(&d, "collected_at"), json!({"field":"collected_at","status":"match","disa":"03/04/2019","openldr_v1":"2019-03-04T00:00:00.000Z"}));
        // The verdict is the one the same date at 00:00 gave before.
        s.collected = Some("03/04/2019 00:00".to_string());
        assert_eq!(field(&run(&s, &["A"], &row), "collected_at")["status"], json!("match"));
        s.collected = Some("03/04/2019".to_string());
        row["SpecimenDateTime"] = json!("2019-03-05T00:00:00.000");
        let d = run(&s, &["A"], &row);
        assert_eq!(
            field(&d, "collected_at"),
            json!({"field":"collected_at","status":"mismatch","disa":"03/04/2019","openldr_v1":"2019-03-05T00:00:00.000Z","reason":"wall clock differs: DISA=2019-03-04 00:00 v1=2019-03-05 00:00"})
        );
    }

    #[test]
    fn a_number_in_a_v1_column_prints_as_a_number() {
        let mut s = base_source();
        s.facility_code = Some("5".to_string());
        let mut row = base_row();
        row["RequestingFacilityCode"] = json!(5);
        assert_eq!(field(&run(&s, &["A"], &row), "facility_code"), json!({"field":"facility_code","status":"match","disa":"5","openldr_v1":5}));
        s.facility_code = Some("5.5".to_string());
        row["RequestingFacilityCode"] = json!(5.5);
        assert_eq!(field(&run(&s, &["A"], &row), "facility_code"), json!({"field":"facility_code","status":"match","disa":"5.5","openldr_v1":5.5}));
    }

    #[test]
    fn a_fallback_source_candidate_gets_the_note() {
        let mut s = base_source();
        s.therapy = None;
        s.therapy_text = Some("zz".to_string());
        let mut row = base_row();
        row["Therapy"] = json!("ZZ");
        assert_eq!(field(&run(&s, &["A"], &row), "therapy"), json!({"field":"therapy","status":"match","disa":"zz","openldr_v1":"ZZ","note":"matched via DISA fallback candidate"}));
        let mut s = base_source();
        s.notes = Some("a".to_string());
        s.clinical_diagnosis_text = Some("ZZNOT".to_string());
        let mut row = base_row();
        row["ClinicalInfo"] = json!("znot");
        assert_eq!(field(&run(&s, &["A"], &row), "clinical_info"), json!({"field":"clinical_info","status":"match","disa":"ZZNOT","openldr_v1":"znot","reason":"substring match","note":"matched via DISA fallback candidate"}));
    }

    /// A source whose frame 11 is the clinical text `Cough` and whose frame 12 is `Pneumonia`, as
    /// the request holds them: the diagnosis text frame 11 first, and each frame on its own.
    fn both_frames() -> SourceFields {
        let s = |v: &str| Some(v.to_string());
        SourceFields {
            clinical_diagnosis_text: s("Cough; Pneumonia"),
            frame_11_clinical: s("Cough"),
            frame_12_clinical: s("Pneumonia"),
            ..base_source()
        }
    }

    fn clinical_against(src: &SourceFields, v1: &str) -> (Value, Value) {
        let mut row = base_row();
        row["ClinicalInfo"] = json!(v1);
        let d = run(src, &["A"], &row);
        (field(&d, "clinical_info"), d["summary"].clone())
    }

    const ALL_MATCH: &str = r#"{"total":13,"match":13,"mismatch":0,"only_disa":0,"only_v1":0}"#;

    #[test]
    fn both_frames_and_v1_joining_them_with_a_space_pass_on_the_frame_11_text() {
        // The joined text is not inside `cough pneumonia`, nor it inside the joined text; the
        // frame 11 text on its own is.
        let (row, summary) = clinical_against(&both_frames(), "Cough Pneumonia");
        let note = "matched via registration text fallback candidate";
        assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"Cough","openldr_v1":"Cough Pneumonia","reason":"substring match","note":note}));
        assert_eq!(summary, serde_json::from_str::<Value>(ALL_MATCH).unwrap());
    }

    #[test]
    fn both_frames_and_v1_holding_one_frame_pass_on_the_joined_text() {
        let note = "matched via DISA fallback candidate";
        for v1 in ["Cough", "Pneumonia"] {
            let (row, summary) = clinical_against(&both_frames(), v1);
            assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"Cough; Pneumonia","openldr_v1":v1,"reason":"substring match","note":note}));
            assert_eq!(summary, serde_json::from_str::<Value>(ALL_MATCH).unwrap());
        }
    }

    #[test]
    fn the_frame_12_text_alone_is_a_candidate_too() {
        // v1 holds the frame 12 text and more, so only the frame 12 text on its own is inside it.
        let (row, _) = clinical_against(&both_frames(), "Pneumonia, right lobe");
        let note = "matched via registration text fallback candidate";
        assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"Pneumonia","openldr_v1":"Pneumonia, right lobe","reason":"substring match","note":note}));
    }

    #[test]
    fn without_a_clinical_frame_11_the_candidates_are_the_old_four() {
        // A frame 12 text with no clinical frame 11 is not a candidate of its own: the old tool's
        // four give only v1, as before, and the first pair is printed.
        let s = SourceFields {
            clinical_diagnosis_text: Some("Pneumonia".to_string()),
            frame_12_clinical: Some("Cough".to_string()),
            ..base_source()
        };
        let (row, summary) = clinical_against(&s, "Cough");
        assert_eq!(row, json!({"field":"clinical_info","status":"only_v1","disa":null,"openldr_v1":"Cough"}));
        assert_eq!(summary, json!({"total":13,"match":12,"mismatch":0,"only_disa":0,"only_v1":1}));
        // The same with the frame 11 text as clinical information matches on it.
        let s = SourceFields { frame_11_clinical: Some("Cough".to_string()), ..s };
        assert_eq!(clinical_against(&s, "Cough").0["status"], json!("match"));
    }

    // ---- yen-and-spaces ----
    //
    // `\` is U+005C and `¥` U+00A5. Each expected row is worked out by hand from `diff_record`:
    // the loop as stored first; only where no pair matches, every pair again in the same order with
    // v1's yen sign read as a backslash and each run of two or more spaces read as one
    // (`yen_and_spaces_aside`), by `string_ci_loose`, the first match kept, with its fallback note.
    // The printed pair is the one kept, as stored.

    const YEN: &str = "equal once a yen sign or a run of spaces is set aside";
    const ONE_MISMATCH: &str = r#"{"total":13,"match":12,"mismatch":1,"only_disa":0,"only_v1":0}"#;
    const DIFFERS: &str = "string differs (no substring overlap)";

    fn notes(text: &str) -> SourceFields {
        SourceFields { notes: Some(text.to_string()), ..base_source() }
    }

    #[test]
    fn the_yen_and_spaces_rows_hold_for_clinical_info_too() {
        let cases: [(&str, &str, &str, Option<&str>); 7] = [
            ("1\\2", "1\u{a5}2", "match", Some(YEN)),
            ("Word\\", "Word\u{a5} ", "match", Some(YEN)),
            ("1\u{a5}2", "1\\2", "mismatch", Some(DIFFERS)),
            ("a   b  c", "a b c", "match", Some(YEN)),
            ("a b", "a   b", "match", Some(YEN)),
            ("a b", "a b", "match", None),
            ("a?b", "a\u{ba}b", "mismatch", Some(DIFFERS)),
        ];
        for (source, v1, status, reason) in cases {
            let (row, summary) = clinical_against(&notes(source), v1);
            let mut want = json!({"field":"clinical_info","status":status,"disa":source,"openldr_v1":v1});
            if let Some(r) = reason {
                want["reason"] = json!(r);
            }
            assert_eq!(row, want, "{source:?} against {v1:?}");
            let counts = if status == "match" { ALL_MATCH } else { ONE_MISMATCH };
            assert_eq!(summary, serde_json::from_str::<Value>(counts).unwrap(), "{source:?}");
        }
    }

    /// Pinned from the code before this change (task-4-red-rust.txt). The notes, `1\2`, would
    /// meet v1's `1¥2` once the yen is read as a backslash, but the diagnosis text, a later
    /// candidate, matches as stored: the field is a match as stored, so the second try never runs.
    #[test]
    fn a_clinical_info_that_matches_as_stored_on_a_later_candidate_is_not_touched() {
        let s = SourceFields { clinical_diagnosis_text: Some("1\u{a5}2".to_string()), ..notes("1\\2") };
        let (row, _) = clinical_against(&s, "1\u{a5}2");
        assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"1\u{a5}2","openldr_v1":"1\u{a5}2","note":"matched via DISA fallback candidate"}));
        let mut v1 = base_row();
        v1["ClinicalInfo"] = json!("1\u{a5}2");
        assert_eq!(serde_json::to_string(&run(&s, &["A"], &v1)).unwrap(), PINNED_LATER);
    }

    const PINNED_LATER: &str = r#"{"fields":[{"disa":"FX001","field":"facility_code","openldr_v1":"FX001","status":"match"},{"disa":"Fake clinic","field":"facility_name","openldr_v1":"Fake clinic","status":"match"},{"disa":"W1","field":"ward","openldr_v1":"W1","status":"match"},{"disa":"A","field":"panel_code","openldr_v1":"A","status":"match"},{"disa":"S1","field":"specimen_code","openldr_v1":"S1","status":"match"},{"disa":"03/04/2019 07:00","field":"taken_at","openldr_v1":"2019-03-04T07:00:00.000Z","status":"match"},{"disa":"03/04/2019 07:00","field":"collected_at","openldr_v1":"2019-03-04T07:00:00.000Z","status":"match"},{"disa":"03/05/2019 09:20","field":"received_at","openldr_v1":"2019-03-05T09:20:00.000Z","status":"match"},{"disa":"R","field":"priority","openldr_v1":"R","status":"match"},{"disa":"F","field":"sex","openldr_v1":"F","status":"match"},{"disa":null,"field":"icd10","openldr_v1":null,"status":"match"},{"disa":null,"field":"therapy","openldr_v1":null,"status":"match"},{"disa":"1¥2","field":"clinical_info","note":"matched via DISA fallback candidate","openldr_v1":"1¥2","status":"match"}],"summary":{"match":13,"mismatch":0,"only_disa":0,"only_v1":0,"total":13}}"#;

    #[test]
    fn the_second_try_keeps_the_first_pair_that_matches_with_its_note() {
        // The notes meet nothing; the notes text meets v1 once its run of spaces is one.
        let s = SourceFields { notes_text: Some("a  b".to_string()), ..notes("Other") };
        let (row, summary) = clinical_against(&s, "a b");
        assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"a  b","openldr_v1":"a b","reason":YEN,"note":"matched via DISA fallback candidate"}));
        assert_eq!(summary, serde_json::from_str::<Value>(ALL_MATCH).unwrap());
        // No pair matches either way: the first pair, as today.
        let (row, summary) = clinical_against(&s, "x  y");
        assert_eq!(row, json!({"field":"clinical_info","status":"mismatch","disa":"Other","openldr_v1":"x  y","reason":DIFFERS}));
        assert_eq!(summary, serde_json::from_str::<Value>(ONE_MISMATCH).unwrap());
        // A substring once v1's yen is read: the joined frame texts come before frame 11's own.
        let s = SourceFields {
            clinical_diagnosis_text: Some("Cough\\; Pneumonia".to_string()),
            frame_11_clinical: Some("Cough\\".to_string()),
            frame_12_clinical: Some("Pneumonia".to_string()),
            ..base_source()
        };
        let (row, _) = clinical_against(&s, "Cough\u{a5} ");
        let inside = "substring match once a yen sign or a run of spaces is set aside";
        assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"Cough\\; Pneumonia","openldr_v1":"Cough\u{a5} ","reason":inside,"note":"matched via DISA fallback candidate"}));
    }

    /// The real clinical-info shape: the notes are empty, so the first pair is only in v1, its
    /// source printed empty. The notes text matches once v1's yen sign is read: the row goes from
    /// only in v1 to a match, and the summary's only-in-v1 count from 1 to 0.
    #[test]
    fn a_clinical_info_only_in_v1_becomes_a_match_through_the_yen_sign() {
        let s = SourceFields { notes_text: Some("Word\\".to_string()), ..base_source() };
        let (row, summary) = clinical_against(&s, "Word\u{a5} ");
        assert_eq!(row, json!({"field":"clinical_info","status":"match","disa":"Word\\","openldr_v1":"Word\u{a5} ","reason":YEN,"note":"matched via DISA fallback candidate"}));
        assert_eq!(summary, serde_json::from_str::<Value>(ALL_MATCH).unwrap());
        // Where v1 holds other words, no pair matches either way and the first pair stands, only in
        // v1, as the old tool prints it.
        let (row, summary) = clinical_against(&s, "Other");
        assert_eq!(row, json!({"field":"clinical_info","status":"only_v1","disa":null,"openldr_v1":"Other"}));
        assert_eq!(summary, json!({"total":13,"match":12,"mismatch":0,"only_disa":0,"only_v1":1}));
    }

    #[test]
    fn no_other_request_field_reads_the_yen_sign_or_the_spaces() {
        let mut s = base_source();
        s.ward = Some("W  1".to_string());
        s.facility_name = Some("Fake  clinic".to_string());
        s.therapy = Some("1\\2".to_string());
        let mut row = base_row();
        row["LIMSPointOfCareDesc"] = json!("Fake clinic~W 1");
        row["Therapy"] = json!("1\u{a5}2");
        let d = run(&s, &["A"], &row);
        assert_eq!(field(&d, "ward"), json!({"field":"ward","status":"mismatch","disa":"W  1","openldr_v1":"W 1","reason":DIFFERS}));
        assert_eq!(field(&d, "facility_name"), json!({"field":"facility_name","status":"mismatch","disa":"Fake  clinic","openldr_v1":"Fake clinic","reason":DIFFERS}));
        assert_eq!(field(&d, "therapy"), json!({"field":"therapy","status":"mismatch","disa":"1\\2","openldr_v1":"1\u{a5}2","reason":"string differs"}));
    }

    #[test]
    fn the_resolved_ward_is_compared_when_there_is_one() {
        let mut s = base_source();
        s.ward = Some("RAW".to_string());
        s.ward_resolved = Some("Ward Res".to_string());
        let mut row = base_row();
        row["LIMSPointOfCareDesc"] = json!("Fake clinic~Ward Res");
        assert_eq!(field(&run(&s, &["A"], &row), "ward"), json!({"field":"ward","status":"match","disa":"Ward Res","openldr_v1":"Ward Res"}));
    }

    #[test]
    fn a_wrong_shape_row_reads_as_null_and_does_not_panic() {
        let row = json!({"RequestingFacilityCode": [1], "LIMSPointOfCareDesc": 7, "SpecimenDateTime": {"a": 1}});
        let d = run(&base_source(), &["A"], &row);
        assert_eq!(d["summary"]["total"], 13);
    }

    #[test]
    fn passed_and_output_form() {
        let row = base_row();
        let twin = Twin { request: &row, all_panel_codes: vec![], observations: vec![] };
        let diff = diff_record(&base_source(), &twin, PocFormat::FacilityWard);
        assert!(!diff.passed(), "only_source fails");
        let out = diff.output_fields();
        let panel = out.iter().find(|f| f.field == "panel_code").unwrap();
        assert_eq!(panel.status, "only_source");
        assert_eq!(panel.source, json!("A"));
        assert_eq!(panel.v1, Value::Null);
        let twin = Twin { request: &row, all_panel_codes: vec!["A".into()], observations: vec![] };
        let ok = diff_record(&base_source(), &twin, PocFormat::FacilityWard);
        assert!(ok.passed());
        let mut s = base_source();
        s.received_in_lab = None;
        let r = diff_record(&s, &twin, PocFormat::FacilityWard);
        let rec = r.output_fields().into_iter().find(|f| f.field == "received_at").unwrap();
        assert_eq!(rec.reason.as_deref(), Some("source has no source for this field; v1-only value not gated"));
    }
}
