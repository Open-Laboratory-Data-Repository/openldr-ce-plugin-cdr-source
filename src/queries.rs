//! The SELECT statements CE runs to copy the source database.
//!
//! CE runs each statement itself and pages with `{{limit}}` and `{{after}}`. Detail
//! statements take the page's keys through `{{keys}}`. Every name is in brackets so CE's
//! word check never sees it.

use crate::options::{table, CopyOptions};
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

/// The seven sets, in the order CE copies them. The small dictionaries come first because
/// decoding needs them. `requests` is last because it is millions of rows.
pub fn copy(o: &CopyOptions) -> Value {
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
        let banned = ["set", "use", "open", "close", "save", "add", "return", "begin", "if", "copy", "call", "merge", "create", "update", "delete", "into", "exec", "declare"];
        for sql in all_statements(&sets()) {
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
        for s in sets() {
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
}
