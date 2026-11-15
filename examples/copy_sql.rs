//! Prints the copy statements as JSON, so the fixture generator runs the plugin's own SQL.
//!
//! Usage: `cargo run --example copy_sql [options-json]`. With no argument the options are `{}`.

fn main() {
    let arg = std::env::args().nth(1).unwrap_or_else(|| "{}".to_string());
    let options: serde_json::Value = match serde_json::from_str(&arg) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("options must be JSON: {e}");
            std::process::exit(2);
        }
    };
    match cdr_source::import_copy(&serde_json::json!({ "options": options })) {
        Ok(v) => println!("{v}"),
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}
