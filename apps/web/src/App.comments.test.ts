// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CommentStore } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import type { MemoryWorkspace } from '@markroot/workspace';
import { button, changeValue, element, field, mountUi } from '../test/ui-test-utils.js';
import { App } from './App.js';
import { Preview } from './components/Preview.js';
import { SourceEditor } from './components/SourceEditor.js';

const path = workspacePath('paper.qmd');
const source = '# Intro\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n';
let workspace: MemoryWorkspace;

vi.mock('./components/SourceEditor.js', () => ({ SourceEditor: vi.fn(() => null) }));
vi.mock('./components/Preview.js', () => ({ Preview: vi.fn(() => null) }));
vi.mock('@markroot/history', async (original) => {
  const actual = await original<typeof import('@markroot/history')>();
  return {
    ...actual,
    IndexedDBHistoryBackend: class {
      async load() {
        return undefined;
      }
      async save() {}
    },
  };
});
vi.mock('@markroot/settings', async (original) => {
  const actual = await original<typeof import('@markroot/settings')>();
  return {
    ...actual,
    loadSettings: vi.fn().mockResolvedValue(actual.defaultSettings()),
    loadAgentChannelFolders: vi.fn().mockResolvedValue([]),
    loadRecentWorkspace: vi.fn().mockResolvedValue({ name: 'test' }),
    listRecentProjects: vi.fn().mockResolvedValue([]),
    rememberProject: vi.fn().mockResolvedValue(undefined),
    workspaceIdFor: vi.fn().mockResolvedValue('folder-id'),
    loadPendingSession: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock('@markroot/workspace', async (original) => {
  const actual = await original<typeof import('@markroot/workspace')>();
  return {
    ...actual,
    ensureDirectoryPermission: vi.fn().mockResolvedValue('granted'),
    FileSystemAccessWorkspace: class extends actual.MemoryWorkspace {
      readonly skippedEntries = new Set<string>();
      constructor() {
        super({ [path]: source });
        workspace = this;
      }
    },
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('auto-focuses the new comment box on selection and auto-validates a non-empty draft when selecting a new section', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('showDirectoryPicker', vi.fn());

  const { host } = mountUi(createElement(App));
  const click = (target: HTMLElement) => act(async () => void target.click());
  const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));

  await flush();
  await click(element(host, 'button[title="paper.qmd"]'));
  await flush();

  const first = { from: source.indexOf('First'), to: source.indexOf('First') + 'First'.length };
  const second = { from: source.indexOf('Second'), to: source.indexOf('Second') + 'Second'.length };
  const third = { from: source.indexOf('Third'), to: source.indexOf('Third') + 'Third'.length };

  // When the Comments panel is closed, SourceEditor keeps focusOnPreviewSelection enabled.
  expect(vi.mocked(SourceEditor).mock.lastCall![0].focusOnPreviewSelection).toBe(true);

  // Open the Comments panel.
  await click(button(host, 'Comments'));
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await flush();

  const textarea = () => field<HTMLTextAreaElement>(host, 'New comment');
  expect(vi.mocked(SourceEditor).mock.lastCall![0].focusOnPreviewSelection).toBe(false);
  expect(document.activeElement).not.toBe(textarea());

  // Selecting text in Preview focuses the new comment textarea so dictation can start immediately.
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect(first));
  await flush();
  expect(document.activeElement).toBe(textarea());
  expect(host.textContent).toContain(`Selected range: ${first.from}–${first.to}`);

  // Dictate a comment for the first selection.
  changeValue(textarea(), 'Clarify the opening claim.');
  expect(textarea().value).toBe('Clarify the opening claim.');

  // Selecting the exact same section keeps the draft without submitting it.
  textarea().blur();
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect(first));
  await flush();
  expect(document.activeElement).toBe(textarea());
  expect(textarea().value).toBe('Clarify the opening claim.');
  expect(await new CommentStore(workspace).load(path)).toHaveLength(0);

  // Selecting a new section in Preview validates the first comment, clears the box, and re-focuses it.
  textarea().blur();
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect(second));
  await flush();

  let threads = await new CommentStore(workspace).load(path);
  expect(threads).toHaveLength(1);
  expect(threads[0]!.selector.exact).toBe('First');
  expect(threads[0]!.messages[0]!.body).toBe('Clarify the opening claim.');
  expect(textarea().value).toBe('');
  expect(document.activeElement).toBe(textarea());
  expect(host.textContent).toContain(`Selected range: ${second.from}–${second.to}`);

  // Dictate a second comment, then drag-select a third section in SourceEditor (starting with collapsed pointerdown).
  changeValue(textarea(), 'Add a reference here.');
  textarea().blur();
  act(() => {
    const editorProps = vi.mocked(SourceEditor).mock.lastCall![0];
    editorProps.onSelection({ from: third.from, to: third.from });
    editorProps.onSelection({ from: third.from, to: third.from + 2 });
    editorProps.onSelection(third);
    editorProps.onSelectionComplete?.(third);
  });
  await flush();

  threads = await new CommentStore(workspace).load(path);
  expect(threads).toHaveLength(2);
  const secondThread = threads.find((thread) => thread.selector.exact === 'Second');
  expect(secondThread?.messages[0]?.body).toBe('Add a reference here.');
  expect(textarea().value).toBe('');
  expect(document.activeElement).toBe(textarea());
  expect(host.textContent).toContain(`Selected range: ${third.from}–${third.to}`);
});

it('keeps text typed before any selection and validates it only after a subsequent section is selected', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('showDirectoryPicker', vi.fn());

  const { host } = mountUi(createElement(App));
  const click = (target: HTMLElement) => act(async () => void target.click());
  const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(100)));

  await flush();
  await click(element(host, 'button[title="paper.qmd"]'));
  await flush();
  await click(button(host, 'Comments'));
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await flush();

  const first = { from: source.indexOf('First'), to: source.indexOf('First') + 'First'.length };
  const second = { from: source.indexOf('Second'), to: source.indexOf('Second') + 'Second'.length };
  const textarea = () => field<HTMLTextAreaElement>(host, 'New comment');

  // Type before selecting anything (range is 0–0).
  changeValue(textarea(), 'Typed before selecting.');
  textarea().blur();

  // First selection anchors the draft rather than discarding or failing.
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect(first));
  await flush();
  expect(textarea().value).toBe('Typed before selecting.');
  expect(document.activeElement).toBe(textarea());
  expect(await new CommentStore(workspace).load(path)).toHaveLength(0);

  // Second selection validates the anchored draft on the first section.
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect(second));
  await flush();
  const threads = await new CommentStore(workspace).load(path);
  expect(threads).toHaveLength(1);
  expect(threads[0]!.selector.exact).toBe('First');
  expect(threads[0]!.messages[0]!.body).toBe('Typed before selecting.');
  expect(textarea().value).toBe('');
  expect(document.activeElement).toBe(textarea());
});
