//! Option parsing for the copy entrypoint.

use crate::site::{site, SiteProfile};
use crate::twin::{parse_poc_format, PocFormat};
use serde_json::Value;

/// Names of the three source databases, and the v1 copy when the role is `reference`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyOptions {
    pub data_db: String,
    pub global_db: String,
    pub dict_db: String,
    pub reference: Option<ReferenceOptions>,
    /// Set for a source of kind `openldr-v1`. The three lab-system names then hold their defaults.
    pub v1_source: Option<V1SourceOptions>,
}

/// An OpenLDR v1 database read as a source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct V1SourceOptions {
    pub database: String,
    /// Whether the database has a `Patients` table. A missing table stops the read.
    pub has_patients: bool,
    /// Whether the database has an `ASTResults` table.
    pub has_ast: bool,
}

/// A switch. The host passes options as text, so `"true"` and `"false"` are the real forms. A JSON
/// boolean is accepted too. Missing, null or `""` means on.
fn switch(v: &Value, key: &str) -> Result<bool, String> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(true),
        Some(Value::Bool(b)) => Ok(*b),
        Some(Value::String(s)) if s.is_empty() || s == "true" => Ok(true),
        Some(Value::String(s)) if s == "false" => Ok(false),
        Some(_) => Err(format!("{key} must be \"true\" or \"false\"")),
    }
}

fn v1_source_options(v: &Value) -> Result<V1SourceOptions, String> {
    let database = match v.get("database") {
        None | Some(Value::Null) => "OpenLDRData".to_string(),
        Some(Value::String(s)) if s.is_empty() => "OpenLDRData".to_string(),
        Some(_) => db_name(v, "database", "OpenLDRData")?,
    };
    Ok(V1SourceOptions { database, has_patients: switch(v, "hasPatients")?, has_ast: switch(v, "hasAst")? })
}

/// The lab system's default names for its data, global and dictionary databases.
fn default_names() -> (&'static str, &'static str, &'static str) {
    ("DisalabData", "DisaGlobal", "DisalabDict")
}

/// The v1 rows the check reads: the database and the request id prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReferenceOptions {
    pub v1_db: String,
    /// Letters and digits only, so it sits in a SQL literal and a `LIKE` pattern as typed. Empty
    /// for a site whose v1 stored bare lab numbers: then every v1 request is read.
    pub prefix: String,
}

fn reference_options(v: &Value) -> Result<ReferenceOptions, String> {
    let prefix = match v.get("requestIdPrefix") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) if s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphanumeric()) => s.clone(),
        _ => return Err("requestIdPrefix must be at most 32 letters or digits".to_string()),
    };
    Ok(ReferenceOptions { v1_db: db_name(v, "v1Db", "OpenLDRData")?, prefix })
}

fn db_name(v: &Value, key: &str, default: &str) -> Result<String, String> {
    let err = || format!("{key} must be 1 to 64 letters, digits or underscores");
    match v.get(key) {
        None => Ok(default.to_string()),
        Some(Value::String(s))
            if (1..=64).contains(&s.len())
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') =>
        {
            Ok(s.clone())
        }
        Some(_) => Err(err()),
    }
}

/// Checks `kind` against the role. A source is `lab-system`, the default, or `openldr-v1`. A
/// reference is `openldr-v1`, the default.
fn check_kind(v: &Value, is_reference: bool) -> Result<(), String> {
    let kind = match v.get("kind") {
        None | Some(Value::Null) => return Ok(()),
        Some(Value::String(s)) if s == "lab-system" || s == "openldr-v1" => s.as_str(),
        Some(_) => return Err("kind must be lab-system or openldr-v1".to_string()),
    };
    match (is_reference, kind) {
        (true, "lab-system") => Err("a reference must be OpenLDR v1".to_string()),
        _ => Ok(()),
    }
}

/// Reads `dataDb`, `globalDb` and `dictDb`, `role` and `kind`. With `role` = `reference` it also
/// reads `v1Db` and `requestIdPrefix`. Without that role those two are not read. Unknown names
/// are ignored. A source of kind `openldr-v1` reads `database`, `hasPatients` and `hasAst` only.
/// Any other kind changes no statement: a source is a lab system and a reference is v1.
pub fn parse_copy_options(v: &Value) -> Result<CopyOptions, String> {
    let is_reference = match v.get("role") {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) if s == "source" => false,
        Some(Value::String(s)) if s == "reference" => true,
        Some(_) => return Err("role must be source, reference or left out".to_string()),
    };
    check_kind(v, is_reference)?;
    if !is_reference && v.get("kind").and_then(Value::as_str) == Some("openldr-v1") {
        let (data, global, dict) = default_names();
        return Ok(CopyOptions {
            data_db: data.to_string(),
            global_db: global.to_string(),
            dict_db: dict.to_string(),
            reference: None,
            v1_source: Some(v1_source_options(v)?),
        });
    }
    let reference = if is_reference { Some(reference_options(v)?) } else { None };
    let (data, global, dict) = default_names();
    Ok(CopyOptions {
        data_db: db_name(v, "dataDb", data)?,
        global_db: db_name(v, "globalDb", global)?,
        dict_db: db_name(v, "dictDb", dict)?,
        reference,
        v1_source: None,
    })
}

/// Settings for the decode entrypoint.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodeOptions {
    pub site: &'static SiteProfile,
    pub lab_code: String,
    pub lab_name: Option<String>,
    pub tz: String,
    pub prefix: String,
    /// How v1's point-of-care text splits into facility and ward.
    pub poc_format: PocFormat,
}

fn is_tz(s: &str) -> bool {
    if s == "Z" {
        return true;
    }
    let b = s.as_bytes();
    b.len() == 6
        && (b[0] == b'+' || b[0] == b'-')
        && b[1].is_ascii_digit()
        && b[2].is_ascii_digit()
        && b[3] == b':'
        && b[4].is_ascii_digit()
        && b[5].is_ascii_digit()
}

/// Reads `site`, `labCode`, `labName`, `tz`, `requestIdPrefix` and `poc_format`. Unknown names are ignored.
pub fn parse_decode_options(v: &Value) -> Result<DecodeOptions, String> {
    let site = v
        .get("site")
        .and_then(Value::as_str)
        .and_then(site)
        .ok_or("site must name a known site")?;
    let lab_code = match v.get("labCode").and_then(Value::as_str).map(str::trim) {
        Some(s) if (1..=64).contains(&s.chars().count()) => s.to_string(),
        _ => return Err("labCode is required".to_string()),
    };
    let lab_name = v
        .get("labName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let tz = match v.get("tz").and_then(Value::as_str) {
        Some(s) if is_tz(s) => s.to_string(),
        _ => return Err("tz must be Z or an offset like +03:00".to_string()),
    };
    let prefix = match v.get("requestIdPrefix") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) if s.len() <= 32 && s.bytes().all(|b| (0x20..=0x7e).contains(&b)) => s.clone(),
        Some(_) => return Err("requestIdPrefix must be at most 32 printable ASCII characters".to_string()),
    };
    let poc_format = match v.get("poc_format") {
        None | Some(Value::Null) => parse_poc_format(None)?,
        Some(Value::String(s)) => parse_poc_format(Some(s))?,
        Some(_) => parse_poc_format(Some(""))?,
    };
    Ok(DecodeOptions { site, lab_code, lab_name, tz, prefix, poc_format })
}

/// A table name with every part in brackets: `[db].[dbo].[name]`.
pub fn table(db: &str, name: &str) -> String {
    format!("[{db}].[dbo].[{name}]")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_when_no_options() {
        let o = parse_copy_options(&json!(null)).unwrap();
        assert_eq!(
            (o.data_db.as_str(), o.global_db.as_str(), o.dict_db.as_str()),
            ("DisalabData", "DisaGlobal", "DisalabDict")
        );
    }
    #[test]
    fn names_can_be_set() {
        let o = parse_copy_options(&json!({"dataDb": "D1", "globalDb": "G_2", "dictDb": "X"})).unwrap();
        assert_eq!(o.global_db, "G_2");
        assert_eq!(o.data_db, "D1");
        assert_eq!(o.dict_db, "X");
    }
    #[test]
    fn a_name_that_could_leave_its_brackets_is_refused() {
        for bad in ["a]b", "a b", "", "a;b", "a'b", &"x".repeat(65)] {
            assert_eq!(
                parse_copy_options(&json!({"dataDb": bad})).unwrap_err(),
                "dataDb must be 1 to 64 letters, digits or underscores"
            );
        }
    }
    #[test]
    fn a_value_that_is_not_text_is_refused() {
        assert_eq!(
            parse_copy_options(&json!({"dictDb": 5})).unwrap_err(),
            "dictDb must be 1 to 64 letters, digits or underscores"
        );
    }
    #[test]
    fn a_source_is_a_lab_system_by_default_and_by_name() {
        for o in [json!({}), json!({"role": "source"}), json!({"kind": "lab-system"}), json!({"role": "source", "kind": "lab-system"}), json!({"kind": null})] {
            let got = parse_copy_options(&o).unwrap();
            assert_eq!(got, parse_copy_options(&json!({})).unwrap(), "{o}");
            assert!(got.reference.is_none(), "{o}");
        }
    }
    #[test]
    fn an_openldr_v1_source_reads_its_three_options() {
        for o in [json!({"kind": "openldr-v1"}), json!({"role": "source", "kind": "openldr-v1"})] {
            let got = parse_copy_options(&o).unwrap();
            assert_eq!(got.v1_source, Some(V1SourceOptions { database: "OpenLDRData".into(), has_patients: true, has_ast: true }), "{o}");
            assert!(got.reference.is_none(), "{o}");
        }
        let got = parse_copy_options(&json!({"kind": "openldr-v1", "database": "V1", "hasPatients": false, "hasAst": null})).unwrap();
        assert_eq!(got.v1_source, Some(V1SourceOptions { database: "V1".into(), has_patients: false, has_ast: true }));
    }
    #[test]
    fn a_lab_system_and_a_reference_have_no_v1_source_options() {
        assert_eq!(parse_copy_options(&json!({})).unwrap().v1_source, None);
        assert_eq!(parse_copy_options(&json!({"role": "reference", "requestIdPrefix": "TZ"})).unwrap().v1_source, None);
    }
    #[test]
    fn a_reference_is_openldr_v1_by_default_and_by_name() {
        for kind in [None, Some(json!("openldr-v1")), Some(json!(null))] {
            let mut o = json!({"role": "reference", "requestIdPrefix": "TZDISA"});
            if let Some(k) = kind.clone() {
                o["kind"] = k;
            }
            let got = parse_copy_options(&o).unwrap();
            assert_eq!(got.reference.unwrap().prefix, "TZDISA", "{kind:?}");
        }
    }
    #[test]
    fn a_lab_system_reference_is_refused() {
        let o = json!({"role": "reference", "kind": "lab-system", "requestIdPrefix": "TZDISA"});
        assert_eq!(parse_copy_options(&o).unwrap_err(), "a reference must be OpenLDR v1");
    }
    #[test]
    fn any_other_kind_is_refused() {
        let msg = "kind must be lab-system or openldr-v1";
        for role in [json!(null), json!("source"), json!("reference")] {
            for bad in [json!("Lab-System"), json!("v1"), json!(""), json!(" openldr-v1"), json!(5), json!(true), json!({})] {
                let o = json!({"role": role, "kind": bad, "requestIdPrefix": "TZDISA"});
                assert_eq!(parse_copy_options(&o).unwrap_err(), msg, "{o}");
            }
        }
    }
    #[test]
    fn any_other_role_is_refused() {
        for bad in [json!("Source"), json!("Reference"), json!("x"), json!(""), json!(5)] {
            assert_eq!(parse_copy_options(&json!({"role": bad})).unwrap_err(), "role must be source, reference or left out", "{bad}");
        }
    }
    fn base() -> serde_json::Value {
        json!({"site": "tanzania", "labCode": "TDS", "tz": "+03:00"})
    }
    fn with(k: &str, v: serde_json::Value) -> serde_json::Value {
        let mut b = base();
        b[k] = v;
        b
    }
    #[test]
    fn decode_options_minimal() {
        let o = parse_decode_options(&base()).unwrap();
        assert_eq!(o.site.name, "tanzania");
        assert_eq!(o.lab_code, "TDS");
        assert_eq!(o.lab_name, None);
        assert_eq!(o.tz, "+03:00");
        assert_eq!(o.prefix, "");
    }
    #[test]
    fn decode_options_full_and_trimmed() {
        let o = parse_decode_options(&json!({"site": "tanzania", "labCode": " TDS ", "labName": " Lab One ", "tz": "Z", "requestIdPrefix": "TZDISA", "extra": 1})).unwrap();
        assert_eq!(o.lab_code, "TDS");
        assert_eq!(o.lab_name.as_deref(), Some("Lab One"));
        assert_eq!(o.tz, "Z");
        assert_eq!(o.prefix, "TZDISA");
    }
    #[test]
    fn decode_options_null_is_refused_for_site() {
        assert_eq!(parse_decode_options(&json!(null)).unwrap_err(), "site must name a known site");
    }
    #[test]
    fn site_must_be_known() {
        for v in [json!("zambia"), json!("Tanzania"), json!(5), json!(null)] {
            assert_eq!(parse_decode_options(&with("site", v)).unwrap_err(), "site must name a known site");
        }
        let mut b = base();
        b.as_object_mut().unwrap().remove("site");
        assert_eq!(parse_decode_options(&b).unwrap_err(), "site must name a known site");
    }
    #[test]
    fn lab_code_rules() {
        for v in [json!(""), json!("   "), json!("x".repeat(65)), json!(7), json!(null)] {
            assert_eq!(parse_decode_options(&with("labCode", v)).unwrap_err(), "labCode is required");
        }
        let mut b = base();
        b.as_object_mut().unwrap().remove("labCode");
        assert_eq!(parse_decode_options(&b).unwrap_err(), "labCode is required");
        let o = parse_decode_options(&with("labCode", json!("x".repeat(64)))).unwrap();
        assert_eq!(o.lab_code.len(), 64);
    }
    #[test]
    fn lab_name_blank_is_none() {
        assert_eq!(parse_decode_options(&with("labName", json!("  "))).unwrap().lab_name, None);
        assert_eq!(parse_decode_options(&with("labName", json!(null))).unwrap().lab_name, None);
    }
    #[test]
    fn tz_rules() {
        let msg = "tz must be Z or an offset like +03:00";
        for good in ["Z", "+03:00", "-11:30", "+00:00"] {
            assert_eq!(parse_decode_options(&with("tz", json!(good))).unwrap().tz, good);
        }
        for bad in ["", "z", "+3:00", "+0300", "03:00", "+03:0", "+03:000", " Z", "+03:0a", "UTC"] {
            assert_eq!(parse_decode_options(&with("tz", json!(bad))).unwrap_err(), msg, "{bad}");
        }
        assert_eq!(parse_decode_options(&with("tz", json!(3))).unwrap_err(), msg);
        let mut b = base();
        b.as_object_mut().unwrap().remove("tz");
        assert_eq!(parse_decode_options(&b).unwrap_err(), msg);
    }
    #[test]
    fn prefix_rules() {
        let msg = "requestIdPrefix must be at most 32 printable ASCII characters";
        assert_eq!(parse_decode_options(&with("requestIdPrefix", json!("x".repeat(32)))).unwrap().prefix.len(), 32);
        for bad in [json!("x".repeat(33)), json!("a\tb"), json!("caf\u{e9}"), json!(4)] {
            assert_eq!(parse_decode_options(&with("requestIdPrefix", bad)).unwrap_err(), msg);
        }
    }
    #[test]
    fn poc_format_defaults_and_refuses_other_names() {
        let msg = "poc_format must be facility_ward or district_facility_ward";
        assert_eq!(parse_decode_options(&base()).unwrap().poc_format, PocFormat::FacilityWard);
        assert_eq!(parse_decode_options(&with("poc_format", json!(null))).unwrap().poc_format, PocFormat::FacilityWard);
        assert_eq!(parse_decode_options(&with("poc_format", json!("district_facility_ward"))).unwrap().poc_format, PocFormat::DistrictFacilityWard);
        for bad in [json!("ward"), json!(""), json!(3), json!(true)] {
            assert_eq!(parse_decode_options(&with("poc_format", bad)).unwrap_err(), msg);
        }
    }
    #[test]
    fn table_is_bracketed() {
        assert_eq!(table("DisaGlobal", "PARMDICT"), "[DisaGlobal].[dbo].[PARMDICT]");
    }
}
