import { useEffect, useMemo, useState } from 'react';
import { DocumentSession, type DocumentSnapshot } from '@markroot/document';
import {
  BasicDocumentEngine,
  documentResourceReferences,
  type DocumentResourceReference,
  type RenderArtifact,
  type RenderCitationStatus,
} from '@markroot/rendering';
import type { ExportResource } from '@markroot/export';
import type { GuardedWorkspace } from '@markroot/workspace';
import type { CitationRecord } from '@markroot/citations';
import { loadPreviewResources, PreviewResourceCache, PreviewUrlCache } from '../document-resources.js';
import type { SvgColorScheme } from '../svg-figure.js';

const FIGURE_CHECK_MS = 1000;

interface Options {
  readonly previewSnapshot: DocumentSnapshot | undefined;
  readonly workspace: GuardedWorkspace | undefined;
  readonly workspacePaths?: readonly string[];
  readonly citations: readonly CitationRecord[];
  readonly citationStatuses?: ReadonlyMap<string, RenderCitationStatus> | undefined;
  readonly allowRemoteResources: boolean;
  readonly dark?: boolean | undefined;
  /** Source rendered as the tracked-changes base; undefined when tracked changes are hidden. */
  readonly baseSource: string | undefined;
  readonly reportError: (error: unknown) => void;
}

/** Debounced preview rendering plus the tracked-changes base render. Owns the artifacts' object URLs. */
export function usePreviewRender({
  previewSnapshot,
  workspace,
  workspacePaths,
  citations,
  citationStatuses,
  allowRemoteResources,
  dark,
  baseSource,
  reportError,
}: Options) {
  const colorScheme: SvgColorScheme | undefined = dark === undefined ? undefined : dark ? 'dark' : 'light';
  const engine = useMemo(() => new BasicDocumentEngine(), []);
  const resources = useMemo(() => new PreviewResourceCache(), []);
  const urls = useMemo(() => new PreviewUrlCache(), []);
  const [result, setResult] = useState<{
    artifact: RenderArtifact;
    animatedSvgs: ReadonlyMap<string, string>;
    snapshot: DocumentSnapshot;
    workspace: Options['workspace'];
    workspacePaths: Options['workspacePaths'];
    citations: Options['citations'];
    citationStatuses: Options['citationStatuses'];
    allowRemoteResources: boolean;
    release(): void;
  }>();
  const [renderedBaseHtml, setRenderedBaseHtml] = useState<string>();
  const previewPath = previewSnapshot?.path;
  // Passive cleanup runs after React has replaced the old HTML in both viewer windows.
  useEffect(() => () => result?.release(), [result]);
  // Cached blobs belong to one folder.
  useEffect(() => () => resources.clear(), [workspace, resources]);

  useEffect(() => {
    if (!previewSnapshot || !/\.(?:md|qmd)$/i.test(previewSnapshot.path)) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    let references: readonly DocumentResourceReference[] | undefined;
    let displayed: readonly ExportResource[] | undefined;
    let interval: number | undefined;
    let pending = false;
    const check = () => {
      if (document.visibilityState === 'visible') void render();
    };
    const render = async () => {
      if (pending) return;
      pending = true;
      try {
        if (!references) {
          references = documentResourceReferences(previewSnapshot, workspacePaths);
          if (workspace && references.length) {
            interval = window.setInterval(check, FIGURE_CHECK_MS);
            window.addEventListener('focus', check);
            document.addEventListener('visibilitychange', check);
          }
        }
        const dependencies = workspace
          ? await loadPreviewResources(
              workspace,
              references,
              resources,
              controller.signal,
              colorScheme,
              !displayed && previewSnapshot.dirty ? FIGURE_CHECK_MS : 0,
            )
          : [];
        if (controller.signal.aborted) return;
        // The versioned cache returns the same blobs for unchanged figures, including themed SVGs.
        if (displayed && sameResources(displayed, dependencies)) return;
        const lease = urls.acquire(dependencies);
        try {
          const artifact = await engine.render(
            {
              snapshot: previewSnapshot,
              workspacePaths: workspacePaths ?? [],
              dependencies: lease.dependencies,
              citations,
              ...(citationStatuses ? { citationStatuses } : {}),
              allowRemoteResources,
            },
            { signal: controller.signal },
          );
          if (controller.signal.aborted) {
            lease.release();
            return;
          }
          displayed = dependencies;
          setResult({
            artifact,
            animatedSvgs: lease.animatedSvgs,
            snapshot: previewSnapshot,
            workspace,
            workspacePaths,
            citations,
            citationStatuses,
            allowRemoteResources,
            release: lease.release,
          });
        } catch (error) {
          lease.release();
          throw error;
        }
      } catch (error) {
        if (!controller.signal.aborted) reportError(error);
      } finally {
        pending = false;
      }
    };
    const timer = window.setTimeout(() => void render(), 16);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
      controller.abort();
    };
  }, [
    previewSnapshot,
    engine,
    allowRemoteResources,
    colorScheme,
    workspace,
    workspacePaths,
    citations,
    citationStatuses,
    resources,
    urls,
    reportError,
  ]);

  useEffect(() => {
    if (!previewPath || baseSource === undefined) {
      setRenderedBaseHtml(undefined);
      return;
    }
    const controller = new AbortController();
    const baseSnapshot = new DocumentSession(previewPath, baseSource).snapshot();
    void engine
      .render(
        {
          snapshot: baseSnapshot,
          workspacePaths: workspacePaths ?? [],
          citations,
          ...(citationStatuses ? { citationStatuses } : {}),
          allowRemoteResources,
        },
        { signal: controller.signal },
      )
      .then((artifact) => {
        if (!controller.signal.aborted) setRenderedBaseHtml(artifact.html);
      })
      .catch((error) => {
        if (!controller.signal.aborted) reportError(error);
      });
    return () => controller.abort();
  }, [previewPath, baseSource, engine, workspacePaths, citations, citationStatuses, allowRemoteResources, reportError]);

  const renderedCurrent =
    result !== undefined &&
    result.snapshot.path === previewSnapshot?.path &&
    result.snapshot.source === previewSnapshot?.source &&
    result.workspace === workspace &&
    result.workspacePaths === workspacePaths &&
    result.citations === citations &&
    result.citationStatuses === citationStatuses &&
    result.allowRemoteResources === allowRemoteResources;
  return {
    rendered: result?.artifact,
    renderedAnimatedSvgs: result?.animatedSvgs,
    renderedSnapshot: result?.snapshot,
    renderedCurrent,
    renderedBaseHtml,
  };
}

function sameResources(previous: readonly ExportResource[], next: readonly ExportResource[]): boolean {
  return (
    previous.length === next.length &&
    next.every(({ path, content }, i) => previous[i]!.path === path && previous[i]!.content === content)
  );
}
