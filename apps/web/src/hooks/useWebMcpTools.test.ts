// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentToolError } from '../agent-channel.js';
import type { AgentTool } from '../agent-tools.js';
import { mountHook } from './hook-test-utils.js';
import { useWebMcpTools } from './useWebMcpTools.js';

type Registered = Parameters<NonNullable<Document['modelContext']>['registerTool']>;

function tool(name: string, run: AgentTool['run']): AgentTool {
  return { name, title: name, description: name, inputSchema: { type: 'object' }, run };
}

function stubContext() {
  const registered: Registered[] = [];
  Object.defineProperty(document, 'modelContext', {
    configurable: true,
    value: { registerTool: vi.fn((...args: Registered) => void registered.push(args)) },
  });
  return registered;
}

afterEach(() => {
  delete (document as { modelContext?: unknown }).modelContext;
});

describe('useWebMcpTools', () => {
  it('registers each tool and calls the latest definition', async () => {
    const registered = stubContext();
    const first = vi.fn(() => 'first');
    const hook = mountHook(({ tools }: { tools: readonly AgentTool[] }) => useWebMcpTools(tools), {
      tools: [tool('open', first), { ...tool('state', () => 'state'), readOnly: true }],
    });
    expect(registered.map(([definition]) => definition.name)).toEqual(['open', 'state']);
    expect(registered[1]![0].annotations).toEqual({ readOnlyHint: true, untrustedContentHint: true });

    const second = vi.fn(() => undefined);
    hook.render({ tools: [tool('open', second), tool('state', () => 'state')] });
    expect(registered).toHaveLength(2);
    expect(await registered[0]![0].execute({ path: 'a.md' })).toBeNull();
    expect(second).toHaveBeenCalledWith({ path: 'a.md' });
    expect(first).not.toHaveBeenCalled();

    const signal = registered[0]![1]!.signal!;
    hook.render({ tools: [tool('open', second)] });
    expect(signal.aborted).toBe(true);
    expect(registered).toHaveLength(3);
    hook.unmount();
  });

  it('reports tool refusals with their code', async () => {
    const registered = stubContext();
    const hook = mountHook(({ tools }: { tools: readonly AgentTool[] }) => useWebMcpTools(tools), {
      tools: [
        tool('save', () => {
          throw new AgentToolError('no-document', 'No document is open.');
        }),
      ],
    });
    await expect(registered[0]![0].execute(null)).rejects.toThrow('no-document: No document is open.');
    hook.unmount();
  });

  it('keeps the rate limit across renders and resets it for another folder', async () => {
    const registered = stubContext();
    const tools = [tool('notify', () => 'shown')];
    const scope = {};
    const hook = mountHook((folder: object) => useWebMcpTools(tools, true, folder), scope);
    try {
      const execute = registered[0]![0].execute;
      expect(await execute({})).toBe('shown');
      hook.render(scope);
      await expect(execute({})).rejects.toThrow('rate-limited');
      hook.render({});
      expect(await execute({})).toBe('shown');
    } finally {
      hook.unmount();
    }
  });

  it('does nothing without WebMCP or when disabled', () => {
    const hook = mountHook(({ tools }: { tools: readonly AgentTool[] }) => useWebMcpTools(tools), {
      tools: [tool('open', () => undefined)],
    });
    hook.unmount();
    const registered = stubContext();
    const disabled = mountHook(({ tools }: { tools: readonly AgentTool[] }) => useWebMcpTools(tools, false), {
      tools: [tool('open', () => undefined)],
    });
    expect(registered).toHaveLength(0);
    disabled.unmount();
  });
});
