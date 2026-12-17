// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession, type DocumentEdit } from '@markroot/document';
import { mountHook } from './hook-test-utils.js';
import { minimalChange, useExternalChanges, type WatchedWorkspace } from './useExternalChanges.js';

const path = workspacePath('paper.md');

function disk(initial: string) {
  const file = { version: 'v1', text: initial };
  const workspace: WatchedWorkspace & { stat: ReturnType<typeof vi.fn> } = {
    stat: vi.fn(async () => ({ version: file.version })),
    readBytes: async () => new TextEncoder().encode(file.text),
  };
  return {
    workspace,
    write(text: string, version: string) {
      Object.assign(file, { text, version });
    },
  };
}

function setup(initial: string, overrides: Partial<Parameters<typeof useExternalChanges>[0]> = {}) {
  const files = disk(initial);
  const session = new DocumentSession(path, initial);
  const edits: DocumentEdit[] = [];
  session.subscribe((_snapshot, edit) => {
    if (edit) edits.push(edit);
  });
  const fileVersionRef = { current: 'v1' as string | undefined };
  const options = {
    workspace: files.workspace,
    session,
    fileVersion: 'v1',
    fileVersionRef,
    setFileVersion: vi.fn(),
    autoReload: true,
    paused: false,
    setNotice: vi.fn(),
    onReload: vi.fn(),
    intervalMs: 60_000,
    ...overrides,
  };
  const hook = mountHook(useExternalChanges, options);
  return { ...files, session, edits, fileVersionRef, options, hook };
}

async function settle() {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Lets the check started on mount finish, then triggers and awaits a focus check. */
async function tick() {
  await act(async () => {
    await settle();
    window.dispatchEvent(new Event('focus'));
    await settle();
  });
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe('useExternalChanges', () => {
  it('applies a disk change in place when there are no unsaved edits', async () => {
    const t = setup('# Title\n\nFirst draft.\n');
    cleanup = t.hook.unmount;
    t.write('# Title\n\nSecond draft by an AI tool.\n', 'v2');
    await tick();
    const snapshot = t.session.snapshot();
    expect(snapshot.source).toBe('# Title\n\nSecond draft by an AI tool.\n');
    expect(snapshot.dirty).toBe(false);
    // One minimal edit, tagged external, so History can undo it and the editor keeps its position.
    expect(t.edits.find((edit) => edit.origin === 'external')).toMatchObject({
      from: 9,
      to: 20,
      insert: 'Second draft by an AI tool',
    });
    expect(t.fileVersionRef.current).toBe('v2');
    expect(t.options.setFileVersion).toHaveBeenCalledWith('v2');
    expect(t.options.onReload).toHaveBeenCalledWith(path, 'v2');
    expect(t.hook.current.conflict).toBeUndefined();
  });

  it('asks instead of overwriting unsaved edits, and can load the disk version', async () => {
    const t = setup('Original\n');
    cleanup = t.hook.unmount;
    t.session.replace('Original with my edit\n');
    t.write('Original rewritten by AI\n', 'v2');
    await tick();
    expect(t.session.snapshot().source).toBe('Original with my edit\n');
    expect(t.hook.current.conflict).toEqual({ path, version: 'v2', source: 'Original rewritten by AI\n' });
    expect(t.options.onReload).not.toHaveBeenCalled();

    act(() => t.hook.current.loadDiskVersion());
    expect(t.session.snapshot()).toMatchObject({ source: 'Original rewritten by AI\n', dirty: false });
    expect(t.fileVersionRef.current).toBe('v2');
    expect(t.hook.current.conflict).toBeUndefined();
  });

  it('keeps the editor text and takes the new disk version as the save baseline', async () => {
    const t = setup('Original\n');
    cleanup = t.hook.unmount;
    t.session.replace('Mine\n');
    t.write('Theirs\n', 'v2');
    await tick();
    act(() => t.hook.current.keepMine());
    expect(t.session.snapshot()).toMatchObject({ source: 'Mine\n', dirty: true });
    expect(t.fileVersionRef.current).toBe('v2');
    expect(t.hook.current.conflict).toBeUndefined();
    t.hook.render({ ...t.options, fileVersion: 'v2' });
    expect(t.hook.current.loadedVersion).toBe('v1');
    t.hook.render({ ...t.options, fileVersion: 'v3' });
    expect(t.hook.current.loadedVersion).toBe('v3');
  });

  it('checks immediately and retries if a write overlaps the read', async () => {
    const t = setup('Old');
    cleanup = t.hook.unmount;
    const originalRead = t.workspace.readBytes.bind(t.workspace);
    const read = vi.spyOn(t.workspace, 'readBytes').mockImplementationOnce(async (target) => {
      const observed = await originalRead(target);
      t.write('Final', 'v3');
      return observed;
    });
    t.write('Intermediate', 'v2');
    await act(async () => {
      expect(await t.hook.current.checkNow()).toBeUndefined();
    });
    expect(t.session.snapshot().source).toBe('Old');
    await act(async () => {
      expect(await t.hook.current.checkNow()).toBe('v3');
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(t.session.snapshot().source).toBe('Final');
  });

  it('reports a pending conflict only once per disk version', async () => {
    const t = setup('A\n');
    cleanup = t.hook.unmount;
    t.session.replace('B\n');
    t.write('C\n', 'v2');
    await tick();
    const first = t.hook.current.conflict;
    await tick();
    expect(t.hook.current.conflict).toBe(first);
    t.write('D\n', 'v3');
    await tick();
    expect(t.hook.current.conflict?.source).toBe('D\n');
  });

  it('asks every time when automatic reload is off', async () => {
    const t = setup('A\n', { autoReload: false });
    cleanup = t.hook.unmount;
    t.write('B\n', 'v2');
    await tick();
    expect(t.session.snapshot().source).toBe('A\n');
    expect(t.hook.current.conflict?.source).toBe('B\n');
    act(() => t.hook.current.keepMine());
    expect(t.session.snapshot()).toMatchObject({ source: 'A\n', dirty: true });
    expect(t.edits).toHaveLength(0);
    t.write('C\n', 'v3');
    await tick();
    expect(t.hook.current.conflict?.source).toBe('C\n');
  });

  it('adopts a new version silently when only the timestamp changed', async () => {
    const t = setup('Same\n');
    cleanup = t.hook.unmount;
    t.write('Same\n', 'v2');
    await tick();
    expect(t.fileVersionRef.current).toBe('v2');
    expect(t.edits).toEqual([]);
    expect(t.options.onReload).not.toHaveBeenCalled();
    expect(t.options.setNotice).not.toHaveBeenCalled();
  });

  it('does not check while paused and stops after unmount', async () => {
    const t = setup('A\n', { paused: true });
    t.write('B\n', 'v2');
    await tick();
    expect(t.workspace.stat).not.toHaveBeenCalled();
    t.hook.unmount();
    await tick();
    expect(t.session.snapshot().source).toBe('A\n');
  });
});

describe('minimalChange', () => {
  it('replaces only the differing middle', () => {
    expect(minimalChange('abcXYZdef', 'abc123def')).toEqual({ from: 3, to: 6, insert: '123' });
    expect(minimalChange('abc', 'abcdef')).toEqual({ from: 3, to: 3, insert: 'def' });
    expect(minimalChange('aaa', 'aa')).toEqual({ from: 2, to: 3, insert: '' });
    expect(minimalChange('same', 'same')).toEqual({ from: 4, to: 4, insert: '' });
    expect(minimalChange('', 'new')).toEqual({ from: 0, to: 0, insert: 'new' });
  });
});
