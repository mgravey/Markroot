// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSvgFigurePath,
  normalizeSvgMarkup,
  parseSvgDimensions,
  prepareSvgForRasterization,
  renderSvgFigurePng,
  setPngDpi,
  svgBlobFromBytes,
  svgNeedsRasterizationForPdf,
  svgRasterizationMetrics,
} from './svg-figure.js';

// Minimal valid 1×1 PNG (no pHYs chunk) for testing PNG DPI injection.
const PNG_PIXEL = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (char) => char.charCodeAt(0),
);

function readPhysDpi(png: Uint8Array): { x: number; y: number; unit: number } | undefined {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  while (offset + 12 <= png.byteLength) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(png[offset + 4]!, png[offset + 5]!, png[offset + 6]!, png[offset + 7]!);
    if (type === 'pHYs') {
      return {
        x: view.getUint32(offset + 8),
        y: view.getUint32(offset + 12),
        unit: png[offset + 16]!,
      };
    }
    offset += 12 + length;
  }
  return undefined;
}

describe('SVG figure helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('recognizes local SVG figure paths case-insensitively', () => {
    expect(isSvgFigurePath('figures/plot.svg')).toBe(true);
    expect(isSvgFigurePath('figures/PLOT.SVG ')).toBe(true);
    expect(isSvgFigurePath('figures/plot.png')).toBe(false);
  });

  it('normalizes missing xmlns, UTF-8 BOM, and viewBox-only or percentage dimensions', () => {
    const bare = '\uFEFF<svg viewBox="0 0 400 200"><rect width="400" height="200"/></svg>';
    const normalized = normalizeSvgMarkup(bare);
    expect(normalized).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(normalized).toContain('width="400"');
    expect(normalized).toContain('height="200"');
    expect(normalized.startsWith('<svg')).toBe(true);

    const percent = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 640 320"></svg>';
    expect(normalizeSvgMarkup(percent)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320"></svg>',
    );

    const alreadyValid = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><circle r="10"/></svg>';
    expect(normalizeSvgMarkup(alreadyValid)).toBe(alreadyValid);
    expect(normalizeSvgMarkup('not svg')).toBe('not svg');
  });

  it('preserves untouched SVG bytes when normalization makes no change', async () => {
    const raw = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect/></svg>';
    const { blob, markup } = svgBlobFromBytes(new TextEncoder().encode(raw));
    expect(blob.type).toBe('image/svg+xml');
    expect(markup).toBe(raw);
    expect(await blob.text()).toBe(raw);
  });

  it('parses SVG dimensions across CSS length units and viewBox fallbacks', () => {
    expect(parseSvgDimensions('<svg width="460.8pt" height="345.6pt"></svg>')).toEqual({
      width: 614.4,
      height: 460.8,
    });
    expect(parseSvgDimensions('<svg width="2in" height="2.54cm"></svg>')).toEqual({ width: 192, height: 96 });
    expect(parseSvgDimensions('<svg width="25.4mm" height="1pc"></svg>')).toEqual({ width: 96, height: 16 });
    expect(parseSvgDimensions('<svg width="300" viewBox="0 0 600 300"></svg>')).toEqual({ width: 300, height: 150 });
    expect(parseSvgDimensions('<svg height="150" viewBox="0 0 600 300"></svg>')).toEqual({ width: 300, height: 150 });
    expect(parseSvgDimensions('<!-- <svg width="1" height="1"> --><svg viewBox="0,0,500,250"></svg>')).toEqual({
      width: 500,
      height: 250,
    });
    expect(parseSvgDimensions('<svg width="100%" height="100%"></svg>')).toBeUndefined();
    expect(parseSvgDimensions('<div></div>')).toBeUndefined();
  });

  it('detects when an SVG needs browser rasterization for Typst PDF export', () => {
    const pureVector = `<?xml version="1.0"?>
      <!-- generated from text plot -->
      <svg xmlns="http://www.w3.org/2000/svg" width="460.8pt" height="345.6pt" viewBox="0 0 460.8 345.6">
        <defs><style>.line { stroke: #111; }</style></defs>
        <path class="line" d="M0 0 L100 100"/>
      </svg>`;
    expect(svgNeedsRasterizationForPdf(pureVector)).toBe(false);

    expect(
      svgNeedsRasterizationForPdf(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><text x="10" y="20">Label</text></svg>',
      ),
    ).toBe(true);
    expect(
      svgNeedsRasterizationForPdf(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><foreignObject width="100" height="50"><div/></foreignObject></svg>',
      ),
    ).toBe(true);
    expect(
      svgNeedsRasterizationForPdf(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect fill="var(--accent)"/></svg>',
      ),
    ).toBe(true);
    expect(
      svgNeedsRasterizationForPdf(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><path stroke="currentColor"/></svg>',
      ),
    ).toBe(true);
    expect(
      svgNeedsRasterizationForPdf(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><rect width="10" height="10"/></svg>',
      ),
    ).toBe(true);
  });

  it('computes high-resolution rasterization metrics within safe canvas limits', () => {
    const scientific = svgRasterizationMetrics(614.4, 460.8);
    expect(scientific.width).toBe(3686);
    expect(scientific.height).toBe(2765);
    expect(scientific.dpi).toBeGreaterThanOrEqual(570);

    const small = svgRasterizationMetrics(200, 100);
    expect(small.width).toBe(2400);
    expect(small.height).toBe(1200);
    expect(small.dpi).toBe(1152);

    const large = svgRasterizationMetrics(5000, 4000);
    expect(large.width).toBeLessThanOrEqual(4096);
    expect(large.height).toBeLessThanOrEqual(4096);
    expect(large.width * large.height).toBeLessThanOrEqual(16_777_216);
  });

  it('injects viewBox and target pixel dimensions for direct high-res rasterization', () => {
    const noViewBox = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect/></svg>';
    const prepared = prepareSvgForRasterization(noViewBox, 2400, 1200);
    expect(prepared).toContain('viewBox="0 0 400 200"');
    expect(prepared).toContain('width="2400"');
    expect(prepared).toContain('height="1200"');

    const withViewBox =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="0 0 100 50"><rect/></svg>';
    const keptViewBox = prepareSvgForRasterization(withViewBox, 2400, 1200);
    expect(keptViewBox).toContain('viewBox="0 0 100 50"');
    expect(keptViewBox).toContain('width="2400"');
    expect(keptViewBox).toContain('height="1200"');
  });

  it('embeds and replaces a valid PNG pHYs DPI chunk', () => {
    const withDpi = setPngDpi(PNG_PIXEL, 576);
    const phys = readPhysDpi(withDpi);
    expect(phys).toEqual({ x: Math.round(576 / 0.0254), y: Math.round(576 / 0.0254), unit: 1 });

    const replaced = setPngDpi(withDpi, 300);
    expect(readPhysDpi(replaced)).toEqual({ x: Math.round(300 / 0.0254), y: Math.round(300 / 0.0254), unit: 1 });
    expect(replaced.byteLength).toBe(withDpi.byteLength);

    const notPng = new Uint8Array([1, 2, 3, 4]);
    expect(setPngDpi(notPng, 300)).toBe(notPng);
  });

  it('rasterizes an SVG blob to a high-resolution DPI-tagged PNG and caches by key', async () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const drawImage = vi.fn();
    let createdCanvas: { width: number; height: number } | undefined;

    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = vi.fn((blob: Blob) => {
          const url = `blob:svg-test-${createdUrls.length + 1}`;
          createdUrls.push(url);
          void blob;
          return url;
        });
        static override revokeObjectURL = vi.fn((url: string) => {
          revokedUrls.push(url);
        });
      },
    );
    vi.stubGlobal(
      'Image',
      class {
        decoding = '';
        naturalWidth = 200;
        naturalHeight = 100;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName === 'canvas') {
        const fakeCanvas = {
          width: 0,
          height: 0,
          getContext: () => ({
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage,
          }),
          toBlob: (callback: (blob: Blob | null) => void) => {
            callback(new Blob([PNG_PIXEL], { type: 'image/png' }));
          },
        };
        createdCanvas = fakeCanvas;
        return fakeCanvas as unknown as HTMLCanvasElement;
      }
      return createElement(tagName);
    });

    const svgBlob = new Blob(
      ['<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><text>Hi</text></svg>'],
      { type: 'image/svg+xml' },
    );
    const first = await renderSvgFigurePng(svgBlob, 'svg-test-1');
    const second = await renderSvgFigurePng(svgBlob, 'svg-test-1');

    expect(second).toBe(first);
    expect(first.type).toBe('image/png');
    expect(createdCanvas).toMatchObject({ width: 2400, height: 1200 });
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2400, 1200);
    expect(revokedUrls).toEqual(createdUrls);
    const dpi = readPhysDpi(new Uint8Array(await first.arrayBuffer()));
    expect(dpi).toEqual({ x: Math.round(576 / 0.0254), y: Math.round(576 / 0.0254), unit: 1 });
  });
});
