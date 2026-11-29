// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { BasicDocumentEngine } from '@markroot/rendering';
import type { MemoryWorkspace } from '@markroot/workspace';
import { App } from './App.js';
import type { AgentTabState } from './agent-channel.js';
import { SourceEditor } from './components/SourceEditor.js';
import { deferred } from './hooks/hook-test-utils.js';

const path = workspacePath('paper.qmd');
let disk: MemoryWorkspace;
vi.mock('./components/SourceEditor.js', () => ({ SourceEditor: vi.fn(() => null) }));
vi.mock('@markroot/settings', async (original) => {
  const actual = await original<typeof import('@markroot/settings')>();
  return {
    ...actual,
    loadSettings: vi.fn().mockResolvedValue(actual.defaultSettings()),
    loadRecentWorkspace: vi.fn().mockResolvedValue({ name: 'test' }),
    listRecentProjects: vi.fn().mockResolvedValue([]),
    rememberProject: vi.fn().mockResolvedValue(undefined),
    workspaceIdFor: vi.fn().mockResolvedValue('test-folder'),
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
        super({ 'paper.qmd': 'Before [@old].' });
        disk = this;
      }
    },
  };
});

it('checks disk immediately, waits for the matching render and reports conflicts with editor diagnostics', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  Object.assign(window, { showDirectoryPicker: vi.fn() });
  type Registered = Parameters<NonNullable<Document['modelContext']>['registerTool']>[0];
  const registered = new Map<string, Registered>();
  Object.defineProperty(document, 'modelContext', {
    configurable: true,
    value: { registerTool: (tool: Registered) => registered.set(tool.name, tool) },
  });
  const gate = deferred();
  const originalRender = BasicDocumentEngine.prototype.render;
  const render = vi.spyOn(BasicDocumentEngine.prototype, 'render').mockImplementation(async function (
    this: BasicDocumentEngine,
    request,
    context,
  ) {
    if (request.snapshot.source.startsWith('New')) await gate.promise;
    return originalRender.call(this, request, context);
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const state = async () => (await registered.get('state')!.execute({})) as AgentTabState;
  try {
    await act(async () => root.render(createElement(App)));
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="paper.qmd"]')!.click());
    await advance(120);
    const oldVersion = (await disk.stat(path)).version;
    expect(await state()).toMatchObject({
      document: { version: oldVersion, rendered: true, externalChange: null },
      diagnostics: { unresolvedCitations: ['old'] },
    });

    await disk.writeFile(path, 'New [@replacement].\n\n![Map](missing.png)');
    const version = (await disk.stat(path)).version;
    const check = registered.get('check')!;
    expect(check.annotations?.readOnlyHint).toBe(true);
    const settled = vi.fn();
    let result!: Promise<unknown>;
    await act(async () => {
      result = Promise.resolve(check.execute({ path })).then(settled);
    });
    expect(vi.mocked(SourceEditor).mock.lastCall?.[0].value).toMatch(/^New/);
    expect(await state()).toMatchObject({
      document: { version, rendered: false },
      diagnostics: { unresolvedCitations: [], warnings: [] },
    });
    await advance(200);
    expect(settled).not.toHaveBeenCalled();
    await act(async () => gate.resolve());
    await advance(100);
    await result;
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      path,
      version,
      dirty: false,
      conflict: false,
      diagnostics: { unresolvedCitations: ['replacement'], warnings: ['Local image not found: missing.png'] },
    });

    act(() => vi.mocked(SourceEditor).mock.lastCall![0].onChange('My edits [@mine].'));
    await advance(120);
    await disk.writeFile(path, 'External edits [@theirs].');
    await act(async () => {
      result = Promise.resolve(check.execute({}));
    });
    await advance(100);
    expect(await result).toEqual({
      path,
      version,
      dirty: true,
      conflict: true,
      diagnostics: { unresolvedCitations: ['mine'], warnings: [] },
    });
    expect(await state()).toMatchObject({ document: { version, externalChange: 'conflict', rendered: true } });
  } finally {
    act(() => root.unmount());
    host.remove();
    render.mockRestore();
    delete (document as { modelContext?: unknown }).modelContext;
    delete (window as Window & { showDirectoryPicker?: unknown }).showDirectoryPicker;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
