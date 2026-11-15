// Every stage the toolchain computes for one request, for the golden fixtures and the real-data
// check. Used by tests/generate-fixtures.mts and tools/real-data-check/dump.mjs.
//
// The calls and their order follow the toolchain's own export batch
// (apps/cli/src/commands/export-batch.ts): the audit, then toV2 with that audit, then the CE
// FHIR resources from that payload. They need the live object SpecimenRecpt.Fetch returned, not
// its JSON, so every stage is computed from the live object and only then turned into JSON.
//
// The clock is pinned while the stages run, so `elapsed_ms` is 0 and `audited_at` is `now`.
// Run with TZ=UTC: the toolchain reads local time in several places.
import { join } from 'node:path';

const TOOLCHAIN = '/home/fredrick/Projects/Repositories/cdr-toolchain';
const CLI = join(TOOLCHAIN, 'apps/cli/src');

/** The site settings every fixture uses, as they go into a fixture's `input.options`. */
export const TANZANIA = { site: 'tanzania', labCode: 'TDS', tz: '+03:00', requestIdPrefix: 'TZDISA' } as const;

/** The pinned clock of every fixture. */
export const FIXTURE_NOW = '2026-01-01T00:00:00.000Z';

/** Exits with a one-line message unless the process runs with TZ=UTC. */
export function refuseUnlessUtc(): void {
  if (process.env.TZ !== 'UTC') {
    console.error('refused: run with TZ=UTC');
    process.exit(2);
  }
}

/** Loads the toolchain's stage functions and its settings loaders. */
export async function loadStageFunctions() {
  const { flattenDisa, supersedePanelIterations } = await import(join(CLI, 'compare/result-mapping.ts'));
  const { auditFromSpecimen } = await import(join(CLI, 'audit/detector.ts'));
  const { toV2 } = await import(join(CLI, 'export/v2-transform.ts'));
  const { isDocumentationObs } = await import(join(CLI, 'export/non-test.ts'));
  const { loadCodebook, classify } = await import(join(CLI, 'export/codebook.ts'));
  const { buildCeResources } = await import(join(CLI, 'commands/export-batch.ts'));
  const { loadParmdictOffsets } = await import(join(CLI, 'config/parmdict-offsets.ts'));
  const { loadCountryDocConfig } = await import(join(CLI, 'config/country-config.ts'));
  const { loadBlobOffsets } = await import(join(CLI, 'config/blob-offsets.ts'));
  const { loadRequestFactConfig } = await import(join(CLI, 'config/request-fact-config.ts'));
  const { siteWithLab } = await import(join(TOOLCHAIN, 'packages/ce-fhir/dist/index.js'));
  return {
    flattenDisa, supersedePanelIterations, auditFromSpecimen, toV2, isDocumentationObs, loadCodebook, classify,
    buildCeResources, loadParmdictOffsets, loadCountryDocConfig, loadBlobOffsets, loadRequestFactConfig, siteWithLab,
  };
}

type Fns = Awaited<ReturnType<typeof loadStageFunctions>>;

export interface StageContext {
  fns: Fns;
  codebook: any;
  docConfig: any;
  blobOffsets: any;
  factConfig: any;
  site: any;
  prefix: string;
  tzOffset: string;
  /** The pinned clock, as an ISO instant. */
  now: string;
}

/**
 * Loads the code book and the site settings once. The code book reads the dictionaries from the
 * database, so call this after every dictionary row is in place.
 */
export async function loadStageContext(server: unknown, now: string): Promise<StageContext> {
  const fns = await loadStageFunctions();
  const dir = join(TOOLCHAIN, 'config');
  const codebook = await fns.loadCodebook(server, fns.loadParmdictOffsets(TANZANIA.site, dir));
  return {
    fns,
    codebook,
    docConfig: fns.loadCountryDocConfig(TANZANIA.site, dir),
    blobOffsets: fns.loadBlobOffsets(TANZANIA.site, dir),
    factConfig: fns.loadRequestFactConfig(TANZANIA.site, dir),
    site: fns.siteWithLab({ code: TANZANIA.labCode, name: null }),
    prefix: TANZANIA.requestIdPrefix,
    tzOffset: TANZANIA.tz,
    now,
  };
}

/**
 * Runs `fn` with the clock stopped at `now`. `Date.now()` and `new Date()` give `now`. A Date
 * built from a value, `Date.UTC` and `Date.parse` work as usual, and a Date made before the call
 * still passes `instanceof Date`. The real Date is put back afterwards, even when `fn` throws.
 * `fn` must be synchronous, so no other code runs while the clock is stopped.
 */
export function withPinnedClock<T>(now: string, fn: () => T): T {
  const RealDate = Date;
  const at = RealDate.parse(now);
  if (!Number.isFinite(at)) throw new Error('the pinned clock is not a date');
  class PinnedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) super(at);
      else super(...(args as [string]));
    }
    static now() {
      return at;
    }
    static [Symbol.hasInstance](x: unknown) {
      return x instanceof RealDate;
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
  try {
    return fn();
  } finally {
    globalThis.Date = RealDate;
  }
}

const asJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

/**
 * Every stage for one fetched request. `recpt` is the live object from SpecimenRecpt.Fetch, with
 * WardClinicResolved set when the ward resolved, as the export batch does.
 */
export function stages(recpt: any, ctx: StageContext) {
  const { fns, codebook, docConfig, prefix } = ctx;
  // What each fixture held as `expected` before the other stages came in.
  const request = asJson({ ...recpt, WardClinicResolved: recpt.WardClinicResolved ?? null });
  return withPinnedClock(ctx.now, () => {
    const { kept, superseded } = fns.supersedePanelIterations(fns.flattenDisa(recpt));
    const all = fns.flattenDisa(recpt, { includeEmpty: true });
    const audit = fns.auditFromSpecimen(recpt, prefix, codebook, docConfig.panels);
    const payload = fns.toV2(recpt, {
      prefix,
      site: ctx.site,
      codebook,
      auditReport: audit,
      excludeObs: (o: any) => fns.isDocumentationObs(o, codebook, docConfig),
      blobOffsets: ctx.blobOffsets,
      factConfig: ctx.factConfig,
    });
    let fhir: unknown;
    try {
      fhir = { resources: fns.buildCeResources(recpt, payload, { prefix, codebook, docConfig, tzOffset: ctx.tzOffset }) };
    } catch {
      fhir = { error: true };
    }
    return {
      request,
      observations: asJson({ kept, superseded, all }),
      audit: asJson(audit),
      payload: asJson(payload),
      fhir: asJson(fhir),
    };
  });
}
