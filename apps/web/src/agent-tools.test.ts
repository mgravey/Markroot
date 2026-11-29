import { describe, expect, it, vi } from 'vitest';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { AgentToolError } from './agent-channel.js';
import {
  agentHandlers,
  agentRequestNotice,
  agentStateTool,
  agentTabState,
  createAgentTools,
  type AgentToolDependencies,
} from './agent-tools.js';

const paper = workspacePath('paper.qmd');
const notes = workspacePath('notes/todo.md');

function setup(overrides: Partial<AgentToolDependencies> = {}) {
  const session = new DocumentSession(paper, '# Title\n\nText [@known; @missing].\n');
  const deps: AgentToolDependencies = {
    snapshot: () => session.snapshot(),
    documentPaths: () => [paper, notes, workspacePath('figure.png')],
    openFile: vi.fn(async () => undefined),
    goToLine: vi.fn(),
    save: vi.fn(async () => session.markSaved()),
    exportDocument: vi.fn(async () => ({ ok: true as const, filename: 'paper.pdf', path: workspacePath('paper.pdf') })),
    exportBusy: () => false,
    notify: vi.fn(),
    search: vi.fn(() => 2),
    startReview: vi.fn(async (branch, path) => ({ id: 1, branch, path, pending: 2, accepted: 0, rejected: 0 })),
    ...overrides,
  };
  const definitions = createAgentTools(deps);
  return { session, deps, definitions, tools: agentHandlers(definitions) };
}

async function errorCode(run: () => unknown): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    return error instanceof AgentToolError ? error.code : 'unexpected';
  }
  return undefined;
}

describe('agentTabState', () => {
  it('describes the open document, selection and diagnostics', () => {
    const { session } = setup();
    const state = agentTabState({
      project: 'paper',
      snapshot: session.snapshot(),
      selection: { from: 14, to: 9 },
      visible: false,
      citedKeys: ['known', 'missing'],
      knownKeys: new Set(['known']),
      warnings: ['Local image not found: a.png'],
      review: null,
      lastReview: null,
    });
    expect(state).toEqual({
      project: 'paper',
      visible: false,
      document: { path: 'paper.qmd', dirty: false, selection: { from: 9, to: 14, line: 3, column: 1, text: 'Text ' } },
      diagnostics: { unresolvedCitations: ['missing'], warnings: ['Local image not found: a.png'] },
      review: null,
      lastReview: null,
    });
  });

  it('reports no document when none is open', () => {
    const state = agentTabState({
      project: 'No folder open',
      snapshot: undefined,
      selection: { from: 0, to: 0 },
      visible: true,
      citedKeys: undefined,
      knownKeys: new Set(),
      warnings: [],
      review: null,
      lastReview: null,
    });
    expect(state.document).toBeNull();
    expect(state.diagnostics.unresolvedCitations).toEqual([]);
  });
});

describe('agent tools', () => {
  it('starts branch review for the open document or a validated explicit path', async () => {
    const { tools, deps } = setup();
    await expect(tools.review!({ branch: 'agent/edit' })).resolves.toEqual({
      id: 1,
      branch: 'agent/edit',
      path: paper,
      pending: 2,
      accepted: 0,
      rejected: 0,
    });
    await tools.review!({ branch: 'agent/edit', path: './notes/todo.md' });
    expect(deps.startReview).toHaveBeenLastCalledWith('agent/edit', notes);
    expect(await errorCode(() => tools.review!({}))).toBe('invalid-args');
    expect(await errorCode(() => tools.review!({ branch: 'agent/edit', path: '../secret.md' }))).toBe('invalid-args');
    expect(await errorCode(() => tools.review!({ branch: 'agent/edit', path: 'missing.md' }))).toBe('not-found');
    const { tools: empty } = setup({ snapshot: () => undefined });
    expect(await errorCode(() => empty.review!({ branch: 'agent/edit' }))).toBe('no-document');
  });

  it('opens a document and moves to a line', async () => {
    const { tools, deps } = setup();
    expect(await tools.open!({ path: './notes/todo.md', line: 4 })).toEqual({ path: 'notes/todo.md', line: 4 });
    expect(deps.openFile).toHaveBeenCalledWith('notes/todo.md');
    expect(deps.goToLine).toHaveBeenCalledWith(4);
    expect(await tools.open!({ path: 'paper.qmd' })).toEqual({ path: 'paper.qmd' });
    expect(deps.openFile).toHaveBeenCalledTimes(1);
  });

  it('refuses unsafe, missing or non-document paths and bad lines', async () => {
    const { tools } = setup();
    expect(await errorCode(() => tools.open!({}))).toBe('invalid-args');
    expect(await errorCode(() => tools.open!({ path: '../secret.md' }))).toBe('invalid-args');
    expect(await errorCode(() => tools.open!({ path: 'figure.png' }))).toBe('invalid-args');
    expect(await errorCode(() => tools.open!({ path: 'gone.md' }))).toBe('not-found');
    expect(await errorCode(() => tools.open!({ path: 'paper.qmd', line: 0 }))).toBe('invalid-args');
  });

  it('does not switch away from unsaved edits', async () => {
    const { tools, session, deps } = setup();
    session.replace('# Changed\n', 'source');
    expect(await errorCode(() => tools.open!({ path: 'notes/todo.md' }))).toBe('unsaved-changes');
    expect(deps.openFile).not.toHaveBeenCalled();
  });

  it('saves only when there are unsaved edits and reports failures', async () => {
    const { tools, session, deps } = setup();
    expect(await tools.save!({})).toEqual({ path: 'paper.qmd', saved: false });
    session.replace('# Changed\n', 'source');
    expect(await tools.save!({})).toEqual({ path: 'paper.qmd', saved: true });
    expect(deps.save).toHaveBeenCalledTimes(1);

    const failing = setup({ save: vi.fn(async () => undefined) });
    failing.session.replace('# Changed\n', 'source');
    expect(await errorCode(() => failing.tools.save!({}))).toBe('not-saved');
    expect(await errorCode(() => setup({ snapshot: () => undefined }).tools.save!({}))).toBe('no-document');
  });

  it('exports the open document into the folder', async () => {
    const { tools, deps } = setup();
    expect(await tools.export!({ format: 'pdf', path: 'paper.qmd' })).toEqual({
      source: 'paper.qmd',
      format: 'pdf',
      output: 'paper.pdf',
      includesUnsavedEdits: false,
    });
    expect(deps.exportDocument).toHaveBeenCalledWith('pdf');
  });

  it('refuses exports it cannot run', async () => {
    const { tools } = setup();
    expect(await errorCode(() => tools.export!({ format: 'epub' }))).toBe('invalid-args');
    expect(await errorCode(() => tools.export!({ format: 'pdf', path: 'notes/todo.md' }))).toBe('not-open');
    expect(await errorCode(() => setup({ snapshot: () => undefined }).tools.export!({ format: 'pdf' }))).toBe(
      'no-document',
    );
    expect(await errorCode(() => setup({ exportBusy: () => true }).tools.export!({ format: 'pdf' }))).toBe('busy');
    const failed = setup({ exportDocument: async () => ({ ok: false, message: 'Typst failed' }) });
    expect(await errorCode(() => failed.tools.export!({ format: 'pdf' }))).toBe('export-failed');
    const cancelled = setup({ exportDocument: async () => ({ ok: false, message: 'Cancelled', cancelled: true }) });
    expect(await errorCode(() => cancelled.tools.export!({ format: 'html' }))).toBe('cancelled');
  });

  it('shows short notices', async () => {
    const { tools, deps } = setup();
    expect(await tools.notify!({ message: '  Draft ready  ' })).toEqual({ shown: true });
    expect(deps.notify).toHaveBeenCalledWith('Draft ready');
    expect(await errorCode(() => tools.notify!({ message: '' }))).toBe('invalid-args');
    expect(await errorCode(() => tools.notify!({ message: 'x'.repeat(501) }))).toBe('invalid-args');
  });
});

describe('agentRequestNotice', () => {
  it('describes requests that change what the person sees', () => {
    const { definitions } = setup();
    expect(agentRequestNotice(definitions, 'open', { path: 'a.md' })).toBe('An AI agent opened a.md.');
    expect(agentRequestNotice(definitions, 'save', {})).toContain('save');
    expect(agentRequestNotice(definitions, 'export', { format: 'pdf' })).toBe('An AI agent asked for a PDF export.');
    expect(agentRequestNotice(definitions, 'notify', { message: 'x' })).toBeUndefined();
    expect(agentRequestNotice(definitions, 'unknown', {})).toBeUndefined();
  });
});

describe('agent tool definitions', () => {
  it('describe every tool with a unique name and an object schema', () => {
    const tools = [...setup().definitions, agentStateTool(() => ({}) as never)];
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.title).not.toBe('');
      expect(tool.description).not.toBe('');
      expect(tool.inputSchema.type).toBe('object');
    }
  });

  it('searches the open document', async () => {
    const { tools, deps } = setup();
    expect(await tools.search!({ query: 'Text' })).toEqual({ matchCount: 2 });
    expect(deps.search).toHaveBeenCalledWith('Text');
    expect(await errorCode(() => tools.search!({ query: ' ' }))).toBe('invalid-args');
    expect(await errorCode(() => setup({ snapshot: () => undefined }).tools.search!({ query: 'x' }))).toBe(
      'no-document',
    );
  });

  it('returns the tab state from the state tool', async () => {
    const state = { project: 'p' } as never;
    const tool = agentStateTool(() => state);
    expect(tool.readOnly).toBe(true);
    expect(await tool.run({})).toBe(state);
  });
});
