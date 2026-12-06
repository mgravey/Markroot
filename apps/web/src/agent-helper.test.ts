import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const helper = fileURLToPath(new URL('../public/markroot-agent.mjs', import.meta.url));
const exec = promisify(execFile);
const tool = {
  name: 'state',
  title: 'Tab state',
  description: 'Read tab state.',
  inputSchema: { type: 'object' },
  readOnly: true,
};

function inboxItem(id: string, createdAt: string) {
  return {
    protocol: 1,
    id,
    createdAt,
    kind: 'selection',
    message: 'Check this.',
    document: 'paper.qmd',
    selection: null,
    threadId: null,
  };
}

describe('Markroot agent helper', () => {
  let project: string;
  let dir: string;

  const json = (path: string, value: unknown) => writeFile(join(dir, path), JSON.stringify(value));
  const state = (age = 0, session = 'test-session') => ({
    protocol: 1,
    session,
    heartbeat: new Date(Date.now() - age).toISOString(),
  });
  const cli = (...args: string[]) => exec(process.execPath, [helper, ...args], { cwd: project, timeout: 5000 });

  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), 'markroot-agent-'));
    dir = join(project, '.markroot', 'agent');
    await Promise.all(
      ['requests', 'responses', 'inbox'].map((subdir) => mkdir(join(dir, subdir), { recursive: true })),
    );
    await json('state.json', state());
  });

  afterEach(async () => {
    await rm(project, { recursive: true, force: true });
  });

  async function takeRequest() {
    return vi.waitFor(
      async () => {
        const names = await readdir(join(dir, 'requests'));
        const name = names.find((name) => name.endsWith('.json'));
        expect(name).toBeDefined();
        const path = join(dir, 'requests', name!);
        const request = JSON.parse(await readFile(path, 'utf8')) as {
          id: string;
          session: string;
          tool: string;
          args: unknown;
        };
        expect(name).toBe(`${request.id}.json`);
        await rm(path);
        return request;
      },
      { timeout: 3000 },
    );
  }

  async function respond(
    id: string,
    response: { ok: boolean; result?: unknown; error?: { code: string; message: string } },
  ) {
    await json(`responses/${id}.tmp`, { protocol: 1, id, ...response });
    await rename(join(dir, `responses/${id}.tmp`), join(dir, `responses/${id}.json`));
  }

  it('finds the channel from a descendant and reads the tool manifest via --dir', async () => {
    const child = join(project, 'docs', 'drafts');
    await mkdir(child, { recursive: true });
    const { stdout } = await exec(process.execPath, [helper, 'state'], { cwd: child });
    expect(JSON.parse(stdout)).toMatchObject({ session: 'test-session' });
    const manifest = { protocol: 1, tools: [tool] };
    await json('tools.json', manifest);
    for (const directory of [dir, project]) {
      const result = await exec(process.execPath, [helper, '--dir', directory, 'tools'], { cwd: tmpdir() });
      expect(JSON.parse(result.stdout)).toEqual(manifest);
    }
  });

  it('sends escaped arguments atomically and consumes the result', async () => {
    const args = { message: 'Line 1 says "hello".\nLine 2 has a \\ and a snowflake ❄.' };
    const pending = cli('call', 'notify', JSON.stringify(args));
    const request = await takeRequest();
    expect(request).toMatchObject({ protocol: 1, session: 'test-session', tool: 'notify', args });
    await respond(request.id, { ok: true, result: { shown: true } });
    const { stdout, stderr } = await pending;
    expect(JSON.parse(stdout)).toEqual({ shown: true });
    expect(stderr).toBe('');
    expect(await readdir(join(dir, 'requests'))).toEqual([]);
    expect(await readdir(join(dir, 'responses'))).toEqual([]);
  });

  it('prints tool errors and cleans up requests that time out', async () => {
    const pending = expect(cli('call', 'export')).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: 'busy: Try later.\n',
    });
    const { id } = await takeRequest();
    await respond(id, { ok: false, error: { code: 'busy', message: 'Try later.' } });
    await pending;
    expect(await readdir(join(dir, 'responses'))).toEqual([]);
    await expect(cli('call', 'state', '--timeout', '0.1')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('timeout:'),
    });
    expect(await readdir(join(dir, 'requests'))).toEqual([]);
    await expect(cli('call', 'state', '{')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('invalid-json:'),
    });
  });

  it('refuses a stale or missing heartbeat and aborts a call when the tab disappears', async () => {
    await json('state.json', state(31_000));
    const offline = { code: 1, stderr: expect.stringContaining('Markroot is not listening') };
    await expect(cli('state')).rejects.toMatchObject(offline);
    await expect(cli('call', 'state')).rejects.toMatchObject(offline);
    expect(await readdir(join(dir, 'requests'))).toEqual([]);
    await json('state.json', state());
    const pending = expect(cli('call', 'export', '--timeout', '120')).rejects.toMatchObject(offline);
    await takeRequest();
    await rm(join(dir, 'state.json'));
    await pending;
    await expect(cli('state')).rejects.toMatchObject(offline);
  });

  it('aborts a pending call when a different tab takes over the channel', async () => {
    const pending = expect(cli('call', 'export')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('stale-session:'),
    });
    await takeRequest();
    await json('state.tmp', state(0, 'new-session'));
    await rename(join(dir, 'state.tmp'), join(dir, 'state.json'));
    await pending;
  });

  it('lists the inbox oldest first, waits for new items and acknowledges them', async () => {
    const older = inboxItem('z-first', '2026-11-29T10:00:00.000Z');
    const newer = inboxItem('a-second', '2026-11-29T10:01:00.000Z');
    await json('inbox/a-second.json', newer);
    await json('inbox/z-first.json', older);
    expect(JSON.parse((await cli('inbox')).stdout)).toEqual([older, newer]);
    expect(JSON.parse((await cli('inbox', '--wait')).stdout)).toEqual(older);
    expect(JSON.parse((await cli('inbox', 'done', older.id)).stdout)).toEqual({ id: older.id, done: true });
    expect(JSON.parse((await cli('inbox')).stdout)).toEqual([newer]);
    await cli('inbox', 'done', newer.id);
    expect(JSON.parse((await cli('inbox', '--wait', '--timeout', '0.1')).stdout)).toBeNull();

    const waiting = cli('inbox', '--wait');
    await json('inbox/z-first.json', older);
    expect(JSON.parse((await waiting).stdout)).toEqual(older);
    await expect(cli('inbox', 'done', '../state')).rejects.toMatchObject({ code: 1 });
    expect(JSON.parse((await cli('state')).stdout)).toMatchObject({ session: 'test-session' });
  });

  it('serves MCP initialization, live tool discovery, calls and offline errors', async () => {
    const child = spawn(process.execPath, [helper, 'mcp'], { cwd: project, stdio: ['pipe', 'pipe', 'pipe'] });
    const exit = once(child, 'exit');
    const messages = new Map<number, { result: unknown }>();
    const output = createInterface({ input: child.stdout });
    output.on('line', (line) => {
      const message = JSON.parse(line) as { jsonrpc: string; id: number; result: unknown };
      expect(message.jsonrpc).toBe('2.0');
      messages.set(message.id, message);
    });
    let id = 0;
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const rpc = async (method: string, params?: object) => {
      const requestId = ++id;
      send({ id: requestId, method, params });
      return vi.waitFor(
        () => {
          const response = messages.get(requestId);
          expect(response).toBeDefined();
          return response?.result;
        },
        { timeout: 3000 },
      );
    };
    const content = (text: string) => ({ content: [{ type: 'text', text }] });

    try {
      expect(
        await rpc('initialize', {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '1' },
        }),
      ).toMatchObject({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'markroot' },
      });
      send({ method: 'notifications/initialized' });
      expect(await rpc('tools/list')).toMatchObject({
        tools: [
          { name: 'markroot_status' },
          { name: 'markroot_connect' },
          { name: 'inbox_wait' },
          { name: 'inbox_done' },
        ],
      });
      await json('tools.json', { protocol: 1, tools: [tool, { ...tool, name: 'inbox_done', readOnly: false }] });
      expect(await rpc('tools/list')).toEqual({
        tools: [
          expect.objectContaining({ name: 'state', annotations: { readOnlyHint: true } }),
          expect.objectContaining({ name: 'markroot_connect' }),
          expect.objectContaining({ name: 'inbox_wait' }),
          expect.objectContaining({ name: 'inbox_done' }),
        ],
      });

      const pending = rpc('tools/call', { name: 'state' });
      const request = await takeRequest();
      expect(request).toMatchObject({ tool: 'state', args: {} });
      await respond(request.id, { ok: true, result: 'tab state' });
      expect(await pending).toEqual(content('"tab state"'));

      const waiting = rpc('tools/call', { name: 'inbox_wait', arguments: { timeout: 2 } });
      expect(await rpc('ping')).toEqual({});
      const item = inboxItem('mcp-item', new Date().toISOString());
      await json('inbox/mcp-item.json', item);
      expect(await waiting).toEqual(content(JSON.stringify(item, null, 2)));
      expect(await rpc('tools/call', { name: 'inbox_done', arguments: { id: item.id } })).toEqual(
        content(JSON.stringify({ id: item.id, done: true }, null, 2)),
      );
      expect(await readdir(join(dir, 'inbox'))).toEqual([]);

      await rm(join(dir, 'state.json'));
      expect(await rpc('tools/list')).toMatchObject({
        tools: [{ name: 'state' }, { name: 'markroot_connect' }, { name: 'inbox_wait' }, { name: 'inbox_done' }],
      });
      expect(await rpc('tools/call', { name: 'state' })).toMatchObject({
        isError: true,
        content: [{ type: 'text', text: expect.stringContaining('Markroot is not listening') }],
      });
      expect(messages.size).toBe(id);
    } finally {
      child.stdin.end();
      expect(await exit).toEqual([0, null]);
      output.close();
    }
  }, 10_000);

  it('writes connect.json and waits for activation with connect and call --wait', async () => {
    await rm(dir, { recursive: true, force: true });
    const connecting = cli('connect', '--message', 'Review abstract edits', '--timeout', '5');
    await vi.waitFor(async () => {
      const knock = JSON.parse(await readFile(join(dir, 'connect.json'), 'utf8')) as {
        protocol: number;
        message: string;
      };
      expect(knock).toMatchObject({ protocol: 1, message: 'Review abstract edits' });
      expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe('*\n');
    });
    await json('state.json', state(0, 'activated-session'));
    expect(JSON.parse((await connecting).stdout)).toEqual({ listening: true, session: 'activated-session' });

    await rm(join(dir, 'state.json'));
    const pendingCall = cli('call', 'review', '{"branch":"agent/edit","path":"paper.qmd"}', '--wait', '--timeout', '5');
    await vi.waitFor(async () => {
      const knock = JSON.parse(await readFile(join(dir, 'connect.json'), 'utf8')) as {
        tool: string;
        branch: string;
        path: string;
      };
      expect(knock).toMatchObject({ tool: 'review', branch: 'agent/edit', path: 'paper.qmd' });
    });
    await mkdir(join(dir, 'requests'), { recursive: true });
    await mkdir(join(dir, 'responses'), { recursive: true });
    await json('state.json', state(0, 'waited-session'));
    const request = await takeRequest();
    expect(request).toMatchObject({
      session: 'waited-session',
      tool: 'review',
      args: { branch: 'agent/edit', path: 'paper.qmd' },
    });
    await respond(request.id, { ok: true, result: { id: 1, pending: 12 } });
    expect(JSON.parse((await pendingCall).stdout)).toEqual({ id: 1, pending: 12 });
  });
});
