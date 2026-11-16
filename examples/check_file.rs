//! Runs the Rust check alone on the toolchain's own inputs, for layer 2 of the real-data check.
//!
//! Usage: `cargo run --release --example check_file <dir>`. It reads `<dir>/run.json` (its
//! `options`: the prefix and the point-of-care format), `<dir>/ts.ndjson` and
//! `<dir>/raw.ndjson`. Each `ts.ndjson` line holds `check_input`: `fields`, the toolchain's
//! decoded request, and `kept`, the toolchain's kept observations, both as JSON. The same key's
//! `raw.ndjson` line holds `twins`, the v1 rows as CE hands them. The check runs on exactly those,
//! so the plugin's own decode plays no part.
//!
//! It writes `<dir>/rs-check.ndjson`, under a `.partial` name that is renamed when the file is
//! whole: one `{ "key", "stages": { "check_alone" } }` per `ts.ndjson` line, in its order, where
//! `check_alone` has the toolchain's form of the check
//! (`{ twin_key, v1, request, results, passed }`). A line it cannot use is `{ "key", "error" }`:
//! `BAD_LINE` (not JSON, or no key), `BAD_CHECK_INPUT` (no `fields` object, no `kept` list, or
//! an observation of the wrong shape) or `NO_RAW_LINE` (no `raw.ndjson` line has the key).
//!
//! It prints counts and times, never a row value.

#[path = "shared/check_form.rs"]
mod check_form;

use cdr_source::check_request::SourceFields;
use cdr_source::observations::{obs_from_toolchain_json, Obs};
use cdr_source::options::{parse_decode_options, DecodeOptions};
use check_form::check_form;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [dir] = args.as_slice() else {
        eprintln!("usage: check_file <dir>");
        std::process::exit(2);
    };
    if let Err(e) = run(dir) {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

fn read(dir: &str, name: &str) -> Result<String, String> {
    fs::read_to_string(format!("{dir}/{name}")).map_err(|e| format!("{name}: {}", e.kind()))
}

fn read_options(dir: &str) -> Result<DecodeOptions, String> {
    let run: Value = serde_json::from_str(&read(dir, "run.json")?).map_err(|_| "run.json is not JSON".to_string())?;
    parse_decode_options(run.get("options").unwrap_or(&Value::Null)).map_err(|e| format!("run.json: {e}"))
}

/// The v1 rows of a key's twin, from its `raw.ndjson` line.
struct Twins {
    requests: Vec<Value>,
    results: Vec<Value>,
}

/// key -> the twin rows of its `raw.ndjson` line. A line that does not read is skipped: its key,
/// if any, then has no raw line, and the check reports that.
fn read_twins(raw: &str) -> HashMap<String, Twins> {
    let mut out = HashMap::new();
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(parsed) = serde_json::from_str::<Value>(line) else { continue };
        let Some(key) = parsed.get("key").and_then(Value::as_str) else { continue };
        let list = |name: &str| parsed.get("twins").and_then(|t| t.get(name)).and_then(Value::as_array).cloned().unwrap_or_default();
        out.entry(key.to_string()).or_insert_with(|| Twins { requests: list("requests"), results: list("results") });
    }
    out
}

fn run(dir: &str) -> Result<(), String> {
    let options = read_options(dir)?;
    let twins = read_twins(&read(dir, "raw.ndjson")?);
    let ts = read(dir, "ts.ndjson")?;

    let started = Instant::now();
    let mut out = String::new();
    let (mut requests, mut errors) = (0usize, 0usize);
    for line in ts.lines().filter(|l| !l.trim().is_empty()) {
        requests += 1;
        let entry = line_entry(line, &twins, &options);
        if entry.get("error").is_some() {
            errors += 1;
        }
        out.push_str(&entry.to_string());
        out.push('\n');
    }
    let millis = started.elapsed().as_millis();
    // Written under a `.partial` name and renamed once whole, so a run that is killed or fails
    // cannot leave half a file for `compare.py` to read.
    let (partial, done) = (format!("{dir}/rs-check.ndjson.partial"), format!("{dir}/rs-check.ndjson"));
    let mut file = fs::File::create(&partial).map_err(|e| format!("rs-check.ndjson.partial: {}", e.kind()))?;
    file.write_all(out.as_bytes()).and_then(|()| file.sync_all()).map_err(|e| format!("rs-check.ndjson.partial: {}", e.kind()))?;
    fs::rename(&partial, &done).map_err(|e| format!("rs-check.ndjson: {}", e.kind()))?;
    println!("requests: {requests}");
    println!("errors: {errors}");
    println!("milliseconds: {millis}");
    Ok(())
}

/// The output line for one `ts.ndjson` line.
fn line_entry(line: &str, twins: &HashMap<String, Twins>, options: &DecodeOptions) -> Value {
    let Ok(parsed) = serde_json::from_str::<Value>(line) else { return json!({ "key": null, "error": "BAD_LINE" }) };
    let Some(key) = parsed.get("key").and_then(Value::as_str) else { return json!({ "key": null, "error": "BAD_LINE" }) };
    let input = parsed.get("check_input");
    let fields = input.and_then(|i| i.get("fields")).filter(|f| f.is_object());
    let kept: Option<Vec<Obs>> = input
        .and_then(|i| i.get("kept"))
        .and_then(Value::as_array)
        .and_then(|list| list.iter().map(obs_from_toolchain_json).collect());
    let (Some(fields), Some(kept)) = (fields, kept) else { return json!({ "key": key, "error": "BAD_CHECK_INPUT" }) };
    let Some(twin) = twins.get(key) else { return json!({ "key": key, "error": "NO_RAW_LINE" }) };
    let src = SourceFields::from_toolchain_json(fields);
    let check = check_form(&src, &kept, key, &twin.requests, &twin.results, options);
    json!({ "key": key, "stages": { "check_alone": check } })
}
