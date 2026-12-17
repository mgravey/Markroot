import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { parseComments } from '@markroot/comments';
import type { WorkspacePath } from '@markroot/core';
import type { DocumentSession } from '@markroot/document';
import { readTextForComparison } from '@markroot/workspace';

/** Only adapters with content-based write guards need to supply a deferred baseline. */
export interface WatchedWorkspace {
  stat(path: WorkspacePath): Promise<{ readonly version?: string }>;
  readBytes(path: WorkspacePath): Promise<Uint8Array>;
  readFileCandidate?(path: WorkspacePath): Promise<{ source: string; version: string; adopt(): void }>;
}

/** The file changed on disk while Markroot had unsaved edits (or automatic reload is off). */
export interface ExternalConflict {
  readonly path: WorkspacePath;
  readonly version: string;
  readonly source: string;
}

interface PendingChange extends ExternalConflict {
  adopt?(): void;
}

interface Options {
  readonly workspace: WatchedWorkspace | undefined;
  readonly session: DocumentSession | undefined;
  readonly fileVersion: string | undefined;
  readonly fileVersionRef: RefObject<string | undefined>;
  readonly setFileVersion: (version: string | undefined) => void;
  /** Apply disk changes automatically when there are no unsaved edits. Otherwise every change asks first. */
  readonly autoReload: boolean;
  /** Review, history preview or a comment write own the document right now; check again afterwards. */
  readonly paused: boolean;
  readonly setNotice: (notice: string) => void;
  readonly onReload: (path: WorkspacePath, version: string) => void;
  readonly intervalMs?: number;
}

/**
 * Watches the open file for changes made outside Markroot (for example by AI writing tools) and brings them in as
 * an `external` edit: the editor keeps its cursor and scroll position, and Undo returns to the previous text.
 */
export function useExternalChanges({
  workspace,
  session,
  fileVersion,
  fileVersionRef,
  setFileVersion,
  autoReload,
  paused,
  setNotice,
  onReload,
  intervalMs = 1000,
}: Options) {
  const [conflict, setConflict] = useState<ExternalConflict>();
  const conflictRef = useRef<PendingChange | undefined>(undefined);
  const checkRef = useRef<(() => Promise<string | undefined>) | undefined>(undefined);
  const kept = useRef<{ session: DocumentSession; diskVersion: string; loadedVersion: string | undefined }>(undefined);
  /** Versions already reported but not loaded (for example files with legacy embedded comments). */
  const ignored = useRef<string | undefined>(undefined);
  const latest = useRef({ setFileVersion, setNotice, onReload });
  latest.current = { setFileVersion, setNotice, onReload };

  const showConflict = useCallback((next: PendingChange | undefined) => {
    conflictRef.current = next;
    setConflict(next && { path: next.path, version: next.version, source: next.source });
  }, []);

  const adoptVersion = useCallback(
    ({ version, adopt }: PendingChange, retained?: typeof kept.current) => {
      adopt?.();
      kept.current = retained;
      fileVersionRef.current = version;
      latest.current.setFileVersion(version);
    },
    [fileVersionRef],
  );

  const applyDisk = useCallback(
    (target: DocumentSession, next: PendingChange) => {
      const current = target.snapshot();
      if (current.path !== next.path) return;
      target.apply({
        ...minimalChange(current.source, next.source),
        origin: 'external',
        baseRevision: current.revision,
      });
      target.markSaved();
      adoptVersion(next);
      showConflict(undefined);
    },
    [adoptVersion, showConflict],
  );

  useEffect(() => {
    showConflict(undefined);
    ignored.current = undefined;
  }, [session, showConflict]);

  useEffect(() => {
    if (!workspace || !session || !fileVersion || paused) return;
    const path = session.snapshot().path;
    let disposed = false;
    let pending: Promise<string | undefined> | undefined;
    const scan = async () => {
      try {
        const { version } = await workspace.stat(path);
        if (disposed || !version) return;
        if (version === fileVersionRef.current) {
          if (conflictRef.current) showConflict(undefined);
          return version;
        }
        if (version === conflictRef.current?.version) return version;
        if (version === ignored.current) return;
        const next: PendingChange = workspace.readFileCandidate
          ? { path, ...(await workspace.readFileCandidate(path)) }
          : { path, version, source: await readTextForComparison(workspace, path) };
        const afterRead = await workspace.stat(path);
        if (disposed || next.version !== version || afterRead.version !== version) return;
        const { source } = next;
        const current = session.snapshot();
        // A touch, or our own save landing between the write and its bookkeeping.
        if (source === current.source) {
          adoptVersion(next);
          showConflict(undefined);
          return version;
        }
        // Markroot shows such files without the legacy comment markup, so applying raw disk text would be wrong.
        if (parseComments(source).threads.length) {
          ignored.current = version;
          latest.current.setNotice(`${path} changed outside Markroot. Reopen it to load the new version.`);
          return;
        }
        if (current.dirty || !autoReload) {
          showConflict(next);
          return version;
        }
        applyDisk(session, next);
        latest.current.onReload(path, version);
        return version;
      } catch {
        /* A file that is briefly unreadable mid-write is checked again on the next tick. */
      }
    };
    const check = () =>
      (pending ??= scan().finally(() => {
        pending = undefined;
      }));
    checkRef.current = async () => {
      // A scan that started before the request may have sampled the previous file version.
      if (pending) await pending;
      return disposed ? undefined : check();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    void check();
    const timer = window.setInterval(() => void check(), intervalMs);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      checkRef.current = undefined;
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [
    workspace,
    session,
    fileVersion,
    paused,
    autoReload,
    intervalMs,
    fileVersionRef,
    adoptVersion,
    applyDisk,
    showConflict,
  ]);

  /** Replace the editor text with the disk version. Unsaved edits remain reachable through Undo and History. */
  const loadDiskVersion = useCallback(() => {
    const next = conflictRef.current;
    if (next && session) applyDisk(session, next);
  }, [applyDisk, session]);

  /** Keep the editor text; the next save replaces the disk version. */
  const keepMine = useCallback(() => {
    const next = conflictRef.current;
    if (!next || !session) return;
    const previous = kept.current;
    adoptVersion(next, {
      session,
      diskVersion: next.version,
      loadedVersion:
        previous?.session === session && previous.diskVersion === fileVersionRef.current
          ? previous.loadedVersion
          : fileVersionRef.current,
    });
    session.markUnsaved();
    showConflict(undefined);
  }, [adoptVersion, fileVersionRef, session, showConflict]);

  const checkNow = useCallback(() => checkRef.current?.() ?? Promise.resolve(undefined), []);
  const acknowledged = kept.current;
  const loadedVersion =
    acknowledged && acknowledged.session === session && acknowledged.diskVersion === fileVersion
      ? acknowledged.loadedVersion
      : fileVersion;

  return { conflict, loadDiskVersion, keepMine, checkNow, loadedVersion };
}

/** Smallest single replacement turning `before` into `after`, so editors keep the cursor and scroll position. */
export function minimalChange(before: string, after: string): { from: number; to: number; insert: string } {
  let start = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let end = 0;
  while (end < limit - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end))
    end += 1;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
