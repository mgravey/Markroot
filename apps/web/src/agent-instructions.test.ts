import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { CommentStore, locateComments } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import { MemoryWorkspace } from '@markroot/workspace';
import { AgentToolError } from './agent-channel.js';
import { AGENTS_PATH, SKILL_PATH, planAgentInstructions, writeAgentInstructions } from './agent-instructions.js';
import { agentHandlers, createAgentTools } from './agent-tools.js';

const guide = 'https://example.test/markroot/agent-guide.md';
const claude = workspacePath('CLAUDE.md');
const install = async (workspace: MemoryWorkspace) =>
  writeAgentInstructions(workspace, await planAgentInstructions(workspace, guide));

function fences(markdown: string, language: string): string[] {
  const matches = markdown.matchAll(new RegExp(`^\`\`\`${language}\\r?\\n([\\s\\S]*?)^\\\`\\\`\\\``, 'gm'));
  return [...matches].map((match) => match[1]!);
}

describe('agent instructions', () => {
  it('creates discoverable instructions, the Markroot skill and the Claude import, then leaves all untouched on retry', async () => {
    const workspace = new MemoryWorkspace();
    expect(await install(workspace)).toBe(`Created AGENTS.md, created ${SKILL_PATH} and created CLAUDE.md.`);
    const agents = await workspace.readFile(AGENTS_PATH);
    expect(agents).toContain('## Markroot\n\nThis folder is a Markroot project');
    expect(agents).toContain(`\`${SKILL_PATH}\``);
    expect(agents).toContain(`](${guide})`);
    expect(agents).toContain('`.markroot/agent/state.json`');
    expect(agents).toContain('### Talking to the open Markroot tab');
    expect(agents).toContain('### Review comments');

    const skill = await workspace.readFile(SKILL_PATH);
    expect(skill).toMatch(/^---\nname: markroot\ndescription: .+\n---\n/);
    expect(skill).toContain('## 1. Communicating with the open Markroot tab');
    expect(skill).toContain('## 2. How review comments work');
    expect(skill).toContain(guide);

    expect(await workspace.readFile(claude)).toBe('@AGENTS.md\n');
    const versions = await Promise.all([
      workspace.stat(AGENTS_PATH),
      workspace.stat(SKILL_PATH),
      workspace.stat(claude),
    ]);
    expect(await install(workspace)).toBe('Agent instructions are already up to date.');
    expect(
      await Promise.all([workspace.stat(AGENTS_PATH), workspace.stat(SKILL_PATH), workspace.stat(claude)]),
    ).toEqual(versions);
  });

  it('replaces the Markroot section, updates an outdated skill, and preserves surrounding text and CRLFs', async () => {
    const before = '# Project\r\n\r\nKeep the first paragraph.\r\n\r\n';
    const after = '## Testing\r\n\r\nKeep the last paragraph.\r\n';
    const workspace = new MemoryWorkspace({
      'AGENTS.md': `${before}## Markroot\r\n\r\nOld link.\r\n\r\n### Old details\r\n\r\nOld body.\r\n\r\n${after}`,
      [SKILL_PATH]: '---\r\nname: markroot\r\n---\r\nOld skill.\r\n',
      'CLAUDE.md': 'Use the existing project instructions.\n',
    });
    const initialClaude = await workspace.stat(claude);
    expect(await install(workspace)).toBe(`Updated AGENTS.md and updated ${SKILL_PATH}.`);
    const text = await workspace.readFile(AGENTS_PATH);
    expect(text.startsWith(`${before}## Markroot\r\n\r\n`)).toBe(true);
    expect(text.endsWith(`\r\n\r\n${after}`)).toBe(true);
    expect(text).not.toMatch(/Old |(?<!\r)\n/);
    const skill = await workspace.readFile(SKILL_PATH);
    expect(skill).toContain('## 2. How review comments work');
    expect(skill).not.toMatch(/(?<!\r)\n/);
    expect(await workspace.stat(claude)).toEqual(initialClaude);
  });

  it('appends to existing instructions and ignores headings inside fenced examples', async () => {
    const original = '# Project\n\n~~~md\n## Markroot\nKeep this example.\n~~~';
    const workspace = new MemoryWorkspace({ 'AGENTS.md': original });
    expect(await install(workspace)).toBe(`Updated AGENTS.md, created ${SKILL_PATH} and created CLAUDE.md.`);
    expect(await workspace.readFile(AGENTS_PATH)).toContain(`${original}\n\n## Markroot\n`);
    expect(await install(workspace)).toBe('Agent instructions are already up to date.');
  });

  it('preserves edits made after confirmation was prepared, including a newly created CLAUDE.md or modified skill', async () => {
    const workspace = new MemoryWorkspace({ 'AGENTS.md': '# Original\n' });
    const stale = await planAgentInstructions(workspace, guide);
    await workspace.writeFile(AGENTS_PATH, '# External edit\n');
    await expect(writeAgentInstructions(workspace, stale)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await workspace.readFile(AGENTS_PATH)).toBe('# External edit\n');

    const fresh = await planAgentInstructions(workspace, guide);
    await workspace.writeFile(claude, '# Claude rules\n');
    expect(await writeAgentInstructions(workspace, fresh)).toBe(`Updated AGENTS.md and created ${SKILL_PATH}.`);
    expect(await workspace.readFile(claude)).toBe('# Claude rules\n');

    await workspace.writeFile(SKILL_PATH, '---\nname: markroot\n---\nStale skill\n');
    const staleSkill = await planAgentInstructions(workspace, guide);
    await workspace.writeFile(SKILL_PATH, '---\nname: markroot\n---\nConcurrent skill edit\n');
    await expect(writeAgentInstructions(workspace, staleSkill)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await workspace.readFile(SKILL_PATH)).toContain('Concurrent skill edit');
  });

  it('reports a partial write and creates only the missing files on retry', async () => {
    const workspace = new MemoryWorkspace();
    const writeFile = workspace.writeFile.bind(workspace);
    const spy = vi
      .spyOn(workspace, 'writeFile')
      .mockImplementation((path, content) =>
        path === claude ? Promise.reject(new Error('Access denied')) : writeFile(path, content),
      );
    expect(await install(workspace)).toBe(
      `Created AGENTS.md and created ${SKILL_PATH}. Could not create CLAUDE.md. Access denied`,
    );
    const [agents, skill] = await Promise.all([workspace.stat(AGENTS_PATH), workspace.stat(SKILL_PATH)]);
    spy.mockRestore();
    expect(await install(workspace)).toBe('Created CLAUDE.md.');
    expect(await Promise.all([workspace.stat(AGENTS_PATH), workspace.stat(SKILL_PATH)])).toEqual([agents, skill]);
  });

  it('ships valid comment sidecar templates, helper commands and tool documentation in the deployed skill', async () => {
    const workspace = new MemoryWorkspace();
    await install(workspace);
    const agents = await workspace.readFile(AGENTS_PATH);
    const skill = await workspace.readFile(SKILL_PATH);

    // Every YAML sidecar template in the skill loads cleanly with CommentStore and anchors accurately.
    const [message, thread] = fences(skill, 'yaml');
    const threadId = /^id: "([^"]+)"/m.exec(thread!)![1]!;
    const messageId = /^id: "([^"]+)"/m.exec(message!)![1]!;
    const exact = /^ {2}exact: "([^"]*)"/m.exec(thread!)![1]!;
    const prefix = /^ {2}prefix: "([^"]*)"/m.exec(thread!)![1]!;
    const suffix = /^ {2}suffix: "([^"]*)"/m.exec(thread!)![1]!;
    const from = Number(/^ {2}from: (\d+)/m.exec(thread!)![1]);
    const to = Number(/^ {2}to: (\d+)/m.exec(thread!)![1]);
    expect(to - from).toBe(exact.length);
    const source = `${'x'.repeat(from - prefix.length)}${prefix}${exact}${suffix}\n`;

    const commentWorkspace = new MemoryWorkspace({
      'paper.qmd': source,
      [`.markroot/comments/${threadId}/thread.yaml`]: thread!,
      [`.markroot/comments/${threadId}/messages/${messageId}.yaml`]: message!,
    });
    const { threads, broken } = await new CommentStore(commentWorkspace).loadWithIssues(workspacePath('paper.qmd'));
    expect(broken).toEqual([]);
    expect(threads).toHaveLength(1);
    expect(locateComments(source, threads).ranges.get(threadId)).toEqual({ from, to });

    // Every markroot-agent.mjs CLI command shown in AGENTS.md and SKILL.md exists in the shipped helper.
    const helper = fileURLToPath(new URL('../public/markroot-agent.mjs', import.meta.url));
    const help = execFileSync(process.execPath, [helper, '--help'], { encoding: 'utf8' });
    for (const content of [agents, skill]) {
      const commands = [...content.matchAll(/node \.markroot\/agent\/markroot-agent\.mjs (inbox done|\w+)/g)].map(
        (match) => match[1]!,
      );
      expect(commands.length).toBeGreaterThan(0);
      for (const command of commands) expect(help).toMatch(new RegExp(`^  ${command}(?: |$)`, 'm'));
    }

    // The skill documents every tool exposed by Markroot's agent channel.
    const definitions = createAgentTools({
      snapshot: () => undefined,
      documentPaths: () => [],
      openFile: async () => undefined,
      goToLine: () => undefined,
      selectRange: () => undefined,
      save: async () => undefined,
      exportDocument: async () => ({ ok: false, message: '' }),
      exportBusy: () => false,
      notify: () => undefined,
      search: () => 0,
      checkDisk: async () => undefined,
      checkState: () => undefined,
      comments: {
        createAgentComment: async () => {
          throw new Error('Unexpected comment write');
        },
        replyToAgentThread: async () => {
          throw new Error('Unexpected reply');
        },
        listAgentThreads: async () => locateComments('', []),
      },
      startReview: async () => {
        throw new AgentToolError('no-git', 'No Git repository.');
      },
    });
    const tools = ['state', ...Object.keys(agentHandlers(definitions))];
    const documented = [...skill.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]);
    expect(documented.sort()).toEqual(tools.sort());
  });
});
