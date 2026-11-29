import type { WorkspacePath } from '@markroot/core';
import { AgentToolError, type AgentArgs } from './agent-channel.js';
import type { AgentTool, AgentToolDependencies } from './agent-tools.js';

export function createAgentReviewTools(
  deps: Pick<AgentToolDependencies, 'snapshot' | 'startReview'>,
  pathSchema: Readonly<Record<string, unknown>>,
  documentPath: (args: AgentArgs) => WorkspacePath,
): AgentTool[] {
  return [
    {
      name: 'review',
      title: 'Show proposed edits for review',
      description:
        'Shows the changes from a local Git branch as tracked changes for the person to accept or reject. Path defaults to the open document.',
      inputSchema: {
        type: 'object',
        properties: {
          branch: { type: 'string', minLength: 1, description: 'Local branch name, such as "agent/edit".' },
          path: pathSchema,
        },
        required: ['branch'],
        additionalProperties: false,
      },
      notice: (args) =>
        typeof args.branch === 'string' ? `An AI agent requested a review of ${args.branch}.` : undefined,
      async run(args) {
        const branch = typeof args.branch === 'string' ? args.branch.trim() : '';
        if (!branch) throw new AgentToolError('invalid-args', '"branch" must name a local Git branch.');
        const path = args.path === undefined ? deps.snapshot()?.path : documentPath(args);
        if (!path)
          throw new AgentToolError('no-document', 'No document is open. Include a path in the review request.');
        return deps.startReview(branch, path);
      },
    },
  ];
}
