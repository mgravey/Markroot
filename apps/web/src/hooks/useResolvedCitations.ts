import { useEffect, useMemo, useRef, useState } from 'react';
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
import { isAbortError, workspacePath } from '@markroot/core';

/** Shown as the source of looked-up records in the Citations panel. */
const RESOLVED_SOURCE = workspacePath('doi.org');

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
}

/**
 * Resolves `[@doi:…]` and `[@arxiv:…]` citations that are not in the project bibliography (the pandoc-smart-cite
 * syntax). Only the identifier is sent to doi.org; results are cached in this browser, never written to the folder.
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
  const notice = useRef(setNotice);
  notice.current = setNotice;
  const keys = useMemo(() => (enabled && source ? remoteCitationKeys(source) : []), [enabled, source]);
  const keySignature = keys.join('\n');
  const localKeys = useMemo(() => new Set(local.map((record) => record.key)), [local]);
  const missing = useMemo(
    () => (keySignature ? keySignature.split('\n') : []).filter((key) => !localKeys.has(key) && !resolved.has(key)),
    [keySignature, localKeys, resolved],
  );
  const missingSignature = missing.join('\n');

  useEffect(() => {
    if (!missingSignature) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        const active = resolver ?? sharedResolver();
        const found = new Map<string, string>();
        const warnings: string[] = [];
        await Promise.all(
          missingSignature.split('\n').map(async (key) => {
            const request = remoteRequest(key);
            if (!request) return;
            const result = await active.resolve(request, { signal: controller.signal });
            if (result.bibtex) found.set(key, rekeyBibtex(result.bibtex, key));
            else if (result.warning) warnings.push(result.warning);
          }),
        );
        if (controller.signal.aborted) return;
        if (found.size) setResolved((current) => new Map([...current, ...found]));
        if (warnings.length)
          notice.current(warnings.length === 1 ? warnings[0]! : `${warnings[0]} (and ${warnings.length - 1} more)`);
      })().catch((error: unknown) => {
        if (!isAbortError(error)) notice.current(error instanceof Error ? error.message : String(error));
      });
    }, debounceMs);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [missingSignature, resolver, debounceMs]);

  return useMemo(() => {
    const cited = (keySignature ? keySignature.split('\n') : []).filter(
      (key) => !localKeys.has(key) && resolved.has(key),
    );
    if (!cited.length) return { citations: local, bibtex: undefined };
    const bibtex = cited.map((key) => resolved.get(key)!).join('\n\n');
    return { citations: [...local, ...parseBibTeX(bibtex, RESOLVED_SOURCE)], bibtex };
  }, [keySignature, local, localKeys, resolved]);
}
