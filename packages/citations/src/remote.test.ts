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
  remoteRequest,
} from './remote.js';
import { parseBibTeX } from './index.js';
import { workspacePath } from '@markroot/core';

const CROSSREF =
  ' @article{Rumpf_2022, title={From white to green}, volume={376}, DOI={10.1126/science.abn6697}, author={Rumpf, Sabine B. and Gravey, Mathieu}, year={2022} }';

describe('remote citation keys', () => {
  it('finds doi and arxiv keys as Pandoc reads them', () => {
    const source =
      'See [@doi:10.1126/science.abn6697; @arxiv:0706.0001v1], @DOI:10.1000/ABC.(x)y and @doi:10.1126/science.abn6697.\n' +
      'Not: email@doi:10.1/x, @doi:notadoi, `@key`.';
    expect(remoteCitationKeys(source)).toEqual([
      'doi:10.1126/science.abn6697',
      'arxiv:0706.0001v1',
      'DOI:10.1000/ABC.(x)y',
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
    const resolver = new DoiCitationResolver(cache, fetcher as unknown as typeof fetch);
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
    const fetcher = vi.fn(async () => new Response('@misc{x, title={T}}'));
    await new DoiCitationResolver(new MemoryCitationCache(), fetcher as unknown as typeof fetch).resolve({
      kind: 'arxiv',
      value: '0706.0001v1',
    });
    expect(fetcher.mock.calls[0]![0]).toBe('https://doi.org/10.48550/arXiv.0706.0001');
  });

  it('remembers missing DOIs for a while but retries after network errors', async () => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const fetcher = vi.fn(async () => new Response('<html>not found</html>', { status: 404 }));
    const resolver = new DoiCitationResolver(new MemoryCitationCache(), fetcher as unknown as typeof fetch, 1000);
    const request = { kind: 'doi', value: '10.9999/missing' } as const;
    expect((await resolver.resolve(request)).warning).toBe('No record found for @doi:10.9999/missing.');
    await resolver.resolve(request);
    expect(fetcher).toHaveBeenCalledOnce();
    now = 2000;
    await resolver.resolve(request);
    expect(fetcher).toHaveBeenCalledTimes(2);

    const offline = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const flaky = new DoiCitationResolver(new MemoryCitationCache(), offline as unknown as typeof fetch);
    expect((await flaky.resolve(request)).warning).toMatch(/Could not reach doi\.org/);
    await flaky.resolve(request);
    expect(offline).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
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
