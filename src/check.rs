//! The verdict of the check against the v1 twin, and the entrypoint that names the twin keys.
//!
//! Layer proven by the tests: the joined verdict and its output form, natively, on made-up rows.
//! Not proven: the wasm build, CE's call into it, real rows.

use crate::check_request::{diff_record, OutputField, RequestDiff, SourceFields};
use crate::check_results::{diff_results, ResultDiff};
use crate::observations::Obs;
use crate::options::parse_decode_options;
use crate::twin::{twin_key, PocFormat, Twin};
use serde_json::{json, Map, Value};

/// The outcome of the check for one request.
#[derive(Clone, Debug, PartialEq)]
pub enum Check {
    /// The request has no twin in v1.
    Unchecked,
    Checked { request: RequestDiff, results: ResultDiff },
}

/// Runs both levels when there is a twin. Neither level skips the other.
pub fn check(src: &SourceFields, kept: &[Obs], twin: Option<&Twin>, format: PocFormat) -> Check {
    match twin {
        None => Check::Unchecked,
        Some(twin) => Check::Checked { request: diff_record(src, twin, format), results: diff_results(kept, twin) },
    }
}

fn field_json(f: &OutputField) -> Value {
    let mut m = Map::new();
    m.insert("field".into(), json!(f.field));
    m.insert("status".into(), json!(f.status));
    m.insert("source".into(), f.source.clone());
    m.insert("v1".into(), f.v1.clone());
    if let Some(r) = &f.reason {
        m.insert("reason".into(), json!(r));
    }
    Value::Object(m)
}

impl Check {
    /// `unchecked`, `passed` or `failed`.
    pub fn status(&self) -> &'static str {
        match self {
            Check::Unchecked => "unchecked",
            Check::Checked { request, results } if request.passed() && results.passed() => "passed",
            Check::Checked { .. } => "failed",
        }
    }

    /// The output form. Only the observations that are not a match are listed.
    pub fn to_json(&self) -> Value {
        let Check::Checked { request, results } = self else {
            return json!({ "status": "unchecked" });
        };
        let fields: Vec<Value> = request.output_fields().iter().map(field_json).collect();
        let s = &results.summary;
        let rows: Vec<Value> = results
            .output_observations()
            .iter()
            .filter(|o| o.status != "match")
            .map(|o| {
                json!({
                    "panel_code": o.panel_code,
                    "param_code": o.param_code,
                    "status": o.status,
                    "fields": o.fields.iter().map(field_json).collect::<Vec<_>>(),
                })
            })
            .collect();
        json!({
            "status": self.status(),
            "fields": fields,
            "results": {
                "total": s.observations_total,
                "match": s.observations_match,
                "mismatch": s.observations_mismatch,
                "only_source": s.observations_only_source,
                "only_v1": s.observations_only_v1,
                "rows": rows,
            },
        })
    }
}

/// `{ options, keys }` gives `{ "keys": [...] }`: the v1 request id of each source key, in
/// order, null for a key that is empty.
pub fn source_twin_keys(input: &Value) -> Result<Value, String> {
    let options = parse_decode_options(input.get("options").unwrap_or(&Value::Null))?;
    let keys: Vec<&str> = match input.get("keys") {
        Some(Value::Array(list)) => list.iter().map(Value::as_str).collect::<Option<_>>(),
        _ => None,
    }
    .ok_or("keys must be a list of texts")?;
    let out: Vec<Value> = keys.iter().map(|k| twin_key(k, &options.prefix).map_or(Value::Null, Value::String)).collect();
    Ok(json!({ "keys": out }))
}
