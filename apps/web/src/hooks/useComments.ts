import { useEffect, useMemo, useRef, useState } from 'react';
import { errorName, type AuthorIdentity, type SourceRange, type WorkspacePath } from '@markroot/core';
import type { DocumentSession, DocumentSnapshot } from '@markroot/document';
import {
  CommentStore,
  commentRevision,
  createSelector,
  locateComments,
  parseComments,
  type BrokenCommentThread,
  type CommentThread,
} from '@markroot/comments';
import type { IsomorphicGitRepository } from '@markroot/git';
import { readTextForComparison, type GuardedWorkspace } from '@markroot/workspace';
import { AgentToolError } from '../agent-channel.js';
import { useEvent } from './useEvent.js';

type CommentOperation = (
  store: CommentStore,
  current: DocumentSnapshot,
  revision: Awaited<ReturnType<typeof commentRevision>>,
) => Promise<void>;

export interface CommentEdit {
  readonly original: string;
  readonly body: string;
}

export function editKey(threadId: string, messageId: string) {
  return `${threadId}/${messageId}`;
}

interface CommentDraft {
  body: string;
  replies: Record<string, string>;
  edits: ReadonlyMap<string, CommentEdit>;
}
const emptyDraft: CommentDraft = { body: '', replies: {}, edits: new Map() };

interface Options {
  readonly workspace: GuardedWorkspace | undefined;
  readonly workspaceId?: string | undefined;
  readonly session: DocumentSession | undefined;
  readonly snapshot: DocumentSnapshot | undefined;
  readonly selection: SourceRange | undefined;
  /** Comments are read-only while a branch review is open. */
  readonly reviewing: boolean;
  readonly git: IsomorphicGitRepository | undefined;
  readonly profile: AuthorIdentity;
  readonly saveDocument: () => Promise<DocumentSnapshot | undefined>;
  readonly setNotice: (notice: string | undefined) => void;
  readonly reportError: (error: unknown) => void;
  readonly onCommentsWritten: () => void;
}

/** Sidecar comment threads of the open document, including legacy embedded comments awaiting migration. */
export function useComments({
  workspace,
  workspaceId,
  session,
  snapshot,
  selection,
  reviewing,
  git,
  profile,
  saveDocument,
  setNotice,
  reportError,
  onCommentsWritten,
}: Options) {
  const store = useMemo(() => (workspace ? new CommentStore(workspace) : undefined), [workspace]);
  const [threads, setThreads] = useState<readonly CommentThread[]>([]);
  // Select the draft during render, so a selection in the new file can never submit the old file's text.
  const [drafts, setDrafts] = useState(() => new Map<string | undefined, Map<WorkspacePath, CommentDraft>>());
  const { body, replies, edits } = (session && drafts.get(workspaceId)?.get(session.path)) ?? emptyDraft;
  function updateDraft(change: (draft: CommentDraft) => CommentDraft) {
    if (!session) return;
    setDrafts((previous) => {
      const folder = new Map(previous.get(workspaceId));
      const draft = change(folder.get(session.path) ?? emptyDraft);
      if (draft.body || draft.edits.size || Object.values(draft.replies).some(Boolean)) folder.set(session.path, draft);
      else folder.delete(session.path);
      return new Map(previous).set(workspaceId, folder);
    });
  }
  const setBody = useEvent((body: string) => updateDraft((draft) => ({ ...draft, body })));
  const setReplies = useEvent((replies: Record<string, string>) => updateDraft((draft) => ({ ...draft, replies })));
  function updateEdit(key: string, edit: CommentEdit | undefined) {
    updateDraft((draft) => {
      const edits = new Map(draft.edits);
      if (edit) edits.set(key, edit);
      else edits.delete(key);
      return { ...draft, edits };
    });
  }
  const setEdit = useEvent(updateEdit);
  const [activeId, setActiveId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const writeBusy = useRef(false);
  /** Embedded comments parsed from the open file; they move to sidecars on the next save. */
  const legacy = useRef<readonly CommentThread[]>([]);
  const loadRequest = useRef(0);
  const refreshRequest = useRef(0);
  // Last broken-comment report shown, so focus reloads do not repeat the same notice.
  const brokenShown = useRef('');
  const located = useMemo(() => (snapshot ? locateComments(snapshot.source, threads) : undefined), [snapshot, threads]);

  /** Starts loading another document's comments; earlier loads become stale. */
  const beginLoad = useEvent(() => ++loadRequest.current);
  const isCurrentLoad = useEvent((request: number) => request === loadRequest.current);
  /** Shows loaded threads (plus pending legacy ones) and returns a notice for unreadable threads, if any. */
  const adopt = useEvent(
    (
      sidecars: readonly CommentThread[],
      migration: readonly CommentThread[],
      broken: readonly BrokenCommentThread[],
      path: WorkspacePath,
    ) => {
      legacy.current = migration;
      setThreads(withLegacy(sidecars, migration));
      const notice = brokenCommentsNotice(broken, path);
      brokenShown.current = notice ?? '';
      return notice;
    },
  );
  const clear = useEvent(() => {
    loadRequest.current += 1;
    // Without a stable folder ID we cannot safely restore a draft after switching folders.
    if (!workspaceId)
      setDrafts((previous) => {
        const next = new Map(previous);
        next.delete(undefined);
        return next;
      });
    legacy.current = [];
    setThreads([]);
    setActiveId(undefined);
  });

  const reload = useEvent(async () => {
    if (!store || !session || legacy.current.length || writeBusy.current) return;
    const context = loadRequest.current;
    const request = ++refreshRequest.current;
    const path = session.snapshot().path;
    const loaded = await store.loadWithIssues(path);
    if (context !== loadRequest.current || request !== refreshRequest.current) return;
    setThreads(loaded.threads);
    const notice = brokenCommentsNotice(loaded.broken, path);
    if (notice && notice !== brokenShown.current) setNotice(notice);
    brokenShown.current = notice ?? '';
  });
  const reportReloadError = useEvent(reportError);

  useEffect(() => {
    const refresh = () => {
      void reload().catch(reportReloadError);
    };
    window.addEventListener('focus', refresh);
    // Session changes cancel focus refreshes, not the replacement document's explicit load.
    return () => {
      window.removeEventListener('focus', refresh);
      refreshRequest.current += 1;
    };
  }, [store, session, reload, reportReloadError]);

  async function write<T>(
    commentStore: CommentStore,
    operation: () => Promise<{ path?: WorkspacePath; result: T }>,
    uiNotice = false,
  ): Promise<T> {
    const context = loadRequest.current;
    refreshRequest.current += 1;
    writeBusy.current = true;
    setBusy(true);
    try {
      const { path, result } = await operation();
      if (!path) return result;
      if (context === loadRequest.current && session?.snapshot().path === path) {
        try {
          const loaded = await commentStore.loadWithIssues(path, legacy.current);
          if (context === loadRequest.current) {
            setThreads(loaded.threads);
            const notice = brokenCommentsNotice(loaded.broken, path);
            brokenShown.current = notice ?? '';
            if (uiNotice)
              setNotice(
                `Comment saved. Stage its YAML files in Git to include it in a commit.${notice ? ` ${notice}` : ''}`,
              );
          }
        } catch (error) {
          // The sidecar write succeeded. A refresh failure must not cause a duplicate on retry.
          reportError(error);
        }
      }
      onCommentsWritten();
      return result;
    } finally {
      writeBusy.current = false;
      setBusy(false);
    }
  }

  async function revisionOf(source: string) {
    const commit = git ? ((await git.history(1).catch(() => []))[0]?.oid ?? null) : null;
    return commentRevision(source, commit);
  }

  async function change(operation: CommentOperation) {
    if (!store || !workspace || !session || writeBusy.current || reviewing) return;
    try {
      await write(
        store,
        async () => {
          // New anchors and resolutions refer to text that has actually been persisted.
          const current = session.snapshot().dirty || legacy.current.length ? await saveDocument() : session.snapshot();
          if (!current) return { result: undefined };
          if ((await readTextForComparison(workspace, current.path)) !== current.source)
            throw new Error('The document changed outside Markroot. Reload it before commenting.');
          await operation(store, current, await revisionOf(current.source));
          return { path: current.path, result: undefined };
        },
        true,
      );
    } catch (error) {
      reportError(error);
    }
  }

  function agentStore() {
    if (!store || !workspace) throw new AgentToolError('not-found', 'No workspace is open.');
    if (writeBusy.current || reviewing)
      throw new AgentToolError('busy', 'Finish the comment write or close the comparison before changing comments.');
    return store;
  }

  async function readSaved(path: WorkspacePath): Promise<string> {
    if (!workspace) throw new AgentToolError('not-found', 'No workspace is open.');
    try {
      return await readTextForComparison(workspace, path);
    } catch (error) {
      if (isMissing(error)) throw new AgentToolError('not-found', `${path} is not in the folder.`);
      throw error;
    }
  }

  const createAgentComment = useEvent(
    async (path: WorkspacePath, selectRange: (source: string) => SourceRange, body: string, author: AuthorIdentity) => {
      const commentStore = agentStore();
      const needsSave = () =>
        new AgentToolError('unsaved-changes', `Save ${path} in Markroot before adding a comment.`);
      const open = session?.path === path ? session : undefined;
      function checkOpenSource(source: string) {
        const current = open?.snapshot();
        if (current?.dirty) throw needsSave();
        if (current && current.source !== source)
          throw new AgentToolError('failed', `The saved source of ${path} changed. Reload it before commenting.`);
      }
      return write(commentStore, async () => {
        if (open?.snapshot().dirty) throw needsSave();
        const source = await readSaved(path);
        if (parseComments(source).cleanSource !== source) throw needsSave();
        checkOpenSource(source);
        const range = selectRange(source);
        const revision = await revisionOf(source);
        checkOpenSource(source);
        const threadId = await commentStore.create(path, source, range, body, author, revision);
        return { path, result: { threadId, document: path, ...range } };
      });
    },
  );

  const replyToAgentThread = useEvent(async (id: string, body: string, author: AuthorIdentity) => {
    const commentStore = agentStore();
    const notFound = () =>
      new AgentToolError(
        'thread-not-found',
        `No available comment thread has ID ${id}. Save embedded comments in Markroot before replying.`,
      );
    return write(commentStore, async () => {
      const path = await commentStore.threadDocument(id);
      if (!path) throw notFound();
      try {
        await commentStore.reply(path, id, body, author);
      } catch (error) {
        if (isMissing(error)) throw notFound();
        throw error;
      }
      return { path, result: { threadId: id, document: path } };
    });
  });

  const listAgentThreads = useEvent(async (path: WorkspacePath) => {
    if (!store) throw new AgentToolError('not-found', 'No workspace is open.');
    const current = session?.snapshot();
    const open = current?.path === path ? current : undefined;
    const { cleanSource, threads: migration } = open
      ? { cleanSource: open.source, threads: legacy.current }
      : parseComments(await readSaved(path));
    return locateComments(cleanSource, await store.load(path, migration));
  });

  const add = useEvent(async (override?: { readonly range: SourceRange; readonly body: string }) => {
    const targetRange = override?.range ?? selection;
    const targetBody = override?.body ?? body;
    if (!snapshot || !targetRange || targetRange.to < targetRange.from || !targetBody.trim()) return;
    const selectedBlock = snapshot.blocks.find((block) => targetRange.from >= block.from && targetRange.to <= block.to);
    const blockLevel =
      targetRange.to > targetRange.from &&
      (!selectedBlock || ['frontmatter', 'raw', 'code'].includes(selectedBlock.kind));
    const range = blockLevel && selectedBlock ? { from: selectedBlock.from, to: selectedBlock.to } : targetRange;
    await change(async (commentStore, current, revision) => {
      const id = await commentStore.create(
        current.path,
        current.source,
        range,
        targetBody,
        profile,
        revision,
        blockLevel,
      );
      setActiveId(id);
      updateDraft((draft) => (draft.body === targetBody ? { ...draft, body: '' } : draft));
    });
  });
  const repair = useEvent((id: string) => {
    if (!selection) return;
    void change(async (commentStore, current, revision) => {
      await commentStore.reattach(current.path, id, current.source, selection, revision);
    });
  });
  const saveEdit = useEvent((threadId: string, messageId: string) => {
    const key = editKey(threadId, messageId);
    const edit = edits.get(key);
    if (!edit?.body.trim() || edit.body.trim() === edit.original.trim()) return;
    void change(async (commentStore, current) => {
      await commentStore.edit(current.path, threadId, messageId, edit.original, edit.body, profile);
      updateEdit(key, undefined);
    });
  });
  const reply = useEvent((id: string) => {
    if (!replies[id]?.trim()) return;
    void change(async (commentStore, current) => {
      await commentStore.reply(current.path, id, replies[id]!, profile);
      updateDraft((draft) => ({ ...draft, replies: { ...draft.replies, [id]: '' } }));
    });
  });
  const setStatus = useEvent((id: string, status: 'open' | 'resolved') => {
    void change(async (commentStore, current, revision) => {
      const range = locateComments(current.source, threads).ranges.get(id);
      if (status === 'resolved' && !range)
        throw new Error('Select the passage and reattach this comment before resolving it.');
      await commentStore.setStatus(
        current.path,
        id,
        status,
        status === 'resolved'
          ? {
              revision,
              selector: createSelector(current.source, range!),
              author: profile,
              at: new Date().toISOString(),
            }
          : undefined,
      );
    });
  });
  const remove = useEvent((id: string) => {
    if (window.confirm('Delete this comment thread?'))
      void change(async (commentStore, current) => {
        await commentStore.delete(current.path, id);
        if (activeId === id) setActiveId(undefined);
      });
  });

  return {
    store,
    located,
    activeId,
    setActiveId,
    body,
    setBody,
    replies,
    setReplies,
    edits,
    setEdit,
    saveEdit,
    busy,
    writeBusy,
    legacy,
    beginLoad,
    isCurrentLoad,
    adopt,
    clear,
    reload,
    add,
    repair,
    reply,
    setStatus,
    remove,
    createAgentComment,
    replyToAgentThread,
    listAgentThreads,
  };
}

function withLegacy(sidecars: readonly CommentThread[], legacy: readonly CommentThread[]): readonly CommentThread[] {
  return [...sidecars, ...legacy.filter((thread) => !sidecars.some((item) => item.id === thread.id))];
}

function isMissing(error: unknown): boolean {
  return errorName(error) === 'MarkrootError' && (error as { code?: string }).code === 'NOT_FOUND';
}

export function brokenCommentsNotice(broken: readonly BrokenCommentThread[], path: WorkspacePath): string | undefined {
  const relevant = broken.filter((item) => !item.document || item.document === path);
  if (!relevant.length) return undefined;
  const listed = relevant
    .slice(0, 3)
    .map((item) => `${item.id} (${item.error})`)
    .join('; ');
  return `${relevant.length} comment thread(s) could not be read and are hidden: ${listed}${relevant.length > 3 ? '; …' : ''}. Repair the files under .markroot/comments.`;
}
