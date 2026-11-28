// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isChunkLoadError, PaneErrorBoundary } from './PaneErrorBoundary.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const failing = { current: true };

function Flaky({ text }: { text: string }): ReactNode {
  if (failing.current) throw new Error('boom');
  return createElement('p', { className: 'ok' }, text);
}

function render(resetKeys: readonly unknown[], onError?: () => void) {
  act(() => {
    root.render(
      createElement(PaneErrorBoundary, {
        label: 'Rendered view',
        resetKeys,
        ...(onError ? { onError } : {}),
        children: createElement(Flaky, { text: 'content' }),
      }),
    );
  });
}

beforeEach(() => {
  failing.current = true;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('contains a render error and shows the pane label and message', () => {
  const onError = vi.fn();
  render(['a.md'], onError);
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('Rendered view could not be displayed.');
  expect(alert?.textContent).toContain('boom');
  expect(onError).toHaveBeenCalledOnce();
});

it('retries when the user clicks Try again', () => {
  render(['a.md']);
  failing.current = false;
  act(() => container.querySelector('button')?.click());
  expect(container.querySelector('.ok')?.textContent).toBe('content');
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('retries automatically when a reset key changes, but not on an unrelated re-render', () => {
  render(['a.md']);
  failing.current = false;
  render(['a.md']);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  render(['b.md']);
  expect(container.querySelector('.ok')).not.toBeNull();
});

it('offers a reload for stale lazy chunks', () => {
  expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/GitPanel-x.js'))).toBe(
    true,
  );
  expect(isChunkLoadError(new Error('boom'))).toBe(false);
});
