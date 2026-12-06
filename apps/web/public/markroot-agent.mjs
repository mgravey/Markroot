#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const PROTOCOL = 1;
const HEARTBEAT_MAX_AGE = 30_000;
const POLL_MS = 250;
const CALL_TIMEOUT = 120;
const CONNECT_TIMEOUT = 60;
const INBOX_TIMEOUT = 30;
const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const HELP = `Usage: node markroot-agent.mjs [--dir <directory>] <command>
  state
  connect [--message <text>] [--timeout <seconds>]
  call <tool> [json-args] [--wait] [--timeout <seconds>]
  tools
  inbox [--wait] [--timeout <seconds>]
  inbox done <id>
  mcp`;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const printJson = (data) => console.log(JSON.stringify(data, null, 2));
const notListening = () =>
  new Error('not-listening: Markroot is not listening. Open the folder and enable the agent channel.');

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return false;
  }
}

async function agentDirectory(explicit) {
  if (explicit !== undefined) {
    const path = resolve(explicit);
    const nested = join(path, '.markroot', 'agent');
    return (await isDirectory(nested)) ? nested : path;
  }
  for (let current = process.cwd(); ; current = dirname(current)) {
    const dir = join(current, '.markroot', 'agent');
    if (await isDirectory(dir)) return dir;
    if (current === dirname(current)) return join(process.cwd(), '.markroot', 'agent');
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function liveState(dir) {
  const state = await readJson(join(dir, 'state.json'));
  const heartbeat = Date.parse(state?.heartbeat);
  if (
    typeof state?.session !== 'string' ||
    !state.session ||
    !Number.isFinite(heartbeat) ||
    Date.now() - heartbeat > HEARTBEAT_MAX_AGE
  ) {
    throw notListening();
  }
  if (state.protocol !== PROTOCOL) throw new Error(`unsupported-protocol: Markroot uses protocol ${state.protocol}.`);
  return state;
}

async function toolManifest(dir) {
  const manifest = await readJson(join(dir, 'tools.json'));
  if (manifest?.protocol === PROTOCOL && Array.isArray(manifest.tools)) return manifest;
  return undefined;
}

function timeoutMs(value, fallback) {
  const seconds = Number(value === undefined ? fallback : value);
  if (!['number', 'string', 'undefined'].includes(typeof value) || !Number.isFinite(seconds) || seconds <= 0) {
    throw new Error('invalid-args: Timeout must be a positive number of seconds.');
  }
  if (!Number.isFinite(seconds * 1000)) throw new Error('invalid-args: Timeout is too large.');
  return seconds * 1000;
}

async function waitFor(read, timeout, signal) {
  const deadline = performance.now() + timeout;
  for (;;) {
    signal?.throwIfAborted();
    const value = await read();
    if (value !== undefined) return value;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return undefined;
    await sleep(Math.min(remaining, POLL_MS), undefined, { signal });
  }
}

async function connectToTab(dir, details, timeout, signal) {
  try {
    const state = await liveState(dir);
    return { listening: true, session: state.session };
  } catch (error) {
    if (!error.message.startsWith('not-listening:')) throw error;
  }
  const id = randomUUID();
  const payload = {
    protocol: PROTOCOL,
    id,
    requestedAt: new Date().toISOString(),
    ...(typeof details?.tool === 'string' && details.tool.trim() ? { tool: details.tool.trim() } : {}),
    ...(typeof details?.path === 'string' && details.path.trim() ? { path: details.path.trim() } : {}),
    ...(typeof details?.branch === 'string' && details.branch.trim() ? { branch: details.branch.trim() } : {}),
    ...(typeof details?.message === 'string' && details.message.trim() ? { message: details.message.trim() } : {}),
  };
  const connectPath = join(dir, 'connect.json');
  const temporary = join(dir, `connect-${id}.tmp`);
  signal?.throwIfAborted();
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  let state;
  try {
    await writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, connectPath);
    state = await waitFor(
      async () => {
        try {
          return await liveState(dir);
        } catch (error) {
          if (error.message.startsWith('not-listening:')) return undefined;
          throw error;
        }
      },
      timeout,
      signal,
    );
  } finally {
    await rm(temporary, { force: true });
    const current = await readJson(connectPath);
    if (current?.id === id) await rm(connectPath, { force: true });
  }
  if (!state) throw new Error('not-listening: Markroot did not activate the agent channel in time.');
  return { listening: true, session: state.session };
}

async function callTool(dir, tool, args, timeout, signal, wait = false) {
  if (typeof tool !== 'string' || !tool || !isObject(args)) {
    throw new Error('invalid-args: Supply a tool name and a JSON object for its arguments.');
  }
  let session;
  try {
    ({ session } = await liveState(dir));
  } catch (error) {
    if (!wait || !error.message.startsWith('not-listening:')) throw error;
    ({ session } = await connectToTab(
      dir,
      {
        tool,
        path: typeof args.path === 'string' ? args.path : undefined,
        branch: typeof args.branch === 'string' ? args.branch : undefined,
      },
      timeout,
      signal,
    ));
  }
  const id = randomUUID();
  const requests = join(dir, 'requests');
  const request = join(requests, `${id}.json`);
  const temporary = join(requests, `${id}.tmp`);
  const response = join(dir, 'responses', `${id}.json`);
  signal?.throwIfAborted();
  await mkdir(requests, { recursive: true });
  let reply;
  try {
    await writeFile(temporary, JSON.stringify({ protocol: PROTOCOL, id, session, tool, args }), { flag: 'wx' });
    await rename(temporary, request);
    reply = await waitFor(
      async () => {
        const value = await readJson(response);
        if (value !== undefined) return value;
        const current = await liveState(dir);
        if (current.session !== session) {
          throw new Error('stale-session: Markroot reconnected while waiting for the response.');
        }
        return undefined;
      },
      timeout,
      signal,
    );
  } finally {
    await rm(temporary, { force: true });
    await rm(request, { force: true });
  }
  if (reply === undefined) throw new Error(`timeout: Markroot did not answer "${tool}" in ${timeout / 1000} seconds.`);
  await rm(response, { force: true });
  if (reply?.protocol !== PROTOCOL || reply.id !== id || typeof reply.ok !== 'boolean') {
    throw new Error('invalid-response: Markroot returned an invalid response.');
  }
  if (!reply.ok)
    throw new Error(`${reply.error?.code ?? 'failed'}: ${reply.error?.message ?? 'The Markroot tool failed.'}`);
  return reply.result ?? null;
}

async function listInbox(dir) {
  const inbox = join(dir, 'inbox');
  let entries;
  try {
    entries = await readdir(inbox, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const item = await readJson(join(inbox, entry.name));
    if (
      item?.protocol === PROTOCOL &&
      typeof item.id === 'string' &&
      `${item.id}.json` === entry.name &&
      Number.isFinite(Date.parse(item.createdAt))
    ) {
      items.push(item);
    }
  }
  return items.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
}

async function waitInbox(dir, timeout, signal) {
  return (await waitFor(async () => (await listInbox(dir))[0], timeout, signal)) ?? null;
}

async function doneInbox(dir, id) {
  if (typeof id !== 'string' || !id || /[/\\\0]/.test(id) || basename(id) !== id) {
    throw new Error('invalid-args: Supply an inbox item ID.');
  }
  await rm(join(dir, 'inbox', `${id}.json`), { force: true });
  return { id, done: true };
}

const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };
const STATUS = {
  name: 'markroot_status',
  description: 'Check whether the Markroot tab is listening for this folder.',
  inputSchema: NO_ARGS,
  annotations: { readOnlyHint: true },
};
const CONNECT_TOOL = {
  name: 'markroot_connect',
  description:
    'Ask the open Markroot tab to prompt the person to activate the agent channel for this folder, then wait until it is listening.',
  inputSchema: {
    type: 'object',
    properties: {
      tool: { type: 'string', description: 'Optional tool name you plan to call once activated.' },
      path: { type: 'string', description: 'Optional document path related to the request.' },
      branch: { type: 'string', description: 'Optional Git branch related to the request.' },
      message: { type: 'string', description: 'Optional short reason shown in the activation prompt.' },
      timeout: { type: 'number', exclusiveMinimum: 0, default: CONNECT_TIMEOUT, description: 'Seconds to wait.' },
    },
    additionalProperties: false,
  },
};
const INBOX_TOOLS = [
  {
    name: 'inbox_wait',
    description: 'Wait for the oldest request from the person. Returns null if the wait times out.',
    inputSchema: {
      type: 'object',
      properties: {
        timeout: { type: 'number', exclusiveMinimum: 0, default: INBOX_TIMEOUT, description: 'Seconds to wait.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'inbox_done',
    description: 'Remove an inbox request after you have handled it.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
];

async function mcpCall(dir, params, signal) {
  try {
    const { name, arguments: args = {} } = params ?? {};
    if (!isObject(args)) throw new Error('invalid-args: Tool arguments must be an object.');
    let result;
    if (name === 'markroot_connect') {
      result = await connectToTab(dir, args, timeoutMs(args.timeout, CONNECT_TIMEOUT), signal);
    } else if (name === 'markroot_status' || INBOX_TOOLS.some((tool) => tool.name === name)) {
      await liveState(dir);
      if (name === 'inbox_wait') result = await waitInbox(dir, timeoutMs(args.timeout, INBOX_TIMEOUT), signal);
      else if (name === 'inbox_done') result = await doneInbox(dir, args.id);
      else result = { listening: true };
    } else result = await callTool(dir, name, args, timeoutMs(undefined, CALL_TIMEOUT), signal);
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] };
  }
}

async function serveMcp(dir) {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lifecycle = new AbortController();
  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const fail = (id, code, message) => send({ id, error: { code, message } });
  const pending = new Set();
  let lastTools = [STATUS];
  const handle = async (line) => {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      return fail(null, -32700, 'Parse error');
    }
    const id = request?.id;
    if (
      request?.jsonrpc !== '2.0' ||
      typeof request.method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && typeof id !== 'number')
    )
      return fail(null, -32600, 'Invalid Request');
    if (id === undefined) return; // Notifications, including notifications/initialized, get no response.
    const { method, params } = request;
    let result;
    try {
      switch (method) {
        case 'initialize':
          result = {
            protocolVersion: MCP_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : MCP_VERSIONS[0],
            capabilities: { tools: {} },
            serverInfo: { name: 'markroot', version: '1.0.0' },
          };
          break;
        case 'ping':
          result = {};
          break;
        case 'tools/list': {
          const manifest = await toolManifest(dir);
          if (manifest) {
            lastTools = manifest.tools.map(({ readOnly, ...tool }) => ({
              ...tool,
              annotations: { readOnlyHint: readOnly === true },
            }));
          }
          // The tab also offers inbox tools; the helper's own versions work without a round trip, so they win.
          const local = new Set([CONNECT_TOOL.name, ...INBOX_TOOLS.map((tool) => tool.name)]);
          result = { tools: [...lastTools.filter((tool) => !local.has(tool.name)), CONNECT_TOOL, ...INBOX_TOOLS] };
          break;
        }
        case 'tools/call':
          result = await mcpCall(dir, params, lifecycle.signal);
          break;
        default:
          return fail(id, -32601, 'Method not found');
      }
      send({ id, result });
    } catch (error) {
      fail(id, -32603, error.message);
    }
  };
  for await (const line of input) {
    // A waiting inbox call must not prevent the server from answering another request.
    const work = handle(line).finally(() => pending.delete(work));
    pending.add(work);
  }
  lifecycle.abort();
  await Promise.all(pending);
}

function parseCli(argv) {
  const options = {};
  const words = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir' || arg === '--timeout' || arg === '--message') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`invalid-args: ${arg} needs a value.`);
      options[arg.slice(2)] = value;
    } else if (arg === '--wait') options.wait = true;
    else if (arg.startsWith('--')) throw new Error(`invalid-args: Unknown option ${arg}.`);
    else words.push(arg);
  }
  return { words, options };
}

async function main(argv) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return;
  }
  const { words, options } = parseCli(argv);
  const [command, argument, extra] = words;
  const dir = await agentDirectory(options.dir);
  if (command === 'state' && words.length === 1) return printJson(await liveState(dir));
  if (command === 'connect' && words.length === 1) {
    return printJson(
      await connectToTab(dir, { message: options.message }, timeoutMs(options.timeout, CONNECT_TIMEOUT)),
    );
  }
  if (command === 'tools' && words.length === 1) {
    const manifest = await toolManifest(dir);
    if (!manifest) throw new Error('missing-tools: No tools.json found. Open the folder and enable the agent channel.');
    return printJson(manifest);
  }
  if (command === 'call' && argument && words.length <= 3) {
    let args;
    try {
      args = extra === undefined ? {} : JSON.parse(extra);
    } catch {
      throw new Error('invalid-json: Tool arguments must be valid JSON.');
    }
    return printJson(
      await callTool(dir, argument, args, timeoutMs(options.timeout, CALL_TIMEOUT), undefined, Boolean(options.wait)),
    );
  }
  if (command === 'inbox' && words.length === 1) {
    const result = options.wait
      ? await waitInbox(dir, timeoutMs(options.timeout, INBOX_TIMEOUT))
      : await listInbox(dir);
    return printJson(result);
  }
  if (command === 'inbox' && argument === 'done' && words.length === 3) return printJson(await doneInbox(dir, extra));
  if (command === 'mcp' && words.length === 1) return serveMcp(dir);
  throw new Error(`invalid-args: Unknown or incomplete command.\n${HELP}`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
