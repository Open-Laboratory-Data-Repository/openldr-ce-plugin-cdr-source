//! Decodes the dumped requests of the real-data check.
//!
//! Usage: `cargo run --release --example decode_file <dir>`. It reads `<dir>/run.json`
//! (`{ "now", "options" }`), `<dir>/dict.json` and `<dir>/raw.ndjson` (one `{ "key", "rows" }`
//! per line). It writes `<dir>/rs.ndjson`: one `{ "key", "stages": { "request", "observations",
//! "audit", "payload", "fhir" } }` per line, or `{ "key", "error" }` when the request does not
//! decode. A line may also hold `twins` (`{ "requests", "results" }`, the v1 rows of its key);
//! without it the request has no twin. The `check` stage is `{ "twin_key", "v1", "request",
//! "results", "passed" }`, the shape of a check fixture's `expected`. Each other stage is computed
//! as `tests/golden.rs` computes it. The `fhir` stage is
//! `{ "resources" }`, or `{ "error": true }` where the toolchain throws. A request that the audit
//! holds back still gets every stage, so the real-data tool can compare each one.
//!
//! Usage: `decode_file --page <n> <dir>` feeds the same rows to `source_decode` in pages of `n`
//! requests. A line's `twins` go in with its page. It writes no file and prints: pages, requests,
//! held, errors, passed, failed, unchecked, total milliseconds and the slowest page's milliseconds.
//!
//! Both modes print counts and times, never a row value.

use cdr_source::audit::audit;
use cdr_source::check::check;
use cdr_source::check_request::SourceFields;
use cdr_source::codebook::Codebook;
use cdr_source::decode::{parse_now, source_decode};
use cdr_source::dict::Dictionaries;
use cdr_source::fhir::resources;
use cdr_source::observations::{flatten, observations_json, supersede};
use cdr_source::options::{parse_decode_options, DecodeOptions};
use cdr_source::payload::PayloadCtx;
use cdr_source::payload_results::to_payload;
use cdr_source::request::{decode_request, PageRows};
use cdr_source::twin::{find_twin, twin_key};
use serde_json::{json, Map, Value};
use std::fs;
use std::io::Write;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        [dir] if *dir != "--page" => run(dir),
        ["--page", n, dir] => match n.parse::<usize>() {
            Ok(n) if n > 0 => run_pages(n, dir),
            _ => Err("--page needs a whole number above 0".to_string()),
        },
        _ => {
            eprintln!("usage: decode_file <dir> | decode_file --page <n> <dir>");
            std::process::exit(2);
        }
    };
    if let Err(e) = result {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

fn read_json(dir: &str, name: &str) -> Result<Value, String> {
    let text = fs::read_to_string(format!("{dir}/{name}")).map_err(|e| format!("{name}: {}", e.kind()))?;
    serde_json::from_str(&text).map_err(|_| format!("{name} is not JSON"))
}

/// What the run needs from `run.json`: the options, and the clock as text and as milliseconds.
struct Run {
    options: Value,
    now: String,
    now_ms: i64,
}

fn read_run(dir: &str) -> Result<Run, String> {
    let run = match fs::read_to_string(format!("{dir}/run.json")) {
        Ok(text) => serde_json::from_str::<Value>(&text).map_err(|_| "run.json is not JSON".to_string())?,
        Err(_) => return Err(format!("{dir}/run.json is missing: the dump step writes it")),
    };
    let now = run.get("now").and_then(Value::as_str).ok_or("run.json needs a now")?.to_string();
    let now_ms = parse_now(&now).ok_or("run.json: now must be a time like 2026-01-01T00:00:00.000Z")?;
    Ok(Run { options: run.get("options").cloned().unwrap_or(Value::Null), now, now_ms })
}

fn read_lines(dir: &str) -> Result<String, String> {
    fs::read_to_string(format!("{dir}/raw.ndjson")).map_err(|e| format!("raw.ndjson: {}", e.kind()))
}

fn run(dir: &str) -> Result<(), String> {
    let run = read_run(dir)?;
    let dict_json = read_json(dir, "dict.json")?;
    let dict = Dictionaries::from_rows(&dict_json).map_err(|e| format!("dict.json: {e}"))?;
    let options = parse_decode_options(&run.options).map_err(|e| format!("run.json: {e}"))?;
    let cb = Codebook::from_rows(&dict_json, options.site.limits).map_err(|e| format!("dict.json: {e}"))?;
    let raw = read_lines(dir)?;

    let started = Instant::now();
    let mut out = String::new();
    let (mut requests, mut errors) = (0usize, 0usize);
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        requests += 1;
        let entry = line_entry(line, &dict, &cb, &options, &run);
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

/// One input line: the key, the rows of its details and the v1 rows of its twin.
struct Line {
    key: String,
    rows: Value,
    requests: Vec<Value>,
    results: Vec<Value>,
}

/// `{ "key", "rows" }` and the optional `twins` from one input line, or the output line that
/// reports it as bad.
fn parse_line(line: &str) -> Result<Line, Value> {
    let parsed: Value = serde_json::from_str(line).map_err(|_| json!({ "key": null, "error": "BAD_LINE" }))?;
    let key = parsed.get("key").and_then(Value::as_str).ok_or_else(|| json!({ "key": null, "error": "BAD_LINE" }))?.to_string();
    match parsed.get("rows") {
        Some(rows) if rows.is_object() => {
            let list = |name: &str| parsed.get("twins").and_then(|t| t.get(name)).and_then(Value::as_array).cloned().unwrap_or_default();
            Ok(Line { key, rows: rows.clone(), requests: list("requests"), results: list("results") })
        }
        _ => Err(json!({ "key": key, "error": "BAD_LINE" })),
    }
}

/// The output line for one input line. A line that is not `{ "key", "rows" }` is an error line.
fn line_entry(line: &str, dict: &Dictionaries, cb: &Codebook, options: &DecodeOptions, run: &Run) -> Value {
    let Line { key, rows, requests, results } = match parse_line(line) {
        Ok(p) => p,
        Err(entry) => return entry,
    };
    let req = match decode_request(&key, &PageRows::new(&rows), dict) {
        Ok(r) => r,
        Err(code) => return json!({ "key": key, "error": code }),
    };
    let report = audit(&req, &options.prefix, cb, options.site.doc_panels, run.now_ms);
    let ctx = PayloadCtx { opts: options, cb, audit: Some(&report), now_iso: &run.now };
    let payload = to_payload(&req, &ctx);
    let fhir = match resources(&req, &payload, &ctx) {
        Ok(list) => json!({ "resources": list }),
        Err(_) => json!({ "error": true }),
    };
    let mut stages = Map::new();
    stages.insert("request".into(), req.to_toolchain_json());
    stages.insert("observations".into(), observations_json(&req));
    stages.insert("audit".into(), report.to_json());
    stages.insert("payload".into(), payload);
    stages.insert("fhir".into(), fhir);
    stages.insert("check".into(), check_stage(&req, &key, &requests, &results, options));
    json!({ "key": key, "stages": stages })
}

/// The `check` stage in the toolchain's form. No twin: `v1` is `{ "found": false }` and the rest
/// is null.
fn check_stage(req: &cdr_source::request::Request, key: &str, requests: &[Value], results: &[Value], options: &DecodeOptions) -> Value {
    let wanted = twin_key(key, &options.prefix);
    let twin = wanted.as_deref().and_then(|k| find_twin(k, requests, results));
    let Some(twin) = twin else {
        return json!({ "twin_key": wanted, "v1": { "found": false }, "request": null, "results": null, "passed": null });
    };
    let (kept, _) = supersede(flatten(req, false));
    let verdict = check(&SourceFields::from_request(req), &kept, Some(&twin), options.poc_format);
    let cdr_source::check::Check::Checked { request, results } = &verdict else { unreachable!("a twin was found") };
    json!({
        "twin_key": wanted,
        "v1": twin.to_toolchain_json(options.poc_format),
        "request": request.to_toolchain_json(),
        "results": results.to_toolchain_json(),
        "passed": verdict.status() == "passed",
    })
}

/// Feeds the rows to `source_decode` in pages of `size` requests and prints the counts and times.
fn run_pages(size: usize, dir: &str) -> Result<(), String> {
    let run = read_run(dir)?;
    let dict = read_json(dir, "dict.json")?;
    let raw = read_lines(dir)?;
    let mut entries = Vec::new();
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        entries.push(parse_line(line));
    }

    let (mut pages, mut requests, mut held, mut errors) = (0usize, 0usize, 0usize, 0usize);
    let (mut passed, mut failed, mut unchecked) = (0usize, 0usize, 0usize);
    let (mut total, mut slowest) = (0u128, 0u128);
    let good: Vec<&Line> = entries.iter().filter_map(|e| e.as_ref().ok()).collect();
    errors += entries.len() - good.len();
    requests += entries.len() - good.len();
    for chunk in good.chunks(size) {
        let mut rows: Map<String, Value> = Map::new();
        let (mut twin_requests, mut twin_results) = (Vec::new(), Vec::new());
        for line in chunk {
            twin_requests.extend(line.requests.iter().cloned());
            twin_results.extend(line.results.iter().cloned());
            for (detail, list) in line.rows.as_object().into_iter().flatten() {
                if let Some(items) = list.as_array() {
                    let slot = rows.entry(detail.clone()).or_insert_with(|| json!([]));
                    if let Some(all) = slot.as_array_mut() {
                        all.extend(items.iter().cloned());
                    }
                }
            }
        }
        let keys: Vec<&str> = chunk.iter().map(|l| l.key.as_str()).collect();
        let input = json!({ "options": run.options, "now": run.now, "dictionaries": dict, "keys": keys, "rows": rows, "twins": { "requests": twin_requests, "results": twin_results } });
        let started = Instant::now();
        let out = source_decode(&input)?;
        let millis = started.elapsed().as_millis();
        total += millis;
        slowest = slowest.max(millis);
        pages += 1;
        for g in out["groups"].as_array().into_iter().flatten() {
            requests += 1;
            if g["held"] == json!(true) {
                held += 1;
            }
            if g.get("error").is_some() {
                errors += 1;
            }
            match g["check"]["status"].as_str() {
                Some("passed") => passed += 1,
                Some("failed") => failed += 1,
                Some("unchecked") => unchecked += 1,
                _ => {}
            }
        }
    }
    println!("pages: {pages}");
    println!("requests: {requests}");
    println!("held: {held}");
    println!("errors: {errors}");
    println!("passed: {passed}, failed: {failed}, unchecked: {unchecked}");
    println!("milliseconds: {total}");
    println!("slowest page milliseconds: {slowest}");
    Ok(())
}
