import { useEffect, useMemo, useRef, useState } from 'react';
import { DocumentSession, type DocumentSnapshot } from '@markroot/document';
import {
  BasicDocumentEngine,
  documentResourceReferences,
  type RenderArtifact,
  type RenderCitationStatus,
} from '@markroot/rendering';
import type { ExportResource } from '@markroot/export';
import type { GuardedWorkspace } from '@markroot/workspace';
import type { CitationRecord } from '@markroot/citations';
import { collectPreviewResources, PreviewResourceCache, PreviewUrlCache } from '../document-resources.js';
import type { SvgColorScheme } from '../svg-figure.js';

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
  const lastResources = useRef<{
    workspace: Options['workspace'];
    workspacePaths: Options['workspacePaths'];
    path: string;
    signature: string;
    colorScheme: SvgColorScheme | undefined;
    dependencies: readonly ExportResource[];
  }>(undefined);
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
  useEffect(() => {
    lastResources.current = undefined;
    return () => resources.clear();
  }, [workspace, resources]);

  useEffect(() => {
    if (!previewSnapshot || !/\.(?:md|qmd)$/i.test(previewSnapshot.path)) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        const refSignature = documentResourceReferences(previewSnapshot, workspacePaths ?? [])
          .map(({ reference, path }) => `${reference}\u0001${path}`)
          .join('\0');
        const cached = lastResources.current;
        const dependencies =
          cached &&
          cached.workspace === workspace &&
          cached.workspacePaths === workspacePaths &&
          cached.path === previewSnapshot.path &&
          cached.signature === refSignature &&
          cached.colorScheme === colorScheme
            ? cached.dependencies
            : await collectPreviewResources(
                workspace,
                previewSnapshot,
                resources,
                controller.signal,
                workspacePaths,
                colorScheme,
              );
        if (controller.signal.aborted) return;
        lastResources.current = {
          workspace,
          workspacePaths,
          path: previewSnapshot.path,
          signature: refSignature,
          colorScheme,
          dependencies,
        };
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
      })().catch((error: unknown) => {
        if (!controller.signal.aborted) reportError(error);
      });
    }, 16);
    return () => {
      window.clearTimeout(timer);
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
