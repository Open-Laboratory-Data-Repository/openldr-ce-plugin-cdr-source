//! The SELECT statements CE runs to read an OpenLDR v1 database as a source.
//!
//! One set, `requests`, keyed by request id. Each detail reads whole rows, with the key first,
//! as the reference copy's details do. The database name is checked in `options.rs`, so it sits
//! in brackets as typed.

use crate::options::{table, V1SourceOptions};
use serde_json::{json, Value};

const REQUEST_ORDER: &str = "[RequestID], [OBRSetID]";
const RESULT_ORDER: &str = "[RequestID], [OBRSetID], [OBXSetID], [OBXSubID]";
const PATIENT_ORDER: &str = "[RequestID]";
const AST_ORDER: &str = "[RequestID], [OBRSetID], [OBXSetID], [OBXSubID], [LIMSSubstanceCode]";

fn detail(name: &str, tbl: &str, order: &str) -> Value {
    let sql = format!("SELECT [RequestID] AS [__key], * FROM {tbl} WHERE [RequestID] IN ({{{{keys}}}}) ORDER BY {order}");
    json!({ "name": name, "sql": sql })
}

/// What `import_copy` returns for a source of kind `openldr-v1`: the one set `requests`.
pub fn copy(o: &V1SourceOptions) -> Value {
    let requests = table(&o.database, "Requests");
    let key = format!(
        "SELECT DISTINCT TOP ({{{{limit}}}}) [RequestID] FROM {requests} WHERE [RequestID] > {{{{after}}}} ORDER BY [RequestID]"
    );
    let mut details = vec![
        detail("requests", &requests, REQUEST_ORDER),
        detail("results", &table(&o.database, "LabResults"), RESULT_ORDER),
    ];
    if o.has_patients {
        details.push(detail("patients", &table(&o.database, "Patients"), PATIENT_ORDER));
    }
    if o.has_ast {
        details.push(detail("ast", &table(&o.database, "ASTResults"), AST_ORDER));
    }
    json!({ "sets": [{ "name": "requests", "keyQuery": { "sql": key }, "detailQueries": details }] })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::options::parse_copy_options;

    fn sets(o: Value) -> Value {
        let mut o = o;
        o["kind"] = json!("openldr-v1");
        crate::import_copy(&json!({ "options": o })).unwrap()
    }
    fn sqls(v: &Value) -> Vec<String> {
        let d = v["sets"][0]["detailQueries"].as_array().unwrap();
        d.iter().map(|x| x["sql"].as_str().unwrap().to_string()).collect()
    }
    const KEY: &str = "SELECT DISTINCT TOP ({{limit}}) [RequestID] FROM [OpenLDRData].[dbo].[Requests] WHERE [RequestID] > {{after}} ORDER BY [RequestID]";
    const REQUESTS: &str = "SELECT [RequestID] AS [__key], * FROM [OpenLDRData].[dbo].[Requests] WHERE [RequestID] IN ({{keys}}) ORDER BY [RequestID], [OBRSetID]";
    const RESULTS: &str = "SELECT [RequestID] AS [__key], * FROM [OpenLDRData].[dbo].[LabResults] WHERE [RequestID] IN ({{keys}}) ORDER BY [RequestID], [OBRSetID], [OBXSetID], [OBXSubID]";
    const PATIENTS: &str = "SELECT [RequestID] AS [__key], * FROM [OpenLDRData].[dbo].[Patients] WHERE [RequestID] IN ({{keys}}) ORDER BY [RequestID]";
    const AST: &str = "SELECT [RequestID] AS [__key], * FROM [OpenLDRData].[dbo].[ASTResults] WHERE [RequestID] IN ({{keys}}) ORDER BY [RequestID], [OBRSetID], [OBXSetID], [OBXSubID], [LIMSSubstanceCode]";

    #[test]
    fn both_switches_on_by_default_read_four_details() {
        for o in [json!({}), json!({ "role": "source" }), json!({ "hasPatients": true, "hasAst": true })] {
            let v = sets(o.clone());
            assert_eq!(v["sets"].as_array().unwrap().len(), 1, "{o}");
            assert_eq!(v["sets"][0]["name"], "requests");
            assert_eq!(v["sets"][0]["keyQuery"]["sql"], KEY);
            assert_eq!(sqls(&v), [REQUESTS, RESULTS, PATIENTS, AST], "{o}");
            let names: Vec<_> = v["sets"][0]["detailQueries"].as_array().unwrap().iter().map(|d| d["name"].as_str().unwrap().to_string()).collect();
            assert_eq!(names, ["requests", "results", "patients", "ast"]);
        }
    }

    #[test]
    fn the_four_combinations_of_the_switches_are_exact() {
        let cases = [
            (true, true, vec![REQUESTS, RESULTS, PATIENTS, AST]),
            (true, false, vec![REQUESTS, RESULTS, PATIENTS]),
            (false, true, vec![REQUESTS, RESULTS, AST]),
            (false, false, vec![REQUESTS, RESULTS]),
        ];
        for (p, a, want) in cases {
            let v = sets(json!({ "hasPatients": p, "hasAst": a }));
            assert_eq!(v["sets"][0]["keyQuery"]["sql"], KEY);
            assert_eq!(sqls(&v), want, "patients {p}, ast {a}");
        }
    }

    #[test]
    fn the_switches_as_text_give_the_four_combinations() {
        let cases = [
            ("true", "true", vec![REQUESTS, RESULTS, PATIENTS, AST]),
            ("true", "false", vec![REQUESTS, RESULTS, PATIENTS]),
            ("false", "true", vec![REQUESTS, RESULTS, AST]),
            ("false", "false", vec![REQUESTS, RESULTS]),
        ];
        for (p, a, want) in cases {
            let v = sets(json!({ "hasPatients": p, "hasAst": a }));
            assert_eq!(sqls(&v), want, "patients {p}, ast {a}");
        }
    }

    #[test]
    fn an_empty_switch_or_database_means_the_default() {
        let all = vec![REQUESTS, RESULTS, PATIENTS, AST];
        assert_eq!(sqls(&sets(json!({ "hasPatients": "", "hasAst": "" }))), all);
        assert_eq!(sqls(&sets(json!({ "database": "", "hasPatients": null }))), all);
        assert_eq!(sqls(&sets(json!({ "database": null }))), all);
    }

    #[test]
    fn a_switch_error_names_the_option_and_both_values() {
        let e = parse_copy_options(&json!({ "kind": "openldr-v1", "hasAst": "maybe" })).unwrap_err();
        assert_eq!(e, "hasAst must be \"true\" or \"false\"");
    }

    #[test]
    fn the_database_name_reaches_every_statement() {
        let v = sets(json!({ "database": "V1_Copy" }));
        let mut all = sqls(&v);
        all.push(v["sets"][0]["keyQuery"]["sql"].as_str().unwrap().to_string());
        for s in all {
            assert!(s.contains("[V1_Copy].[dbo]."), "{s}");
            assert!(!s.contains("OpenLDRData"), "{s}");
        }
    }

    #[test]
    fn a_bad_database_name_or_switch_is_refused() {
        for bad in ["a]b", "a b", "a;b", &"x".repeat(65)] {
            let e = parse_copy_options(&json!({ "kind": "openldr-v1", "database": bad })).unwrap_err();
            assert_eq!(e, "database must be 1 to 64 letters, digits or underscores", "{bad}");
        }
        assert_eq!(parse_copy_options(&json!({ "kind": "openldr-v1", "database": 5 })).unwrap_err(), "database must be 1 to 64 letters, digits or underscores");
        for key in ["hasPatients", "hasAst"] {
            for bad in [json!("yes"), json!("TRUE"), json!(" true"), json!("1"), json!(1), json!({})] {
                let e = parse_copy_options(&json!({ "kind": "openldr-v1", key: bad })).unwrap_err();
                assert_eq!(e, format!("{key} must be \"true\" or \"false\""));
            }
        }
    }

    #[test]
    fn the_statements_carry_the_tokens_once_and_hold_no_word_ce_refuses() {
        let v = sets(json!({}));
        assert_eq!(KEY.matches("{{limit}}").count(), 1);
        assert_eq!(KEY.matches("{{after}}").count(), 1);
        for s in sqls(&v) {
            assert_eq!(s.matches("{{keys}}").count(), 1, "{s}");
            assert!(s.starts_with("SELECT [RequestID] AS [__key], * FROM "), "{s}");
            assert!(!s.contains(';') && !s.contains("--"), "{s}");
        }
    }

    #[test]
    fn the_lab_system_names_and_the_other_options_do_not_matter() {
        let a = sets(json!({ "dataDb": "a;b", "unknown": 1 }));
        assert_eq!(a, sets(json!({})));
    }
}
