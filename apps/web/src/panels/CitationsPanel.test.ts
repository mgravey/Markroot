// @vitest-environment jsdom
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import type { CitationRecord } from '@markroot/citations';
import { workspacePath } from '@markroot/core';
import { changeValue, field, mountUi } from '../../test/ui-test-utils.js';
import { CitationsPanel } from './CitationsPanel.js';

const source = workspacePath('references.bib');
const records: CitationRecord[] = [
  { key: 'ocean2024', type: 'article', title: 'Benthic Habitats', author: 'Lina Hill', year: '2024', source, raw: '' },
  { key: 'notes', type: 'misc', author: 'Ada Bay', source, raw: '' },
];

it('shows the bibliography empty state and labels the search input', () => {
  const setQuery = vi.fn();
  const { host } = mountUi(createElement(CitationsPanel, { records: [], query: '', setQuery }));
  expect(host.textContent).toContain('No BibTeX entries found in this folder.');
  expect(host.querySelector('article')).toBeNull();
  changeValue(field<HTMLInputElement>(host, 'Search citations'), 'habitats');
  expect(setQuery).toHaveBeenCalledExactlyOnceWith('habitats');
});

it('renders available metadata and filters by key, title, or author without regard to case', () => {
  const setQuery = vi.fn();
  const { host, render } = mountUi(createElement(CitationsPanel, { records, query: '', setQuery }));
  expect(host.querySelectorAll('article')).toHaveLength(2);
  expect(host.textContent).toContain('Lina Hill · 2024');
  expect(host.textContent).toContain('Untitled reference');
  expect(host.textContent).toContain('Ada Bay');

  for (const [query, key] of [
    ['OCEAN', '@ocean2024'],
    ['HABITATS', '@ocean2024'],
    ['HILL', '@ocean2024'],
    ['BAY', '@notes'],
  ]) {
    render(createElement(CitationsPanel, { records, query: query!, setQuery }));
    expect([...host.querySelectorAll('article code')].map((item) => item.textContent)).toEqual([key]);
  }

  render(createElement(CitationsPanel, { records, query: 'unmatched', setQuery }));
  expect(host.querySelector('article')).toBeNull();
  expect(host.textContent).not.toContain('No BibTeX entries found in this folder.');
});
