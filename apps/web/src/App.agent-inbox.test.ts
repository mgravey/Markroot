// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { commentRevision, CommentStore } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import type { MemoryWorkspace } from '@markroot/workspace';
import { button, changeValue, element, field, mountUi } from '../test/ui-test-utils.js';
import { App } from './App.js';
import { AGENT_INBOX, type AgentInboxItem } from './agent-inbox.js';
import { Preview } from './components/Preview.js';
import { SourceEditor } from './components/SourceEditor.js';

const path = workspacePath('paper.qmd');
const source = '# Intro\n\nFirst paragraph.\n\nSecond paragraph.\n';
let workspace: MemoryWorkspace;
type RegisteredTool = Parameters<NonNullable<Document['modelContext']>['registerTool']>[0];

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
    loadAgentChannelFolders: vi.fn().mockResolvedValue([{ id: 'folder-id', name: 'test' }]),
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

beforeAll(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'modelContext');
});

afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

it('sends selection and thread context, shows pending requests, and distinguishes withdrawal from pickup', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('showDirectoryPicker', vi.fn());
  const tools = new Map<string, RegisteredTool>();
  Object.defineProperty(document, 'modelContext', {
    configurable: true,
    value: { registerTool: (tool: RegisteredTool) => void tools.set(tool.name, tool) },
  });

  const { host } = mountUi(createElement(App));
  const click = (target: HTMLElement) => act(async () => void target.click());
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const send = async (message: string, title = 'Ask AI agent') => {
    const dialog = element<HTMLDialogElement>(host, 'dialog');
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('h2')?.textContent).toBe(title);
    const text = field<HTMLTextAreaElement>(dialog, 'Message');
    expect(text).toBe(document.activeElement);
    expect(text.value).toBe('');
    const submit = button(dialog, 'Send request');
    expect(submit.disabled).toBe(true);
    changeValue(text, message);
    await click(submit);
    expect(host.querySelector('dialog')).toBeNull();
  };

  await advance(1000);
  const status = element(host, '.status-bar');
  // Consent loads and the channel starts through several async steps; keep the fake clock moving until it is up.
  for (let i = 0; i < 50 && !status.querySelector('.agent-channel-status'); i += 1) await advance(100);
  expect(button(status, 'Agent channel on')).toBeDefined();
  const first = { from: 9, to: 14 };
  const second = { from: source.indexOf('Second'), to: source.indexOf('Second') + 6 };
  const threadId = await new CommentStore(workspace).create(
    path,
    source,
    first,
    'Review this phrase.',
    { actorId: 'ada', displayName: 'Ada' },
    await commentRevision(source, null),
  );
  await click(element(host, 'button[title="paper.qmd"]'));
  act(() => vi.mocked(SourceEditor).mock.lastCall![0].onSelection(first));
  await click(button(element(host, '.source-pane'), 'Ask AI agent'));
  await send('Explain the first phrase.');
  act(() => vi.mocked(Preview).mock.lastCall![0].onSelect(second));
  await click(button(element(host, '.viewer-toolbar'), 'Ask AI agent'));
  await send('Check the second phrase.');
  await click(button(host, 'Comments (1)'));
  await act(async () => void (await import('./panels/CommentsPanel.js')));
  await click(button(element(host, 'article'), 'Send to AI agent'));
  await send('Please respond to Ada.', 'Send to AI agent');

  await advance(1000);
  expect(tools.get('inbox')?.annotations?.readOnlyHint).toBe(true);
  const items = (await tools.get('inbox')!.execute({})) as AgentInboxItem[];
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'selection',
        document: path,
        selection: { ...first, line: 3, column: 1, text: 'First' },
        threadId: null,
      }),
      expect.objectContaining({
        kind: 'selection',
        document: path,
        selection: { ...second, line: 5, column: 1, text: 'Second' },
        threadId: null,
      }),
      expect.objectContaining({ kind: 'thread', document: path, threadId, message: 'Please respond to Ada.' }),
    ]),
  );
  expect(await tools.get('state')!.execute({})).toHaveProperty('inbox', 3);
  await click(button(status, 'Agent channel on · 3 waiting'));
  await act(async () => void (await import('./panels/SettingsPanel.js')));
  const inbox = element(host, '.agent-inbox');
  const withdrawn = [...inbox.querySelectorAll('li')].find((item) => item.textContent?.includes('first phrase'))!;
  await click(button(withdrawn, 'Withdraw'));
  await advance(1000);
  expect(status.textContent).not.toContain('picked up');
  expect(button(status, 'Agent channel on · 2 waiting')).toBeDefined();
  const thread = items.find((item) => item.threadId === threadId)!;
  expect(await tools.get('inbox_done')!.execute({ id: thread.id })).toEqual({ removed: true });
  await expect(tools.get('inbox_done')!.execute({ id: thread.id })).rejects.toThrow('not-found:');
  await advance(1000);
  expect(status.textContent).toContain('AI agent picked up your request');
  expect(await workspace.listFiles(AGENT_INBOX)).toHaveLength(1);
  await advance(4000);
  expect(status.textContent).not.toContain('picked up');
});
