import { createMockOpenldr } from '@openldr/plugin-ui-sdk';
import { COPY_STATUS_KEYS, SET_STATES } from './CopyPanel';
import { BUILT_KEYS } from './names';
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

  // The studio's shell shows the plugin's name above the frame, so the page has no title string.
  it('is titled CDR source in every language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) expect(bundles[locale]).not.toHaveProperty('title');
  });

  it('has no key the page never uses', () => {
    // A key counts as used when it is a quoted literal in a page source file, or when it is one of
    // the keys the page builds from a list: statuses, set states, the three name fields, the
    // problem keys and the diagnose steps and results.
    // Vite reads every source file as text. Its typings are not loaded here, so the call is cast.
    const files = (import.meta as unknown as {
      glob: (pattern: string[], opts: { query: string; import: string; eager: true }) => Record<string, string>;
    }).glob(['./*.ts', './*.tsx', './components/ui/*.tsx', '!./*.test.ts', '!./*.test.tsx', '!./i18n.ts'], { query: '?raw', import: 'default', eager: true });
    expect(Object.keys(files).filter((f) => !f.startsWith('./components/')).sort()).toEqual(['./App.tsx', './CheckPanel.tsx', './CopyPanel.tsx', './GuidePanel.tsx', './HeldPanel.tsx', './LaboratoryBrowser.tsx', './api.ts', './csv.ts', './exports.ts', './held-data.ts', './main.tsx', './menu.tsx', './names.ts', './options.ts', './parts.tsx', './sdk.ts', './steps.tsx']);
    // The copied pagination bar reads its four strings from the page's bundle.
    expect(Object.keys(files)).toContain('./components/ui/table-pagination.tsx');
    const source = Object.values(files).join('\n');
    const literals = new Set([...source.matchAll(/['"`]([A-Za-z][A-Za-z0-9.]*)['"`]/g)].map((m) => m[1]!));
    const built = new Set<string>([
      ...COPY_STATUS_KEYS,
      ...SET_STATES.map((s) => `copy.set.${s}`),
      ...['dataDb', 'globalDb', 'dictDb', 'v1Db', 'requestIdPrefix'].flatMap((f) => [`options.${f}`, `options.${f}Help`]),
      'problem.dbName', 'problem.refPrefix',
      ...['site', 'labCode', 'tz', 'decodePrefix', 'pocFormat'].map((p) => `problem.${p}`),
      ...BUILT_KEYS,
      ...['config', 'dns', 'browser', 'tcp', 'login', 'version'].map((s) => `diag.${s}`),
      ...['pass', 'warn', 'fail', 'skip'].map((s) => `status.${s}`),
      ...['B', 'KiB', 'MiB', 'GiB', 'TiB'].map((u) => `size.${u}`),
    ]);
    const unused = Object.keys(bundles.en).filter((k) => !literals.has(k) && !built.has(k));
    expect(unused, unused.join(' ')).toEqual([]);
    // And the other way: every key built from a list is in the bundle.
    expect([...built].filter((k) => !(k in bundles.en))).toEqual([]);
  });

  // The page has one dots menu on the tab line, and each copy row has its own: two names.
  it('names the page menu and the copy row menu apart in every language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(bundles[locale]['page.actions']).toBeTruthy();
      expect(bundles[locale]['page.actions']).not.toBe(bundles[locale]['copy.menu']);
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
    expect(t('held.count', { n: 3 })).toBe('3 held');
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

  // Every string the Check and Held back tabs add. Each language has its own words: a French or
  // Portuguese string that is the English one copied is a missed translation.
  const NEW_KEYS = [
    'tabs.label', 'tab.copy', 'tab.check', 'tab.held',
    'options.role', 'options.role.source', 'options.role.reference',
    'options.v1Db', 'options.v1DbHelp', 'options.requestIdPrefix', 'options.requestIdPrefixHelp', 'problem.refPrefix',
    'check.help', 'check.none', 'check.loadError', 'check.source', 'check.reference', 'check.noReference',
    'check.opt.site', 'check.opt.labCode', 'check.opt.labCodeHelp', 'check.opt.labName', 'check.opt.labNameHelp',
    'check.opt.tz', 'check.opt.tzHelp', 'check.opt.requestIdPrefix', 'check.opt.requestIdPrefixHelp', 'check.opt.pocFormat',
    'check.site.tanzania', 'check.poc.facility_ward', 'check.poc.district_facility_ward',
    'problem.site', 'problem.labCode', 'problem.tz', 'problem.decodePrefix', 'problem.pocFormat',
    'check.start', 'check.restart', 'check.stop', 'check.starting', 'check.startError', 'check.locked',
    'check.status.queued', 'check.status.running', 'check.status.waiting', 'check.status.stopping', 'check.status.stopped', 'check.status.completed', 'check.status.failed',
    'check.count.read', 'check.count.saved', 'check.count.held', 'check.count.failed', 'check.labelsHeading', 'check.labelCount',
    'check.waiting', 'check.updated',
    'label.passed', 'label.unchecked', 'label.held_rules', 'label.held_check', 'label.held_both', 'label.other',
    'held.help', 'held.none', 'held.copy', 'held.filter', 'held.filter.all', 'held.filter.error', 'held.empty', 'held.emptyFiltered',
    'held.col.request', 'held.col.why', 'held.col.when', 'held.why.held', 'held.why.error', 'table.range', 'table.unknownTotalRange', 'table.prev', 'table.next', 'table.rowsPerPage', 'detail.panel_index', 'detail.observation_code',
    'held.detailLoading', 'held.detailError', 'held.gone', 'held.close', 'held.errorLine',
    'held.findings', 'held.findingsNone', 'held.col.severity', 'held.col.message', 'held.col.values',
    'severity.error', 'severity.warn', 'severity.info',
    'held.check', 'held.checkNone', 'held.checkUnchecked', 'held.col.field', 'held.col.source', 'held.col.reference', 'held.col.status', 'held.col.reason',
    'verdict.passed', 'verdict.failed', 'verdict.unchecked',
    'cmp.match', 'cmp.mismatch', 'cmp.only_source', 'cmp.only_v1',
    'held.results', 'held.resultsSummary', 'held.resultsNone', 'held.col.result', 'value.none',
    'check.noOps', 'check.progress', 'check.progressUnknown', 'held.onlyDiff', 'held.noDifferences', 'finding.pair',
    ...['facility_code', 'facility_name', 'ward', 'panel_code', 'specimen_code', 'taken_at', 'collected_at', 'received_at', 'priority', 'sex', 'icd10', 'therapy', 'clinical_info',
      'result', 'observation_desc', 'numeric_value', 'coded_value', 'text_value'].map((f) => `field.${f}`),
    ...['specimen', 'received', 'registered', 'analysed', 'authorised'].map((s) => `step.${s}`),
  ];

  it('has every Check and Held back string in en, fr and pt, each in its own words', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(NEW_KEYS.filter((k) => !bundles[locale][k])).toEqual([]);
    }
    // A few are the same word in two languages, or a code. Each such key is named here.
    // check.source and held.copy are "Source" in French as in English (P5).
    const same = new Set(['check.labelCount', 'held.col.message', 'held.col.source', 'tab.copy', 'tab.held', 'check.source', 'held.copy']);
    for (const locale of ['fr', 'pt'] as const) {
      expect(NEW_KEYS.filter((k) => !same.has(k) && bundles[locale][k] === bundles.en[k])).toEqual([]);
    }
    expect(new Set(NEW_KEYS).size).toBe(NEW_KEYS.length);
  });

  // The old repository is named "OpenLDR v1" on purpose (fix round 2). A bare `v1` is the
  // check's data key for that side and is never shown.
  it('never names a source system in a Check or Held back string', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(NEW_KEYS.filter((k) => /disa|(?<!OpenLDR )\bv1\b/i.test(bundles[locale][k] ?? ''))).toEqual([]);
    }
  });

  it('says a reference copy needs its own connector, in every language', () => {
    expect(bundles.en['copy.intro']).toMatch(/Each connector holds one copy/);
    expect(bundles.fr['copy.intro']).toMatch(/Chaque connecteur contient une copie/);
    expect(bundles.pt['copy.intro']).toMatch(/Cada conector contém uma cópia/);
  });

  it('calls the label counts a breakdown', () => {
    expect([bundles.en['check.labelsHeading'], bundles.fr['check.labelsHeading'], bundles.pt['check.labelsHeading']]).toEqual(['Breakdown', 'Répartition', 'Distribuição']);
  });

  // P5: the operator asked for one pair of names, Source and Reference, on the whole page. Which
  // is which is said once: in the line above the table of copies and in the two choices.
  it('names the two kinds of copy Source and Reference, in every language', () => {
    const want = {
      en: ['Source', 'Reference', 'Source: the lab system’s database, to import', 'Reference: OpenLDR v1, to compare',
        'A source copy holds the lab system’s records, which are imported. A reference copy holds OpenLDR v1’s records, which the check compares them with. Each connector holds one copy.'],
      fr: ['Source', 'Référence', 'Source : la base de données du système du laboratoire, à importer', 'Référence : OpenLDR v1, à comparer',
        'Une copie source contient les enregistrements du système du laboratoire, qui sont importés. Une copie de référence contient les enregistrements d’OpenLDR v1, auxquels la vérification les compare. Chaque connecteur contient une copie.'],
      pt: ['Origem', 'Referência', 'Origem: a base de dados do sistema do laboratório, a importar', 'Referência: OpenLDR v1, a comparar',
        'Uma cópia de origem contém os registos do sistema do laboratório, que são importados. Uma cópia de referência contém os registos do OpenLDR v1, com os quais a verificação os compara. Cada conector contém uma cópia.'],
    } as const;
    for (const locale of ['en', 'fr', 'pt'] as const) {
      const b = bundles[locale];
      expect([b['check.source'], b['check.reference'], b['options.role.source'], b['options.role.reference'], b['copy.intro']]).toEqual(want[locale]);
      // The Held back tab's control and the summary export use the same two words.
      expect(b['held.copy']).toBe(b['check.source']);
      expect(b['export.sourceCopy']).toBe(b['check.source']);
      expect(b['export.referenceCopy']).toBe(b['check.reference']);
      expect(b['options.roleHelp.source']).toBeUndefined();
      expect(b['options.roleHelp.reference']).toBeUndefined();
      const all = Object.values(b).join('\n');
      expect(all).not.toMatch(/Source rows|Reference rows|Lignes source|Lignes de référence|Linhas de origem|Linhas de referência/);
      // The old names. "OpenLDR v1, to compare" stays only as the end of the Reference choice.
      expect(all).not.toMatch(/lab system copy|OpenLDR v1 copy|Lab system, to import|(?<!Reference: )OpenLDR v1, to compare/i);
      // Case matters here: the new choices hold "du système du laboratoire, à importer" in lower case.
      expect(all).not.toMatch(/[Cc]opie du système du laboratoire|[Cc]opie OpenLDR v1|Système du laboratoire, à importer|(?<!Référence : )OpenLDR v1, à comparer/);
      expect(all).not.toMatch(/[Cc]ópia do sistema do laboratório|[Cc]ópia OpenLDR v1|Sistema do laboratório, a importar|(?<!Referência: )OpenLDR v1, a comparar/);
    }
  });

  // P5: the operator asked to remove the notice that a check has source-wide totals only.
  it('has no notice about laboratory totals, in any language', () => {
    for (const locale of ['en', 'fr', 'pt'] as const) {
      expect(bundles[locale]['check.lab.unavailable']).toBeUndefined();
      expect(Object.values(bundles[locale]).join('\n')).not.toMatch(/Individual laboratory results|résultats par laboratoire ne sont pas|resultados por laboratório não estão/);
    }
  });
});
