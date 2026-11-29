import { commonmarkLanguage } from '@codemirror/lang-markdown';
import { MarkrootError, workspacePath, type WorkspacePath } from '@markroot/core';
import type { GuardedWorkspace } from '@markroot/workspace';

export const AGENTS_PATH = workspacePath('AGENTS.md');
const CLAUDE_PATH = workspacePath('CLAUDE.md');
const CLAUDE_IMPORT = '@AGENTS.md\n';

interface InstructionsPlan {
  readonly agents?: {
    readonly action: 'create' | 'append' | 'replace';
    readonly version: string | undefined;
    readonly content: string;
    readonly section: string;
  };
  readonly createClaude: boolean;
}

export async function planAgentInstructions(workspace: GuardedWorkspace, guideUrl: string): Promise<InstructionsPlan> {
  const stat = await statIfPresent(workspace, AGENTS_PATH);
  if (stat?.kind === 'directory') throw new Error('AGENTS.md is a directory.');
  const existing = stat ? await workspace.readFile(AGENTS_PATH) : '';
  const ending = existing.includes('\r\n') ? '\r\n' : '\n';
  const section = [
    '## Markroot',
    '',
    'This folder is a Markroot project.',
    `Read the [Markroot guide for AI agents](${guideUrl}) for project and document conventions.`,
    'If `.markroot/agent/state.json` exists and has a recent heartbeat, you can talk to the open Markroot tab through `.markroot/agent/`. See section 12 of the guide.',
    '',
  ].join(ending);
  const { content, replaced } = withMarkrootSection(existing, section, ending);
  return {
    ...(content !== existing
      ? {
          agents: {
            action: stat ? (replaced ? 'replace' : 'append') : 'create',
            version: stat?.version,
            content,
            section,
          },
        }
      : {}),
    createClaude: !(await statIfPresent(workspace, CLAUDE_PATH)),
  };
}

export function confirmAgentInstructions(plan: InstructionsPlan, folder: string): boolean {
  const changes: string[] = [];
  if (plan.agents) {
    const actions = {
      create: 'Create AGENTS.md with',
      append: 'Append to AGENTS.md',
      replace: 'Replace the Markroot section in AGENTS.md with',
    };
    changes.push(`${actions[plan.agents.action]}:\n\n${plan.agents.section}`);
  }
  if (plan.createClaude) changes.push(`Create CLAUDE.md with:\n\n${CLAUDE_IMPORT}`);
  return window.confirm(`Add agent instructions to ${folder}?\n\n${changes.join('\n')}`);
}

export async function writeAgentInstructions(workspace: GuardedWorkspace, plan: InstructionsPlan): Promise<string> {
  let agentsNotice: string | undefined;
  if (plan.agents) {
    if (plan.agents.action === 'create' && (await statIfPresent(workspace, AGENTS_PATH)))
      throw new Error('AGENTS.md appeared after the preview. Try again to review the update.');
    await workspace.writeFileGuarded(AGENTS_PATH, plan.agents.content, plan.agents.version);
    agentsNotice = plan.agents.action === 'create' ? 'Created AGENTS.md' : 'Updated AGENTS.md';
  }
  if (plan.createClaude) {
    try {
      if (!(await statIfPresent(workspace, CLAUDE_PATH))) {
        await workspace.writeFile(CLAUDE_PATH, CLAUDE_IMPORT);
        return agentsNotice ? `${agentsNotice} and created CLAUDE.md.` : 'Created CLAUDE.md.';
      }
    } catch (error) {
      if (!agentsNotice) throw error;
      return `${agentsNotice}. Could not create CLAUDE.md. ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return agentsNotice ? `${agentsNotice}.` : 'Agent instructions are already up to date.';
}

async function statIfPresent(workspace: GuardedWorkspace, path: WorkspacePath) {
  try {
    return await workspace.stat(path);
  } catch (error) {
    if (error instanceof MarkrootError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
}

function withMarkrootSection(source: string, section: string, ending: string) {
  // Top-level Markdown headings exclude examples in code blocks, comments and quotes.
  const tree = commonmarkLanguage.parser.parse(source);
  let start: number | undefined;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (!/^(ATX|Setext)Heading[12]$/.test(node.name)) continue;
    const lineStart = node.from === 0 ? 0 : source.lastIndexOf('\n', node.from - 1) + 1;
    if (start !== undefined)
      return { content: `${source.slice(0, start)}${section}${ending}${source.slice(lineStart)}`, replaced: true };
    if (
      node.name === 'ATXHeading2' &&
      /^##[ \t]+Markroot(?:[ \t]+#+)?$/.test(source.slice(node.from, node.to).trimEnd())
    )
      start = lineStart;
  }
  if (start !== undefined) return { content: `${source.slice(0, start)}${section}`, replaced: true };
  const separator =
    !source || /\r?\n[ \t]*\r?\n$/.test(source) ? '' : source.endsWith('\n') ? ending : ending.repeat(2);
  return { content: `${source}${separator}${section}`, replaced: false };
}
