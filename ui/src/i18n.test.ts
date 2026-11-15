import { createMockOpenldr } from '@openldr/plugin-ui-sdk';
import { COPY_STATUS_KEYS, SET_STATES } from './CopyPanel';
import { bundles, resetLocale, t } from './i18n';

function setLocale(locale: string) {
  resetLocale();
  (window as unknown as { openldr: unknown }).openldr = createMockOpenldr({ pluginId: 'cdr-source', locale });
}

describe('page strings', () => {
  afterEach(() => resetLocale());

  it('has the same keys in fr and pt as in en, and no empty string', () => {
    const enKeys = Object.keys(bundles.en).sort();
    for (const locale of ['fr', 'pt'] as const) {
      expect(Object.keys(bundles[locale]).sort()).toEqual(enKeys);
    }
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(Object.entries(bundles[locale]).filter(([, v]) => v.trim() === '')).toEqual([]);
    }
  });

  it('uses no em dash in any language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(Object.values(bundles[locale]).filter((v) => v.includes('—'))).toEqual([]);
    }
  });

  it('is titled CDR source in every language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) expect(bundles[locale].title).toBe('CDR source');
  });

  it('has no key the page never uses', () => {
    // A key counts as used when it is a quoted literal in a page source file, or when it is one of
    // the keys the page builds from a list: statuses, set states, the three name fields, the
    // problem keys and the diagnose steps and results.
    // Vite reads every source file as text. Its typings are not loaded here, so the call is cast.
    const files = (import.meta as unknown as {
      glob: (pattern: string[], opts: { query: string; import: string; eager: true }) => Record<string, string>;
    }).glob(['./*.ts', './*.tsx', '!./*.test.ts', '!./*.test.tsx', '!./i18n.ts'], { query: '?raw', import: 'default', eager: true });
    expect(Object.keys(files).sort()).toEqual(['./App.tsx', './CopyPanel.tsx', './api.ts', './main.tsx', './options.ts', './sdk.ts', './steps.tsx']);
    const source = Object.values(files).join('\n');
    const literals = new Set([...source.matchAll(/['"`]([A-Za-z][A-Za-z0-9.]*)['"`]/g)].map((m) => m[1]!));
    const built = new Set<string>([
      ...COPY_STATUS_KEYS,
      ...SET_STATES.map((s) => `copy.set.${s}`),
      ...['dataDb', 'globalDb', 'dictDb'].flatMap((f) => [`options.${f}`, `options.${f}Help`]),
      'problem.dbName',
      ...['config', 'dns', 'browser', 'tcp', 'login', 'version'].map((s) => `diag.${s}`),
      ...['pass', 'warn', 'fail', 'skip'].map((s) => `status.${s}`),
      ...['B', 'KiB', 'MiB', 'GiB', 'TiB'].map((u) => `size.${u}`),
    ]);
    const unused = Object.keys(bundles.en).filter((k) => !literals.has(k) && !built.has(k));
    expect(unused).toEqual([]);
    // And the other way: every key built from a list is in the bundle.
    expect([...built].filter((k) => !(k in bundles.en))).toEqual([]);
  });

  // The page has two dots menus, so a screen reader must hear two names.
  it('names the page menu and the copy card menu apart in every language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(bundles[locale]['copy.actions']).toBeTruthy();
      expect(bundles[locale]['copy.actions']).not.toBe(bundles[locale]['copy.menu']);
    }
  });

  it('follows the host language, with a region tag, and falls back to English', () => {
    setLocale('fr-FR');
    expect(t('copy.start')).toBe('Lancer la copie');
    setLocale('pt');
    expect(t('copy.start')).toBe('Iniciar cópia');
    setLocale('zz');
    expect(t('copy.start')).toBe('Start copy');
    expect(t('no.such.key')).toBe('no.such.key');
  });

  it('fills in {name} placeholders', () => {
    setLocale('en');
    expect(t('copy.summaryDone', { n: 3 })).toBe('Requests copied: 3.');
  });

  // The page builds these keys from a status or a state, so a missing one would show as the bare
  // key. The lists come from the page itself, and the compiler keeps them whole.
  it('has a label in every language for every copy status and set state the page can show', () => {
    const keys = [...COPY_STATUS_KEYS, ...SET_STATES.map((s) => `copy.set.${s}`)];
    // Eight statuses, and "completed with skipped requests".
    expect(COPY_STATUS_KEYS).toHaveLength(9);
    expect(SET_STATES).toHaveLength(7);
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(keys.filter((k) => !(k in bundles[locale]))).toEqual([]);
    }
  });

  it('has a name, a help line and a problem line for each database option, in every language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      for (const f of ['dataDb', 'globalDb', 'dictDb']) {
        expect(bundles[locale][`options.${f}`]).toBeTruthy();
        expect(bundles[locale][`options.${f}Help`]).toBeTruthy();
      }
      expect(bundles[locale]['problem.dbName']).toBeTruthy();
    }
  });

  it('says a copy is being deleted while it is, and names what the delete step removes', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(bundles[locale]['copy.deleteBody']).toContain('{rows}');
    }
    expect(bundles.en['copy.lockedDeleting']).toMatch(/is being deleted/);
    expect(bundles.fr['copy.lockedDeleting']).toMatch(/en cours de suppression/);
    expect(bundles.pt['copy.lockedDeleting']).toMatch(/está a ser eliminada/);
    expect(bundles.en['copy.deleteBody']).toMatch(/Reading these rows again/);
    // It is OpenLDR that tries again, not the source.
    expect(bundles.fr['copy.status.waiting']).toMatch(/OpenLDR réessaiera/);
  });
});
