# cdr-source

A plugin that lets OpenLDR CE copy a laboratory source database.
It supplies SELECT statements and decodes the rows CE copies back.
It is unfinished. Later tasks fill in this file.
Run the tests with `cargo test`.

## Build and install

Run `pnpm install` in `ui/` and in the root once, then `pnpm build` in the root.
It writes three files to `dist/`: `plugin.wasm`, `ui.html` and `manifest.json`.
Install with the CE API running: `openldr plugin install dist/plugin.wasm`.
