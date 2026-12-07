import createDOMPurify, { type DOMPurify as Purifier, type WindowLike } from 'dompurify';

const FORBID_TAGS = ['script', 'style', 'iframe', 'object', 'embed'];
const FORBID_ATTR = ['style'];
const SVG_FORBID_TAGS = ['script', 'iframe', 'object', 'embed', 'foreignObject'];
const SVG_ANIMATION_TAGS = ['style', 'animate', 'animateTransform', 'animateMotion', 'animateColor', 'set', 'mpath'];
const SVG_ANIMATION_ATTRS = [
  'from',
  'to',
  'by',
  'values',
  'dur',
  'begin',
  'end',
  'repeatCount',
  'repeatDur',
  'calcMode',
  'keyTimes',
  'keySplines',
  'attributeName',
  'attributeType',
  'path',
  'rotate',
  'additive',
  'accumulate',
  'pathLength',
  'data-export-time',
];
/** Attributes that make the browser fetch a URL as soon as the element exists in a document with a browsing context. */
const RESOURCE_ATTRIBUTES = new Set([
  'src',
  'srcset',
  'imagesrcset',
  'poster',
  'background',
  'data',
  'lowsrc',
  'dynsrc',
  'ping',
  'href',
  'xlink:href',
]);
const SRCSET_ATTRIBUTES = new Set(['srcset', 'imagesrcset']);
/** SVG presentation attributes whose url(...) references may point at external documents. */
const URL_REFERENCE_ATTRIBUTES = new Set([
  'fill',
  'stroke',
  'filter',
  'mask',
  'clip-path',
  'marker-start',
  'marker-mid',
  'marker-end',
  'cursor',
]);
/** On these elements href is a navigation the user chooses to follow, not a resource load. */
const NAVIGATION_ELEMENTS = new Set(['a', 'area']);
export const REMOTE_BLOCKED_ATTRIBUTE = 'data-remote-resource-blocked';

interface PreviewPurifier {
  readonly purifier: Purifier;
  state?: { readonly base: string; readonly blocked: Set<Element> } | undefined;
}

const purifiers = new WeakMap<object, PreviewPurifier>();

/** A dedicated DOMPurify instance per window keeps the remote-resource hooks out of the shared global instance. */
function previewPurifier(targetWindow: WindowLike): PreviewPurifier {
  const existing = purifiers.get(targetWindow);
  if (existing) return existing;
  const entry: PreviewPurifier = { purifier: createDOMPurify(targetWindow) };
  entry.purifier.addHook('uponSanitizeAttribute', (node, data) => {
    const state = entry.state;
    if (
      !state ||
      !data.keepAttr ||
      !remoteAttribute(node.localName ?? node.nodeName.toLowerCase(), data.attrName, data.attrValue, state.base)
    )
      return;
    data.keepAttr = false;
    state.blocked.add(node);
  });
  entry.purifier.addHook('afterSanitizeAttributes', (node) => {
    if (entry.state?.blocked.has(node)) node.setAttribute(REMOTE_BLOCKED_ATTRIBUTE, 'true');
  });
  purifiers.set(targetWindow, entry);
  return entry;
}

/** Sanitizes viewer HTML; unless remote resources are allowed, strips every attribute that would load an off-origin URL. */
export function sanitizePreviewHtml(
  html: string,
  options: {
    readonly allowRemoteResources: boolean;
    readonly baseUrl: string;
    readonly window?: WindowLike | undefined;
  },
): string {
  const entry = previewPurifier(options.window ?? window);
  entry.state = options.allowRemoteResources ? undefined : { base: options.baseUrl, blocked: new Set() };
  try {
    return entry.purifier.sanitize(html, { FORBID_TAGS, FORBID_ATTR });
  } finally {
    entry.state = undefined;
  }
}

/**
 * Sanitizes a local animated SVG for mounting inside an isolated Shadow Root:
 * preserves SVG geometry, `<style>` (`@keyframes`, `@media`), and SMIL animation elements,
 * strips scripts/handlers/`<foreignObject>`/`@import`, and blocks remote resource URLs when disallowed.
 */
export function sanitizeAnimatedSvgMarkup(
  svg: string,
  options: {
    readonly allowRemoteResources: boolean;
    readonly baseUrl: string;
    readonly window?: WindowLike | undefined;
  },
): string {
  const entry = previewPurifier(options.window ?? window);
  entry.state = options.allowRemoteResources ? undefined : { base: options.baseUrl, blocked: new Set() };
  let sanitized: string;
  try {
    sanitized = entry.purifier.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: SVG_ANIMATION_TAGS,
      ADD_ATTR: SVG_ANIMATION_ATTRS,
      FORBID_TAGS: SVG_FORBID_TAGS,
      FORCE_BODY: true,
    });
  } finally {
    entry.state = undefined;
  }
  // Always strip CSS @import and, when remote resources are blocked, neutralize remote url(...) in CSS.
  const sanitizeCss = (css: string) => {
    let cleaned = css.replace(/@import\b[^;]*(?:;|$)/gi, '');
    if (!options.allowRemoteResources) {
      cleaned = cleaned.replace(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (full, _quote: string, target: string) =>
        isRemoteUrl(target, options.baseUrl) ? 'none' : full,
      );
    }
    return cleaned;
  };
  sanitized = sanitized.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_full, open: string, css: string, close: string) => `${open}${sanitizeCss(css)}${close}`,
  );
  if (!options.allowRemoteResources) {
    sanitized = sanitized.replace(
      /\b(style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
      (_full, prefix: string, dq?: string, sq?: string) => {
        const quote = dq !== undefined ? '"' : "'";
        return `${prefix}${quote}${sanitizeCss(dq ?? sq ?? '')}${quote}`;
      },
    );
  }
  return sanitized;
}

/** Replaces images left without a source by the sanitizer with the same placeholder the rendering engine emits. */
export function replaceBlockedImages(root: ParentNode & Node): void {
  const ownerDocument = root.ownerDocument ?? (root as Document);
  for (const image of root.querySelectorAll<HTMLImageElement>(`img[${REMOTE_BLOCKED_ATTRIBUTE}]`)) {
    if (image.getAttribute('src')) continue;
    const placeholder = ownerDocument.createElement('span');
    placeholder.className = 'remote-resource-placeholder';
    placeholder.setAttribute(REMOTE_BLOCKED_ATTRIBUTE, 'true');
    const alt = image.getAttribute('alt');
    placeholder.textContent = alt ? `Remote image blocked: ${alt}` : 'Remote image blocked';
    image.replaceWith(placeholder);
  }
}

export function remoteAttribute(element: string, attribute: string, value: string, base: string): boolean {
  const name = attribute.toLowerCase();
  if (
    URL_REFERENCE_ATTRIBUTES.has(name) &&
    [...value.matchAll(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi)].some((match) => isRemoteUrl(match[2] ?? '', base))
  )
    return true;
  if (!RESOURCE_ATTRIBUTES.has(name)) return false;
  if ((name === 'href' || name === 'xlink:href') && NAVIGATION_ELEMENTS.has(element.toLowerCase())) return false;
  if (SRCSET_ATTRIBUTES.has(name))
    return value.split(',').some((candidate) => isRemoteUrl(candidate.trim().split(/\s+/)[0] ?? '', base));
  if (name === 'ping') return value.split(/\s+/).some((url) => isRemoteUrl(url, base));
  return isRemoteUrl(value, base);
}

/** True when the URL would be fetched from another origin; relative, fragment, data: and blob: URLs stay local. */
export function isRemoteUrl(value: string, base: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  let url: URL;
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
    url = new URL(trimmed, baseUrl);
  } catch {
    return true;
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:') return false;
  return url.origin === 'null' || url.origin !== baseUrl.origin;
}
