import { describe, expect, it } from 'vitest';
import { workspacePath } from '@markroot/core';
import { MemoryWorkspace } from '@markroot/workspace';
import {
  AGENT_ACTIVATION_MAX_AGE_MS,
  AGENT_CONNECT_PATH,
  describeIncomingAgentRequest,
  detectIncomingAgentRequest,
  type AgentActivationWorkspace,
} from './agent-activation.js';
import { AGENT_REQUESTS } from './agent-channel.js';

const NOW = Date.parse('2026-12-06T20:30:00.000Z');
const now = () => NOW;

describe('detectIncomingAgentRequest', () => {
  it('returns undefined when no agent folder exists and does not write files', async () => {
    const workspace = new MemoryWorkspace({ 'paper.qmd': '# Paper\n' });
    await expect(detectIncomingAgentRequest(workspace, now)).resolves.toBeUndefined();
    expect(await workspace.listFiles()).toEqual([{ path: 'paper.qmd', kind: 'file' }]);
  });

  it('detects a fresh connect.json knock and ignores stale or malformed ones', async () => {
    const workspace = new MemoryWorkspace();
    await workspace.writeFile(AGENT_CONNECT_PATH, '{not json');
    await expect(detectIncomingAgentRequest(workspace, now)).resolves.toBeUndefined();

    const stale = new Date(NOW - AGENT_ACTIVATION_MAX_AGE_MS - 1000).toISOString();
    await workspace.writeFile(AGENT_CONNECT_PATH, JSON.stringify({ protocol: 1, id: 'old', requestedAt: stale }));
    await expect(detectIncomingAgentRequest(workspace, now)).resolves.toBeUndefined();

    const fresh = new Date(NOW - 5000).toISOString();
    await workspace.writeFile(
      AGENT_CONNECT_PATH,
      JSON.stringify({
        protocol: 1,
        id: 'knock-1',
        requestedAt: fresh,
        tool: 'review',
        path: 'paper.qmd',
        branch: 'agent/edit',
      }),
    );
    await expect(detectIncomingAgentRequest(workspace, now)).resolves.toEqual({
      key: 'connect:knock-1',
      source: 'connect',
      tool: 'review',
      path: 'paper.qmd',
      branch: 'agent/edit',
    });
  });

  it('detects a fresh request file in .markroot/agent/requests/ and respects file modification timestamps', async () => {
    const workspace = new MemoryWorkspace();
    await workspace.writeFile(
      workspacePath(`${AGENT_REQUESTS}/req-1.json`),
      JSON.stringify({ tool: 'review', args: { branch: 'agent/abstract', path: 'paper.qmd' } }),
    );
    await workspace.writeFile(
      workspacePath(`${AGENT_REQUESTS}/req-2.json`),
      JSON.stringify({ tool: 'notify', args: { message: 'Draft ready for review.' } }),
    );
    await expect(detectIncomingAgentRequest(workspace, now)).resolves.toMatchObject({
      source: 'request',
      tool: 'notify',
      message: 'Draft ready for review.',
    });

    // Real-epoch timestamps older than the window are ignored.
    const staleWorkspace: AgentActivationWorkspace = {
      listFiles: (path) => workspace.listFiles(path),
      readBytes: (path) => workspace.readBytes(path),
      stat: async (path) => ({
        ...(await workspace.stat(path)),
        modifiedAt: NOW - AGENT_ACTIVATION_MAX_AGE_MS - 5000,
      }),
    };
    await expect(detectIncomingAgentRequest(staleWorkspace, now)).resolves.toBeUndefined();
  });

  it('formats concise human-readable summaries', () => {
    expect(
      describeIncomingAgentRequest({
        key: 'connect:1',
        source: 'connect',
        message: 'Check the revised abstract.',
      }),
    ).toBe('Check the revised abstract.');
    expect(
      describeIncomingAgentRequest({
        key: 'connect:2',
        source: 'connect',
        tool: 'review',
        branch: 'agent/edit',
        path: 'paper.qmd',
      }),
    ).toBe('Review proposed changes from branch "agent/edit" in paper.qmd.');
    expect(
      describeIncomingAgentRequest({
        key: 'request:3',
        source: 'request',
        tool: 'export',
        path: 'paper.qmd',
      }),
    ).toBe('Run "export" on paper.qmd.');
    expect(describeIncomingAgentRequest({ key: 'connect:4', source: 'connect' })).toBeUndefined();
  });
});
