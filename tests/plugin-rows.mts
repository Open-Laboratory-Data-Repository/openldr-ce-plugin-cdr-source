// Helpers shared by tests/generate-fixtures.mts and tools/real-data-check/dump.mjs.
//
// Both read rows back with the plugin's own copy statements, turn them into the form CE hands a
// plugin, and fetch one request with the toolchain's TypeScript decoder.
import { join } from 'node:path';

const TOOLCHAIN = '/home/fredrick/Projects/Repositories/cdr-toolchain';

/** Loads the toolchain's decoder pieces. Needs tsx, for the ward resolver. */
export async function loadToolchain() {
  const { REGDAT4, SpecimenRecpt, getPool, closeAllPools } = await import(join(TOOLCHAIN, 'packages/disalab/dist/index.js'));
  const { WardDictResolver } = await import(join(TOOLCHAIN, 'apps/cli/src/compare/warddict-resolver.ts'));
  return { REGDAT4, SpecimenRecpt, getPool, closeAllPools, WardDictResolver };
}

/** A row as CE hands it to a plugin: binary as base64, datetime as text with no zone. */
export function asPluginRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (Buffer.isBuffer(v)) out[k] = v.toString('base64');
    else if (v instanceof Date) out[k] = v.toISOString().slice(0, -1);
    else out[k] = v;
  }
  return out;
}

export const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Fills the tokens of a plugin statement the way CE does. */
export const fill = (sql: string, t: { limit?: number; after?: string; keys?: string[] }) =>
  sql
    .replace('{{limit}}', String(t.limit ?? 0))
    .replace('{{after}}', quote(t.after ?? ''))
    .replace('{{keys}}', (t.keys ?? []).map(quote).join(', '));

/**
 * The toolchain's live object for one request, as SpecimenRecpt.Fetch returns it. Its
 * WardClinicResolved is set when the ward resolves, as the export batch does. Hand it to
 * `stages` in tests/stages.mts; its JSON alone is not enough for the later stages.
 */
export async function fetchRecpt(
  tc: Awaited<ReturnType<typeof loadToolchain>>,
  lab: string,
  server: unknown,
): Promise<any> {
  const regs = await tc.REGDAT4.All(`WHERE [LabNo] = ${quote(lab)}`, server);
  const recpt = await tc.SpecimenRecpt.Fetch(regs[0], server);
  const ward = await new tc.WardDictResolver().resolve(recpt.Facility?.Code, recpt.WardClinic, server);
  if (ward !== null) recpt.WardClinicResolved = ward;
  return recpt;
}
