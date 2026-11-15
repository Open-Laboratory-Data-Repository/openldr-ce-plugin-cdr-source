//! Decodes the dumped requests of the real-data check.
//!
//! Usage: `cargo run --release --example decode_file <dir>`. It reads `<dir>/dict.json` and
//! `<dir>/raw.ndjson`, and writes `<dir>/rs.ndjson`: one `{ "key", "stages": { "request" } }`
//! per line, or `{ "key", "error" }` when the decode gives an error. Only the request stage is
//! built so far; compare.py reports the other stages as not produced. It prints counts and the
//! time taken, never a row value.

use cdr_source::dict::Dictionaries;
use cdr_source::request::{decode_request, PageRows};
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::time::Instant;

fn main() {
    let dir = match std::env::args().nth(1) {
        Some(d) => d,
        None => {
            eprintln!("usage: decode_file <dir>");
            std::process::exit(2);
        }
    };
    if let Err(e) = run(&dir) {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

fn run(dir: &str) -> Result<(), String> {
    let dict_json: Value = serde_json::from_str(&fs::read_to_string(format!("{dir}/dict.json")).map_err(|e| format!("dict.json: {}", e.kind()))?)
        .map_err(|_| "dict.json is not JSON".to_string())?;
    let dict = Dictionaries::from_rows(&dict_json).map_err(|e| format!("dict.json: {e}"))?;
    let raw = fs::read_to_string(format!("{dir}/raw.ndjson")).map_err(|e| format!("raw.ndjson: {}", e.kind()))?;

    let started = Instant::now();
    let mut out = String::new();
    let (mut requests, mut errors) = (0usize, 0usize);
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        requests += 1;
        let entry = line_entry(line, &dict);
        if entry.get("error").is_some() {
            errors += 1;
        }
        out.push_str(&entry.to_string());
        out.push('\n');
    }
    let millis = started.elapsed().as_millis();
    let mut file = fs::File::create(format!("{dir}/rs.ndjson")).map_err(|e| format!("rs.ndjson: {}", e.kind()))?;
    file.write_all(out.as_bytes()).map_err(|e| format!("rs.ndjson: {}", e.kind()))?;
    println!("requests: {requests}");
    println!("errors: {errors}");
    println!("milliseconds: {millis}");
    Ok(())
}

/// The output line for one input line. A line that is not `{ "key", "rows" }` is an error line.
fn line_entry(line: &str, dict: &Dictionaries) -> Value {
    let parsed: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => return json!({ "key": null, "error": "BAD_LINE" }),
    };
    let key = match parsed.get("key").and_then(Value::as_str) {
        Some(k) => k.to_string(),
        None => return json!({ "key": null, "error": "BAD_LINE" }),
    };
    let rows = match parsed.get("rows") {
        Some(r) if r.is_object() => r,
        _ => return json!({ "key": key, "error": "BAD_LINE" }),
    };
    match decode_request(&key, &PageRows::new(rows), dict) {
        Ok(r) => json!({ "key": key, "stages": { "request": r.to_toolchain_json() } }),
        Err(code) => json!({ "key": key, "error": code }),
    }
}
