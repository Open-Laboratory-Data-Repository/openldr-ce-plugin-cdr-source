import { bundles, type Locale } from '../i18n';
import { guides, quote } from './index';
import type { Block, Guide, Line, Part } from './types';
import { SITES } from '../options';

// Layer proven here: the guide's words, as data. Not proven: how they read on screen.

const LOCALES: Locale[] = ['en', 'fr', 'pt'];
const SECTIONS = ['before', 'copy-source', 'copy-reference', 'run-check', 'read-counts', 'held', 'share', 'stops', 'after-fix'];

const kind = (b: Block) => Object.keys(b)[0]!;
const lines = (b: Block): Line[] => ('steps' in b ? b.steps : 'terms' in b ? b.terms.flatMap((x) => [x.term, x.text]) : 'para' in b ? [b.para] : [b.result]);
const parts = (g: Guide): Part[] => g.sections.flatMap((s) => s.blocks.flatMap(lines).flat());
const plain = (g: Guide): string[] => [
  g.title, g.summary, g.tasksLabel, g.resultLabel,
  ...g.sections.flatMap((s) => [s.title, s.lead ?? '']),
  ...parts(g).map((p) => (typeof p === 'string' ? p : 'see' in p ? p.text : 'code' in p ? p.code : '')),
];

describe('the guide', () => {
  it('has the nine tasks, in order, in every language', () => {
    for (const l of LOCALES) expect(guides[l].sections.map((s) => s.id)).toEqual(SECTIONS);
  });

  it('has the same blocks and the same number of steps and terms in each section in every language', () => {
    const shape = (g: Guide) => g.sections.map((s) => s.blocks.map((b) => `${kind(b)}:${'steps' in b ? b.steps.length : 'terms' in b ? b.terms.length : 1}`));
    expect(shape(guides.fr)).toEqual(shape(guides.en));
    expect(shape(guides.pt)).toEqual(shape(guides.en));
    // The step counts the report lists.
    const steps = (g: Guide) => g.sections.map((s) => s.blocks.reduce((n, b) => n + ('steps' in b ? b.steps.length : 0), 0));
    expect(steps(guides.en)).toEqual([4, 7, 6, 8, 0, 7, 0, 0, 4]);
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
    expect(quote('en', 'copy.new')).toBe('New copy');
    expect(quote('en', 'check.startError')).toBe('The check could not start');
    expect(quote('fr', 'check.startError')).toBe('La vérification n’a pas pu démarrer');
  });

  it('names the two kinds of copy as the page does, in every language', () => {
    const old = { en: /source copy|reference copy|Source rows|Reference rows/i, fr: /copie source|copie de référence/i, pt: /cópia de origem|cópia de referência/i };
    const named = { en: /lab system copy/, fr: /copie du système du laboratoire/, pt: /cópia do sistema do laboratório/ };
    for (const l of LOCALES) {
      const text = plain(guides[l]).join('\n');
      expect(text).not.toMatch(old[l]);
      expect(text).toMatch(named[l]);
      expect(text).toMatch(/OpenLDR v1/);
    }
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

  it('warns wherever Read again is named that it reads the source again (I2)', () => {
    for (const l of LOCALES) {
      const withReadAgain = allLines(guides[l]).filter((x) => quotes(x).includes('copy.readAgain'));
      expect(withReadAgain.length).toBeGreaterThan(0);
      for (const x of withReadAgain) expect(words(x), `${l}: ${words(x)}`).toMatch(WARN[l]);
      // After a fix: both cases, Start again over the same copy, and Read again when the copy changed.
      const after = guides[l].sections.find((s) => s.id === 'after-fix')!;
      const keys = after.blocks.flatMap(lines).flatMap(quotes);
      expect(keys).toContain('check.restart');
      expect(keys).toContain('copy.readAgain');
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
