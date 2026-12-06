// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import type { CitationRecord, CitationRequest, CitationResolver } from '@markroot/citations';
import { mountHook } from './hook-test-utils.js';
import { useResolvedCitations } from './useResolvedCitations.js';

const local: CitationRecord = {
  key: 'smith2020',
  type: 'article',
  title: 'Local',
  source: workspacePath('refs.bib'),
  raw: '@article{smith2020, title={Local}}',
};

function resolverWith(entries: Record<string, string>) {
  return {
    id: 'fake',
    resolve: vi.fn(async (request: CitationRequest) => {
      const bibtex = entries[`${request.kind}:${request.value}`];
      return bibtex
        ? { request, bibtex }
        : { request, warning: `No record found for @${request.kind}:${request.value}.` };
    }),
  } satisfies CitationResolver;
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

it('adds looked-up records under the cited key and exposes their BibTeX for export', async () => {
  const resolver = resolverWith({
    'doi:10.1126/science.abn6697': '@article{Rumpf_2022, title={From white to green}, year={2022}}',
  });
  const setNotice = vi.fn();
  const hook = mountHook(useResolvedCitations, {
    source: 'Known [@smith2020] and new [@doi:10.1126/science.abn6697].',
    local: [local],
    enabled: true,
    setNotice,
    resolver,
    debounceMs: 0,
  });
  unmount = hook.unmount;
  expect(hook.current.citations).toEqual([local]);
  await settle();
  expect(hook.current.citations.map((record) => [record.key, record.year])).toEqual([
    ['smith2020', undefined],
    ['doi:10.1126/science.abn6697', '2022'],
  ]);
  expect(hook.current.bibtex).toBe('@article{doi:10.1126/science.abn6697, title={From white to green}, year={2022}}');
  expect(resolver.resolve).toHaveBeenCalledOnce();
  expect(setNotice).not.toHaveBeenCalled();
});

it('prefers project records, reports missing identifiers, and does nothing when disabled', async () => {
  const resolver = resolverWith({});
  const setNotice = vi.fn();
  const projectDoi = { ...local, key: 'doi:10.1/local' };
  const hook = mountHook(useResolvedCitations, {
    source: '[@doi:10.1/local] [@arxiv:2101.00001]',
    local: [projectDoi],
    enabled: true,
    setNotice,
    resolver,
    debounceMs: 0,
  });
  unmount = hook.unmount;
  await settle();
  expect(resolver.resolve).toHaveBeenCalledTimes(1);
  expect(resolver.resolve.mock.calls[0]![0]).toEqual({ kind: 'arxiv', value: '2101.00001' });
  expect(setNotice).toHaveBeenCalledWith('No record found for @arxiv:2101.00001.');
  expect(hook.current.bibtex).toBeUndefined();

  const off = resolverWith({});
  hook.render({ source: '[@doi:10.2/other]', local: [], enabled: false, setNotice, resolver: off, debounceMs: 0 });
  await settle();
  expect(off.resolve).not.toHaveBeenCalled();
  expect(hook.current.citations).toEqual([]);
  expect(hook.current.statuses.size).toBe(0);
});

it('resolves uncached citations sequentially, exposes pending/error statuses progressively, and retries failed ones', async () => {
  const pendingResolvers = new Map<string, (value: { bibtex?: string; warning?: string }) => void>();
  let inFlight = 0;
  let maxInFlight = 0;
  const clearFailures = vi.fn();
  const resolver = {
    id: 'staged',
    clearFailures,
    resolve: vi.fn(async (request: CitationRequest) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const outcome = await new Promise<{ bibtex?: string; warning?: string }>((resolve) => {
        pendingResolvers.set(`${request.kind}:${request.value}`, resolve);
      });
      inFlight -= 1;
      return { request, ...outcome };
    }),
  } satisfies CitationResolver;

  const setNotice = vi.fn();
  const hook = mountHook(useResolvedCitations, {
    source: '[@doi:10.1000/first] [@doi:10.1000/second]',
    local: [],
    enabled: true,
    setNotice,
    resolver,
    debounceMs: 0,
  });
  unmount = hook.unmount;

  // Before resolution starts, both keys are marked pending.
  expect(hook.current.pendingCount).toBe(2);
  expect(hook.current.failedCount).toBe(0);
  expect(hook.current.statuses.get('doi:10.1000/first')?.state).toBe('pending');
  expect(hook.current.statuses.get('doi:10.1000/second')?.state).toBe('pending');

  await settle();
  // Only the first request has been started; the second waits its turn.
  expect(resolver.resolve).toHaveBeenCalledTimes(1);
  expect(maxInFlight).toBe(1);
  expect(hook.current.progress).toEqual({ completed: 0, total: 2 });

  // Finish the first citation: it updates live while the second starts.
  await act(async () => {
    pendingResolvers.get('doi:10.1000/first')!({ bibtex: '@article{a, title={First}, year={2021}}' });
  });
  await settle();
  expect(hook.current.citations.map((c) => c.key)).toEqual(['doi:10.1000/first']);
  expect(hook.current.statuses.has('doi:10.1000/first')).toBe(false);
  expect(hook.current.statuses.get('doi:10.1000/second')?.state).toBe('pending');
  expect(hook.current.pendingCount).toBe(1);
  expect(resolver.resolve).toHaveBeenCalledTimes(2);
  expect(maxInFlight).toBe(1);

  // Fail the second citation: it turns into error status and notifies once at the end.
  await act(async () => {
    pendingResolvers.get('doi:10.1000/second')!({ warning: 'Could not reach doi.org to look up @doi:10.1000/second.' });
  });
  await settle();
  expect(hook.current.pendingCount).toBe(0);
  expect(hook.current.failedCount).toBe(1);
  expect(hook.current.statuses.get('doi:10.1000/second')).toEqual({
    state: 'error',
    message: 'Could not reach doi.org to look up @doi:10.1000/second.',
  });
  expect(setNotice).toHaveBeenCalledWith('Could not reach doi.org to look up @doi:10.1000/second.');

  // Clicking retry clears failures and re-requests only the failed key.
  act(() => {
    hook.current.retryFailed();
  });
  expect(clearFailures).toHaveBeenCalledOnce();
  expect(hook.current.pendingCount).toBe(1);
  expect(hook.current.failedCount).toBe(0);
  expect(hook.current.statuses.get('doi:10.1000/second')?.state).toBe('pending');

  await settle();
  expect(resolver.resolve).toHaveBeenCalledTimes(3);
  await act(async () => {
    pendingResolvers.get('doi:10.1000/second')!({ bibtex: '@article{b, title={Second}, year={2022}}' });
  });
  await settle();
  expect(hook.current.citations.map((c) => c.key)).toEqual(['doi:10.1000/first', 'doi:10.1000/second']);
  expect(hook.current.statuses.size).toBe(0);
  expect(hook.current.pendingCount).toBe(0);
  expect(hook.current.failedCount).toBe(0);
});

it('loads cached citations immediately without waiting for the network debounce', async () => {
  const resolver = {
    id: 'cached',
    cached: vi.fn(async (request: CitationRequest) =>
      request.value === '10.1000/cached' ? '@article{c, title={Cached}, year={2020}}' : undefined,
    ),
    resolve: vi.fn(async (request: CitationRequest) => ({
      request,
      bibtex: '@article{n, title={Net}, year={2023}}',
    })),
  } satisfies CitationResolver;

  const hook = mountHook(useResolvedCitations, {
    source: '[@doi:10.1000/cached]',
    local: [],
    enabled: true,
    setNotice: vi.fn(),
    resolver,
    debounceMs: 60_000,
  });
  unmount = hook.unmount;
  await settle();
  expect(hook.current.citations.map((c) => c.key)).toEqual(['doi:10.1000/cached']);
  expect(hook.current.statuses.size).toBe(0);
  expect(resolver.resolve).not.toHaveBeenCalled();
});
