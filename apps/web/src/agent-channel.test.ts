import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { MemoryWorkspace } from '@markroot/workspace';
import { AGENT_INBOX } from './agent-inbox.js';
import { createAgentInboxTools } from './agent-tools-inbox.js';
import { agentHandlers } from './agent-tools.js';
import {
  AGENT_HEARTBEAT_MS,
  AGENT_STATE_PATH,
  AGENT_TOOLS_PATH,
  AgentChannel,
  AgentToolError,
  lineAndColumn,
  parseRequest,
  type AgentHandlers,
  type AgentTabState,
} from './agent-channel.js';
import type { AgentTool } from './agent-tools.js';

const tabState: AgentTabState = {
  project: 'paper',
  visible: true,
  document: null,
  diagnostics: { unresolvedCitations: [], warnings: [] },
  review: null,
  lastReview: null,
};

function setup(
  handlers: AgentHandlers = {},
  tab: () => AgentTabState = () => tabState,
  tools: () => readonly AgentTool[] = () =>
    Object.entries(handlers).map(([name, run]) => ({ name, title: name, description: name, inputSchema: {}, run })),
) {
  const workspace = new MemoryWorkspace({});
  let clock = 1_000_000;
  const onRequest = vi.fn();
  const onInboxChange = vi.fn();
  const channel = new AgentChannel({
    workspace,
    tools,
    state: tab,
    onRequest,
    onInboxChange,
    session: 'session-1',
    guideUrl: 'https://example.test/agent-guide.md',
    now: () => clock,
  });
  const request = (id: string, body: unknown) =>
    workspace.writeFile(
      workspacePath(`.markroot/agent/requests/${id}.json`),
      typeof body === 'string' ? body : JSON.stringify(body),
    );
  const response = async (id: string) =>
    JSON.parse(await workspace.readFile(workspacePath(`.markroot/agent/responses/${id}.json`))) as {
      ok: boolean;
      result?: unknown;
      error?: { code: string; message: string };
    };
  const state = async () => JSON.parse(await workspace.readFile(AGENT_STATE_PATH)) as Record<string, unknown>;
  const advance = (ms: number) => (clock += ms);
  const exists = (path: string) =>
    workspace.stat(workspacePath(path)).then(
      () => true,
      () => false,
    );
  return { workspace, channel, request, response, state, advance, exists, onRequest, onInboxChange };
}

describe('agent channel', () => {
  it('prepares the folder and publishes the tab state', async () => {
    const { workspace, channel, state, exists } = setup({ notify: () => undefined });
    await workspace.writeFile(workspacePath('.markroot/agent/responses/old.json'), '{}');
    await channel.start();
    expect(await workspace.readFile(workspacePath('.markroot/agent/.gitignore'))).toBe('*\n');
    expect(await workspace.readFile(workspacePath('.markroot/agent/README.md'))).toContain(
      'https://example.test/agent-guide.md',
    );
    expect(await exists('.markroot/agent/responses/old.json')).toBe(false);
    expect(await workspace.readFile(workspacePath('.markroot/agent/markroot-agent.mjs'))).toContain(
      'Usage: node markroot-agent.mjs',
    );
    const manifest = JSON.parse(await workspace.readFile(AGENT_TOOLS_PATH));
    expect(manifest).toMatchObject({
      protocol: 1,
      tools: [
        { name: 'state', readOnly: true },
        { name: 'notify', readOnly: false },
      ],
    });
    expect(Object.keys(manifest.tools[0])).toEqual(['name', 'title', 'description', 'inputSchema', 'readOnly']);
    expect(await state()).toMatchObject({
      protocol: 1,
      app: 'Markroot',
      session: 'session-1',
      tools: ['state', 'notify'],
      running: [],
      project: 'paper',
      document: null,
    });
  });

  it('republishes tool metadata when it changes and skips identical definitions', async () => {
    let description = 'Original description';
    const { channel, workspace } = setup({}, undefined, () => [
      { name: 'notify', title: 'Notify', description, inputSchema: { type: 'object' }, run: () => null },
    ]);
    const write = vi.spyOn(workspace, 'writeFile');
    await channel.start();
    write.mockClear();
    await channel.publish();
    expect(write).not.toHaveBeenCalled();
    description = 'New description';
    await channel.publish();
    expect(write).toHaveBeenCalledExactlyOnceWith(AGENT_TOOLS_PATH, expect.stringContaining(description));
  });

  it('rewrites state on change at most once a second, and as a heartbeat', async () => {
    let project = 'paper';
    const { channel, advance, state } = setup({}, () => ({ ...tabState, project }));
    await channel.start();
    expect(await channel.publish()).toBe(false);
    project = 'thesis';
    expect(await channel.publish()).toBe(false);
    advance(1000);
    expect(await channel.publish()).toBe(true);
    expect((await state()).project).toBe('thesis');
    advance(1000);
    expect(await channel.publish()).toBe(false);
    advance(AGENT_HEARTBEAT_MS);
    expect(await channel.publish()).toBe(true);
  });

  it('publishes active review counts and retains the final outcome after closing the review', async () => {
    const review = { id: 1, branch: 'agent/edit', path: 'paper.md', pending: 2, accepted: 0, rejected: 0 };
    let tab: AgentTabState = { ...tabState, review };
    const { channel, advance, state } = setup({}, () => tab);
    await channel.start();
    expect(await state()).toMatchObject({ review, lastReview: null });
    const result = { ...review, pending: 0, accepted: 1, rejected: 1, status: 'applied' } as const;
    tab = { ...tab, review: null, lastReview: result };
    advance(1000);
    await channel.publish();
    expect(await state()).toMatchObject({ review: null, lastReview: result });
  });

  it('runs a request once and answers it', async () => {
    const notify = vi.fn(() => ({ shown: true }));
    const { channel, request, response, exists, onRequest } = setup({ notify });
    await channel.start();
    await request('a1', { session: 'session-1', tool: 'notify', args: { message: 'hi' } });
    await channel.poll();
    await channel.poll();
    await channel.idle();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ message: 'hi' });
    expect(onRequest).toHaveBeenCalledWith('notify', { message: 'hi' });
    expect(await response('a1')).toMatchObject({ ok: true, result: { shown: true } });
    expect(await exists('.markroot/agent/requests/a1.json')).toBe(false);
  });

  it('limits open and notify independently and announces only admitted requests', async () => {
    const open = vi.fn(() => 'opened');
    const notify = vi.fn(() => 'shown');
    const { channel, request, response, advance, onRequest } = setup({ open, notify });
    await channel.start();
    for (const tool of ['open', 'notify']) {
      await request(`${tool}-1`, { session: 'session-1', tool });
      await request(`${tool}-2`, { session: 'session-1', tool });
    }
    await channel.poll();
    await channel.idle();
    expect(open).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledOnce();
    expect(onRequest).toHaveBeenCalledTimes(2);
    expect(await response('open-2')).toMatchObject({
      error: { code: 'rate-limited', message: expect.stringContaining('3000 ms') },
    });
    expect(await response('notify-2')).toMatchObject({ error: { code: 'rate-limited' } });
    advance(2999);
    await request('open-3', { session: 'session-1', tool: 'open' });
    await channel.poll();
    await channel.idle();
    expect(await response('open-3')).toMatchObject({ error: { message: expect.stringContaining('1 ms') } });
    advance(1);
    await request('open-4', { session: 'session-1', tool: 'open' });
    await channel.poll();
    await channel.idle();
    expect(await response('open-4')).toMatchObject({ ok: true, result: 'opened' });
  });

  it('prunes responses older than ten minutes at most once every thirty seconds without requests', async () => {
    const { workspace, channel, request, advance, exists } = setup();
    const list = vi.spyOn(workspace, 'listFiles');
    await channel.start();
    await request('old', { session: 'session-1', tool: 'state' });
    await channel.poll();
    await channel.idle();
    advance(600_000);
    await request('fresh', { session: 'session-1', tool: 'state' });
    await channel.poll();
    await channel.idle();
    const root = '.markroot/agent/responses';
    expect(await exists(`${root}/old.json`)).toBe(true);
    list.mockClear();
    advance(29_999);
    await channel.poll();
    expect(list).not.toHaveBeenCalledWith(root);
    advance(1);
    await channel.poll();
    expect(list).toHaveBeenCalledWith(root);
    expect(await exists(`${root}/old.json`)).toBe(false);
    expect(await exists(`${root}/fresh.json`)).toBe(true);
  });

  it('answers the built-in state tool without a handler', async () => {
    const { channel, request, response } = setup();
    await channel.start();
    await request('s', { session: 'session-1', tool: 'state' });
    await channel.poll();
    await channel.idle();
    expect(await response('s')).toMatchObject({ ok: true, result: { session: 'session-1', project: 'paper' } });
  });

  it('publishes pending counts and answers inbox requests through the file channel', async () => {
    const handlers = {};
    const { channel, workspace, request, response, advance, state, onInboxChange } = setup(handlers);
    Object.assign(handlers, agentHandlers(createAgentInboxTools(() => channel.inbox)));
    const context = { kind: 'thread', document: 'paper.qmd', selection: null, threadId: 'thread-1' } as const;
    const first = await channel.inbox.send(context, 'Keep this across reconnects.');
    await channel.start();
    expect(await state()).toHaveProperty('inbox', 1);
    advance(1000);
    const second = await channel.inbox.send(context, 'Check this too.');
    await request('list', { session: 'session-1', tool: 'inbox' });
    await channel.poll();
    await channel.idle();
    await channel.publish();
    expect(await state()).toHaveProperty('inbox', 2);
    expect(await response('list')).toMatchObject({ ok: true, result: [first, second] });

    await workspace.remove(workspacePath(`${AGENT_INBOX}/${first.id}.json`));
    await request('done', { session: 'session-1', tool: 'inbox_done', args: { id: second.id } });
    await channel.poll();
    await channel.idle();
    expect(onInboxChange).toHaveBeenLastCalledWith([second], true);
    expect(await response('done')).toMatchObject({ ok: true, result: { removed: true } });
    await channel.poll();
    advance(1000);
    await channel.publish();
    expect(await state()).toHaveProperty('inbox', 0);
    expect(onInboxChange).toHaveBeenLastCalledWith([], true);
  });

  it('refuses stale sessions, unknown tools and failing handlers with error codes', async () => {
    const { channel, request, response } = setup({
      broken: () => {
        throw new AgentToolError('busy', 'Not now.');
      },
      crash: () => {
        throw new Error('boom');
      },
    });
    await channel.start();
    await request('old', { session: 'other', tool: 'broken' });
    await request('unknown', { session: 'session-1', tool: 'nope' });
    await request('busy', { session: 'session-1', tool: 'broken' });
    await request('crash', { session: 'session-1', tool: 'crash' });
    await channel.poll();
    await channel.idle();
    expect((await response('old')).error?.code).toBe('stale-session');
    expect((await response('unknown')).error?.code).toBe('unknown-tool');
    expect(await response('busy')).toMatchObject({ ok: false, error: { code: 'busy', message: 'Not now.' } });
    expect((await response('crash')).error).toEqual({ code: 'failed', message: 'boom' });
  });

  it('retries a half-written request before reporting invalid JSON', async () => {
    const { channel, request, response, exists } = setup();
    await channel.start();
    await request('half', '{"session": "sess');
    await channel.poll();
    await channel.poll();
    expect(await exists('.markroot/agent/requests/half.json')).toBe(true);
    await channel.poll();
    await channel.idle();
    expect((await response('half')).error?.code).toBe('invalid-json');
    expect(await exists('.markroot/agent/requests/half.json')).toBe(false);
  });

  it('ignores temporary files and names outside the id pattern', async () => {
    const { workspace, channel, exists } = setup();
    await channel.start();
    await workspace.writeFile(workspacePath('.markroot/agent/requests/a1.json.tmp'), '{}');
    await workspace.writeFile(workspacePath('.markroot/agent/requests/bad name.json'), '{}');
    await channel.poll();
    await channel.idle();
    expect(await exists('.markroot/agent/requests/a1.json.tmp')).toBe(true);
    expect(await exists('.markroot/agent/requests/bad name.json')).toBe(true);
  });

  it('keeps answering while a long request runs and lists it as running', async () => {
    let finish!: () => void;
    const slow = () => new Promise<string>((resolve) => (finish = () => resolve('done')));
    const { channel, request, response, state, advance } = setup({ slow, notify: () => 'ok' });
    await channel.start();
    await request('long', { session: 'session-1', tool: 'slow' });
    await channel.poll();
    await request('quick', { session: 'session-1', tool: 'notify' });
    await channel.poll();
    await vi.waitFor(async () => expect((await response('quick')).ok).toBe(true));
    advance(AGENT_HEARTBEAT_MS);
    await channel.publish();
    expect((await state()).running).toEqual([{ id: 'long', tool: 'slow' }]);
    finish();
    await channel.idle();
    expect(await response('long')).toMatchObject({ ok: true, result: 'done' });
  });

  it('removes state.json and stops answering when closed', async () => {
    const { channel, request, exists } = setup({ notify: () => 'ok' });
    await channel.start();
    await channel.close();
    expect(await exists('.markroot/agent/state.json')).toBe(false);
    await request('late', { session: 'session-1', tool: 'notify' });
    await channel.poll();
    expect(await exists('.markroot/agent/requests/late.json')).toBe(true);
    expect(await channel.publish(true)).toBe(false);
  });
});

describe('parseRequest', () => {
  it('validates the request shape', () => {
    expect(parseRequest({ session: 's', tool: 'open', args: { path: 'a.md' } }, 'x', 's')).toEqual({
      tool: 'open',
      args: { path: 'a.md' },
    });
    expect(parseRequest({ session: 's', tool: 'state' }, 'x', 's')).toEqual({ tool: 'state', args: {} });
    const code = (value: unknown) => {
      const parsed = parseRequest(value, 'x', 's');
      return 'error' in parsed ? parsed.error.code : undefined;
    };
    expect(code([])).toBe('invalid-request');
    expect(code({ id: 'y', session: 's', tool: 'state' })).toBe('invalid-request');
    expect(code({ session: 's', tool: '' })).toBe('invalid-request');
    expect(code({ session: 's', tool: 'open', args: [] })).toBe('invalid-request');
    expect(code({ tool: 'open' })).toBe('stale-session');
  });
});

describe('lineAndColumn', () => {
  it('returns 1-based positions', () => {
    expect(lineAndColumn('ab\ncd', 0)).toEqual({ line: 1, column: 1 });
    expect(lineAndColumn('ab\ncd', 4)).toEqual({ line: 2, column: 2 });
    expect(lineAndColumn('ab\ncd', 99)).toEqual({ line: 2, column: 3 });
  });
});
