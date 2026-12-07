import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { MemoryWorkspace } from '@markroot/workspace';
import {
  animatedSvgMarkupForBlob,
  collectDocumentResources,
  collectPreviewResources,
  IMAGE_REFERENCE,
  PreviewResourceCache,
  PreviewUrlCache,
} from './document-resources.js';
import { parseExportOptions } from '@markroot/export';
import * as pdfPreview from './pdf-preview.js';
import * as svgFigure from './svg-figure.js';
import { deferred } from './hooks/hook-test-utils.js';

const snapshot = (source: string) => new DocumentSession(workspacePath('docs/a.md'), source).snapshot();

describe('preview resources', () => {
  it('lets a newer render reuse a delayed image read after the initiating render is cancelled', async () => {
    const workspace = new MemoryWorkspace({ 'docs/x.png': 'one' });
    const cache = new PreviewResourceCache();
    const controller = new AbortController();
    const started = deferred();
    const gate = deferred<Uint8Array>();
    const read = vi.spyOn(workspace, 'readBytes').mockImplementation(() => {
      started.resolve();
      return gate.promise;
    });
    const first = collectPreviewResources(workspace, snapshot('![x](x.png)'), cache, controller.signal);
    const cancelled = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await started.promise;
    controller.abort();
    await cancelled; // Cancellation does not wait for the shared filesystem read to finish.
    const second = collectPreviewResources(workspace, snapshot('![x](x.png) edited'), cache);
    gate.resolve(new TextEncoder().encode('one'));
    const resources = await second;
    expect(resources).toHaveLength(1);
    expect(await (resources[0]!.content as Blob).text()).toBe('one');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('retries a delayed image read rejected with AbortError on the next render', async () => {
    const workspace = new MemoryWorkspace({ 'docs/x.png': 'one' });
    const cache = new PreviewResourceCache();
    const gate = deferred<Uint8Array>();
    const started = deferred();
    const read = vi.spyOn(workspace, 'readBytes').mockImplementationOnce(() => {
      started.resolve();
      return gate.promise;
    });
    const first = collectPreviewResources(workspace, snapshot('![x](x.png)'), cache);
    await started.promise;
    gate.reject(new DOMException('Interrupted read', 'AbortError'));
    expect(await first).toEqual([]);
    expect(await collectPreviewResources(workspace, snapshot('![x](x.png)'), cache)).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('matches wrapped and titled image references', () => {
    const refs = [...'![a](x.png) ![b [c]](<my img.png> "t")'.matchAll(IMAGE_REFERENCE)].map((match) => match[1]);
    expect(refs).toEqual(['x.png', '<my img.png>']);
  });

  it('reuses blobs across renders until the file version changes, and drops unused entries', async () => {
    const workspace = new MemoryWorkspace({ 'docs/x.png': 'one', 'docs/y.png': 'two' });
    const read = vi.spyOn(workspace, 'readBytes');
    const cache = new PreviewResourceCache();
    const first = await collectPreviewResources(workspace, snapshot('![x](x.png) ![y](y.png)'), cache);
    const second = await collectPreviewResources(workspace, snapshot('![x](x.png) ![y](y.png) edit'), cache);
    expect(read).toHaveBeenCalledTimes(2);
    expect(second[0]!.content).toBe(first[0]!.content);
    await workspace.writeFile(workspacePath('docs/x.png'), 'changed');
    const third = await collectPreviewResources(workspace, snapshot('![x](x.png)'), cache);
    expect(read).toHaveBeenCalledTimes(3);
    expect(await (third[0]!.content as Blob).text()).toBe('changed');
    expect(cache.size).toBe(1);
  });

  it('rethrows when the render is cancelled instead of swallowing the abort', async () => {
    const workspace = new MemoryWorkspace({ 'docs/x.png': 'one' });
    const controller = new AbortController();
    vi.spyOn(workspace, 'stat').mockImplementation(async () => {
      controller.abort();
      throw new Error('stat failed');
    });
    await expect(
      collectPreviewResources(workspace, snapshot('![x](x.png)'), new PreviewResourceCache(), controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('skips missing files without failing the preview', async () => {
    const resources = await collectPreviewResources(
      new MemoryWorkspace(),
      snapshot('![x](missing.png) ![r](https://x/y.png)'),
      new PreviewResourceCache(),
    );
    expect(resources).toEqual([]);
  });
});

describe('preview URL leases', () => {
  it('reuses a URL while artifacts overlap, revoking only after the last artifact releases it', async () => {
    const { PreviewUrlCache } = await import('./document-resources.js');
    const create = vi.spyOn(URL, 'createObjectURL');
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    const urls = new PreviewUrlCache();
    const workspace = new MemoryWorkspace({ 'docs/x.png': 'old' });
    const blobs = new PreviewResourceCache();
    const firstResources = await collectPreviewResources(workspace, snapshot('![x](x.png)'), blobs);
    const first = urls.acquire(firstResources);
    const second = urls.acquire(await collectPreviewResources(workspace, snapshot('![x](x.png) edit'), blobs));
    const oldUrl = first.dependencies[0]!.objectUrl;
    expect(second.dependencies[0]!.objectUrl).toBe(oldUrl);
    expect(create).toHaveBeenCalledTimes(1);
    first.release();
    expect(revoke).not.toHaveBeenCalled();
    await workspace.writeFile(workspacePath('docs/x.png'), 'new');
    const third = urls.acquire(await collectPreviewResources(workspace, snapshot('![x](x.png)'), blobs));
    expect(third.dependencies[0]!.objectUrl).not.toBe(oldUrl);
    blobs.clear(); // Folder replacement cannot invalidate HTML that is still mounted.
    expect(revoke).not.toHaveBeenCalled();
    second.release();
    expect(revoke).toHaveBeenCalledWith(oldUrl);
    third.release();
    third.release();
    expect(revoke).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it('stops after stat when abort arrives before the next image read', async () => {
    const workspace = new MemoryWorkspace({ 'docs/x.png': 'one', 'docs/y.png': 'two' });
    const controller = new AbortController();
    const stat = workspace.stat.bind(workspace);
    const read = vi.spyOn(workspace, 'readBytes');
    vi.spyOn(workspace, 'stat').mockImplementation(async (...args) => {
      const result = await stat(...args);
      controller.abort();
      return result;
    });
    await expect(
      collectPreviewResources(
        workspace,
        snapshot('![x](x.png) ![y](y.png)'),
        new PreviewResourceCache(),
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).not.toHaveBeenCalled();
  });
});

it('loads statically resolved chunk figures beside a nested document using knitr root.dir', async () => {
  const workspace = new MemoryWorkspace({ 'figures/signal.png': 'plot', 'figures/overview.pdf': 'not a real pdf' });
  const doc = new DocumentSession(
    workspacePath('paper/report.qmd'),
    '---\nexecute: {echo: false}\nknitr:\n  opts_knit: {root.dir: ".."}\n---\n```{r fig-signal}\nfig("signal")\n```\n```{r fig-overview}\nknitr::include_graphics("figures/overview.pdf")\n```',
  ).snapshot();
  const rasterize = vi
    .spyOn(pdfPreview, 'renderPdfFigurePreview')
    .mockResolvedValue(new Blob(['rasterized page'], { type: 'image/png' }));
  try {
    const cache = new PreviewResourceCache();
    const paths = ['figures/signal.png', 'figures/overview.pdf'];
    const resources = await collectPreviewResources(workspace, doc, cache, undefined, paths);
    expect(resources.map((resource) => resource.path)).toEqual(['../figures/signal.png', '../figures/overview.pdf']);
    expect(await (resources[0]!.content as Blob).text()).toBe('plot');
    expect((resources[1]!.content as Blob).type).toBe('image/png');
    expect(await (resources[1]!.content as Blob).text()).toBe('rasterized page');
    await collectPreviewResources(workspace, doc, cache, undefined, paths);
    expect(rasterize).toHaveBeenCalledTimes(1);
  } finally {
    rasterize.mockRestore();
  }
});

describe('SVG figure resources', () => {
  const pureVectorSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200"><path d="M0 0 L400 200"/></svg>';
  const textSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 400 200"><text x="10" y="30">Label</text></svg>';
  const missingXmlnsSvg = '<svg viewBox="0 0 200 100"><rect width="200" height="100"/></svg>';

  it('normalizes SVG figures missing xmlns in preview resources', async () => {
    const workspace = new MemoryWorkspace({ 'docs/plot.svg': missingXmlnsSvg });
    const resources = await collectPreviewResources(
      workspace,
      snapshot('![Plot](plot.svg)'),
      new PreviewResourceCache(),
    );
    expect(resources).toHaveLength(1);
    const blob = resources[0]!.content as Blob;
    expect(blob.type).toBe('image/svg+xml');
    expect(await blob.text()).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it('keeps native vector SVG for HTML and pure-vector PDF, and converts to high-res PNG for DOCX and text SVGs in PDF', async () => {
    const workspace = new MemoryWorkspace({
      'docs/vector.svg': pureVectorSvg,
      'docs/labeled.svg': textSvg,
    });
    const doc = snapshot('![Vector](vector.svg)\n\n![Labeled](labeled.svg)');
    const options = parseExportOptions(doc.source);
    const rasterize = vi
      .spyOn(svgFigure, 'renderSvgFigurePng')
      .mockResolvedValue(new Blob(['hr-png'], { type: 'image/png' }));
    try {
      const htmlResources = await collectDocumentResources(workspace, doc, 'html', options);
      expect(htmlResources.map((item) => (item.content as Blob).type)).toEqual(['image/svg+xml', 'image/svg+xml']);
      expect(rasterize).not.toHaveBeenCalled();

      const pdfResources = await collectDocumentResources(workspace, doc, 'pdf', options);
      expect(pdfResources.map((item) => (item.content as Blob).type)).toEqual(['image/svg+xml', 'image/png']);
      expect(rasterize).toHaveBeenCalledTimes(1);

      const docxResources = await collectDocumentResources(workspace, doc, 'docx', options);
      expect(docxResources.map((item) => (item.content as Blob).type)).toEqual(['image/png', 'image/png']);
      expect(rasterize).toHaveBeenCalledTimes(3);
    } finally {
      rasterize.mockRestore();
    }
  });

  it('falls back to native SVG in PDF export if browser rasterization fails', async () => {
    const workspace = new MemoryWorkspace({ 'docs/labeled.svg': textSvg });
    const doc = snapshot('![Labeled](labeled.svg)');
    const options = parseExportOptions(doc.source);
    const rasterize = vi.spyOn(svgFigure, 'renderSvgFigurePng').mockRejectedValue(new Error('canvas unavailable'));
    try {
      const pdfResources = await collectDocumentResources(workspace, doc, 'pdf', options);
      expect(pdfResources).toHaveLength(1);
      expect((pdfResources[0]!.content as Blob).type).toBe('image/svg+xml');
    } finally {
      rasterize.mockRestore();
    }
  });

  it('registers only animated SVGs for preview playback controls and adapts static themed SVGs to viewer color scheme', async () => {
    const animatedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><style>@keyframes k { to { opacity: 1; } } .a { animation: k 1s 1 both; }</style><rect class="a"/></svg>`;
    const themedStaticSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><style>text { fill: #202124; } @media screen and (prefers-color-scheme: dark) { text { fill: #f5f5f5; } }</style><text>T</text></svg>`;
    const workspace = new MemoryWorkspace({
      'docs/anim.svg': animatedSvg,
      'docs/themed.svg': themedStaticSvg,
    });
    const cache = new PreviewResourceCache();
    const doc = snapshot('![A](anim.svg)\n\n![T](themed.svg)');

    const lightResources = await collectPreviewResources(workspace, doc, cache, undefined, [], 'light');
    const darkResources = await collectPreviewResources(workspace, doc, cache, undefined, [], 'dark');

    // Animated SVG keeps the exact same blob across theme toggles so playback is never restarted.
    expect(darkResources[0]!.content).toBe(lightResources[0]!.content);
    expect(animatedSvgMarkupForBlob(lightResources[0]!.content as Blob)).toContain('@keyframes k');
    expect(animatedSvgMarkupForBlob(lightResources[1]!.content as Blob)).toBeUndefined();

    // Static themed SVG adapts to light vs dark viewer scheme.
    expect(await (lightResources[1]!.content as Blob).text()).not.toContain('#f5f5f5');
    expect(await (darkResources[1]!.content as Blob).text()).toContain('#f5f5f5');

    // PreviewUrlCache exposes animatedSvgs keyed by objectUrl.
    const urls = new PreviewUrlCache();
    const lease = urls.acquire(darkResources);
    try {
      expect(lease.animatedSvgs.size).toBe(1);
      expect(lease.animatedSvgs.get(lease.dependencies[0]!.objectUrl)).toContain('@keyframes k');
      expect(lease.animatedSvgs.has(lease.dependencies[1]!.objectUrl)).toBe(false);
    } finally {
      lease.release();
    }
  });

  it('rasterizes animated SVGs for PDF export and strips dark media queries from pure-vector PDF SVGs', async () => {
    const animatedSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><style>@keyframes k { to { opacity: 1; } } .a { animation: k 1s 1 both; }</style><rect class="a"/></svg>`;
    const themedVectorSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><style>.axis { stroke: #202124; } @media screen and (prefers-color-scheme: dark) { .axis { stroke: #dedede; } }</style><path class="axis" d="M0 0L100 100"/></svg>`;
    const workspace = new MemoryWorkspace({
      'docs/anim.svg': animatedSvg,
      'docs/vec.svg': themedVectorSvg,
    });
    const doc = snapshot('![A](anim.svg)\n\n![V](vec.svg)');
    const options = parseExportOptions(doc.source);
    const rasterize = vi
      .spyOn(svgFigure, 'renderSvgFigurePng')
      .mockResolvedValue(new Blob(['finished-png'], { type: 'image/png' }));
    try {
      const pdfResources = await collectDocumentResources(workspace, doc, 'pdf', options);
      expect(pdfResources.map((item) => (item.content as Blob).type)).toEqual(['image/png', 'image/svg+xml']);
      expect(rasterize).toHaveBeenCalledTimes(1);
      expect(await (pdfResources[1]!.content as Blob).text()).not.toContain('#dedede');
    } finally {
      rasterize.mockRestore();
    }
  });
});
