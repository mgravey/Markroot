const MAX_RASTERIZED = 16;
const MAX_EDGE = 4_096;
const MAX_PIXELS = 16_777_216;
const PREFERRED_SCALE = 6;
const TARGET_LONG_EDGE = 2_400;
const MAX_SCALE = 16;
const DEFAULT_FALLBACK_WIDTH = 800;
const DEFAULT_FALLBACK_HEIGHT = 600;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;

const rasterCache = new Map<string, Promise<Blob>>();
const utf8Decoder = new TextDecoder();

export interface SvgDimensions {
  readonly width: number;
  readonly height: number;
}

export interface SvgRasterizationMetrics extends SvgDimensions {
  readonly scale: number;
  readonly dpi: number;
}

export function isSvgFigurePath(path: string): boolean {
  return /\.svg$/i.test(path.trim());
}

/**
 * Decodes local SVG bytes and fixes missing `xmlns` or percentage-only root dimensions
 * so browser `<img>` elements and HTML/Typst exports display them reliably.
 */
export function svgBlobFromBytes(bytes: Uint8Array): { readonly blob: Blob; readonly markup: string } {
  const raw = utf8Decoder.decode(bytes);
  const markup = normalizeSvgMarkup(raw);
  const blob =
    markup === raw
      ? new Blob([bytes.slice()], { type: 'image/svg+xml' })
      : new Blob([markup], { type: 'image/svg+xml' });
  return { blob, markup };
}

/**
 * Ensures an SVG root carries the SVG namespace and finite intrinsic dimensions when a
 * `viewBox` is available, without altering already self-contained SVGs.
 */
export function normalizeSvgMarkup(svg: string): string {
  const stripped = svg.replace(/^\uFEFF/, '');
  const open = findSvgOpenTag(stripped);
  if (!open) return stripped;
  let tag = open.tag;
  if (!/\bxmlns\s*=/i.test(tag)) {
    tag = insertSvgAttribute(tag, 'xmlns', 'http://www.w3.org/2000/svg');
  }
  const viewBox = parseViewBox(readSvgAttribute(tag, 'viewBox'));
  if (viewBox) {
    const width = parseSvgLength(readSvgAttribute(tag, 'width'));
    const height = parseSvgLength(readSvgAttribute(tag, 'height'));
    if (width === undefined || height === undefined) {
      const resolved = resolveDimensions(width, height, viewBox);
      if (resolved) {
        tag = upsertSvgAttribute(tag, 'width', formatNumber(resolved.width));
        tag = upsertSvgAttribute(tag, 'height', formatNumber(resolved.height));
      }
    }
  }
  if (tag === open.tag) return stripped;
  return `${stripped.slice(0, open.start)}${tag}${stripped.slice(open.end)}`;
}

/**
 * Typst embeds pure-vector SVGs natively in PDF, but its offline WASM build has only one
 * bundled font and ignores HTML/CSS features such as `<foreignObject>` and `var()`.
 * Returns `true` when browser-side high-resolution rasterization is needed to preserve
 * text labels, fonts, or styling faithfully.
 */
export function svgNeedsRasterizationForPdf(svg: string): boolean {
  const stripped = svg.replace(/<!--[\s\S]*?-->/g, '');
  if (!findSvgOpenTag(stripped) || !parseSvgDimensions(stripped)) return true;
  return (
    /<\s*(?:[a-z][\w.-]*:)?(?:text|tspan|textPath|foreignObject)\b/i.test(stripped) ||
    /\b(?:var|calc|color-mix)\s*\(/i.test(stripped) ||
    /\bcurrentColor\b/i.test(stripped) ||
    /@(?:font-face|import)\b/i.test(stripped) ||
    /\b(?:mix-blend-mode|backdrop-filter)\s*:/i.test(stripped) ||
    /data:image\/(?:webp|avif)\b/i.test(stripped)
  );
}

/** Parses intrinsic SVG dimensions in CSS pixels (96 DPI) from root attributes. */
export function parseSvgDimensions(svg: string): SvgDimensions | undefined {
  const open = findSvgOpenTag(svg);
  if (!open) return undefined;
  const width = parseSvgLength(readSvgAttribute(open.tag, 'width'));
  const height = parseSvgLength(readSvgAttribute(open.tag, 'height'));
  const viewBox = parseViewBox(readSvgAttribute(open.tag, 'viewBox'));
  return resolveDimensions(width, height, viewBox);
}

/** Chooses high-resolution pixel dimensions and matching PNG DPI within safe canvas bounds. */
export function svgRasterizationMetrics(width: number, height: number): SvgRasterizationMetrics {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  const longEdge = Math.max(safeWidth, safeHeight);
  const desired = Math.min(MAX_SCALE, Math.max(PREFERRED_SCALE, TARGET_LONG_EDGE / longEdge));
  const maxByEdge = MAX_EDGE / longEdge;
  const maxByArea = Math.sqrt(MAX_PIXELS / (safeWidth * safeHeight));
  const scale = Math.min(desired, maxByEdge, maxByArea);
  const pixelWidth = Math.max(1, Math.round(safeWidth * scale));
  const pixelHeight = Math.max(1, Math.round(safeHeight * scale));
  const effectiveScale = pixelWidth / safeWidth;
  return {
    width: pixelWidth,
    height: pixelHeight,
    scale: effectiveScale,
    dpi: Math.max(72, Math.round(96 * effectiveScale)),
  };
}

/**
 * Sets explicit high-resolution pixel dimensions on the SVG root (adding a `viewBox` if
 * absent) so the browser rasterizes vectors directly at target resolution instead of
 * upscaling a low-res bitmap.
 */
export function prepareSvgForRasterization(svg: string, targetWidth: number, targetHeight: number): string {
  const normalized = normalizeSvgMarkup(svg);
  const open = findSvgOpenTag(normalized);
  if (!open) return normalized;
  let tag = open.tag;
  const existingViewBox = parseViewBox(readSvgAttribute(tag, 'viewBox'));
  if (!existingViewBox) {
    const base = parseSvgDimensions(normalized);
    if (base) {
      tag = insertSvgAttribute(tag, 'viewBox', `0 0 ${formatNumber(base.width)} ${formatNumber(base.height)}`);
    }
  }
  tag = upsertSvgAttribute(tag, 'width', String(targetWidth));
  tag = upsertSvgAttribute(tag, 'height', String(targetHeight));
  return `${normalized.slice(0, open.start)}${tag}${normalized.slice(open.end)}`;
}

/** Renders a local SVG figure to a high-resolution PNG with DPI metadata in the browser. */
export function renderSvgFigurePng(svg: Blob, cacheKey: string): Promise<Blob> {
  const cached = rasterCache.get(cacheKey);
  if (cached) return cached;
  const rendered = rasterizeSvgBlob(svg);
  rasterCache.set(cacheKey, rendered);
  while (rasterCache.size > MAX_RASTERIZED) rasterCache.delete(rasterCache.keys().next().value!);
  void rendered.catch(() => {
    if (rasterCache.get(cacheKey) === rendered) rasterCache.delete(cacheKey);
  });
  return rendered;
}

async function rasterizeSvgBlob(svgBlob: Blob): Promise<Blob> {
  const normalized = normalizeSvgMarkup(await svgBlob.text());
  let base = parseSvgDimensions(normalized);
  let targetMarkup = normalized;
  let metrics: SvgRasterizationMetrics;
  let image: HTMLImageElement;

  if (base) {
    metrics = svgRasterizationMetrics(base.width, base.height);
    targetMarkup = prepareSvgForRasterization(normalized, metrics.width, metrics.height);
    image = await loadSvgImage(targetMarkup);
  } else {
    const probe = await loadSvgImage(normalized);
    base = {
      width: probe.naturalWidth > 0 ? probe.naturalWidth : DEFAULT_FALLBACK_WIDTH,
      height: probe.naturalHeight > 0 ? probe.naturalHeight : DEFAULT_FALLBACK_HEIGHT,
    };
    metrics = svgRasterizationMetrics(base.width, base.height);
    targetMarkup = prepareSvgForRasterization(normalized, metrics.width, metrics.height);
    image = targetMarkup === normalized ? probe : await loadSvgImage(targetMarkup);
  }

  const canvas = window.document.createElement('canvas');
  canvas.width = metrics.width;
  canvas.height = metrics.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas rendering is unavailable for this SVG figure.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, metrics.width, metrics.height);
  const rawPng = await canvasToPng(canvas);
  const bytes = new Uint8Array(await rawPng.arrayBuffer());
  const withDpi = setPngDpi(bytes, metrics.dpi);
  return new Blob([withDpi.slice()], { type: 'image/png' });
}

function loadSvgImage(markup: string): Promise<HTMLImageElement> {
  const blob = new Blob([markup], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The SVG figure could not be decoded by the browser.'));
    };
    image.src = url;
  });
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The SVG figure could not be converted to PNG.'))),
      'image/png',
    ),
  );
}

/**
 * Inserts or replaces a PNG `pHYs` chunk encoding `dpi` (pixels per meter) so Word (DOCX)
 * and Typst (PDF) preserve physical figure dimensions at high pixel density.
 */
export function setPngDpi(png: Uint8Array, dpi: number): Uint8Array {
  if (png.byteLength < 33 || !PNG_SIGNATURE.every((byte, index) => png[index] === byte)) return png;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Uint8Array[] = [png.subarray(0, 8)];
  const phys = createPhysChunk(dpi);
  let inserted = false;
  let offset = 8;
  while (offset + 12 <= png.byteLength) {
    const length = view.getUint32(offset);
    const end = offset + 12 + length;
    if (end > png.byteLength) return png;
    const type = String.fromCharCode(png[offset + 4]!, png[offset + 5]!, png[offset + 6]!, png[offset + 7]!);
    if (type !== 'pHYs') {
      chunks.push(png.subarray(offset, end));
      if (type === 'IHDR' && !inserted) {
        chunks.push(phys);
        inserted = true;
      }
    }
    offset = end;
    if (type === 'IEND') break;
  }
  if (!inserted) return png;
  const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const output = new Uint8Array(total);
  let cursor = 0;
  for (const part of chunks) {
    output.set(part, cursor);
    cursor += part.byteLength;
  }
  return output;
}

function createPhysChunk(dpi: number): Uint8Array {
  const ppm = Math.max(1, Math.round(dpi / 0.0254));
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk[4] = 0x70; // 'p'
  chunk[5] = 0x48; // 'H'
  chunk[6] = 0x59; // 'Y'
  chunk[7] = 0x73; // 's'
  view.setUint32(8, ppm);
  view.setUint32(12, ppm);
  chunk[16] = 1; // meters
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  return chunk;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    crc ^= bytes[index]!;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function findSvgOpenTag(
  svg: string,
): { readonly start: number; readonly end: number; readonly tag: string } | undefined {
  for (const match of svg.matchAll(/<!--[\s\S]*?-->|(<svg(?=[\s/>])[^>]*>)/gi)) {
    if (match[1] !== undefined) return { start: match.index, end: match.index + match[1].length, tag: match[1] };
  }
  return undefined;
}

function readSvgAttribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|[\\s/])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return match?.[1] ?? match?.[2];
}

function insertSvgAttribute(tag: string, name: string, value: string): string {
  const suffix = tag.endsWith('/>') ? '/>' : '>';
  return `${tag.slice(0, -suffix.length)} ${name}="${value}"${suffix}`;
}

function upsertSvgAttribute(tag: string, name: string, value: string): string {
  const existing = new RegExp(`((?:^|[\\s/])${name}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, 'i');
  if (existing.test(tag)) return tag.replace(existing, `$1"${value}"`);
  return insertSvgAttribute(tag, name, value);
}

function parseSvgLength(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|pt|pc|in|cm|mm|q)?\s*$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = (match[2] ?? 'px').toLowerCase();
  const factor = (
    {
      px: 1,
      pt: 96 / 72,
      pc: 16,
      in: 96,
      cm: 96 / 2.54,
      mm: 96 / 25.4,
      q: 96 / 101.6,
    } as Record<string, number>
  )[unit];
  return factor ? amount * factor : undefined;
}

function parseViewBox(value: string | undefined): SvgDimensions | undefined {
  if (!value) return undefined;
  const parts = value
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length !== 4 || parts.some((number) => !Number.isFinite(number))) return undefined;
  const width = parts[2]!;
  const height = parts[3]!;
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function resolveDimensions(
  width: number | undefined,
  height: number | undefined,
  viewBox: SvgDimensions | undefined,
): SvgDimensions | undefined {
  if (width !== undefined && height !== undefined) return { width, height };
  if (width !== undefined && viewBox) return { width, height: (width * viewBox.height) / viewBox.width };
  if (height !== undefined && viewBox) return { width: (height * viewBox.width) / viewBox.height, height };
  return viewBox;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}
