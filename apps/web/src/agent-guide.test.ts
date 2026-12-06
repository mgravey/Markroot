import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseBibTeX } from '@markroot/citations';
import { locateComments } from '@markroot/comments';
import { CommentStore } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { BrowserDocumentExporter } from '@markroot/export';
import { BasicDocumentEngine, quartoExportSource } from '@markroot/rendering';
import { MemoryWorkspace } from '@markroot/workspace';
import { AgentChannel, AgentToolError } from './agent-channel.js';
import { agentHandlers, createAgentTools } from './agent-tools.js';

// The guide served at /agent-guide.md is handed to AI agents. Its examples must keep working in Markroot.
const guide = await readFile(new URL('../public/agent-guide.md', import.meta.url), 'utf8');
const llms = await readFile(new URL('../public/llms.txt', import.meta.url), 'utf8');

function section(number: number): string {
  const start = guide.indexOf(`\n## ${number}. `);
  if (start < 0) throw new Error(`Guide section ${number} not found`);
  // Examples contain their own `##` headings, so only numbered headings end a section.
  const end = guide.indexOf(`\n## ${number + 1}. `, start);
  return guide.slice(start, end < 0 ? undefined : end);
}

function fences(text: string, info: string): string[] {
  const blocks: string[] = [];
  for (const match of text.matchAll(/^(`{3,})(\S*)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm))
    if (match[2] === info) blocks.push(match[3]!);
  return blocks;
}

// A valid 1×1 PNG, so Pandoc can embed the example figure.
const PNG_PIXEL = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (char) => char.charCodeAt(0),
);

function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

describe('agent guide', () => {
  it('is linked from llms.txt', () => {
    expect(llms).toContain('agent-guide.md');
    expect(guide.startsWith('# Markroot guide for AI agents')).toBe(true);
  });

  it('renders the complete example as described', async () => {
    const example = section(11);
    const [bibtex] = fences(example, 'bibtex');
    const [paper] = fences(example, 'qmd');
    expect(bibtex && paper).toBeTruthy();
    const citations = parseBibTeX(bibtex!, workspacePath('references.bib'));
    expect(citations.map((citation) => citation.key)).toEqual(['doe2026']);

    const snapshot = new DocumentSession(workspacePath('paper.qmd'), paper!).snapshot();
    const result = await new BasicDocumentEngine().render({
      snapshot,
      workspacePaths: ['paper.qmd', 'references.bib', 'figures/study-area.png'],
      dependencies: [{ path: 'figures/study-area.png', content: new Blob(['png'], { type: 'image/png' }) }],
      citations,
    });
    const text = visibleText(result.html);

    expect(result.html).toContain('class="mr-title"');
    expect(text).toContain('Groundwater recharge under changing snow cover');
    expect(text).toContain('Ada Example');
    expect(text).toContain('Example University');
    expect(text).toContain('Keywords:');
    expect(result.html).toContain('<figure id="fig-area"');
    expect(result.html).toContain('<figure class="table-figure" id="tbl-recharge"');
    expect(text).toContain('Table 1. Annual recharge by station.');
    expect(result.html).toContain('callout-note');
    for (const label of ['Figure 1 shows', 'Table 1 lists', 'Equation 1 in Section 2']) expect(text).toContain(label);
    expect(result.html).toContain('href="#eq-balance"');
    // Every cross-reference and citation resolved; none is left as literal source.
    expect(text).not.toMatch(/@(?:fig|tbl|eq|sec)-|@doe2026|\{#/);
    expect(text).toContain('Doe & Roe, 2026');
    // The #refs placeholder holds the only references list.
    expect(result.html.match(/aria-label="References"/g)).toHaveLength(1);
    result.objectUrls?.forEach((url) => URL.revokeObjectURL(url));
  });

  it('exports the complete example with the same numbers and resolved cross-references', async () => {
    const example = section(11);
    const [bibtex] = fences(example, 'bibtex');
    const [paper] = fences(example, 'qmd');
    const snapshot = new DocumentSession(workspacePath('paper.qmd'), paper!).snapshot();
    // Real Pandoc WASM (Node build); HTML export needs no fetched assets.
    const result = await new BrowserDocumentExporter().export({
      format: 'html',
      source: quartoExportSource(snapshot, ['paper.qmd', 'references.bib', 'figures/study-area.png']),
      filename: 'paper.qmd',
      resources: [
        { path: 'references.bib', content: bibtex! },
        { path: 'figures/study-area.png', content: new Blob([PNG_PIXEL], { type: 'image/png' }) },
      ],
    });
    const html = await result.blob.text();
    const text = visibleText(html);
    expect(result.warnings.filter((warning) => /citation|not found/i.test(warning))).toEqual([]);
    for (const label of ['Figure 1 shows', 'Table 1 lists', 'Equation 1 in Section 2']) expect(text).toContain(label);
    expect(text).toContain('Figure 1. The study basin.');
    expect(text).toContain('Table 1. Annual recharge by station.');
    expect(text).toContain('1 Introduction');
    expect(text).not.toMatch(/\?\)|@(?:fig|tbl|eq|sec)-|\{#/);
    expect(html).toContain('href="#fig-area"');
  }, 30_000);

  it('shows table captions in the placement the guide prescribes', async () => {
    const [table] = fences(section(4), 'markdown').filter((block) => block.includes('{#tbl-recharge}'));
    const snapshot = new DocumentSession(workspacePath('paper.md'), table!).snapshot();
    const result = await new BasicDocumentEngine().render({ snapshot });
    expect(result.html).toContain('id="tbl-recharge"');
    expect(visibleText(result.html)).not.toContain('{#tbl-recharge}');
  });

  it('documents comment sidecars that Markroot loads and locates', async () => {
    const [message, thread] = fences(section(8), 'yaml');
    const threadId = /^id: "([^"]+)"/m.exec(thread!)![1]!;
    const messageId = /^id: "([^"]+)"/m.exec(message!)![1]!;
    const exact = /^ {2}exact: "([^"]*)"/m.exec(thread!)![1]!;
    const prefix = /^ {2}prefix: "([^"]*)"/m.exec(thread!)![1]!;
    const suffix = /^ {2}suffix: "([^"]*)"/m.exec(thread!)![1]!;
    const from = Number(/^ {2}from: (\d+)/m.exec(thread!)![1]);
    const to = Number(/^ {2}to: (\d+)/m.exec(thread!)![1]);
    expect(to - from).toBe(exact.length);
    const source = `${'x'.repeat(from - prefix.length)}${prefix}${exact}${suffix}\n`;

    const root = `.markroot/comments/${threadId}`;
    const workspace = new MemoryWorkspace({
      'paper.qmd': source,
      [`${root}/thread.yaml`]: thread!,
      [`${root}/messages/${messageId}.yaml`]: message!,
    });
    const { threads, broken } = await new CommentStore(workspace).loadWithIssues(workspacePath('paper.qmd'));
    expect(broken).toEqual([]);
    expect(threads).toHaveLength(1);
    expect(threads[0]!.messages.map((item) => item.id)).toEqual([messageId]);
    expect(threads[0]!.messages[0]!.body).toContain('\n');
    expect(locateComments(source, threads).ranges.get(threadId)).toEqual({ from, to });
  });

  it('documents the agent channel protocol that Markroot answers', async () => {
    const channelSection = section(12);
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
    const tools = agentHandlers(definitions);
    const documented = [...channelSection.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]);
    expect(documented).toEqual(['state', ...Object.keys(tools)]);

    const [state, request] = fences(channelSection, 'json');
    const workspace = new MemoryWorkspace({});
    const channel = new AgentChannel({
      workspace,
      tools: () => definitions,
      state: () => ({
        project: 'p',
        visible: true,
        document: {
          path: 'paper.qmd',
          dirty: false,
          version: 'v1',
          externalChange: null,
          rendered: true,
          selection: { from: 0, to: 0, line: 1, column: 1, text: '' },
          comments: { open: 2 },
        },
        diagnostics: { unresolvedCitations: [], warnings: [] },
        review: { id: 1, branch: 'agent/edit', path: 'paper.qmd', pending: 1, accepted: 0, rejected: 0 },
        lastReview: null,
      }),
    });
    await channel.start();
    const published = JSON.parse(await workspace.readFile(workspacePath('.markroot/agent/state.json'))) as {
      document: object;
      tools: string[];
      review: object;
    };
    const example = JSON.parse(state!.replaceAll('…', '')) as typeof published;
    expect(Object.keys(published).sort()).toEqual(Object.keys(example).sort());
    expect(Object.keys(published.document).sort()).toEqual(Object.keys(example.document).sort());
    expect(Object.keys(published.review).sort()).toEqual(Object.keys(example.review).sort());
    expect(published.tools).toEqual(example.tools);
    expect(Object.keys(JSON.parse(request!.replaceAll('…', '')) as object)).toEqual(['session', 'tool', 'args']);

    const codes = new Set<string>();
    const record = async (run: () => unknown) => {
      try {
        await run();
      } catch (error) {
        if (error instanceof AgentToolError) codes.add(error.code);
      }
    };
    await record(() => tools.export!({ format: 'pdf' }));
    await record(() => tools.open!({ path: 'x.md' }));
    await record(() => tools.notify!({}));
    await record(() => tools.check!({ path: 'paper.qmd' }));
    await record(() => tools.inbox_done!({ id: '17e796a2-b2f6-4925-8d9a-75369d0f2b95' }));
    for (const code of [
      ...codes,
      'invalid-json',
      'stale-session',
      'unknown-tool',
      'busy',
      'export-failed',
      'text-not-found',
      'timeout',
      'rate-limited',
      'ambiguous-text',
      'thread-not-found',
      'no-git',
      'branch-not-found',
      'no-changes',
      'unsaved-changes',
      'review-too-large',
      'cancelled',
    ])
      expect(channelSection).toContain(`\`${code}\``);
  });

  it('documents commands exposed by the shipped agent helper', () => {
    const helper = fileURLToPath(new URL('../public/markroot-agent.mjs', import.meta.url));
    const help = execFileSync(process.execPath, [helper, '--help'], { encoding: 'utf8' });
    const channelSection = section(12);
    const commands = [...channelSection.matchAll(/node \.markroot\/agent\/markroot-agent\.mjs (inbox done|\w+)/g)].map(
      (match) => match[1],
    );
    expect(commands).toEqual(['call', 'call', 'connect', 'state', 'tools', 'inbox', 'inbox', 'inbox done', 'mcp']);
    for (const command of commands) expect(help).toMatch(new RegExp(`^  ${command}(?: |$)`, 'm'));
    expect(fences(channelSection, 'toml')[0]).toMatch(/^args = \["[^"]*\/markroot-agent\.mjs",.*"mcp"\]$/m);
    expect(llms).toContain('(markroot-agent.mjs)');
  });
});
