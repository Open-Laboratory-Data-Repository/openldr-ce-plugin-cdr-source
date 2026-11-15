//! Option parsing for the copy entrypoint.

use serde_json::Value;

/// Names of the three source databases.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyOptions {
    pub data_db: String,
    pub global_db: String,
    pub dict_db: String,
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

/// Reads `dataDb`, `globalDb` and `dictDb`. Unknown names are ignored.
pub fn parse_copy_options(v: &Value) -> Result<CopyOptions, String> {
    Ok(CopyOptions {
        data_db: db_name(v, "dataDb", "DisalabData")?,
        global_db: db_name(v, "globalDb", "DisaGlobal")?,
        dict_db: db_name(v, "dictDb", "DisalabDict")?,
    })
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
    fn table_is_bracketed() {
        assert_eq!(table("DisaGlobal", "PARMDICT"), "[DisaGlobal].[dbo].[PARMDICT]");
    }
}
