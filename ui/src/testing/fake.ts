import { createMockOpenldr, type PluginCopyRun } from '@openldr/plugin-ui-sdk';
import type { CheckRun, HeldItem, HeldQuery, HeldRow } from '../api';

// The fake SDK the page tests use: the SDK's own mock, with the connector list and the check
// operations added. The check operations are not in the SDK on CE's main yet, so they are put on
// `imports.check` here, as CE's page SDK will put them.

export const PLUGIN = 'cdr-source';
export const connectors = [
  { id: 'ms', name: 'Main source', type: 'microsoft-sql' },
  { id: 'ref', name: 'Old warehouse', type: 'microsoft-sql' },
  { id: 'ms2', name: 'Second source', type: 'microsoft-sql' },
];

export function copyRun(over: Partial<PluginCopyRun> = {}): PluginCopyRun {
  return {
    id: 'cp1', kind: 'copy', rev: 3, pluginId: PLUGIN, pluginVersion: '0.1.0', connectorId: 'ms', status: 'completed',
    options: { dataDb: 'SrcData' }, pageSize: 500,
    sets: { requests: { keys: 10, rows: 40, bytes: 2048, skipped: 0, done: true } },
    setOrder: ['requests'], setSql: { requests: 'h1' }, waiting: null,
    startedAt: '2026-11-11T10:00:00.000Z', updatedAt: '2026-11-11T10:05:00.000Z', finishedAt: '2026-11-11T11:00:00.000Z', lastError: null, startedBy: 'admin',
    ...over,
  };
}

export function checkRun(over: Partial<CheckRun> = {}): CheckRun {
  return {
    id: 'ck1', copyId: 'cp1', referenceCopyId: 'cp2', status: 'running',
    options: { site: 'tanzania', labCode: 'TDS', tz: '+03:00', requestIdPrefix: 'TZDISA', poc_format: 'facility_ward' },
    pageSize: 500,
    counts: { read: 18500, saved: 17204, held: 1271, failed: 25, resources: 90000, labels: { passed: 12410, unchecked: 4794, held_rules: 842, held_check: 429 } },
    waiting: null, startedAt: '2026-11-16T08:00:00.000Z', updatedAt: '2026-11-16T08:30:00.000Z', finishedAt: null, lastError: null,
    ...over,
  };
}

export function heldRow(over: Partial<HeldRow> = {}): HeldRow {
  return { copyId: 'cp1', key: 'REQ0001', runId: 'ck1', reason: 'held', label: 'held_check', error: null, heldAt: '2026-11-16T08:10:00.000Z', ...over };
}

export interface FakeCheck {
  start: (input: { copyId: string; referenceCopyId: string | null; options: Record<string, string>; pageSize?: number; fromStart?: boolean }) => Promise<CheckRun>;
  list: () => Promise<CheckRun[]>;
  status: (runId: string) => Promise<CheckRun | null>;
  stop: (runId: string) => Promise<CheckRun>;
  held: (input: HeldQuery) => Promise<{ rows: HeldRow[]; total: number }>;
  heldItem: (input: { copyId: string; key: string }) => Promise<HeldItem | null>;
  heldItems?: (input: HeldQuery & { after?: string | null }) => Promise<{ items: HeldItem[]; total: number; next?: string | null }>;
  /** Held corrections (CE design 2026-11-18-held-corrections). Left out: a CE without them. */
  correct?: (input: { copyId: string; key: string; values: Record<string, string | null>; reason: string }) => Promise<{ corrections: unknown[] }>;
  recheck?: (input: { copyId: string; key: string }) => Promise<CheckRun>;
  access?: () => Promise<{ full: boolean; correct: boolean }>;
  /** The finding codes of the held list with counts (demo.4 item 10). Left out: a CE without it. */
  heldCodes?: (input: { copyId: string; reason?: 'held' | 'error'; label?: string; laboratory?: string }) => Promise<Array<{ code: string; count: number }>>;
  /** The values a person may pick per field (demo.4 item 11). Left out: a CE without it. */
  choices?: (input: { copyId: string }) => Promise<Record<string, Array<{ code: string; description: string }>>>;
}

type Copy = ReturnType<typeof createMockOpenldr>['imports']['copy'];

export interface FakeFiles { download: (input: { filename: string; mime: string; text: string }) => Promise<void> }

/** `files` is the host's save operation. Left out, the fake is a CE without it. */
export function setupFake({ copies = [], check = {}, copy = {}, locale, files }: { copies?: PluginCopyRun[]; check?: Partial<FakeCheck>; copy?: Partial<Copy>; locale?: string; files?: FakeFiles } = {}) {
  const o = createMockOpenldr({ pluginId: PLUGIN, ...(locale ? { locale } : {}) });
  Object.assign(o.imports, { allowed: async () => connectors });
  Object.assign(o.imports.copy, { list: async () => copies }, copy);
  const fake: FakeCheck = {
    start: async (input) => checkRun({ copyId: input.copyId, referenceCopyId: input.referenceCopyId, options: input.options, status: 'queued' }),
    list: async () => [],
    status: async () => null,
    stop: async () => checkRun({ status: 'stopping' }),
    held: async () => ({ rows: [], total: 0 }),
    heldItem: async () => null,
    ...check,
  };
  (o.imports as unknown as { check: FakeCheck }).check = fake;
  // The SDK's mock always has `files`. A test that gives none is a CE without file saving.
  if (files) (o as unknown as { files: FakeFiles }).files = files;
  else delete (o as unknown as { files?: unknown }).files;
  (window as unknown as { openldr: unknown }).openldr = o;
  return o;
}
