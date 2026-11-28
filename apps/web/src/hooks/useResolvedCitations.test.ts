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
});
