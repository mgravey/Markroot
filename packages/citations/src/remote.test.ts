import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import {
  cacheKey,
  DoiCitationResolver,
  IndexedDbCitationCache,
  lookupDoi,
  MemoryCitationCache,
  rekeyBibtex,
  remoteCitationKeys,
  remoteCitationMatches,
  remoteRequest,
} from './remote.js';
import { parseBibTeX } from './index.js';
import { workspacePath } from '@markroot/core';

const CROSSREF =
  ' @article{Rumpf_2022, title={From white to green}, volume={376}, DOI={10.1126/science.abn6697}, author={Rumpf, Sabine B. and Gravey, Mathieu}, year={2022} }';

describe('remote citation keys', () => {
  it('finds doi and arxiv keys as Pandoc reads them', () => {
    const source =
      'See [@doi:10.1126/science.abn6697; @arxiv:0706.0001v1], @DOI:10.1000/ABC.x_y and @doi:10.1126/science.abn6697.\n' +
      'Not: email@doi:10.1/x, @doi:notadoi, `@key`.';
    expect(remoteCitationKeys(source)).toEqual([
      'doi:10.1126/science.abn6697',
      'arxiv:0706.0001v1',
      'DOI:10.1000/ABC.x_y',
    ]);
    const matches = remoteCitationMatches(source);
    expect(matches.map((item) => source.slice(item.from, item.to))).toEqual([
      '@doi:10.1126/science.abn6697',
      '@arxiv:0706.0001v1',
      '@DOI:10.1000/ABC.x_y',
      '@doi:10.1126/science.abn6697',
    ]);
  });

  it('maps keys to the DOI to look up', () => {
    expect(remoteRequest('doi:10.1126/science.abn6697')).toEqual({ kind: 'doi', value: '10.1126/science.abn6697' });
    expect(remoteRequest('arxiv:hep-th/9901001')).toEqual({ kind: 'arxiv', value: 'hep-th/9901001' });
    expect(remoteRequest('doi:nope')).toBeUndefined();
    expect(remoteRequest('smith2020')).toBeUndefined();
    expect(lookupDoi({ kind: 'arxiv', value: '0706.0001v3' })).toBe('10.48550/arXiv.0706.0001');
    expect(cacheKey({ kind: 'doi', value: '10.1000/ABC' })).toBe('doi:10.1000/abc');
  });

  it('renames the fetched entry to the cited key so citeproc and the preview find it', () => {
    const rekeyed = rekeyBibtex(CROSSREF, 'doi:10.1126/science.abn6697');
    expect(rekeyed.startsWith('@article{doi:10.1126/science.abn6697, title=')).toBe(true);
    const [record] = parseBibTeX(rekeyed, workspacePath('doi.bib'));
    expect(record).toMatchObject({ key: 'doi:10.1126/science.abn6697', year: '2022', doi: '10.1126/science.abn6697' });
    expect(rekeyBibtex('@misc{https://doi.org/10.48550/arxiv.0706.0001,\n title={T}}', 'arxiv:0706.0001')).toBe(
      '@misc{arxiv:0706.0001,\n title={T}}',
    );
  });
});

describe('DoiCitationResolver', () => {
  it('fetches BibTeX privately from doi.org and caches it', async () => {
    const cache = new MemoryCitationCache();
    const fetcher = vi.fn(async () => new Response(CROSSREF, { status: 200 }));
    const resolver = new DoiCitationResolver(cache, fetcher);
    const request = { kind: 'doi', value: '10.1126/science.abn6697' } as const;
    expect(await resolver.resolve(request)).toEqual({ request, bibtex: CROSSREF.trim() });
    expect(fetcher).toHaveBeenCalledWith('https://doi.org/10.1126/science.abn6697', {
      headers: { Accept: 'application/x-bibtex' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    await resolver.resolve({ kind: 'doi', value: '10.1126/SCIENCE.ABN6697' });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('looks up arXiv papers through their DataCite DOI', async () => {
    const fetcher = vi.fn(async (_url: string) => new Response('@misc{x, title={T}}'));
    await new DoiCitationResolver(new MemoryCitationCache(), fetcher as unknown as typeof fetch).resolve({
      kind: 'arxiv',
      value: '0706.0001v1',
    });
    expect(fetcher.mock.calls[0]![0]).toBe('https://doi.org/10.48550/arXiv.0706.0001');
  });

  it('remembers missing DOIs for a while, allows clearing failures, and retries after network errors', async () => {
    let now = 0;
    const fetcher = vi.fn(async () => new Response('<html>not found</html>', { status: 404 }));
    const resolver = new DoiCitationResolver(new MemoryCitationCache(), fetcher, 1000, {
      now: () => now,
      minIntervalMs: 0,
      maxRetries: 0,
    });
    const request = { kind: 'doi', value: '10.9999/missing' } as const;
    expect((await resolver.resolve(request)).warning).toBe('No record found for @doi:10.9999/missing.');
    await resolver.resolve(request);
    expect(fetcher).toHaveBeenCalledOnce();
    resolver.clearFailures();
    await resolver.resolve(request);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now = 2000;
    await resolver.resolve(request);
    expect(fetcher).toHaveBeenCalledTimes(3);

    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const flaky = new DoiCitationResolver(new MemoryCitationCache(), offline, 1000, {
      minIntervalMs: 0,
      maxRetries: 0,
    });
    expect((await flaky.resolve(request)).warning).toMatch(/Could not reach doi\.org/);
    await flaky.resolve(request);
    expect(offline).toHaveBeenCalledTimes(2);
  });

  it('serializes concurrent uncached lookups with polite pacing and deduplicates identical DOIs', async () => {
    let now = 1000;
    const sleeps: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const fetcher = vi.fn(async (url: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return new Response(`@article{x, title={${url}}}`, { status: 200 });
    });
    const resolver = new DoiCitationResolver(new MemoryCitationCache(), fetcher as unknown as typeof fetch, 1000, {
      minIntervalMs: 350,
      maxRetries: 0,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });
    const [a, b, dup] = await Promise.all([
      resolver.resolve({ kind: 'doi', value: '10.1000/one' }),
      resolver.resolve({ kind: 'doi', value: '10.1000/two' }),
      resolver.resolve({ kind: 'doi', value: '10.1000/ONE' }),
    ]);
    expect(maxInFlight).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([350]);
    expect(a.bibtex).toBeDefined();
    expect(b.bibtex).toBeDefined();
    expect(dup.bibtex).toBe(a.bibtex);
    expect(await resolver.cached({ kind: 'doi', value: '10.1000/ONE' })).toBe(a.bibtex);
  });

  it('retries HTTP 429 with Retry-After and transient network errors with exponential backoff', async () => {
    let now = 1000;
    const sleeps: number[] = [];
    let calls = 0;
    const fetcher = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } });
      if (calls === 2) throw new TypeError('Failed to fetch');
      return new Response(CROSSREF, { status: 200 });
    });
    const resolver = new DoiCitationResolver(new MemoryCitationCache(), fetcher, 1000, {
      minIntervalMs: 300,
      maxRetries: 2,
      retryDelayMs: 500,
      now: () => now,
      isOnline: () => true,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });
    const result = await resolver.resolve({ kind: 'doi', value: '10.1126/science.abn6697' });
    expect(result.bibtex).toBe(CROSSREF.trim());
    expect(fetcher).toHaveBeenCalledTimes(3);
    // Attempt 0 hit 429 with Retry-After: 2s -> 2000ms; attempt 1 threw network error -> 500 * 2^1 = 1000ms.
    expect(sleeps).toEqual([2000, 1000]);

    // Exhausted 429s return a clear rate-limit warning and are not cached as permanent failures.
    const limited = vi.fn(async () => new Response('too many', { status: 429 }));
    const limitedResolver = new DoiCitationResolver(new MemoryCitationCache(), limited, 60_000, {
      minIntervalMs: 0,
      maxRetries: 1,
      retryDelayMs: 100,
      sleep: async () => undefined,
    });
    const first = await limitedResolver.resolve({ kind: 'doi', value: '10.1000/busy' });
    expect(first.warning).toMatch(/rate-limited.*429/i);
    expect(limited).toHaveBeenCalledTimes(2);
    await limitedResolver.resolve({ kind: 'doi', value: '10.1000/busy' });
    expect(limited).toHaveBeenCalledTimes(4);
  });

  it('fails fast when offline and aborts queued requests immediately', async () => {
    const offlineFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const offlineResolver = new DoiCitationResolver(new MemoryCitationCache(), offlineFetch, 1000, {
      minIntervalMs: 0,
      maxRetries: 2,
      isOnline: () => false,
      sleep: async () => undefined,
    });
    const res = await offlineResolver.resolve({ kind: 'doi', value: '10.1000/offline' });
    expect(res.warning).toMatch(/Could not reach doi\.org/);
    expect(offlineFetch).toHaveBeenCalledTimes(1);

    let startedFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      startedFirst = resolve;
    });
    let releaseFirst!: () => void;
    const blockingFetch = vi.fn(
      async () =>
        new Promise<Response>((resolve) => {
          startedFirst();
          releaseFirst = () => resolve(new Response(CROSSREF, { status: 200 }));
        }),
    );
    const queuedResolver = new DoiCitationResolver(new MemoryCitationCache(), blockingFetch, 1000, {
      minIntervalMs: 0,
      maxRetries: 0,
    });
    const firstPromise = queuedResolver.resolve({ kind: 'doi', value: '10.1000/first' });
    await firstStarted;
    const controller = new AbortController();
    const secondPromise = queuedResolver.resolve(
      { kind: 'doi', value: '10.1000/second' },
      { signal: controller.signal },
    );
    // Let the cache check finish so the second lookup is parked in the network queue.
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(secondPromise).rejects.toMatchObject({ name: 'AbortError' });
    releaseFirst();
    expect((await firstPromise).bibtex).toBe(CROSSREF.trim());
    expect(blockingFetch).toHaveBeenCalledTimes(1);
  });
});

describe('citation caches', () => {
  it('keeps the most recently used entries in memory', async () => {
    const cache = new MemoryCitationCache(2);
    await cache.put('a', 'A');
    await cache.put('b', 'B');
    await cache.get('a');
    await cache.put('c', 'C');
    expect([await cache.get('a'), await cache.get('b'), await cache.get('c')]).toEqual(['A', undefined, 'C']);
  });

  it('stores entries in IndexedDB and evicts the least recently used beyond the limit', async () => {
    let now = 0;
    const cache = new IndexedDbCitationCache(3, new IDBFactory(), () => (now += 1));
    for (const key of ['a', 'b', 'c']) await cache.put(key, key.toUpperCase());
    expect(await cache.get('a')).toBe('A'); // a is now the most recent
    await cache.put('d', 'D');
    expect(await cache.get('b')).toBeUndefined();
    expect([await cache.get('a'), await cache.get('c'), await cache.get('d')]).toEqual(['A', 'C', 'D']);
  });
});
