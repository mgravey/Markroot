// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { defaultSettings } from '@markroot/settings';
import { MemoryWorkspace } from '@markroot/workspace';
import { mountHook } from './hook-test-utils.js';
import { brokenCommentsNotice, useComments } from './useComments.js';

it('isolates drafts and replies for the same path and thread ID in different folders', () => {
  const path = workspacePath('draft.md');
  function open(workspaceId: string | undefined) {
    const session = new DocumentSession(path, 'Text');
    return {
      workspace: new MemoryWorkspace({ [path]: 'Text' }),
      workspaceId,
      session,
      snapshot: session.snapshot(),
      selection: { from: 0, to: 4 },
      reviewing: false,
      git: undefined,
      profile: defaultSettings().profile,
      saveDocument: vi.fn(),
      setNotice: vi.fn(),
      reportError: vi.fn(),
      onCommentsWritten: vi.fn(),
    };
  }
  const hook = mountHook(useComments, open('one'));
  try {
    act(() => {
      hook.current.setBody('Draft');
      hook.current.setReplies({ thread: 'Reply' });
      hook.current.clear();
    });
    hook.render(open('two'));
    expect(hook.current).toMatchObject({ body: '', replies: {} });
    act(() => hook.current.clear());
    hook.render(open('one'));
    expect(hook.current).toMatchObject({ body: 'Draft', replies: { thread: 'Reply' } });
    hook.render(open(undefined));
    act(() => {
      hook.current.setBody('Unknown folder');
      hook.current.clear();
    });
    hook.render(open(undefined));
    expect(hook.current.body).toBe('');
    hook.render(open('one'));
    expect(hook.current.body).toBe('Draft');
  } finally {
    hook.unmount();
  }
});

describe('brokenCommentsNotice', () => {
  const path = workspacePath('a.md');
  it('lists unreadable threads of the open document or of unknown documents', () => {
    const notice = brokenCommentsNotice(
      [
        { id: 't1', document: path, error: 'bad YAML' },
        { id: 't2', error: 'merge conflict' },
        { id: 't3', document: workspacePath('b.md'), error: 'x' },
      ],
      path,
    );
    expect(notice).toMatch(/^2 comment thread\(s\)/);
    expect(notice).toContain('t1 (bad YAML); t2 (merge conflict)');
    expect(notice).not.toContain('t3');
  });
  it('returns undefined when nothing relevant is broken', () => {
    expect(brokenCommentsNotice([{ id: 't3', document: workspacePath('b.md'), error: 'x' }], path)).toBeUndefined();
  });
});
