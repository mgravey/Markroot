import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { MemoryWorkspace } from '@markroot/workspace';
import { AGENTS_PATH, planAgentInstructions, writeAgentInstructions } from './agent-instructions.js';

const guide = 'https://example.test/markroot/agent-guide.md';
const claude = workspacePath('CLAUDE.md');
const install = async (workspace: MemoryWorkspace) =>
  writeAgentInstructions(workspace, await planAgentInstructions(workspace, guide));

describe('agent instructions', () => {
  it('creates discoverable instructions and the Claude import, then leaves both untouched on retry', async () => {
    const workspace = new MemoryWorkspace();
    expect(await install(workspace)).toBe('Created AGENTS.md and created CLAUDE.md.');
    expect(await workspace.readFile(AGENTS_PATH)).toContain(`## Markroot\n\nThis folder is a Markroot project.`);
    expect(await workspace.readFile(AGENTS_PATH)).toContain(`](${guide})`);
    expect(await workspace.readFile(AGENTS_PATH)).toContain('`.markroot/agent/state.json`');
    expect(await workspace.readFile(AGENTS_PATH)).toContain('section 12');
    expect(await workspace.readFile(claude)).toBe('@AGENTS.md\n');
    const versions = await Promise.all([workspace.stat(AGENTS_PATH), workspace.stat(claude)]);
    expect(await install(workspace)).toBe('Agent instructions are already up to date.');
    expect(await Promise.all([workspace.stat(AGENTS_PATH), workspace.stat(claude)])).toEqual(versions);
  });

  it('replaces the Markroot section, including its subsections, and preserves the rest and CRLFs', async () => {
    const before = '# Project\r\n\r\nKeep the first paragraph.\r\n\r\n';
    const after = '## Testing\r\n\r\nKeep the last paragraph.\r\n';
    const workspace = new MemoryWorkspace({
      'AGENTS.md': `${before}## Markroot\r\n\r\nOld link.\r\n\r\n### Old details\r\n\r\nOld body.\r\n\r\n${after}`,
      'CLAUDE.md': 'Use the existing project instructions.\n',
    });
    const initialClaude = await workspace.stat(claude);
    expect(await install(workspace)).toBe('Updated AGENTS.md.');
    const text = await workspace.readFile(AGENTS_PATH);
    expect(text.startsWith(`${before}## Markroot\r\n\r\n`)).toBe(true);
    expect(text.endsWith(`\r\n\r\n${after}`)).toBe(true);
    expect(text).not.toMatch(/Old |(?<!\r)\n/);
    expect(await workspace.stat(claude)).toEqual(initialClaude);
  });

  it('appends to existing instructions and ignores headings inside fenced examples', async () => {
    const original = '# Project\n\n~~~md\n## Markroot\nKeep this example.\n~~~';
    const workspace = new MemoryWorkspace({ 'AGENTS.md': original });
    expect(await install(workspace)).toBe('Updated AGENTS.md and created CLAUDE.md.');
    expect(await workspace.readFile(AGENTS_PATH)).toContain(`${original}\n\n## Markroot\n`);
    expect(await install(workspace)).toBe('Agent instructions are already up to date.');
  });

  it('preserves edits made after confirmation was prepared, including a newly created CLAUDE.md', async () => {
    const workspace = new MemoryWorkspace({ 'AGENTS.md': '# Original\n' });
    const stale = await planAgentInstructions(workspace, guide);
    await workspace.writeFile(AGENTS_PATH, '# External edit\n');
    await expect(writeAgentInstructions(workspace, stale)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await workspace.readFile(AGENTS_PATH)).toBe('# External edit\n');
    const fresh = await planAgentInstructions(workspace, guide);
    await workspace.writeFile(claude, '# Claude rules\n');
    expect(await writeAgentInstructions(workspace, fresh)).toBe('Updated AGENTS.md.');
    expect(await workspace.readFile(claude)).toBe('# Claude rules\n');
  });

  it('reports a partial write and creates only the missing file on retry', async () => {
    const workspace = new MemoryWorkspace();
    const writeFile = workspace.writeFile.bind(workspace);
    const spy = vi
      .spyOn(workspace, 'writeFile')
      .mockImplementation((path, content) =>
        path === claude ? Promise.reject(new Error('Access denied')) : writeFile(path, content),
      );
    expect(await install(workspace)).toBe('Created AGENTS.md. Could not create CLAUDE.md. Access denied');
    const agents = await workspace.stat(AGENTS_PATH);
    spy.mockRestore();
    expect(await install(workspace)).toBe('Created CLAUDE.md.');
    expect(await workspace.stat(AGENTS_PATH)).toEqual(agents);
  });
});
