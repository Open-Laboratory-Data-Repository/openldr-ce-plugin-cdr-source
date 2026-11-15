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
