// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { MemoryWorkspace } from '@markroot/workspace';
import { deferred, mountHook } from './hook-test-utils.js';
import { usePreviewRender } from './usePreviewRender.js';

describe('changes to local figures', () => {
  let unmount: (() => void) | undefined;
  afterEach(() => {
    unmount?.();
    unmount = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function setup(source: string) {
    vi.useFakeTimers();
    const workspace = new MemoryWorkspace({ 'figures/plot.png': 'old', 'figures/key.png': 'key' });
    const read = vi.spyOn(workspace, 'readBytes');
    let id = 0;
    const create = vi.fn((_blob: Blob) => `blob:figure-${++id}`);
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = create;
        static override revokeObjectURL = revoke;
      },
    );
    const session = new DocumentSession(workspacePath('paper/draft.qmd'), source);
    const options = {
      workspace,
      workspacePaths: ['figures/plot.png', 'figures/key.png'],
      previewSnapshot: session.snapshot(),
      citations: [],
      allowRemoteResources: false,
      baseSource: undefined,
      reportError: vi.fn(),
    };
    const hook = mountHook(usePreviewRender, options);
    unmount = hook.unmount;
    return { hook, options, session, workspace, read, create, revoke };
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it('rechecks the same figure path when the manuscript is reloaded', async () => {
    const { workspace, session, hook, options, read, create } = setup('![Plot](../figures/plot.png)');
    await advance(100);
    expect(hook.current.rendered?.html).toContain('blob:figure-1');
    await workspace.writeFile(workspacePath('figures/plot.png'), 'updated');
    session.replace('Revised text.\n\n![Plot](../figures/plot.png)', 'external');
    hook.render({ ...options, previewSnapshot: session.markSaved() });
    await advance(100);
    expect(hook.current.rendered?.html).toContain('Revised text.');
    expect(hook.current.rendered?.html).toContain('blob:figure-2');
    expect(await create.mock.calls[1]![0].text()).toBe('updated');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('refreshes only a changed chunk figure while the manuscript has unsaved edits', async () => {
    const { workspace, session, hook, options, read, create, revoke } = setup(
      '```{r fig-plot}\nknitr::include_graphics("../figures/plot.png")\n```\n\n![Key](../figures/key.png)',
    );
    const draft = session.replace(`Unsaved.\n\n${session.snapshot().source}`);
    hook.render({ ...options, previewSnapshot: draft });
    await advance(100);
    const original = hook.current.rendered;
    expect(original?.objectUrls).toEqual(['blob:figure-1', 'blob:figure-2']);
    await advance(1100);
    expect(hook.current.rendered).toBe(original);
    await workspace.writeFile(workspacePath('figures/plot.png'), 'new');
    await advance(1100);
    expect(hook.current.rendered?.objectUrls).toEqual(['blob:figure-3', 'blob:figure-2']);
    expect(hook.current.rendered?.html).toContain('blob:figure-3');
    expect(await create.mock.calls[2]![0].text()).toBe('new');
    expect(read).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenCalledTimes(3);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:figure-1');
    expect(session.snapshot()).toEqual(draft);
    expect(hook.current.renderedSnapshot).toBe(draft);
    expect(options.reportError).not.toHaveBeenCalled();
  });

  it('notices a missing image appearing and disappearing on focus', async () => {
    const { workspace, hook, revoke } = setup('![Map](../map.png)');
    await advance(100);
    expect(hook.current.rendered?.warnings).toContain('Local image not found: ../map.png');
    await workspace.writeFile(workspacePath('map.png'), 'map');
    window.dispatchEvent(new Event('focus'));
    await advance(100);
    expect(hook.current.rendered?.html).toContain('blob:figure-1');
    expect(hook.current.rendered?.warnings).toEqual([]);
    await workspace.remove(workspacePath('map.png'));
    window.dispatchEvent(new Event('focus'));
    await advance(100);
    expect(hook.current.rendered?.html).toContain('image-missing');
    expect(revoke).toHaveBeenCalledWith('blob:figure-1');
  });

  it('avoids a stat per keystroke without postponing figure checks during continuous edits', async () => {
    const { workspace, session, hook, options, create } = setup('![Plot](../figures/plot.png)');
    const stat = vi.spyOn(workspace, 'stat');
    await advance(100);
    await workspace.writeFile(workspacePath('figures/plot.png'), 'new');
    for (let i = 0; i < 7; i++) {
      hook.render({ ...options, previewSnapshot: session.replace(session.snapshot().source + 'a') });
      await advance(200);
    }
    expect(stat).toHaveBeenCalledTimes(2);
    expect(await create.mock.calls[1]![0].text()).toBe('new');
    expect(hook.current.rendered?.html).toContain('blob:figure-2');
  });

  it('keeps the existing image during a slow refresh and discards the read after switching folders', async () => {
    const { workspace, hook, options, read, create, revoke } = setup('![Plot](../figures/plot.png)');
    await advance(100);
    const delayed = deferred<Uint8Array>();
    read.mockReturnValueOnce(delayed.promise);
    await workspace.writeFile(workspacePath('figures/plot.png'), 'new');
    await advance(2200);
    expect(read).toHaveBeenCalledTimes(2);
    expect(hook.current.rendered?.html).toContain('blob:figure-1');
    expect(revoke).not.toHaveBeenCalled();

    const next = new MemoryWorkspace({ 'figures/plot.png': 'two' });
    hook.render({ ...options, workspace: next });
    await advance(100);
    delayed.resolve(new TextEncoder().encode('new'));
    await advance(1100);
    expect(create).toHaveBeenCalledTimes(2);
    expect(await create.mock.calls[1]![0].text()).toBe('two');
    expect(hook.current.rendered?.html).toContain('blob:figure-2');
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:figure-1');
    expect(options.reportError).not.toHaveBeenCalled();
  });
});

it('keeps displayed images alive during debounce and revokes URLs after DOM replacement and unmount', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  let nextUrl = 0;
  const host = document.createElement('div');
  document.body.append(host);
  const create = vi.fn(() => `blob:preview-${++nextUrl}`);
  const revoke = vi.fn((url: string) => {
    expect(host.querySelector(`img[src="${url}"]`)).toBeNull();
  });
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
  const root = createRoot(host);
  const workspace = new MemoryWorkspace({ 'image.png': 'image' });
  const citations: never[] = [];
  const reportError = vi.fn();
  // Keep snapshot stable across the hook's own state updates.
  const snapshots = new Map<string, ReturnType<DocumentSession['snapshot']>>();
  function StableHarness({ source }: { source: string }) {
    let snapshot = snapshots.get(source);
    if (!snapshot) {
      snapshot = new DocumentSession(workspacePath('a.md'), source).snapshot();
      snapshots.set(source, snapshot);
    }
    const { rendered } = usePreviewRender({
      workspace,
      previewSnapshot: snapshot,
      citations,
      allowRemoteResources: false,
      baseSource: undefined,
      reportError,
    });
    return createElement('div', { dangerouslySetInnerHTML: { __html: rendered?.html ?? '' } });
  }
  try {
    act(() => root.render(createElement(StableHarness, { source: '![image](image.png)' })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:preview-1');
    act(() => root.render(createElement(StableHarness, { source: '![image](image.png) edited' })));
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    act(() => root.render(createElement(StableHarness, { source: 'No image' })));
    expect(host.querySelector('img')).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(revoke).toHaveBeenCalledWith('blob:preview-1');
    act(() => root.render(createElement(StableHarness, { source: '![image](image.png)' })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    act(() => root.unmount());
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(reportError).not.toHaveBeenCalled();
  } finally {
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('reloads preview resources when an image reference changes while the reference count stays the same', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  let nextUrl = 0;
  const host = document.createElement('div');
  document.body.append(host);
  const create = vi.fn(() => `blob:preview-${++nextUrl}`);
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
  const root = createRoot(host);
  const workspace = new MemoryWorkspace({
    'image.png': 'png-bytes',
    'figure.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"></svg>',
  });
  const citations: never[] = [];
  const reportError = vi.fn();
  const snapshots = new Map<string, ReturnType<DocumentSession['snapshot']>>();
  function Harness({ source }: { source: string }) {
    let snapshot = snapshots.get(source);
    if (!snapshot) {
      snapshot = new DocumentSession(workspacePath('a.md'), source).snapshot();
      snapshots.set(source, snapshot);
    }
    const { rendered } = usePreviewRender({
      workspace,
      previewSnapshot: snapshot,
      citations,
      allowRemoteResources: false,
      baseSource: undefined,
      reportError,
    });
    return createElement('div', { dangerouslySetInnerHTML: { __html: rendered?.html ?? '' } });
  }
  try {
    act(() => root.render(createElement(Harness, { source: '![Figure](fig)' })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(host.querySelector('img')).toBeNull();

    act(() => root.render(createElement(Harness, { source: '![Figure](figure.svg)' })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:preview-1');
    expect(host.querySelector('img')?.getAttribute('data-image-source')).toBe('figure.svg');

    act(() => root.render(createElement(Harness, { source: '![Figure](image.png)' })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120);
    });
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:preview-2');
    expect(host.querySelector('img')?.getAttribute('data-image-source')).toBe('image.png');
    expect(reportError).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
