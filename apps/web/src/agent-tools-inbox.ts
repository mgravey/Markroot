import { AgentToolError } from './agent-channel.js';
import type { AgentInbox } from './agent-inbox.js';
import type { AgentTool } from './agent-tools.js';

export function createAgentInboxTools(inbox: () => AgentInbox | undefined): AgentTool[] {
  return [
    {
      name: 'inbox',
      title: 'Read requests from the person',
      description: 'Returns pending requests from the person, oldest first.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true,
      requiresAgentChannel: true,
      run: () => inbox()?.list() ?? [],
    },
    {
      name: 'inbox_done',
      title: 'Acknowledge a request from the person',
      requiresAgentChannel: true,
      description: 'Removes a request from the inbox after you have handled it.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'string', description: 'Inbox item UUID.' } },
        required: ['id'],
        additionalProperties: false,
      },
      async run({ id }) {
        if (typeof id !== 'string' || !id.trim())
          throw new AgentToolError('invalid-args', '"id" must be a non-empty string.');
        if (!(await inbox()?.remove(id))) throw new AgentToolError('not-found', 'Inbox request not found.');
        return { removed: true };
      },
    },
  ];
}
