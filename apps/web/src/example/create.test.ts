import { expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { LocalCitationProvider } from '@markroot/citations';
import { CommentStore, locateComments } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { BrowserDocumentExporter, parseExportOptions } from '@markroot/export';
import { BasicDocumentEngine, quartoExportSource } from '@markroot/rendering';
import { createReviewDraft } from '@markroot/review';
import { MemoryWorkspace } from '@markroot/workspace';
import {
  animatedSvgMarkupForBlob,
  collectDocumentResources,
  collectPreviewResources,
  PreviewResourceCache,
} from '../document-resources.js';
import { estimateFiniteSvgDurationMs, isAnimatedSvg, prepareSvgForStaticExport } from '../svg-figure.js';
import { examplePaper, projectSuggestions, suggestionBranch } from './project.js';
import { createExample } from './create.js';
import { exampleArchive } from './archive.js';

it('renders and exports the bundled chart, citations and numbered references', async () => {
  const { workspace } = await createExample();
  const snapshot = new DocumentSession(examplePaper, await workspace.readFile(examplePaper)).snapshot();
  const citations = await new LocalCitationProvider(workspace).index([workspacePath('references.bib')]);
  const dependencies = await collectPreviewResources(workspace, snapshot, new PreviewResourceCache());
  expect(dependencies.map((item) => item.path)).toEqual(['figures/tea-cooling.svg']);
  const chart = animatedSvgMarkupForBlob(dependencies[0]!.content as Blob)!;
  expect(chart).toContain('prefers-reduced-motion: no-preference');
  expect(estimateFiniteSvgDurationMs(chart)).toBeGreaterThan(0);
  const printed = prepareSvgForStaticExport(chart);
  expect(isAnimatedSvg(printed)).toBe(false);
  expect(printed).not.toContain('mask: url(');
  expect(printed.match(/<polyline\b/g)).toHaveLength(3);
  const rendered = await new BasicDocumentEngine().render({ snapshot, citations, dependencies });
  rendered.objectUrls?.forEach((url) => URL.revokeObjectURL(url));
  expect(rendered.unresolvedCitations).toEqual([]);
  expect(rendered.warnings).toEqual([]);
  const html = await new BrowserDocumentExporter().export({
    format: 'html',
    filename: examplePaper,
    source: quartoExportSource(snapshot),
    resources: await collectDocumentResources(workspace, snapshot, 'html', parseExportOptions(snapshot.source)),
  });
  const exported = await html.blob.text();
  const embeddedChart = /data:image\/svg\+xml;base64,([^"]+)/.exec(exported);
  expect(Buffer.from(embeddedChart![1]!, 'base64').toString()).toBe(chart);
  for (const page of [rendered.html, exported]) {
    expect(page).toContain('<img');
    expect(page).toContain('Newton');
    for (const label of ['Figure 1', 'Table 1', 'Equation 2', 'Section 3']) expect(page).toContain(label);
    expect(page).not.toMatch(/@(?:fig-|tbl-|eq-|sec-|newton1701|example2026tea)/);
  }
}, 30_000);

it('opens a clean Git project with an anchored comment and reviewable edits', async () => {
  const { workspace, git } = await createExample();
  const paper = await workspace.readFile(examplePaper);
  expect(await git.currentBranch()).toBe('main');
  expect((await git.status()).filter((file) => file.state !== 'unmodified')).toEqual([]);
  expect(await git.readFileAtRef(examplePaper, 'HEAD')).toBe(paper);
  const proposed = await git.readFileAtRef(examplePaper, suggestionBranch);
  expect(proposed).toContain('cannot separate the two effects');
  expect(createReviewDraft(paper, proposed, 'example').changes).toHaveLength(2);
  expect(projectSuggestions(paper, proposed, paper.replace('Ada Example', 'Test User'))).toBe(
    proposed.replace('Ada Example', 'Test User'),
  );
  expect(() => projectSuggestions(paper, proposed, paper.replace('ready first', 'edited here'))).toThrow(
    'already changed',
  );
  const threads = await new CommentStore(workspace).load(examplePaper);
  expect(threads).toHaveLength(1);
  expect(locateComments(paper, threads).ranges.has(threads[0]!.id)).toBe(true);
  expect(locateComments(proposed, threads).orphans).toEqual([]);
});

it('downloads a portable copy including unsaved edits, saved files and sidecars, isolated from the next example', async () => {
  const { workspace } = await createExample();
  const paper = await workspace.readFile(examplePaper);
  const session = new DocumentSession(examplePaper, paper);
  session.replace('A change to the paper');
  await workspace.writeFile(workspacePath('tips.md'), 'Edited tips');
  const zip = await exampleArchive(workspace, session.snapshot());
  const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  expect(strFromU8(files['paper.qmd']!)).toBe('A change to the paper');
  expect(strFromU8(files['tips.md']!)).toBe('Edited tips');
  expect(isAnimatedSvg(strFromU8(files['figures/tea-cooling.svg']!))).toBe(true);
  expect(files['references.bib']).toBeDefined();
  expect(Object.keys(files).some((path) => path.startsWith('.git/'))).toBe(false);
  expect(await new CommentStore(new MemoryWorkspace(files)).load(examplePaper)).toHaveLength(1);
  expect(await workspace.readFile(examplePaper)).toBe(paper);
  const fresh = await createExample();
  expect(await fresh.workspace.readFile(workspacePath('tips.md'))).not.toBe('Edited tips');
});
