// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { UnsupportedBrowser, unsupportedReason } from './UnsupportedBrowser.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('passes browsers with the picker and explains why it is missing otherwise', () => {
  expect(unsupportedReason({ isSecureContext: false })).toBe('insecure-context');
  expect(unsupportedReason({ isSecureContext: true })).toBe('no-directory-picker');
  expect(unsupportedReason({ isSecureContext: true, showDirectoryPicker: () => undefined })).toBeUndefined();
});

it('names the browsers to use', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() => root.render(createElement(UnsupportedBrowser, { reason: 'no-directory-picker' })));
  expect(container.querySelector('h1')?.textContent).toBe('Please open Markroot in Chrome or Edge');
  expect(container.textContent).toContain('Firefox and Safari do not offer it yet');
  act(() => root.render(createElement(UnsupportedBrowser, { reason: 'insecure-context' })));
  expect(container.querySelector('h1')?.textContent).toBe('Markroot needs a secure connection');
  act(() => root.unmount());
});
