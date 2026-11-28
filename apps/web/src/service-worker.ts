/// <reference lib="webworker" />
// Bundled on its own into dist/sw.js by the `markroot-service-worker` Vite plugin (see vite.config.ts).
import {
  ENGINE_CACHE,
  PREFETCH_HEADER,
  routeRequest,
  SHELL_CACHE_PREFIX,
  shellCacheName,
  type OfflineManifest,
  type ServiceWorkerMessage,
} from './offline-protocol.js';

declare const __MARKROOT_OFFLINE_MANIFEST__: OfflineManifest;
declare const self: ServiceWorkerGlobalScope;

const manifest = __MARKROOT_OFFLINE_MANIFEST__;
const shellCache = shellCacheName(manifest.version);
const scope = () => new URL(self.registration.scope);
const absolute = (path: string) => new URL(path, scope()).href;

self.addEventListener('install', (event) => {
  // Do not skipWaiting here: an open tab keeps the version it loaded until the user accepts the update.
  event.waitUntil(
    caches
      .open(shellCache)
      .then((cache) => cache.addAll(manifest.shell.map((path) => new Request(absolute(path), { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith(SHELL_CACHE_PREFIX) && name !== shellCache) await caches.delete(name);
      const engines = await caches.open(ENGINE_CACHE);
      const current = new Set(manifest.engines.map((engine) => absolute(engine.url)));
      for (const request of await engines.keys()) if (!current.has(request.url)) await engines.delete(request);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const message = event.data as ServiceWorkerMessage | undefined;
  if (message?.type === 'skip-waiting') void self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const route = routeRequest(
    { url: request.url, method: request.method, mode: request.mode, prefetch: request.headers.has(PREFETCH_HEADER) },
    scope(),
    manifest,
  );
  if (route === 'network') return;
  if (route === 'navigation') event.respondWith(fromShell(new Request(absolute('index.html')), request));
  else if (route === 'shell') event.respondWith(fromShell(request, request));
  else event.respondWith(engine(event));
});

/** Cache first, so the app opens instantly and offline; updates arrive through a new service worker version. */
async function fromShell(key: Request, request: Request): Promise<Response> {
  const cached = await caches.match(key, { cacheName: shellCache, ignoreSearch: true });
  return cached ?? fetch(request);
}

async function engine(event: FetchEvent): Promise<Response> {
  const cache = await caches.open(ENGINE_CACHE);
  const cached = await cache.match(event.request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(event.request);
  if (response.status === 200 && response.type === 'basic')
    event.waitUntil(cache.put(event.request.url, response.clone()).catch(() => undefined));
  return response;
}
