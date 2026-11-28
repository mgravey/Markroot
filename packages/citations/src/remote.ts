import { throwIfAborted, type OperationContext } from '@markroot/core';
import type { CitationRequest, CitationResolution, CitationResolver } from './index.js';

// `[@doi:10.1126/science.abn6697]` and `@arxiv:0706.0001v1`, the pandoc-smart-cite syntax.
// Key characters follow Pandoc: internal punctuation is allowed, the key ends on a letter, digit or underscore.
const REMOTE_KEY =
  /(?<![\p{L}\p{N}_])@((?:doi|arxiv):[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#%&+?~/\-()<>;]*[\p{L}\p{N}_)])?)/giu;
const DOI = /^10\.\d{4,9}\/\S+$/i;
const ARXIV = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i;

/** Distinct `doi:` and `arxiv:` citation keys used in a document, as written. */
export function remoteCitationKeys(source: string): readonly string[] {
  const keys = new Set<string>();
  for (const match of source.matchAll(REMOTE_KEY)) if (remoteRequest(match[1]!)) keys.add(match[1]!);
  return [...keys];
}

/** `doi:10.x/y` → DOI request; `arxiv:2101.00001v2` → arXiv request. Undefined for other or malformed keys. */
export function remoteRequest(key: string): CitationRequest | undefined {
  const [prefix, ...rest] = key.split(':');
  const value = rest.join(':');
  if (prefix?.toLowerCase() === 'doi' && DOI.test(value)) return { kind: 'doi', value };
  if (prefix?.toLowerCase() === 'arxiv' && ARXIV.test(value)) return { kind: 'arxiv', value };
  return undefined;
}

/** DOIs are case-insensitive, so one cache entry serves every spelling of a key. */
export function cacheKey(request: CitationRequest): string {
  return `${request.kind}:${request.value}`.toLowerCase();
}

/** The DOI to look up. arXiv papers have DataCite DOIs (`10.48550/arXiv.<id>`), registered without the version. */
export function lookupDoi(request: CitationRequest): string | undefined {
  if (request.kind === 'doi') return request.value;
  if (request.kind === 'arxiv') return `10.48550/arXiv.${request.value.replace(/v\d+$/i, '')}`;
  return undefined;
}

/** Replaces the entry key, keeping the entry type, so `[@doi:…]` matches the fetched record. */
export function rekeyBibtex(bibtex: string, key: string): string {
  return bibtex
    .trim()
    .replace(/^@\s*(\w+)\s*([{(])\s*[^,]*,/, (_whole, type: string, open: string) => `@${type}${open}${key},`);
}

export interface CitationCache {
  get(key: string): Promise<string | undefined>;
  put(key: string, bibtex: string): Promise<void>;
}

/** BibTeX fetched from doi.org (Crossref and DataCite content negotiation), cached in the browser only. */
export class DoiCitationResolver implements CitationResolver {
  readonly id = 'doi.org';
  /** Recent failures, kept in memory so a missing DOI is not requested on every keystroke. */
  private readonly failures = new Map<string, { readonly at: number; readonly warning: string }>();

  constructor(
    private readonly cache: CitationCache,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly retryAfterMs = 5 * 60 * 1000,
  ) {}

  async resolve(request: CitationRequest, context?: OperationContext): Promise<CitationResolution> {
    const doi = lookupDoi(request);
    if (!doi) return { request, warning: `Unsupported citation @${request.kind}:${request.value}.` };
    const key = cacheKey(request);
    const cached = await this.cache.get(key).catch(() => undefined);
    if (cached) return { request, bibtex: cached };
    const failure = this.failures.get(key);
    if (failure && Date.now() - failure.at < this.retryAfterMs) return { request, warning: failure.warning };
    throwIfAborted(context);
    try {
      const response = await this.fetcher(`https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`, {
        headers: { Accept: 'application/x-bibtex' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        ...(context?.signal ? { signal: context.signal } : {}),
      });
      const text = response.ok ? (await response.text()).trim() : '';
      if (!text.startsWith('@')) {
        const warning =
          response.status === 404
            ? `No record found for @${request.kind}:${request.value}.`
            : `Could not look up @${request.kind}:${request.value} (HTTP ${response.status}).`;
        this.failures.set(key, { at: Date.now(), warning });
        return { request, warning };
      }
      await this.cache.put(key, text).catch(() => undefined);
      this.failures.delete(key);
      return { request, bibtex: text };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      // Offline or blocked: try again on the next render instead of remembering the failure.
      return { request, warning: `Could not reach doi.org to look up @${request.kind}:${request.value}.` };
    }
  }
}

/** Least-recently-used in-memory cache; also the fallback when IndexedDB is unavailable. */
export class MemoryCitationCache implements CitationCache {
  private readonly entries = new Map<string, string>();
  constructor(private readonly limit = 1000) {}
  async get(key: string): Promise<string | undefined> {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }
  async put(key: string, bibtex: string): Promise<void> {
    this.entries.delete(key);
    this.entries.set(key, bibtex);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
  }
}

const DATABASE = 'markroot-citations';
const STORE = 'remote';
const USED_AT = 'usedAt';

interface StoredCitation {
  readonly key: string;
  readonly bibtex: string;
  readonly usedAt: number;
}

/**
 * Browser-local cache of fetched BibTeX in IndexedDB, keeping the `limit` most recently used entries.
 * Nothing is written to the project folder.
 */
export class IndexedDbCitationCache implements CitationCache {
  private database: Promise<IDBDatabase> | undefined;
  constructor(
    private readonly limit = 1000,
    private readonly factory: IDBFactory = indexedDB,
    private readonly now: () => number = Date.now,
  ) {}

  async get(key: string): Promise<string | undefined> {
    const store = (await this.open()).transaction(STORE, 'readwrite').objectStore(STORE);
    const found = await request<StoredCitation | undefined>(store.get(key));
    if (!found) return undefined;
    await request(store.put({ ...found, usedAt: this.now() } satisfies StoredCitation));
    return found.bibtex;
  }

  async put(key: string, bibtex: string): Promise<void> {
    const transaction = (await this.open()).transaction(STORE, 'readwrite');
    const store = transaction.objectStore(STORE);
    await request(store.put({ key, bibtex, usedAt: this.now() } satisfies StoredCitation));
    let excess = (await request(store.count())) - this.limit;
    if (excess > 0) {
      await new Promise<void>((resolve, reject) => {
        const cursor = store.index(USED_AT).openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const current = cursor.result;
          if (!current || excess <= 0) return resolve();
          current.delete();
          excess -= 1;
          current.continue();
        };
      });
    }
    await done(transaction);
  }

  private open(): Promise<IDBDatabase> {
    this.database ??= new Promise((resolve, reject) => {
      const opening = this.factory.open(DATABASE, 1);
      opening.onupgradeneeded = () => {
        const store = opening.result.createObjectStore(STORE, { keyPath: 'key' });
        store.createIndex(USED_AT, USED_AT);
      };
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error);
    });
    return this.database;
  }
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
