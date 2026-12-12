// Shared between the service worker (bundled separately into sw.js) and the page. Keep it dependency-free.

export interface OfflineEngine {
  /** Scope-relative URL, e.g. `assets/pandoc-abc123.wasm`. */
  readonly url: string;
  readonly bytes: number;
  readonly label: string;
}

export interface OfflineManifest {
  readonly version: string;
  /** Scope-relative URLs precached on install: the app shell, lazy chunks, fonts, icons. */
  readonly shell: readonly string[];
  /** Large export engines, cached on first use or on request from Settings. */
  readonly engines: readonly OfflineEngine[];
}

export const SHELL_CACHE_PREFIX = 'markroot-shell-';
export const ENGINE_CACHE = 'markroot-engines';
export const OFFLINE_MANIFEST_PATH = 'offline-manifest.json';
export const SERVICE_WORKER_PATH = 'sw.js';
/** Requests carrying this header bypass the service worker's engine cache; the page stores the response itself. */
export const PREFETCH_HEADER = 'x-markroot-prefetch';

export type ServiceWorkerMessage = { readonly type: 'skip-waiting' };

export type Route = 'navigation' | 'shell' | 'engine' | 'network';

export function shellCacheName(version: string): string {
  return `${SHELL_CACHE_PREFIX}${version}`;
}

/** Path of `url` relative to the service-worker scope, or undefined when it is outside the scope or origin. */
export function scopePath(url: URL, scope: URL): string | undefined {
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return undefined;
  return url.pathname.slice(scope.pathname.length);
}

export function routeRequest(
  request: { readonly url: string; readonly method: string; readonly mode: RequestMode; readonly prefetch: boolean },
  scope: URL,
  manifest: OfflineManifest,
): Route {
  if (request.method !== 'GET') return 'network';
  const path = scopePath(new URL(request.url), scope);
  if (path === undefined) return 'network';
  // Direct links to precached files (including the agent guide) are navigations too.
  if (manifest.shell.includes(path)) return 'shell';
  if (request.mode === 'navigate') return 'navigation';
  if (manifest.engines.some((engine) => engine.url === path)) return request.prefetch ? 'network' : 'engine';
  return 'network';
}

/** Human label for a WASM export engine file name. */
export function engineLabel(fileName: string): string {
  if (/pandoc/i.test(fileName)) return 'Pandoc (HTML, DOCX and PDF export)';
  if (/typst/i.test(fileName)) return 'Typst (PDF export)';
  return fileName;
}
