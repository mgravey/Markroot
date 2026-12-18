// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { historyKey, UndoTree } from '@markroot/history';
import { rememberProject, setSettingsBackend } from '@markroot/settings';
import { App } from './App.js';
import { SourceEditor } from './components/SourceEditor.js';

const browser = vi.hoisted(() => ({
  trees: new Map<string, unknown>(),
  loads: [] as string[],
}));
vi.mock('./components/SourceEditor.js', () => ({ SourceEditor: vi.fn(() => null) }));
vi.mock('@markroot/history', async (original) => {
  const actual = await original<typeof import('@markroot/history')>();
  return {
    ...actual,
    IndexedDBHistoryBackend: class {
      async load(key: string) {
        browser.loads.push(key);
        return browser.trees.get(key);
      }
      async save(key: string, value: unknown) {
        browser.trees.set(key, structuredClone(value));
      }
    },
  };
});
function folder(name: string) {
  const handle = {
    name,
    requestPermission: vi.fn().mockResolvedValue('granted'),
    isSameEntry: async (other: unknown) => other === handle,
  };
  return handle as typeof handle & FileSystemDirectoryHandle;
}

vi.mock('@markroot/workspace', async (original) => {
  const actual = await original<typeof import('@markroot/workspace')>();
  return {
    ...actual,
    ensureDirectoryPermission: vi.fn().mockResolvedValue('granted'),
    FileSystemAccessWorkspace: class extends actual.MemoryWorkspace {
      readonly skippedEntries = new Set<string>();
      constructor(handle: FileSystemDirectoryHandle) {
        super({ 'drafts/chapters/a.md': `${handle.name} disk`, 'a.md': 'Other file' });
      }
    },
  };
});

it('flushes departing history, isolates project/file keys, restores branches and keeps project shortcuts independent', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  Object.assign(window, { showDirectoryPicker: vi.fn() });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const source = () => vi.mocked(SourceEditor).mock.lastCall![0];
  const click = async (selector: string) => {
    const button = host.querySelector<HTMLButtonElement>(selector);
    expect(button).not.toBeNull();
    await act(async () => {
      button!.click();
    });
  };
  const shortcut = async (key: string, extra: KeyboardEventInit = {}) => {
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...extra }),
      );
    });
  };
  const selectProject = async (name: string) => {
    await shortcut('O', { shiftKey: true });
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
      (button) => button.textContent === name,
    )!;
    expect(item).toBeDefined();
    await act(async () => {
      item.click();
    });
  };
  const path = 'drafts/chapters/a.md';
  const selectFile = async () => {
    await click('button[title="drafts"]');
    await click('button[title="drafts/chapters"]');
    await click(`button[title="${path}"]`);
  };
  const settings = new Map<string, unknown>();
  setSettingsBackend({
    get: async <T>(key: string) => settings.get(key) as T | undefined,
    set: async (key, value) => {
      settings.set(key, value);
    },
    delete: async (key) => {
      settings.delete(key);
    },
  });
  try {
    const two = folder('Two');
    const second = await rememberProject(two);
    const first = await rememberProject(folder('One'));
    await act(async () => {
      root.render(createElement(App));
    });
    expect(host.querySelector('.welcome-footer .agent-guide-link')).not.toBeNull();
    expect(host.querySelector('.status-bar .agent-guide-link')).toBeNull();
    await selectFile();
    await act(async () => {
      source().onChange('One first');
    });
    await shortcut('z');
    await act(async () => {
      source().onChange('One second');
    });
    await selectProject('Two');
    expect(host.querySelector('.tree-row.active')).toBeNull();
    await selectFile();
    const saved = UndoTree.fromJSON(browser.trees.get(historyKey(first.id, path)));
    expect(saved.text).toBe('One second');
    expect(saved.siblings()).toHaveLength(2);
    expect(source().value).toBe('Two disk');
    await act(async () => {
      source().onChange('Two draft');
    });
    await shortcut('z');
    expect(source().value).toBe('Two disk');
    await selectProject('One');
    expect(host.querySelector('.tree-row.active button')?.getAttribute('title')).toBe(path);
    expect(source().value).toBe('One disk');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await click('.status-bar button[aria-label="Copy AI agent guide link"]');
    expect(writeText).toHaveBeenCalledExactlyOnceWith(new URL('agent-guide.md', document.baseURI).href);
    expect(host.querySelector('.status-bar .agent-guide-status')?.textContent).toBe('Link copied');
    await shortcut('y');
    expect(source().value).toBe('One second');
    await shortcut('[', { ctrlKey: false, altKey: true, code: 'BracketLeft' });
    expect(source().value).toBe('One first');
    expect(browser.loads).toEqual([
      historyKey(first.id, path),
      historyKey(second.id, path),
      historyKey(first.id, path),
    ]);
    expect(two.requestPermission).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    setSettingsBackend();
    host.remove();
    delete (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
