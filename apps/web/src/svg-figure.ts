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

export type SvgColorScheme = 'light' | 'dark';

export type SvgExportTime = { readonly kind: 'end' } | { readonly kind: 'time'; readonly seconds: number };

export function isSvgFigurePath(path: string): boolean {
  return /\.svg$/i.test(path.trim());
}

/**
 * Returns `true` when an SVG defines active CSS or SMIL animations.
 * Ignores XML/CSS comments and static `animation: none` declarations.
 */
export function isAnimatedSvg(svg: string): boolean {
  const stripped = svg.replace(/<!--[\s\S]*?-->/g, '');
  if (/<\s*(?:[a-z][\w.-]*:)?(?:animate|animateTransform|animateMotion|animateColor|set)\b/i.test(stripped)) {
    return true;
  }
  const css = extractSvgCss(stripped);
  for (const match of css.matchAll(/\banimation(?:-name)?\s*:\s*([^;}"']+)/gi)) {
    const value = (match[1] ?? '').replace(/!important\s*$/i, '').trim();
    if (value && !/^(?:none|initial|inherit|unset)$/i.test(value)) return true;
  }
  return false;
}

/**
 * Parses the optional `data-export-time` attribute on the root `<svg>` tag.
 * Accepts `"end"` / `"final"` / `"finished"`, `"start"` / `"initial"`, or a non-negative CSS time (`1.2s`, `500ms`, `1.2`).
 */
export function parseSvgExportTime(svg: string): SvgExportTime | undefined {
  const open = findSvgOpenTag(svg);
  if (!open) return undefined;
  const raw = readSvgAttribute(open.tag, 'data-export-time')?.trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower === 'end' || lower === 'final' || lower === 'finished') return { kind: 'end' };
  if (lower === 'start' || lower === 'initial') return { kind: 'time', seconds: 0 };
  const seconds = parseCssTimeSeconds(raw);
  return seconds !== undefined && seconds >= 0 ? { kind: 'time', seconds } : undefined;
}

/**
 * Estimates total finite playback duration (in ms) for an animated SVG, or `undefined` if any
 * animation loops infinitely or has no determinable positive duration.
 */
export function estimateFiniteSvgDurationMs(svg: string): number | undefined {
  const stripped = svg.replace(/<!--[\s\S]*?-->/g, '');
  let maxMs = 0;

  // Inspect CSS rules (excluding @media print blocks, which do not run on screen).
  const screenCss = extractSvgCss(stripped, { excludePrint: true });
  for (const block of extractCssDeclarationBlocks(screenCss)) {
    const info = parseCssBlockAnimationDuration(block);
    if (info === 'infinite') return undefined;
    if (info !== undefined && info > maxMs) maxMs = info;
  }

  // Inspect SMIL animation elements.
  for (const match of stripped.matchAll(
    /<\s*(?:[a-z][\w.-]*:)?(?:animate|animateTransform|animateMotion|animateColor|set)\b([^>]*?)>/gi,
  )) {
    const attrs = match[1] ?? '';
    const repeat = readSvgAttribute(attrs, 'repeatCount')?.trim().toLowerCase();
    if (repeat === 'indefinite') return undefined;
    const dur = parseCssTimeSeconds(readSvgAttribute(attrs, 'dur') ?? '');
    if (dur === undefined || dur <= 0) continue;
    const begin = parseCssTimeSeconds(readSvgAttribute(attrs, 'begin') ?? '') ?? 0;
    const count = repeat ? Number(repeat) : 1;
    if (!Number.isFinite(count) || count <= 0) continue;
    const totalMs = Math.max(0, (begin + dur * count) * 1000);
    if (totalMs > maxMs) maxMs = totalMs;
  }

  return maxMs > 0 ? Math.round(maxMs) : undefined;
}

/**
 * Adapts `@media ... (prefers-color-scheme: dark|light)` rules inside `<style>` blocks so local SVGs
 * follow Markroot's explicit light/dark viewer theme rather than only the OS preference.
 */
export function applySvgColorScheme(svg: string, scheme: SvgColorScheme): string {
  if (!/prefers-color-scheme/i.test(svg)) return svg;
  return transformSvgStyleElements(svg, (css) =>
    rewriteMediaBlocks(css, (prelude, body) => {
      if (!/prefers-color-scheme/i.test(prelude)) return `@media ${prelude}{${body}}`;
      const queries = splitTopLevelCommas(prelude);
      const rewritten: string[] = [];
      for (const query of queries) {
        const match = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/i.exec(query);
        if (!match) {
          rewritten.push(query);
          continue;
        }
        if (match[1]!.toLowerCase() !== scheme) continue;
        const simplified = simplifyMatchedMediaQuery(query, match[0]);
        rewritten.push(simplified);
      }
      if (!rewritten.length) return '';
      return `@media ${rewritten.join(', ')}{${body}}`;
    }),
  );
}

/**
 * Extracts `@media ... (prefers-color-scheme: dark|light)` blocks from an SVG's `<style>` elements
 * into separate theme CSS strings so a Shadow DOM host can toggle light/dark overrides without
 * mutating the SVG's own `<style>` (which would cancel or restart running CSS animations).
 */
export function splitSvgColorSchemeCss(svg: string): {
  readonly baseSvg: string;
  readonly lightCss: string;
  readonly darkCss: string;
} {
  if (!/prefers-color-scheme/i.test(svg)) return { baseSvg: svg, lightCss: '', darkCss: '' };
  const lightParts: string[] = [];
  const darkParts: string[] = [];
  const baseSvg = transformSvgStyleElements(svg, (css) =>
    rewriteMediaBlocks(css, (prelude, body) => {
      if (!/prefers-color-scheme/i.test(prelude)) return `@media ${prelude}{${body}}`;
      const queries = splitTopLevelCommas(prelude);
      const kept: string[] = [];
      const lightQueries: string[] = [];
      const darkQueries: string[] = [];
      for (const query of queries) {
        const match = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/i.exec(query);
        if (!match) {
          kept.push(query);
          continue;
        }
        const simplified = simplifyMatchedMediaQuery(query, match[0]);
        if (match[1]!.toLowerCase() === 'dark') darkQueries.push(simplified);
        else lightQueries.push(simplified);
      }
      if (lightQueries.length) lightParts.push(`@media ${lightQueries.join(', ')}{${body}}`);
      if (darkQueries.length) darkParts.push(`@media ${darkQueries.join(', ')}{${body}}`);
      return kept.length ? `@media ${kept.join(', ')}{${body}}` : '';
    }),
  );
  return {
    baseSvg,
    lightCss: lightParts.join('\n'),
    darkCss: darkParts.join('\n'),
  };
}

/**
 * Forces light/print styles for static exports (PDF and DOCX): strips `prefers-color-scheme: dark`
 * blocks and `screen`-only blocks, and unwraps `@media print` blocks so browser rasterization and
 * Typst apply the author's print defaults regardless of the user's OS dark-mode setting.
 */
export function applySvgPrintMedia(svg: string): string {
  const light = applySvgColorScheme(svg, 'light');
  if (!/@media\b/i.test(light)) return light;
  return transformSvgStyleElements(light, (css) =>
    rewriteMediaBlocks(css, (prelude, body) => {
      const queries = splitTopLevelCommas(prelude);
      const hasPrint = queries.some((q) => /\bprint\b/i.test(q) && !/\bnot\s+print\b/i.test(q));
      if (hasPrint) return body;
      const allScreenOnly = queries.length > 0 && queries.every((q) => /^\s*(?:only\s+)?screen\b/i.test(q));
      if (allScreenOnly) return '';
      return `@media ${prelude}{${body}}`;
    }),
  );
}

/**
 * Prepares an SVG for static export (PDF or DOCX):
 * - Activates light + `@media print` rules (never leaking OS dark-mode styles).
 * - If the SVG is animated:
 *   - Uses `data-export-time="..."` on `<svg>` when specified to freeze CSS animations at that exact timestamp.
 *   - Otherwise fast-forwards CSS animations to their finished (`100%`) frame unless disabled by `@media print`.
 */
export function prepareSvgForStaticExport(svg: string): string {
  const normalized = normalizeSvgMarkup(svg);
  const printed = applySvgPrintMedia(normalized);
  if (!isAnimatedSvg(printed)) return printed;

  const exportTime = parseSvgExportTime(printed);
  if (exportTime?.kind === 'time') {
    const shifted = shiftSvgAnimationDelays(printed, exportTime.seconds);
    return injectSvgTrailingStyle(
      shifted,
      '*, *::before, *::after { animation-play-state: paused !important; transition-duration: 0s !important; transition-delay: 0s !important; }',
    );
  }
  return injectSvgTrailingStyle(
    printed,
    '*, *::before, *::after { animation-duration: 0.001s !important; animation-delay: -1s !important; animation-iteration-count: 1 !important; animation-fill-mode: forwards !important; animation-play-state: paused !important; transition-duration: 0s !important; transition-delay: 0s !important; }',
  );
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
  if (isAnimatedSvg(stripped) || parseSvgExportTime(stripped) !== undefined) return true;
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
  const normalized = prepareSvgForStaticExport(await svgBlob.text());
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

function parseCssTimeSeconds(value: string): number | undefined {
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(ms|s)?\s*$/i.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return undefined;
  return (match[2] ?? 's').toLowerCase() === 'ms' ? amount / 1000 : amount;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractSvgCss(strippedSvg: string, options?: { readonly excludePrint?: boolean }): string {
  const parts: string[] = [];
  for (const match of strippedSvg.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    let css = stripCssComments(match[1] ?? '');
    if (options?.excludePrint) {
      css = rewriteMediaBlocks(css, (prelude, body) => {
        const queries = splitTopLevelCommas(prelude);
        return queries.every((q) => /\bprint\b/i.test(q) && !/\bnot\s+print\b/i.test(q))
          ? ''
          : `@media ${prelude}{${body}}`;
      });
    }
    parts.push(css);
  }
  for (const match of strippedSvg.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const inline = match[1] ?? match[2] ?? '';
    if (inline) parts.push(`{ ${stripCssComments(inline)} }`);
  }
  return parts.join('\n');
}

function extractCssDeclarationBlocks(css: string): string[] {
  const blocks: string[] = [];
  let i = 0;
  while (i < css.length) {
    if (css[i] === '@') {
      const atMatch = /^@(?:(?:-webkit-)?keyframes|font-face)\b/i.exec(css.slice(i));
      if (atMatch) {
        const openBrace = css.indexOf('{', i);
        if (openBrace < 0) break;
        const closeBrace = findMatchingBrace(css, openBrace);
        i = closeBrace < 0 ? css.length : closeBrace + 1;
        continue;
      }
      const mediaMatch = /^@media\b/i.exec(css.slice(i));
      if (mediaMatch) {
        const openBrace = css.indexOf('{', i);
        if (openBrace < 0) break;
        const closeBrace = findMatchingBrace(css, openBrace);
        if (closeBrace > openBrace) {
          blocks.push(...extractCssDeclarationBlocks(css.slice(openBrace + 1, closeBrace)));
          i = closeBrace + 1;
          continue;
        }
      }
    }
    if (css[i] === '{') {
      const closeBrace = findMatchingBrace(css, i);
      if (closeBrace < 0) break;
      blocks.push(css.slice(i + 1, closeBrace));
      i = closeBrace + 1;
      continue;
    }
    i += 1;
  }
  return blocks;
}

function parseCssBlockAnimationDuration(block: string): number | 'infinite' | undefined {
  let hasAnimation = false;
  let durationSec: number | undefined;
  let delaySec = 0;
  let iterations: number | 'infinite' = 1;
  let maxShorthandMs = 0;

  for (const decl of splitCssDeclarations(block)) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl
      .slice(colon + 1)
      .replace(/!important\s*$/i, '')
      .trim();
    if (!value) continue;

    if (prop === 'animation') {
      if (/^(?:none|initial|inherit|unset)$/i.test(value)) {
        hasAnimation = false;
        maxShorthandMs = 0;
        continue;
      }
      for (const layer of splitTopLevelCommas(value)) {
        if (/^\s*none\b/i.test(layer)) continue;
        const tokens = tokenizeCssValues(layer);
        const times = tokens
          .filter((token) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:ms|s)$/i.test(token))
          .map((token) => parseCssTimeSeconds(token) ?? 0);
        if (!times.length) continue;
        hasAnimation = true;
        const layerDur = times[0]!;
        const layerDelay = times[1] ?? 0;
        if (tokens.some((token) => token.toLowerCase() === 'infinite')) return 'infinite';
        const iterToken = tokens.find((token) => /^(?:\d+\.?\d*|\.\d+)$/.test(token));
        const layerIter = iterToken ? Number(iterToken) : 1;
        const totalMs = Math.max(0, (layerDelay + layerDur * layerIter) * 1000);
        if (totalMs > maxShorthandMs) maxShorthandMs = totalMs;
      }
    } else if (prop === 'animation-name') {
      hasAnimation = !/^(?:none|initial|inherit|unset)$/i.test(value);
    } else if (prop === 'animation-duration') {
      const parsed = parseCssTimeSeconds(splitTopLevelCommas(value)[0] ?? '');
      if (parsed !== undefined) durationSec = parsed;
    } else if (prop === 'animation-delay') {
      const parsed = parseCssTimeSeconds(splitTopLevelCommas(value)[0] ?? '');
      if (parsed !== undefined) delaySec = parsed;
    } else if (prop === 'animation-iteration-count') {
      const first = (splitTopLevelCommas(value)[0] ?? '').trim().toLowerCase();
      if (first === 'infinite') iterations = 'infinite';
      else {
        const parsed = Number(first);
        if (Number.isFinite(parsed) && parsed >= 0) iterations = parsed;
      }
    }
  }

  if (!hasAnimation) return undefined;
  if (iterations === 'infinite') return 'infinite';
  const longhandMs = durationSec !== undefined ? Math.max(0, (delaySec + durationSec * iterations) * 1000) : 0;
  const result = Math.max(maxShorthandMs, longhandMs);
  return result > 0 ? result : undefined;
}

function transformSvgStyleElements(svg: string, transform: (css: string) => string): string {
  return svg.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_full, open: string, css: string, close: string) => {
    return `${open}${transform(css)}${close}`;
  });
}

function rewriteMediaBlocks(css: string, replacer: (prelude: string, body: string) => string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const next = end < 0 ? css.length : end + 2;
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (css[i] === '@' && /^@media\b/i.test(css.slice(i))) {
      const openBrace = css.indexOf('{', i);
      if (openBrace < 0) {
        out += css.slice(i);
        break;
      }
      const closeBrace = findMatchingBrace(css, openBrace);
      if (closeBrace < 0) {
        out += css.slice(i);
        break;
      }
      const prelude = css.slice(i + 6, openBrace).trim();
      const body = css.slice(openBrace + 1, closeBrace);
      out += replacer(prelude, body);
      i = closeBrace + 1;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

function simplifyMatchedMediaQuery(query: string, matchedClause: string): string {
  const idx = query.indexOf(matchedClause);
  if (idx < 0) return query.trim() || 'all';
  let result = `${query.slice(0, idx)}${query.slice(idx + matchedClause.length)}`;
  result = result
    .replace(/^\s*and\b/i, '')
    .replace(/\band\s*$/i, '')
    .replace(/\band\s+and\b/gi, 'and')
    .replace(/\s+/g, ' ')
    .trim();
  return result || 'all';
}

function shiftSvgAnimationDelays(svg: string, offsetSeconds: number): string {
  const shiftedStyles = transformSvgStyleElements(svg, (css) => shiftCssBlockDelays(css, offsetSeconds));
  return shiftedStyles.replace(
    /\b(style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (_full, prefix: string, dq?: string, sq?: string) => {
      const quote = dq !== undefined ? '"' : "'";
      const raw = dq ?? sq ?? '';
      return `${prefix}${quote}${shiftDeclarationListDelays(raw, offsetSeconds)}${quote}`;
    },
  );
}

function shiftCssBlockDelays(css: string, offsetSeconds: number): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const next = end < 0 ? css.length : end + 2;
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (css[i] === '@' && /^@(?:-webkit-)?keyframes\b/i.test(css.slice(i))) {
      const openBrace = css.indexOf('{', i);
      if (openBrace < 0) {
        out += css.slice(i);
        break;
      }
      const closeBrace = findMatchingBrace(css, openBrace);
      const next = closeBrace < 0 ? css.length : closeBrace + 1;
      out += css.slice(i, next);
      i = next;
      continue;
    }
    if (css[i] === '@' && /^@media\b/i.test(css.slice(i))) {
      const openBrace = css.indexOf('{', i);
      if (openBrace < 0) {
        out += css.slice(i);
        break;
      }
      const closeBrace = findMatchingBrace(css, openBrace);
      if (closeBrace < 0) {
        out += css.slice(i);
        break;
      }
      out += css.slice(i, openBrace + 1);
      out += shiftCssBlockDelays(css.slice(openBrace + 1, closeBrace), offsetSeconds);
      out += '}';
      i = closeBrace + 1;
      continue;
    }
    if (css[i] === '{') {
      const closeBrace = findMatchingBrace(css, i);
      if (closeBrace < 0) {
        out += css.slice(i);
        break;
      }
      out += '{';
      out += shiftDeclarationListDelays(css.slice(i + 1, closeBrace), offsetSeconds);
      out += '}';
      i = closeBrace + 1;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

function shiftDeclarationListDelays(declarations: string, offsetSeconds: number): string {
  const parts = splitCssDeclarations(declarations);
  let hasLonghandAnim = false;
  let hasExplicitDelay = false;
  const rewritten = parts.map((decl) => {
    const colon = decl.indexOf(':');
    if (colon < 0) return decl;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const rawValue = decl.slice(colon + 1);
    const important = /!important\s*$/i.test(rawValue);
    const value = rawValue.replace(/!important\s*$/i, '').trim();
    const suffix = important ? ' !important' : '';

    if (prop === 'animation') {
      if (/^(?:none|initial|inherit|unset)$/i.test(value)) return decl;
      const shiftedLayers = splitTopLevelCommas(value).map((layer) => shiftAnimationLayerDelay(layer, offsetSeconds));
      return `${decl.slice(0, colon)}: ${shiftedLayers.join(', ')}${suffix}`;
    }
    if (prop === 'animation-delay') {
      hasExplicitDelay = true;
      const shiftedDelays = splitTopLevelCommas(value).map((entry) => {
        const seconds = parseCssTimeSeconds(entry);
        return seconds !== undefined ? `${formatNumber(seconds - offsetSeconds)}s` : entry;
      });
      return `${decl.slice(0, colon)}: ${shiftedDelays.join(', ')}${suffix}`;
    }
    if (prop === 'animation-name' && !/^(?:none|initial|inherit|unset)$/i.test(value)) {
      hasLonghandAnim = true;
    }
    return decl;
  });
  if (hasLonghandAnim && !hasExplicitDelay) {
    rewritten.push(` animation-delay: ${formatNumber(-offsetSeconds)}s`);
  }
  return rewritten.join(';');
}

function shiftAnimationLayerDelay(layer: string, offsetSeconds: number): string {
  const tokens = tokenizeCssValues(layer);
  const timeIndices: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:ms|s)$/i.test(tokens[i]!)) {
      timeIndices.push(i);
    }
  }
  if (!timeIndices.length) return layer;
  if (timeIndices.length >= 2) {
    const delayIdx = timeIndices[1]!;
    const current = parseCssTimeSeconds(tokens[delayIdx]!) ?? 0;
    tokens[delayIdx] = `${formatNumber(current - offsetSeconds)}s`;
    return tokens.join(' ');
  }
  const durationIdx = timeIndices[0]!;
  tokens.splice(durationIdx + 1, 0, `${formatNumber(-offsetSeconds)}s`);
  return tokens.join(' ');
}

function injectSvgTrailingStyle(svg: string, cssRule: string): string {
  const styleTag = `<style>${cssRule}</style>`;
  const closeIdx = svg.search(/<\/svg\s*>/i);
  if (closeIdx < 0) return `${svg}${styleTag}`;
  return `${svg.slice(0, closeIdx)}${styleTag}${svg.slice(closeIdx)}`;
}

function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = undefined;
      }
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | undefined;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function splitCssDeclarations(block: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | undefined;
  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i]!;
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (ch === ';' && depth === 0) {
      parts.push(block.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(block.slice(start));
  return parts;
}

function tokenizeCssValues(layer: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < layer.length) {
    while (i < layer.length && /\s/.test(layer[i]!)) i += 1;
    if (i >= layer.length) break;
    const start = i;
    let depth = 0;
    let quote: string | undefined;
    while (i < layer.length) {
      const ch = layer[i]!;
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = undefined;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')' && depth > 0) {
        depth -= 1;
      } else if (depth === 0 && /\s/.test(ch)) {
        break;
      }
      i += 1;
    }
    tokens.push(layer.slice(start, i));
  }
  return tokens;
}
