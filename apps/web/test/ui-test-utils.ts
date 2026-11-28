import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { onTestFinished } from 'vitest';

export function mountUi(initial: ReactElement) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
  });
  const render = (element: ReactElement) => act(() => root.render(element));
  render(initial);
  return { host, render };
}

export function element<T extends HTMLElement>(scope: ParentNode, selector: string): T {
  const found = scope.querySelector<T>(selector);
  if (!found) throw new Error(`Missing element: ${selector}`);
  return found;
}

export function button(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

export function field<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
  scope: ParentNode,
  label: string,
): T {
  const found = [...scope.querySelectorAll('input, textarea, select')].find(
    (item): item is T =>
      item.getAttribute('aria-label') === label ||
      Array.from((item as T).labels ?? []).some((entry) => entry.textContent?.trim().startsWith(label)),
  );
  if (!found) throw new Error(`Missing field: ${label}`);
  return found;
}

export function click(control: HTMLElement) {
  act(() => control.click());
}

export function changeValue(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  act(() => {
    // Use the DOM setter so React observes the same value change as a native edit.
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')?.set;
    setter?.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}
