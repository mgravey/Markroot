// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createReviewDraft } from '@markroot/review';
import { afterEach, expect, it, vi } from 'vitest';
import * as settings from '@markroot/settings';
import { App } from '../App.js';
import { SourceEditor } from '../components/SourceEditor.js';
import './create.js';

vi.mock('../components/SourceEditor.js', () => ({ SourceEditor: vi.fn(() => null) }));
vi.mock('../components/Preview.js', () => ({ Preview: () => null }));
vi.mock('../workers/review-client.js', () => ({
  createReviewDraftInWorker: async (base: string, branch: string, fingerprint: string) =>
    createReviewDraft(base, branch, fingerprint),
  attributeReviewChangesInWorker: async () => new Map(),
}));
vi.mock('@markroot/settings', async (original) => {
  const actual = await original<typeof import('@markroot/settings')>();
  return {
    ...actual,
    loadSettings: vi.fn().mockResolvedValue({ ...actual.defaultSettings(), autosave: false }),
    loadRecentWorkspace: vi.fn().mockResolvedValue(undefined),
    listRecentProjects: vi.fn().mockResolvedValue([]),
    rememberProject: vi.fn(),
    loadPendingSession: vi.fn(),
    savePendingSession: vi.fn(),
    deletePendingSession: vi.fn(),
  };
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('isolates a direct example link from folder access, drafts and bookmarks, including across reset and exit', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', {
    randomUUID: crypto.randomUUID.bind(crypto),
    subtle: { digest: async (_: string, data: Uint8Array) => createHash('sha256').update(data).digest() },
  });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const editor = () => vi.mocked(SourceEditor).mock.lastCall![0];
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);
    expect(button, host.textContent ?? '').toBeDefined();
    await act(async () => button!.click());
  };
  const expectExample = () =>
    expect(host.querySelector('button[aria-label="Comments (1)"]'), host.textContent ?? '').not.toBeNull();
  try {
    window.history.replaceState(null, '', '/markroot/?example&keep=1');
    await act(async () => root.render(createElement(StrictMode, null, createElement(App))));
    expectExample();
    expect(settings.loadRecentWorkspace).not.toHaveBeenCalled();
    expect(settings.listRecentProjects).not.toHaveBeenCalled();
    expect(editor().path).toBe('paper.qmd');
    const original = editor().value;
    expect(editor().comparisonBase).toBe(original);
    vi.useFakeTimers();
    const edited = original.replace('The sipping window', 'Edited paper');
    await act(async () => editor().onChange(edited));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(550);
    });
    vi.useRealTimers();
    await click('Review suggestions');
    expect(editor().readOnly, host.textContent ?? '').toBe(true);
    await click('Accept all');
    await click('Apply reviewed result');
    expect(editor().value).toContain('cannot separate the two effects');
    expect(editor().value).toContain('Edited paper');
    const reviewed = editor().value;
    await act(async () => editor().onSave());
    await click('tips.md');
    await click('paper.qmd');
    expect(editor().value).toBe(reviewed);
    await click('Reset example');
    expect(confirm).toHaveBeenCalled();
    expect(editor().value).toBe(reviewed);
    confirm.mockReturnValue(true);
    await click('Reset example');
    expectExample();
    expect(editor().value).toBe(original);
    expect(settings.rememberProject).not.toHaveBeenCalled();
    expect(settings.loadPendingSession).not.toHaveBeenCalled();
    expect(settings.savePendingSession).not.toHaveBeenCalled();
    expect(settings.deletePendingSession).not.toHaveBeenCalled();
    const picker = vi.fn();
    vi.stubGlobal('showDirectoryPicker', picker);
    await click('Exit example');
    expect(location.pathname + location.search).toBe('/markroot/?keep=1');
    expect(settings.loadRecentWorkspace).toHaveBeenCalled();
    await click('Try an example');
    expectExample();
    expect(new URLSearchParams(location.search).has('example')).toBe(true);
    expect(picker).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
