# cdr-source

A plugin that lets OpenLDR CE copy a laboratory source database.
It supplies SELECT statements and decodes the rows CE copies back.
It is unfinished. Later tasks fill in this file.
Run the tests with `cargo test`.

## Build and install

Run `pnpm install` in `ui/` and in the root once, then `pnpm build` in the root.
It writes three files to `dist/`: `plugin.wasm`, `ui.html` and `manifest.json`.
Install with the CE API running: `openldr plugin install dist/plugin.wasm`.

## What a copy costs

Measured on 2026-11-15 on one site's database of 2,326,075 requests, with the source and
OpenLDR CE on the same machine. A real link between two servers will be slower.

- The six dictionaries copy first and finish in seconds: 16,644 rows in all.
- Requests copy at about 190 a second, which is about 7,800 rows a second.
- A full copy of that database works out to about 1.7 hours and about 31 GB of disk.
- For the first 19,500 requests, the row counts in the copy equalled the row counts at the
  source for every table read.

Two things to know when you run one:

- If you install a new build of the plugin under the same version number, restart the
  OpenLDR CE server. A running server keeps the plugin code it loaded first.
- Deleting a copy removes about 1,550 rows a second. Deleting a full copy takes hours.
