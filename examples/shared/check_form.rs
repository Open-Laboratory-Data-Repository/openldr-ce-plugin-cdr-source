//! The `check` stage of the real-data check, in the toolchain's form: `{ twin_key, v1, request,
//! results, passed }`, the shape of a check fixture's `expected`. Used by `decode_file` (the whole
//! plugin) and `check_file` (the check alone, on the toolchain's own inputs), so both write it
//! the same way.

use cdr_source::check::{check, Check};
use cdr_source::check_request::SourceFields;
use cdr_source::observations::Obs;
use cdr_source::options::DecodeOptions;
use cdr_source::twin::{find_twin, twin_key};
use serde_json::{json, Value};

/// The check of one request against the v1 rows of its line. No twin: `v1` is
/// `{ "found": false }` and the rest is null.
pub fn check_form(src: &SourceFields, kept: &[Obs], key: &str, requests: &[Value], results: &[Value], options: &DecodeOptions) -> Value {
    let wanted = twin_key(key, &options.prefix);
    let twin = wanted.as_deref().and_then(|k| find_twin(k, requests, results));
    let unchecked = json!({ "twin_key": wanted, "v1": { "found": false }, "request": null, "results": null, "passed": null });
    let Some(twin) = twin else { return unchecked };
    let verdict = check(src, kept, Some(&twin), options.poc_format);
    let Check::Checked { request, results } = &verdict else { return unchecked };
    json!({
        "twin_key": wanted,
        "v1": twin.to_toolchain_json(options.poc_format),
        "request": request.to_toolchain_json(),
        "results": results.to_toolchain_json(),
        "passed": verdict.status() == "passed",
    })
}
