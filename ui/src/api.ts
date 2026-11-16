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

// A copy of the source's rows to CE's own disk. The SDK types these calls, so no shape is pinned.
export type CopyRun = PluginCopyRun;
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
export interface CheckRun {
  id: string; copyId: string; referenceCopyId: string | null; status: CheckStatus;
  options: Record<string, string>; pageSize: number;
  counts: { read: number; saved: number; held: number; failed: number; resources: number; labels: Record<string, number> };
  waiting: { since: string; attempt: number; error: string } | null;
  startedAt: string; updatedAt: string; finishedAt: string | null; lastError: string | null;
}
export interface HeldRow { copyId: string; key: string; runId: string; reason: 'held' | 'error'; label: string | null; error: string | null; heldAt: string }
/** `findings` and `check` are the plugin's own output, kept as it gave them. The page reads them with care. */
export interface HeldItem extends HeldRow { findings: unknown; check: unknown }

interface CheckOps {
  start(input: { copyId: string; referenceCopyId: string | null; options: Record<string, string>; pageSize?: number }): Promise<CheckRun>;
  list(): Promise<CheckRun[]>;
  status(runId: string): Promise<CheckRun | null>;
  stop(runId: string): Promise<CheckRun>;
  held(input: { copyId: string; reason?: string; label?: string; offset: number; limit: number }): Promise<{ rows: HeldRow[]; total: number }>;
  heldItem(input: { copyId: string; key: string }): Promise<HeldItem | null>;
}

/** The check operations. A CE without them gives a plain error, which the tab shows. */
const checks = (): CheckOps => {
  const ops = (imports() as unknown as { check?: CheckOps }).check;
  // A bare code: the page shows it in its own language (`errorText` in names.ts).
  if (!ops) throw new Error('NO_CHECK_OPS');
  return ops;
};

export const checkApi = {
  start: (input: { copyId: string; referenceCopyId: string | null; options: Record<string, string> }) => checks().start(input),
  list: () => checks().list(),
  status: (runId: string) => checks().status(runId),
  stop: (runId: string) => checks().stop(runId),
  held: (input: { copyId: string; reason?: string; label?: string; offset: number; limit: number }) => checks().held(input),
  heldItem: (input: { copyId: string; key: string }) => checks().heldItem(input),
};

/** A run in one of these is still changing, so the page reads it again. */
export const isCheckLive = (s: string): boolean => s === 'queued' || s === 'running' || s === 'waiting' || s === 'stopping';
/** The server accepts Stop in these, as it does for a copy. */
export const canStopCheck = (s: string): boolean => s === 'queued' || s === 'running' || s === 'waiting';
/** A start on a run in one of these begins again at the first key. */
export const canRestartCheck = (s: string): boolean => s === 'stopped' || s === 'completed' || s === 'failed';
/** A copy made with role reference holds the reference rows. Any other copy is a source copy. */
export const isReferenceCopy = (c: CopyRun): boolean => c.options.role === 'reference';
