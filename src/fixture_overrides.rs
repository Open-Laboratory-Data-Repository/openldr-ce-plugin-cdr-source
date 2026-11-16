//! Test only. A fixture's expected output for one stage, with the fixture's override file
//! applied, for the unit tests that compare with a fixture. The file format and its full checks
//! live in `tests/golden.rs`: this applies the same operations and panics where that would fail.

use serde_json::Value;
use std::fs;
use std::path::PathBuf;

enum Step {
    Key(String),
    Index(usize),
}

fn steps(path: &str) -> Vec<Step> {
    let mut out = Vec::new();
    let mut rest = path;
    while !rest.is_empty() {
        if let Some(r) = rest.strip_prefix('.') {
            let end = r.find(['.', '[']).unwrap_or(r.len());
            out.push(Step::Key(r[..end].to_string()));
            rest = &r[end..];
        } else if let Some(r) = rest.strip_prefix('[') {
            let end = r.find(']').unwrap_or_else(|| panic!("{path}: unclosed ["));
            out.push(Step::Index(r[..end].parse().unwrap_or_else(|_| panic!("{path}: bad list index"))));
            rest = &r[end + 1..];
        } else {
            panic!("{path}: a path starts with . or [");
        }
    }
    out
}

/// `fixture["expected"][stage]` with the operations of `tests/overrides/<name>.json` for that
/// stage applied in order. A fixture with no override file gives its expected value as it is.
pub fn expected(name: &str, stage: &str, fixture: &Value) -> Value {
    let mut out = fixture["expected"][stage].clone();
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("overrides").join(format!("{name}.json"));
    let Ok(text) = fs::read_to_string(&path) else { return out };
    let ops: Vec<Value> = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{name}: {e}"));
    let stages = ["request", "observations", "audit", "payload", "fhir"];
    let bad = |op: &Value| !op["stage"].as_str().is_some_and(|s| stages.contains(&s)) || !op["fault"].is_string() || !op["path"].is_string() || op.get("was") == op.get("now");
    assert!(!ops.iter().any(bad), "{name}: an operation has a bad stage, fault or path, or was equals now");
    for op in ops.iter().filter(|op| op["stage"] == stage) {
        let p = op["path"].as_str().unwrap_or_else(|| panic!("{name}: an operation has no path"));
        let all = steps(p);
        let (last, parents) = all.split_last().unwrap_or_else(|| panic!("{name}: empty path"));
        let mut at = &mut out;
        for s in parents {
            at = match (at, s) {
                (Value::Object(m), Step::Key(k)) => m.get_mut(k),
                (Value::Array(a), Step::Index(i)) => a.get_mut(*i),
                _ => None,
            }
            .unwrap_or_else(|| panic!("{name} {p}: no such parent"));
        }
        let current = match (&*at, last) {
            (Value::Object(m), Step::Key(k)) => m.get(k),
            (Value::Array(a), Step::Index(i)) => a.get(*i),
            _ => panic!("{name} {p}: the path does not fit the value"),
        };
        assert_eq!(current, op.get("was"), "{name} {p}: was does not match the fixture");
        match (at, last, op.get("now")) {
            (Value::Object(m), Step::Key(k), Some(n)) => {
                m.insert(k.clone(), n.clone());
            }
            (Value::Object(m), Step::Key(k), None) => {
                m.remove(k);
            }
            (Value::Array(a), Step::Index(i), Some(n)) => a[*i] = n.clone(),
            (Value::Array(a), Step::Index(i), None) => {
                a.remove(*i);
            }
            _ => unreachable!("checked above"),
        }
    }
    out
}
