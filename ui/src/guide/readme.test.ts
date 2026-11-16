import { bundles } from '../i18n';
import { SITES } from '../options';

// Layer proven here: docs/GUIDE.md, which the build writes into the manifest's readme, and the
// build's line that does it. The build checks the same three rules on the readme it writes, and
// stops when one fails. Not proven: how CE's marketplace draws it.

// Vite reads both files as text. Its typings are not loaded here, so the call is cast, as in i18n.test.ts.
const files = (import.meta as unknown as {
  glob: (pattern: string[], opts: { query: string; import: string; eager: true }) => Record<string, string>;
}).glob(['../../../docs/GUIDE.md', '../../../scripts/build.mjs'], { query: '?raw', import: 'default', eager: true });
const guide = files['../../../docs/GUIDE.md'] ?? '';
const build = files['../../../scripts/build.mjs'] ?? '';

describe('the marketplace readme', () => {
  it('is not empty, is under 1,000,000 characters and holds no markup', () => {
    expect(guide.trim()).not.toBe('');
    expect(guide.length).toBeLessThan(1_000_000);
    expect(guide).not.toMatch(/<[A-Za-z]/);
  });

  it('has no picture, no link out and at most one table', () => {
    expect(guide).not.toMatch(/!\[/);
    expect(guide).not.toMatch(/\]\(/);
    expect(guide).not.toMatch(/https?:|www\./);
    const tables = guide.split('\n').filter((l) => /^\|\s*-+/.test(l.trim()));
    expect(tables.length).toBeLessThanOrEqual(1);
  });

  it('says what it needs and lists the nine first steps', () => {
    expect(guide).toMatch(/lab_admin/);
    expect(guide).toMatch(/SQL Server connector/);
    const steps = guide.split('## First steps')[1]?.split('\n## ')[0] ?? '';
    expect(steps.split('\n').filter((l) => /^\d+\. /.test(l)).length).toBe(9);
    expect(guide).toMatch(/Guide tab/);
  });

  it('uses no em dash and no name of the source system', () => {
    expect(guide).not.toContain('—');
    expect(guide).not.toMatch(/disa|regdat|testdata|txt1data|audtdata|parmdict/i);
  });

  it('is what the build puts in the manifest, after its own checks', () => {
    expect(build).toMatch(/readFileSync\(join\(root, 'docs', 'GUIDE\.md'\), 'utf8'\)/);
    expect(build).toMatch(/\n\s+readme,\n/);
    expect(build).toMatch(/<\[A-Za-z\]/);
    expect(build).toMatch(/1_000_000/);
  });

  // P5: Source and Reference, as the page names them.
  it('names the two kinds of copy as the page does', () => {
    expect(guide).toContain(`**${bundles.en['options.role.source']}**`);
    expect(guide).toContain(`**${bundles.en['options.role.reference']}**`);
    expect(guide).toContain(`**${bundles.en['check.source']}**`);
    expect(guide).toContain(`**${bundles.en['check.reference']}**`);
    expect(guide).not.toMatch(/Source rows|Reference rows|lab system copy|OpenLDR v1 copy|\*\*Lab system, to import\*\*|\*\*OpenLDR v1, to compare\*\*/i);
  });

  it('claims the laboratory picker only for a server that sends counts per laboratory (P5)', () => {
    expect(guide).toMatch(/only when OpenLDR reports counts for each testing laboratory/);
    expect(guide).not.toMatch(/source-wide totals only/);
  });
});

describe('the marketplace readme, sources and one reference (P6)', () => {
  it('never says copy, and names the new controls as the page does', () => {
    expect(guide).not.toMatch(/\bcop(y|ies|ied|ying)\b/i);
    for (const k of ['copy.new', 'options.role', 'options.kind', 'options.kind.labSystem', 'options.kind.openldrV1', 'check.source', 'check.reference']) {
      expect(guide, k).toContain(`**${bundles.en[k]}**`);
    }
  });
});

describe('the marketplace readme, fix round 1', () => {
  // The built manifest, when a build has run here. dist/ is not in git, so a fresh clone skips it.
  const built = (import.meta as unknown as {
    glob: (pattern: string[], opts: { query: string; import: string; eager: true }) => Record<string, string>;
  }).glob(['../../../dist/manifest.json'], { query: '?raw', import: 'default', eager: true })['../../../dist/manifest.json'];

  it.skipIf(built === undefined)('is the readme of the built manifest (M13)', () => {
    const manifest = JSON.parse(built!) as { readme?: string };
    expect(manifest.readme).toBe(guide);
  });

  it('says near the top how narrow the plugin is and names each site profile (I3)', () => {
    const top = guide.split('## First steps')[0] ?? '';
    expect(top).toMatch(/one kind of laboratory source database/);
    for (const site of SITES) expect(top).toContain(bundles.en[`check.site.${site}`]!);
  });

  it('says when the source is read again after a fix (I2)', () => {
    const step9 = guide.split('\n').find((l) => l.startsWith('9. ')) ?? '';
    expect(step9).toMatch(/Start again/);
    expect(step9).toMatch(/Read again/);
    expect(step9).toMatch(/hours or days/);
    expect(guide).not.toMatch(/the source is not read again\./);
  });
});
