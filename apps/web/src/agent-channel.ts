import { errorName, workspacePath, type WorkspacePath } from '@markroot/core';
import type { AgentTool } from './agent-tools.js';
import { AgentInbox, type AgentInboxItem } from './agent-inbox.js';

/**
 * File channel between AI agents (Codex, Claude Code, …) and the open Markroot tab. Both see the same folder, so the
 * tab publishes `state.json` and answers JSON requests that agents drop into `requests/`. Protocol: agent-guide.md §12.
 */
export const AGENT_PROTOCOL = 1;
export const AGENT_DIRECTORY = '.markroot/agent';
export const AGENT_STATE_PATH = workspacePath(`${AGENT_DIRECTORY}/state.json`);
export const AGENT_TOOLS_PATH = workspacePath(`${AGENT_DIRECTORY}/tools.json`);
export const AGENT_REQUESTS = workspacePath(`${AGENT_DIRECTORY}/requests`);
export const AGENT_RESPONSES = workspacePath(`${AGENT_DIRECTORY}/responses`);
const AGENT_CONNECT = workspacePath(`${AGENT_DIRECTORY}/connect.json`);
/** `state.json` is rewritten at least this often while the tab is connected. */
export const AGENT_HEARTBEAT_MS = 5000;
/** Changed state is written at most this often. */
const MIN_STATE_INTERVAL_MS = 1000;
/** A request that is still not valid JSON after this many checks is answered with an error. */
const MAX_PARSE_ATTEMPTS = 3;
const RESPONSE_LIFETIME_MS = 10 * 60 * 1000;
const RESPONSE_PRUNE_INTERVAL_MS = 30 * 1000;
const REQUEST_COOLDOWN_MS = 3000;
const REQUEST_FILE = /^([A-Za-z0-9_-]{1,64})\.json$/;

/** The workspace calls the channel needs. */
export interface AgentChannelWorkspace {
  listFiles(path?: WorkspacePath): Promise<readonly { readonly path: WorkspacePath; readonly kind: string }[]>;
  readBytes(path: WorkspacePath): Promise<Uint8Array>;
  writeFile(path: WorkspacePath, content: string): Promise<boolean>;
  move?(source: WorkspacePath, destination: WorkspacePath): Promise<void>;
  remove(path: WorkspacePath, options?: Readonly<{ recursive?: boolean }>): Promise<void>;
}

/** What the tab shows right now; published in `state.json` next to the protocol fields. */
export interface AgentTabState {
  readonly project: string;
  readonly visible: boolean;
  readonly document: AgentDocumentState | null;
  readonly diagnostics: AgentDiagnostics;
  readonly review: AgentReviewState | null;
  readonly lastReview: AgentReviewOutcome | null;
}
export interface AgentReviewState {
  readonly id: number;
  readonly branch: string;
  readonly path: string;
  readonly pending: number;
  readonly accepted: number;
  readonly rejected: number;
}
export interface AgentReviewOutcome extends AgentReviewState {
  readonly status: 'applied' | 'cancelled';
}
export interface AgentDocumentState {
  readonly path: string;
  readonly dirty: boolean;
  readonly version: string | null;
  readonly externalChange: 'conflict' | null;
  readonly rendered: boolean;
  readonly comments: { readonly open: number };
  readonly selection: {
    readonly from: number;
    readonly to: number;
    readonly line: number;
    readonly column: number;
    /** Selected source text, cut to {@link MAX_SELECTION_TEXT} characters. */
    readonly text: string;
  };
}
export interface AgentDiagnostics {
  readonly unresolvedCitations: readonly string[];
  readonly warnings: readonly string[];
}
export const MAX_SELECTION_TEXT = 2000;

/** Thrown by tool handlers for an expected refusal; `code` is returned to the agent. */
export class AgentToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AgentToolError';
  }
}

/** Each transport keeps a limiter for its own session. Check before showing a request notice. */
export function agentRateLimit(now: () => number = Date.now): (tool: string) => void {
  const nextAllowed = new Map<string, number>();
  return (tool) => {
    if (tool !== 'open' && tool !== 'notify') return;
    const time = now();
    const remaining = (nextAllowed.get(tool) ?? time) - time;
    if (remaining > 0)
      throw new AgentToolError('rate-limited', `"${tool}" can run once every 3 seconds. Retry in ${remaining} ms.`);
    nextAllowed.set(tool, time + REQUEST_COOLDOWN_MS);
  };
}

export type AgentArgs = Readonly<Record<string, unknown>>;
export type AgentToolHandler = (args: AgentArgs) => unknown;
export type AgentHandlers = Readonly<Record<string, AgentToolHandler>>;

/** Shared definition for WebMCP and the file channel's built-in tool. */
export function agentStateTool(state: () => AgentTabState): AgentTool {
  return {
    name: 'state',
    title: 'What the person has open',
    description:
      'Returns the open document, selection, unsaved-edit flag, open comment count, citation and preview diagnostics, and branch review progress and outcome.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    readOnly: true,
    run: () => state(),
  };
}

export interface AgentResponse {
  readonly protocol: number;
  readonly id: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly code: string; readonly message: string };
  readonly finishedAt: string;
}

interface ChannelOptions {
  readonly workspace: AgentChannelWorkspace;
  readonly inbox?: AgentInbox | undefined;
  /** Fresh definitions on every call, so tools always see the current document. */
  readonly tools: () => readonly AgentTool[];
  readonly state: () => AgentTabState;
  /** Called before a request runs (to tell the person what the agent asked for). */
  readonly onRequest?: (tool: string, args: AgentArgs) => void;
  readonly onInboxChange?: (items: readonly AgentInboxItem[], pickedUp: boolean) => void;
  /** Absolute URL of agent-guide.md, quoted in the folder's README. */
  readonly guideUrl?: string;
  readonly session?: string;
  readonly now?: () => number;
}

export class AgentChannel {
  /** Requests must quote this; requests left over from an earlier session are refused. */
  readonly session: string;
  readonly inbox: AgentInbox;
  private readonly now: () => number;
  private readonly limit: (tool: string) => void;
  private readonly attempts = new Map<string, number>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly runningTools = new Map<string, string>();
  private lastState = '';
  private lastTools = '';
  private lastWrite = Number.NEGATIVE_INFINITY;
  private lastPrune = Number.NEGATIVE_INFINITY;
  private closed = false;
  private readonly stateTool: AgentTool;
  private inboxItems: readonly AgentInboxItem[] = [];

  constructor(private readonly options: ChannelOptions) {
    this.session = options.session ?? crypto.randomUUID();
    this.now = options.now ?? Date.now;
    this.limit = agentRateLimit(this.now);
    this.stateTool = agentStateTool(options.state);
    this.inbox = options.inbox ?? new AgentInbox(options.workspace, this.now);
  }

  get pendingInbox(): readonly AgentInboxItem[] {
    return this.inboxItems;
  }

  /** Prepares the folder: keeps it out of Git, explains itself, and drops responses from earlier sessions. */
  async start(): Promise<void> {
    const { workspace } = this.options;
    const { default: agentHelper } = await import('../public/markroot-agent.mjs?raw');
    await workspace.writeFile(workspacePath(`${AGENT_DIRECTORY}/.gitignore`), '*\n');
    await workspace.writeFile(workspacePath(`${AGENT_DIRECTORY}/README.md`), readme(this.options.guideUrl));
    await workspace.writeFile(workspacePath(`${AGENT_DIRECTORY}/markroot-agent.mjs`), agentHelper);
    await workspace.remove(AGENT_CONNECT).catch(ignoreMissing);
    await workspace.remove(AGENT_RESPONSES, { recursive: true }).catch(ignoreMissing);
    this.inboxItems = (await this.inbox.poll()).items;
    await this.publish(true);
  }

  /** Publishes changed tool metadata and writes `state.json` when its state or heartbeat is due. */
  async publish(force = false): Promise<boolean> {
    if (this.closed) return false;
    const definitions = this.tools();
    const tools = definitions.map(({ name, title, description, inputSchema, readOnly = false }) => ({
      name,
      title,
      description,
      inputSchema,
      readOnly,
    }));
    const manifest = `${JSON.stringify({ protocol: AGENT_PROTOCOL, tools }, null, 2)}\n`;
    if (manifest !== this.lastTools) {
      await this.options.workspace.writeFile(AGENT_TOOLS_PATH, manifest);
      this.lastTools = manifest;
      if (this.closed) return false;
    }
    const body = this.stateBody(definitions);
    const signature = JSON.stringify(body);
    const elapsed = this.now() - this.lastWrite;
    const due =
      force || elapsed >= AGENT_HEARTBEAT_MS || (signature !== this.lastState && elapsed >= MIN_STATE_INTERVAL_MS);
    if (!due) return false;
    this.lastState = signature;
    this.lastWrite = this.now();
    const state = { ...body, heartbeat: new Date(this.lastWrite).toISOString() };
    await this.options.workspace.writeFile(AGENT_STATE_PATH, `${JSON.stringify(state, null, 2)}\n`);
    return true;
  }

  /** Starts every new request; long ones (exports) keep running while later checks continue. */
  async poll(): Promise<void> {
    if (this.closed) return;
    await this.pruneResponses();
    if (this.closed) return;
    const { items, pickedUp } = await this.inbox.poll();
    if (this.closed) return;
    const changed = items.length !== this.inboxItems.length || items.some((item, i) => item !== this.inboxItems[i]);
    this.inboxItems = items;
    if (changed || pickedUp) this.options.onInboxChange?.(items, pickedUp);
    const { workspace } = this.options;
    let entries: readonly { readonly path: WorkspacePath; readonly kind: string }[];
    try {
      entries = await workspace.listFiles(AGENT_REQUESTS);
    } catch (error) {
      ignoreMissing(error);
      return;
    }
    for (const entry of entries) {
      const name = entry.path.slice(entry.path.lastIndexOf('/') + 1);
      const id = REQUEST_FILE.exec(name)?.[1];
      if (entry.kind !== 'file' || !id || this.running.has(id)) continue;
      const request = await this.read(entry.path, id);
      if (!request || this.closed) continue;
      // Claim it first, so a reload or a second check never runs it twice.
      await workspace.remove(entry.path).catch(ignoreMissing);
      this.attempts.delete(id);
      const task = this.run(id, request).finally(() => {
        this.running.delete(id);
        this.runningTools.delete(id);
      });
      this.running.set(id, task);
    }
  }

  private async pruneResponses(): Promise<void> {
    const now = this.now();
    if (now - this.lastPrune < RESPONSE_PRUNE_INTERVAL_MS) return;
    this.lastPrune = now;
    const { workspace } = this.options;
    const entries = await workspace.listFiles(AGENT_RESPONSES).catch(() => []);
    for (const entry of entries) {
      if (this.closed) return;
      const id = REQUEST_FILE.exec(entry.path.slice(AGENT_RESPONSES.length + 1))?.[1];
      if (entry.kind !== 'file' || !id || this.running.has(id)) continue;
      try {
        const response: unknown = JSON.parse(new TextDecoder().decode(await workspace.readBytes(entry.path)));
        if (
          !this.closed &&
          isRecord(response) &&
          typeof response.finishedAt === 'string' &&
          Date.parse(response.finishedAt) < now - RESPONSE_LIFETIME_MS
        )
          await workspace.remove(entry.path);
      } catch {
        // A response can disappear when the agent reads it or be temporarily unavailable.
      }
    }
  }

  /** Resolves when every started request has answered (for tests and orderly shutdown). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all(this.running.values());
  }

  /** Stops answering and removes `state.json`, so agents see that the tab is gone. */
  async close(): Promise<void> {
    this.closed = true;
    await this.options.workspace.remove(AGENT_STATE_PATH).catch(() => undefined);
  }

  private tools(): readonly AgentTool[] {
    return [this.stateTool, ...this.options.tools()];
  }

  private stateBody(definitions = this.tools()) {
    return {
      protocol: AGENT_PROTOCOL,
      app: 'Markroot',
      session: this.session,
      heartbeatEveryMs: AGENT_HEARTBEAT_MS,
      tools: definitions.map(({ name }) => name),
      running: [...this.runningTools].map(([id, tool]) => ({ id, tool })),
      inbox: this.inboxItems.length,
      ...this.options.state(),
    };
  }

  /** Parses a request file; partial writes are retried, other problems are answered with an error. */
  private async read(path: WorkspacePath, id: string): Promise<ParsedRequest | undefined> {
    let text: string;
    try {
      text = new TextDecoder().decode(await this.options.workspace.readBytes(path));
    } catch {
      return undefined;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      const attempts = (this.attempts.get(id) ?? 0) + 1;
      this.attempts.set(id, attempts);
      if (attempts < MAX_PARSE_ATTEMPTS) return undefined;
      return { error: new AgentToolError('invalid-json', 'The request is not valid JSON.') };
    }
    return parseRequest(value, id, this.session);
  }

  private async run(id: string, request: ParsedRequest): Promise<void> {
    let response: Omit<AgentResponse, 'finishedAt'>;
    if ('error' in request) response = failure(id, request.error);
    else {
      const { tool, args } = request;
      this.runningTools.set(id, tool);
      try {
        let result: unknown;
        if (tool === 'state') result = { ...this.stateBody(), heartbeat: new Date(this.now()).toISOString() };
        else {
          const definition = this.options.tools().find(({ name }) => name === tool);
          if (!definition) throw new AgentToolError('unknown-tool', `Unknown tool "${tool}".`);
          this.limit(tool);
          this.options.onRequest?.(tool, args);
          result = await definition.run(args);
        }
        response = { protocol: AGENT_PROTOCOL, id, ok: true, result: result ?? null };
      } catch (error) {
        response = failure(id, error);
      }
    }
    if (this.closed) return;
    const finished: AgentResponse = { ...response, finishedAt: new Date(this.now()).toISOString() };
    await this.options.workspace
      .writeFile(workspacePath(`${AGENT_RESPONSES}/${id}.json`), `${JSON.stringify(finished, null, 2)}\n`)
      .catch(() => undefined);
  }
}

type ParsedRequest = { readonly tool: string; readonly args: AgentArgs } | { readonly error: AgentToolError };

/** Validates one request object against the file's id and the current session. */
export function parseRequest(value: unknown, id: string, session: string): ParsedRequest {
  if (!isRecord(value)) return { error: new AgentToolError('invalid-request', 'The request must be a JSON object.') };
  if (value.id !== undefined && value.id !== id)
    return { error: new AgentToolError('invalid-request', `"id" must match the file name (${id}).`) };
  if (value.session !== session)
    return {
      error: new AgentToolError(
        'stale-session',
        'The request does not quote the current session. Read "session" from state.json and send it again.',
      ),
    };
  if (typeof value.tool !== 'string' || !value.tool)
    return { error: new AgentToolError('invalid-request', '"tool" must be a non-empty string.') };
  if (value.args !== undefined && !isRecord(value.args))
    return { error: new AgentToolError('invalid-request', '"args" must be an object.') };
  return { tool: value.tool, args: value.args ?? {} };
}

function failure(id: string, error: unknown): Omit<AgentResponse, 'finishedAt'> {
  const code = error instanceof AgentToolError ? error.code : 'failed';
  const message = error instanceof Error ? error.message : String(error);
  return { protocol: AGENT_PROTOCOL, id, ok: false, error: { code, message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ignoreMissing(error: unknown): void {
  if (errorName(error) === 'MarkrootError' && (error as { code?: string }).code === 'NOT_FOUND') return;
  throw error;
}

/** 1-based line and column of an offset, for `state.json`. */
export function lineAndColumn(source: string, offset: number): { line: number; column: number } {
  const before = source.slice(0, Math.max(0, Math.min(offset, source.length)));
  const lineStart = before.lastIndexOf('\n') + 1;
  let line = 1;
  for (let index = before.indexOf('\n'); index >= 0; index = before.indexOf('\n', index + 1)) line += 1;
  return { line, column: before.length - lineStart + 1 };
}

const readme = (guideUrl = 'agent-guide.md') => `# Markroot agent channel

Markroot writes this folder while "Let AI agents talk to this tab" is on for this folder in its settings. The folder is
ignored by Git; never commit it and never edit state.json or responses/ yourself.

## Quick commands (run from the project root, Node.js 18+)

- Inspect open document, selection, dirty state, diagnostics and review status:
  \`node .markroot/agent/markroot-agent.mjs state\`
- List published tool schemas:
  \`node .markroot/agent/markroot-agent.mjs tools\`
- Read and acknowledge requests sent from Markroot (Ask AI agent / Send to AI agent):
  \`node .markroot/agent/markroot-agent.mjs inbox\`
  \`node .markroot/agent/markroot-agent.mjs inbox --wait --timeout 30\`
  \`node .markroot/agent/markroot-agent.mjs inbox done <id>\`
- Call tools (check, open, save, search, notify, export, threads, comment, reply, review):
  \`node .markroot/agent/markroot-agent.mjs call threads '{"status":"open"}'\`
  \`node .markroot/agent/markroot-agent.mjs call comment '{"exact":"…","body":"…"}'\`
  \`node .markroot/agent/markroot-agent.mjs call reply '{"threadId":"…","body":"…"}'\`
  \`node .markroot/agent/markroot-agent.mjs call check\`
- Run as an MCP stdio server:
  \`node .markroot/agent/markroot-agent.mjs mcp\`

If state.json is missing or its heartbeat is older than 30 seconds, no tab is listening. Run \`connect --message "…"\` or
pass \`--wait\` to \`call\` to ask an open tab to activate the channel.

Review comments live in \`.markroot/comments/<thread-id>/\` as immutable Git-tracked YAML files. Prefer the live
\`threads\`, \`comment\` and \`reply\` tools while the tab is listening.

Full skill (when added via Settings): \`.agents/skills/markroot/SKILL.md\`
Protocol: section 12 of ${guideUrl}
`;
