//! The SELECT statements CE runs to copy the source database.
//!
//! CE runs each statement itself and pages with `{{limit}}` and `{{after}}`. Detail
//! statements take the page's keys through `{{keys}}`. Every name is in brackets so CE's
//! word check never sees it.

use crate::options::{table, CopyOptions, ReferenceOptions};
use serde_json::{json, Value};

/// A dictionary set: one table, keyed by `key` (a SQL expression), no detail queries.
fn dictionary(name: &str, tbl: &str, key: &str) -> Value {
    let sql = format!(
        "SELECT TOP ({{{{limit}}}}) {key} AS [__key], * FROM {tbl} WHERE {key} > {{{{after}}}} ORDER BY {key}"
    );
    json!({ "name": name, "keyQuery": { "sql": sql }, "detailQueries": [] })
}

/// A detail query for one table, matched on `column` and ordered by `order`.
fn detail(name: &str, key_expr: &str, tbl: &str, column: &str, order: &str) -> Value {
    let sql = format!(
        "SELECT {key_expr} AS [__key], * FROM {tbl} WHERE {column} IN ({{{{keys}}}}) ORDER BY {order}"
    );
    json!({ "name": name, "sql": sql })
}

fn requests(o: &CopyOptions) -> Value {
    let d = |n: &str| table(&o.data_db, n);
    let reg = d("REGDAT4");
    let key = format!(
        "SELECT TOP ({{{{limit}}}}) [LabNo] FROM {reg} WHERE [LabNo] > {{{{after}}}} ORDER BY [LabNo]"
    );
    json!({
        "name": "requests",
        "keyQuery": { "sql": key },
        "detailQueries": [
            detail("registration", "[LabNo]", &reg, "[LabNo]", "[LabNo]"),
            detail("tests", "[LABNO]", &d("TESTDATA"), "[LABNO]", "[LABNO], [TESTCODE], [TESTINDEX]"),
            detail("texts", "[LABNO]", &d("TXT1DATA"), "[LABNO]", "[LABNO], [TESTCODE], [TESTINDEX], [FRAMEREF]"),
            detail("audit", "[LABNO]", &d("AUDTDATA"), "[LABNO]", "[LABNO], [AUDDateTime], [OCCURS], [WS]"),
            detail("births", "[LABNO]", &d("RDOBIDX4"), "[LABNO]", "[LABNO], [DOBDATE]"),
            detail("taken", "RTRIM([INVOICENO])", &d("RTKNIDX5"), "[INVOICENO]", "[INVOICENO], [TAKENDATE]"),
        ],
    })
}

/// The v1 `Requests` columns the check reads from a twin row (`check_request.rs`, `twin.rs`).
const V1_REQUEST_COLUMNS: [&str; 13] = [
    "RequestID", "OBRSetID", "LIMSPanelCode", "LIMSPointOfCareDesc", "RequestingFacilityCode", "LIMSSpecimenSourceCode",
    "SpecimenDateTime", "ReceivedDateTime", "HL7PriorityCode", "HL7SexCode", "ICD10ClinicalInfoCodes", "Therapy", "ClinicalInfo",
];
/// The v1 `LabResults` columns the check reads from a twin row (`twin.rs`).
const V1_RESULT_COLUMNS: [&str; 13] = [
    "RequestID", "OBRSetID", "OBXSetID", "OBXSubID", "LIMSObservationCode", "LIMSObservationDesc", "LIMSRptResult",
    "LIMSCodedValue", "HL7ResultTypeCode", "HL7AbnormalFlagCodes", "LIMSRptRange", "SIValue", "SIUnits",
];

/// A v1 detail: the named columns of rows whose `RequestID` is a key of the page.
fn v1_detail(name: &str, tbl: &str, columns: &[&str], order: &str) -> Value {
    let list = columns.iter().map(|c| format!("[{c}]")).collect::<Vec<_>>().join(", ");
    let sql = format!("SELECT [RequestID] AS [__key], {list} FROM {tbl} WHERE [RequestID] IN ({{{{keys}}}}) ORDER BY {order}");
    json!({ "name": name, "sql": sql })
}

/// The one set of the reference copy: the v1 request ids that start with the prefix, and their
/// request and result rows. The prefix holds only letters and digits (see `options.rs`), so it
/// needs no escape in the literal or in the `LIKE` pattern.
fn twins(r: &ReferenceOptions) -> Value {
    let requests = table(&r.v1_db, "Requests");
    // With no prefix every v1 request is read: `LIKE '%'` would also read them all, but would ask
    // SQL Server to test a pattern on each one.
    let filter = if r.prefix.is_empty() { String::new() } else { format!("[RequestID] LIKE '{}%' AND ", r.prefix) };
    let key = format!(
        "SELECT DISTINCT TOP ({{{{limit}}}}) [RequestID] FROM {requests} WHERE {filter}[RequestID] > {{{{after}}}} ORDER BY [RequestID]"
    );
    json!({
        "name": "twins",
        "keyQuery": { "sql": key },
        "detailQueries": [
            v1_detail("requests", &requests, &V1_REQUEST_COLUMNS, "[RequestID], [OBRSetID]"),
            v1_detail("results", &table(&r.v1_db, "LabResults"), &V1_RESULT_COLUMNS, "[RequestID], [OBRSetID], [OBXSetID], [OBXSubID]"),
        ],
    })
}

/// The seven sets, in the order CE copies them. The small dictionaries come first because
/// decoding needs them. `requests` is last because it is millions of rows. With the role
/// `reference`, the one set `twins` instead.
pub fn copy(o: &CopyOptions) -> Value {
    if let Some(r) = &o.reference {
        return json!({ "sets": [twins(r)] });
    }
    if let Some(v) = &o.v1_source {
        return crate::v1::read::copy(v);
    }
    let g = |n: &str| table(&o.global_db, n);
    let comment_key = "RIGHT('0000000000' + CAST([CONTEXT] AS varchar(10)), 10) + '|' + [CODE]";
    json!({
        "sets": [
            dictionary("parameters", &g("PARMDICT"), "[CODE]"),
            dictionary("panels", &g("TESTDICT"), "[CODE]"),
            dictionary("locations", &g("LOCNDIC4"), "[CODE]"),
            dictionary("users", &table(&o.dict_db, "USERDIC6"), "[CODE]"),
            dictionary("comments", &g("COMMDICT"), comment_key),
            dictionary("wards", &g("WARDDICT"), "[CODE1] + '|' + [CODE2]"),
            requests(o),
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::options::parse_copy_options;
    use serde_json::json;

    fn default_options() -> CopyOptions {
        parse_copy_options(&json!({})).unwrap()
    }
    fn sets() -> Vec<Value> {
        copy(&default_options())["sets"].as_array().unwrap().clone()
    }
    fn set(name: &str) -> Value {
        sets().into_iter().find(|s| s["name"] == name).unwrap()
    }
    fn all_statements(sets: &[Value]) -> Vec<String> {
        let mut out = vec![];
        for s in sets {
            out.push(s["keyQuery"]["sql"].as_str().unwrap().to_string());
            for d in s["detailQueries"].as_array().unwrap() {
                out.push(d["sql"].as_str().unwrap().to_string());
            }
        }
        out
    }

    #[test]
    fn seven_sets_in_order() {
        let names: Vec<_> = sets().iter().map(|s| s["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["parameters", "panels", "locations", "users", "comments", "wards", "requests"]);
    }

    #[test]
    fn requests_has_six_details_in_order() {
        let r = set("requests");
        let names: Vec<_> = r["detailQueries"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["registration", "tests", "texts", "audit", "births", "taken"]);
    }

    #[test]
    fn dictionary_sets_have_no_details() {
        for s in sets().iter().filter(|s| s["name"] != "requests") {
            assert_eq!(s["detailQueries"], json!([]));
        }
    }

    #[test]
    fn every_key_query_has_after_and_limit_once_and_orders_by_its_key() {
        for s in sets() {
            let sql = s["keyQuery"]["sql"].as_str().unwrap().to_string();
            assert_eq!(sql.matches("{{after}}").count(), 1, "{sql}");
            assert_eq!(sql.matches("{{limit}}").count(), 1, "{sql}");
            assert!(sql.contains("ORDER BY"), "{sql}");
        }
    }

    #[test]
    fn every_detail_has_keys_once_and_starts_with_the_key_column() {
        for d in set("requests")["detailQueries"].as_array().unwrap() {
            let sql = d["sql"].as_str().unwrap();
            assert_eq!(sql.matches("{{keys}}").count(), 1, "{sql}");
            assert!(sql.starts_with("SELECT "), "{sql}");
            assert!(sql.contains(" AS [__key], * FROM "), "{sql}");
        }
    }

    #[test]
    fn the_requests_key_query_is_exact() {
        assert_eq!(
            set("requests")["keyQuery"]["sql"],
            "SELECT TOP ({{limit}}) [LabNo] FROM [DisalabData].[dbo].[REGDAT4] WHERE [LabNo] > {{after}} ORDER BY [LabNo]"
        );
    }

    #[test]
    fn the_taken_detail_is_exact() {
        assert_eq!(
            set("requests")["detailQueries"][5]["sql"],
            "SELECT RTRIM([INVOICENO]) AS [__key], * FROM [DisalabData].[dbo].[RTKNIDX5] WHERE [INVOICENO] IN ({{keys}}) ORDER BY [INVOICENO], [TAKENDATE]"
        );
    }

    #[test]
    fn the_comments_key_query_is_exact() {
        assert_eq!(
            set("comments")["keyQuery"]["sql"],
            "SELECT TOP ({{limit}}) RIGHT('0000000000' + CAST([CONTEXT] AS varchar(10)), 10) + '|' + [CODE] AS [__key], * FROM [DisaGlobal].[dbo].[COMMDICT] WHERE RIGHT('0000000000' + CAST([CONTEXT] AS varchar(10)), 10) + '|' + [CODE] > {{after}} ORDER BY RIGHT('0000000000' + CAST([CONTEXT] AS varchar(10)), 10) + '|' + [CODE]"
        );
    }

    #[test]
    fn the_wards_key_query_is_exact() {
        assert_eq!(
            set("wards")["keyQuery"]["sql"],
            "SELECT TOP ({{limit}}) [CODE1] + '|' + [CODE2] AS [__key], * FROM [DisaGlobal].[dbo].[WARDDICT] WHERE [CODE1] + '|' + [CODE2] > {{after}} ORDER BY [CODE1] + '|' + [CODE2]"
        );
    }

    #[test]
    fn database_names_reach_every_statement() {
        let o = parse_copy_options(&json!({ "dataDb": "D1", "globalDb": "G1", "dictDb": "X1" })).unwrap();
        let v = copy(&o);
        let stmts = all_statements(v["sets"].as_array().unwrap());
        assert_eq!(stmts.len(), 13);
        for s in &stmts {
            assert!(!s.contains("Disa"), "{s}");
        }
        assert!(stmts.iter().any(|s| s.contains("[D1].[dbo]")));
        assert!(stmts.iter().any(|s| s.contains("[G1].[dbo]")));
        assert!(stmts.iter().any(|s| s.contains("[X1].[dbo]")));
    }

    #[test]
    fn no_statement_holds_a_word_ce_refuses() {
        let mut stmts = all_statements(&sets());
        stmts.extend(all_statements(&reference_sets()));
        assert_eq!(stmts.len(), 16);
        let banned = ["set", "use", "open", "close", "save", "add", "return", "begin", "if", "copy", "call", "merge", "create", "update", "delete", "into", "exec", "declare"];
        for sql in stmts {
            let mut rest = String::new();
            let mut skip: Option<char> = None;
            for c in sql.chars() {
                match skip {
                    Some(end) => {
                        if c == end {
                            skip = None;
                            rest.push(' ');
                        }
                    }
                    None => match c {
                        '[' => skip = Some(']'),
                        '\'' => skip = Some('\''),
                        _ => rest.push(c),
                    },
                }
            }
            for w in rest.split(|c: char| !c.is_alphanumeric() && c != '_').filter(|w| !w.is_empty()) {
                assert!(!banned.contains(&w.to_lowercase().as_str()), "{w} in {sql}");
            }
        }
    }

    #[test]
    fn names_and_lengths_fit_ce() {
        for s in sets().into_iter().chain(reference_sets()) {
            let n = s["name"].as_str().unwrap();
            assert!(!n.is_empty() && n.len() <= 40 && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'), "{n}");
            assert!(s["keyQuery"]["sql"].as_str().unwrap().len() < 20_000);
            let ds = s["detailQueries"].as_array().unwrap();
            assert!(ds.len() <= 12);
            for d in ds {
                let n = d["name"].as_str().unwrap();
                assert!(!n.is_empty() && n.len() <= 40 && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'), "{n}");
                assert!(d["sql"].as_str().unwrap().len() < 20_000);
            }
        }
    }

    #[test]
    fn import_copy_refuses_a_bad_database_name() {
        let e = crate::import_copy(&json!({ "options": { "dataDb": "a;b" } })).unwrap_err();
        assert_eq!(e, "dataDb must be 1 to 64 letters, digits or underscores");
    }

    #[test]
    fn import_copy_with_null_options_uses_defaults() {
        let v = crate::import_copy(&json!({ "options": null })).unwrap();
        assert_eq!(v["sets"].as_array().unwrap().len(), 7);
        let v = crate::import_copy(&Value::Null).unwrap();
        assert_eq!(v["sets"].as_array().unwrap().len(), 7);
    }

    /// `import_copy` with the reference role, the prefix `TZDISA`, and `extra` on top.
    fn reference_copy(extra: Value) -> Result<Value, String> {
        let mut o = json!({ "role": "reference", "requestIdPrefix": "TZDISA" });
        for (k, v) in extra.as_object().unwrap() {
            o[k] = v.clone();
        }
        crate::import_copy(&json!({ "options": o }))
    }
    fn reference_sets() -> Vec<Value> {
        reference_copy(json!({})).unwrap()["sets"].as_array().unwrap().clone()
    }

    #[test]
    fn the_reference_copy_is_one_set_with_two_details() {
        let s = reference_sets();
        assert_eq!(s.len(), 1);
        assert_eq!(s[0]["name"], "twins");
        let names: Vec<_> = s[0]["detailQueries"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["requests", "results"]);
    }

    #[test]
    fn the_reference_key_query_is_exact() {
        assert_eq!(
            reference_sets()[0]["keyQuery"]["sql"],
            "SELECT DISTINCT TOP ({{limit}}) [RequestID] FROM [OpenLDRData].[dbo].[Requests] WHERE [RequestID] LIKE 'TZDISA%' AND [RequestID] > {{after}} ORDER BY [RequestID]"
        );
    }

    #[test]
    fn the_reference_details_are_exact() {
        let s = reference_sets();
        assert_eq!(
            s[0]["detailQueries"][0]["sql"],
            "SELECT [RequestID] AS [__key], [RequestID], [OBRSetID], [LIMSPanelCode], [LIMSPointOfCareDesc], [RequestingFacilityCode], [LIMSSpecimenSourceCode], [SpecimenDateTime], [ReceivedDateTime], [HL7PriorityCode], [HL7SexCode], [ICD10ClinicalInfoCodes], [Therapy], [ClinicalInfo] FROM [OpenLDRData].[dbo].[Requests] WHERE [RequestID] IN ({{keys}}) ORDER BY [RequestID], [OBRSetID]"
        );
        assert_eq!(
            s[0]["detailQueries"][1]["sql"],
            "SELECT [RequestID] AS [__key], [RequestID], [OBRSetID], [OBXSetID], [OBXSubID], [LIMSObservationCode], [LIMSObservationDesc], [LIMSRptResult], [LIMSCodedValue], [HL7ResultTypeCode], [HL7AbnormalFlagCodes], [LIMSRptRange], [SIValue], [SIUnits] FROM [OpenLDRData].[dbo].[LabResults] WHERE [RequestID] IN ({{keys}}) ORDER BY [RequestID], [OBRSetID], [OBXSetID], [OBXSubID]"
        );
    }

    #[test]
    fn the_reference_statements_carry_the_tokens_once() {
        let s = &reference_sets()[0];
        let key = s["keyQuery"]["sql"].as_str().unwrap();
        assert_eq!((key.matches("{{after}}").count(), key.matches("{{limit}}").count()), (1, 1), "{key}");
        for d in s["detailQueries"].as_array().unwrap() {
            let sql = d["sql"].as_str().unwrap();
            assert_eq!(sql.matches("{{keys}}").count(), 1, "{sql}");
            assert!(sql.starts_with("SELECT [RequestID] AS [__key], [RequestID], "), "{sql}");
        }
    }

    #[test]
    fn the_v1_database_name_reaches_every_reference_statement() {
        let v = reference_copy(json!({ "v1Db": "V1_X" })).unwrap();
        let stmts = all_statements(v["sets"].as_array().unwrap());
        assert_eq!(stmts.len(), 3);
        for s in &stmts {
            assert!(s.contains("[V1_X].[dbo].[") && !s.contains("OpenLDRData"), "{s}");
        }
        for bad in [json!("a]b"), json!("a b"), json!(""), json!("a'b"), json!(5), json!("x".repeat(65))] {
            assert_eq!(reference_copy(json!({ "v1Db": bad })).unwrap_err(), "v1Db must be 1 to 64 letters, digits or underscores");
        }
    }

    #[test]
    fn the_prefix_is_a_literal_of_letters_and_digits() {
        let msg = "requestIdPrefix must be at most 32 letters or digits";
        let key = |p: &str| reference_copy(json!({ "requestIdPrefix": p })).unwrap()["sets"][0]["keyQuery"]["sql"].as_str().unwrap().to_string();
        assert!(key("Ab9").contains(" LIKE 'Ab9%' AND "));
        assert!(key(&"x".repeat(32)).contains(&format!("'{}%'", "x".repeat(32))));
        for bad in ["T'Z", "'", "TZ%", "T_Z", "T[Z", "T Z", "caf\u{e9}", &"x".repeat(33)] {
            assert_eq!(reference_copy(json!({ "requestIdPrefix": bad })).unwrap_err(), msg, "{bad}");
        }
        for bad in [json!(5), json!(["TZ"])] {
            assert_eq!(reference_copy(json!({ "requestIdPrefix": bad })).unwrap_err(), msg, "{bad}");
        }
    }

    // A site whose v1 stored bare lab numbers (Zambia) has no prefix. Its reference reads every v1
    // request, and the check looks each one up by the bare lab number (`twin::twin_key`).
    #[test]
    fn a_reference_with_no_prefix_reads_every_v1_request() {
        let with_prefix = reference_copy(json!({ "requestIdPrefix": "TZ" })).unwrap();
        for o in [json!({}), json!({ "requestIdPrefix": "" }), json!({ "requestIdPrefix": null })] {
            let mut opts = o.clone();
            opts["role"] = json!("reference");
            let c = crate::import_copy(&json!({ "options": opts })).unwrap();
            let key = c["sets"][0]["keyQuery"]["sql"].as_str().unwrap();
            assert!(!key.contains("LIKE"), "{o}: {key}");
            assert!(key.contains("WHERE [RequestID] > {{after}} ORDER BY [RequestID]"), "{o}: {key}");
            // Only the key query changes: the two details read the same columns either way.
            assert_eq!(c["sets"][0]["detailQueries"], with_prefix["sets"][0]["detailQueries"], "{o}");
        }
    }

    #[test]
    fn any_other_role_is_refused() {
        for bad in [json!("Reference"), json!("x"), json!(""), json!(" reference"), json!(5), json!(true), json!({})] {
            assert_eq!(reference_copy(json!({ "role": bad })).unwrap_err(), "role must be source, reference or left out", "{bad}");
        }
    }

    #[test]
    fn a_kind_changes_no_statement() {
        let today = crate::import_copy(&json!({ "options": {} })).unwrap().to_string();
        for o in [json!({ "role": "source" }), json!({ "kind": "lab-system" }), json!({ "role": "source", "kind": "lab-system" })] {
            assert_eq!(crate::import_copy(&json!({ "options": o })).unwrap().to_string(), today, "{o}");
        }
        let reference = reference_copy(json!({})).unwrap().to_string();
        assert_eq!(reference_copy(json!({ "kind": "openldr-v1" })).unwrap().to_string(), reference);
    }

    #[test]
    fn a_kind_the_role_forbids_is_refused_by_the_copy() {
        assert_eq!(reference_copy(json!({ "kind": "lab-system" })).unwrap_err(), "a reference must be OpenLDR v1");
    }

    #[test]
    fn no_role_gives_the_source_copy_unchanged() {
        let today = crate::import_copy(&json!({ "options": {} })).unwrap();
        assert_eq!(today, copy(&default_options()));
        // The reference options are not read without the role, even when they would be refused.
        for o in [json!({ "role": null }), json!({ "v1Db": "a;b", "requestIdPrefix": "T'Z" })] {
            let v = crate::import_copy(&json!({ "options": o })).unwrap();
            assert_eq!(v.to_string(), today.to_string(), "{o}");
        }
    }

    /// The text literals passed to a v1 row reader in the code of `src` outside its tests. A row
    /// reader is a call of one of `readers`. `__key` is left out: CE puts it on every detail row.
    fn columns_in(src: &str, readers: &[&str]) -> std::collections::BTreeSet<String> {
        let code = src.split("#[cfg(test)]").next().unwrap();
        let bytes = code.as_bytes();
        let mut out = std::collections::BTreeSet::new();
        for reader in readers {
            let call = format!("{reader}(");
            for (at, _) in code.match_indices(&call) {
                let before = code[..at].chars().last();
                if before.is_some_and(|c| c.is_alphanumeric() || c == '_') {
                    continue;
                }
                let (mut depth, mut i, mut lit) = (0usize, at + call.len() - 1, None::<usize>);
                while i < bytes.len() {
                    match (bytes[i], lit) {
                        (b'"', None) => lit = Some(i + 1),
                        (b'"', Some(from)) => {
                            out.insert(code[from..i].to_string());
                            lit = None;
                        }
                        (b'(', None) => depth += 1,
                        (b')', None) => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        _ => {}
                    }
                    i += 1;
                }
            }
        }
        out.remove("__key");
        out
    }

    /// The bracketed names a detail selects after `__key`.
    fn columns_selected(sql: &str) -> Vec<String> {
        let list = sql.split(" AS [__key], ").nth(1).unwrap().split(" FROM ").next().unwrap();
        list.split(", ").map(|c| c.trim_start_matches('[').trim_end_matches(']').to_string()).collect()
    }

    #[test]
    fn every_column_the_check_reads_from_a_twin_row_is_selected() {
        // Every function or closure that reads a twin row column by name. A new one must be added here.
        let readers = ["row.get", "text_of", "number_of", "js_text_of", "v1_cell", "own", "col", "numbers", "sorted_by", "order_key"];
        let mut read = std::collections::BTreeSet::new();
        for src in [include_str!("twin.rs"), include_str!("check_request.rs"), include_str!("check_results.rs"), include_str!("decode.rs")] {
            read.extend(columns_in(src, &readers));
        }
        let s = &reference_sets()[0];
        let requests = columns_selected(s["detailQueries"][0]["sql"].as_str().unwrap());
        let results = columns_selected(s["detailQueries"][1]["sql"].as_str().unwrap());
        let selected: std::collections::BTreeSet<String> = requests.iter().chain(&results).cloned().collect();
        // The scan finds the columns: a scan that finds nothing would pass the check below.
        assert!(read.len() >= 24, "{read:?}");
        let missing: Vec<&String> = read.difference(&selected).collect();
        assert!(missing.is_empty(), "read but not selected: {missing:?}");
        let unread: Vec<&String> = selected.difference(&read).collect();
        assert!(unread.is_empty(), "selected but never read: {unread:?}");
        // decode.rs refuses a row without a text RequestID and reads the order columns as numbers.
        for c in ["RequestID", "OBRSetID"] {
            assert!(requests.contains(&c.to_string()) && results.contains(&c.to_string()), "{c}");
        }
        for c in ["OBXSetID", "OBXSubID"] {
            assert!(results.contains(&c.to_string()), "{c}");
        }
    }

    #[test]
    fn the_column_scan_finds_a_call_and_skips_a_longer_name() {
        let src = "fn a() { text_of(row, \"Aa\"); my_col(\"Bb\"); col(\"Cc\"); row.get(\"__key\") }\n#[cfg(test)]\ncol(\"Dd\")";
        let got: Vec<String> = columns_in(src, &["text_of", "col", "row.get"]).into_iter().collect();
        assert_eq!(got, ["Aa", "Cc"]);
    }
}
