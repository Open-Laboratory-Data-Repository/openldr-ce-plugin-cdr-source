import { bundles, type Locale } from '../i18n';
import { guides, quote } from './index';
import type { Block, Guide, Line, Part } from './types';
import { SITES } from '../options';

// Layer proven here: the guide's words, as data. Not proven: how they read on screen.

const LOCALES: Locale[] = ['en', 'fr', 'pt'];
const SECTIONS = ['before', 'copy-source', 'copy-v1', 'copy-reference', 'run-check', 'read-counts', 'held', 'share', 'stops', 'after-fix'];

const kind = (b: Block) => Object.keys(b)[0]!;
const lines = (b: Block): Line[] => ('steps' in b ? b.steps : 'terms' in b ? b.terms.flatMap((x) => [x.term, x.text]) : 'para' in b ? [b.para] : [b.result]);
const parts = (g: Guide): Part[] => g.sections.flatMap((s) => s.blocks.flatMap(lines).flat());
const plain = (g: Guide): string[] => [
  g.title, g.summary, g.tasksLabel, g.resultLabel,
  ...g.sections.flatMap((s) => [s.title, s.lead ?? '']),
  ...parts(g).map((p) => (typeof p === 'string' ? p : 'see' in p ? p.text : 'code' in p ? p.code : '')),
];

describe('the guide', () => {
  it('has the ten tasks, in order, in every language', () => {
    for (const l of LOCALES) expect(guides[l].sections.map((s) => s.id)).toEqual(SECTIONS);
  });

  it('has the same blocks and the same number of steps and terms in each section in every language', () => {
    const shape = (g: Guide) => g.sections.map((s) => s.blocks.map((b) => `${kind(b)}:${'steps' in b ? b.steps.length : 'terms' in b ? b.terms.length : 1}`));
    expect(shape(guides.fr)).toEqual(shape(guides.en));
    expect(shape(guides.pt)).toEqual(shape(guides.en));
    // The step counts the report lists.
    const steps = (g: Guide) => g.sections.map((s) => s.blocks.reduce((n, b) => n + ('steps' in b ? b.steps.length : 0), 0));
    expect(steps(guides.en)).toEqual([4, 7, 7, 6, 9, 0, 7, 0, 0, 4]);
  });

  it('gives every section a title and every language a summary', () => {
    for (const l of LOCALES) {
      const g = guides[l];
      expect(g.title.trim()).not.toBe('');
      expect(g.summary.trim()).not.toBe('');
      for (const s of g.sections) expect(s.title.trim(), `${l} ${s.id}`).not.toBe('');
    }
  });

  it('quotes only controls the page has, in the same language, with no blank in them', () => {
    for (const l of LOCALES) {
      for (const p of parts(guides[l])) {
        if (typeof p !== 'string' && 'ui' in p) {
          expect(bundles[l], `${l} ${p.ui}`).toHaveProperty([p.ui]);
          expect(quote(l, p.ui).trim(), `${l} ${p.ui}`).not.toBe('');
          expect(quote(l, p.ui)).not.toMatch(/[{}]/);
        }
      }
    }
  });

  it('quotes the same controls in the same places in every language', () => {
    const keys = (g: Guide) => parts(g).filter((p) => typeof p !== 'string' && !('code' in p)).map((p) => ('ui' in (p as object) ? (p as { ui: string }).ui : 'see' in (p as object) ? `see:${(p as { see: string }).see}` : 'studio'));
    expect(keys(guides.fr)).toEqual(keys(guides.en));
    expect(keys(guides.pt)).toEqual(keys(guides.en));
  });

  it('names a studio control only as the page names it in the same language', () => {
    for (const l of LOCALES) {
      const advice = `${bundles[l]['source.none']} ${bundles[l]['source.checkFailed']}`;
      for (const p of parts(guides[l])) {
        if (typeof p !== 'string' && 'studio' in p) expect(advice, `${l} ${p.studio}`).toContain(p.studio);
      }
    }
  });

  it('jumps only to sections that exist', () => {
    for (const l of LOCALES) {
      for (const p of parts(guides[l])) {
        if (typeof p !== 'string' && 'see' in p) {
          expect(SECTIONS).toContain(p.see);
          expect(p.text.trim()).not.toBe('');
        }
      }
    }
  });

  it('uses no em dash, no link out, no markup and no name of the source system', () => {
    for (const l of LOCALES) {
      for (const text of plain(guides[l])) {
        expect(text).not.toContain('—');
        expect(text).not.toMatch(/https?:|www\.|<[A-Za-z]/);
        expect(text).not.toMatch(/disa|regdat|testdata|txt1data|audtdata|parmdict/i);
      }
    }
  });

  it('quotes a reference to the page strings for each count and each breakdown label', () => {
    const counts = guides.en.sections.find((s) => s.id === 'read-counts')!;
    const quoted = counts.blocks.flatMap(lines).flat().flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));
    for (const k of ['check.count.read', 'check.count.saved', 'check.count.held', 'check.count.failed', 'check.labelsHeading',
      'label.passed', 'label.unchecked', 'label.held_rules', 'label.held_check', 'label.held_both', 'label.other']) expect(quoted).toContain(k);
  });

  it('names every export the page offers', () => {
    const share = guides.en.sections.find((s) => s.id === 'share')!;
    const quoted = share.blocks.flatMap(lines).flat().flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));
    for (const k of ['export.summary', 'export.list', 'export.page', 'export.all', 'export.request']) expect(quoted).toContain(k);
  });
});

describe('quote', () => {
  it('is the page string, cut before a value the page fills in', () => {
    expect(quote('en', 'copy.new')).toBe('Add source or reference');
    expect(quote('en', 'check.startError')).toBe('The check could not start');
    expect(quote('fr', 'check.startError')).toBe('La vérification n’a pas pu démarrer');
  });

  // P5: the operator asked for Source and Reference on the whole page. P6 dropped "copy": the
  // guide names a source and the reference, as the page does.
  it('names a source and the reference as the page does, in every language', () => {
    const named = { en: [/\bsource\b/, /\bthe reference\b/], fr: [/\bsource\b/, /\bla référence\b/], pt: [/\borigem\b/, /\ba referência\b/] };
    for (const l of LOCALES) {
      const text = plain(guides[l]).join('\n');
      for (const re of named[l]) expect(text).toMatch(re);
      expect(text).toMatch(/OpenLDR v1/);
      // The Sources tab's badge is quoted as the page draws it.
      const ref = guides[l].sections.find((s) => s.id === 'copy-reference')!;
      const result = ref.blocks.flatMap((b) => ('result' in b ? [b.result] : [])).flat();
      expect(result.some((p) => typeof p !== 'string' && 'ui' in p && p.ui === 'check.reference')).toBe(true);
    }
  });

  // P5: the notice about source-wide totals is gone. The guide claims the picker only for a
  // server that sends counts per laboratory, which today's OpenLDR does not.
  it('says the laboratory picker shows only when OpenLDR sends counts per laboratory', () => {
    const ONLY: Record<Locale, RegExp> = {
      en: /only when OpenLDR reports counts for each laboratory/,
      fr: /seulement quand OpenLDR fournit les chiffres de chaque laboratoire/,
      pt: /só quando o OpenLDR fornece as contagens de cada laboratório/,
    };
    const CLAIM: Record<Locale, RegExp> = { en: /source-wide totals only/, fr: /uniquement les totaux de la source/, pt: /só mostra os totais da origem/ };
    for (const l of LOCALES) {
      const counts = guides[l].sections.find((s) => s.id === 'read-counts')!;
      const text = [counts.lead ?? '', ...counts.blocks.flatMap(lines).flat().map((p) => (typeof p === 'string' ? p : ''))].join('');
      expect(text, l).toMatch(ONLY[l]);
      expect(text, l).not.toMatch(CLAIM[l]);
    }
  });
});

// P6: the guide speaks of sources and the reference only, and walks the new sheet.
describe('sources and one reference (P6)', () => {
  const COPY: Record<Locale, RegExp> = { en: /\bcop(y|ies|ied|ying)\b/i, fr: /\bcopi/i, pt: /\bc[oó]pi/i };
  const quoted = (g: Guide, id: string) => g.sections.find((s) => s.id === id)!.blocks.flatMap(lines).flat().flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));

  it('never says copy, in any language', () => {
    for (const l of LOCALES) expect(plain(guides[l]).filter((x) => COPY[l].test(x)), l).toEqual([]);
  });

  it('adds a source and the reference through Add source or reference, naming Role and Kind', () => {
    for (const id of ['copy-source', 'copy-reference']) {
      const keys = quoted(guides.en, id);
      for (const k of ['copy.new', 'source.label', 'options.role', 'options.kind', 'copy.start']) expect(keys, `${id} ${k}`).toContain(k);
    }
    expect(quoted(guides.en, 'copy-source')).toContain('options.kind.labSystem');
    expect(quoted(guides.en, 'copy-reference')).toContain('options.kind.openldrV1');
    // The reference task's result quotes the Role column and its value as the page draws them.
    const ref = guides.en.sections.find((s) => s.id === 'copy-reference')!;
    const result = ref.blocks.flatMap((b) => ('result' in b ? [b.result] : [])).flat().flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));
    expect(result).toEqual(['check.reference', 'copy.col.role']);
  });

  it('runs a check with the site’s reference, chosen by nobody', () => {
    const keys = quoted(guides.en, 'run-check');
    expect(keys).toContain('check.referenceNone');
    expect(keys).not.toContain('check.noReference');
  });
});

describe('fix round 1', () => {
  const quotes = (line: Line) => line.flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));
  const words = (line: Line) => line.map((p) => (typeof p === 'string' ? p : 'see' in p ? p.text : 'code' in p ? p.code : '')).join('');
  const allLines = (g: Guide, id?: string) => g.sections.filter((s) => !id || s.id === id).flatMap((s) => s.blocks.flatMap(lines));
  // The warning that reading a copy again reads the source again and can take long.
  const WARN: Record<Locale, RegExp> = { en: /hours or days/, fr: /des heures, voire des jours/, pt: /horas ou dias/ };

  it('opens with what the guide is, not the plugin name a second time', () => {
    for (const l of LOCALES) expect(guides[l].title).not.toMatch(/CDR/);
  });

  it('names Cancel on the 50,000 question and Cancel export in the menu while reading (I1)', () => {
    for (const l of LOCALES) {
      const terms = guides[l].sections.find((s) => s.id === 'share')!.blocks.flatMap((b) => ('terms' in b ? b.terms : []));
      const all = terms.find((x) => quotes(x.term).includes('export.all'))!.text;
      expect(quotes(all)).toContain('copy.cancel');
      expect(quotes(all)).toContain('export.bigYes');
      expect(quotes(all)).toContain('export.cancel');
      // Cancel comes with Read them all, before Cancel export.
      expect(quotes(all).indexOf('copy.cancel')).toBeLessThan(quotes(all).indexOf('export.cancel'));
    }
  });

  it('says what Read again does in each of its three cases (I2, fix round 2)', () => {
    // import-copy.ts: same statements, a plain start that carries on from the saved position
    // (:555, :564, :870-875); a finished copy retries only the keys left out (:615-); changed
    // statements empty only the changed sets, after the confirm (:861, :873).
    const CARRY: Record<Locale, RegExp> = { en: /carries on from where it stopped/, fr: /reprend là où elle s’est arrêtée/, pt: /continua onde parou/ };
    const ONLY: Record<Locale, RegExp> = { en: /Only those keys are read again/, fr: /Seules ces clés sont relues/, pt: /Só essas chaves são lidas de novo/ };
    const ONLY_CHANGED: Record<Locale, RegExp> = { en: /Only the sets whose statements changed/, fr: /Seuls les ensembles dont les instructions ont changé/, pt: /Só os conjuntos cujas instruções mudaram/ };
    for (const l of LOCALES) {
      const terms = guides[l].sections.find((s) => s.id === 'stops')!.blocks.flatMap((b) => ('terms' in b ? b.terms : []));
      const textOf = (key: string) => words(terms.find((x) => quotes(x.term).includes(key))!.text);
      expect(textOf('copy.status.failed'), l).toMatch(CARRY[l]);
      expect(textOf('copy.status.failed'), l).not.toMatch(WARN[l]);
      expect(textOf('copy.status.completedSkipped'), l).toMatch(ONLY[l]);
      expect(textOf('copy.status.completedSkipped'), l).not.toMatch(WARN[l]);

      const after = guides[l].sections.find((s) => s.id === 'after-fix')!;
      expect(after.lead ?? '', l).toMatch(ONLY_CHANGED[l]);
      const keys = after.blocks.flatMap(lines).flatMap(quotes);
      expect(keys).toContain('check.restart');
      // The delete and the long read come after the confirm, not at the menu click.
      const para = after.blocks.flatMap((b) => ('para' in b ? [b.para] : [])).find((x) => quotes(x).includes('copy.readAgain'))!;
      const at = (pred: (p: Part) => boolean) => para.findIndex(pred);
      const confirm = at((p) => typeof p !== 'string' && 'ui' in p && p.ui === 'copy.rereadYes');
      expect(at((p) => typeof p !== 'string' && 'ui' in p && p.ui === 'copy.readAgain')).toBeLessThan(confirm);
      const warn = at((p) => typeof p === 'string' && WARN[l].test(p));
      expect(warn, l).toBeGreaterThan(confirm);
    }
  });

  it('says how narrow the plugin is, and names each site profile it has (I3)', () => {
    for (const l of LOCALES) {
      const before = guides[l].sections.find((s) => s.id === 'before')!;
      const keys = before.blocks.flatMap(lines).flatMap(quotes);
      for (const site of SITES) expect(keys).toContain(`check.site.${site}`);
      const run = allLines(guides[l], 'run-check').flatMap(quotes);
      expect(run).toContain('check.opt.site');
    }
  });

  it('says in Portuguese that the check stops, not "for after" (I4)', () => {
    expect(plain(guides.pt).join('\n')).not.toMatch(/(^|\. )Para depois/m);
  });
});

// P8: the guide walks an OpenLDR v1 source, and says what it is not.
describe('an OpenLDR v1 source (P8)', () => {
  const section = (g: Guide, id: string) => g.sections.find((x) => x.id === id)!;
  const keysOf = (g: Guide, id: string) => section(g, id).blocks.flatMap(lines).flat().flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));
  const textOf = (g: Guide, id: string) => [section(g, id).lead ?? '', ...section(g, id).blocks.flatMap(lines).flat().map((p) => (typeof p === 'string' ? p : 'ui' in p ? quote('en', p.ui) : ''))].join(' ');

  it('adds one through Add source or reference, naming each control the sheet shows', () => {
    const keys = keysOf(guides.en, 'copy-v1');
    for (const k of ['tab.copy', 'copy.new', 'source.label', 'options.role', 'options.role.source', 'options.kind', 'options.kind.openldrV1',
      'options.database', 'options.hasPatients', 'options.hasAst', 'copy.start']) expect(keys, k).toContain(k);
  });

  it('says what it needs, that it is not compared, that dates out of order are held and show in Feedback, and that a reference rules it out', () => {
    const text = textOf(guides.en, 'copy-v1');
    expect(text).toMatch(/not compared/);
    expect(text).toMatch(/out of order/);
    expect(text).toMatch(/held back/);
    expect(keysOf(guides.en, 'copy-v1')).toContain('tab.held');
    expect(text).toMatch(/site with a reference cannot have one/);
    expect(text).toMatch(/Patients/);
    expect(text).toMatch(/ASTResults/);
  });

  it('names the hint and the way to apply it: remove the source, add it again with the switch off', () => {
    const keys = keysOf(guides.en, 'copy-v1');
    expect(keys).toContain('copy.v1ReadHint');
    expect(keys).toContain('copy.delete');
  });

  it('says a check on one asks for the UTC offset only and names no reference', () => {
    const keys = keysOf(guides.en, 'run-check');
    expect(keys).toContain('check.referenceNotApplicable');
    expect(keysOf(guides.en, 'copy-v1')).toContain('check.v1NotCompared');
    expect(textOf(guides.en, 'run-check')).toMatch(/UTC offset/i);
  });

  it('says a site with an OpenLDR v1 source cannot have a reference, in the reference task', () => {
    expect(textOf(guides.en, 'copy-reference')).toMatch(/OpenLDR v1 source cannot have a reference|cannot have a reference/);
  });

  it('never says an OpenLDR v1 source is coming later, in any language', () => {
    const LATER = /coming|later|next piece|bientôt|prochainement|em breve|brevemente/i;
    for (const l of LOCALES) expect(plain(guides[l]).filter((x) => LATER.test(x)), l).toEqual([]);
  });

  it('describes the menu as always on when every connector is taken, in each language', () => {
    for (const l of LOCALES) {
      const stops = section(guides[l], 'stops').blocks.flatMap((b) => ('terms' in b ? b.terms : []));
      const taken = stops.find((x) => x.term.some((p) => typeof p !== 'string' && 'ui' in p && p.ui === 'copy.allTaken'))!;
      expect(taken.text.some((p) => typeof p === 'string' && /no\b.*menu|menu.*offers no|ne propose alors pas|deixa então de mostrar/i.test(p)), l).toBe(false);
    }
  });
});

// The final fix wave: a stopped or failed check carries on (design 11.1), and each source has its
// own laboratory code (M14).
describe('the guide after the final fix wave', () => {
  const section = (g: Guide, id: string) => g.sections.find((x) => x.id === id)!;
  const keysOf = (g: Guide, id: string) => section(g, id).blocks.flatMap(lines).flat().flatMap((p) => (typeof p !== 'string' && 'ui' in p ? [p.ui] : []));
  const textOf = (g: Guide, id: string) => section(g, id).blocks.flatMap(lines).flat().map((p) => (typeof p === 'string' ? p : '')).join(' ');

  it('names Continue check and Start again from the first request where a check runs and where it stops', () => {
    for (const locale of LOCALES) {
      const g = guides[locale];
      expect(keysOf(g, 'run-check'), locale).toEqual(expect.arrayContaining(['check.continue', 'check.restartFromFirst', 'check.restart']));
      expect(keysOf(g, 'stops'), locale).toContain('check.continue');
      expect(keysOf(g, 'stops'), locale).not.toContain('check.restart');
    }
    expect(textOf(guides.en, 'run-check')).toMatch(/carries on from where the check stopped/);
    expect(textOf(guides.en, 'run-check')).not.toMatch(/Once a check has stopped, finished or failed/);
  });

  it('says each source has its own laboratory code, in every language', () => {
    expect(textOf(guides.en, 'run-check')).toMatch(/Each source has its own code/);
    expect(textOf(guides.fr, 'run-check')).toMatch(/Chaque source a son propre code/);
    expect(textOf(guides.pt, 'run-check')).toMatch(/Cada origem tem o seu próprio código/);
  });

  it('says a request not compared is saved, and names the studio as CE does in Portuguese (M16)', () => {
    expect(plain(guides.en).join('\n')).toMatch(/the request is saved\. It was not compared/);
    expect(plain(guides.pt).join('\n')).not.toMatch(/estúdio/);
  });
});
