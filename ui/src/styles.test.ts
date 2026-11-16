// Vite reads the stylesheet as text. Its typings are not loaded here, so the call is cast, as in i18n.test.ts.
const files = (import.meta as unknown as {
  glob: (pattern: string, opts: { query: string; import: string; eager: true }) => Record<string, string>;
}).glob('./styles.css', { query: '?raw', import: 'default', eager: true });
const css = files['./styles.css']!;
import { describe, expect, it } from 'vitest';


// The fifteen names CE sends (theme-contract.md, 2026-11-16).
const CONTRACT = [
  'bg', 'surface', 'surface-2', 'text', 'text-muted', 'border', 'primary', 'primary-text',
  'primary-soft', 'danger', 'success', 'warning', 'radius', 'font', 'mono',
].map((n) => `--openldr-${n}`);

// The page's own values at 1514bdb (git show 1514bdb:ui/src/styles.css), light block.
const LIGHT: Record<string, string> = {
  '--bg': '#f4f7fb',
  '--surface': '#ffffff',
  '--surface-2': '#f8fafc',
  '--border': '#e2e8f0',
  '--border-strong': '#cbd5e1',
  '--text': '#0f172a',
  '--text-muted': '#64748b',
  '--accent': '#2563eb',
  '--accent-hover': '#1d4ed8',
  '--accent-contrast': '#ffffff',
  '--accent-soft': '#eff4ff',
  '--danger': '#dc2626',
  '--danger-soft-bg': '#fef2f2',
  '--danger-soft-border': '#fecaca',
  '--ok': '#15803d',
  '--warn': '#b45309',
  '--warn-soft-bg': '#fffbeb',
  '--ring': 'rgba(37, 99, 235, 0.35)',
  'color-scheme': 'light',
};

// Same, dark block.
const DARK: Record<string, string> = {
  '--bg': '#0c1322',
  '--surface': '#141d30',
  '--surface-2': '#1b263c',
  '--border': '#2a3750',
  '--border-strong': '#3a4a66',
  '--text': '#e6edf6',
  '--text-muted': '#9aa8bd',
  '--accent': '#5b9bff',
  '--accent-hover': '#7badff',
  '--accent-contrast': '#07101f',
  '--accent-soft': 'rgba(91, 155, 255, 0.14)',
  '--danger': '#f87171',
  '--danger-soft-bg': 'rgba(248, 113, 113, 0.12)',
  '--danger-soft-border': 'rgba(248, 113, 113, 0.32)',
  '--ok': '#4ade80',
  '--warn': '#fbbf24',
  '--warn-soft-bg': 'rgba(251, 191, 36, 0.12)',
  '--ring': 'rgba(91, 155, 255, 0.45)',
  'color-scheme': 'dark',
};

// Values the page added for radius and fonts, which had no variable before.
const EXTRA: Record<string, string> = {
  '--radius': '7px',
  '--radius-sm': '6px',
  '--radius-md': '8px',
  '--radius-lg': '10px',
  '--radius-xl': '12px',
  '--font': 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  '--mono': 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
};

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `block ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/^\s*([\w-]+):\s*([^;]+);/gm)) out[m[1]] = m[2].trim().replace(/\s+/g, ' ');
  return out;
}

// The value a page variable has when the host sends nothing: the last fallback of var(--x, FALLBACK).
function fallback(value: string): string {
  const m = /^var\(\s*--[\w-]+\s*,\s*(.*)\)$/s.exec(value);
  return m ? m[1].trim().replace(/\s+/g, ' ') : value;
}

describe('stylesheet theme variables', () => {
  it('uses only the fifteen names in the contract', () => {
    const used = new Set(css.match(/--openldr-[\w-]+/g) ?? []);
    const unknown = [...used].filter((n) => !CONTRACT.includes(n));
    expect(unknown).toEqual([]);
  });

  it('reads every one of the fifteen', () => {
    const used = new Set(css.match(/--openldr-[\w-]+/g) ?? []);
    expect(CONTRACT.filter((n) => !used.has(n))).toEqual([]);
  });

  it('keeps the light fallbacks of 1514bdb', () => {
    const got = declarations(block(':root'));
    for (const [name, value] of Object.entries(LIGHT)) {
      expect(fallback(got[name] ?? ''), name).toBe(value);
    }
  });

  it('keeps the dark fallbacks of 1514bdb', () => {
    const got = declarations(block(':root[data-openldr-theme="dark"]'));
    for (const [name, value] of Object.entries(DARK)) {
      expect(fallback(got[name] ?? ''), name).toBe(value);
    }
  });

  it('keeps the radius and font fallbacks', () => {
    const got = declarations(block(':root'));
    for (const [name, value] of Object.entries(EXTRA)) {
      const v: string = got[name] ?? '';
      // A radius step is calc(var(--openldr-radius) + Npx) over a helper; its fallback is the helper's.
      expect(fallback(v), name).toBe(value);
    }
  });

  it('writes no colour or font stack outside the variable blocks', () => {
    const rest = css.replace(/:root(\[[^\]]*\])? \{[^}]*\}/g, '');
    const hits = rest.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|font-family\s*:\s*(?!\s|var\()/g) ?? [];
    // The scrim, the menu shadow and the white text on the danger button stay fixed on purpose.
    expect(hits.length).toBe(3);
  });
});
