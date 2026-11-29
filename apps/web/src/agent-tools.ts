import { workspacePath, type SourceRange, type WorkspacePath } from '@markroot/core';
import type { DocumentSnapshot } from '@markroot/document';
import type { ExportFormat } from '@markroot/export';
import {
  AgentToolError,
  MAX_SELECTION_TEXT,
  lineAndColumn,
  type AgentArgs,
  type AgentHandlers,
  type AgentTabState,
  type AgentToolHandler,
} from './agent-channel.js';
import { createAgentCommentTools, type AgentCommentDependencies } from './agent-tools-comments.js';
import { createAgentReviewTools } from './agent-tools-review.js';
import type { ExportOutcome } from './hooks/useExport.js';
import { createAgentCheckTools } from './agent-tools-check.js';
import type { AgentInbox } from './agent-inbox.js';
import { createAgentInboxTools } from './agent-tools-inbox.js';

const EXPORT_FORMATS: readonly ExportFormat[] = ['pdf', 'html', 'docx'];
const DOCUMENT = /\.(?:md|qmd)$/i;
const MAX_NOTICE = 500;
const MAX_QUERY = 200;

interface StateInput {
  readonly project: string;
  readonly snapshot: DocumentSnapshot | undefined;
  readonly selection: SourceRange;
  readonly visible: boolean;
  readonly version: string | undefined;
  readonly externalChange: 'conflict' | null;
  /** Diagnostics from a render of the open source. */
  readonly diagnostics: AgentTabState['diagnostics'] | undefined;
  readonly openComments: number;
  readonly review: AgentTabState['review'];
  readonly lastReview: AgentTabState['lastReview'];
}

/** The tab state published in `state.json`. */
export function agentTabState({
  project,
  snapshot,
  selection,
  visible,
  version,
  externalChange,
  diagnostics,
  openComments,
  review,
  lastReview,
}: StateInput): AgentTabState {
  let document: AgentTabState['document'] = null;
  if (snapshot) {
    document = {
      path: snapshot.path,
      dirty: snapshot.dirty,
      version: version ?? null,
      externalChange,
      rendered: diagnostics !== undefined,
      comments: { open: openComments },
      selection: agentSelection(snapshot.source, selection),
    };
  }
  return {
    project,
    visible,
    document,
    diagnostics: diagnostics ?? { unresolvedCitations: [], warnings: [] },
    review,
    lastReview,
  };
}

export function agentSelection(
  source: string,
  range: SourceRange,
): NonNullable<AgentTabState['document']>['selection'] {
  const from = Math.max(0, Math.min(range.from, range.to, source.length));
  const to = Math.min(Math.max(range.from, range.to, from), source.length);
  return {
    from,
    to,
    ...lineAndColumn(source, from),
    text: source.slice(from, Math.min(to, from + MAX_SELECTION_TEXT)),
  };
}

export interface AgentToolDependencies {
  readonly snapshot: () => DocumentSnapshot | undefined;
  readonly documentPaths: () => readonly WorkspacePath[];
  readonly openFile: (path: WorkspacePath) => Promise<DocumentSnapshot | undefined>;
  readonly goToLine: (line: number) => void;
  readonly selectRange: (range: SourceRange) => void;
  readonly save: () => Promise<unknown>;
  readonly exportDocument: (format: ExportFormat, path: WorkspacePath) => Promise<ExportOutcome>;
  readonly exportBusy: () => boolean;
  readonly notify: (message: string) => void;
  /** Opens Markroot search on a literal phrase and returns the number of source matches. */
  readonly search: (query: string) => number;
  readonly checkDisk: () => Promise<string | undefined>;
  readonly checkState: () =>
    { readonly state: AgentTabState; readonly conflictVersion: string | undefined } | undefined;
  readonly comments: AgentCommentDependencies;
  readonly startReview: (branch: string, path: WorkspacePath) => Promise<NonNullable<AgentTabState['review']>>;
  readonly inbox?: () => AgentInbox | undefined;
}

/**
 * One tool an agent can call. The same definition serves the file channel (`.markroot/agent/requests/`) and WebMCP
 * (`document.modelContext`), so both kinds of agent see the same tools.
 */
export interface AgentTool {
  /** Request `tool` name in the file channel and WebMCP tool name. */
  readonly name: string;
  readonly title: string;
  readonly description: string;
  /** JSON Schema of `args`. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** Changes neither files nor what the person sees. */
  readonly readOnly?: boolean;
  /** Only available in WebMCP while this tab serves the folder's agent channel. */
  readonly requiresAgentChannel?: boolean;
  /** Status-line text shown when an agent calls the tool, so the person sees what it asked for. */
  readonly notice?: (args: AgentArgs) => string | undefined;
  /** Show the notice only once the tool succeeds, in both transports. */
  readonly noticeOnSuccess?: boolean;
  readonly run: AgentToolHandler;
}

const PATH_ARG = {
  type: 'string',
  description: 'Folder-relative path of a .md or .qmd document, such as "paper.qmd".',
};
const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false } as const;

/** Tools an agent can ask the open tab for, besides the built-in `state`. */
export function createAgentTools(deps: AgentToolDependencies): readonly AgentTool[] {
  const tools: AgentTool[] = [
    {
      name: 'open',
      title: 'Open a document',
      description:
        'Shows a document and optionally moves the cursor to a line or selects literal text. Refused while another document has unsaved edits.',
      inputSchema: {
        type: 'object',
        properties: { path: PATH_ARG, line: { type: 'integer', minimum: 1 }, exact: { type: 'string', minLength: 1 } },
        required: ['path'],
        additionalProperties: false,
      },
      notice: (args) => (typeof args.path === 'string' ? `An AI agent opened ${args.path}.` : undefined),
      async run(args) {
        const path = documentPath(args, deps);
        const line = optionalLine(args);
        const exact = args.exact;
        if (exact !== undefined && (typeof exact !== 'string' || !exact.length))
          throw new AgentToolError('invalid-args', '"exact" must be a non-empty string.');
        let current = deps.snapshot();
        if (current?.path !== path) {
          if (current?.dirty)
            throw new AgentToolError(
              'unsaved-changes',
              `${current.path} has unsaved edits. Ask the person to save, or send "save" first.`,
            );
          current = await deps.openFile(path);
          if (current?.path !== path) throw new AgentToolError('failed', `${path} could not be opened.`);
        }
        if (exact !== undefined) {
          const range = literalRange(current.source, exact, line);
          if (!range) throw new AgentToolError('text-not-found', `The requested text was not found in ${path}.`);
          deps.selectRange(range);
        } else if (line !== undefined) deps.goToLine(line);
        return { path, ...(line !== undefined ? { line } : {}) };
      },
    },
    {
      name: 'save',
      title: 'Save the open document',
      description: 'Saves the open document. result.saved is false if there was nothing to save.',
      inputSchema: NO_ARGS,
      notice: () => 'An AI agent asked Markroot to save the open document.',
      async run() {
        const current = deps.snapshot();
        if (!current) throw new AgentToolError('no-document', 'No document is open.');
        if (!current.dirty) return { path: current.path, saved: false };
        await deps.save();
        const after = deps.snapshot();
        if (after?.path === current.path && after.dirty && after.revision === current.revision)
          throw new AgentToolError('not-saved', `${current.path} could not be saved. Markroot shows the reason.`);
        return { path: current.path, saved: true };
      },
    },
    {
      name: 'export',
      title: 'Export a document',
      description:
        "Exports a document with Markroot's Pandoc/Typst engine and writes the file beside it. Unsaved edits are included for the open document.",
      inputSchema: {
        type: 'object',
        properties: { format: { type: 'string', enum: EXPORT_FORMATS }, path: PATH_ARG },
        required: ['format'],
        additionalProperties: false,
      },
      notice: (args) =>
        typeof args.format === 'string' ? `An AI agent asked for a ${args.format.toUpperCase()} export.` : undefined,
      async run(args) {
        const format = args.format;
        if (typeof format !== 'string' || !EXPORT_FORMATS.includes(format as ExportFormat))
          throw new AgentToolError('invalid-args', '"format" must be "pdf", "html" or "docx".');
        const current = deps.snapshot();
        const path = args.path === undefined ? current?.path : documentPath(args, deps);
        if (!path) throw new AgentToolError('no-document', 'No document is open. Supply a "path" to export.');
        if (deps.exportBusy()) throw new AgentToolError('busy', 'Another export is still running.');
        const outcome = await deps.exportDocument(format as ExportFormat, path);
        if (!outcome.ok) throw new AgentToolError(outcome.cancelled ? 'cancelled' : 'export-failed', outcome.message);
        return {
          source: path,
          format,
          output: outcome.path ?? outcome.filename,
          includesUnsavedEdits: current?.path === path && current.dirty,
        };
      },
    },
    {
      name: 'notify',
      title: 'Show a message',
      description: "Shows a short message in Markroot's status line.",
      inputSchema: {
        type: 'object',
        properties: { message: { type: 'string', minLength: 1, maxLength: MAX_NOTICE } },
        required: ['message'],
        additionalProperties: false,
      },
      run(args) {
        const message = typeof args.message === 'string' ? args.message.trim() : '';
        if (!message || message.length > MAX_NOTICE)
          throw new AgentToolError('invalid-args', `"message" must be 1 to ${MAX_NOTICE} characters.`);
        deps.notify(message);
        return { shown: true };
      },
    },
    {
      name: 'search',
      title: 'Search the open document',
      description:
        'Opens Markroot search, highlights a literal phrase in both panes, and returns only the number of source matches.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', minLength: 1, maxLength: MAX_QUERY } },
        required: ['query'],
        additionalProperties: false,
      },
      run(args) {
        const query = args.query;
        if (typeof query !== 'string' || !query.trim() || query.length > MAX_QUERY)
          throw new AgentToolError('invalid-args', `"query" must be 1 to ${MAX_QUERY} characters.`);
        if (!deps.snapshot()) throw new AgentToolError('no-document', 'No document is open.');
        return { matchCount: deps.search(query) };
      },
    },
    ...createAgentCheckTools(deps),
    ...createAgentCommentTools(deps, (args) => documentPath(args, deps)),
    ...createAgentReviewTools(deps, PATH_ARG, (args) => documentPath(args, deps)),
    ...createAgentInboxTools(deps.inbox ?? (() => undefined)),
  ];
  return tools.map((tool) =>
    tool.noticeOnSuccess
      ? {
          ...tool,
          async run(args) {
            const result = await tool.run(args);
            const message = tool.notice?.(args);
            if (message) deps.notify(message);
            return result;
          },
        }
      : tool,
  );
}

/** Index tool handlers by name. */
export function agentHandlers(tools: readonly AgentTool[]): AgentHandlers {
  return Object.fromEntries(tools.map((tool) => [tool.name, tool.run]));
}

export function createAgentHandlers(deps: AgentToolDependencies): AgentHandlers {
  return agentHandlers(createAgentTools(deps));
}

/** Short description of a request for the status line, so the person sees what the agent asked for. */
export function agentRequestNotice(tools: readonly AgentTool[], name: string, args: AgentArgs): string | undefined {
  return tools.find((tool) => tool.name === name && !tool.noticeOnSuccess)?.notice?.(args);
}

export { agentStateTool } from './agent-channel.js';

function documentPath(args: AgentArgs, deps: AgentToolDependencies): WorkspacePath {
  if (typeof args.path !== 'string' || !args.path.trim())
    throw new AgentToolError('invalid-args', '"path" must be a folder-relative path such as "paper.qmd".');
  let path: WorkspacePath;
  try {
    path = workspacePath(args.path);
  } catch {
    throw new AgentToolError('invalid-args', `"${args.path}" is not a folder-relative path.`);
  }
  if (!DOCUMENT.test(path)) throw new AgentToolError('invalid-args', 'Only .md and .qmd documents can be opened.');
  if (!deps.documentPaths().includes(path)) throw new AgentToolError('not-found', `${path} is not in the folder.`);
  return path;
}

function optionalLine(args: AgentArgs): number | undefined {
  if (args.line === undefined) return undefined;
  if (typeof args.line !== 'number' || !Number.isInteger(args.line) || args.line < 1)
    throw new AgentToolError('invalid-args', '"line" must be a positive whole number.');
  return args.line;
}

function literalRange(source: string, exact: string, line = 1): SourceRange | undefined {
  let start = 0;
  for (let current = 1; current < line && start < source.length; current += 1) {
    const newline = source.indexOf('\n', start);
    start = newline === -1 ? source.length : newline + 1;
  }
  const preferred = source.indexOf(exact, start);
  const from = preferred === -1 ? source.indexOf(exact) : preferred;
  return from === -1 ? undefined : { from, to: from + exact.length };
}
