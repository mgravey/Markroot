import { expect, it } from 'vitest';
import { engineLabel, routeRequest, scopePath, type OfflineManifest } from './offline-protocol.js';

const scope = new URL('https://www.example.com/markroot/');
const manifest: OfflineManifest = {
  version: 'v1',
  shell: ['index.html', 'assets/index-abc.js', 'favicon.svg', 'agent-guide.md', 'llms.txt'],
  engines: [{ url: 'assets/pandoc-abc.wasm', bytes: 10, label: 'Pandoc' }],
};
const route = (url: string, init: Partial<{ method: string; mode: RequestMode; prefetch: boolean }> = {}) =>
  routeRequest({ url, method: 'GET', mode: 'cors', prefetch: false, ...init }, scope, manifest);

it('resolves paths only inside the service-worker scope', () => {
  expect(scopePath(new URL('https://www.example.com/markroot/assets/a.js'), scope)).toBe('assets/a.js');
  expect(scopePath(new URL('https://www.example.com/other/a.js'), scope)).toBeUndefined();
  expect(scopePath(new URL('https://cdn.example.com/markroot/a.js'), scope)).toBeUndefined();
});

it.each(['agent-guide.md', 'llms.txt', 'agent-guide.md?v=2'])(
  'serves the precached file when navigating to %s',
  (path) => {
    expect(route(new URL(path, scope).href, { mode: 'navigate' })).toBe('shell');
  },
);

it('routes navigations, shell assets, engines and everything else', () => {
  expect(route('https://www.example.com/markroot/', { mode: 'navigate' })).toBe('navigation');
  expect(route('https://www.example.com/markroot/?example', { mode: 'navigate' })).toBe('navigation');
  expect(route('https://www.example.com/markroot/index.html?example', { mode: 'navigate' })).toBe('shell');
  expect(route('https://www.example.com/markroot/assets/index-abc.js')).toBe('shell');
  expect(route('https://www.example.com/markroot/assets/index-abc.js?v=2')).toBe('shell');
  expect(route('https://www.example.com/markroot/assets/pandoc-abc.wasm')).toBe('engine');
  expect(route('https://www.example.com/markroot/assets/new-chunk.js')).toBe('network');
  expect(route('https://images.example.org/figure.png')).toBe('network');
});

it('never intercepts writes, foreign navigations or explicit engine prefetches', () => {
  expect(route('https://www.example.com/markroot/index.html', { method: 'POST' })).toBe('network');
  expect(route('https://www.example.com/elsewhere/', { mode: 'navigate' })).toBe('network');
  expect(route('https://www.example.com/markroot/assets/pandoc-abc.wasm', { prefetch: true })).toBe('network');
});

it('labels the known export engines', () => {
  expect(engineLabel('assets/pandoc-x.wasm')).toMatch(/Pandoc/);
  expect(engineLabel('assets/typst_ts_web_compiler_bg-x.wasm')).toMatch(/Typst/);
  expect(engineLabel('assets/other.wasm')).toBe('assets/other.wasm');
});
