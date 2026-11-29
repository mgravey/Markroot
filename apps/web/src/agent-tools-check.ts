import { workspacePath } from '@markroot/core';
import { AgentToolError } from './agent-channel.js';
import type { AgentTool, AgentToolDependencies } from './agent-tools.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const RETRY_MS = 100;

export function createAgentCheckTools(deps: AgentToolDependencies): AgentTool[] {
  return [
    {
      name: 'check',
      title: 'Check the open document',
      description: 'Checks the disk version of the open document and waits for current preview diagnostics.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder-relative path of the open document.' },
          timeoutMs: { type: 'integer', minimum: 1, maximum: MAX_TIMEOUT_MS, default: DEFAULT_TIMEOUT_MS },
        },
        additionalProperties: false,
      },
      readOnly: true,
      async run(args) {
        const requested = checkPath(args.path);
        const path = deps.checkState()?.state.document?.path;
        if (requested !== undefined && requested !== path)
          throw new AgentToolError('not-open', `${requested} is not the open document.`);
        if (!path) throw new AgentToolError('no-document', 'No document is open.');
        const timeoutMs = args.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : args.timeoutMs;
        if (
          typeof timeoutMs !== 'number' ||
          !Number.isInteger(timeoutMs) ||
          timeoutMs < 1 ||
          timeoutMs > MAX_TIMEOUT_MS
        )
          throw new AgentToolError('invalid-args', `"timeoutMs" must be a whole number from 1 to ${MAX_TIMEOUT_MS}.`);

        let timer: ReturnType<typeof setTimeout> | undefined;
        let done = false;
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new AgentToolError('timeout', `${path} did not settle within ${timeoutMs} ms.`)),
            timeoutMs,
          );
        });
        const settle = async () => {
          while (!done) {
            const diskVersion = await deps.checkDisk();
            if (done) return;
            const current = deps.checkState();
            const document = current?.state.document;
            if (!current || document?.path !== path)
              throw new AgentToolError('not-open', `${path} is no longer the open document.`);
            const conflict = document.externalChange === 'conflict';
            if (
              diskVersion &&
              document.rendered &&
              diskVersion === (conflict ? current.conflictVersion : document.version)
            )
              return {
                path,
                version: document.version,
                dirty: document.dirty,
                conflict,
                diagnostics: current.state.diagnostics,
              };
            await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          }
        };
        try {
          return await Promise.race([settle(), timeout]);
        } finally {
          done = true;
          clearTimeout(timer);
        }
      },
    },
  ];
}

function checkPath(path: unknown): string | undefined {
  if (path === undefined) return undefined;
  if (typeof path === 'string' && path.trim()) {
    try {
      return workspacePath(path);
    } catch {
      // Invalid workspace paths get the same error as missing or blank values.
    }
  }
  throw new AgentToolError('invalid-args', '"path" must be a folder-relative path.');
}
