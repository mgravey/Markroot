import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { parseComments } from '@markroot/comments';
import type { WorkspacePath } from '@markroot/core';
import type { DocumentSession } from '@markroot/document';

/** The two workspace calls the watcher needs; `stat` is cheap (file metadata only). */
export interface WatchedWorkspace {
  stat(path: WorkspacePath): Promise<{ readonly version?: string }>;
  readBytes(path: WorkspacePath): Promise<Uint8Array>;
}

/** The file changed on disk while Markroot had unsaved edits (or automatic reload is off). */
export interface ExternalConflict {
  readonly path: WorkspacePath;
  readonly version: string;
  readonly source: string;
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
  intervalMs = 1000,
}: Options) {
  const [conflict, setConflict] = useState<ExternalConflict>();
  const conflictRef = useRef<ExternalConflict | undefined>(undefined);
  /** Versions already reported but not loaded (for example files with legacy embedded comments). */
  const ignored = useRef<string | undefined>(undefined);
  const latest = useRef({ setFileVersion, setNotice });
  latest.current = { setFileVersion, setNotice };

  const showConflict = useCallback((next: ExternalConflict | undefined) => {
    conflictRef.current = next;
    setConflict(next);
  }, []);

  const adoptVersion = useCallback(
    (version: string) => {
      fileVersionRef.current = version;
      latest.current.setFileVersion(version);
    },
    [fileVersionRef],
  );

  const applyDisk = useCallback(
    (target: DocumentSession, next: ExternalConflict) => {
      const current = target.snapshot();
      if (current.path !== next.path) return;
      target.apply({
        ...minimalChange(current.source, next.source),
        origin: 'external',
        baseRevision: current.revision,
      });
      target.markSaved();
      adoptVersion(next.version);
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
    let busy = false;
    const check = async () => {
      if (busy || disposed) return;
      busy = true;
      try {
        const version = (await workspace.stat(path).catch(() => undefined))?.version;
        if (
          disposed ||
          !version ||
          version === fileVersionRef.current ||
          version === ignored.current ||
          version === conflictRef.current?.version
        )
          return;
        const source = new TextDecoder().decode(await workspace.readBytes(path));
        if (disposed) return;
        const current = session.snapshot();
        // A touch, or our own save landing between the write and its bookkeeping.
        if (source === current.source) {
          adoptVersion(version);
          return;
        }
        // Markroot shows such files without the legacy comment markup, so applying raw disk text would be wrong.
        if (parseComments(source).threads.length) {
          ignored.current = version;
          latest.current.setNotice(`${path} changed outside Markroot. Reopen it to load the new version.`);
          return;
        }
        const next = { path, version, source };
        if (current.dirty || !autoReload) {
          showConflict(next);
          return;
        }
        applyDisk(session, next);
        latest.current.setNotice(`Reloaded ${path}: it changed outside Markroot. Undo restores the previous text.`);
      } catch {
        /* A file that is briefly unreadable mid-write is checked again on the next tick. */
      } finally {
        busy = false;
      }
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
    if (!next) return;
    adoptVersion(next.version);
    showConflict(undefined);
  }, [adoptVersion, showConflict]);

  return { conflict, loadDiskVersion, keepMine };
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
