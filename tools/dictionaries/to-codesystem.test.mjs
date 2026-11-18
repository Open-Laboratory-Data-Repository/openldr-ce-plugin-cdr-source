// Run with: node --test tools/dictionaries/to-codesystem.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toCodeSystem } from './to-codesystem.mjs';

test('result rows become the lab result CodeSystem with the properties CE reads', () => {
  const { codeSystem, counts, skipped } = toCodeSystem('results', [
    { code: 'CD4', description: 'CD4 Count', result_role: 'result', units: 'cells/uL', context: -1, reference: 'A citation' },
    { code: 'COLBY', description: 'Collected By', result_role: 'metadata' },
    { code: '', description: 'A header row' },
  ]);
  assert.equal(codeSystem.resourceType, 'CodeSystem');
  assert.equal(codeSystem.url, 'urn:openldr:default_result');
  assert.equal(codeSystem.count, 2);
  assert.deepEqual(codeSystem.concept[0], {
    code: 'CD4', display: 'CD4 Count',
    property: [
      { code: 'result_role', valueCode: 'result' },
      { code: 'parm_units', valueString: 'cells/uL' },
      { code: 'parm_context', valueInteger: -1 },
      { code: 'reference_citation', valueString: 'A citation' },
    ],
  });
  assert.deepEqual(codeSystem.concept[1].property, [{ code: 'result_role', valueCode: 'metadata' }]);
  assert.deepEqual(counts, { result: 1, metadata: 1 });
  assert.equal(skipped, 1);
});

test('organism rows become the lab organism CodeSystem', () => {
  const { codeSystem, counts } = toCodeSystem('organisms', [{ code: 'ECOL', description: 'Escherichia coli', category: 'bacteria' }]);
  assert.equal(codeSystem.url, 'urn:openldr:default_org');
  assert.deepEqual(codeSystem.concept, [{ code: 'ECOL', display: 'Escherichia coli', property: [{ code: 'organism_type', valueCode: 'bacteria' }] }]);
  assert.deepEqual(counts, { bacteria: 1 });
});

test('an unknown role or category stops the run', () => {
  assert.throws(() => toCodeSystem('results', [{ code: 'X', result_role: 'resultt' }]), /unrecognised result_role "resultt"/);
  assert.throws(() => toCodeSystem('results', [{ code: 'X' }]), /unrecognised result_role null/);
  assert.throws(() => toCodeSystem('organisms', [{ code: 'Y', category: 'virus' }]), /unrecognised category "virus"/);
});

test('an export with no usable code, or not an array, is refused', () => {
  assert.throws(() => toCodeSystem('results', [{ code: '' }]), /no usable code/);
  assert.throws(() => toCodeSystem('results', {}), /JSON array/);
  assert.throws(() => toCodeSystem('tests', []), /unknown dictionary/);
});
