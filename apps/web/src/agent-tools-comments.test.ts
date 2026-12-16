// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commentRevision, createSelector } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { MemoryWorkspace } from '@markroot/workspace';
import { AGENT_STATE_PATH, AgentChannel, type AgentArgs } from './agent-channel.js';
import { agentHandlers, agentRequestNotice, agentTabState, createAgentTools } from './agent-tools.js';
import { deferred, mountHook } from './hooks/hook-test-utils.js';
import { useComments } from './hooks/useComments.js';

const paper = workspacePath('paper.qmd');
const notes = workspacePath('notes/todo.md');
const gone = workspacePath('gone.md');
const source = '# Title\n\n🌱 First target here.\nSecond target there.\n';
const other = '# Notes\n\nOther text.\n';
const profile = { actorId: 'person', displayName: 'Reviewer' };

function setup() {
  const workspace = new MemoryWorkspace({ [paper]: source, [notes]: other });
  const session = new DocumentSession(paper, source);
  const hook = mountHook(useComments, {
    workspace,
    session,
    snapshot: session.snapshot(),
    selection: { from: 0, to: 0 },
    reviewing: false,
    git: undefined,
    profile,
    saveDocument: vi.fn(),
    setNotice: vi.fn(),
    reportError: vi.fn(),
    onCommentsWritten: vi.fn(),
  });
  mounts.push(hook.unmount);
  const notify = vi.fn();
  const openFile = vi.fn();
  const definitions = createAgentTools({
    snapshot: () => session.snapshot(),
    documentPaths: () => [paper, notes, gone],
    openFile,
    goToLine: vi.fn(),
    save: vi.fn(),
    exportDocument: vi.fn(),
    exportBusy: () => false,
    notify,
    search: vi.fn(),
    selectRange: vi.fn(),
    checkDisk: async () => undefined,
    checkState: () => undefined,
    startReview: vi.fn(),
    comments: hook.current,
  });
  const handlers = agentHandlers(definitions);
  const run = async <T>(name: string, args: AgentArgs = {}) => {
    let result: unknown;
    await act(async () => {
      result = await handlers[name]!(args);
    });
    return result as T;
  };

  return { workspace, session, hook, definitions, handlers, run, notify, openFile };
}

const mounts: (() => void)[] = [];
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => {
  for (const unmount of mounts.splice(0)) unmount();
  vi.unstubAllGlobals();
});

describe('agent comment tools', () => {
  it('anchors a file-channel comment with UTF-16 offsets, refreshes the UI and publishes the open count', async () => {
    const { workspace, session, hook, definitions, notify } = setup();
    const onRequest = vi.fn((name: string, args: AgentArgs) => agentRequestNotice(definitions, name, args));
    const channel = new AgentChannel({
      workspace,
      tools: () => definitions,
      onRequest,
      state: () =>
        agentTabState({
          project: 'review',
          snapshot: session.snapshot(),
          selection: { from: 0, to: 0 },
          visible: true,
          version: 'v1',
          externalChange: null,
          diagnostics: { unresolvedCitations: [], warnings: [] },
          review: null,
          lastReview: null,
          openComments: hook.current.located?.threads.filter((thread) => thread.status === 'open').length ?? 0,
        }),
    });
    await channel.start();
    const state = async () => JSON.parse(await workspace.readFile(AGENT_STATE_PATH));
    expect(await state()).toMatchObject({ document: { comments: { open: 0 } } });

    const args = { exact: 'target', prefix: 'Second ', suffix: ' there', body: ' Check this source. ' };
    await workspace.writeFile(
      workspacePath('.markroot/agent/requests/add.json'),
      JSON.stringify({ session: channel.session, tool: 'comment', args }),
    );
    await act(async () => {
      await channel.poll();
      await channel.idle();
    });
    const response = JSON.parse(await workspace.readFile(workspacePath('.markroot/agent/responses/add.json')));
    const from = source.lastIndexOf('target');
    const range = { from, to: from + 'target'.length };
    const threadId = response.result.threadId as string;
    expect(response).toMatchObject({ ok: true, result: { threadId, document: paper, ...range } });
    expect(hook.current.located?.ranges.get(threadId)).toEqual(range);
    expect(hook.current.located?.threads[0]).toMatchObject({
      sourceRevision: await commentRevision(source, null),
      selector: createSelector(source, range),
      messages: [{ author: { actorId: 'ai-agent', displayName: 'AI agent' }, body: 'Check this source.' }],
    });
    expect(onRequest).toHaveReturnedWith(undefined);
    expect(notify).toHaveBeenCalledExactlyOnceWith('Added a review comment.');
    await channel.publish(true);
    expect(await state()).toMatchObject({ document: { comments: { open: 1 } } });
  });

  it('rejects ambiguous, missing or invalid matches and dirty targets without writing or announcing success', async () => {
    const { handlers, hook, session, workspace, notify } = setup();
    await act(async () => {
      const args = { exact: 'target', body: 'Check.' };
      await expect(handlers.comment!(args)).rejects.toMatchObject({ code: 'ambiguous-text' });
      await expect(handlers.comment!({ ...args, prefix: 'Wrong ' })).rejects.toMatchObject({ code: 'text-not-found' });
      await expect(handlers.comment!({ ...args, exact: '' })).rejects.toMatchObject({ code: 'invalid-args' });
      await expect(handlers.comment!({ ...args, path: '../paper.qmd' })).rejects.toMatchObject({
        code: 'invalid-args',
      });
      await expect(handlers.comment!({ ...args, path: gone })).rejects.toMatchObject({ code: 'not-found' });
      session.replace('# Pending changes\n');
      await expect(handlers.comment!(args)).rejects.toMatchObject({ code: 'unsaved-changes' });
    });
    expect(await hook.current.store!.load(paper)).toEqual([]);
    expect(await workspace.readFile(paper)).toBe(source);
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not write if the editor changes while the saved source is loading', async () => {
    const { handlers, hook, session, workspace, notify } = setup();
    const read = deferred<string>();
    vi.spyOn(workspace, 'readFile').mockImplementationOnce(() => read.promise);
    await act(async () => {
      const args = { exact: 'First target', body: 'Check.' };
      const add = expect(handlers.comment!(args)).rejects.toMatchObject({ code: 'unsaved-changes' });
      await expect(handlers.comment!(args)).rejects.toMatchObject({ code: 'busy' });
      session.replace('# Pending changes\n');
      read.resolve(source);
      await add;
    });
    expect(await hook.current.store!.load(paper)).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('replies by thread ID on either document and refuses deleted or missing threads', async () => {
    const { handlers, hook, run, session, workspace, notify, openFile } = setup();
    const first = await run<{ threadId: string }>('comment', { exact: 'First target', body: 'Review.' });
    const second = await run<{ threadId: string }>('comment', { path: notes, exact: 'Other text', body: 'Review.' });
    session.replace('# Pending changes\n');
    await expectReply(first.threadId, paper);
    await expectReply(second.threadId, notes);
    expect(openFile).not.toHaveBeenCalled();
    expect(await workspace.readFile(paper)).toBe(source);
    expect(hook.current.located?.threads[0]?.messages.at(-1)).toMatchObject({
      author: { actorId: 'ai-agent', displayName: 'Reviewer bot' },
      body: 'Take another look.',
    });
    const store = hook.current.store!;
    expect((await store.load(notes))[0]?.messages).toHaveLength(2);
    await store.delete(notes, second.threadId);
    await act(async () => {
      const args = { body: 'Check.' };
      await expect(handlers.reply!({ ...args, threadId: second.threadId })).rejects.toMatchObject({
        code: 'thread-not-found',
      });
      await expect(handlers.reply!({ ...args, threadId: 'missing' })).rejects.toMatchObject({
        code: 'thread-not-found',
      });
      await expect(handlers.reply!({ ...args, threadId: '../thread' })).rejects.toMatchObject({ code: 'invalid-args' });
    });
    expect(notify.mock.calls.filter(([message]) => message === 'Replied to a review thread.')).toHaveLength(2);

    async function expectReply(threadId: string, document: string) {
      expect(await run('reply', { threadId, body: 'Take another look.', author: 'Reviewer bot' })).toEqual({
        threadId,
        document,
      });
    }
  });

  it('lists open and resolved threads with current locations, detached anchors, and display names', async () => {
    const { definitions, handlers, hook, run, session, notify } = setup();
    const first = await run<{ threadId: string }>('comment', { exact: 'First target', body: 'First.' });
    const second = await run<{ threadId: string }>('comment', { exact: 'Second target', body: 'Second.' });
    const range = {
      from: source.indexOf('Second target'),
      to: source.indexOf('Second target') + 'Second target'.length,
    };
    await hook.current.store!.setStatus(paper, second.threadId, 'resolved', {
      revision: await commentRevision(source, null),
      selector: createSelector(source, range),
      author: profile,
      at: new Date().toISOString(),
    });
    session.replace(source.replace('Second target', 'Revised target'));
    expect(definitions.find((tool) => tool.name === 'threads')?.readOnly).toBe(true);
    notify.mockClear();
    const open = {
      id: first.threadId,
      status: 'open',
      exact: 'First target',
      detached: false,
      line: 3,
      messages: [{ author: 'AI agent', createdAt: expect.any(String), body: 'First.' }],
    };
    const resolved = {
      id: second.threadId,
      status: 'resolved',
      exact: 'Second target',
      detached: true,
      line: null,
    };
    expect(await handlers.threads!({})).toMatchObject({ document: paper, total: 1, threads: [open] });
    expect(await handlers.threads!({ status: 'resolved' })).toMatchObject({ total: 1, threads: [resolved] });
    expect(await handlers.threads!({ status: 'all' })).toMatchObject({
      total: 2,
      threads: expect.arrayContaining([expect.objectContaining(open), expect.objectContaining(resolved)]),
    });
    await hook.current.store!.delete(paper, first.threadId);
    expect(await handlers.threads!({})).toMatchObject({ total: 0, threads: [] });
    expect(await handlers.threads!({ path: notes })).toEqual({ document: notes, total: 0, threads: [] });
    await expect(handlers.threads!({ status: null })).rejects.toMatchObject({ code: 'invalid-args' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('reports the current point offset and latest text without counting edits as replies', async () => {
    const { handlers, hook, session } = setup();
    const store = hook.current.store!;
    const from = source.indexOf('Second');
    const id = await store.create(
      paper,
      source,
      { from, to: from },
      'Draft',
      profile,
      await commentRevision(source, null),
    );
    const message = (await store.load(paper))[0]!.messages[0]!;
    await store.edit(paper, id, message.id, message.body, 'Insert here.', profile);
    session.replace('Intro\n' + source);
    expect(await handlers.threads!({})).toMatchObject({
      threads: [
        {
          id,
          point: from + 6,
          exact: '',
          line: 5,
          messageCount: 1,
          messages: [{ body: 'Insert here.', editedAt: expect.any(String) }],
        },
      ],
    });
  });

  it('caps the listed threads, messages, and text while returning full counts', async () => {
    const { handlers, hook, workspace } = setup();
    const longText = 'x'.repeat(1_100);
    await workspace.writeFile(notes, longText);
    const store = hook.current.store!;
    const revision = await commentRevision(longText, null);
    await Promise.all(
      Array.from({ length: 26 }, () =>
        store.create(notes, longText, { from: 0, to: longText.length }, longText, profile, revision),
      ),
    );
    const [first] = await store.load(notes);
    for (let i = 0; i < 10; i += 1) await store.reply(notes, first!.id, longText, profile);
    const listed = (await handlers.threads!({ path: notes })) as {
      total: number;
      threads: { exact: string; messageCount: number; messages: { body: string }[] }[];
    };
    expect(listed.total).toBe(26);
    expect(listed.threads).toHaveLength(25);
    expect(listed.threads[0]).toMatchObject({ exact: longText.slice(0, 1_000), messageCount: 11 });
    expect(listed.threads[0]?.messages.map((message) => message.body)).toEqual(
      Array(10).fill(longText.slice(0, 1_000)),
    );
  });

  it('lists legacy threads until a sidecar tombstone takes precedence', async () => {
    const { handlers, hook, workspace } = setup();
    const thread = {
      id: 'legacy',
      status: 'open' as const,
      selector: createSelector(other, { from: other.indexOf('Other'), to: other.indexOf('Other') + 'Other'.length }),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    await workspace.writeFile(
      notes,
      `${other}\n<!-- markroot:threads:v1\n${JSON.stringify({ version: 1, threads: [thread] })}\n-->\n`,
    );
    expect(await handlers.threads!({ path: notes })).toMatchObject({ total: 1, threads: [{ id: 'legacy', line: 3 }] });
    await act(async () => {
      await expect(handlers.comment!({ path: notes, exact: 'Other', body: 'Check.' })).rejects.toMatchObject({
        code: 'unsaved-changes',
      });
    });
    const store = hook.current.store!;
    await store.importLegacy(notes, [thread], await commentRevision(other, null));
    await store.delete(notes, thread.id);
    expect(await handlers.threads!({ path: notes })).toMatchObject({ total: 0, threads: [] });
  });
});
