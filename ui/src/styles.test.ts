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

// The studio's own values (apps/studio/src/tokens.css at CE commit f324cc1b), light theme. Each
// shadcn colour name falls back to one of them when the host sends no --openldr-* variable.
const LIGHT: Record<string, string> = {
  '--background': '#ffffff',
  '--foreground': '#18181b',
  '--card': '#ffffff',
  '--popover': '#ffffff',
  '--primary': '#4682b4',
  '--primary-foreground': '#ffffff',
  '--secondary': '#fafafa',
  '--muted': '#fafafa',
  '--muted-foreground': '#71717a',
  '--accent': 'rgba(70, 130, 180, 0.15)',
  '--destructive': '#ef4444',
  '--success': '#22c55e',
  '--warning': '#f59e0b',
  '--border': '#e4e4e7',
  '--input': '#d4d4d8',
  'color-scheme': 'light',
};

// Same, dark theme.
const DARK: Record<string, string> = {
  '--background': '#171717',
  '--foreground': '#fafafa',
  '--card': '#1e1e1e',
  '--popover': '#1e1e1e',
  '--secondary': '#1a1a1a',
  '--muted': '#1a1a1a',
  '--muted-foreground': '#898989',
  '--border': '#2e2e2e',
  '--input': '#363636',
  'color-scheme': 'dark',
};

// The studio's radius and font stacks.
const EXTRA: Record<string, string> = {
  '--radius': '6px',
  '--font': "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  '--mono': "'JetBrains Mono', 'Fira Code', Menlo, monospace",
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

  it('falls back to the studio light values', () => {
    const got = declarations(block(':root'));
    for (const [name, value] of Object.entries(LIGHT)) {
      expect(fallback(got[name] ?? ''), name).toBe(value);
    }
  });

  it('falls back to the studio dark values, keyed on the host theme', () => {
    const got = declarations(block(':root[data-openldr-theme="dark"]'));
    for (const [name, value] of Object.entries(DARK)) {
      expect(fallback(got[name] ?? ''), name).toBe(value);
    }
  });

  it('keeps the radius and font fallbacks', () => {
    const got = declarations(block(':root'));
    for (const [name, value] of Object.entries(EXTRA)) {
      expect(fallback(got[name] ?? ''), name).toBe(value);
    }
  });

  it('writes no colour or font stack outside the variable blocks', () => {
    const rest = css.replace(/:root(\[[^\]]*\])? \{[^}]*\}/g, '');
    const hits = rest.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|font-family\s*:\s*(?!\s|var\()/g) ?? [];
    expect(hits).toEqual([]);
    // The dark variant follows the host's attribute, not the studio's own.
    expect(css).toMatch(/@custom-variant dark \(&:where\(\[data-openldr-theme='dark'\]/);
  });
});
