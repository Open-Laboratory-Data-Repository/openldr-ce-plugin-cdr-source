//! Corrections a person made to a held request before CE checks it again (CE design
//! 2026-11-18-held-corrections). CE stores them beside the source rows and sends them in the decode
//! input as `corrections: { <key>: [{ field, value, original, reason, by, at }] }`.
//!
//! A correction replaces a field before the rules run, never before the comparison with the
//! reference: the reference was built from the same source, so a corrected value would always differ
//! from it. The saved request says what was corrected and what it was.
//!
//! Field names are the same for every source kind. A DISA request offers the seven fields its rules
//! read; an OpenLDR v1 request offers the dates of its order rows.

use crate::request::Request;
use serde_json::{json, Value};

/// One corrected field.
#[derive(Debug, Clone, PartialEq)]
pub struct Correction {
    pub field: String,
    /// The value to use. None clears the field.
    pub value: Option<String>,
    pub original: Option<String>,
    pub reason: String,
    pub by: String,
    pub at: String,
}

/// The fields of a decoded request a person may correct.
pub const REQUEST_FIELDS: [&str; 7] = ["dob_age", "sex", "specimen", "taken", "collected", "received_in_lab", "registered"];

/// The order-row date columns of an OpenLDR v1 request, by the field name a person corrects.
pub const V1_FIELDS: [(&str, &str); 5] = [
    ("collected", "SpecimenDateTime"),
    ("received_in_lab", "ReceivedDateTime"),
    ("registered", "RegisteredDateTime"),
    ("analysed", "AnalysisDateTime"),
    ("authorised", "AuthorisedDateTime"),
];

/// Every field name any source kind accepts: what the manifest declares.
pub fn declared_fields() -> Vec<&'static str> {
    let mut out: Vec<&'static str> = REQUEST_FIELDS.to_vec();
    for (f, _) in V1_FIELDS {
        if !out.contains(&f) {
            out.push(f);
        }
    }
    out
}

/// The corrections CE sent for one key. None sent, or none for this key: empty.
pub fn for_key(input: &Value, key: &str) -> Result<Vec<Correction>, String> {
    let Some(all) = input.get("corrections") else { return Ok(Vec::new()) };
    if all.is_null() {
        return Ok(Vec::new());
    }
    let Some(map) = all.as_object() else { return Err("corrections must be an object of keys".into()) };
    let Some(list) = map.get(key) else { return Ok(Vec::new()) };
    let Some(list) = list.as_array() else { return Err("each key's corrections must be a list".into()) };
    let text = |v: &Value, name: &str| -> Result<String, String> {
        v.get(name).and_then(Value::as_str).map(str::to_string).ok_or_else(|| format!("a correction needs {name}"))
    };
    let opt = |v: &Value, name: &str| -> Option<String> { v.get(name).and_then(Value::as_str).map(str::to_string) };
    list.iter()
        .map(|c| {
            Ok(Correction {
                field: text(c, "field")?,
                value: opt(c, "value"),
                original: opt(c, "original"),
                reason: text(c, "reason")?,
                by: text(c, "by")?,
                at: text(c, "at")?,
            })
        })
        .collect()
}

/// The field of a decoded request a name stands for.
fn request_field<'r>(req: &'r mut Request, field: &str) -> Option<&'r mut Option<String>> {
    Some(match field {
        "dob_age" => &mut req.dob_age,
        "sex" => &mut req.sex,
        "specimen" => &mut req.specimen,
        "taken" => &mut req.taken,
        "collected" => &mut req.collected,
        "received_in_lab" => &mut req.received_in_lab,
        "registered" => &mut req.registered,
        _ => return None,
    })
}

/// Replaces the corrected fields of a decoded request. A field it does not have is an error, so a
/// correction is never dropped without a word.
pub fn apply_to_request(req: &mut Request, list: &[Correction]) -> Result<(), &'static str> {
    for c in list {
        let slot = request_field(req, &c.field).ok_or("BAD_CORRECTION")?;
        *slot = c.value.clone();
    }
    Ok(())
}

/// The values as read of a decoded request's correctable fields, for a held group.
pub fn request_fields(req: &Request) -> Value {
    let mut clone = req.clone();
    let mut out = serde_json::Map::new();
    for f in REQUEST_FIELDS {
        let v = request_field(&mut clone, f).and_then(|s| s.clone());
        out.insert(f.to_string(), v.map_or(Value::Null, Value::from));
    }
    Value::Object(out)
}

/// Replaces corrected dates on every order row of one v1 request. A field v1 has no column for
/// is an error.
pub fn apply_to_v1_rows(requests: &mut [Value], key: &str, list: &[Correction]) -> Result<(), &'static str> {
    for c in list {
        let column = V1_FIELDS.iter().find(|(f, _)| *f == c.field).map(|(_, col)| *col).ok_or("BAD_CORRECTION")?;
        for row in requests.iter_mut().filter(|r| r.get("RequestID").and_then(Value::as_str) == Some(key)) {
            if let Some(obj) = row.as_object_mut() {
                obj.insert(column.to_string(), c.value.clone().map_or(Value::Null, Value::from));
            }
        }
    }
    Ok(())
}

/// The values as read of a v1 request's dates, from its first order row.
pub fn v1_fields(first_row: &serde_json::Map<String, Value>) -> Value {
    let mut out = serde_json::Map::new();
    for (f, col) in V1_FIELDS {
        let v = first_row.get(col).and_then(Value::as_str).map(str::to_string);
        out.insert(f.to_string(), v.map_or(Value::Null, Value::from));
    }
    Value::Object(out)
}

fn attribute(code: &str, value: String) -> Value {
    json!({
        "url": "urn:openldr:ext:request-attribute",
        "extension": [
            { "url": "code", "valueCoding": { "system": "urn:openldr:cs:request-attribute", "code": code } },
            { "url": "value", "valueString": value },
        ],
    })
}

/// Adds `v1-corrected` (the field names, sorted, joined by commas) and `v1-corrections` (each
/// correction in full) to every ServiceRequest. Nothing when there is no correction.
pub fn add_to_resources(list: &mut [Value], corrections: &[Correction]) {
    if corrections.is_empty() {
        return;
    }
    let mut fields: Vec<&str> = corrections.iter().map(|c| c.field.as_str()).collect();
    fields.sort_unstable();
    fields.dedup();
    let full = Value::Array(
        corrections
            .iter()
            .map(|c| json!({ "field": c.field, "original": c.original, "value": c.value, "reason": c.reason, "by": c.by, "at": c.at }))
            .collect(),
    )
    .to_string();
    for r in list.iter_mut().filter(|r| r["resourceType"] == "ServiceRequest") {
        let added = [attribute("v1-corrected", fields.join(",")), attribute("v1-corrections", full.clone())];
        match r.get_mut("extension").and_then(Value::as_array_mut) {
            Some(ext) => ext.extend(added),
            None => r["extension"] = Value::Array(added.to_vec()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(field: &str, value: Option<&str>) -> Correction {
        Correction { field: field.into(), value: value.map(str::to_string), original: Some("old".into()), reason: "typed wrong".into(), by: "amina".into(), at: "2026-11-18T09:00:00.000Z".into() }
    }

    #[test]
    fn reads_the_corrections_of_one_key_and_none_when_absent() {
        let input = json!({ "corrections": { "K1": [{ "field": "sex", "value": "F", "original": "M", "reason": "r", "by": "amina", "at": "t" }, { "field": "taken", "value": null, "reason": "r", "by": "amina", "at": "t" }] } });
        let got = for_key(&input, "K1").unwrap();
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].value.as_deref(), got[0].original.as_deref(), got[1].value.as_deref()), (Some("F"), Some("M"), None));
        assert!(for_key(&input, "K2").unwrap().is_empty());
        assert!(for_key(&json!({}), "K1").unwrap().is_empty());
        assert!(for_key(&json!({ "corrections": { "K1": [{ "field": "sex" }] } }), "K1").is_err());
    }

    #[test]
    fn names_each_field_once_and_keeps_every_correction_in_full() {
        let mut list = vec![json!({ "resourceType": "ServiceRequest", "id": "s1" }), json!({ "resourceType": "Patient", "id": "p1" })];
        add_to_resources(&mut list, &[c("taken", Some("2023-01-02")), c("sex", None)]);
        let ext = list[0]["extension"].as_array().unwrap();
        assert_eq!(ext[0]["extension"][1]["valueString"], json!("sex,taken"));
        let full: Value = serde_json::from_str(ext[1]["extension"][1]["valueString"].as_str().unwrap()).unwrap();
        assert_eq!(full[1], json!({ "field": "sex", "original": "old", "value": null, "reason": "typed wrong", "by": "amina", "at": "2026-11-18T09:00:00.000Z" }));
        assert!(list[1].get("extension").is_none());
        let mut none = vec![json!({ "resourceType": "ServiceRequest" })];
        add_to_resources(&mut none, &[]);
        assert!(none[0].get("extension").is_none());
    }

    #[test]
    fn corrects_every_order_row_of_one_v1_request_and_refuses_a_field_it_lacks() {
        let mut rows = vec![
            json!({ "RequestID": "K1", "ReceivedDateTime": "2024-03-04T10:00:00.000" }),
            json!({ "RequestID": "K1", "ReceivedDateTime": "2024-03-04T10:00:00.000" }),
            json!({ "RequestID": "K2", "ReceivedDateTime": "2024-03-04T10:00:00.000" }),
        ];
        apply_to_v1_rows(&mut rows, "K1", &[c("received_in_lab", Some("2024-03-06T10:00:00.000"))]).unwrap();
        assert_eq!(rows.iter().map(|r| r["ReceivedDateTime"].as_str().unwrap()).collect::<Vec<_>>(), ["2024-03-06T10:00:00.000", "2024-03-06T10:00:00.000", "2024-03-04T10:00:00.000"]);
        assert_eq!(apply_to_v1_rows(&mut rows, "K1", &[c("sex", Some("F"))]), Err("BAD_CORRECTION"));
    }

    #[test]
    fn the_manifest_declares_the_same_fields() {
        let script = include_str!("../scripts/build.mjs");
        let quoted: Vec<String> = declared_fields().iter().map(|f| format!("'{f}'")).collect();
        assert!(script.contains(&format!("corrections: {{ fields: [{}] }}", quoted.join(", "))), "scripts/build.mjs declares other fields");
    }

    #[test]
    fn declares_every_field_once() {
        let d = declared_fields();
        assert_eq!(d, ["dob_age", "sex", "specimen", "taken", "collected", "received_in_lab", "registered", "analysed", "authorised"]);
    }
}
