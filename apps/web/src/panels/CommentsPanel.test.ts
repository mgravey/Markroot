// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { createSelector, type CommentThread, type ParsedComments } from '@markroot/comments';
import { button, changeValue, click, element, field, mountUi } from '../../test/ui-test-utils.js';
import { CommentsPanel } from './CommentsPanel.js';

const createdAt = '2026-04-12T12:00:00.000Z';
const selection = { from: 0, to: 9 };
const detached: CommentThread = {
  id: 'detached',
  status: 'open',
  selector: createSelector('Old text.', selection),
  messages: [{ id: 'note', author: { actorId: 'ada', displayName: 'Ada' }, body: 'Check this source.', createdAt }],
  createdAt,
  updatedAt: createdAt,
};
const resolved: CommentThread = { ...detached, id: 'resolved', status: 'resolved', messages: [] };
const parsed: ParsedComments = {
  cleanSource: 'New text.',
  threads: [detached, resolved, { ...resolved, id: 'ambiguous', status: 'open' }],
  ranges: new Map([[resolved.id, selection]]),
  orphans: [detached.id],
  needsReview: ['ambiguous'],
};

function setup(overrides: Partial<ComponentProps<typeof CommentsPanel>> = {}) {
  const props = {
    busy: false,
    parsed,
    activeId: detached.id,
    selection,
    body: 'Review this claim.',
    setBody: vi.fn(),
    replies: { [resolved.id]: 'Existing reply' },
    setReplies: vi.fn(),
    onAdd: vi.fn(),
    onNavigate: vi.fn(),
    onRepair: vi.fn(),
    onReply: vi.fn(),
    onStatus: vi.fn(),
    onDelete: vi.fn(),
  };
  const { host, render } = mountUi(createElement(CommentsPanel, { ...props, ...overrides }));
  return {
    host,
    props,
    render: (next: Partial<ComponentProps<typeof CommentsPanel>>) =>
      render(createElement(CommentsPanel, { ...props, ...overrides, ...next })),
  };
}

it('can compose a new comment only with a selection and nonblank text', () => {
  const { host, props, render } = setup({ parsed: undefined, selection: { from: 2, to: 2 } });
  const add = button(host, 'Add comment');
  expect(host.textContent).toContain('Selected range: 2–2');
  expect(host.querySelector('article')).toBeNull();
  expect(add.disabled).toBe(true);

  render({ selection, body: '  ' });
  expect(add.disabled).toBe(true);
  changeValue(field<HTMLTextAreaElement>(host, 'New comment'), 'A new note');
  expect(props.setBody).toHaveBeenCalledExactlyOnceWith('A new note');
  render({ selection, body: 'A new note' });
  expect(add.disabled).toBe(false);
  click(add);
  expect(props.onAdd).toHaveBeenCalledOnce();

  render({ selection, busy: true });
  expect(add.matches(':disabled')).toBe(true);
  expect(element(host, 'textarea').matches(':disabled')).toBe(true);
  click(add);
  expect(props.onAdd).toHaveBeenCalledOnce();
});

it('shows thread status and routes navigation, repair, reply, resolve, reopen, and deletion', () => {
  const { host, props, render } = setup();
  const detachedThread = element(host, 'article.active');
  const resolvedThread = element(host, 'article.resolved');
  expect(detachedThread.textContent).toContain('Ada');
  expect(detachedThread.textContent).toContain('Check this source.');
  expect(host.textContent).toContain('1 thread(s) are detached');
  expect(button(host, 'needs review')).toBeDefined();

  click(button(detachedThread, 'detached'));
  expect(props.onNavigate).toHaveBeenCalledExactlyOnceWith(detached.id);

  const repair = button(detachedThread, 'Attach to selection');
  render({ selection: { from: 0, to: 0 } });
  expect(repair.disabled).toBe(true);
  render({ selection });
  click(repair);
  expect(props.onRepair).toHaveBeenCalledExactlyOnceWith(detached.id);

  const reply = field<HTMLInputElement>(detachedThread, 'Reply');
  expect(reply.value).toBe('');
  changeValue(reply, 'I checked it.');
  expect(props.setReplies).toHaveBeenCalledExactlyOnceWith({
    [resolved.id]: 'Existing reply',
    [detached.id]: 'I checked it.',
  });
  click(button(detachedThread, 'Send'));
  expect(props.onReply).toHaveBeenCalledExactlyOnceWith(detached.id);

  click(button(detachedThread, 'Resolve'));
  click(button(resolvedThread, 'Reopen'));
  expect(props.onStatus.mock.calls).toEqual([
    [detached.id, 'resolved'],
    [resolved.id, 'open'],
  ]);
  click(button(detachedThread, 'Delete comment thread'));
  expect(props.onDelete).toHaveBeenCalledExactlyOnceWith(detached.id);
});

it('offers agent actions for the selected text and each comment thread while enabled', () => {
  const onAskAgent = vi.fn();
  const onSendThreadToAgent = vi.fn();
  const { host, render } = setup({ body: '', onAskAgent, onSendThreadToAgent });
  expect(button(host, 'Add comment').disabled).toBe(true);
  click(button(host, 'Ask AI agent'));
  expect(onAskAgent).toHaveBeenCalledOnce();
  click(button(element(host, 'article.resolved'), 'Send to AI agent'));
  expect(onSendThreadToAgent).toHaveBeenCalledExactlyOnceWith(resolved.id);

  render({ selection: { from: 0, to: 0 } });
  expect(button(host, 'Ask AI agent').disabled).toBe(true);
  render({ onAskAgent: undefined, onSendThreadToAgent: undefined });
  expect(host.textContent).not.toContain('AI agent');
});

it('focuses the new comment field on focusRequest, deferring until not busy', () => {
  const { host, render } = setup({ body: 'Dictated note', focusRequest: 0, busy: false });
  const input = field<HTMLTextAreaElement>(host, 'New comment');
  expect(document.activeElement).not.toBe(input);

  render({ body: 'Dictated note', focusRequest: 1, busy: false });
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe('Dictated note'.length);
  expect(input.selectionEnd).toBe('Dictated note'.length);

  input.blur();
  expect(document.activeElement).not.toBe(input);

  render({ body: '', focusRequest: 2, busy: true });
  expect(document.activeElement).not.toBe(input);

  render({ body: '', focusRequest: 2, busy: false });
  expect(document.activeElement).toBe(input);
});

it('shows optional voice comment controls only when enabled and routes start, stop, cancel, and Cmd/Ctrl+Enter', () => {
  const { host, props, render } = setup();
  expect(host.textContent).not.toContain('Dictate');

  const input = field<HTMLTextAreaElement>(host, 'New comment');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
  expect(props.onAdd).toHaveBeenCalledOnce();

  const onStart = vi.fn();
  const onStop = vi.fn();
  const onCancel = vi.fn();
  render({
    voice: {
      state: { phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0 },
      shortcut: '⌥V',
      onStart,
      onStop,
      onCancel,
    },
  });
  const dictate = button(host, 'Dictate⌥V');
  expect(dictate.title).toContain('⌥V');
  click(dictate);
  expect(onStart).toHaveBeenCalledOnce();

  render({
    voice: {
      state: { phase: 'recording', elapsedSeconds: 5, prefilledChunks: 1 },
      shortcut: '⌥V',
      onStart,
      onStop,
      onCancel,
    },
  });
  click(button(host, 'Stop (0:05)'));
  expect(onStop).toHaveBeenCalledOnce();
  click(button(host, 'Cancel dictation'));
  expect(onCancel).toHaveBeenCalledOnce();

  render({
    voice: {
      state: {
        phase: 'transcribing',
        elapsedSeconds: 5,
        prefilledChunks: 1,
        message: 'Transcribing voice comment locally',
      },
      onStart,
      onStop,
      onCancel,
    },
  });
  expect(element(host, '[role="status"]').textContent).toContain('Transcribing voice comment locally');

  render({
    voice: {
      state: { phase: 'idle', elapsedSeconds: 0, prefilledChunks: 0, error: 'Microphone permission was denied.' },
      onStart,
      onStop,
      onCancel,
    },
  });
  expect(element(host, '[role="alert"]').textContent).toContain('Microphone permission was denied.');
});
