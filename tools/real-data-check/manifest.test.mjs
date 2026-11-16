import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// What a person reads in the built manifest never says copy (P6 fix 1, I2). The description is
// the marketplace listing line; the readme is the guide. Layer proven: the built file's text.
const manifest = JSON.parse(readFileSync(new URL('../../dist/manifest.json', import.meta.url), 'utf8'));
const BANNED = /\bcop(?:y|ies|ied|ying)\b|\bcopie[s]?\b|\bcópia[s]?\b/i;

test('the manifest description names the import and the reference, and never says copy', () => {
  assert.equal(manifest.description, 'Imports a laboratory source database into OpenLDR and compares it with an OpenLDR v1 reference.');
  assert.doesNotMatch(manifest.description, BANNED);
});

test('no text a person reads in the manifest says copy', () => {
  const strings = [];
  const walk = (value, key) => {
    if (typeof value === 'string') { if (['description', 'readme', 'name', 'title', 'label'].includes(key)) strings.push(value); }
    else if (Array.isArray(value)) value.forEach((v) => walk(v, key));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => walk(v, k));
  };
  walk(manifest, '');
  assert.ok(strings.length >= 2);
  for (const s of strings) assert.doesNotMatch(s, BANNED);
});
