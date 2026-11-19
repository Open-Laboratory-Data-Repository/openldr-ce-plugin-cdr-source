//! cdr-source: a plugin that lets OpenLDR CE copy a laboratory source database.

pub mod audit;
pub mod audit_vocab;
pub mod check;
pub mod check_cmp;
pub mod check_request;
pub mod check_results;
pub mod codebook;
pub mod collate;
pub mod corrections;
pub mod dates;
pub mod decode;
pub mod dict;
#[cfg(test)]
mod fixture_overrides;
pub mod fhir;
pub mod observations;
pub mod options;
pub mod payload;
pub mod payload_results;
pub mod queries;
pub mod records;
pub mod site;
pub mod request;
pub mod sqlcmp;
pub mod text;
pub mod v1;
pub mod twin;

use serde_json::Value;

/// Lists the sets CE copies. Reads `input.options`, which may be missing or null.
pub fn import_copy(input: &Value) -> Result<Value, String> {
    let options = crate::options::parse_copy_options(input.get("options").unwrap_or(&Value::Null))?;
    Ok(queries::copy(&options))
}

/// Decodes a page of requests. See `decode::source_decode`.
pub use decode::{source_choices, source_decode};

/// Names the v1 request id of each source key. See `check::source_twin_keys`.
pub use check::source_twin_keys;

#[cfg(test)]
mod tests {
    /// A text check of the build script, not of a built manifest: `node scripts/build.mjs` is
    /// what proves the written file.
    #[test]
    fn the_manifest_names_the_decode_twin_keys_and_choices_entrypoints() {
        let script = include_str!("../scripts/build.mjs");
        let want = "connectorTypes: ['microsoft-sql'], entrypoints: { copy: 'import_copy', decode: 'source_decode', twinKeys: 'source_twin_keys', choices: 'source_choices' },";
        assert_eq!(script.matches(want).count(), 1);
        // Every entrypoint is exported too (demo.4 item 11).
        assert_eq!(script.matches("entrypoints: ['import_copy', 'source_decode', 'source_twin_keys', 'source_choices'],").count(), 1);
    }
}

// The Extism glue links wasm host imports that do not exist natively, so it is compiled only
// for the wasm target. Native `cargo test` covers the pure functions above.
#[cfg(target_arch = "wasm32")]
mod plugin {
    use extism_pdk::*;
    use serde_json::Value;

    fn run(input: Vec<u8>, f: fn(&Value) -> Result<Value, String>) -> FnResult<String> {
        let parsed: Value = if input.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&input).map_err(|e| WithReturnCode::new(Error::msg(format!("invalid input JSON: {e}")), 1))?
        };
        f(&parsed).map(|v| v.to_string()).map_err(|e| WithReturnCode::new(Error::msg(e), 1))
    }

    #[plugin_fn]
    pub fn import_copy(input: Vec<u8>) -> FnResult<String> {
        run(input, crate::import_copy)
    }

    #[plugin_fn]
    pub fn source_decode(input: Vec<u8>) -> FnResult<String> {
        run(input, crate::source_decode)
    }

    #[plugin_fn]
    pub fn source_choices(input: Vec<u8>) -> FnResult<String> {
        run(input, crate::source_choices)
    }

    #[plugin_fn]
    pub fn source_twin_keys(input: Vec<u8>) -> FnResult<String> {
        run(input, crate::source_twin_keys)
    }
}
