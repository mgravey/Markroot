// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryWorkspace } from '@markroot/workspace';
import { AGENT_CONNECT_PATH } from '../agent-activation.js';
import { mountHook } from './hook-test-utils.js';
import { useAgentActivationPrompt } from './useAgentActivationPrompt.js';

describe('useAgentActivationPrompt', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('prompts when an incoming knock appears, remembers dismissals, and clears when removed or disabled', async () => {
    vi.useFakeTimers();
    const workspace = new MemoryWorkspace();
    const hook = mountHook(
      ({ enabled, target }: { enabled: boolean; target: MemoryWorkspace | undefined }) =>
        useAgentActivationPrompt({ enabled, workspace: target, intervalMs: 200 }),
      { enabled: true, target: workspace },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(hook.current.incoming).toBeUndefined();

    await workspace.writeFile(
      AGENT_CONNECT_PATH,
      JSON.stringify({ protocol: 1, id: 'first', tool: 'review', branch: 'agent/edit', path: 'paper.qmd' }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(hook.current.incoming).toEqual({
      key: 'connect:first',
      source: 'connect',
      tool: 'review',
      branch: 'agent/edit',
      path: 'paper.qmd',
    });

    act(() => hook.current.dismiss());
    expect(hook.current.incoming).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(hook.current.incoming).toBeUndefined();

    // A newer knock with a different id prompts again.
    await workspace.writeFile(
      AGENT_CONNECT_PATH,
      JSON.stringify({ protocol: 1, id: 'second', message: 'Ready to export PDF.' }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(hook.current.incoming?.key).toBe('connect:second');

    // Removing the knock clears the prompt.
    await workspace.remove(AGENT_CONNECT_PATH);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(hook.current.incoming).toBeUndefined();

    // Re-appearing knock clears immediately when channel turns on (enabled=false).
    await workspace.writeFile(AGENT_CONNECT_PATH, JSON.stringify({ protocol: 1, id: 'third', tool: 'open' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(hook.current.incoming?.key).toBe('connect:third');
    hook.render({ enabled: false, target: workspace });
    expect(hook.current.incoming).toBeUndefined();
    hook.unmount();
  });
});
