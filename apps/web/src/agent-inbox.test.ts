import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { MemoryWorkspace } from '@markroot/workspace';
import { AGENT_INBOX, AgentInbox, type AgentInboxContext } from './agent-inbox.js';
import { agentSelection } from './agent-tools.js';

const context: AgentInboxContext = {
  kind: 'thread',
  document: 'paper.qmd',
  selection: null,
  threadId: 'thread-1',
};
const file = (id: string) => workspacePath(`${AGENT_INBOX}/${id}.json`);

describe('agent inbox', () => {
  it('stages the exact protocol item and caps source selection text', async () => {
    const workspace = new MemoryWorkspace();
    const createdAt = '2026-11-29T10:15:02.000Z';
    const inbox = new AgentInbox(workspace, () => Date.parse(createdAt));
    const move = vi.spyOn(workspace, 'move');
    const source = `Title\n\n${'a'.repeat(2300)}`;
    const item = await inbox.send(
      {
        kind: 'selection',
        document: 'paper.qmd',
        selection: agentSelection(source, { from: 7, to: 2307 }),
        threadId: null,
      },
      'Check this paragraph.',
    );
    expect(item.id).toMatch(/^[\da-f-]{36}$/);
    expect(move).toHaveBeenCalledExactlyOnceWith(workspacePath(`${AGENT_INBOX}/${item.id}.tmp`), file(item.id));
    expect(await workspace.listFiles(AGENT_INBOX)).toEqual([{ path: file(item.id), kind: 'file' }]);
    expect(JSON.parse(await workspace.readFile(file(item.id)))).toEqual({
      protocol: 1,
      id: item.id,
      createdAt,
      kind: 'selection',
      message: 'Check this paragraph.',
      document: 'paper.qmd',
      selection: { from: 7, to: 2307, line: 3, column: 1, text: 'a'.repeat(2000) },
      threadId: null,
    });
  });

  it('writes a thread directly when the workspace cannot move files', async () => {
    const workspace = new MemoryWorkspace();
    const inbox = new AgentInbox({
      listFiles: workspace.listFiles.bind(workspace),
      readBytes: workspace.readBytes.bind(workspace),
      writeFile: workspace.writeFile.bind(workspace),
      remove: workspace.remove.bind(workspace),
    });
    const item = await inbox.send(context, 'Review the discussion.');
    expect(JSON.parse(await workspace.readFile(file(item.id)))).toEqual(item);
    expect(item).toMatchObject(context);
  });

  it('sorts pending items and retries JSON while it is partial', async () => {
    const workspace = new MemoryWorkspace();
    const id = '17e796a2-b2f6-4925-8d9a-75369d0f2b95';
    const inbox = new AgentInbox(workspace, () => 10_000);
    const newer = await inbox.send(context, 'Second request.');
    await workspace.writeFile(workspacePath(`${AGENT_INBOX}/${id}.tmp`), JSON.stringify(newer));
    await workspace.writeFile(file(id), '{');
    expect(await inbox.poll()).toEqual({ items: [newer], pickedUp: false });
    const older = { ...newer, id, createdAt: new Date(5_000).toISOString(), message: 'First request.' };
    await workspace.writeFile(file(id), JSON.stringify(older));
    expect(await inbox.poll()).toEqual({ items: [older, newer], pickedUp: false });
  });

  it('serializes withdrawals with polling and catches pickup before the first poll', async () => {
    const workspace = new MemoryWorkspace();
    const inbox = new AgentInbox(workspace);
    const withdrawn = await inbox.send(context, 'Withdraw this.');
    await workspace.remove(file((await inbox.send(context, 'Handle this.')).id));
    const removal = inbox.remove(withdrawn.id, 'withdraw');
    const poll = inbox.poll();
    expect(await removal).toBe(true);
    expect(await poll).toEqual({ items: [], pickedUp: true });
    const next = await inbox.send(context, 'Withdraw this too.');
    expect(await inbox.remove(next.id, 'withdraw')).toBe(true);
    expect(await inbox.poll()).toEqual({ items: [], pickedUp: false });
    expect(await inbox.remove(next.id)).toBe(false);
  });
});
