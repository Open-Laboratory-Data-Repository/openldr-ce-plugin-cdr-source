// Vite reads package.json as text. Its typings are not loaded here, so the call is cast, as in styles.test.ts.
const files = (import.meta as unknown as {
  glob: (pattern: string, opts: { query: string; import: string; eager: true }) => Record<string, string>;
}).glob('../package.json', { query: '?raw', import: 'default', eager: true });
const pkg = JSON.parse(files['../package.json']!) as { dependencies: Record<string, string> };

describe('the page dependencies', () => {
  it('pins every one to an exact version, so a fresh install draws what was tested', () => {
    const loose = Object.entries(pkg.dependencies).filter(([, v]) => !/^\d+\.\d+\.\d+$/.test(v));
    expect(loose).toEqual([]);
  });
});
