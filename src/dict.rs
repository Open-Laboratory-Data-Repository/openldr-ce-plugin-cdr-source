//! The dictionaries, held in memory. Built from the rows CE copies.

use crate::sqlcmp::sql_key;
use crate::text::{base64_decode, fix_bytes, fix_text, is_empty, js_trim, latin1, Chars};
use serde_json::{Map, Value};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq)]
pub struct Parameter {
    pub code: String,
    pub description: String,
    pub abbreviation: String,
    pub context: i64,
    pub units: String,
    pub reference: String,
    pub raw: Chars,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Location {
    pub code: String,
    pub description: String,
    pub address: [String; 4],
}

#[derive(Debug, Clone, PartialEq)]
pub struct Ward {
    pub description: Option<String>,
}

#[derive(Debug, Default)]
pub struct Dictionaries {
    parameters: HashMap<String, Parameter>,
    comments: HashMap<(i64, String), String>,
    locations: HashMap<String, Location>,
    wards: HashMap<(String, String), Ward>,
}

/// The facility value that means "any facility".
const ANY_FACILITY: &str = "@@@@@";

/// Where the ward record keeps its description: a length byte, then the text.
const WARD_DESCRIPTION_LENGTH_AT: usize = 14;

/// The rows of one set. A missing or null set is empty. Anything else must be a list of objects.
pub(crate) fn rows<'a>(v: &'a Value, set: &str) -> Result<Vec<&'a Map<String, Value>>, String> {
    let bad = || format!("{set} must be a list of rows");
    match v.get(set) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(list)) => list.iter().map(|r| r.as_object().ok_or_else(bad)).collect(),
        Some(_) => Err(bad()),
    }
}

/// A text column. Null, missing and other types read as empty text. A number reads as its digits.
pub(crate) fn column(row: &Map<String, Value>, name: &str) -> String {
    match row.get(name) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

/// A binary column, as the bytes it holds.
pub(crate) fn bytes_column(row: &Map<String, Value>, name: &str) -> Vec<u8> {
    match row.get(name) {
        Some(Value::String(s)) => base64_decode(s),
        _ => Vec::new(),
    }
}

pub(crate) fn parameter_from_bytes(bytes: &[u8]) -> Parameter {
    let raw = latin1(bytes);
    let data = fix_bytes(&raw);
    // Differs on purpose from the toolchain, which reads a context byte of 9 to 13 or 160 (0xA0) as
    // blank, because a JavaScript trim strips those bytes.
    // Here only 0 and 32 mean no context: a NUL and a space look the same once NUL becomes a space.
    let context = match bytes.get(121) {
        Some(&c) if c != 0 && c != 32 => c as i64,
        _ => -1,
    };
    Parameter {
        code: fix_text(&data, 4, 11),
        description: fix_text(&data, 12, 42),
        abbreviation: fix_text(&data, 43, 53),
        context,
        units: unit_text(&data),
        reference: fix_text(&data, 214, 260),
        raw,
    }
}

/// The units field at 126 to 136. The source writes the micro sign two ways: byte 0xE6, its code in
/// DOS code page 437, in 37 of the 38 Tanzania units that have one, and byte 0xB5, its Latin-1 code,
/// in the other. Read as Latin-1, 0xE6 is `æ`, which no unit uses, so it becomes the micro sign
/// U+00B5, the same character 0xB5 gives. Nothing else in the field changes: a cp437 decode of the
/// whole field would turn the 0xB5 unit into `╡g/ml` (fault catalogue, demo.4 item 12).
fn unit_text(data: &[char]) -> String {
    fix_text(data, 126, 136).replace('\u{e6}', "\u{b5}")
}

/// `WARDDICT.decodedDescription`: the column when it has text, else the length-prefixed text in
/// the record.
fn ward_description(column_text: &str, status: &[u8]) -> Option<String> {
    if !is_empty(column_text) {
        return Some(column_text.to_string());
    }
    let bytes = latin1(status);
    let len = *bytes.get(WARD_DESCRIPTION_LENGTH_AT)? as usize;
    let from = WARD_DESCRIPTION_LENGTH_AT + 1;
    if len == 0 || bytes.len() < from + len {
        return None;
    }
    let text: String = bytes[from..from + len].iter().collect();
    let text = js_trim(&text);
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

impl Dictionaries {
    /// Reads the sets `parameters`, `comments`, `locations` and `wards`. A missing set is empty.
    /// `panels` and `users` are checked for shape and then ignored: nothing looks them up yet.
    /// When two rows give one key, the first wins.
    pub fn from_rows(v: &Value) -> Result<Dictionaries, String> {
        let mut d = Dictionaries::default();

        for row in rows(v, "parameters")? {
            let parameter = parameter_from_bytes(&bytes_column(row, "PARMDICT_STATUS"));
            d.parameters.entry(sql_key(&column(row, "CODE"))).or_insert(parameter);
        }

        for row in rows(v, "comments")? {
            // A null context equals nothing in SQL, so such a row can never be found.
            let context = match row.get("CONTEXT") {
                Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
                _ => None,
            };
            if let Some(context) = context {
                let code = column(row, "CODE");
                let key = (context, sql_key(code.trim_matches(' ')));
                d.comments.entry(key).or_insert_with(|| column(row, "DESCRIPTION"));
            }
        }

        for row in rows(v, "locations")? {
            let code = column(row, "CODE");
            let location = Location {
                description: column(row, "DESCRIPTION"),
                address: [
                    column(row, "POSTAL_ADDRESS1"),
                    column(row, "POSTAL_ADDRESS2"),
                    column(row, "POSTAL_ADDRESS3"),
                    column(row, "POSTAL_ADDRESS4"),
                ],
                code: code.clone(),
            };
            d.locations.entry(sql_key(&code)).or_insert(location);
        }

        for row in rows(v, "wards")? {
            let key = (sql_key(&column(row, "CODE1")), sql_key(&column(row, "CODE2")));
            let description = ward_description(&column(row, "DESCRIPTION"), &bytes_column(row, "WARDDICT_STATUS"));
            d.wards.entry(key).or_insert(Ward { description });
        }

        rows(v, "panels")?;
        rows(v, "users")?;
        Ok(d)
    }

    pub fn parameter(&self, code: &str) -> Option<&Parameter> {
        self.parameters.get(&sql_key(code))
    }

    /// The description of the first row for that context and code.
    pub fn comment(&self, context: i64, code: &str) -> Option<&str> {
        self.comments.get(&(context, sql_key(code))).map(String::as_str)
    }

    pub fn location(&self, code: &str) -> Option<&Location> {
        self.locations.get(&sql_key(code))
    }

    /// The ward's description: the facility's own row first, then the any-facility row. A blank
    /// ward finds nothing. A row with no description counts as a miss, so the lookup falls on.
    pub fn ward(&self, facility: &str, ward: &str) -> Option<&str> {
        let ward = js_trim(ward);
        if ward.is_empty() {
            return None;
        }
        let find = |facility: &str| {
            let key = (sql_key(facility), sql_key(ward));
            self.wards.get(&key).and_then(|w| w.description.as_deref())
        };
        let facility = js_trim(facility);
        if !facility.is_empty() {
            if let Some(found) = find(facility) {
                return Some(found);
            }
        }
        find(ANY_FACILITY)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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

    fn rec(len: usize, parts: &[(usize, &[u8])]) -> Vec<u8> {
        let mut b = vec![0u8; len];
        for (at, bytes) in parts {
            b[*at..*at + bytes.len()].copy_from_slice(bytes);
        }
        b
    }

    fn parm_row(code: &str, status: &[u8]) -> Value {
        json!({ "__key": code, "DATESTAMP": "2020-01-01 00:00:00.000", "CODE": code,
                "DESCRIPTION": "DAMAGED", "ABBREV": "DAMAGED", "ACTIVE": 1, "PARMDICT_STATUS": b64(status) })
    }

    fn parm_bytes(context: u8) -> Vec<u8> {
        rec(300, &[
            (0, &[7]), (4, b"HIVVQ  "), (12, b"HIV viral load"), (43, b"VL"),
            (121, &[context]), (126, b"copies/mL"), (214, b"< 20 copies"),
        ])
    }

    fn dict(v: Value) -> Dictionaries {
        Dictionaries::from_rows(&v).unwrap()
    }

    #[test]
    fn a_parameter_is_found_whatever_its_case_or_padding() {
        let d = dict(json!({ "parameters": [parm_row("HIVVQ", &parm_bytes(50))] }));
        assert!(d.parameter("hivvq  ").is_some());
        assert!(d.parameter("HIVVQ").is_some());
        assert!(d.parameter("HivvQ").is_some());
        assert!(d.parameter("HIVV").is_none());
        // A padded stored code is found by the bare one.
        let d = dict(json!({ "parameters": [parm_row("HIVVQ   ", &parm_bytes(50))] }));
        assert!(d.parameter("HIVVQ").is_some());
    }

    // demo.4 item 12: the CD counts showed `cells\æL`. The source wrote the micro sign as byte
    // 0xE6 (DOS code page 437) in 37 of the 38 Tanzania units that have one, and as 0xB5 (Latin-1)
    // in the other. Both must read as the micro sign. The backslash is in the source and stays.
    #[test]
    fn a_unit_micro_sign_reads_the_same_from_either_byte() {
        let unit = |b: &[u8]| {
            let bytes = rec(300, &[(0, &[7]), (4, b"CD4    "), (126, b)]);
            dict(json!({ "parameters": [parm_row("CD4", &bytes)] })).parameter("CD4").unwrap().units.clone()
        };
        assert_eq!(unit(b"cells\\\xe6L"), "cells\\\u{b5}L");
        assert_eq!(unit(b"\xb5g/ml"), "\u{b5}g/ml");
        assert_eq!(unit(b"\xe6mol/L"), "\u{b5}mol/L");
        assert_eq!(unit(b"copies/mL"), "copies/mL");
    }

    #[test]
    fn every_parameter_field_comes_from_the_bytes_not_the_columns() {
        let d = dict(json!({ "parameters": [parm_row("HIVVQ", &parm_bytes(50))] }));
        let p = d.parameter("HIVVQ").unwrap();
        assert_eq!(p.code, "HIVVQ");
        assert_eq!(p.description, "HIV viral load");
        assert_eq!(p.abbreviation, "VL");
        assert_eq!(p.context, 50);
        assert_eq!(p.units, "copies/mL");
        assert_eq!(p.reference, "< 20 copies");
        assert_eq!(p.raw.len(), 300);
        assert_eq!(p.raw[0], '\u{7}');
        assert_eq!(p.raw[1], '\0');
    }

    #[test]
    fn a_context_byte_from_9_to_13_is_a_context() {
        for c in [9u8, 10, 11, 12, 13, 50, 97, 160] {
            let mut b = vec![0u8; 2017];
            b[121] = c;
            assert_eq!(parameter_from_bytes(&b).context, c as i64, "byte {c}");
        }
    }

    #[test]
    fn a_context_byte_of_0_or_32_or_a_short_record_is_no_context() {
        for c in [0u8, 32] {
            let mut b = vec![0u8; 2017];
            b[121] = c;
            assert_eq!(parameter_from_bytes(&b).context, -1, "byte {c}");
        }
        assert_eq!(parameter_from_bytes(&[0u8; 100]).context, -1);
    }

    #[test]
    fn a_parameter_with_no_bytes_still_loads_with_empty_fields() {
        let d = dict(json!({ "parameters": [{ "CODE": "X" }] }));
        let p = d.parameter("X").unwrap();
        assert_eq!((p.code.as_str(), p.description.as_str(), p.context), ("", "", -1));
        assert!(p.raw.is_empty());
    }

    #[test]
    fn a_parameter_row_with_no_code_column_is_stored_under_the_empty_key() {
        let d = dict(json!({ "parameters": [{ "PARMDICT_STATUS": b64(&parm_bytes(50)) }] }));
        assert!(d.parameter("").is_some());
        assert!(d.parameter("HIVVQ").is_none());
    }

    #[test]
    fn a_comment_is_found_by_context_and_trimmed_code() {
        let d = dict(json!({ "comments": [{ "CONTEXT": 50, "CODE": " ECOLI ", "DESCRIPTION": "E. coli" }] }));
        assert_eq!(d.comment(50, "ecoli"), Some("E. coli"));
        assert_eq!(d.comment(50, "ECOLI  "), Some("E. coli"));
        assert_eq!(d.comment(51, "ECOLI"), None);
        assert_eq!(d.comment(50, "OTHER"), None);
        // Leading spaces on the asked code are part of the comparison, as in the SQL.
        assert_eq!(d.comment(50, " ecoli"), None);
    }

    #[test]
    fn a_null_comment_description_is_an_empty_text() {
        let d = dict(json!({ "comments": [
            { "CONTEXT": 50, "CODE": "A", "DESCRIPTION": null },
            { "CONTEXT": 50, "CODE": "B" },
        ] }));
        assert_eq!(d.comment(50, "A"), Some(""));
        assert_eq!(d.comment(50, "B"), Some(""));
    }

    #[test]
    fn a_comment_row_with_no_context_never_matches() {
        let d = dict(json!({ "comments": [{ "CODE": "A", "DESCRIPTION": "x" }, { "CONTEXT": null, "CODE": "A", "DESCRIPTION": "y" }] }));
        for c in [-1, 0, 1, 50] {
            assert_eq!(d.comment(c, "A"), None);
        }
    }

    #[test]
    fn the_first_of_two_rows_with_one_key_wins() {
        let d = dict(json!({
            "parameters": [parm_row("HIVVQ", &parm_bytes(50)), parm_row("hivvq ", &rec(300, &[(4, b"HIVVQ"), (12, b"second")]))],
            "comments": [
                { "CONTEXT": 50, "CODE": "A", "DESCRIPTION": "first" },
                { "CONTEXT": 50, "CODE": " a", "DESCRIPTION": "second" },
            ],
            "locations": [
                { "CODE": "LOC01", "DESCRIPTION": "first" },
                { "CODE": "loc01 ", "DESCRIPTION": "second" },
            ],
            "wards": [
                { "CODE1": "L", "CODE2": "W", "DESCRIPTION": "first" },
                { "CODE1": "l", "CODE2": "w ", "DESCRIPTION": "second" },
            ],
        }));
        assert_eq!(d.parameter("HIVVQ").unwrap().description, "HIV viral load");
        assert_eq!(d.comment(50, "a"), Some("first"));
        assert_eq!(d.location("LOC01").unwrap().description, "first");
        assert_eq!(d.ward("L", "W"), Some("first"));
    }

    #[test]
    fn a_location_keeps_its_code_padding_and_reads_columns() {
        let d = dict(json!({ "locations": [{
            "__key": "k", "CODE": "LOC01  ", "DESCRIPTION": "Main clinic", "ABBREV": "MC",
            "POSTAL_ADDRESS1": "1 Road", "POSTAL_ADDRESS2": "Town", "POSTAL_ADDRESS3": null, "POSTAL_ADDRESS4": "ZZ",
        }] }));
        let l = d.location("loc01").unwrap();
        assert_eq!(l.code, "LOC01  ");
        assert_eq!(l.description, "Main clinic");
        assert_eq!(l.address, ["1 Road".to_string(), "Town".to_string(), String::new(), "ZZ".to_string()]);
        assert!(d.location("LOC02").is_none());
    }

    #[test]
    fn a_location_with_missing_columns_has_empty_text() {
        let d = dict(json!({ "locations": [{ "CODE": "L" }, { "CODE": null }] }));
        let l = d.location("L").unwrap();
        assert_eq!((l.description.as_str(), l.address.concat().as_str()), ("", ""));
        assert_eq!(d.location("").unwrap().code, "");
    }

    #[test]
    fn a_ward_falls_back_to_the_any_facility_row() {
        let d = dict(json!({ "wards": [
            { "CODE1": "LOC01", "CODE2": "W1", "DESCRIPTION": "Direct ward" },
            { "CODE1": "@@@@@", "CODE2": "W1", "DESCRIPTION": "Any facility ward" },
            { "CODE1": "@@@@@", "CODE2": "W2", "DESCRIPTION": "Only any" },
        ] }));
        assert_eq!(d.ward("LOC01", "W1"), Some("Direct ward"));
        assert_eq!(d.ward("OTHER", "W1"), Some("Any facility ward"));
        assert_eq!(d.ward("LOC01", "W2"), Some("Only any"));
        // An empty or blank facility goes straight to the any-facility row.
        assert_eq!(d.ward("", "W1"), Some("Any facility ward"));
        assert_eq!(d.ward("  ", "W1"), Some("Any facility ward"));
        assert_eq!(d.ward("LOC01", "W9"), None);
    }

    #[test]
    fn a_ward_lookup_trims_and_ignores_case_and_padding() {
        let d = dict(json!({ "wards": [{ "CODE1": "LOC01", "CODE2": "W1   ", "DESCRIPTION": "Ward one" }] }));
        assert_eq!(d.ward(" loc01 ", " w1 "), Some("Ward one"));
    }

    #[test]
    fn a_blank_ward_is_none_even_when_a_row_exists() {
        let d = dict(json!({ "wards": [{ "CODE1": "@@@@@", "CODE2": "", "DESCRIPTION": "x" }] }));
        assert_eq!(d.ward("LOC01", ""), None);
        assert_eq!(d.ward("LOC01", "   "), None);
        assert_eq!(d.ward("LOC01", "\t\n"), None);
    }

    #[test]
    fn a_ward_whose_direct_row_has_no_description_falls_back() {
        let d = dict(json!({ "wards": [
            { "CODE1": "LOC01", "CODE2": "W1", "DESCRIPTION": null, "WARDDICT_STATUS": b64(&[0u8; 20]) },
            { "CODE1": "@@@@@", "CODE2": "W1", "DESCRIPTION": "Any" },
        ] }));
        assert_eq!(d.ward("LOC01", "W1"), Some("Any"));
    }

    fn ward_status(len_byte: u8, text: &[u8]) -> String {
        b64(&rec(14 + 1 + text.len(), &[(14, &[len_byte]), (15, text)]))
    }

    #[test]
    fn a_ward_description_comes_from_the_record_when_the_column_is_empty() {
        let d = dict(json!({ "wards": [
            { "CODE1": "A", "CODE2": "W", "DESCRIPTION": null, "WARDDICT_STATUS": ward_status(5, b"Ward1") },
            { "CODE1": "B", "CODE2": "W", "DESCRIPTION": "   ", "WARDDICT_STATUS": ward_status(7, b" Ward2 ") },
            { "CODE1": "C", "CODE2": "W", "WARDDICT_STATUS": ward_status(5, b"Ward3") },
        ] }));
        assert_eq!(d.ward("A", "W"), Some("Ward1"));
        assert_eq!(d.ward("B", "W"), Some("Ward2")); // trimmed
        assert_eq!(d.ward("C", "W"), Some("Ward3"));
    }

    #[test]
    fn a_ward_column_wins_over_the_record_and_is_not_trimmed() {
        let d = dict(json!({ "wards": [
            { "CODE1": "A", "CODE2": "W", "DESCRIPTION": " Column ", "WARDDICT_STATUS": ward_status(5, b"Ward1") },
        ] }));
        assert_eq!(d.ward("A", "W"), Some(" Column "));
    }

    #[test]
    fn a_ward_record_that_is_short_or_empty_gives_no_description() {
        let none = |status: Option<String>| {
            let mut row = json!({ "CODE1": "A", "CODE2": "W", "DESCRIPTION": null });
            if let Some(s) = status {
                row["WARDDICT_STATUS"] = json!(s);
            }
            dict(json!({ "wards": [row] })).ward("A", "W").is_none()
        };
        assert!(none(None));
        assert!(none(Some(b64(&[0u8; 14])))); // too short for byte 14
        assert!(none(Some(ward_status(0, b"")))); // length 0
        assert!(none(Some(ward_status(9, b"abc")))); // length runs past the end
        assert!(none(Some(ward_status(3, b"   ")))); // only spaces
    }

    #[test]
    fn a_missing_set_is_empty() {
        let d = Dictionaries::from_rows(&json!({})).unwrap();
        assert!(d.parameter("X").is_none());
        assert!(d.comment(1, "X").is_none());
        assert!(d.location("X").is_none());
        assert!(d.ward("X", "Y").is_none());
        // A non-object input has no sets either.
        assert!(Dictionaries::from_rows(&Value::Null).unwrap().parameter("X").is_none());
        // Empty lists are fine.
        assert!(Dictionaries::from_rows(&json!({ "parameters": [], "wards": [] })).is_ok());
    }

    #[test]
    fn panels_and_users_are_accepted_and_ignored() {
        let d = dict(json!({ "panels": [{ "CODE": "P" }], "users": [{ "CODE": "U" }] }));
        assert!(d.parameter("P").is_none());
        assert!(d.parameter("U").is_none());
    }

    #[test]
    fn a_set_that_is_not_a_list_is_an_error() {
        for set in ["parameters", "comments", "locations", "wards", "panels", "users"] {
            let e = Dictionaries::from_rows(&json!({ set: "oops" })).err().unwrap();
            assert_eq!(e, format!("{set} must be a list of rows"));
            assert!(Dictionaries::from_rows(&json!({ set: {} })).is_err());
            assert!(Dictionaries::from_rows(&json!({ set: 5 })).is_err());
        }
    }

    #[test]
    fn a_row_that_is_not_an_object_is_an_error() {
        let e = Dictionaries::from_rows(&json!({ "wards": [{ "CODE1": "A" }, 5] })).err().unwrap();
        assert_eq!(e, "wards must be a list of rows");
        assert!(Dictionaries::from_rows(&json!({ "parameters": [null] })).is_err());
        assert!(Dictionaries::from_rows(&json!({ "comments": ["x"] })).is_err());
        assert!(Dictionaries::from_rows(&json!({ "locations": [[]] })).is_err());
    }

    #[test]
    fn a_row_with_no_columns_is_not_an_error_and_nothing_panics() {
        let d = dict(json!({ "parameters": [{}], "comments": [{}], "locations": [{}], "wards": [{}] }));
        assert!(d.parameter("").is_some());
        assert!(d.location("").is_some());
        assert!(d.ward("", "x").is_none());
        // Bad base64 and odd column types are tolerated.
        let d = dict(json!({
            "parameters": [{ "CODE": 5, "PARMDICT_STATUS": "!!!" }, { "CODE": "B", "PARMDICT_STATUS": 7 }],
            "wards": [{ "CODE1": 1, "CODE2": [], "WARDDICT_STATUS": {} }],
        }));
        assert!(d.parameter("B").is_some());
    }
}
