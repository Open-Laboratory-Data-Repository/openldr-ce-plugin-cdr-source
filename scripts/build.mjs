// Builds the cdr-source plugin: the wasm, the page and the manifest, all into dist/.
// Run from the root of this repository with `pnpm build`.
//
// Needs the Rust wasm32-wasip1 target (rust-toolchain.toml asks rustup for it). The page imports
// React, Radix and Tailwind from ui/node_modules, so run `pnpm install` in ui/ once first.
//
// Install the result, with the CE API running, with:
//   openldr plugin install dist/plugin.wasm
import { execSync } from 'node:child_process';
import { mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';

const root = process.cwd();
const id = 'cdr-source';
const outDir = join(root, 'dist');

// A marketplace bundle needs a publisher in its manifest. Set PUBLISHER_ID and PUBLISHER_NAME to
// add one. The fingerprint is 64 zeros here, and `openldr artifact pack` writes the key's own
// over it when it signs. With neither set the manifest has no publisher, as a file install wants.
const publisherId = (process.env.PUBLISHER_ID ?? '').trim();
const publisherName = (process.env.PUBLISHER_NAME ?? '').trim();
if ((publisherId === '') !== (publisherName === '')) {
  throw new Error('set PUBLISHER_ID and PUBLISHER_NAME together, or neither');
}
const publisher = publisherId === '' ? null : { id: publisherId, name: publisherName, keyFingerprint: '0'.repeat(64) };

execSync('cargo build --release --target wasm32-wasip1', { cwd: root, stdio: 'inherit', env: process.env });

const built = join(root, 'target', 'wasm32-wasip1', 'release', `${id.replace(/-/g, '_')}.wasm`);
mkdirSync(outDir, { recursive: true });
const staged = join(outDir, 'plugin.wasm');
copyFileSync(built, staged);
const sha = createHash('sha256').update(readFileSync(staged)).digest('hex');
const ver = (readFileSync(join(root, 'Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m) || [])[1];
if (!ver) throw new Error('no version found in Cargo.toml');

// Bundle the page and inline its JS and CSS into one ui.html. The host wraps that body in a
// sandboxed iframe and injects window.openldr. The page runs under a policy that loads nothing,
// so the result holds no URL to fetch, no source map and no dynamic import.
//
// The JS: esbuild, as before. It reads ui/tsconfig.json, so the `@/` imports of the copied studio
// components resolve to ui/src. React is built for production, with no console call.
// The CSS: Tailwind 4's own compiler (@tailwindcss/node and @tailwindcss/oxide, the two parts the
// studio's Vite plugin runs), so no Vite build is needed for one page. It reads ui/src/styles.css,
// finds the class names the sources use, and writes only those, minified.
const uiDir = join(root, 'ui');
const uiSrc = join(uiDir, 'src');
const bundle = await esbuild({
  entryPoints: [join(uiSrc, 'main.tsx')],
  bundle: true,
  minify: true,
  format: 'iife',
  jsx: 'automatic',
  target: 'es2020',
  define: { 'process.env.NODE_ENV': '"production"' },
  // React and Radix write warnings to the console. The page writes nothing there (a held request
  // holds patient values), so every console call in the bundle is dropped.
  drop: ['console'],
  legalComments: 'none',
  sourcemap: false,
  write: false,
  logLevel: 'info',
});
const js = bundle.outputFiles[0].text;

const uiRequire = createRequire(join(uiDir, 'package.json'));
const load = (name) => import(pathToFileURL(uiRequire.resolve(name)).href);
const { compile, optimize } = await load('@tailwindcss/node');
const { Scanner } = await load('@tailwindcss/oxide');
const compiler = await compile(readFileSync(join(uiSrc, 'styles.css'), 'utf8'), { base: uiSrc, onDependency: () => {} });
const sources = compiler.root === 'none' ? []
  : compiler.root === null ? [{ base: uiSrc, pattern: '**/*', negated: false }]
    : [{ ...compiler.root, negated: false }];
const scanner = new Scanner({ sources: [...sources, ...compiler.sources] });
const css = optimize(compiler.build(scanner.scan()), { minify: true }).code;

if (css.includes('</style>')) throw new Error('the page CSS contains </style>, which would end the inlined <style> tag');
if (js.includes('</script>')) throw new Error('the page bundle contains </script>, which would end the inlined <script> tag');
if (/sourceMappingURL/.test(js + css)) throw new Error('the page holds a source map URL');
const uiHtml = `<style>${css}</style><div id="app"></div><script>${js}</script>`;
if (Buffer.byteLength(uiHtml) >= 1024 * 1024) throw new Error(`ui.html is ${Buffer.byteLength(uiHtml)} bytes, over the 1 MB limit`);
writeFileSync(join(outDir, 'ui.html'), uiHtml);
process.stdout.write(`ui.html: ${Buffer.byteLength(uiHtml)} bytes (css ${Buffer.byteLength(css)}, js ${Buffer.byteLength(js)})\n`);
const uiSha = createHash('sha256').update(uiHtml).digest('hex');

// The marketplace shows the manifest's readme as GitHub-flavoured markdown with no raw HTML.
// It is the short user guide in docs/GUIDE.md. CE takes up to 1,000,000 characters.
const readme = readFileSync(join(root, 'docs', 'GUIDE.md'), 'utf8');
if (readme.trim() === '') throw new Error('docs/GUIDE.md is empty, and the marketplace readme would be blank');
if (readme.length >= 1_000_000) throw new Error(`docs/GUIDE.md is ${readme.length} characters, over CE's 1,000,000 limit`);
if (/<[A-Za-z]/.test(readme)) throw new Error('docs/GUIDE.md holds a < before a letter, which reads as HTML');

// importSource.entrypoints names the copy, the decode and the twin keys entrypoints.
// importSource has no sourceSystem, so CE defaults it to the plugin id.
const manifest = {
  schemaVersion: 1,
  type: 'plugin',
  id,
  version: ver,
  description: 'Imports a laboratory source database into OpenLDR and compares it with an OpenLDR v1 reference.',
  readme,
  license: 'Apache-2.0',
  ...(publisher ? { publisher } : {}),
  compatibility: { ceVersion: '*' },
  capabilities: [
    { kind: 'host:import' },
    { kind: 'emit-fhir', resourceTypes: ['Patient', 'Specimen', 'Organization', 'ServiceRequest', 'DiagnosticReport', 'Observation', 'Questionnaire', 'QuestionnaireResponse'] },
  ],
  payload: {
    kind: 'plugin',
    pluginKind: 'sink',
    wasmSha256: sha,
    entrypoints: ['import_copy', 'source_decode', 'source_twin_keys', 'source_choices'],
    // wasm32-wasip1's std imports wasi_snapshot_preview1, so the sandbox must enable WASI.
    wasi: true,
    limits: { memoryMb: 512, timeoutMs: 30000 },
    // `corrections.fields`: what a person may correct in a held request (CE design
    // 2026-11-18-held-corrections). The same list as `corrections::declared_fields` in src/corrections.rs;
    // a Rust test compares them.
    importSource: {
      // `choices`: the specimen list a person picks a corrected specimen from (demo.4 item 11).
      connectorTypes: ['microsoft-sql'], entrypoints: { copy: 'import_copy', decode: 'source_decode', twinKeys: 'source_twin_keys', choices: 'source_choices' },
      corrections: { fields: ['dob_age', 'sex', 'specimen', 'taken', 'collected', 'received_in_lab', 'registered', 'analysed', 'authorised'] },
    },
    // A holder of imports.correct_held opens the page too, and sees only the Feedback tab.
    ui: { entry: 'ui.html', sha256: uiSha, nav: { label: 'CDR source', icon: 'database', section: 'apps' }, uiSdkVersion: '1', requiredRoles: ['lab_admin'], requiredCapabilities: ['imports.correct_held'] },
  },
};
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`staged ${outDir}/ (wasm ${sha.slice(0, 12)}, ui ${uiSha.slice(0, 12)}) + manifest.json + ui.html\n`);
