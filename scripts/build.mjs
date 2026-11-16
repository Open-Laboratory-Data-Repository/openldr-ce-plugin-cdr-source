// Builds the cdr-source plugin: the wasm, the page and the manifest, all into dist/.
// Run from the root of this repository with `pnpm build`.
//
// Needs the Rust wasm32-wasip1 target (rust-toolchain.toml asks rustup for it). The page imports
// preact from ui/node_modules, so run `pnpm install` in ui/ once first.
//
// Install the result, with the CE API running, with:
//   openldr plugin install dist/plugin.wasm
import { execSync } from 'node:child_process';
import { mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { build as esbuild } from 'esbuild';

const root = process.cwd();
const id = 'cdr-source';
const outDir = join(root, 'dist');

execSync('cargo build --release --target wasm32-wasip1', { cwd: root, stdio: 'inherit', env: process.env });

const built = join(root, 'target', 'wasm32-wasip1', 'release', `${id.replace(/-/g, '_')}.wasm`);
mkdirSync(outDir, { recursive: true });
const staged = join(outDir, 'plugin.wasm');
copyFileSync(built, staged);
const sha = createHash('sha256').update(readFileSync(staged)).digest('hex');
const ver = (readFileSync(join(root, 'Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m) || [])[1];
if (!ver) throw new Error('no version found in Cargo.toml');

// Bundle the page (Preact) and inline its JS and CSS into one ui.html. The host wraps that body
// in a sandboxed iframe and injects window.openldr.
const uiSrc = join(root, 'ui', 'src');
const bundle = await esbuild({
  entryPoints: [join(uiSrc, 'main.tsx')],
  bundle: true,
  minify: true,
  format: 'iife',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  target: 'es2020',
  write: false,
  logLevel: 'info',
});
const js = bundle.outputFiles[0].text;
const css = readFileSync(join(uiSrc, 'styles.css'), 'utf8');
if (css.includes('</style>')) throw new Error('styles.css contains </style>, which would end the inlined <style> tag');
if (js.includes('</script>')) throw new Error('the page bundle contains </script>, which would end the inlined <script> tag');
const uiHtml = `<style>${css}</style><div id="app"></div><script>${js}</script>`;
writeFileSync(join(outDir, 'ui.html'), uiHtml);
const uiSha = createHash('sha256').update(uiHtml).digest('hex');

// importSource.entrypoints names the copy, the decode and the twin keys entrypoints.
// importSource has no sourceSystem, so CE defaults it to the plugin id.
const manifest = {
  schemaVersion: 1,
  type: 'plugin',
  id,
  version: ver,
  description: 'Copies a laboratory source database into OpenLDR.',
  license: 'Apache-2.0',
  compatibility: { ceVersion: '*' },
  capabilities: [
    { kind: 'host:import' },
    { kind: 'emit-fhir', resourceTypes: ['Patient', 'Specimen', 'Organization', 'ServiceRequest', 'DiagnosticReport', 'Observation', 'Questionnaire', 'QuestionnaireResponse'] },
  ],
  payload: {
    kind: 'plugin',
    pluginKind: 'sink',
    wasmSha256: sha,
    entrypoints: ['import_copy', 'source_decode', 'source_twin_keys'],
    // wasm32-wasip1's std imports wasi_snapshot_preview1, so the sandbox must enable WASI.
    wasi: true,
    limits: { memoryMb: 512, timeoutMs: 30000 },
    importSource: { connectorTypes: ['microsoft-sql'], entrypoints: { copy: 'import_copy', decode: 'source_decode', twinKeys: 'source_twin_keys' } },
    ui: { entry: 'ui.html', sha256: uiSha, nav: { label: 'CDR source', icon: 'database', section: 'apps' }, uiSdkVersion: '1', requiredRoles: ['lab_admin'] },
  },
};
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`staged ${outDir}/ (wasm ${sha.slice(0, 12)}, ui ${uiSha.slice(0, 12)}) + manifest.json + ui.html\n`);
