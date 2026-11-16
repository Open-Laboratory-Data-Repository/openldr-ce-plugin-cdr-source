// The toolchain's check of one decoded request against its twin in OpenLDR v1, for the check
// fixtures in tests/check-fixtures. Used by tests/generate-fixtures.mts.
//
// It calls the toolchain's own functions in the order the export batch does
// (apps/cli/src/commands/export-batch.ts:466-565), but runs both levels every time, so a fixture
// holds the result level even where the request level fails.
//
// `recpt` must be the live object SpecimenRecpt.Fetch returned, with WardClinicResolved set as
// fetchRecpt in tests/plugin-rows.mts sets it. The check reads its observations through the
// toolchain's classes, so its JSON is not enough.
//
// The v1 rows are driver-shaped: a datetime is a Date whose UTC fields hold the stored wall
// clock, as the SQL Server driver hands it over.
import { join } from 'node:path';

const CLI = '/home/fredrick/Projects/Repositories/cdr-toolchain/apps/cli/src';

const { normalizeLabNumber } = await import(join(CLI, 'compare/lab-number.ts'));
const { diffRecord, isPerfectMatch } = await import(join(CLI, 'compare/diff.ts'));
const { diffResults, isResultPerfectMatch } = await import(join(CLI, 'compare/result-diff.ts'));
const { flattenV1 } = await import(join(CLI, 'compare/result-mapping.ts'));
const { splitPointOfCare } = await import(join(CLI, 'openldr.ts'));

export type PocFormat = 'facility_ward' | 'district_facility_ward';

export interface CheckOptions {
  /** The source request's key, as the export batch hands it to normalizeLabNumber. */
  key: string;
  /** The site's request id prefix (TANZANIA.requestIdPrefix). */
  prefix: string;
  pocFormat: PocFormat;
}

const asJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

const num = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN);

/**
 * Sorts like SQL Server's ORDER BY on these integer columns. Array.prototype.sort is stable, so
 * rows that tie keep the order they were given in.
 */
function orderBy(rows: Record<string, unknown>[], columns: string[]): Record<string, unknown>[] {
  return [...rows].sort((a, b) => {
    for (const c of columns) {
      const d = num(a[c]) - num(b[c]);
      if (d !== 0) return d;
    }
    return 0;
  });
}

/**
 * The v1 request as fetchRequestByRequestId builds it (openldr.ts:162-174): the row with the
 * lowest OBRSetID, plus every distinct trimmed panel code in OBRSetID order.
 */
function v1Request(rows: Record<string, unknown>[]): Record<string, unknown> {
  const ordered = orderBy(rows, ['OBRSetID']);
  const first = { ...ordered[0]! };
  const seen = new Set<string>();
  const allPanelCodes: string[] = [];
  for (const r of ordered) {
    const code = r.LIMSPanelCode;
    if (code === null || code === undefined) continue;
    const trimmed = String(code).trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    allPanelCodes.push(trimmed);
  }
  first.allPanelCodes = allPanelCodes;
  return first;
}

/**
 * The `expected` object of one check fixture. With no v1 request row there is no twin, and the
 * toolchain runs neither level (export-batch.ts:524-529).
 */
export function checkStages(
  recpt: any,
  v1RequestRows: Record<string, unknown>[],
  v1ResultRows: Record<string, unknown>[],
  opts: CheckOptions,
) {
  const twinKey: string = normalizeLabNumber(opts.key, opts.prefix).openldrRequestId;
  if (v1RequestRows.length === 0) {
    return asJson({ twin_key: twinKey, v1: { found: false }, request: null, results: null, passed: null });
  }
  const request = v1Request(v1RequestRows);
  // The order of fetchLabResultsByRequestId's SQL (openldr.ts:290).
  const results = orderBy(v1ResultRows, ['OBRSetID', 'OBXSetID', 'OBXSubID']);
  const poc = splitPointOfCare(request.LIMSPointOfCareDesc as string | null, opts.pocFormat);
  const requestDiff = diffRecord(recpt, request, { pocFormat: opts.pocFormat });
  const resultDiff = diffResults(recpt, results, {});
  return asJson({
    twin_key: twinKey,
    v1: {
      found: true,
      all_panel_codes: request.allPanelCodes,
      facility: poc.facilityName,
      ward: poc.ward,
      observations: flattenV1(results),
    },
    request: requestDiff,
    results: resultDiff,
    passed: isPerfectMatch(requestDiff.summary) && isResultPerfectMatch(resultDiff.summary),
  });
}
