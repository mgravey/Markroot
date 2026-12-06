import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DoiCitationResolver,
  IndexedDbCitationCache,
  MemoryCitationCache,
  parseBibTeX,
  rekeyBibtex,
  remoteCitationKeys,
  remoteRequest,
  type CitationRecord,
  type CitationResolver,
} from '@markroot/citations';
import { isAbortError, MarkrootError, workspacePath } from '@markroot/core';
import type { RenderCitationStatus } from '@markroot/rendering';

/** Shown as the source of looked-up records in the Citations panel. */
const RESOLVED_SOURCE = workspacePath('doi.org');
const EMPTY_STATUSES: ReadonlyMap<string, RenderCitationStatus> = new Map();

let defaultResolver: CitationResolver | undefined;
function sharedResolver(): CitationResolver {
  defaultResolver ??= new DoiCitationResolver(
    typeof indexedDB === 'undefined' ? new MemoryCitationCache() : new IndexedDbCitationCache(),
  );
  return defaultResolver;
}

interface Options {
  readonly source: string | undefined;
  /** Records from the project's `.bib` files; these always win over looked-up entries. */
  readonly local: readonly CitationRecord[];
  readonly enabled: boolean;
  readonly setNotice: (notice: string) => void;
  readonly resolver?: CitationResolver;
  readonly debounceMs?: number;
}

export interface ResolvedCitations {
  /** Project records plus looked-up records, for the preview, statistics and Citations panel. */
  readonly citations: readonly CitationRecord[];
  /** BibTeX of the looked-up records cited in this document, for export. */
  readonly bibtex: string | undefined;
  /** Per-key lookup statuses (`pending` while resolving, `error` on failure) for Preview and SourceEditor. */
  readonly statuses: ReadonlyMap<string, RenderCitationStatus>;
  /** Number of remote citations waiting to be resolved. */
  readonly pendingCount: number;
  /** Number of remote citations in the current document that failed to resolve. */
  readonly failedCount: number;
  /** Progress of the current network lookup pass, if one is running. */
  readonly progress: Readonly<{ completed: number; total: number }> | undefined;
  /** Clears failed states for the current document and re-runs their lookups. */
  readonly retryFailed: () => void;
}

/**
 * Resolves `[@doi:…]` and `[@arxiv:…]` citations that are not in the project bibliography (the pandoc-smart-cite
 * syntax). Cached entries resolve immediately; uncached identifiers are fetched one by one from doi.org with polite
 * pacing so bursts are not rate-limited, updating citations live as each one completes.
 */
export function useResolvedCitations({
  source,
  local,
  enabled,
  setNotice,
  resolver,
  debounceMs = 600,
}: Options): ResolvedCitations {
  const [resolved, setResolved] = useState<ReadonlyMap<string, string>>(new Map());
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(new Map());
  const [progress, setProgress] = useState<Readonly<{ completed: number; total: number }>>();
  const [retryNonce, setRetryNonce] = useState(0);
  const resolvedRef = useRef(resolved);
  const failedRef = useRef(failed);
  resolvedRef.current = resolved;
  failedRef.current = failed;
  const notice = useRef(setNotice);
  notice.current = setNotice;

  const keys = useMemo(() => (enabled && source ? remoteCitationKeys(source) : []), [enabled, source]);
  const localKeys = useMemo(() => new Set(local.map((record) => record.key)), [local]);
  const remoteKeys = useMemo(() => keys.filter((key) => !localKeys.has(key)), [keys, localKeys]);
  const remoteKeySignature = remoteKeys.join('\n');

  const retryFailed = useCallback(() => {
    if (!failedRef.current.size) return;
    (resolver ?? sharedResolver()).clearFailures?.();
    const empty = new Map<string, string>();
    failedRef.current = empty;
    setFailed(empty);
    setRetryNonce((count) => count + 1);
  }, [resolver]);

  useEffect(() => {
    const activeKeys = remoteKeySignature ? remoteKeySignature.split('\n') : [];
    const activeKeySet = new Set(activeKeys);

    // Drop failures for keys removed from the document so re-adding or reopening retries them cleanly.
    if (failedRef.current.size > 0) {
      let changed = false;
      const pruned = new Map<string, string>();
      for (const [key, warning] of failedRef.current) {
        if (activeKeySet.has(key)) pruned.set(key, warning);
        else changed = true;
      }
      if (changed) {
        failedRef.current = pruned;
        setFailed(pruned);
      }
    }

    const needed = activeKeys.filter((key) => !resolvedRef.current.has(key) && !failedRef.current.has(key));
    if (!needed.length) {
      setProgress(undefined);
      return;
    }

    const controller = new AbortController();
    let timer: number | undefined;

    void (async () => {
      const active = resolver ?? sharedResolver();
      let remaining = needed;

      // Fast path: load already-cached citations immediately without waiting for debounce.
      if (active.cached) {
        const cachedFound = new Map<string, string>();
        await Promise.all(
          needed.map(async (key) => {
            const request = remoteRequest(key);
            if (!request) return;
            const bibtex = await active.cached!(request);
            if (bibtex) cachedFound.set(key, rekeyBibtex(bibtex, key));
          }),
        );
        if (controller.signal.aborted) return;
        if (cachedFound.size) {
          const next = new Map([...resolvedRef.current, ...cachedFound]);
          resolvedRef.current = next;
          setResolved(next);
          remaining = needed.filter((key) => !cachedFound.has(key));
        }
      }

      if (!remaining.length) {
        setProgress(undefined);
        return;
      }

      // Wait for edits to settle before issuing network requests.
      await new Promise<void>((resolve) => {
        const onAbort = () => {
          if (timer !== undefined) window.clearTimeout(timer);
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        timer = window.setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, debounceMs);
      });
      if (controller.signal.aborted) return;

      const total = remaining.length;
      setProgress({ completed: 0, total });
      const warnings: string[] = [];

      // Resolve sequentially so doi.org / Crossref / DataCite do not rate-limit a concurrent burst,
      // and update state after each citation so resolved references appear progressively.
      for (let index = 0; index < remaining.length; index += 1) {
        if (controller.signal.aborted) return;
        const key = remaining[index]!;
        const request = remoteRequest(key);
        if (!request) {
          setProgress({ completed: index + 1, total });
          continue;
        }
        const result = await active.resolve(request, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.bibtex) {
          const next = new Map(resolvedRef.current);
          next.set(key, rekeyBibtex(result.bibtex, key));
          resolvedRef.current = next;
          setResolved(next);
        } else if (result.warning) {
          warnings.push(result.warning);
          const nextFailed = new Map(failedRef.current);
          nextFailed.set(key, result.warning);
          failedRef.current = nextFailed;
          setFailed(nextFailed);
        }
        setProgress({ completed: index + 1, total });
      }

      if (controller.signal.aborted) return;
      setProgress(undefined);
      if (warnings.length)
        notice.current(warnings.length === 1 ? warnings[0]! : `${warnings[0]} (and ${warnings.length - 1} more)`);
    })().catch((error: unknown) => {
      if (controller.signal.aborted || isCancelled(error)) return;
      setProgress(undefined);
      notice.current(error instanceof Error ? error.message : String(error));
    });

    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      controller.abort();
    };
  }, [remoteKeySignature, resolver, debounceMs, retryNonce]);

  return useMemo(() => {
    const activeKeys = remoteKeySignature ? remoteKeySignature.split('\n') : [];
    const cited: string[] = [];
    let pendingCount = 0;
    let failedCount = 0;
    let statuses: Map<string, RenderCitationStatus> | undefined;

    for (const key of activeKeys) {
      if (resolved.has(key)) {
        cited.push(key);
        continue;
      }
      statuses ??= new Map();
      const warning = failed.get(key);
      if (warning) {
        failedCount += 1;
        statuses.set(key, { state: 'error', message: warning });
      } else {
        pendingCount += 1;
        statuses.set(key, { state: 'pending', message: `Looking up @${key} on doi.org…` });
      }
    }

    const bibtex = cited.length ? cited.map((key) => resolved.get(key)!).join('\n\n') : undefined;
    const citations = bibtex ? [...local, ...parseBibTeX(bibtex, RESOLVED_SOURCE)] : local;
    return {
      citations,
      bibtex,
      statuses: statuses ?? EMPTY_STATUSES,
      pendingCount,
      failedCount,
      progress: pendingCount > 0 ? progress : undefined,
      retryFailed,
    };
  }, [remoteKeySignature, local, resolved, failed, progress, retryFailed]);
}

function isCancelled(error: unknown): boolean {
  return isAbortError(error) || (error instanceof MarkrootError && error.code === 'ABORTED');
}
