// Turns a lab's dictionary export into a FHIR CodeSystem that OpenLDR CE imports with
//   openldr terminology import resource <file>
//
// Two dictionaries, as the old toolchain exported them (a JSON array of rows):
//   results    PARMDICT rows { code, description, result_role, units?, context?, reference? }
//              -> urn:openldr:default_result, the lab's result codes. CE's Result fields, test
//              catalog and bench result entry read result_role and parm_units.
//   organisms  COMMDICT CONTEXT=50 rows { code, description, category }
//              -> urn:openldr:default_org, each concept with organism_type.
//
// CE used to read these rows itself. Since 2026-11-18 it takes only the FHIR CodeSystem, so the
// source-specific shape lives here. The checks are the ones CE ran: a row with no code is skipped,
// an unknown role or category stops the run, and an export with no usable code is refused.
//
// Usage: node tools/dictionaries/to-codesystem.mjs <results|organisms> <rows.json> [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RESULT_ROLES = ['result', 'specimen', 'metadata', 'admin'];
export const ORGANISM_TYPES = ['bacteria', 'fungus', 'parasite', 'none'];

const KINDS = {
  results: {
    url: 'urn:openldr:default_result',
    name: 'LabResultCodes',
    title: 'Lab result codes',
    properties: [
      { code: 'result_role', type: 'code', description: 'result, specimen, metadata or admin' },
      { code: 'parm_units', type: 'string', description: 'The unit the lab reports' },
      { code: 'parm_context', type: 'integer', description: 'The source CONTEXT value, kept as data only' },
      { code: 'reference_citation', type: 'string', description: 'The source REFERENCE text, a citation, never a range' },
    ],
    concept(r) {
      const role = r.result_role ?? null;
      if (!role || !RESULT_ROLES.includes(role)) {
        throw new Error(`result code '${r.code}' has unrecognised result_role ${JSON.stringify(role)}, expected one of ${RESULT_ROLES.join(', ')}`);
      }
      const property = [{ code: 'result_role', valueCode: role }];
      if (r.units) property.push({ code: 'parm_units', valueString: String(r.units) });
      if (r.context !== undefined && r.context !== null) property.push({ code: 'parm_context', valueInteger: Number(r.context) });
      if (r.reference) property.push({ code: 'reference_citation', valueString: String(r.reference) });
      return { group: role, property };
    },
  },
  organisms: {
    url: 'urn:openldr:default_org',
    name: 'LabOrganismCodes',
    title: 'Lab organism codes',
    properties: [{ code: 'organism_type', type: 'code', description: 'bacteria, fungus, parasite or none' }],
    concept(r) {
      const type = r.category ?? null;
      if (!type || !ORGANISM_TYPES.includes(type)) {
        throw new Error(`organism code '${r.code}' has unrecognised category ${JSON.stringify(type)}, expected one of ${ORGANISM_TYPES.join(', ')}`);
      }
      return { group: type, property: [{ code: 'organism_type', valueCode: type }] };
    },
  },
};

/** Rows to a CodeSystem, plus counts per role or type and the number of rows skipped for no code. */
export function toCodeSystem(kind, rows) {
  const k = KINDS[kind];
  if (!k) throw new Error(`unknown dictionary '${kind}', expected results or organisms`);
  if (!Array.isArray(rows)) throw new Error(`the ${kind} export must be a JSON array of rows`);
  const counts = {};
  const concept = [];
  let skipped = 0;
  for (const r of rows) {
    if (!r || !r.code) { skipped += 1; continue; }
    const { group, property } = k.concept(r);
    counts[group] = (counts[group] ?? 0) + 1;
    concept.push({ code: String(r.code), ...(r.description ? { display: String(r.description) } : {}), property });
  }
  if (concept.length === 0) throw new Error(`the ${kind} export holds no usable code`);
  const codeSystem = {
    resourceType: 'CodeSystem', url: k.url, name: k.name, title: k.title,
    status: 'active', content: 'complete', count: concept.length, property: k.properties, concept,
  };
  return { codeSystem, counts, skipped };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [kind, inPath, outPath] = process.argv.slice(2);
  if (!kind || !inPath) {
    process.stderr.write('usage: node tools/dictionaries/to-codesystem.mjs <results|organisms> <rows.json> [out.json]\n');
    process.exit(2);
  }
  try {
    const { codeSystem, counts, skipped } = toCodeSystem(kind, JSON.parse(readFileSync(inPath, 'utf8')));
    const text = `${JSON.stringify(codeSystem, null, 2)}\n`;
    if (outPath) writeFileSync(outPath, text); else process.stdout.write(text);
    process.stderr.write(`${codeSystem.concept.length} codes for ${codeSystem.url}: ${Object.entries(counts).map(([g, n]) => `${g} ${n}`).join(', ')}${skipped ? `; skipped ${skipped} with no code` : ''}\n`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
