import type { ParsedComments } from '@markroot/comments';
import type { AuthorIdentity, SourceRange, WorkspacePath } from '@markroot/core';
import { AgentToolError, lineAndColumn, type AgentArgs } from './agent-channel.js';
import type { AgentTool, AgentToolDependencies } from './agent-tools.js';

const MAX_CONTEXT = 32;
const MAX_TEXT = 10_000;
const MAX_AUTHOR = 100;
const MAX_THREADS = 25;
const MAX_MESSAGES = 10;
const MAX_PREVIEW = 1_000;
const THREAD_ID = /^[a-zA-Z0-9_-]+$/;
const STATUSES = ['open', 'resolved', 'all'] as const;

const PATH = { type: 'string', description: 'Workspace-relative .md or .qmd path. Defaults to the open document.' };
const TEXT = { type: 'string', minLength: 1, maxLength: MAX_TEXT };
const CONTEXT = { type: 'string', maxLength: MAX_CONTEXT };
const AUTHOR = { type: 'string', minLength: 1, maxLength: MAX_AUTHOR, default: 'AI agent' };

export interface AgentCommentDependencies {
  createAgentComment(
    path: WorkspacePath,
    selectRange: (source: string) => SourceRange,
    body: string,
    author: AuthorIdentity,
  ): Promise<{ threadId: string; document: WorkspacePath } & SourceRange>;
  replyToAgentThread(
    threadId: string,
    body: string,
    author: AuthorIdentity,
  ): Promise<{ threadId: string; document: WorkspacePath }>;
  listAgentThreads(path: WorkspacePath): Promise<ParsedComments>;
}

export function createAgentCommentTools(
  deps: Pick<AgentToolDependencies, 'snapshot' | 'comments'>,
  documentPath: (args: AgentArgs) => WorkspacePath,
): AgentTool[] {
  const { comments } = deps;
  function target(args: AgentArgs): WorkspacePath {
    if (args.path !== undefined) return documentPath(args);
    const path = deps.snapshot()?.path;
    if (!path) throw new AgentToolError('not-found', 'No document is open. Provide a workspace-relative path.');
    return documentPath({ path });
  }

  return [
    {
      name: 'comment',
      title: 'Add a review comment',
      description: 'Starts a review thread on a literal passage of saved Markdown or Quarto source.',
      inputSchema: {
        type: 'object',
        properties: { path: PATH, exact: TEXT, prefix: CONTEXT, suffix: CONTEXT, body: TEXT, author: AUTHOR },
        required: ['exact', 'body'],
        additionalProperties: false,
      },
      notice: () => 'Added a review comment.',
      noticeOnSuccess: true,
      async run(args) {
        const exact = requiredText(args, 'exact', MAX_TEXT);
        const body = requiredText(args, 'body', MAX_TEXT);
        const prefix = context(args, 'prefix');
        const suffix = context(args, 'suffix');
        const author = agentAuthor(args);
        return comments.createAgentComment(
          target(args),
          (source) => findPassage(source, exact, prefix, suffix),
          body,
          author,
        );
      },
    },
    {
      name: 'reply',
      title: 'Reply to a review thread',
      description: 'Adds a reply to an existing review thread by its ID.',
      inputSchema: {
        type: 'object',
        properties: { threadId: { type: 'string', pattern: THREAD_ID.source }, body: TEXT, author: AUTHOR },
        required: ['threadId', 'body'],
        additionalProperties: false,
      },
      notice: () => 'Replied to a review thread.',
      noticeOnSuccess: true,
      async run(args) {
        const id = args.threadId;
        if (typeof id !== 'string' || !THREAD_ID.test(id))
          throw new AgentToolError('invalid-args', '"threadId" must contain only letters, digits, "-" or "_".');
        return comments.replyToAgentThread(id, requiredText(args, 'body', MAX_TEXT), agentAuthor(args));
      },
    },
    {
      name: 'threads',
      title: 'List review threads',
      description: 'Lists open or resolved review threads, their locations and recent messages for a document.',
      inputSchema: {
        type: 'object',
        properties: { path: PATH, status: { type: 'string', enum: STATUSES, default: 'open' } },
        additionalProperties: false,
      },
      readOnly: true,
      async run(args) {
        const status = args.status === undefined ? 'open' : args.status;
        if (status !== 'open' && status !== 'resolved' && status !== 'all')
          throw new AgentToolError('invalid-args', '"status" must be "open", "resolved" or "all".');
        const document = target(args);
        const { threads, ranges, cleanSource } = await comments.listAgentThreads(document);
        const matching = threads.filter((thread) => status === 'all' || thread.status === status);
        return {
          document,
          total: matching.length,
          threads: matching.slice(0, MAX_THREADS).map((thread) => {
            const range = ranges.get(thread.id);
            return {
              id: thread.id,
              status: thread.status,
              detached: !range,
              exact: thread.selector.exact.slice(0, MAX_PREVIEW),
              ...(thread.selector.from === thread.selector.to ? { point: range?.from ?? null } : {}),
              line: range ? lineAndColumn(cleanSource, range.from).line : null,
              messageCount: thread.messages.length,
              messages: thread.messages.slice(-MAX_MESSAGES).map(({ author, createdAt, editedAt, body }) => ({
                author: author.displayName.slice(0, MAX_AUTHOR),
                createdAt: createdAt.slice(0, MAX_AUTHOR),
                ...(editedAt ? { editedAt: editedAt.slice(0, MAX_AUTHOR) } : {}),
                body: body.slice(0, MAX_PREVIEW),
              })),
            };
          }),
        };
      },
    },
  ];
}

function requiredText(args: AgentArgs, key: string, max: number): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new AgentToolError('invalid-args', `"${key}" must contain non-whitespace text of up to ${max} characters.`);
  return value;
}

function context(args: AgentArgs, key: 'prefix' | 'suffix'): string {
  const value = args[key];
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > MAX_CONTEXT)
    throw new AgentToolError('invalid-args', `"${key}" must be a string of up to ${MAX_CONTEXT} characters.`);
  return value;
}

function agentAuthor(args: AgentArgs): AuthorIdentity {
  return {
    actorId: 'ai-agent',
    displayName: args.author === undefined ? 'AI agent' : requiredText(args, 'author', MAX_AUTHOR).trim(),
  };
}

function findPassage(source: string, exact: string, prefix: string, suffix: string): SourceRange {
  let range: SourceRange | undefined;
  for (let from = source.indexOf(exact); from >= 0; from = source.indexOf(exact, from + 1)) {
    const to = from + exact.length;
    if (source.slice(Math.max(0, from - prefix.length), from) !== prefix || !source.startsWith(suffix, to)) continue;
    if (range)
      throw new AgentToolError('ambiguous-text', 'More than one passage matches. Provide more exact text or context.');
    range = { from, to };
  }
  if (!range)
    throw new AgentToolError('text-not-found', 'The passage and any supplied context must match saved source.');
  return range;
}
