import type { PluginCopyRun, PluginCopyStatus } from '@openldr/plugin-ui-sdk';
import { getOpenldr } from './sdk';

// Shapes the host returns for the connector ops (packages/bootstrap/src/import-run.ts and
// plugin-broker.ts). The SDK types them as unknown, so they are pinned here.
export interface AllowedConnector { id: string; name: string; type: string | null }
export type StepStatus = 'pass' | 'warn' | 'fail' | 'skip';
export interface DiagnoseStep { id: string; status: StepStatus; detail?: string }
export interface DiagnoseResult { ok: boolean; steps: DiagnoseStep[] }

const imports = () => getOpenldr().imports;

export const api = {
  allowed: () => imports().allowed() as Promise<AllowedConnector[]>,
  diagnose: (connectorId: string) => imports().diagnose(connectorId) as Promise<DiagnoseResult>,
};

// A copy of the source's rows to CE's own disk. The SDK types these calls. A CE that counts a
// copy's keys also sends each set's `total` and an `estimate`. The page SDK on CE main does not type
// them yet, so their shape is pinned here. A CE that does not count leaves them out.
export interface CopyEstimate { done: number; total: number | null; percent: number | null; secondsLeft: number | null }
export type CopyRun = Omit<PluginCopyRun, 'sets'> & {
  sets: Record<string, PluginCopyRun['sets'][string] & { total?: number | null }>;
  estimate?: CopyEstimate;
};
export type CopyStatus = PluginCopyStatus;

const copies = () => imports().copy;

export const copyApi = {
  start: (input: { connectorId: string; options: Record<string, string>; reread?: boolean }) => copies().start(input),
  list: () => copies().list(),
  status: (copyId: string) => copies().status(copyId),
  stop: (copyId: string) => copies().stop(copyId),
  remove: (copyId: string) => copies().remove(copyId),
};

/** A copy in one of these is still changing, so the page reads it again. Its form is read-only. */
export const isCopyLive = (s: CopyStatus): boolean => s === 'queued' || s === 'running' || s === 'waiting' || s === 'stopping' || s === 'deleting';
/** The server accepts Stop only in these (packages/bootstrap/src/import-copy.ts, `stop`). */
export const canStopCopy = (s: CopyStatus): boolean => s === 'queued' || s === 'running' || s === 'waiting';

// A check run: CE reads a finished copy, has the plugin decode each request, saves what passes
// and keeps what is held back. These are CE's check operations for a plugin page. The SDK on
// CE's main does not type them yet, so their shapes are pinned here.
export type CheckStatus = 'queued' | 'running' | 'waiting' | 'stopping' | 'stopped' | 'completed' | 'failed';
export interface CheckCounts { read: number; saved: number; held: number; failed: number; resources: number; labels: Record<string, number> }
/** Reported by the check service, one entry per laboratory code (design section 9.1). A
 *  null code keeps requests with no laboratory code separate. CE sends no name today. */
export interface CheckLaboratory { code: string | null; name?: string | null; counts: Pick<CheckCounts, 'read' | 'saved' | 'held' | 'failed' | 'labels'> }
export interface CheckRun {
  id: string; copyId: string; referenceCopyId: string | null; status: CheckStatus;
  options: Record<string, string>; pageSize: number;
  counts: CheckCounts;
  /** Absent on a CE that does not count by laboratory. Never inferred from options. */
  laboratories?: CheckLaboratory[];
  waiting: { since: string; attempt: number; error: string } | null;
  startedAt: string; updatedAt: string; finishedAt: string | null; lastError: string | null;
}
export interface HeldRow {
  copyId: string; key: string; runId: string; reason: 'held' | 'error'; label: string | null; error: string | null; heldAt: string;
  /** The request's laboratory code, or null when it has none. Absent on a CE that does not keep it. */
  laboratory?: string | null;
}
/** What CE's held list filters by. `laboratory` is a code from the run's `laboratories`. */
/** `finding`: only requests with this finding code (demo.4 item 10). */
export interface HeldQuery { copyId: string; reason?: 'held' | 'error'; label?: string; laboratory?: string; finding?: string; offset: number; limit: number }
/** `findings` and `check` are the plugin's own output, kept as it gave them. The page reads them with care. */
export interface HeldItem extends HeldRow {
  findings: unknown;
  check: unknown;
  /** The values as read of the fields a person may correct (CE design 2026-11-18-held-corrections). */
  fields?: Record<string, string | null> | null;
  /** The corrections made so far. Absent on a CE without corrections. */
  corrections?: HeldCorrection[];
  /** The fields CE lets a person correct for this plugin. Absent or empty: none. */
  correctable?: string[];
}
export interface HeldCorrection { field: string; value: string | null; original: string | null; reason: string; correctedBy: string; correctedAt: string }
/** The batch read by key (design 11.2). With `after` present, rows come in key order with keys
 *  greater than it, and the answer has `next`: the last key of the page, or null on the last
 *  page. `offset` is sent as 0 beside it, since CE's schema has required it. */
export type HeldItemsQuery = HeldQuery & { after?: string | null };
export interface HeldItemsPage { items: HeldItem[]; total: number; next?: string | null }
/** A start. `fromStart` asks CE to begin at the first request on a stopped or failed run, which
 *  CE otherwise carries on from its last page (design 11.1). */
export interface CheckStartInput { copyId: string; referenceCopyId: string | null; options: Record<string, string>; fromStart?: boolean }

interface CheckOps {
  start(input: CheckStartInput & { pageSize?: number }): Promise<CheckRun>;
  list(): Promise<CheckRun[]>;
  status(runId: string): Promise<CheckRun | null>;
  stop(runId: string): Promise<CheckRun>;
  held(input: HeldQuery): Promise<{ rows: HeldRow[]; total: number }>;
  heldItem(input: { copyId: string; key: string }): Promise<HeldItem | null>;
  /** The same rows as `held`, each with its findings and check. `limit` is 1 to 200. With
   *  `after`, read by key. Present on a CE that has it; absent on an older one. */
  heldItems?(input: HeldItemsQuery): Promise<HeldItemsPage>;
  /** Held corrections. Present on a CE that has them. */
  correct?(input: { copyId: string; key: string; values: Record<string, string | null>; reason: string }): Promise<{ corrections: HeldCorrection[] }>;
  recheck?(input: { copyId: string; key: string }): Promise<CheckRun>;
  access?(): Promise<{ full: boolean; correct: boolean }>;
  /** The finding codes of the held list with counts (demo.4 item 10). Present on a CE that has it. */
  heldCodes?(input: { copyId: string; reason?: 'held' | 'error'; label?: string; laboratory?: string }): Promise<Array<{ code: string; count: number }>>;
  /** The values a person may pick per correctable field (demo.4 item 11). Present on a CE that has it. */
  choices?(input: { copyId: string }): Promise<Record<string, FieldChoice[]>>;
}

/** One value a person may pick for a field: the code saved, and the name shown. */
export interface FieldChoice { code: string; description: string }

/** The check operations. A CE without them gives a plain error, which the tab shows. */
const checks = (): CheckOps => {
  const ops = (imports() as unknown as { check?: CheckOps }).check;
  // A bare code: the page shows it in its own language (`errorText` in names.ts).
  if (!ops) throw new Error('NO_CHECK_OPS');
  return ops;
};

export const checkApi = {
  start: (input: CheckStartInput) => checks().start(input),
  list: () => checks().list(),
  status: (runId: string) => checks().status(runId),
  stop: (runId: string) => checks().stop(runId),
  held: (input: HeldQuery) => checks().held(input),
  heldItem: (input: { copyId: string; key: string }) => checks().heldItem(input),
  /** Whether this CE has the batch read of held requests with their findings. */
  hasHeldItems: (): boolean => {
    try { return typeof checks().heldItems === 'function'; } catch { return false; }
  },
  heldItems: (input: HeldItemsQuery) => {
    const ops = checks();
    if (!ops.heldItems) throw new Error('NO_HELD_ITEMS');
    return ops.heldItems(input);
  },
  /** Whether this CE can correct a held request and check it again. */
  canCorrect: (): boolean => {
    try { const ops = checks(); return typeof ops.correct === 'function' && typeof ops.recheck === 'function'; } catch { return false; }
  },
  correct: (input: { copyId: string; key: string; values: Record<string, string | null>; reason: string }) => checks().correct!(input),
  recheck: (input: { copyId: string; key: string }) => checks().recheck!(input),
  /** The finding codes with counts, or null on a CE without the call: then no Finding filter is drawn. */
  heldCodes: async (input: { copyId: string; reason?: 'held' | 'error'; label?: string; laboratory?: string }): Promise<Array<{ code: string; count: number }> | null> => {
    const ops = checks();
    return typeof ops.heldCodes === 'function' ? ops.heldCodes(input) : null;
  },
  /** The lists of values per field. A CE without the call gives none, and the form keeps text boxes. */
  choices: async (copyId: string): Promise<Record<string, FieldChoice[]>> => {
    const ops = checks();
    return typeof ops.choices === 'function' ? ops.choices({ copyId }) : {};
  },
  /** What this person may do. A CE without the call: everything, as before. */
  access: async (): Promise<{ full: boolean; correct: boolean }> => {
    try {
      const ops = checks();
      return typeof ops.access === 'function' ? await ops.access() : { full: true, correct: false };
    } catch {
      return { full: true, correct: false };
    }
  },
};

/** A run in one of these is still changing, so the page reads it again. */
export const isCheckLive = (s: string): boolean => s === 'queued' || s === 'running' || s === 'waiting' || s === 'stopping';
/** The server accepts Stop in these, as it does for a copy. */
export const canStopCheck = (s: string): boolean => s === 'queued' || s === 'running' || s === 'waiting';
/** A start on a run in one of these carries on from its last page, unless asked to begin at the
 *  first request (design 11.1). */
export const canContinueCheck = (s: string): boolean => s === 'stopped' || s === 'failed';
/** A start on a run in one of these begins at the first request. */
export const canRestartCheck = (s: string): boolean => s === 'stopped' || s === 'completed' || s === 'failed';
/** A copy made with role reference holds the reference rows. Any other copy is a source copy. */
export const isReferenceCopy = (c: CopyRun): boolean => c.options.role === 'reference';

// Saving a file. The page runs in a sandboxed frame and cannot download by itself, so CE hands
// the text to the browser. CE's page SDK on main does not type this yet, so its shape is pinned here.
export type FileMime = 'text/csv' | 'application/json' | 'text/plain';
export interface FilesOps {
  /** Hands the host a text file to save. Present on a CE that has it; absent on an older one. */
  download(input: { filename: string; mime: FileMime; text: string }): Promise<void>;
}

/** The host's file operation, or null on a CE without it. Where it is null, no export is offered. */
export function filesApi(): FilesOps | null {
  try {
    const files = (getOpenldr() as unknown as { files?: FilesOps }).files;
    return files && typeof files.download === 'function' ? files : null;
  } catch {
    return null;
  }
}
