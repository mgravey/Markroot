import { resolveWorkspaceReference, throwIfAborted, type OperationContext, type WorkspacePath } from '@markroot/core';
import { documentResourceReferences, IMAGE_REFERENCE, type DocumentResourceReference } from '@markroot/rendering';
import type { DocumentSnapshot } from '@markroot/document';
import type { ExportFormat, ExportResource, parseExportOptions } from '@markroot/export';
import type { GuardedWorkspace } from '@markroot/workspace';
import { isPdfFigurePath, renderPdfFigurePreview } from './pdf-preview.js';
import {
  applySvgColorScheme,
  applySvgPrintMedia,
  isAnimatedSvg,
  isSvgFigurePath,
  renderSvgFigurePng,
  svgBlobFromBytes,
  svgNeedsRasterizationForPdf,
  type SvgColorScheme,
} from './svg-figure.js';

const animatedSvgMarkups = new WeakMap<Blob, string>();
const staticSvgMeta = new WeakMap<Blob, { readonly markup: string; themed: Partial<Record<SvgColorScheme, Blob>> }>();

/** Returns the normalized SVG markup when `blob` is an animated local SVG figure. */
export function animatedSvgMarkupForBlob(blob: Blob): string | undefined {
  return animatedSvgMarkups.get(blob);
}

function themedStaticSvgBlob(blob: Blob, colorScheme: SvgColorScheme): Blob {
  const meta = staticSvgMeta.get(blob);
  if (!meta) return blob;
  const cached = meta.themed[colorScheme];
  if (cached) return cached;
  const themed = applySvgColorScheme(meta.markup, colorScheme);
  const result = themed === meta.markup ? blob : new Blob([themed], { type: 'image/svg+xml' });
  meta.themed[colorScheme] = result;
  return result;
}

export { IMAGE_REFERENCE } from '@markroot/rendering';
const NON_LOCAL_REFERENCE = /^(?:https?:|data:|blob:|#)/i;

/**
 * Remembers preview blobs by path and file version so debounced re-renders neither re-read images
 * nor re-rasterize PDF figures. Entries not used by the latest collection are dropped. The cache
 * holds Blobs. PreviewUrlCache manages the corresponding URLs across overlapping artifacts.
 */
export class PreviewResourceCache {
  private entries = new Map<string, { readonly version: string; readonly content: Promise<Blob>; checkedAt: number }>();
  private used = new Set<string>();

  /** While typing, skip the metadata lookup only for files checked within the last polling interval. */
  recent(path: WorkspacePath, maxAgeMs: number): Promise<Blob> | undefined {
    const cached = this.entries.get(path);
    if (!cached || performance.now() - cached.checkedAt >= maxAgeMs) return;
    this.used.add(path);
    return cached.content;
  }

  get(path: WorkspacePath, version: string, load: () => Promise<Blob>): Promise<Blob> {
    this.used.add(path);
    const cached = this.entries.get(path);
    const checkedAt = performance.now();
    if (cached?.version === version) {
      cached.checkedAt = checkedAt;
      return cached.content;
    }
    const content = load();
    this.entries.set(path, { version, content, checkedAt });
    // Failed loads are retried by the next render instead of being cached.
    content.catch(() => {
      if (this.entries.get(path)?.content === content) this.entries.delete(path);
    });
    return content;
  }

  /** Starts a collection pass; `finish` evicts every path the pass did not request. */
  begin(): void {
    this.used = new Set();
  }
  finish(): void {
    for (const path of [...this.entries.keys()]) if (!this.used.has(path)) this.entries.delete(path);
  }
  clear(): void {
    this.entries.clear();
    this.used.clear();
  }
  get size(): number {
    return this.entries.size;
  }
}

/** Leases keep shared URLs alive until every rendered artifact using them has left the DOM. */
export class PreviewUrlCache {
  private entries = new Map<Blob, { url: string; references: number }>();

  acquire(resources: readonly ExportResource[]) {
    const held: Blob[] = [];
    const animatedSvgs = new Map<string, string>();
    const dependencies = resources.map((resource) => {
      const blob = resource.content instanceof Blob ? resource.content : new Blob([resource.content]);
      let entry = this.entries.get(blob);
      if (!entry) {
        entry = { url: URL.createObjectURL(blob), references: 0 };
        this.entries.set(blob, entry);
      }
      entry.references += 1;
      held.push(blob);
      const animatedMarkup = animatedSvgMarkups.get(blob);
      if (animatedMarkup !== undefined) animatedSvgs.set(entry.url, animatedMarkup);
      return { ...resource, objectUrl: entry.url };
    });
    let released = false;
    return {
      dependencies,
      animatedSvgs: animatedSvgs as ReadonlyMap<string, string>,
      release: () => {
        if (released) return;
        released = true;
        for (const blob of held) {
          const entry = this.entries.get(blob)!;
          if (--entry.references === 0) {
            URL.revokeObjectURL(entry.url);
            this.entries.delete(blob);
          }
        }
      },
    };
  }
}

export async function collectPreviewResources(
  workspace: GuardedWorkspace | undefined,
  snapshot: DocumentSnapshot,
  cache: PreviewResourceCache,
  signal?: AbortSignal,
  workspacePaths: readonly string[] = [],
  colorScheme?: SvgColorScheme,
): Promise<readonly ExportResource[]> {
  if (!workspace) return [];
  return loadPreviewResources(
    workspace,
    documentResourceReferences(snapshot, workspacePaths),
    cache,
    signal,
    colorScheme,
  );
}

/** Recheck the resolved paths without parsing the manuscript again on each file check. */
export async function loadPreviewResources(
  workspace: GuardedWorkspace,
  references: readonly DocumentResourceReference[],
  cache: PreviewResourceCache,
  signal?: AbortSignal,
  colorScheme?: SvgColorScheme,
  maxAgeMs = 0,
): Promise<readonly ExportResource[]> {
  const resources: ExportResource[] = [];
  const context = signal ? { signal } : undefined;
  throwIfAborted(context);
  cache.begin();
  for (const { reference, path } of references) {
    throwIfAborted(context);
    try {
      const isSvg = isSvgFigurePath(path);
      let pending = cache.recent(path, maxAgeMs);
      if (!pending) {
        const stat = await workspace.stat(path, context);
        throwIfAborted(context);
        if (stat.kind !== 'file') continue;
        const version = stat.version ?? `${stat.modifiedAt ?? 'unknown'}:${stat.size}`;
        pending = cache.get(path, version, async () => {
          const bytes = await workspace.readBytes(path);
          if (isSvg) {
            const { blob, markup } = svgBlobFromBytes(bytes);
            if (isAnimatedSvg(markup)) {
              // Animated SVGs are mounted in Preview's Shadow DOM and adapt their theme live without remounting.
              animatedSvgMarkups.set(blob, markup);
            } else {
              staticSvgMeta.set(blob, { markup, themed: {} });
            }
            return blob;
          }
          const localFile = new Blob([bytes.slice()], { type: mediaTypeForPath(path) });
          if (!isPdfFigurePath(path)) return localFile;
          try {
            return await renderPdfFigurePreview(localFile, `${path}:${version}`);
          } catch {
            return localFile; /* the viewer presents its normal image-unavailable fallback */
          }
        });
      }
      // Cached work can outlive the render that started it. Only the consumer's wait is abortable.
      const baseContent = await abortable(pending, signal);
      const content = isSvg && colorScheme ? themedStaticSvgBlob(baseContent, colorScheme) : baseContent;
      throwIfAborted(context);
      resources.push({ path: reference, content });
    } catch (error) {
      // A cancelled render must stop here; other failures keep the unresolved path and renderer warnings.
      if (signal?.aborted) throw signal.reason ?? error;
    }
  }
  if (!signal?.aborted) cache.finish();
  return resources;
}

export async function collectDocumentResources(
  workspace: GuardedWorkspace,
  snapshot: DocumentSnapshot,
  format: ExportFormat,
  exportOptions: ReturnType<typeof parseExportOptions>,
  context?: OperationContext,
): Promise<readonly ExportResource[]> {
  const sourceReferences = new Set<string>();
  for (const match of snapshot.source.matchAll(IMAGE_REFERENCE)) sourceReferences.add(unwrapReference(match[1]!));
  for (const match of snapshot.source.matchAll(/\b(?:bibliography|csl|reference-doc)\s*:\s*["']?([^\s"']+)/gi))
    sourceReferences.add(unwrapReference(match[1]!));
  for (const reference of [
    exportOptions.referenceDocx,
    exportOptions.htmlTemplate,
    exportOptions.typstTemplate,
    ...exportOptions.htmlCss,
    ...exportOptions.typstTemplatePartials,
  ]) {
    if (reference) sourceReferences.add(reference);
  }
  const localReferences = [...sourceReferences].filter((reference) => !NON_LOCAL_REFERENCE.test(reference));
  const resources: ExportResource[] = [];
  const added = new Set<string>();
  const add = async (reference: string, path: WorkspacePath) => {
    if (added.has(reference)) return;
    throwIfAborted(context);
    const stat = await workspace.stat(path, context);
    if (stat.kind !== 'file') return;
    const bytes = await workspace.readBytes(path, context);
    const version = stat.version ?? `${stat.modifiedAt ?? 'unknown'}:${stat.size}`;
    let content: Blob;
    if (isSvgFigurePath(path)) {
      const { blob, markup } = svgBlobFromBytes(bytes);
      const printBlob = () => {
        const printed = applySvgPrintMedia(markup);
        return printed === markup ? blob : new Blob([printed], { type: 'image/svg+xml' });
      };
      if (format === 'docx') {
        content = await abortable(renderSvgFigurePng(blob, `export:${path}:${version}`), context?.signal);
      } else if (format === 'pdf' && svgNeedsRasterizationForPdf(markup)) {
        try {
          content = await abortable(renderSvgFigurePng(blob, `export:${path}:${version}`), context?.signal);
        } catch (error) {
          if (context?.signal?.aborted) throw context.signal.reason ?? error;
          content = printBlob();
        }
      } else if (format === 'pdf') {
        content = printBlob();
      } else {
        content = blob;
      }
    } else {
      const localFile = new Blob([bytes.slice()], { type: mediaTypeForPath(path) });
      content =
        format !== 'pdf' && isPdfFigurePath(path)
          ? await abortable(renderPdfFigurePreview(localFile, `export:${path}:${version}`), context?.signal)
          : localFile;
    }
    throwIfAborted(context);
    resources.push({ path: reference, content });
    added.add(reference);
  };
  if (!localReferences.length)
    context?.onProgress?.({ phase: 'resources', completed: 0, total: 0, message: 'No local resources to collect' });
  for (const [index, reference] of localReferences.entries()) {
    context?.onProgress?.({
      phase: 'resources',
      completed: index,
      total: localReferences.length,
      message: `Reading resource ${index + 1} of ${localReferences.length}: ${reference}`,
    });
    try {
      await add(reference, resolveWorkspaceReference(snapshot.path, reference));
    } catch {
      throwIfAborted(context); /* unresolved dependencies are reported by Pandoc */
    }
  }
  return resources;
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  throwIfAborted({ signal });
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException('Export cancelled.', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

function unwrapReference(reference: string): string {
  return reference.trim().replace(/^<([\s\S]*)>$/, '$1');
}
export function mediaTypeForPath(path: string): string {
  const extension = path.split('.').at(-1)?.toLowerCase();
  return (
    (
      {
        avif: 'image/avif',
        gif: 'image/gif',
        jpeg: 'image/jpeg',
        jpg: 'image/jpeg',
        pdf: 'application/pdf',
        png: 'image/png',
        svg: 'image/svg+xml',
        webp: 'image/webp',
        bib: 'text/plain',
        bibtex: 'text/plain',
        csl: 'application/xml',
        yaml: 'application/yaml',
        yml: 'application/yaml',
      } as Record<string, string>
    )[extension ?? ''] ?? 'application/octet-stream'
  );
}
