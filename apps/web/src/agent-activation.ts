import { errorName, workspacePath, type WorkspacePath } from '@markroot/core';
import { AGENT_DIRECTORY, AGENT_REQUESTS } from './agent-channel.js';

/** Optional handshake file an agent writes when the folder's agent channel is not active yet. */
export const AGENT_CONNECT_PATH = workspacePath(`${AGENT_DIRECTORY}/connect.json`);
/** Ignore stale knock or request files older than this, so abandoned files never nag on later opens. */
export const AGENT_ACTIVATION_MAX_AGE_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;
const REAL_EPOCH_MS = 1_000_000_000_000;
const REQUEST_FILE = /^([A-Za-z0-9_-]{1,64})\.json$/;

/** Read-only workspace subset: Markroot never writes to a folder before the person activates the channel. */
export interface AgentActivationWorkspace {
  listFiles(path?: WorkspacePath): Promise<readonly { readonly path: WorkspacePath; readonly kind: string }[]>;
  stat(path: WorkspacePath): Promise<{
    readonly kind: string;
    readonly modifiedAt?: number;
    readonly version?: string;
  }>;
  readBytes(path: WorkspacePath): Promise<Uint8Array>;
}

export interface IncomingAgentRequest {
  /** Stable identifier for deduplicating and remembering dismissals while the channel stays off. */
  readonly key: string;
  readonly source: 'connect' | 'request';
  readonly tool?: string;
  readonly path?: string;
  readonly branch?: string;
  readonly message?: string;
}

/**
 * Checks `.markroot/agent/connect.json` and `.markroot/agent/requests/` for a recent agent request while the folder's
 * agent channel is off. Never creates or modifies files.
 */
export async function detectIncomingAgentRequest(
  workspace: AgentActivationWorkspace,
  now: () => number = Date.now,
): Promise<IncomingAgentRequest | undefined> {
  const connect = await readConnectRequest(workspace, now);
  if (connect) return connect;
  return readPendingToolRequest(workspace, now);
}

export function describeIncomingAgentRequest(request: IncomingAgentRequest): string | undefined {
  if (request.message) return request.message;
  if (request.tool === 'review') {
    const branch = request.branch ? ` from branch "${request.branch}"` : '';
    const path = request.path ? ` in ${request.path}` : '';
    return `Review proposed changes${branch}${path}.`;
  }
  if (request.tool) {
    const path = request.path ? ` on ${request.path}` : '';
    return `Run "${request.tool}"${path}.`;
  }
  return undefined;
}

async function readConnectRequest(
  workspace: AgentActivationWorkspace,
  now: () => number,
): Promise<IncomingAgentRequest | undefined> {
  const stat = await statIfPresent(workspace, AGENT_CONNECT_PATH);
  if (!stat || stat.kind !== 'file') return undefined;
  const parsed = await readJsonIfPresent(workspace, AGENT_CONNECT_PATH);
  if (!isRecord(parsed)) return undefined;
  if (!isFresh(parsed.requestedAt, stat.modifiedAt, now())) return undefined;
  const id = trimmedString(parsed.id, 128);
  const requestedAt = trimmedString(parsed.requestedAt, 64);
  const tool = trimmedString(parsed.tool, 64);
  const path = trimmedString(parsed.path, 200);
  const branch = trimmedString(parsed.branch, 120);
  const message = trimmedString(parsed.message, 300);
  return {
    key: `connect:${id ?? stat.version ?? requestedAt ?? 'file'}`,
    source: 'connect',
    ...(tool ? { tool } : {}),
    ...(path ? { path } : {}),
    ...(branch ? { branch } : {}),
    ...(message ? { message } : {}),
  };
}

async function readPendingToolRequest(
  workspace: AgentActivationWorkspace,
  now: () => number,
): Promise<IncomingAgentRequest | undefined> {
  let entries: readonly { readonly path: WorkspacePath; readonly kind: string }[];
  try {
    entries = await workspace.listFiles(AGENT_REQUESTS);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  let newest: { readonly modifiedAt: number; readonly request: IncomingAgentRequest } | undefined;
  const currentTime = now();
  for (const entry of entries) {
    if (entry.kind !== 'file') continue;
    const name = entry.path.slice(entry.path.lastIndexOf('/') + 1);
    const id = REQUEST_FILE.exec(name)?.[1];
    if (!id) continue;
    const stat = await statIfPresent(workspace, entry.path);
    if (!stat || stat.kind !== 'file') continue;
    if (!isFresh(undefined, stat.modifiedAt, currentTime)) continue;
    const parsed = await readJsonIfPresent(workspace, entry.path);
    if (!isRecord(parsed)) continue;
    const tool = trimmedString(parsed.tool, 64);
    const args = isRecord(parsed.args) ? parsed.args : undefined;
    const path = trimmedString(args?.path, 200);
    const branch = trimmedString(args?.branch, 120);
    const message = tool === 'notify' ? trimmedString(args?.message, 300) : undefined;
    const modifiedAt = stat.modifiedAt ?? 0;
    if (!newest || modifiedAt >= newest.modifiedAt) {
      newest = {
        modifiedAt,
        request: {
          key: `request:${id}:${stat.version ?? ''}`,
          source: 'request',
          ...(tool ? { tool } : {}),
          ...(path ? { path } : {}),
          ...(branch ? { branch } : {}),
          ...(message ? { message } : {}),
        },
      };
    }
  }
  return newest?.request;
}

function isFresh(requestedAt: unknown, modifiedAt: number | undefined, now: number): boolean {
  if (typeof requestedAt === 'string') {
    const parsed = Date.parse(requestedAt);
    if (Number.isFinite(parsed)) {
      const age = now - parsed;
      return age <= AGENT_ACTIVATION_MAX_AGE_MS && age >= -MAX_FUTURE_SKEW_MS;
    }
  }
  // Real browser File.lastModified values are Unix epoch ms; test MemoryWorkspace uses small logical counters.
  if (modifiedAt !== undefined && modifiedAt >= REAL_EPOCH_MS) {
    const age = now - modifiedAt;
    return age <= AGENT_ACTIVATION_MAX_AGE_MS && age >= -MAX_FUTURE_SKEW_MS;
  }
  return true;
}

async function statIfPresent(workspace: AgentActivationWorkspace, path: WorkspacePath) {
  try {
    return await workspace.stat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function readJsonIfPresent(workspace: AgentActivationWorkspace, path: WorkspacePath): Promise<unknown> {
  try {
    const bytes = await workspace.readBytes(path);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

function trimmedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength - 1)}…` : trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMissing(error: unknown): boolean {
  return errorName(error) === 'MarkrootError' && (error as { code?: string }).code === 'NOT_FOUND';
}
