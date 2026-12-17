// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { CommentStore } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import { defaultSettings, loadSettings } from '@markroot/settings';
import type { MemoryWorkspace } from '@markroot/workspace';
import { button, changeValue, element, field, mountUi } from '../test/ui-test-utils.js';
import { App } from './App.js';
import { Preview } from './components/Preview.js';
import { SourceEditor } from './components/SourceEditor.js';
import { deferred } from './hooks/hook-test-utils.js';
import { ChromeVoiceCommentTranscriber } from './voice-comment.js';

const path = workspacePath('paper.qmd');
const otherPath = workspacePath('other.qmd');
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
    saveSettings: vi.fn().mockResolvedValue(undefined),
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
        super({ [path]: source, [otherPath]: source.replace('First', 'Other') });
        workspace = this;
      }
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openPaper() {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('showDirectoryPicker', vi.fn());

  const { host } = mountUi(createElement(App));
  const click = (target: HTMLElement) => act(async () => void target.click());
  const flush = async () => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    // The Web Crypto digest runs outside fake timers. Wait for the write and sidecar reload to finish.
    if (host.querySelector('.comments-panel:disabled')) {
      await vi.waitFor(async () => {
        await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
        expect(host.querySelector('.comments-panel:disabled')).toBeNull();
      });
    }
  };

  await flush();
  await click(element(host, 'button[title="paper.qmd"]'));
  await flush();
  return { host, click, flush };
}

it('auto-focuses the new comment box on selection and auto-validates a non-empty draft when selecting a new section', async () => {
  const { host, click, flush } = await openPaper();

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
  expect(element(host, '.comment-context').textContent).toBe('First');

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
  expect(element(host, '.comment-context').textContent).toBe('Second');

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
  expect(element(host, '.comment-context').textContent).toBe('Third');
});

it('keeps text typed before any selection and validates it only after a subsequent section is selected', async () => {
  const { host, click, flush } = await openPaper();
  await click(button(host, 'Comments'));
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await flush();

  const first = { from: source.indexOf('First'), to: source.indexOf('First') + 'First'.length };
  const second = { from: source.indexOf('Second'), to: source.indexOf('Second') + 'Second'.length };
  const textarea = () => field<HTMLTextAreaElement>(host, 'New comment');

  // Type before placing the cursor or selecting any text.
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

it('posts at a caret, then edits the note and its reply without affecting a new draft', async () => {
  const { host, click, flush } = await openPaper();
  await click(button(host, 'Comments'));
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await flush();
  const panel = element(host, '.comments-panel');
  const composer = field<HTMLTextAreaElement>(panel, 'New comment');
  changeValue(composer, 'Add a transition here.');
  expect(button(panel, 'Add comment').disabled).toBe(true);
  const at = source.indexOf('Second');
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect({ from: at, to: at }));
  expect(document.activeElement).toBe(composer);
  expect(element(panel, '.comment-context .point-marker')).toBeDefined();
  act(() => vi.mocked(SourceEditor).mock.lastCall![0].onSelectionComplete?.({ from: at + 1, to: at + 1 }));
  await flush();
  const load = () => new CommentStore(workspace).load(path);
  expect(await load()).toHaveLength(0);
  await click(button(panel, 'Add comment'));
  await flush();
  const [thread] = await load();
  expect(thread!.selector).toMatchObject({ from: at + 1, to: at + 1, exact: '', blockLevel: false });
  expect(element(panel, 'article.active .point-marker')).toBeDefined();
  changeValue(composer, 'Another draft');
  await click(button(panel, 'Edit'));
  const edit = () => field<HTMLTextAreaElement>(panel, 'Edit comment');
  expect(edit().value).toBe('Add a transition here.');
  changeValue(edit(), 'Discard this.');
  act(() => {
    edit().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(document.activeElement).toBe(button(panel, 'Edit'));
  await click(button(panel, 'Edit'));
  expect(edit().value).toBe('Add a transition here.');
  changeValue(edit(), 'Please add a reference.');
  act(() => {
    edit().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
  });
  await flush();
  expect(element(panel, '.message').textContent).toContain('edited');
  expect((await load())[0]!.messages[0]!.body).toBe('Please add a reference.');
  changeValue(field<HTMLInputElement>(panel, 'Reply'), 'See appendix.');
  await click(button(panel, 'Send'));
  await flush();
  await click(button(element(panel, '.message + .message'), 'Edit'));
  changeValue(edit(), 'See Appendix A.');
  const failure = vi.spyOn(workspace, 'writeFileGuarded').mockRejectedValueOnce(new Error('Disk full'));
  await click(button(panel, 'Save edit'));
  await flush();
  expect(edit().value).toBe('See Appendix A.');
  failure.mockRestore();
  await click(button(panel, 'Save edit'));
  await flush();
  expect((await load())[0]!.messages.map(({ body }) => body)).toEqual(['Please add a reference.', 'See Appendix A.']);
  expect(composer.value).toBe('Another draft');
  expect(await workspace.readFile(path)).toBe(source);
});

it('keeps an unsent draft with its document when selecting passages in another file', async () => {
  const { host, click, flush } = await openPaper();
  await click(button(host, 'Comments'));
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await flush();
  const textarea = () => field<HTMLTextAreaElement>(host, 'New comment');
  const select = async (term: string) => {
    const from = source.indexOf(term);
    act(() => vi.mocked(Preview).mock.lastCall![0].onSelect({ from, to: from + term.length }));
    await flush();
  };
  await select('First');
  changeValue(textarea(), 'Only for paper.qmd');
  await click(element(host, 'button[title="other.qmd"]'));
  await flush();
  expect(textarea().value).toBe('');
  await select('Second');
  await select('Third');
  expect(await new CommentStore(workspace).load(otherPath)).toHaveLength(0);
  changeValue(textarea(), 'Only for other.qmd');
  await click(element(host, 'button[title="paper.qmd"]'));
  await flush();
  expect(textarea().value).toBe('Only for paper.qmd');
  expect(await new CommentStore(workspace).load(path)).toHaveLength(0);
});

it('gives each automatic reload five seconds and leaves later notices alone', async () => {
  const { host, click } = await openPaper();
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const reload = async (text: string) => {
    await workspace.writeFile(path, text);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(element(host, '.reload-notice[role="status"]').textContent).toContain('Reloaded paper.qmd');
    expect(vi.mocked(SourceEditor).mock.lastCall![0].value).toBe(text);
  };
  await reload('First change');
  await advance(3000);
  await reload('Second change');
  await advance(4999);
  expect(host.querySelector('.reload-notice')).not.toBeNull();
  await advance(1);
  expect(host.querySelector('.reload-notice')).toBeNull();

  await reload('Third change');
  act(() => vi.mocked(SourceEditor).mock.lastCall![0].onChange('My edit'));
  await click(button(host, 'Save'));
  await advance(5500);
  expect(element(host, '.notice').textContent).toContain('Saved paper.qmd.');
});

it('shows a background reload when the tab becomes visible and allows early dismissal', async () => {
  const { host, click } = await openPaper();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  await workspace.writeFile(path, 'Changed in the background');
  await act(async () => void (await vi.advanceTimersByTimeAsync(1100)));
  expect(vi.mocked(SourceEditor).mock.lastCall![0].value).toBe('Changed in the background');
  await act(async () => void (await vi.advanceTimersByTimeAsync(6000)));
  visibility.mockReturnValue('visible');
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  await click(button(element(host, '.reload-notice'), 'Dismiss notice'));
  expect(host.querySelector('.reload-notice')).toBeNull();
});

it('saves the retained editor text after Keep mine even when it started clean', async () => {
  vi.mocked(loadSettings).mockResolvedValueOnce({ ...defaultSettings(), reloadExternalChanges: false });
  const { host, click, flush } = await openPaper();
  await workspace.writeFile(path, 'External edit');
  await act(async () => void (await vi.advanceTimersByTimeAsync(1100)));
  expect(host.querySelector('.reload-notice')).toBeNull();
  await act(async () => void (await vi.advanceTimersByTimeAsync(6000)));
  await click(button(host, 'Keep mine'));
  await flush();
  expect(await workspace.readFile(path)).toBe('External edit');
  await click(button(host, 'Save'));
  await flush();
  expect(await workspace.readFile(path)).toBe(source);
  expect(host.textContent).toContain('Saved paper.qmd.');
});

it('cancels a held voice shortcut released before microphone permission arrives', async () => {
  vi.mocked(loadSettings).mockResolvedValueOnce({ ...defaultSettings(), aiVoiceComments: true });
  const { host, flush } = await openPaper();
  const permission = deferred<MediaStream>();
  const getUserMedia = vi.fn(() => permission.promise);
  const stop = vi.fn();
  const start = vi.fn();
  vi.stubGlobal('AudioContext', undefined);
  vi.stubGlobal(
    'MediaRecorder',
    class {
      start = start;
    },
  );
  vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia } } }));
  const transcribe = vi.fn();
  vi.spyOn(ChromeVoiceCommentTranscriber.prototype, 'prepare').mockResolvedValue({ transcribe, destroy: vi.fn() });
  const press = (type: string) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent(type, { altKey: true, key: 'v', code: 'KeyV' }));
    });
  press('keydown');
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await act(async () => void (await vi.advanceTimersByTimeAsync(550)));
  expect(getUserMedia).toHaveBeenCalledOnce();
  press('keyup');
  permission.resolve({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await flush();
  expect(stop).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  expect(transcribe).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Dictate');
});

it('zooms only in A4 mode and resets to fit the pane', async () => {
  const { host, click } = await openPaper();
  const preview = () => vi.mocked(Preview).mock.lastCall![0];
  expect(host.querySelector('[aria-label="Zoom in"]')).toBeNull();
  await click(button(host, 'A4 paper view'));
  await click(button(host, 'Zoom in'));
  expect(preview()).toMatchObject({ fontSize: 12, paperZoom: 110 });
  await click(button(host, 'Reset A4 zoom'));
  expect(preview()).toMatchObject({ fontSize: 12, paperZoom: 100 });
  await click(button(host, 'Zoom out'));
  expect(preview()).toMatchObject({ fontSize: 12, paperZoom: 90 });
});

it('keeps the viewer mounted and restores the source split after hiding it', async () => {
  const { host, click } = await openPaper();
  const viewer = element(host, '.right-pane');
  const pane = element(host, '.source-pane');
  const divider = '[aria-label="Resize source and viewer panes"]';
  await click(element(host, '[aria-label="Hide source"]'));
  expect(pane.hidden).toBe(true);
  expect(host.querySelector(divider)).toBeNull();
  expect(vi.mocked(SourceEditor).mock.lastCall![0].focusOnPreviewSelection).toBe(false);
  await click(element(viewer, '[aria-label="Show source"]'));
  expect(pane.hidden).toBe(false);
  expect(host.querySelector(divider)).toBeTruthy();
  expect(element(host, '.right-pane')).toBe(viewer);
});
