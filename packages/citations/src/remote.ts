import { isAbortError, MarkrootError, throwIfAborted, type OperationContext } from '@markroot/core';
import type { CitationRequest, CitationResolution, CitationResolver } from './index.js';

// `[@doi:10.1126/science.abn6697]` and `@arxiv:0706.0001v1`, the pandoc-smart-cite syntax.
// Same key characters as the preview renderer (Pandoc's internal punctuation); keys end on a letter, digit or _.
const REMOTE_KEY = /(?<![\p{L}\p{N}_])@((?:doi|arxiv):[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#%&+?~/-]*[\p{L}\p{N}_])?)/giu;
const DOI = /^10\.\d{4,9}\/\S+$/i;
const ARXIV = /^(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?$/i;

export interface RemoteCitationMatch {
  readonly key: string;
  readonly from: number;
  readonly to: number;
}

/** Every valid `@doi:` and `@arxiv:` occurrence in a document, with exact source offsets including the leading `@`. */
export function remoteCitationMatches(source: string): readonly RemoteCitationMatch[] {
  const matches: RemoteCitationMatch[] = [];
  for (const match of source.matchAll(REMOTE_KEY)) {
    const key = match[1]!;
    if (!remoteRequest(key)) continue;
    matches.push({ key, from: match.index, to: match.index + match[0].length });
  }
  return matches;
}

/** Distinct `doi:` and `arxiv:` citation keys used in a document, as written. */
export function remoteCitationKeys(source: string): readonly string[] {
  const keys = new Set<string>();
  for (const match of remoteCitationMatches(source)) keys.add(match.key);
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

export interface DoiCitationResolverOptions {
  /** Minimum delay between consecutive uncached network requests (default 350ms). */
  readonly minIntervalMs?: number;
  /** Maximum retries on HTTP 429, 5xx, or transient network errors (default 2). */
  readonly maxRetries?: number;
  /** Base delay before the first retry, doubled on subsequent retries (default 1000ms). */
  readonly retryDelayMs?: number;
  /** Custom clock for tests. */
  readonly now?: () => number;
  /** Custom abortable delay for tests. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Connectivity check; when false, network errors fail fast without retrying. */
  readonly isOnline?: () => boolean;
}

const DEFAULT_MIN_INTERVAL_MS = 350;
const MAX_ADAPTIVE_INTERVAL_MS = 1500;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 1000;
const MAX_RETRY_AFTER_MS = 10_000;
const MAX_CONSECUTIVE_NETWORK_FAILURES = 3;

/** BibTeX fetched from doi.org (Crossref and DataCite content negotiation), cached in the browser only. */
export class DoiCitationResolver implements CitationResolver {
  readonly id = 'doi.org';
  /** Recent non-transient failures, kept in memory so a missing DOI is not requested on every keystroke. */
  private readonly failures = new Map<string, { readonly at: number; readonly warning: string }>();
  private readonly minIntervalMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly isOnline: () => boolean;
  private networkQueue: Promise<void> = Promise.resolve();
  private lastNetworkAt = 0;
  private currentIntervalMs: number;
  private consecutiveNetworkFailures = 0;

  constructor(
    private readonly cache: CitationCache,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly retryAfterMs = 5 * 60 * 1000,
    options: DoiCitationResolverOptions = {},
  ) {
    this.minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS);
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? abortableSleep;
    this.isOnline = options.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
    this.currentIntervalMs = this.minIntervalMs;
  }

  async cached(request: CitationRequest): Promise<string | undefined> {
    if (!lookupDoi(request)) return undefined;
    return this.cache.get(cacheKey(request)).catch(() => undefined);
  }

  clearFailures(): void {
    this.failures.clear();
    this.consecutiveNetworkFailures = 0;
    this.currentIntervalMs = this.minIntervalMs;
  }

  async resolve(request: CitationRequest, context?: OperationContext): Promise<CitationResolution> {
    const doi = lookupDoi(request);
    if (!doi) return { request, warning: `Unsupported citation @${request.kind}:${request.value}.` };
    const key = cacheKey(request);
    const cached = await this.cache.get(key).catch(() => undefined);
    if (cached) return { request, bibtex: cached };
    const failure = this.failures.get(key);
    if (failure && this.now() - failure.at < this.retryAfterMs) return { request, warning: failure.warning };
    throwIfAborted(context);
    return this.scheduleNetwork(context, async () => {
      // Re-check cache and remembered failures once we reach the front of the queue (deduplicates same DOI).
      const lateCached = await this.cache.get(key).catch(() => undefined);
      if (lateCached) return { request, bibtex: lateCached };
      const lateFailure = this.failures.get(key);
      if (lateFailure && this.now() - lateFailure.at < this.retryAfterMs)
        return { request, warning: lateFailure.warning };
      return this.fetchWithRetry(request, doi, key, context);
    });
  }

  private async fetchWithRetry(
    request: CitationRequest,
    doi: string,
    key: string,
    context?: OperationContext,
  ): Promise<CitationResolution> {
    for (let attempt = 0; ; attempt += 1) {
      if (attempt === 0 && this.lastNetworkAt > 0) {
        const wait = this.currentIntervalMs - (this.now() - this.lastNetworkAt);
        if (wait > 0) await this.sleep(wait, context?.signal);
      }
      throwIfAborted(context);
      this.lastNetworkAt = this.now();
      try {
        const response = await this.fetcher(`https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`, {
          headers: { Accept: 'application/x-bibtex' },
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          ...(context?.signal ? { signal: context.signal } : {}),
        });
        if (isTransientHttpStatus(response.status)) {
          this.consecutiveNetworkFailures = 0;
          this.slowDown();
          if (attempt < this.maxRetries) {
            const retryAfter = parseRetryAfterMs(response.headers?.get?.('Retry-After') ?? null, this.now());
            const delay = retryAfter ?? this.retryDelayMs * 2 ** attempt;
            await this.sleep(delay, context?.signal);
            continue;
          }
          const warning =
            response.status === 429
              ? `doi.org rate-limited lookup for @${request.kind}:${request.value} (HTTP 429).`
              : `Could not look up @${request.kind}:${request.value} (HTTP ${response.status}).`;
          return { request, warning };
        }
        this.consecutiveNetworkFailures = 0;
        const text = response.ok ? (await response.text()).trim() : '';
        if (!text.startsWith('@')) {
          const warning =
            response.status === 404
              ? `No record found for @${request.kind}:${request.value}.`
              : `Could not look up @${request.kind}:${request.value} (HTTP ${response.status}).`;
          this.failures.set(key, { at: this.now(), warning });
          return { request, warning };
        }
        this.speedUp();
        await this.cache.put(key, text).catch(() => undefined);
        this.failures.delete(key);
        return { request, bibtex: text };
      } catch (error) {
        if (isCancelled(error)) throw error;
        this.slowDown();
        const shouldRetry =
          attempt < this.maxRetries &&
          this.isOnline() &&
          this.consecutiveNetworkFailures < MAX_CONSECUTIVE_NETWORK_FAILURES;
        if (shouldRetry) {
          await this.sleep(this.retryDelayMs * 2 ** attempt, context?.signal);
          continue;
        }
        this.consecutiveNetworkFailures += 1;
        // Offline or blocked: try again on the next attempt instead of remembering the failure.
        return { request, warning: `Could not reach doi.org to look up @${request.kind}:${request.value}.` };
      }
    }
  }

  private slowDown(): void {
    if (this.minIntervalMs === 0) return;
    this.currentIntervalMs = Math.min(
      MAX_ADAPTIVE_INTERVAL_MS,
      Math.max(Math.round(this.currentIntervalMs * 1.5), 700),
    );
  }

  private speedUp(): void {
    if (this.currentIntervalMs <= this.minIntervalMs) return;
    this.currentIntervalMs = Math.max(this.minIntervalMs, Math.round(this.currentIntervalMs * 0.85));
  }

  private scheduleNetwork<T>(context: OperationContext | undefined, task: () => Promise<T>): Promise<T> {
    const previous = this.networkQueue;
    let release!: () => void;
    this.networkQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return (async () => {
      try {
        await waitForQueue(previous, context?.signal);
      } catch (error) {
        void previous.finally(release);
        throw error;
      }
      try {
        throwIfAborted(context);
        return await task();
      } finally {
        release();
      }
    })();
  }
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 504);
}

function isCancelled(error: unknown): boolean {
  return isAbortError(error) || (error instanceof MarkrootError && error.code === 'ABORTED');
}

function createAbortError(): Error {
  const error = new Error('Operation cancelled.');
  error.name = 'AbortError';
  return error;
}

function parseRetryAfterMs(header: string | null, nowMs: number): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - nowMs));
  return undefined;
}

function waitForQueue(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous;
  if (signal.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    previous.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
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
