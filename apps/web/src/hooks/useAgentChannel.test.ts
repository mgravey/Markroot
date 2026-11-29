// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { MemoryWorkspace } from '@markroot/workspace';
import { AGENT_STATE_PATH, type AgentTabState } from '../agent-channel.js';
import { mountHook } from './hook-test-utils.js';
import { useAgentChannel } from './useAgentChannel.js';

const tab: AgentTabState = {
  project: 'paper',
  visible: true,
  document: null,
  diagnostics: { unresolvedCitations: [], warnings: [] },
  review: null,
  lastReview: null,
};

async function settle() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(overrides: Partial<Parameters<typeof useAgentChannel>[0]> = {}) {
  const workspace = new MemoryWorkspace({});
  const ticks: (() => void)[] = [];
  const stop = vi.fn();
  const options: Parameters<typeof useAgentChannel>[0] = {
    enabled: true,
    workspace,
    lockName: 'folder-1',
    state: tab,
    tools: [
      { name: 'notify', title: 'Notify', description: 'Show a notice.', inputSchema: {}, run: vi.fn(() => 'shown') },
    ],
    onError: vi.fn(),
    createTicker: (_ms, tick) => {
      ticks.push(tick);
      return stop;
    },
    ...overrides,
  };
  const hook = mountHook(useAgentChannel, options);
  const exists = (path: string) =>
    workspace.stat(workspacePath(path)).then(
      () => true,
      () => false,
    );
  return { workspace, hook, options, ticks, stop, exists };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('useAgentChannel', () => {
  it('publishes state, answers requests on ticks and cleans up when turned off', async () => {
    const { workspace, hook, options, ticks, stop, exists } = setup();
    await act(settle);
    expect(hook.current.active).toBe(true);
    const state = JSON.parse(await workspace.readFile(AGENT_STATE_PATH)) as { session: string };
    await workspace.writeFile(
      workspacePath('.markroot/agent/requests/r1.json'),
      JSON.stringify({ session: state.session, tool: 'notify', args: {} }),
    );
    await act(async () => {
      ticks[0]!();
      await settle();
    });
    expect(options.tools[0]?.run).toHaveBeenCalledTimes(1);
    expect(await exists('.markroot/agent/responses/r1.json')).toBe(true);

    hook.render({ ...options, enabled: false });
    await act(settle);
    expect(hook.current.active).toBe(false);
    expect(stop).toHaveBeenCalled();
    expect(await exists('.markroot/agent/state.json')).toBe(false);
    hook.unmount();
  });

  it('does nothing without a folder or when disabled', async () => {
    const { hook, ticks } = setup({ workspace: undefined });
    await act(settle);
    expect(hook.current).toMatchObject({ active: false, waiting: false, inbox: [] });
    expect(ticks).toHaveLength(0);
    hook.unmount();
  });

  it('waits for the folder lock held by another tab', async () => {
    let grant!: () => void;
    const request = vi.fn(
      (_name: string, _options: unknown, callback: () => Promise<void>) =>
        new Promise<void>((resolve) => {
          grant = () => void callback().then(resolve);
        }),
    );
    vi.stubGlobal('navigator', { ...navigator, locks: { request } });
    const { hook, exists } = setup();
    await act(settle);
    expect(hook.current).toMatchObject({ active: false, waiting: true, inbox: [] });
    expect(request).toHaveBeenCalledWith('markroot-agent:folder-1', expect.anything(), expect.any(Function));
    expect(await exists('.markroot/agent/state.json')).toBe(false);
    await act(async () => {
      grant();
      await settle();
    });
    expect(hook.current.active).toBe(true);
    expect(await exists('.markroot/agent/state.json')).toBe(true);
    hook.unmount();
  });

  it('reports folder errors', async () => {
    const workspace = new MemoryWorkspace({});
    vi.spyOn(workspace, 'writeFile').mockRejectedValue(new Error('denied'));
    const { hook, options } = setup({ workspace });
    await act(settle);
    expect(options.onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'denied' }));
    hook.unmount();
  });
});
