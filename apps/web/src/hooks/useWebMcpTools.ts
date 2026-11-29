import { useEffect, useRef } from 'react';
import { AgentToolError, agentRateLimit } from '../agent-channel.js';
import type { AgentTool } from '../agent-tools.js';

/**
 * Registers the agent tools with WebMCP (`document.modelContext`), so an agent running in the browser sees the same
 * tools as agents that use the `.markroot/agent/` file channel. Tools are re-registered only when their names change;
 * calls always reach the latest definition.
 */
export function useWebMcpTools(tools: readonly AgentTool[], enabled = true, workspaceScope?: object): void {
  const latest = useRef(tools);
  latest.current = tools;
  const names = tools.map((tool) => tool.name).join('\n');
  const session = useRef<{ scope: object | undefined; limit: ReturnType<typeof agentRateLimit> }>(undefined);
  if (!session.current || session.current.scope !== workspaceScope)
    session.current = { scope: workspaceScope, limit: agentRateLimit() };

  useEffect(() => {
    const context = typeof document === 'undefined' ? undefined : document.modelContext;
    if (!enabled || !context?.registerTool || !names) return;
    const lifecycle = new AbortController();
    for (const tool of latest.current) {
      const { name } = tool;
      void Promise.resolve(
        context.registerTool(
          {
            name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: { readOnlyHint: Boolean(tool.readOnly), untrustedContentHint: true },
            async execute(input) {
              const current = latest.current.find((candidate) => candidate.name === name);
              if (!current) throw new Error(`The ${name} tool is no longer available.`);
              const args = typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {};
              try {
                session.current?.limit(name);
                return (await current.run(args as Record<string, unknown>)) ?? null;
              } catch (error) {
                if (error instanceof AgentToolError) throw new Error(`${error.code}: ${error.message}`);
                throw error;
              }
            },
          },
          { signal: lifecycle.signal },
        ),
      ).catch(() => undefined);
    }
    return () => lifecycle.abort();
  }, [names, enabled]);
}
