//! FHIR R4 resources from a payload: the toolchain's `toFhir`
//! (cdr-toolchain `packages/ce-fhir/src/fhir-transform.ts:618-737`), then its
//! `toDocumentationFhir` (`apps/cli/src/export/fhir-documentation-transform.ts:110-135`), joined
//! as `buildCeResources` joins them (`apps/cli/src/commands/export-batch.ts:440-448`).
//!
//! The builders are adapted from openldr_ce `wasm/openldr-v1-import/src/mapping.rs`, which ports
//! the same TypeScript for another source. Its input is that source's rows; the input here is the
//! payload `to_payload` returns, read by field name. Where the TypeScript would throw a TypeError
//! on a missing field, this reads the field as null. `to_payload` always writes every field.
//!
//! JavaScript's `compact` deletes keys whose value is `undefined` and keeps `null`. Here an
//! absent value is `None` and the builder leaves the key out. A field copied from the payload
//! as is (a code, a number) keeps a `null`, as the TypeScript does.

use crate::audit_vocab::is_numeric_type_char;
use crate::observations::{flatten, js_string, supersede, Obs, ObsValue};
use crate::payload::{is_documentation, run_keys, PayloadCtx, LAB_SYSTEM_ID};
use crate::request::{js_number, Request};
use crate::text::{fhir_datetime, fhir_id, fhir_text, is_tz_offset, js_trim, parse_range};
use serde_json::{json, Map, Value};

// Why the resources could not be built. Each is a place where the toolchain throws.
/// `fhir-transform.ts:622-624`.
pub const NO_LAB_REQUESTS: &str = "NO_LAB_REQUESTS";
/// `fhir-transform.ts:626-630`.
pub const EMPTY_REQUEST_ID: &str = "EMPTY_REQUEST_ID";
/// `fhir-transform.ts:656-660`.
pub const DUPLICATE_ISOLATE: &str = "DUPLICATE_ISOLATE";
/// `fhir-primitives.ts:58-62`.
pub const BAD_TZ_OFFSET: &str = "BAD_TZ_OFFSET";

// Constants from `fhir-transform.ts:26-30`, `:142` and `:146-149`.
const EXT: &str = "urn:openldr:ext:";
const REQUEST_ATTRIBUTE_SYSTEM: &str = "urn:openldr:cs:request-attribute";
const SECTION_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/v2-0074";
const INTERPRETATION_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";

/// A JSON object builder that leaves out absent values, like `compact()`. Copied from
/// `mapping.rs:57-80`.
struct Obj(Map<String, Value>);

impl Obj {
    fn new() -> Self {
        Obj(Map::new())
    }
    fn set(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.0.insert(key.to_string(), value.into());
        self
    }
    fn opt(mut self, key: &str, value: Option<impl Into<Value>>) -> Self {
        if let Some(v) = value {
            self.0.insert(key.to_string(), v.into());
        }
        self
    }
    fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    fn build(self) -> Value {
        Value::Object(self.0)
    }
}

// ---- reading the payload ----

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// `fhirText(v[key])`.
fn text_of(v: &Value, key: &str) -> Option<String> {
    fhir_text(str_of(v, key))
}

/// JavaScript `v[key] !== null`, which is true for a missing key.
fn not_null(v: &Value, key: &str) -> bool {
    !matches!(v.get(key), Some(Value::Null))
}

/// `v[key]` copied as is, for a field the TypeScript writes without cleaning. A missing key is
/// `undefined` there, and `compact` drops it.
fn raw(v: &Value, key: &str) -> Option<Value> {
    v.get(key).cloned()
}

/// A concept field, or None when it is null or not an object.
fn concept_of<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|c| c.is_object())
}

/// `a ?? b ?? ...` over fields: the first that is neither null nor missing, as text.
fn coalesce<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        match v.get(*k) {
            None | Some(Value::Null) => continue,
            Some(x) => return x.as_str(),
        }
    }
    None
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

/// A value as a JavaScript template literal or `String()` prints it.
fn template(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => js_string(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(a)) => a.iter().map(|x| if x.is_null() { String::new() } else { template(Some(x)) }).collect::<Vec<_>>().join(","),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

/// A JavaScript `Map` key match: numbers by value, anything else by equality.
fn same_key(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(Value::Number(x)), Some(Value::Number(y))) => x.as_f64() == y.as_f64(),
        _ => a == b,
    }
}

/// An OBR number as the report lookup reads it (`fhir-transform.ts:712-735`): only a number
/// matches.
fn obr_key(v: &Value) -> Option<f64> {
    v.get("obr_set_id").and_then(Value::as_f64)
}

fn reference(target: &str) -> Value {
    json!({ "reference": target })
}

// ---- codes and the four maps ----

/// `systemUri` at `fhir-transform.ts:92-95`.
fn system_uri(system_id: Option<&str>) -> Option<String> {
    fhir_text(system_id).map(|s| format!("urn:openldr:{}", s.to_lowercase()))
}

/// `toCodeableConcept` at `fhir-transform.ts:97-105`.
fn codeable(c: Option<&Value>) -> Option<Value> {
    let c = c?;
    let code = text_of(c, "concept_code")?;
    let display = text_of(c, "display_name");
    let coding = Obj::new()
        .opt("system", system_uri(str_of(c, "system_id")))
        .set("code", code)
        .opt("display", display.clone())
        .build();
    Some(Obj::new().set("coding", vec![coding]).opt("text", display).build())
}

/// `UNKNOWN_CODE` at `fhir-transform.ts:146-149`.
fn unknown_code() -> Value {
    json!({
        "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/data-absent-reason", "code": "unknown" }],
        "text": "unknown",
    })
}

/// `(s ?? "").trim().toUpperCase()`.
fn upper(s: Option<&str>) -> String {
    js_trim(s.unwrap_or("")).to_uppercase()
}

/// `toGender` at `fhir-transform.ts:33-41`.
fn to_gender(sex: Option<&str>) -> Option<&'static str> {
    match upper(sex).as_str() {
        "M" => Some("male"),
        "F" => Some("female"),
        "U" => Some("unknown"),
        "I" => Some("other"),
        _ => None,
    }
}

/// `toReportStatus` at `fhir-transform.ts:109-119`.
fn to_report_status(rs: Option<&str>) -> &'static str {
    match upper(rs).as_str() {
        "F" => "final",
        "P" => "preliminary",
        "C" => "corrected",
        "X" => "cancelled",
        "R" => "registered",
        "I" => "partial",
        _ => "unknown",
    }
}

/// `toRequestStatus` at `fhir-transform.ts:124-126`.
fn to_request_status(rs: Option<&str>) -> &'static str {
    if upper(rs) == "X" {
        "revoked"
    } else {
        "completed"
    }
}

/// `toPriority` at `fhir-transform.ts:131-138`.
fn to_priority(p: Option<&str>) -> Option<&'static str> {
    match upper(p).as_str() {
        "R" => Some("routine"),
        "U" => Some("urgent"),
        "S" => Some("stat"),
        _ => None,
    }
}

// ---- the patient, the specimen and the organizations ----

/// `patientResource` at `fhir-transform.ts:49-87`. Unlike `mapping.rs:618`, `given` holds the
/// first and the middle name.
fn patient_resource(p: &Value, id: &str, tz: &str) -> Value {
    let given: Vec<String> = [text_of(p, "firstname"), text_of(p, "middlename")].into_iter().flatten().collect();
    let name = Obj::new().opt("family", text_of(p, "surname")).opt("given", if given.is_empty() { None } else { Some(given) });

    let mut identifier = Vec::new();
    if let Some(folder) = text_of(p, "folder_no") {
        identifier.push(json!({ "system": "urn:openldr:folder-no", "value": folder }));
    }
    if let Some(nid) = text_of(p, "national_id") {
        identifier.push(json!({
            "system": "urn:openldr:national-id",
            "value": nid,
            "type": { "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/v2-0203", "code": "NI" }] },
        }));
    }
    let mut telecom = Vec::new();
    if let Some(phone) = text_of(p, "phone") {
        telecom.push(json!({ "system": "phone", "value": phone }));
    }
    if let Some(email) = text_of(p, "email") {
        telecom.push(json!({ "system": "email", "value": email }));
    }

    Obj::new()
        .set("resourceType", "Patient")
        .set("id", id)
        .opt("identifier", if identifier.is_empty() { None } else { Some(identifier) })
        .opt("name", if name.is_empty() { None } else { Some(vec![name.build()]) })
        .opt("gender", to_gender(str_of(p, "sex")))
        .opt("birthDate", fhir_datetime(str_of(p, "date_of_birth"), tz))
        .opt("telecom", if telecom.is_empty() { None } else { Some(telecom) })
        .build()
}

/// `specimenResource` at `fhir-transform.ts:187-199`.
fn specimen_resource(lr: &Value, patient_ref: &str, specimen_id: Option<&str>, tz: &str) -> Value {
    let collected = fhir_datetime(str_of(lr, "collected_datetime"), tz);
    Obj::new()
        .set("resourceType", "Specimen")
        .opt("id", specimen_id)
        .set("subject", reference(patient_ref))
        .opt("type", codeable(concept_of(lr, "specimen_code")))
        .opt("receivedTime", fhir_datetime(str_of(lr, "received_at"), tz))
        .opt("collection", collected.map(|c| json!({ "collectedDateTime": c })))
        .build()
}

/// `propText` at `fhir-transform.ts:371-374`.
fn prop_text(code: &Value, key: &str) -> Option<String> {
    fhir_text(code.get("properties").and_then(|p| p.get(key)).and_then(Value::as_str))
}

/// `organizationIdPrefix` and `organizationResource` at `fhir-transform.ts:423-441`. Unlike
/// `mapping.rs:606`, it carries an address from the concept's properties.
fn organization_resource(code: &Value) -> Option<(String, Value)> {
    let prefix = if str_of(code, "system_id") == Some(LAB_SYSTEM_ID) { "lab" } else { "facility" };
    let id = fhir_id(&format!("{prefix}-{}", template(code.get("concept_code"))))?;
    let address = Obj::new().opt("district", prop_text(code, "postal_address")).opt("state", prop_text(code, "street"));
    let identifier = Obj::new().opt("system", system_uri(str_of(code, "system_id"))).opt("value", raw(code, "concept_code")).build();
    let org = Obj::new()
        .set("resourceType", "Organization")
        .set("id", id.clone())
        .set("identifier", vec![identifier])
        .opt("name", text_of(code, "display_name"))
        .opt("address", if address.is_empty() { None } else { Some(vec![address.build()]) })
        .build();
    Some((id, org))
}

// ---- one lab request: ServiceRequest and DiagnosticReport ----

/// `requestFacts` at `fhir-transform.ts:202-205`.
fn request_facts(lr: &Value) -> Option<&Map<String, Value>> {
    lr.get("source_payload").and_then(|s| s.get("request_facts")).and_then(Value::as_object)
}

/// `requestFactExtensions` at `fhir-transform.ts:209-251`.
fn request_extensions(lr: &Value, tz: &str) -> Vec<Value> {
    let empty = Map::new();
    let facts = request_facts(lr).unwrap_or(&empty);
    let fact = |key: &str| fhir_text(facts.get(key).and_then(Value::as_str));
    let mut out = Vec::new();
    if let Some(v) = fhir_datetime(str_of(lr, "analysis_at"), tz) {
        out.push(json!({ "url": format!("{EXT}analysis-time"), "valueDateTime": v }));
    }
    if let Some(v) = fact("registered_by") {
        out.push(json!({ "url": format!("{EXT}registered-by"), "valueString": v }));
    }
    if let Some(v) = text_of(lr, "tested_by") {
        out.push(json!({ "url": format!("{EXT}tested-by"), "valueString": v }));
    }
    if let Some(v) = fact("request_type") {
        out.push(json!({ "url": format!("{EXT}request-type"), "valueCode": v }));
    }

    let mut age = Vec::new();
    if let Some(n @ Value::Number(_)) = lr.get("age_years") {
        age.push(json!({ "url": "years", "valueInteger": n }));
    }
    if let Some(n @ Value::Number(_)) = lr.get("age_days") {
        age.push(json!({ "url": "days", "valueInteger": n }));
    }
    if !age.is_empty() {
        out.push(json!({ "url": format!("{EXT}age-at-request"), "extension": age }));
    }

    if let Some(v) = fact("analyzer_code") {
        out.push(json!({ "url": format!("{EXT}analyzer"), "valueCode": v }));
    }

    let mut rejection = Vec::new();
    if let Some(v) = fact("rejection_code") {
        rejection.push(json!({ "url": "code", "valueCode": v }));
    }
    if let Some(v) = fact("rejection_reason") {
        rejection.push(json!({ "url": "reason", "valueString": v }));
    }
    if !rejection.is_empty() {
        out.push(json!({ "url": format!("{EXT}rejection"), "extension": rejection }));
    }

    for a in facts.get("attributes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let Some(a) = a.as_object() else { continue };
        let Some(code) = fhir_text(a.get("code").and_then(Value::as_str)) else { continue };
        // `"valueBoolean" in a` decides which field is read (`fhir-transform.ts:240-247`). Text
        // there is written as `valueString`, untrimmed. Any other type is skipped.
        let value = if a.contains_key("valueBoolean") {
            match a.get("valueBoolean") {
                Some(Value::Bool(b)) => json!({ "url": "value", "valueBoolean": b }),
                Some(Value::String(s)) => json!({ "url": "value", "valueString": s }),
                _ => continue,
            }
        } else {
            match fhir_text(a.get("valueString").and_then(Value::as_str)) {
                Some(s) => json!({ "url": "value", "valueString": s }),
                None => continue,
            }
        };
        out.push(json!({
            "url": format!("{EXT}request-attribute"),
            "extension": [{ "url": "code", "valueCoding": { "system": REQUEST_ATTRIBUTE_SYSTEM, "code": code } }, value],
        }));
    }
    out
}

/// `requesterFields` at `fhir-transform.ts:346-365`: the contained role and the requester.
fn requester_fields(lr: &Value) -> Option<(Value, Value)> {
    let doctor = text_of(lr, "requesting_doctor");
    let clinic = concept_of(lr, "requesting_facility_code");
    let clinic_code = clinic.and_then(|c| text_of(c, "concept_code"));
    if doctor.is_none() && clinic_code.is_none() {
        return None;
    }
    let organization = match (clinic, clinic_code) {
        (Some(c), Some(code)) => Some(
            Obj::new()
                .set("identifier", Obj::new().opt("system", system_uri(str_of(c, "system_id"))).set("value", code).build())
                .opt("display", text_of(c, "display_name"))
                .build(),
        ),
        _ => None,
    };
    let role = Obj::new()
        .set("resourceType", "PractitionerRole")
        .set("id", "requester")
        .opt("practitioner", doctor.map(|d| json!({ "display": d })))
        .opt("organization", organization)
        .build();
    Some((json!([role]), json!({ "reference": "#requester" })))
}

/// `requestResources` at `fhir-transform.ts:272-340`, with the report's `result` list
/// (`:712-735`) passed in, as `mapping.rs:537` does.
fn request_resources(lr: &Value, patient_ref: &str, obr_id: &str, specimen_id: Option<&str>, results: Vec<Value>, tz: &str) -> [Value; 2] {
    let status = str_of(lr, "result_status");
    let panel = codeable(concept_of(lr, "panel_code")).unwrap_or_else(unknown_code);
    let mut identifier = Vec::new();
    if let Some(id) = text_of(lr, "request_id") {
        identifier.push(json!({ "system": "urn:openldr:request-id", "value": id }));
    }
    identifier.push(json!({ "system": "urn:openldr:obr-set-id", "value": template(lr.get("obr_set_id")) }));
    let ext = request_extensions(lr, tz);
    let poc = request_facts(lr).and_then(|f| fhir_text(f.get("point_of_care").and_then(Value::as_str)));

    let mut sr = Obj::new()
        .set("resourceType", "ServiceRequest")
        .set("id", obr_id)
        .set("status", to_request_status(status))
        .set("intent", "order")
        .set("subject", reference(patient_ref))
        .set("code", panel.clone())
        .set("identifier", identifier.clone())
        .opt("priority", to_priority(str_of(lr, "priority")))
        .opt("authoredOn", fhir_datetime(str_of(lr, "registered_at"), tz))
        .opt("note", text_of(lr, "clinical_info").map(|t| json!([{ "text": t }])));
    if let Some((contained, requester)) = requester_fields(lr) {
        sr = sr.set("contained", contained).set("requester", requester);
    }
    let sr = sr
        .opt("locationCode", poc.map(|p| json!([{ "text": p }])))
        .opt("extension", if ext.is_empty() { None } else { Some(ext) })
        .build();

    // The performer copies the lab's code as is (`:326-336`), with no cleaning.
    let performer = concept_of(lr, "testing_facility_code").map(|t| {
        let who = Obj::new()
            .set("identifier", Obj::new().opt("system", system_uri(str_of(t, "system_id"))).opt("value", raw(t, "concept_code")).build())
            .opt("display", text_of(t, "display_name"))
            .build();
        json!([who])
    });
    let dr = Obj::new()
        .set("resourceType", "DiagnosticReport")
        .set("id", obr_id)
        .set("status", to_report_status(status))
        .set("code", panel)
        .set("subject", reference(patient_ref))
        .set("identifier", identifier)
        .opt("category", text_of(lr, "section_code").map(|s| json!([{ "coding": [{ "system": SECTION_SYSTEM, "code": s }] }])))
        .opt("resultsInterpreter", text_of(lr, "authorised_by").map(|a| json!([{ "display": a }])))
        .opt("specimen", specimen_id.map(|s| json!([{ "reference": format!("Specimen/{s}") }])))
        .opt("effectiveDateTime", fhir_datetime(collection_time(lr), tz))
        .opt("issued", fhir_datetime(str_of(lr, "authorised_at"), tz))
        .set("basedOn", json!([{ "reference": format!("ServiceRequest/{obr_id}") }]))
        .opt("performer", performer)
        .opt("result", if results.is_empty() { None } else { Some(results) })
        .build();
    [sr, dr]
}

/// `collectionTime` at `fhir-transform.ts:176-178`: `collected ?? taken`.
fn collection_time(lr: &Value) -> Option<&str> {
    coalesce(lr, &["collected_datetime", "taken_datetime"])
}

// ---- results, isolates and susceptibility tests ----

/// `toReferenceRange` at `fhir-transform.ts:445-458`.
fn reference_range(range: Option<&str>, unit: Option<&str>) -> Option<Value> {
    let t = fhir_text(range)?;
    if let Some((low, high)) = parse_range(&t) {
        let bound = |v: f64| Obj::new().set("value", js_number(v)).opt("unit", unit).build();
        return Some(json!({ "low": bound(low), "high": bound(high) }));
    }
    Some(json!({ "text": t }))
}

/// What every result-level builder shares.
struct Leaf<'a> {
    patient_ref: &'a str,
    root: &'a str,
    specimen_id: Option<&'a str>,
    /// `collectionTime(first)`, the same for every result.
    collection: Option<&'a str>,
    tz: &'a str,
}

impl Leaf<'_> {
    fn obr_id(&self, v: &Value) -> String {
        format!("{}-obr{}", self.root, template(v.get("obr_set_id")))
    }

    /// The fields after `code` that every Observation here carries, in the TypeScript's order.
    fn common(&self, out: Obj, v: &Value) -> Obj {
        out.set("subject", reference(self.patient_ref))
            .set("basedOn", json!([{ "reference": format!("ServiceRequest/{}", self.obr_id(v)) }]))
            .opt("specimen", self.specimen_id.map(|s| reference(&format!("Specimen/{s}"))))
            .opt("effectiveDateTime", fhir_datetime(self.collection, self.tz))
    }

    /// `observationResource` at `fhir-transform.ts:466-524`.
    fn observation(&self, r: &Value, index: usize) -> Value {
        let unit = text_of(r, "numeric_units").or_else(|| text_of(r, "rpt_units"));
        let out = Obj::new()
            .set("resourceType", "Observation")
            .opt("id", fhir_id(&format!("{}-obs-{index}", self.root)))
            .set("status", "final")
            .set("code", codeable(concept_of(r, "observation_code")).unwrap_or_else(unknown_code))
            .set("identifier", json!([{ "system": "urn:openldr:obx-set-id", "value": template(r.get("obx_set_id")) }]));
        let mut out = self.common(out, r);

        // value[x], at most one. `numeric_value !== null` is checked, not whether it is a number.
        if not_null(r, "numeric_value") {
            let comparator = r.get("raw_result").and_then(|x| x.get("numeric_comparator")).and_then(Value::as_str).filter(|c| *c == "<" || *c == ">");
            let q = Obj::new().opt("value", raw(r, "numeric_value")).opt("comparator", comparator).opt("unit", unit.clone()).build();
            out = out.set("valueQuantity", q);
        } else if let Some(coded) = text_of(r, "coded_value") {
            let display = text_of(r, "result_value");
            let coding = Obj::new().set("code", coded).opt("display", display.clone()).build();
            out = out.set("valueCodeableConcept", Obj::new().set("coding", vec![coding]).opt("text", display).build());
        } else if let Some(s) = text_of(r, "result_value").or_else(|| text_of(r, "text_value")) {
            out = out.set("valueString", s);
        }

        out.opt("interpretation", text_of(r, "abnormal_flag").map(|f| json!([{ "coding": [{ "system": INTERPRETATION_SYSTEM, "code": f }] }])))
            .opt("referenceRange", reference_range(str_of(r, "rpt_range"), unit.as_deref()).map(|x| vec![x]))
            .build()
    }

    /// `isolateResource` at `fhir-transform.ts:588-616`. Unlike `mapping.rs:356`, the code
    /// carries the test code as a second coding. `hasMember` is added by the caller.
    fn isolate(&self, iso: &Value) -> Map<String, Value> {
        let mut coding = vec![json!({ "system": "http://loinc.org", "code": "634-6", "display": "Bacteria identified" })];
        if let Some(code) = text_of(iso, "source_test_code") {
            coding.push(json!({ "system": "urn:openldr:default_test", "code": code }));
        }
        let out = Obj::new()
            .set("resourceType", "Observation")
            .opt("id", fhir_id(&format!("{}-iso-{}", self.root, template(iso.get("isolate_index")))))
            .set("status", "final")
            .set("code", json!({ "coding": coding, "text": "Bacteria identified" }));
        let out = self.common(out, iso).set("valueCodeableConcept", codeable(concept_of(iso, "organism_code")).unwrap_or_else(unknown_code));
        out.0
    }

    /// `astResource` at `fhir-transform.ts:530-579`. Unlike `mapping.rs:387`, `method` and the
    /// component's code are left out when `test_method` is null.
    fn susceptibility(&self, s: &Value, index: usize) -> Value {
        let method = not_null(s, "test_method");
        let component = not_null(s, "result_numeric").then(|| {
            let label = if str_of(s, "test_method") == Some("MIC") { "MIC" } else { "Zone diameter" };
            let c = Obj::new()
                .opt("code", method.then(|| json!({ "text": label })))
                .set("valueQuantity", Obj::new().opt("value", raw(s, "result_numeric")).build())
                .build();
            vec![c]
        });
        let out = Obj::new()
            .set("resourceType", "Observation")
            .opt("id", fhir_id(&format!("{}-ast-{index}", self.root)))
            .set("status", "final")
            .set("code", codeable(concept_of(s, "antibiotic_code")).unwrap_or_else(unknown_code));
        self.common(out, s)
            .opt(
                "interpretation",
                not_null(s, "susceptibility_value").then(|| {
                    json!([{ "coding": [Obj::new().set("system", INTERPRETATION_SYSTEM).opt("code", raw(s, "susceptibility_value")).build()] }])
                }),
            )
            .opt("valueString", text_of(s, "result_raw"))
            .opt("method", method.then(|| Obj::new().opt("text", raw(s, "test_method")).build()))
            .opt("component", component)
            .opt("note", text_of(s, "guideline").map(|g| json!([{ "text": g }])))
            .build()
    }
}

fn observation_ref(res: &Value) -> Value {
    reference(&format!("Observation/{}", template(res.get("id"))))
}

/// The first request and its cleaned id, the ids `toFhir` and `toDocumentationFhir` both derive
/// (`fhir-transform.ts:621-637`, `fhir-documentation-transform.ts:111-118`).
fn roots(payload: &Value) -> Result<(&Value, String, String), &'static str> {
    let first = list(payload, "lab_requests").first().ok_or(NO_LAB_REQUESTS)?;
    let root = str_of(first, "request_id").and_then(fhir_id).ok_or(EMPTY_REQUEST_ID)?;
    let patient = payload.get("patient").unwrap_or(&Value::Null);
    let patient_id = str_of(patient, "patient_guid").and_then(fhir_id).unwrap_or_else(|| root.clone());
    Ok((first, root, patient_id))
}

/// `toFhir` at `fhir-transform.ts:618-737`. `tz` is the site's offset for local times. The
/// toolchain's `fhirDateTime` throws on a bad offset whatever date it is given, and every call
/// reaches one, so the offset is checked once, after the two checks that throw before it.
pub fn to_fhir(payload: &Value, tz: &str) -> Result<Vec<Value>, &'static str> {
    let (first, root, patient_id) = roots(payload)?;
    if !is_tz_offset(tz) {
        return Err(BAD_TZ_OFFSET);
    }
    let requests = list(payload, "lab_requests");
    let results = list(payload, "lab_results");
    let isolate_list = list(payload, "isolates");
    let tests = list(payload, "susceptibility_tests");

    let patient_ref = format!("Patient/{patient_id}");
    let specimen_id = fhir_id(&format!("{root}-spec"));
    let leaf = Leaf { patient_ref: &patient_ref, root: &root, specimen_id: specimen_id.as_deref(), collection: collection_time(first), tz };

    let observations: Vec<Value> = results.iter().enumerate().map(|(i, r)| leaf.observation(r, i + 1)).collect();

    // One isolate per index, in payload order. A repeat index is refused (`:654-662`).
    let mut isolates: Vec<(Option<&Value>, Map<String, Value>)> = Vec::new();
    for iso in isolate_list {
        let key = iso.get("isolate_index");
        if isolates.iter().any(|(k, _)| same_key(*k, key)) {
            return Err(DUPLICATE_ISOLATE);
        }
        isolates.push((key, leaf.isolate(iso)));
    }

    let asts: Vec<Value> = tests.iter().enumerate().map(|(i, s)| leaf.susceptibility(s, i + 1)).collect();

    // Each test hangs off its isolate. A test whose isolate is null or unknown is unlinked (`:671-677`).
    for (s, res) in tests.iter().zip(&asts) {
        let key = s.get("isolate_index");
        if matches!(key, Some(Value::Null)) {
            continue;
        }
        if let Some((_, host)) = isolates.iter_mut().find(|(k, _)| same_key(*k, key)) {
            let members = host.entry("hasMember").or_insert_with(|| Value::Array(Vec::new()));
            if let Value::Array(m) = members {
                m.push(observation_ref(res));
            }
        }
    }
    let isolates: Vec<Value> = isolates.into_iter().map(|(_, m)| Value::Object(m)).collect();

    // One Organization per id, in first-seen order. A repeat id takes the later value in its
    // first place, as a JavaScript Map does (`:686-694`).
    let mut organizations: Vec<(String, Value)> = Vec::new();
    for lr in requests {
        for key in ["testing_facility_code", "requesting_facility_code"] {
            let Some((id, org)) = concept_of(lr, key).and_then(organization_resource) else { continue };
            match organizations.iter_mut().find(|(existing, _)| *existing == id) {
                Some(slot) => slot.1 = org,
                None => organizations.push((id, org)),
            }
        }
    }

    // Each report lists its own OBR's results, then its own OBR's isolates (`:712-735`).
    let report_results = |lr: &Value| -> Vec<Value> {
        let Some(obr) = obr_key(lr) else { return Vec::new() };
        let obs = results.iter().zip(&observations).filter(|(r, _)| obr_key(r) == Some(obr)).map(|(_, res)| res);
        let iso = isolate_list.iter().zip(&isolates).filter(|(i, _)| obr_key(i) == Some(obr)).map(|(_, res)| res);
        obs.chain(iso).map(observation_ref).collect()
    };

    let mut out = vec![
        patient_resource(payload.get("patient").unwrap_or(&Value::Null), &patient_id, tz),
        specimen_resource(first, &patient_ref, specimen_id.as_deref(), tz),
    ];
    out.extend(organizations.into_iter().map(|(_, org)| org));
    for lr in requests {
        out.extend(request_resources(lr, &patient_ref, &leaf.obr_id(lr), specimen_id.as_deref(), report_results(lr), tz));
    }
    out.extend(observations);
    out.extend(isolates);
    out.extend(asts);
    Ok(out)
}

// ---- the documentation leg ----

/// What `documentationResources` reads besides the observations
/// (`fhir-documentation-transform.ts:19-27`).
struct DocCtx<'a> {
    patient_id: &'a str,
    based_on: Option<&'a str>,
    authored: Option<&'a str>,
    /// The site's panel to form pairs.
    forms: &'a [(&'a str, &'a str)],
    /// The parameter's PARMDICT description.
    describe: &'a dyn Fn(&str) -> Option<String>,
}

/// `answerFor` at `fhir-documentation-transform.ts:35-39`.
fn answer_for(o: &Obs) -> Option<Value> {
    if let (true, ObsValue::Number(n)) = (is_numeric_type_char(o.type_char), &o.value) {
        return Some(json!({ "valueDecimal": js_number(*n) }));
    }
    fhir_text(Some(&o.value_str)).map(|s| json!({ "valueString": s }))
}

/// `documentationResources` at `fhir-documentation-transform.ts:42-95`: every Questionnaire, then
/// every QuestionnaireResponse, one of each per form in first-seen order.
fn documentation_resources(obs: &[&Obs], ctx: &DocCtx) -> Vec<Value> {
    let form_of = |panel: &str| -> String {
        ctx.forms.iter().find(|(p, _)| *p == panel).map_or(panel, |(_, f)| *f).to_string()
    };
    let mut groups: Vec<(String, Vec<&Obs>)> = Vec::new();
    for o in obs {
        let form = form_of(&o.panel_code);
        match groups.iter_mut().find(|(f, _)| *f == form) {
            Some((_, g)) => g.push(o),
            None => groups.push((form, vec![o])),
        }
    }

    let patient_ref = format!("Patient/{}", ctx.patient_id);
    let mut questionnaires = Vec::new();
    let mut responses = Vec::new();
    for (form, group) in &groups {
        let url = format!("urn:openldr:form:{form}");
        questionnaires.push(
            Obj::new()
                .set("resourceType", "Questionnaire")
                .opt("id", fhir_id(form))
                .set("url", url.clone())
                .set("name", form.clone())
                .set("status", "active")
                .build(),
        );
        let item: Vec<Value> = group
            .iter()
            .filter(|o| fhir_text(Some(&o.param_code)).is_some())
            .map(|o| {
                Obj::new()
                    .set("linkId", o.param_code.clone())
                    .opt("text", fhir_text((ctx.describe)(&o.param_code).as_deref()))
                    .opt("answer", answer_for(o).map(|a| vec![a]))
                    .build()
            })
            .collect();
        responses.push(
            Obj::new()
                .set("resourceType", "QuestionnaireResponse")
                .opt("id", fhir_id(&format!("{}-{form}", ctx.patient_id)))
                .set("status", "completed")
                .set("questionnaire", url)
                .set("subject", reference(&patient_ref))
                .opt("authored", ctx.authored)
                .opt("basedOn", ctx.based_on.map(|b| json!([{ "reference": b }])))
                .set("item", item)
                .build(),
        );
    }
    questionnaires.extend(responses);
    questionnaires
}

/// `toDocumentationFhir` at `fhir-documentation-transform.ts:110-135`. No requests, or a first
/// request id that cleans to nothing, gives an empty list. A bad offset is an error even when
/// there is nothing to document, as `fhirDateTime` runs first there (`:122`).
pub fn documentation(req: &Request, payload: &Value, ctx: &PayloadCtx) -> Result<Vec<Value>, &'static str> {
    let Ok((first, root, patient_id)) = roots(payload) else { return Ok(Vec::new()) };
    let tz = ctx.opts.tz.as_str();
    if !is_tz_offset(tz) {
        return Err(BAD_TZ_OFFSET);
    }
    let based_on = format!("ServiceRequest/{root}-obr{}", template(first.get("obr_set_id")));
    let authored = fhir_datetime(coalesce(first, &["received_at", "collected_datetime", "taken_datetime"]), tz);
    let (kept, _) = supersede(flatten(req, false), &req.test_orders, &run_keys(req));
    let docs: Vec<&Obs> = kept.iter().filter(|o| is_documentation(o, ctx)).collect();
    let describe = |code: &str| ctx.cb.param_entry(code).map(|p| p.description.clone());
    let dctx = DocCtx {
        patient_id: &patient_id,
        based_on: Some(&based_on),
        authored: authored.as_deref(),
        forms: ctx.opts.site.forms,
        describe: &describe,
    };
    Ok(documentation_resources(&docs, &dctx))
}

/// `buildCeResources` at `apps/cli/src/commands/export-batch.ts:440-448`: `to_fhir` with the
/// site's offset, then `documentation`. The first error wins, as `toFhir` throws first there.
/// This is the `fhir` stage.
pub fn resources(req: &Request, payload: &Value, ctx: &PayloadCtx) -> Result<Vec<Value>, &'static str> {
    let mut out = to_fhir(payload, &ctx.opts.tz)?;
    out.extend(documentation(req, payload, ctx)?);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codebook::Codebook;
    use crate::dict::Dictionaries;
    use crate::options::parse_decode_options;
    use crate::payload_results::to_payload;
    use crate::request::{decode_request, PageRows};
    use std::fs;
    use std::path::PathBuf;

    const TZ: &str = "+03:00";

    fn concept(system: &str, code: &str, display: &str) -> Value {
        json!({ "system_id": system, "concept_code": code, "display_name": display, "concept_class": "x", "datatype": "coded" })
    }

    /// A lab request in the payload's shape, with every date empty but the ones named.
    fn request(obr: u32) -> Value {
        json!({
            "request_id": " TZ DISA/01 ", "obr_set_id": obr,
            "facility_code": null,
            "panel_code": concept("DEFAULT_TEST", &format!("P{obr}"), "Panel"),
            "specimen_code": concept("DEFAULT_SPEC", "S1", "Blood"),
            "taken_datetime": null, "collected_datetime": null, "received_at": null, "registered_at": null,
            "analysis_at": null, "authorised_at": null,
            "clinical_info": null, "icd10_codes": null, "therapy": null, "priority": null,
            "age_years": null, "age_days": null, "sex": null, "patient_class": null, "section_code": null,
            "result_status": "F",
            "requesting_facility_code": concept("DEFAULT_FAC", "FX 001", "Clinic"),
            "testing_facility_code": concept("DEFAULT_LAB", "TDS", "Lab"),
            "requesting_doctor": null, "tested_by": null, "authorised_by": null,
            "source_payload": {},
        })
    }

    fn result(obr: u32, obx: u32) -> Value {
        json!({
            "source_test_code": "P1", "obr_set_id": obr, "obx_set_id": obx, "obx_sub_id": 0,
            "observation_code": concept("DEFAULT_RESULT", &format!("R{obx}"), "Result"),
            "result_value": "4", "result_type": "NM", "numeric_value": 4, "coded_value": null, "text_value": null,
            "numeric_units": null, "abnormal_flag": null, "rpt_units": null, "rpt_flag": null, "rpt_range": null,
            "result_timestamp": null, "isolate_index": null, "is_resulted": true, "raw_result": {},
        })
    }

    fn isolate(index: u32, obr: u32) -> Value {
        json!({
            "isolate_index": index, "obr_set_id": obr, "source_test_code": "P1",
            "organism_code": concept("DEFAULT_ORG", "ECO", "E. coli"), "organism_type": "bacteria",
            "isolate_number": "1", "raw_result": {},
        })
    }

    fn ast(index: Value, obr: u32) -> Value {
        json!({
            "isolate_index": index, "obr_set_id": obr, "source_test_code": "P1",
            "antibiotic_code": concept("DEFAULT_ABX", "AMP", "Ampicillin"), "test_method": "MIC",
            "disk_potency": null, "result_raw": "8", "result_numeric": 8, "susceptibility_value": "R",
            "quantitative_value": null, "guideline": "CLSI", "guideline_version": null, "raw_result": {},
        })
    }

    /// Two ordered panels; results on both, out of panel order; one isolate on panel 1 with two
    /// susceptibility tests, and a third test that names no isolate.
    fn payload() -> Value {
        json!({
            "patient": { "patient_guid": null, "firstname": null, "middlename": null, "surname": null, "sex": "F",
                "folder_no": null, "date_of_birth": null, "phone": null, "email": null, "national_id": null, "patient_data": {} },
            "lab_requests": [request(1), request(2)],
            "lab_results": [result(1, 1), result(2, 1), result(1, 2)],
            "isolates": [isolate(1, 1)],
            "susceptibility_tests": [ast(json!(1), 1), ast(json!(1), 1), ast(Value::Null, 1)],
        })
    }

    fn kinds(out: &[Value]) -> Vec<&str> {
        out.iter().map(|r| r["resourceType"].as_str().unwrap()).collect()
    }

    fn ids(out: &[Value]) -> Vec<&str> {
        out.iter().map(|r| r["id"].as_str().unwrap()).collect()
    }

    fn refs(v: &Value) -> Vec<&str> {
        v.as_array().unwrap().iter().map(|r| r["reference"].as_str().unwrap()).collect()
    }

    #[test]
    fn resources_come_in_the_toolchains_order() {
        let out = to_fhir(&payload(), TZ).unwrap();
        assert_eq!(
            kinds(&out),
            [
                "Patient", "Specimen", "Organization", "Organization", "ServiceRequest", "DiagnosticReport",
                "ServiceRequest", "DiagnosticReport", "Observation", "Observation", "Observation", "Observation",
                "Observation", "Observation", "Observation",
            ]
        );
        // The Organizations: testing lab, then requesting clinic, as each request names them.
        assert_eq!(&ids(&out)[2..4], ["lab-TDS", "facility-FX-001"]);
        // Observations, then the isolate, then the susceptibility tests.
        assert_eq!(&ids(&out)[8..], ["TZ-DISA-01-obs-1", "TZ-DISA-01-obs-2", "TZ-DISA-01-obs-3", "TZ-DISA-01-iso-1",
            "TZ-DISA-01-ast-1", "TZ-DISA-01-ast-2", "TZ-DISA-01-ast-3"]);

        // A repeat Organization id keeps its first place and takes the later value.
        let mut p = payload();
        p["lab_requests"][1]["testing_facility_code"] = concept("DEFAULT_FAC", "FX 001", "Clinic renamed");
        p["lab_requests"][1]["requesting_facility_code"] = concept("DEFAULT_LAB", "TDS", "Lab renamed");
        let out = to_fhir(&p, TZ).unwrap();
        assert_eq!(&ids(&out)[2..4], ["lab-TDS", "facility-FX-001"]);
        assert_eq!(out[2]["name"], "Lab renamed");
        assert_eq!(out[3]["name"], "Clinic renamed");
        assert_eq!(kinds(&out)[4], "ServiceRequest");
    }

    #[test]
    fn every_id_derives_from_the_request_id() {
        let out = to_fhir(&payload(), TZ).unwrap();
        assert_eq!(&ids(&out)[..2], ["TZ-DISA-01", "TZ-DISA-01-spec"]);
        assert_eq!(&ids(&out)[4..8], ["TZ-DISA-01-obr1", "TZ-DISA-01-obr1", "TZ-DISA-01-obr2", "TZ-DISA-01-obr2"]);
        for r in &out[1..] {
            if r["resourceType"] != "Organization" {
                assert_eq!(r["subject"]["reference"], "Patient/TZ-DISA-01", "{}", r["id"]);
            }
        }
        // Each result hangs off its own panel's order.
        assert_eq!(refs(&out[8]["basedOn"]), ["ServiceRequest/TZ-DISA-01-obr1"]);
        assert_eq!(refs(&out[9]["basedOn"]), ["ServiceRequest/TZ-DISA-01-obr2"]);
        // The request id keeps its own text in the identifier, trimmed, and the panel number.
        assert_eq!(out[4]["identifier"], json!([
            { "system": "urn:openldr:request-id", "value": "TZ DISA/01" },
            { "system": "urn:openldr:obr-set-id", "value": "1" },
        ]));
        // A patient guid wins over the request id.
        let mut p = payload();
        p["patient"]["patient_guid"] = json!("GUID_7");
        let out = to_fhir(&p, TZ).unwrap();
        assert_eq!(out[0]["id"], "GUID-7");
        assert_eq!(out[1]["subject"]["reference"], "Patient/GUID-7");
        assert_eq!(out[1]["id"], "TZ-DISA-01-spec");
    }

    #[test]
    fn a_report_lists_its_own_results_then_its_isolates_and_omits_an_empty_list() {
        let mut p = payload();
        p["lab_requests"].as_array_mut().unwrap().push(request(3));
        let out = to_fhir(&p, TZ).unwrap();
        let reports: Vec<&Value> = out.iter().filter(|r| r["resourceType"] == "DiagnosticReport").collect();
        assert_eq!(reports.len(), 3);
        assert_eq!(refs(&reports[0]["result"]), ["Observation/TZ-DISA-01-obs-1", "Observation/TZ-DISA-01-obs-3", "Observation/TZ-DISA-01-iso-1"]);
        assert_eq!(refs(&reports[1]["result"]), ["Observation/TZ-DISA-01-obs-2"]);
        assert!(reports[2].get("result").is_none());
        // Susceptibility tests are never on a report.
        assert!(!reports.iter().any(|r| r.to_string().contains("-ast-")));
    }

    #[test]
    fn an_isolate_lists_its_susceptibility_tests() {
        let out = to_fhir(&payload(), TZ).unwrap();
        let iso = &out[11];
        assert_eq!(iso["id"], "TZ-DISA-01-iso-1");
        assert_eq!(refs(&iso["hasMember"]), ["Observation/TZ-DISA-01-ast-1", "Observation/TZ-DISA-01-ast-2"]);
        assert_eq!(iso["code"]["coding"], json!([
            { "system": "http://loinc.org", "code": "634-6", "display": "Bacteria identified" },
            { "system": "urn:openldr:default_test", "code": "P1" },
        ]));
        // The test with no isolate is still sent, linked to nothing.
        assert_eq!(out[14]["id"], "TZ-DISA-01-ast-3");
        assert_eq!(out[14]["component"], json!([{ "code": { "text": "MIC" }, "valueQuantity": { "value": 8 } }]));
        // An isolate no test names has no hasMember.
        let mut p = payload();
        p["susceptibility_tests"] = json!([]);
        let out = to_fhir(&p, TZ).unwrap();
        assert!(out[11].get("hasMember").is_none());
        // Two isolates with one index cannot be told apart.
        let mut p = payload();
        p["isolates"] = json!([isolate(1, 1), isolate(1, 2)]);
        assert_eq!(to_fhir(&p, TZ).unwrap_err(), DUPLICATE_ISOLATE);
    }

    #[test]
    fn a_payload_with_no_requests_is_an_error() {
        assert_eq!(to_fhir(&json!({"lab_requests": []}), "+03:00").unwrap_err(), "NO_LAB_REQUESTS");
        assert_eq!(to_fhir(&json!({}), "+03:00").unwrap_err(), "NO_LAB_REQUESTS");
        // It is checked before the offset, as the toolchain throws on it first.
        assert_eq!(to_fhir(&json!({"lab_requests": []}), "bad").unwrap_err(), "NO_LAB_REQUESTS");
    }

    #[test]
    fn a_request_id_that_cleans_to_nothing_is_an_error() {
        for bad in [json!("///"), json!("  "), Value::Null] {
            let mut p = payload();
            p["lab_requests"][0]["request_id"] = bad.clone();
            assert_eq!(to_fhir(&p, TZ).unwrap_err(), EMPTY_REQUEST_ID, "{bad}");
        }
        // Only the first request's id counts.
        let mut p = payload();
        p["lab_requests"][1]["request_id"] = json!("///");
        assert!(to_fhir(&p, TZ).is_ok());
    }

    #[test]
    fn a_bad_offset_is_an_error_even_with_no_dates() {
        let p = payload();
        assert!(!p.to_string().contains("2019"));
        for bad in ["", "+3:00", "UTC", "+0300", "z"] {
            assert_eq!(to_fhir(&p, bad).unwrap_err(), BAD_TZ_OFFSET, "{bad}");
        }
        for good in ["Z", "+03:00", "-05:30"] {
            assert!(to_fhir(&p, good).is_ok(), "{good}");
        }
    }

    #[test]
    fn the_four_maps_are_exact() {
        // fhir-transform.ts:33-41, each input trimmed and upper-cased.
        for (input, want) in [("M", Some("male")), ("F", Some("female")), ("U", Some("unknown")), ("I", Some("other")),
            (" m ", Some("male")), ("X", None), ("", None)] {
            assert_eq!(to_gender(Some(input)), want, "{input}");
        }
        assert_eq!(to_gender(None), None);
        // :109-119
        for (input, want) in [("F", "final"), ("P", "preliminary"), ("C", "corrected"), ("X", "cancelled"),
            ("R", "registered"), ("I", "partial"), (" f\t", "final"), ("Z", "unknown"), ("", "unknown")] {
            assert_eq!(to_report_status(Some(input)), want, "{input}");
        }
        assert_eq!(to_report_status(None), "unknown");
        // :124-126
        for (input, want) in [("X", "revoked"), (" x ", "revoked"), ("F", "completed"), ("", "completed")] {
            assert_eq!(to_request_status(Some(input)), want, "{input}");
        }
        assert_eq!(to_request_status(None), "completed");
        // :131-138
        for (input, want) in [("R", Some("routine")), ("U", Some("urgent")), ("S", Some("stat")), (" s ", Some("stat")),
            ("A", None), ("", None)] {
            assert_eq!(to_priority(Some(input)), want, "{input}");
        }
        assert_eq!(to_priority(None), None);
        // Through the resources: a cancelled result revokes the order.
        let mut p = payload();
        p["lab_requests"][0]["result_status"] = json!("x");
        p["lab_requests"][0]["priority"] = json!("U");
        let out = to_fhir(&p, TZ).unwrap();
        assert_eq!((&out[4]["status"], &out[4]["priority"], &out[5]["status"]), (&json!("revoked"), &json!("urgent"), &json!("cancelled")));
        assert_eq!(out[0]["gender"], "female");
        assert!(out[6].get("priority").is_none());
    }

    #[test]
    fn a_local_time_gets_the_sites_offset_and_a_date_alone_does_not() {
        let mut p = payload();
        let lr = &mut p["lab_requests"][0];
        lr["taken_datetime"] = json!("2019-03-04");
        lr["received_at"] = json!("2019-03-05T09:20:00");
        lr["registered_at"] = json!("2019-03-05 08:15:00");
        lr["authorised_at"] = json!("2019-02-30T10:00:00");
        lr["analysis_at"] = json!("2019-03-06T10:00:00Z");
        p["patient"]["date_of_birth"] = json!("2019-02-29");
        let out = to_fhir(&p, TZ).unwrap();
        assert_eq!(out[1]["receivedTime"], "2019-03-05T09:20:00+03:00");
        assert_eq!(out[4]["authoredOn"], "2019-03-05T08:15:00+03:00");
        // No collection time, so the taken date serves, and stays a date.
        assert!(out[1].get("collection").is_none());
        assert_eq!(out[5]["effectiveDateTime"], "2019-03-04");
        assert_eq!(out[8]["effectiveDateTime"], "2019-03-04");
        // A date that does not exist is left out.
        assert!(out[5].get("issued").is_none());
        assert!(out[0].get("birthDate").is_none());
        // A zoned time passes through.
        assert_eq!(out[4]["extension"], json!([{ "url": "urn:openldr:ext:analysis-time", "valueDateTime": "2019-03-06T10:00:00Z" }]));
        // The collection time wins over the taken time, for the report and every result.
        p["lab_requests"][0]["collected_datetime"] = json!("2019-03-04T07:05:00");
        let out = to_fhir(&p, TZ).unwrap();
        assert_eq!(out[1]["collection"], json!({ "collectedDateTime": "2019-03-04T07:05:00+03:00" }));
        for i in [5, 8, 9, 11, 12] {
            assert_eq!(out[i]["effectiveDateTime"], "2019-03-04T07:05:00+03:00", "{i}");
        }
        // A report reads its own request's times; the results read the first request's.
        assert!(out[7].get("effectiveDateTime").is_none());
    }

    #[test]
    fn fields_no_fixture_reaches() {
        // No fixture has a numeric range, a comparator, a middle name, a numeric susceptibility
        // result, a test with no method, a boolean attribute, an age or a rejection.
        let mut p = payload();
        p["patient"]["firstname"] = json!(" Ana ");
        p["patient"]["middlename"] = json!("Maria");
        p["patient"]["phone"] = json!("0700");
        p["lab_results"][0]["rpt_range"] = json!(" 4.0 - 11 ");
        p["lab_results"][0]["rpt_units"] = json!("g/L");
        p["lab_results"][0]["raw_result"] = json!({ "numeric_comparator": "<" });
        p["lab_results"][1]["numeric_value"] = Value::Null;
        p["lab_results"][1]["coded_value"] = json!("POS");
        p["lab_results"][1]["result_value"] = json!("Positive");
        p["lab_results"][2]["numeric_value"] = Value::Null;
        p["lab_results"][2]["text_value"] = json!("see note");
        p["lab_results"][2]["result_value"] = Value::Null;
        p["susceptibility_tests"][1]["test_method"] = Value::Null;
        p["susceptibility_tests"][1]["susceptibility_value"] = Value::Null;
        p["susceptibility_tests"][2]["result_numeric"] = Value::Null;
        p["susceptibility_tests"][2]["test_method"] = json!("DISK");
        let lr = &mut p["lab_requests"][0];
        lr["age_years"] = json!(3);
        lr["age_days"] = json!(1100);
        lr["source_payload"] = json!({ "request_facts": {
            "rejection_code": "RJ1", "rejection_reason": " Leaked ", "analyzer_code": "AN",
            "attributes": [{ "code": "newborn", "valueBoolean": false }, { "code": "x", "valueBoolean": " no " },
                { "code": "y", "valueBoolean": 5 },
                { "code": " ", "valueString": "dropped" }, { "code": "therapy", "valueString": " ART " }],
        } });
        let out = to_fhir(&p, TZ).unwrap();

        assert_eq!(out[0]["name"], json!([{ "given": ["Ana", "Maria"] }]));
        assert_eq!(out[0]["telecom"], json!([{ "system": "phone", "value": "0700" }]));
        assert_eq!(out[8]["valueQuantity"], json!({ "value": 4, "comparator": "<", "unit": "g/L" }));
        assert_eq!(out[8]["referenceRange"], json!([{ "low": { "value": 4, "unit": "g/L" }, "high": { "value": 11, "unit": "g/L" } }]));
        assert_eq!(out[9]["valueCodeableConcept"], json!({ "coding": [{ "code": "POS", "display": "Positive" }], "text": "Positive" }));
        assert_eq!(out[10]["valueString"], "see note");
        assert_eq!(out[12]["component"], json!([{ "code": { "text": "MIC" }, "valueQuantity": { "value": 8 } }]));
        assert_eq!(out[12]["method"], json!({ "text": "MIC" }));
        // No method: no method field and no code on the component; no interpretation either.
        assert_eq!(out[13]["component"], json!([{ "valueQuantity": { "value": 8 } }]));
        assert!(out[13].get("method").is_none() && out[13].get("interpretation").is_none());
        assert!(out[14].get("component").is_none());
        assert_eq!(out[14]["method"], json!({ "text": "DISK" }));
        assert_eq!(out[4]["extension"], json!([
            { "url": "urn:openldr:ext:age-at-request", "extension": [{ "url": "years", "valueInteger": 3 }, { "url": "days", "valueInteger": 1100 }] },
            { "url": "urn:openldr:ext:analyzer", "valueCode": "AN" },
            { "url": "urn:openldr:ext:rejection", "extension": [{ "url": "code", "valueCode": "RJ1" }, { "url": "reason", "valueString": "Leaked" }] },
            { "url": "urn:openldr:ext:request-attribute", "extension": [
                { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": "newborn" } },
                { "url": "value", "valueBoolean": false }] },
            // A text `valueBoolean` comes out as `valueString`, untrimmed. A number is skipped.
            { "url": "urn:openldr:ext:request-attribute", "extension": [
                { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": "x" } },
                { "url": "value", "valueString": " no " }] },
            { "url": "urn:openldr:ext:request-attribute", "extension": [
                { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": "therapy" } },
                { "url": "value", "valueString": "ART" }] },
        ]));
        // No doctor and no clinic: no contained role.
        let mut p = payload();
        p["lab_requests"][0]["requesting_facility_code"] = Value::Null;
        p["lab_requests"][1]["requesting_facility_code"] = Value::Null;
        let out = to_fhir(&p, TZ).unwrap();
        assert!(out[3].get("contained").is_none() && out[3].get("requester").is_none());
        assert_eq!(kinds(&out)[3], "ServiceRequest");
    }

    // ---- the documentation leg ----

    fn doc_obs(panel: &str, param: &str, type_char: char, value: ObsValue, value_str: &str) -> Obs {
        Obs {
            panel_code: panel.into(),
            panel_index: 1.0,
            datestamp: None,
            order_index: 0,
            param_code: param.into(),
            param_desc: None,
            value,
            value_str: value_str.into(),
            raw_value: value_str.into(),
            type_char,
            resulted: true,
        }
    }

    fn fixture_input(name: &str) -> Value {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join(format!("{name}.json"));
        let f: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
        f["input"].clone()
    }

    /// The `coded-context-ten` input with its one slot changed to the digit `1` padded to five
    /// characters, a comment row at context 10 for code `1`, and the parameter's context byte
    /// set to `context`. Returns the observations, the payload's results and the FHIR observations.
    fn digit_code_pipeline(context: u8) -> (Vec<Obs>, Vec<Value>, Vec<Value>) {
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
        let mut input = fixture_input("coded-context-ten");
        let mut blob = crate::text::base64_decode(input["rows"]["tests"][0]["TESTDATA_STATUS"].as_str().unwrap());
        assert_eq!(&blob[80..87], b"FXC10\x03\x01");
        blob[87..92].copy_from_slice(b"1    ");
        input["rows"]["tests"][0]["TESTDATA_STATUS"] = json!(b64(&blob));
        for p in input["dictionaries"]["parameters"].as_array_mut().unwrap() {
            if p["CODE"] == "FXC10" {
                let mut bytes = crate::text::base64_decode(p["PARMDICT_STATUS"].as_str().unwrap());
                bytes[121] = context;
                p["PARMDICT_STATUS"] = json!(b64(&bytes));
            }
        }
        let comments = input["dictionaries"]["comments"].as_array_mut().unwrap();
        for c in comments.iter_mut().filter(|c| c["CONTEXT"] == 10) {
            c["CODE"] = json!("1");
            c["DESCRIPTION"] = json!("Made up reactive");
        }
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let pctx = PayloadCtx { opts: &opts, cb: &cb, audit: None, now_iso: input["now"].as_str().unwrap() };
        let obs = crate::observations::flatten(&req, false);
        let payload = to_payload(&req, &pctx);
        let results = payload["lab_results"].as_array().unwrap().clone();
        let fhir: Vec<Value> = resources(&req, &payload, &pctx).unwrap().into_iter().filter(|r| r["resourceType"] == "Observation").collect();
        (obs, results, fhir)
    }

    /// The fixture's registration record with the collected date set to 4 March 2019 and its two
    /// time bytes (163 and 164) set to `time`, read by the record decoder.
    fn collected_from_record(input: &Value, time: [u8; 2]) -> Option<String> {
        let mut bytes = crate::text::base64_decode(input["rows"]["registration"][0]["REGDAT4_STATUS"].as_str().unwrap());
        bytes[159..163].copy_from_slice(&[4, 3, 0xE3, 0x07]);
        bytes[163..165].copy_from_slice(&time);
        crate::records::registration(&bytes).collected
    }

    #[test]
    fn a_collected_date_with_no_time_reaches_fhir_as_a_date_only_with_no_zone() {
        let input = fixture_input("plain-numeric");
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let mut req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let pctx = PayloadCtx { opts: &opts, cb: &cb, audit: None, now_iso: input["now"].as_str().unwrap() };
        let at = |req: &Request, kind: &str, key: &str| -> Vec<Value> {
            let payload = to_payload(req, &pctx);
            let out = resources(req, &payload, &pctx).unwrap();
            out.iter().filter(|r| r["resourceType"] == kind).map(|r| r.pointer(key).cloned().unwrap_or(Value::Null)).collect()
        };
        req.collected = collected_from_record(&input, [0, 0]);
        assert_eq!(to_payload(&req, &pctx)["lab_requests"][0]["collected_datetime"], json!("2019-03-04"));
        assert_eq!(at(&req, "Specimen", "/collection/collectedDateTime"), vec![json!("2019-03-04")]);
        assert_eq!(at(&req, "DiagnosticReport", "/effectiveDateTime"), vec![json!("2019-03-04")]);
        // With the time 10:05 the site's offset is put after it.
        req.collected = collected_from_record(&input, [5, 10]);
        let tz = opts.tz.as_str();
        assert_eq!(at(&req, "Specimen", "/collection/collectedDateTime"), vec![json!(format!("2019-03-04T10:05:00{tz}"))]);
    }

    #[test]
    fn a_date_of_birth_from_the_age_leaves_as_the_last_request_attribute() {
        let input = fixture_input("plain-numeric");
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let mut req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let pctx = PayloadCtx { opts: &opts, cb: &cb, audit: None, now_iso: input["now"].as_str().unwrap() };
        let extensions = |req: &Request| -> Vec<Value> {
            let payload = to_payload(req, &pctx);
            let out = resources(req, &payload, &pctx).unwrap();
            let sr: Vec<&Value> = out.iter().filter(|r| r["resourceType"] == "ServiceRequest").collect();
            assert_eq!(sr.len(), 1);
            sr[0]["extension"].as_array().cloned().unwrap_or_default()
        };
        let mark = json!({ "url": "urn:openldr:ext:request-attribute", "extension": [
            { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": "birth-date-estimated" } },
            { "url": "value", "valueBoolean": true }] });
        req.dob_from_age = false;
        let before = extensions(&req);
        assert!(!before.contains(&mark));
        req.dob_from_age = true;
        let after = extensions(&req);
        // The same list with the mark added last, in the shape `newborn` has.
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(&after[..before.len()], &before[..]);
        assert_eq!(after.last(), Some(&mark));
    }

    #[test]
    fn a_coded_answer_whose_code_is_a_digit_is_coded_with_a_context_and_a_number_without() {
        use crate::observations::ObsValue;
        // Context 10: the description replaces the code, so the answer stays coded.
        let (obs, results, fhir) = digit_code_pipeline(10);
        assert_eq!(obs.len(), 1);
        assert_eq!(obs[0].value, ObsValue::Text("Made up reactive".into()));
        assert_eq!(obs[0].value_str, "Made up reactive");
        assert_eq!(obs[0].raw_value, "1    ");
        assert_eq!(results[0]["result_value"], json!("Made up reactive"));
        assert_eq!(results[0]["numeric_value"], Value::Null);
        assert_eq!(results[0]["coded_value"], json!("1"));
        assert_eq!(fhir.len(), 1);
        assert_eq!(fhir[0]["valueCodeableConcept"], json!({ "coding": [{ "code": "1", "display": "Made up reactive" }], "text": "Made up reactive" }));
        assert!(fhir[0].get("valueQuantity").is_none());

        // No context: nothing describes the code, so the payload reads it as the number 1.
        let (obs, results, fhir) = digit_code_pipeline(0);
        assert_eq!(obs[0].value, ObsValue::Text("1".into()));
        assert_eq!(obs[0].value_str, "1");
        assert_eq!(results[0]["result_value"], json!("1"));
        assert_eq!(results[0]["numeric_value"], json!(1));
        assert_eq!(fhir[0]["valueQuantity"]["value"], json!(1));
        assert!(fhir[0].get("valueCodeableConcept").is_none());
    }

    #[test]
    fn documentation_results_become_one_form_and_one_response_per_form() {
        let forms: &[(&str, &str)] = &[("ARTID", "hiv_art_documentation"), ("ART2", "hiv_art_documentation")];
        let describe = |code: &str| match code { "Q1" => Some("  Question one ".to_string()), _ => None };
        let ctx = DocCtx { patient_id: "TZ-1", based_on: Some("ServiceRequest/TZ-1-obr1"), authored: Some("2019-03-05"), forms, describe: &describe };
        let obs = [
            doc_obs("ARTID", "Q1", '\u{5}', ObsValue::Text("yes".into()), " yes "),
            doc_obs("FX_P", "N1", '\u{1}', ObsValue::Number(4.5), "4.5"),
            doc_obs("ART2", "N2", '\u{2}', ObsValue::Number(40.0), "40"),
            // A numeric type holding text answers with the text; an empty answer is left out.
            doc_obs("FX_P", "T1", '\u{1}', ObsValue::Text("n/a".into()), "n/a"),
            doc_obs("FX_P", "E1", '\u{5}', ObsValue::Text(" ".into()), " "),
            // A blank parameter code gives no item.
            doc_obs("FX_P", "  ", '\u{5}', ObsValue::Text("x".into()), "x"),
        ];
        let refs: Vec<&Obs> = obs.iter().collect();
        let out = documentation_resources(&refs, &ctx);
        assert_eq!(kinds(&out), ["Questionnaire", "Questionnaire", "QuestionnaireResponse", "QuestionnaireResponse"]);
        assert_eq!(out[0], json!({ "resourceType": "Questionnaire", "id": "hiv-art-documentation",
            "url": "urn:openldr:form:hiv_art_documentation", "name": "hiv_art_documentation", "status": "active" }));
        assert_eq!(out[1]["id"], "FX-P");
        assert_eq!(out[1]["url"], "urn:openldr:form:FX_P");
        assert_eq!(out[2], json!({
            "resourceType": "QuestionnaireResponse", "id": "TZ-1-hiv-art-documentation", "status": "completed",
            "questionnaire": "urn:openldr:form:hiv_art_documentation", "subject": { "reference": "Patient/TZ-1" },
            "authored": "2019-03-05", "basedOn": [{ "reference": "ServiceRequest/TZ-1-obr1" }],
            "item": [
                { "linkId": "Q1", "text": "Question one", "answer": [{ "valueString": "yes" }] },
                { "linkId": "N2", "answer": [{ "valueDecimal": 40 }] },
            ],
        }));
        assert_eq!(out[3]["id"], "TZ-1-FX-P");
        assert_eq!(out[3]["item"], json!([
            { "linkId": "N1", "answer": [{ "valueDecimal": 4.5 }] },
            { "linkId": "T1", "answer": [{ "valueString": "n/a" }] },
            { "linkId": "E1" },
        ]));
        assert!(documentation_resources(&[], &ctx).is_empty());

        // Through a fixture: the documentation panel's forms follow the test leg.
        let input = fixture_input("documentation-panel-beside-real-panel");
        let opts = parse_decode_options(&input["options"]).unwrap();
        let dict = Dictionaries::from_rows(&input["dictionaries"]).unwrap();
        let cb = Codebook::from_rows(&input["dictionaries"], opts.site.limits).unwrap();
        let req = decode_request(input["key"].as_str().unwrap(), &PageRows::new(&input["rows"]), &dict).unwrap();
        let pctx = PayloadCtx { opts: &opts, cb: &cb, audit: None, now_iso: input["now"].as_str().unwrap() };
        let p = to_payload(&req, &pctx);
        let docs = documentation(&req, &p, &pctx).unwrap();
        assert_eq!(ids(&docs), ["hiv-art-documentation", "FXP01", "TZDISAZZFIX00022-hiv-art-documentation", "TZDISAZZFIX00022-FXP01"]);
        let all = resources(&req, &p, &pctx).unwrap();
        assert_eq!(&all[all.len() - 4..], &docs[..]);
        assert_eq!(all.len(), to_fhir(&p, TZ).unwrap().len() + 4);
        // No requests, or a root id that cleans to nothing, gives no forms rather than an error.
        let mut empty = p.clone();
        empty["lab_requests"] = json!([]);
        assert_eq!(documentation(&req, &empty, &pctx).unwrap(), Vec::<Value>::new());
        assert_eq!(resources(&req, &empty, &pctx).unwrap_err(), NO_LAB_REQUESTS);
        empty["lab_requests"] = json!([{ "request_id": "//" }]);
        assert_eq!(documentation(&req, &empty, &pctx).unwrap(), Vec::<Value>::new());
        assert_eq!(resources(&req, &empty, &pctx).unwrap_err(), EMPTY_REQUEST_ID);
    }
}
