import { useCallback, useEffect, useRef, useState } from 'react';
import { stripCommentMarkup } from '@markroot/comments';
import { isAbortError, workspacePath } from '@markroot/core';
import { DocumentSession, type DocumentSnapshot } from '@markroot/document';
import type { ExportFormat } from '@markroot/export';
import { quartoExportSource } from '@markroot/rendering';
import type { WorkspacePath } from '@markroot/core';
import type { GuardedWorkspace } from '@markroot/workspace';
import { collectDocumentResources } from '../document-resources.js';
import { exportDownloadName } from '../export-filename.js';
import type { WorkerExporter } from '../workers/export-client.js';
import {
  appExportProgress,
  exportSaveMessage,
  exportStepTotal,
  type ExportDestination,
  type ExportProgressState,
} from '../export-progress.js';
import { useEvent } from './useEvent.js';

interface Options {
  readonly snapshot: DocumentSnapshot | undefined;
  readonly workspace: GuardedWorkspace | undefined;
  /** Every path in the folder, used to find the saved images of QMD figure chunks. */
  readonly workspacePaths?: readonly string[];
  readonly justified: boolean;
  /** BibTeX for looked-up doi:/arxiv: citations, exported as an extra bibliography. */
  readonly extraBibliography?: string | undefined;
  readonly setNotice: (notice: string | undefined) => void;
  /** Called after a file was written beside the source; failures are reported by the caller. */
  readonly onWorkspaceChanged: () => void;
}

/** What an export produced; `path` is set when the file was written into the folder. */
export type ExportOutcome =
  | { readonly ok: true; readonly filename: string; readonly path?: WorkspacePath }
  | { readonly ok: false; readonly message: string; readonly cancelled?: boolean };

export function useExport({
  snapshot,
  workspace,
  workspacePaths,
  justified,
  extraBibliography,
  setNotice,
  onWorkspaceChanged,
}: Options) {
  const exporterRef = useRef<WorkerExporter | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ExportProgressState>();
  const controllerRef = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      controllerRef.current?.abort();
      exporterRef.current?.terminate();
    },
    [],
  );

  const exportDocument = useEvent(
    async (format: ExportFormat, destination: ExportDestination, path?: WorkspacePath): Promise<ExportOutcome> => {
      const sourcePath = path ?? snapshot?.path;
      if (!sourcePath) return { ok: false, message: 'No document is open.' };
      if (controllerRef.current) return { ok: false, message: 'Another export is still running.' };
      const controller = new AbortController();
      controllerRef.current = controller;
      setBusy(true);
      setProgress({
        format,
        phase: 'resources',
        completed: 0,
        total: exportStepTotal(format),
        message: 'Starting local export',
      });
      try {
        let saveHandle: FileSystemFileHandle | undefined;
        if (destination === 'save-as' && 'showSaveFilePicker' in window) {
          saveHandle = await (
            window as Window & { showSaveFilePicker(options: SaveFilePickerOptions): Promise<FileSystemFileHandle> }
          ).showSaveFilePicker({
            suggestedName: exportDownloadName(
              sourcePath,
              snapshot?.path === sourcePath ? snapshot.source : undefined,
              format,
            ),
            types: [
              { description: `${format.toUpperCase()} document`, accept: { [exportMime(format)]: [`.${format}`] } },
            ],
          });
        }
        setNotice(`Preparing ${format.toUpperCase()} locally…`);
        setProgress({
          format,
          phase: 'resources',
          completed: 0,
          total: exportStepTotal(format),
          message: 'Collecting document resources',
        });
        const [{ parseExportOptions }, { WorkerExporter }] = await Promise.all([
          import('@markroot/export'),
          import('../workers/export-client.js'),
        ]);
        controller.signal.throwIfAborted();
        const current =
          snapshot?.path === sourcePath
            ? snapshot
            : workspace &&
              new DocumentSession(
                sourcePath,
                stripCommentMarkup(await workspace.readFile(sourcePath, { signal: controller.signal })),
              ).snapshot();
        if (!current) throw new Error('No folder is open.');
        controller.signal.throwIfAborted();
        const exporter = (exporterRef.current ??= new WorkerExporter());
        const exportOptions = parseExportOptions(current.source);
        // Chunks are rewritten as the preview shows them; their figure images then count as ordinary resources.
        const exportSnapshot = { ...current, source: quartoExportSource(current, workspacePaths) };
        const resources = workspace
          ? await collectDocumentResources(workspace, exportSnapshot, format, exportOptions, {
              signal: controller.signal,
              onProgress: (update) => setProgress(appExportProgress(format, update)),
            })
          : [];
        const result = await exporter.export(
          {
            format,
            source: exportSnapshot.source,
            filename: sourcePath,
            resources,
            justified,
            ...(current === snapshot && extraBibliography ? { extraBibliography } : {}),
            ...exportOptions,
          },
          {
            signal: controller.signal,
            onProgress: (update) => {
              setNotice(update.message ?? `Exporting ${format.toUpperCase()}…`);
              setProgress(appExportProgress(format, update));
            },
          },
        );
        const total = exportStepTotal(format);
        setProgress({ format, phase: 'save', completed: total - 1, total, message: exportSaveMessage(destination) });
        let outputPath: WorkspacePath | undefined;
        // Beside the source the name stays stable, so a new export replaces the previous one.
        let filename = result.filename;
        if (saveHandle) {
          filename = saveHandle.name || filename;
          const writable = await saveHandle.createWritable();
          await writable.write(result.blob);
          await writable.close();
        } else if (destination === 'workspace' && workspace) {
          const parent = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1);
          outputPath = workspacePath(`${parent}${result.filename}`);
          await workspace.writeBytes(outputPath, new Uint8Array(await result.blob.arrayBuffer()));
        } else {
          filename = exportDownloadName(sourcePath, current.source, format);
          download(result.blob, filename);
        }
        setProgress({ format, phase: 'complete', completed: total, total, message: `${filename} is ready` });
        setNotice(`${filename} is ready${destination === 'workspace' ? ' beside the source' : ''}.`);
        if (outputPath) onWorkspaceChanged();
        return { ok: true, filename, ...(outputPath ? { path: outputPath } : {}) };
      } catch (error) {
        setProgress(undefined);
        const message = isAbortError(error)
          ? 'Export cancelled.'
          : error instanceof Error
            ? error.message
            : String(error);
        setNotice(message);
        return { ok: false, message, ...(isAbortError(error) ? { cancelled: true } : {}) };
      } finally {
        if (controllerRef.current === controller) controllerRef.current = undefined;
        setBusy(false);
      }
    },
  );
  const cancel = useCallback(() => controllerRef.current?.abort(), []);
  const isBusy = useCallback(() => controllerRef.current !== undefined, []);

  return { busy, isBusy, progress, exportDocument, cancel };
}

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: readonly { description: string; accept: Record<string, readonly string[]> }[];
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportMime(format: ExportFormat): string {
  return format === 'html'
    ? 'text/html'
    : format === 'docx'
      ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      : 'application/pdf';
}
