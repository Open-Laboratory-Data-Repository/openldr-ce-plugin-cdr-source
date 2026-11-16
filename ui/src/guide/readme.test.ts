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

  it('names the two kinds of copy as the page does', () => {
    expect(guide).toContain('**Lab system, to import**');
    expect(guide).toContain('**OpenLDR v1, to compare**');
    expect(guide).not.toMatch(/Source rows|Reference rows|source copy|reference copy/);
  });
});
