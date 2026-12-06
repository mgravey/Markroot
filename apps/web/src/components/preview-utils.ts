import { alignedRenderedToSource, alignedSourceToRendered } from './inline-source-map.js';

export function mapRenderedOffset(source: string, rendered: string, renderedOffset: number): number {
  return alignedRenderedToSource(source, rendered, renderedOffset);
}

export function mapSourceOffset(source: string, rendered: string, sourceOffset: number): number {
  return alignedSourceToRendered(source, rendered, sourceOffset);
}

export function protectLocalObjectUrls(html: string, objectUrls: readonly string[]): string {
  return objectUrls.reduce(
    (protectedHtml, url, index) => protectedHtml.replaceAll(`src="${url}"`, `data-markroot-object-url="${index}"`),
    html,
  );
}

export function opensExternalPage(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function decodeFragment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Resolves a document-relative preview link to a workspace path; undefined for schemes, absolute paths or links escaping the folder. */
export function resolveWorkspaceLink(
  href: string,
  documentPath: string,
): Readonly<{ path: string; fragment?: string }> | undefined {
  if (!href || href.startsWith('#') || href.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(href)) return undefined;
  const hashIndex = href.indexOf('#');
  const target = (hashIndex < 0 ? href : href.slice(0, hashIndex)).replace(/\?.*$/, '');
  const fragment = hashIndex < 0 ? undefined : href.slice(hashIndex + 1);
  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return undefined;
  }
  const segments = documentPath.split('/').slice(0, -1);
  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (!segments.length) return undefined;
      segments.pop();
    } else segments.push(segment);
  }
  if (!segments.length) return undefined;
  return { path: segments.join('/'), ...(fragment ? { fragment } : {}) };
}

export function trustedDoiUrl(value?: string): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'doi.org' && /^\/10\.\d{4,9}\//i.test(url.pathname)
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
