import { useSyncExternalStore } from 'react';
import {
  ENGINE_CACHE,
  OFFLINE_MANIFEST_PATH,
  PREFETCH_HEADER,
  SERVICE_WORKER_PATH,
  type OfflineEngine,
  type OfflineManifest,
  type ServiceWorkerMessage,
} from './offline-protocol.js';

export type OfflineState =
  /** No service worker: development server, unsupported browser, or registration not attempted yet. */
  | { readonly phase: 'unavailable' }
  | { readonly phase: 'installing' }
  /** The app shell is cached; Markroot opens without a network connection. */
  | { readonly phase: 'ready' }
  /** A newer version is cached and waits for a reload. */
  | { readonly phase: 'update-ready' }
  | { readonly phase: 'error'; readonly message: string };

let state: OfflineState = { phase: 'unavailable' };
let waiting: ServiceWorker | undefined;
const listeners = new Set<() => void>();

function setState(next: OfflineState) {
  state = next;
  for (const listener of listeners) listener();
}

export function subscribeOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function offlineState(): OfflineState {
  return state;
}

export function useOfflineState(): OfflineState {
  return useSyncExternalStore(subscribeOffline, offlineState, offlineState);
}

/** Registers the service worker in production builds. Safe to call once at startup. */
export async function registerServiceWorker(
  container: ServiceWorkerContainer | undefined = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
): Promise<void> {
  if (!container) return;
  try {
    setState({ phase: 'installing' });
    const registration = await container.register(SERVICE_WORKER_PATH, { scope: './', type: 'module' });
    trackRegistration(registration, container);
    // Long writing sessions should still learn about new deployments.
    window.setInterval(() => void registration.update().catch(() => undefined), 60 * 60 * 1000);
  } catch (error) {
    setState({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
  }
}

export function trackRegistration(registration: ServiceWorkerRegistration, container: ServiceWorkerContainer): void {
  const settle = () => {
    if (registration.waiting && container.controller) {
      waiting = registration.waiting;
      setState({ phase: 'update-ready' });
    } else if (registration.active) setState({ phase: 'ready' });
  };
  const watch = (worker: ServiceWorker | null) =>
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' || worker.state === 'activated') settle();
      else if (worker.state === 'redundant' && !registration.active)
        setState({ phase: 'error', message: 'Offline files could not be stored.' });
    });
  watch(registration.installing);
  registration.addEventListener('updatefound', () => watch(registration.installing));
  settle();
}

/** Activates the waiting version and reloads once it controls the page. The usual unsaved-changes prompt still applies. */
export function applyUpdate(
  container: ServiceWorkerContainer = navigator.serviceWorker,
  reload: () => void = () => window.location.reload(),
): void {
  if (!waiting) return;
  container.addEventListener('controllerchange', reload, { once: true });
  waiting.postMessage({ type: 'skip-waiting' } satisfies ServiceWorkerMessage);
}

export interface EngineStatus extends OfflineEngine {
  readonly cached: boolean;
}

export async function loadOfflineManifest(fetcher: typeof fetch = fetch): Promise<OfflineManifest | undefined> {
  try {
    const response = await fetcher(OFFLINE_MANIFEST_PATH);
    return response.ok ? ((await response.json()) as OfflineManifest) : undefined;
  } catch {
    return undefined;
  }
}

export async function engineStatus(manifest: OfflineManifest, storage: CacheStorage = caches): Promise<EngineStatus[]> {
  const cache = await storage.open(ENGINE_CACHE);
  return Promise.all(
    manifest.engines.map(async (engine) => ({ ...engine, cached: Boolean(await cache.match(engine.url)) })),
  );
}

/** Downloads missing export engines into the engine cache, reporting overall progress from 0 to 1. */
export async function downloadEngines(
  engines: readonly EngineStatus[],
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
  storage: CacheStorage = caches,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const missing = engines.filter((engine) => !engine.cached);
  const total = missing.reduce((sum, engine) => sum + engine.bytes, 0);
  if (!total) return;
  // Ask the browser not to evict ~80 MB of engines under storage pressure. Best effort; the answer does not matter.
  void navigator.storage?.persist?.().catch(() => undefined);
  const cache = await storage.open(ENGINE_CACHE);
  let done = 0;
  onProgress(0);
  for (const engine of missing) {
    const response = await fetcher(engine.url, {
      headers: { [PREFETCH_HEADER]: '1' },
      cache: 'no-cache',
      ...(signal ? { signal } : {}),
    });
    if (!response.ok || !response.body)
      throw new Error(`Could not download ${engine.label} (HTTP ${response.status}).`);
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const reader = response.body.getReader();
    for (;;) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      chunks.push(value);
      done += value.byteLength;
      onProgress(Math.min(1, done / total));
    }
    const headers = new Headers({ 'content-type': response.headers.get('content-type') ?? 'application/wasm' });
    await cache.put(engine.url, new Response(new Blob(chunks), { headers }));
  }
  onProgress(1);
}

export async function removeEngines(storage: CacheStorage = caches): Promise<void> {
  await storage.delete(ENGINE_CACHE);
}

export function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;
}

/** Test hook: restores module state between tests. */
export function resetOfflineStateForTests(): void {
  state = { phase: 'unavailable' };
  waiting = undefined;
  listeners.clear();
}
