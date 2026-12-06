import MarkdownIt from 'markdown-it';
import katex from 'katex';
import { authorContact, parseFrontmatter, printedAbstract, readTitleBlock } from '@markroot/metadata';
import { decodeLatex } from '@markroot/citations';
import { chunkCacheKey, prepareQuartoDocument, staticChunk, type QuartoDocument } from './quarto.js';
import { stripCommentMarkup } from '@markroot/comments';
import { throwIfAborted, type OperationContext } from '@markroot/core';
import { mapDocumentBlocks, splitLines, type DocumentBlockKind, type DocumentSnapshot } from '@markroot/document';

import { maskMarkdownHtmlComments } from './markdown-comments.js';
import { citationTextLabel } from './citation-label.js';
export { maskMarkdownHtmlComments } from './markdown-comments.js';
export {
  documentStatistics,
  DocumentStatisticsCalculator,
  countWords,
  type DocumentStatistics,
  type StatisticsOptions,
  type TextStatistics,
  type SectionStatistics,
} from './statistics.js';

export {
  IMAGE_REFERENCE,
  documentResourceReferences,
  quartoExportSource,
  type DocumentResourceReference,
} from './quarto.js';

export interface RenderDependency {
  readonly path: string;
  readonly content: string | Blob;
  /** Borrowed URL; the caller owns its lifetime. */ readonly objectUrl?: string;
}
export type RenderCitationName = { readonly family: string; readonly given?: string } | { readonly literal: string };
export interface RenderCitation {
  readonly key: string;
  readonly title?: string;
  readonly author?: string;
  readonly authors?: readonly RenderCitationName[];
  readonly year?: string;
  readonly doi?: string;
}
export interface RenderCitationStatus {
  readonly state: 'pending' | 'error';
  readonly message?: string;
}
/** `allowRemoteResources` must be `true` for remote http(s) images to keep their `src`; otherwise they become placeholders. */
export interface RenderRequest {
  readonly snapshot: DocumentSnapshot;
  readonly workspacePaths?: readonly string[];
  readonly dependencies?: readonly RenderDependency[];
  readonly citations?: readonly RenderCitation[];
  readonly citationStatuses?: ReadonlyMap<string, RenderCitationStatus>;
  readonly allowRemoteResources?: boolean;
}
export interface DocumentOutlineItem {
  readonly id: string;
  readonly blockId: string;
  readonly from: number;
  readonly kind: 'section' | 'figure' | 'table';
  readonly label: string;
  readonly level?: number;
  readonly number?: string;
}
export interface RenderArtifact {
  readonly revision: number;
  readonly html: string;
  readonly warnings: readonly string[];
  readonly unresolvedCitations: readonly string[];
  readonly anchors: readonly { id: string; from: number; to: number }[];
  readonly engine: string;
  readonly objectUrls?: readonly string[];
  readonly outline?: readonly DocumentOutlineItem[];
}

export interface DocumentEngine {
  readonly id: string;
  render(request: RenderRequest, context?: OperationContext): Promise<RenderArtifact>;
}

const markdown = new MarkdownIt({ html: false, linkify: true, typographer: true, breaks: false });
markdown.renderer.rules.code_inline = (tokens, index) => {
  const content = tokens[index]!.content;
  const expression = /^(?:r|\{r\})\s+([\s\S]*)$/.exec(content);
  return expression
    ? `<code class="inline-expression" title="Inline R expression — not executed">${escapeHtml(expression[1]!)}</code>`
    : `<code>${escapeHtml(content)}</code>`;
};
const REFERENCES_PLACEHOLDER = '<div data-markroot-references-placeholder="true"></div>';
const RENDER_CACHE_LIMIT = 4000;

type OutlineDraft = Omit<DocumentOutlineItem, 'blockId'>;
interface Counters {
  readonly figure: number;
  readonly table: number;
  readonly equation: number;
  readonly sections: readonly number[];
}
/** A block rendered at source offset 0, plus every side effect needed to replay it against the document state. */
interface BlockRender {
  readonly html: string;
  readonly outline: readonly OutlineDraft[];
  readonly citations: readonly string[];
  readonly ids: readonly (readonly [base: string, id: string])[];
  readonly labels: readonly (readonly [id: string, label: string])[];
  readonly after: Counters;
}

interface ScholarlyState {
  figure: number;
  table: number;
  equation: number;
  sections: number[];
  readonly numberSections: boolean;
  readonly usedIds: Set<string>;
  citations: string[];
  outline: OutlineDraft[];
  ids: [string, string][];
  labels: [string, string][];
}

interface RenderContext {
  readonly citations: ReadonlyMap<string, RenderCitation>;
  readonly citationStatuses: ReadonlyMap<string, RenderCitationStatus>;
  readonly state: ScholarlyState;
  readonly quarto: QuartoDocument;
  readonly nested?: boolean;
  readonly figureBody?: boolean;
}

const citationGenerations = new WeakMap<readonly RenderCitation[], number>();
const citationStatusGenerations = new WeakMap<ReadonlyMap<string, RenderCitationStatus>, number>();
const EMPTY_CITATION_STATUSES: ReadonlyMap<string, RenderCitationStatus> = new Map();
let nextCitationGeneration = 1;
let nextCitationStatusGeneration = 1;

export class BasicDocumentEngine implements DocumentEngine {
  readonly id = 'markroot-basic';
  private readonly cache = new Map<string, BlockRender>();

  async render(request: RenderRequest, context?: OperationContext): Promise<RenderArtifact> {
    throwIfAborted(context);
    const renderSource = maskMarkdownHtmlComments(stripCommentMarkup(request.snapshot.source));
    const blocks = request.snapshot.blocks;
    const citationList = request.citations ?? [];
    const citationMap = new Map(citationList.map((citation) => [citation.key, citation]));
    if (!citationGenerations.has(citationList)) citationGenerations.set(citationList, nextCitationGeneration++);
    const citationGeneration = citationGenerations.get(citationList)!;
    const citationStatuses = request.citationStatuses ?? EMPTY_CITATION_STATUSES;
    let citationStatusGeneration = 0;
    if (citationStatuses.size > 0) {
      if (!citationStatusGenerations.has(citationStatuses))
        citationStatusGenerations.set(citationStatuses, nextCitationStatusGeneration++);
      citationStatusGeneration = citationStatusGenerations.get(citationStatuses)!;
    }
    const quarto = prepareQuartoDocument(request.snapshot, request.workspacePaths ?? []);
    const state: ScholarlyState = {
      figure: 0,
      table: 0,
      equation: 0,
      sections: [0, 0, 0, 0, 0, 0],
      numberSections: quarto.numberSections,
      usedIds: new Set(),
      citations: [],
      outline: [],
      ids: [],
      labels: [],
    };
    const citations = new Set<string>();
    const outline: DocumentOutlineItem[] = [];
    const labels = new Map<string, string>();
    const sections: string[] = [];
    let lastYield = Date.now();
    for (const block of blocks) {
      if (block.kind === 'frontmatter') {
        const titleBlock = renderTitleBlock(block.text, { citations: citationMap, citationStatuses, state, quarto });
        titleBlock.citations.forEach((key) => citations.add(key));
        if (titleBlock.html)
          sections.push(
            `<section class="mr-block mr-frontmatter" data-block-id="${block.id}" data-source-from="${block.from}" data-source-to="${block.to}">${shiftSourceOffsets(titleBlock.html, block.from)}</section>`,
          );
        continue;
      }
      if (Date.now() - lastYield > 12) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        lastYield = Date.now();
      }
      throwIfAborted(context);
      const blockSource = stripCommentMarkup(block.text);
      const renderable = block.kind === 'code' ? blockSource : maskMarkdownHtmlComments(blockSource);
      const rendered = this.renderCached(
        block.kind,
        renderable,
        citationGeneration,
        citationStatusGeneration,
        citationMap,
        citationStatuses,
        state,
        quarto,
      );
      rendered.citations.forEach((key) => citations.add(key));
      rendered.outline.forEach((item) => outline.push({ ...item, blockId: block.id, from: item.from + block.from }));
      rendered.labels.forEach(([id, label]) => {
        if (!labels.has(id)) labels.set(id, label);
      });
      // Fallback IDs historically counted all preceding outline entries (including figures/tables).
      const headingHtml = rendered.html.replace(
        /data-markroot-legacy-heading=""/g,
        `data-markroot-legacy-heading="mr-section-${outline.length - rendered.outline.length + 1}"`,
      );
      sections.push(
        `<section class="mr-block mr-${block.kind}${rendered.html ? '' : ' mr-hidden'}" data-block-id="${block.id}" data-source-from="${block.from}" data-source-to="${block.to}">${shiftSourceOffsets(headingHtml, block.from)}</section>`,
      );
    }
    const bodyHtml = sections.join('\n');
    const explicitReferences = bodyHtml.includes(REFERENCES_PLACEHOLDER);
    // Like Pandoc, a document that ends with a References/Bibliography section gets the list under that heading.
    const references = renderReferences(
      citations,
      citationMap,
      explicitReferences || endsWithReferencesSection(outline),
    );
    let placed = false;
    const placedHtml = explicitReferences
      ? bodyHtml.replaceAll(REFERENCES_PLACEHOLDER, () => (placed ? '' : ((placed = true), references)))
      : bodyHtml + references;
    const html = resolveCrossReferences(resolveLegacyHeadingAliases(placedHtml, state.usedIds, labels), labels);
    const resources = createResourceUrls(request.dependencies ?? []);
    return {
      revision: request.snapshot.revision,
      html: replaceResourceUrls(html, resources.urls, request.allowRemoteResources === true),
      warnings: [
        ...(request.snapshot.path.endsWith('.qmd') ? findExecutableWarnings(renderSource) : []),
        ...findMissingImageWarnings(renderSource, request.dependencies ?? []),
      ],
      unresolvedCitations: [...citations].filter((key) => !citationMap.has(key)),
      anchors: blocks.map(({ id, from, to }) => ({ id, from, to })),
      engine: this.id,
      objectUrls: resources.objectUrls,
      outline,
    };
  }

  /** Renders one block, reusing a cached result when its text and the numbering state it observes are unchanged. */
  private renderCached(
    kind: DocumentBlockKind,
    source: string,
    citationGeneration: number,
    citationStatusGeneration: number,
    citations: ReadonlyMap<string, RenderCitation>,
    citationStatuses: ReadonlyMap<string, RenderCitationStatus>,
    state: ScholarlyState,
    quarto: QuartoDocument,
  ): BlockRender {
    const key = `${kind}\u0000${state.numberSections ? 1 : 0}:${state.figure}:${state.table}:${state.equation}:${state.sections.join('.')}:${citationGeneration}:${citationStatusGeneration}\u0000${kind === 'code' || kind === 'div' ? chunkCacheKey(source, quarto) : ''}\u0000${source}`;
    let entry = this.cache.get(key);
    if (entry && identifiersStillResolve(entry.ids, state.usedIds)) {
      this.cache.delete(key);
      entry.ids.forEach(([, id]) => state.usedIds.add(id));
    } else {
      Object.assign(state, { citations: [], outline: [], ids: [], labels: [] });
      const html = renderBlock(kind, source, 0, { citations, citationStatuses, state, quarto });
      entry = {
        html,
        outline: state.outline,
        citations: state.citations,
        ids: state.ids,
        labels: state.labels,
        after: { figure: state.figure, table: state.table, equation: state.equation, sections: [...state.sections] },
      };
    }
    this.cache.set(key, entry);
    if (this.cache.size > RENDER_CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
    Object.assign(state, {
      figure: entry.after.figure,
      table: entry.after.table,
      equation: entry.after.equation,
      sections: [...entry.after.sections],
    });
    return entry;
  }
}

function identifiersStillResolve(ids: BlockRender['ids'], used: ReadonlySet<string>): boolean {
  const trial = new Set<string>();
  return ids.every(([base, id]) => {
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate) || trial.has(candidate)) candidate = `${base}-${suffix++}`;
    trial.add(candidate);
    return candidate === id;
  });
}

function shiftSourceOffsets(html: string, from: number): string {
  return from
    ? html.replace(
        / (data-(?:source-offset|source-end|caption-from|caption-to))="(\d+)"/g,
        (_whole, attribute: string, offset: string) => ` ${attribute}="${Number(offset) + from}"`,
      )
    : html;
}

/** Real ID spans work with Preview's querySelector and preserve block/source navigation. */
function resolveLegacyHeadingAliases(
  html: string,
  primaryIds: ReadonlySet<string>,
  labels: Map<string, string>,
): string {
  // Bibliography and other generated ids must be reserved as well as numbered block ids.
  const used = new Set([...primaryIds, ...[...html.matchAll(/ id="([^"]*)"/g)].map((match) => match[1]!)]);
  return html.replace(
    /<span data-markroot-legacy-heading="([^"]*)" data-primary-id="([^"]*)" data-source-offset="(\d+)"><\/span>/g,
    (_whole, base: string, primary: string, offset: string) => {
      const legacy = decodeURIComponent(base);
      const id = decodeURIComponent(primary);
      if (legacy === id) return '';
      let alias = legacy;
      let suffix = 2;
      while (used.has(alias)) alias = `${legacy}-${suffix++}`;
      used.add(alias);
      const label = labels.get(id);
      if (label) labels.set(alias, label);
      return `<span id="${escapeAttribute(alias)}" data-source-offset="${offset}" aria-hidden="true"></span>`;
    },
  );
}

/** Cross-references are resolved after all blocks render, from the numbers the renderer actually assigned. */
function resolveCrossReferences(html: string, labels: ReadonlyMap<string, string>): string {
  return html.replace(
    /<a class="crossref" data-xref="([^"]*)" data-source-offset="(\d+)"(?: data-source-end="(\d+)")?><\/a>/g,
    (_whole, encoded: string, offset: string, end?: string) => {
      const key = decodeURIComponent(encoded);
      const label = labels.get(key);
      const endAttr = end ? ` data-source-end="${end}"` : '';
      return label
        ? `<a class="crossref" href="#${escapeAttribute(key)}" data-source-offset="${offset}"${endAttr}>${escapeHtml(label)}</a>`
        : escapeHtml(`@${key}`);
    },
  );
}

const CODE_OR_LINK = String.raw`(?<!\x60)(?<ticks>\x60+)(?!\x60)[\s\S]*?(?<!\x60)\k<ticks>(?!\x60)|<[A-Za-z][A-Za-z0-9+.\-]{1,31}:[^\s<>]*>|\]\((?:<[^>\n]*>|[^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)|^ {0,3}\[[^\]\n]+\]:[ \t]*\S+|\b(?:https?|ftp):\/\/[^\s<>]+`;
const CITATION_KEY = String.raw`[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#%&+?~\/\-]*[\p{L}\p{N}_])?`;
const IMAGE = String.raw`!\[(?<alt>(?:[^\[\]]|\[[^\]]*\])*)\]\((?<src><[^>]+>|[^\s)>]+)(?:\s+["'](?<title>[^"']*)["'])?\)\s*(?:\{(?<attrs>[^}]*)\})?`;
const DISPLAY_MATH = String.raw`\$\$(?<display>[\s\S]+?)\$\$(?:\s*\{#(?<eqid>[\p{L}\p{N}_:.\-]+)\})?`;
/** Pandoc tex_math_dollars: no space after the opening or before the closing `$`, and no digit right after it. */
const INLINE_MATH = String.raw`(?<![\\$])\$(?![\s$])(?<math>[^$\n]*?[^\s\\$])\$(?!\d)`;
/** A bracketed citation needs a word-initial `@key`; `[..](url)` and `[..][ref]` are links, not citations. */
const BRACKET_CITATION = String.raw`\[(?<cites>[^\[\]]*?(?<![\p{L}\p{N}_])@${CITATION_KEY}[^\[\]]*)\](?![(\[])`;
const TEXT_CITATION = String.raw`(?<![\p{L}\p{N}_\\@])@(?<key>${CITATION_KEY})`;
/** Code spans, autolinks and link destinations come first so they are copied verbatim instead of being scanned. */
const SCHOLARLY_PATTERN = new RegExp(
  `${CODE_OR_LINK}|${IMAGE}|${DISPLAY_MATH}|${INLINE_MATH}|${BRACKET_CITATION}|${TEXT_CITATION}`,
  'gmu',
);
const TABLE_DISPLAY_MATH = String.raw`(?<![\\$])\$\$(?<display>[^$\n]*[^\s$\n][^$\n]*)\$\$`;
const TABLE_INLINE_PATTERN = new RegExp(
  `${CODE_OR_LINK}|${TABLE_DISPLAY_MATH}|${INLINE_MATH}|${BRACKET_CITATION}|${TEXT_CITATION}`,
  'gmu',
);
const CAPTION_PATTERN = new RegExp(`${CODE_OR_LINK}|${INLINE_MATH}|${BRACKET_CITATION}|${TEXT_CITATION}`, 'gmu');
const CITATION_KEYS = new RegExp(String.raw`(?<![\p{L}\p{N}_])@(${CITATION_KEY})`, 'gu');
const CROSSREF_PREFIX = /^(?:fig|tbl|eq|sec)-/;

interface Token {
  readonly html: string;
  readonly raw: string;
}

/**
 * Substitutes placeholder tokens in text content only. Inside tags (attribute values)
 * and code elements a token is restored as its escaped source text.
 */
function restoreTokens(html: string, tokens: readonly Token[]): string {
  const raw = (value: string) =>
    value.replace(/\ue000(\d+)\ue001/g, (marker, index: string) =>
      tokens[Number(index)] ? escapeHtml(tokens[Number(index)]!.raw) : marker,
    );
  return html.replace(
    /<(code|pre)\b[^>]*>[\s\S]*?<\/\1>|<[^>]*>|\ue000(\d+)\ue001/g,
    (whole, _tag: string | undefined, index: string | undefined) =>
      index !== undefined ? (tokens[Number(index)]?.html ?? whole) : raw(whole),
  );
}

function renderBlock(kind: string, source: string, from: number, context: RenderContext): string {
  if (kind === 'code') return renderChunk(source, from, context);
  if (kind === 'heading' && !context.nested) return renderHeading(source, from, context);
  if (kind === 'table') return renderTableBlock(source, from, context);
  if (kind === 'div') return renderDiv(source, from, context);
  return renderScholarlyMarkdown(source, from, context);
}

function renderChunk(source: string, from: number, context: RenderContext): string {
  const chunk = staticChunk(source, context.quarto);
  if (!chunk) return markdown.render(source);
  const { options, label } = chunk;
  if (options.include === false) return '';
  const sourceHtml =
    options.echo === false
      ? ''
      : options.echo === 'fenced'
        ? `<pre><code>${escapeHtml(source.trimEnd())}</code></pre>`
        : `<pre><code class="language-${escapeAttribute(chunk.language)}">${escapeHtml(chunk.code)}</code></pre>`;
  if (options.eval === false || options.output === false || options.results === 'hide') return sourceHtml;
  if (label?.startsWith('fig-')) {
    const { state } = context;
    state.figure += 1;
    const id = uniqueIdentifier(label, state);
    state.labels.push([id, `Figure ${state.figure}`]);
    const captionIndex = chunk.caption ? source.indexOf(chunk.caption) : -1;
    const captionBase = captionIndex >= 0 ? from + captionIndex : from;
    const captionRangeAttr =
      chunk.caption && captionIndex >= 0
        ? ` data-caption-from="${captionBase}" data-caption-to="${captionBase + chunk.caption.length}"`
        : '';
    const caption = chunk.caption
      ? captionIndex >= 0
        ? renderCaptionInline(chunk.caption, captionBase, context)
        : renderCaptionInline(chunk.caption, from, context)
            .replace(/ data-source-offset="\d+"/g, ` data-source-offset="${from}"`)
            .replace(/ data-source-end="\d+"/g, '')
      : chunk.computedCaption
        ? '<span class="computed-caption">Caption computed by code (not executed)</span>'
        : '';
    state.outline.push({
      id,
      from,
      kind: 'figure',
      label: stripInlineMarkup(chunk.caption ?? '') || `Figure ${state.figure}`,
      number: String(state.figure),
    });
    const width =
      typeof options['out-width'] === 'string' && /^\d+(?:\.\d+)?%$/.test(options['out-width'])
        ? ` data-figure-width="${options['out-width']}"`
        : '';
    const image = chunk.image
      ? `<img src="${escapeHtml(chunk.image.reference)}" alt="${escapeHtml(stripInlineMarkup(chunk.caption ?? label))}" data-source-offset="${from}"${width}>`
      : '<div class="chunk-figure-placeholder">Figure produced by code (not executed)</div>';
    return `${sourceHtml}<figure id="${escapeAttribute(id)}" data-source-offset="${from}">${image}<figcaption${captionRangeAttr}><span class="figure-label">Figure ${state.figure}.</span>${caption ? ` ${caption}` : ''}</figcaption></figure>`;
  }
  // Labels signal intentional output, except conventional setup/configuration chunks.
  const outputIntent =
    options.results === 'asis' ||
    (label && !/^(?:setup|settings|config|options|packages|libraries|helpers|init)(?:[-_]|$)/i.test(label)) ||
    options.output === true;
  return sourceHtml || !outputIntent
    ? sourceHtml
    : `<p class="chunk-output-placeholder">Output of chunk${label ? ` ‘${escapeHtml(label)}’` : ''} is not available — code is not executed</p>`;
}

function renderCaptionReference(key: string, offset: number, end: number, context: RenderContext): string | undefined {
  const rendered = renderTextCitation(key, offset, end, context, context.state.citations, false);
  if (rendered) return rendered;
  return CROSSREF_PREFIX.test(key)
    ? `<a class="crossref" data-xref="${encodeURIComponent(key)}" data-source-offset="${offset}" data-source-end="${end}"></a>`
    : undefined;
}

/** Renders a fenced div's body as nested blocks so code, tables and inner divs keep their own rules. */
function renderDiv(source: string, from: number, context: RenderContext): string {
  if (isReferencesPlaceholder(source)) return REFERENCES_PLACEHOLDER;
  const lines = splitLines(source);
  const opening = lines[0] ?? '';
  const closed = lines.length > 1 && /^[ \t]*:{3,}[ \t]*\r?\n?$/.test(lines.at(-1)!);
  const body = lines.slice(1, closed ? -1 : undefined).join('');
  const header = /^[ \t]*:{3,}[ \t]*(?:\{([^}]*)\}|([^\s{}:]+))?/.exec(opening);
  const attributes = parsePandocAttributes(header?.[1] ?? (header?.[2] ? `.${header[2]}` : undefined));
  const blocks = mapDocumentBlocks(body, { frontmatter: false });
  if (attributes.id?.startsWith('fig-')) {
    const { state } = context;
    const number = ++state.figure;
    const id = uniqueIdentifier(attributes.id, state);
    state.labels.push([id, `Figure ${number}`]);
    const last = blocks.at(-1);
    const captionBlock = last?.kind === 'paragraph' && !/!\[/.test(last.text) && blocks.length > 1 ? last : undefined;
    const captionSource = attributes.values.get('fig-cap') ?? captionBlock?.text.trim() ?? '';
    state.outline.push({
      id,
      from,
      kind: 'figure',
      label: stripInlineMarkup(captionSource) || `Figure ${number}`,
      number: String(number),
    });
    const content = blocks
      .filter((block) => block !== captionBlock)
      .map((block) =>
        renderBlock(block.kind, block.text, from + opening.length + block.from, {
          ...context,
          nested: true,
          figureBody: true,
        }),
      )
      .join('');
    const attrCaption = attributes.values.get('fig-cap');
    const captionFrom =
      attrCaption !== undefined
        ? from + Math.max(0, opening.indexOf(attrCaption))
        : from + opening.length + (captionBlock?.from ?? 0);
    const captionTo = captionFrom + captionSource.length;
    const captionRangeAttr =
      captionSource.length > 0 ? ` data-caption-from="${captionFrom}" data-caption-to="${captionTo}"` : '';
    const caption = renderCaptionInline(captionSource, captionFrom, context);
    return `<figure id="${escapeAttribute(id)}" data-source-offset="${from}">${content}<figcaption${captionRangeAttr}><span class="figure-label">Figure ${number}.</span>${caption ? ` ${caption}` : ''}</figcaption></figure>`;
  }
  const content = blocks
    .map((block) =>
      renderBlock(block.kind, block.text, from + opening.length + block.from, { ...context, nested: true }),
    )
    .join('');
  const columns = attributes.values.get('layout-ncol');
  if (columns && /^[2-4]$/.test(columns)) return `<div class="figure-layout layout-cols-${columns}">${content}</div>`;
  const callout = attributes.classes.find((name) => name.startsWith('callout-'));
  if (callout) return `<aside class="callout ${escapeAttribute(callout)}">${content}</aside>`;
  const id = attributes.id ? ` id="${escapeAttribute(uniqueIdentifier(attributes.id, context.state))}"` : '';
  const classes = attributes.classes.length ? ` class="${escapeAttribute(attributes.classes.join(' '))}"` : '';
  return `<div${id}${classes}>${content}</div>`;
}

function renderScholarlyMarkdown(source: string, blockFrom: number, context: RenderContext): string {
  const { state } = context;
  const tokens: Token[] = [];
  const token = (html: string, raw: string): string => `\ue000${tokens.push({ html, raw }) - 1}\ue001`;
  let prepared = '';
  let cursor = 0;
  for (const match of source.matchAll(SCHOLARLY_PATTERN)) {
    prepared += source.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const groups = match.groups!;
    const offset = blockFrom + match.index;
    const end = offset + match[0].length;
    if (groups.alt !== undefined) {
      if (context.figureBody && !parsePandocAttributes(groups.attrs).id) {
        const attrs = parsePandocAttributes(groups.attrs);
        const title = groups.title ? ` title="${escapeHtml(groups.title)}"` : '';
        const width = safeCssLength(attrs.values.get('width'))
          ? ` data-figure-width="${escapeHtml(attrs.values.get('width')!)}"`
          : '';
        prepared += token(
          `<img src="${escapeHtml(unwrapReference(groups.src!))}" alt="${escapeHtml(attrs.values.get('fig-alt') ?? stripInlineMarkup(groups.alt))}" data-source-offset="${offset}" data-source-end="${end}"${width}${title}>`,
          match[0],
        );
        continue;
      }
      if (!groups.alt && !groups.attrs) {
        prepared += match[0];
        continue;
      }
      state.figure += 1;
      const attributes = parsePandocAttributes(groups.attrs);
      const figureId = uniqueIdentifier(attributes.id ?? `mr-figure-${state.figure}`, state);
      if (attributes.id && CROSSREF_PREFIX.test(attributes.id)) state.labels.push([figureId, `Figure ${state.figure}`]);
      const figureLabel = stripInlineMarkup(groups.alt) || `Figure ${state.figure}`;
      state.outline.push({
        id: figureId,
        from: offset,
        kind: 'figure',
        label: figureLabel,
        number: String(state.figure),
      });
      const captionFrom = offset + 2;
      const captionTo = captionFrom + groups.alt.length;
      const caption = renderCaptionInline(groups.alt, captionFrom, context);
      const title = groups.title ? `title="${escapeHtml(groups.title)}"` : '';
      const alignment = figureAlignment(attributes.values.get('fig-align'));
      const captionLocation = attributes.values.get('fig-cap-location') === 'top' ? 'top' : 'bottom';
      const figureClass = alignment ? ` class="figure-align-${alignment}"` : '';
      const imageAttributes = [
        `src="${escapeHtml(unwrapReference(groups.src!))}"`,
        `alt="${escapeHtml(attributes.values.get('fig-alt') ?? stripInlineMarkup(groups.alt))}"`,
        `data-source-offset="${offset}"`,
        `data-source-end="${end}"`,
        title,
        safeCssLength(attributes.values.get('width'))
          ? `data-figure-width="${escapeHtml(attributes.values.get('width')!)}"`
          : '',
        safeCssLength(attributes.values.get('height'))
          ? `data-figure-height="${escapeHtml(attributes.values.get('height')!)}"`
          : '',
      ]
        .filter(Boolean)
        .join(' ');
      const image = `<img ${imageAttributes}>`;
      const captionRangeAttr =
        groups.alt.length > 0 ? ` data-caption-from="${captionFrom}" data-caption-to="${captionTo}"` : '';
      const figureCaption = `<figcaption${captionRangeAttr}><span class="figure-label">Figure ${state.figure}.</span>${caption ? ` ${caption}` : ''}</figcaption>`;
      const content = captionLocation === 'top' ? `${figureCaption}${image}` : `${image}${figureCaption}`;
      prepared += token(
        `<figure id="${escapeAttribute(figureId)}"${figureClass} data-source-offset="${offset}" data-caption-location="${captionLocation}">${content}</figure>`,
        match[0],
      );
    } else if (groups.display !== undefined) {
      state.equation += 1;
      const id = groups.eqid ? uniqueIdentifier(groups.eqid, state) : undefined;
      if (id && CROSSREF_PREFIX.test(groups.eqid!)) state.labels.push([id, `Equation ${state.equation}`]);
      prepared += token(
        `<span class="math-display"${id ? ` id="${escapeAttribute(id)}"` : ''} data-source-offset="${offset}" data-source-end="${end}">${renderMath(groups.display.trim(), true)}<span class="equation-number">(${state.equation})</span></span>`,
        match[0],
      );
    } else if (groups.math !== undefined) {
      prepared += token(
        `<span class="math-inline" data-source-offset="${offset}" data-source-end="${end}">${renderMath(groups.math, false)}</span>`,
        match[0],
      );
    } else if (groups.cites !== undefined) {
      prepared += token(renderBracketCitation(groups.cites, offset, end, context, true), match[0]);
    } else if (groups.key !== undefined) {
      const key = groups.key;
      const rendered = renderTextCitation(key, offset, end, context, state.citations, true);
      if (rendered) {
        prepared += token(rendered, match[0]);
      } else if (CROSSREF_PREFIX.test(key))
        prepared += token(
          `<a class="crossref" data-xref="${encodeURIComponent(key)}" data-source-offset="${offset}" data-source-end="${end}"></a>`,
          match[0],
        );
      else prepared += match[0];
    } else prepared += match[0];
  }
  prepared += source.slice(cursor);
  let html = restoreTokens(markdown.render(prepared), tokens);
  html = html
    .replace(/<p>\s*(<figure[\s\S]*?<\/figure>)\s*<\/p>/g, '$1')
    .replace(/<p>\s*(<span class="math-display"[\s\S]*?<\/span>)\s*<\/p>/g, '$1');
  return context.figureBody
    ? renderHeadingIdentifiers(html)
    : renderFigures(renderHeadingIdentifiers(html), blockFrom, state);
}

function renderTextCitation(
  key: string,
  offset: number,
  end: number,
  context: RenderContext,
  citationsSink: string[],
  withTitle: boolean,
): string | undefined {
  const citation = context.citations.get(key);
  const status = citation ? undefined : context.citationStatuses.get(key);
  if (!citation && !status) return undefined;
  citationsSink.push(key);
  const titleAttr = withTitle && citation ? ` title="${escapeHtml(displayText(citation.title ?? key))}"` : '';
  return `<span class="citation citation-text" data-source-offset="${offset}" data-source-end="${end}"${titleAttr}>${citationItem(citation, key, citationLabel(citation, key, true), status)}</span>`;
}

function renderBracketCitation(
  body: string,
  offset: number,
  end: number,
  context: RenderContext,
  withTitle: boolean,
): string {
  const { citations, citationStatuses, state } = context;
  const keys = [...body.matchAll(CITATION_KEYS)].map((item) => item[1]!);
  state.citations.push(...keys);
  const labels = keys.map((key) =>
    citationItem(citations.get(key), key, citationLabel(citations.get(key), key, false), citationStatuses.get(key)),
  );
  const title = withTitle
    ? keys
        .map((key) => displayText(citations.get(key)?.title ?? ''))
        .filter(Boolean)
        .join('; ')
    : '';
  return `<span class="citation" data-source-offset="${offset}" data-source-end="${end}"${title ? ` title="${escapeHtml(title)}"` : ''}>(${labels.join('; ')})</span>`;
}

function renderCaptionInline(source: string, sourceFrom: number, context: RenderContext): string {
  const tokens: Token[] = [];
  const prepared = source.replace(CAPTION_PATTERN, (whole: string, ...args: unknown[]) => {
    const groups = args.at(-1) as Record<string, string | undefined>;
    const offset = args.at(-3) as number;
    const from = sourceFrom + offset;
    const end = from + whole.length;
    const html =
      groups.math !== undefined
        ? `<span class="math-inline" data-source-offset="${from}" data-source-end="${end}">${renderMath(groups.math, false)}</span>`
        : groups.cites !== undefined
          ? renderBracketCitation(groups.cites, from, end, context, false)
          : groups.key !== undefined
            ? renderCaptionReference(groups.key, from, end, context)
            : undefined;
    return html === undefined ? whole : `\ue000${tokens.push({ html, raw: whole }) - 1}\ue001`;
  });
  return restoreTokens(markdown.renderInline(prepared), tokens);
}

/**
 * Front matter as Pandoc's default templates print it (title, subtitle, authors with affiliations and contact,
 * date, abstract and keywords). Like those templates, nothing is shown without a title. All offsets point at the
 * start of the front matter, so a click selects the YAML block.
 */
function renderTitleBlock(
  source: string,
  context: RenderContext,
): { readonly html: string; readonly citations: readonly string[] } {
  const block = readTitleBlock(parseFrontmatter(source));
  if (!block.title) return { html: '', citations: [] };
  const state: ScholarlyState = {
    ...context.state,
    sections: [...context.state.sections],
    citations: [],
    outline: [],
    ids: [],
    labels: [],
  };
  const scoped: RenderContext = { ...context, state, nested: true };
  const inline = (value: string) => renderCaptionInline(value, 0, scoped);
  const parts = [
    `<h1 class="mr-title">${inline(block.title)}${block.thanks ? '<sup class="mr-thanks-mark">*</sup>' : ''}</h1>`,
  ];
  if (block.subtitle) parts.push(`<p class="mr-subtitle">${inline(block.subtitle)}</p>`);
  if (block.authors.length) {
    const authors = block.authors.map((author) => {
      const contact = authorContact(author);
      return `<div class="mr-author"><span class="mr-author-name">${inline(author.name)}</span>${
        author.affiliations.length
          ? `<span class="mr-author-affiliation">${inline(author.affiliations.join('; '))}</span>`
          : ''
      }${contact ? `<span class="mr-author-contact">${inline(contact)}</span>` : ''}</div>`;
    });
    parts.push(`<div class="mr-authors mr-authors-${Math.min(authors.length, 3)}">${authors.join('')}</div>`);
  }
  if (block.date) parts.push(`<p class="mr-date">${inline(block.date)}</p>`);
  const printed = printedAbstract(block);
  if (printed) {
    const label = `<span class="mr-abstract-title">${inline(printed.title)}</span> `;
    const body = renderScholarlyMarkdown(printed.body, 0, scoped);
    parts.push(
      `<div class="mr-abstract">${/^<p>/.test(body) ? body.replace(/^<p>/, `<p>${label}`) : label + body}</div>`,
    );
  }
  if (block.thanks) parts.push(`<p class="mr-thanks"><sup>*</sup> ${inline(block.thanks)}</p>`);
  return { html: `<header class="mr-title-block">${parts.join('')}</header>`, citations: state.citations };
}

function renderMath(expression: string, displayMode: boolean): string {
  return katex.renderToString(expression, { displayMode, output: 'mathml', throwOnError: false, strict: 'ignore' });
}

function renderHeading(source: string, blockFrom: number, context: RenderContext): string {
  const { state } = context;
  const match = /^\s*(#{1,6})\s+([\s\S]*?)\s*$/.exec(source);
  if (!match) return renderScholarlyMarkdown(source, blockFrom, context);
  const level = match[1]!.length;
  const attributeMatch = /\s+\{([^{}]*)\}\s*$/.exec(match[2]!);
  const attributes = parsePandocAttributes(attributeMatch?.[1]);
  const headingSource = attributeMatch ? match[2]!.slice(0, attributeMatch.index).trimEnd() : match[2]!.trimEnd();
  const label = stripInlineMarkup(headingSource);
  const id = uniqueIdentifier(attributes.id ?? (slugify(label) || 'mr-section'), state);
  const unnumbered = attributes.classes.includes('unnumbered');
  let number: string | undefined;
  if (state.numberSections && !unnumbered) {
    state.sections[level - 1] = (state.sections[level - 1] ?? 0) + 1;
    for (let index = level; index < state.sections.length; index += 1) state.sections[index] = 0;
    number = state.sections
      .slice(0, level)
      .filter((value) => value > 0)
      .join('.');
  }
  state.labels.push([id, number ? `Section ${number}` : 'Section']);
  state.outline.push({ id, from: blockFrom, kind: 'section', label, level, ...(number ? { number } : {}) });
  const classes = unnumbered ? ' class="unnumbered"' : '';
  const numberHtml = number ? `<span class="section-number">${number}</span> ` : '';
  // Allocate aliases after all primary IDs are known, so an alias cannot change another heading's ID.
  const legacyBase = legacySlugify(label);
  const legacy =
    attributes.id || legacyBase === (slugify(label) || 'mr-section')
      ? ''
      : `<span data-markroot-legacy-heading="${encodeURIComponent(legacyBase)}" data-primary-id="${encodeURIComponent(id)}" data-source-offset="${blockFrom}"></span>`;
  return `<h${level} id="${escapeAttribute(id)}"${classes} data-source-offset="${blockFrom}">${legacy}${numberHtml}${renderCaptionInline(headingSource, blockFrom + source.indexOf(headingSource), context)}</h${level}>`;
}

function renderTableBlock(source: string, blockFrom: number, context: RenderContext): string {
  const { state } = context;
  const rawLines = splitLines(source);
  let lineCount = rawLines.length;
  while (lineCount > 0 && !rawLines[lineCount - 1]!.trim()) lineCount -= 1;
  const lines = rawLines.slice(0, lineCount);
  const last = (lines.at(-1) ?? '').replace(/[\r\n]+$/, '');
  const captionMatch = /^\s*(?::|Table:)\s*(.*?)(?:\s+\{([^{}]*)\})?\s*$/i.exec(last);
  const tableSource = captionMatch ? lines.slice(0, -1).join('') : source;
  const renderedTable = renderTableMarkdown(tableSource, blockFrom, context);
  if (!/<table\b/i.test(renderedTable.html)) return renderScholarlyMarkdown(source, blockFrom, context);
  state.citations.push(...renderedTable.citations);
  state.table += 1;
  const attributes = parsePandocAttributes(captionMatch?.[2]);
  const tableId = uniqueIdentifier(attributes.id ?? `mr-table-${state.table}`, state);
  if (attributes.id && CROSSREF_PREFIX.test(attributes.id)) state.labels.push([tableId, `Table ${state.table}`]);
  const captionSource = captionMatch?.[1]?.trim() ?? '';
  const fallbackLabel = tableHeaderLabel(lines[0] ?? '') || `Table ${state.table}`;
  const label = stripInlineMarkup(captionSource) || fallbackLabel;
  state.outline.push({ id: tableId, from: blockFrom, kind: 'table', label, number: String(state.table) });
  const captionIndex = captionSource ? source.lastIndexOf(captionSource) : -1;
  const captionFrom = captionIndex >= 0 ? blockFrom + captionIndex : blockFrom;
  const captionRangeAttr =
    captionSource && captionIndex >= 0
      ? ` data-caption-from="${captionFrom}" data-caption-to="${captionFrom + captionSource.length}"`
      : '';
  const caption = captionSource ? ` ${renderCaptionInline(captionSource, captionFrom, context)}` : '';
  const tableHtml = renderedTable.html.trim();
  return `<figure class="table-figure" id="${escapeAttribute(tableId)}" data-source-offset="${blockFrom}"><figcaption${captionRangeAttr}><span class="table-label">Table ${state.table}.</span>${caption}</figcaption><div class="table-scroll">${tableHtml}</div></figure>`;
}

/**
 * Renders inline math, citations and cross-references inside pipe table cells without mutating document state until
 * markdown-it confirms a table. Cells are scanned individually when the row already fits the delimiter column count, so
 * currency signs in different cells never pair across `|`, while math containing unescaped `|` (e.g. `$|x|$`) still works.
 */
function renderTableMarkdown(
  source: string,
  blockFrom: number,
  context: RenderContext,
): { readonly html: string; readonly citations: readonly string[] } {
  const lines = splitLines(source);
  const columnCount = lines.length >= 2 ? tableSeparatorColumnCount(lines[1]!) : 0;
  const tokens: Token[] = [];
  const citations: string[] = [];
  let prepared = '';
  let lineOffset = blockFrom;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (index === 1 && columnCount > 0) {
      prepared += line;
      lineOffset += line.length;
      continue;
    }
    const cells = columnCount > 0 ? splitTableCellRanges(line) : [];
    if (columnCount > 0 && cells.length > 0 && cells.length <= columnCount) {
      let cursor = 0;
      for (const cell of cells) {
        prepared += line.slice(cursor, cell.from);
        prepared += renderTableInline(
          line.slice(cell.from, cell.to),
          lineOffset + cell.from,
          context,
          tokens,
          citations,
        );
        cursor = cell.to;
      }
      prepared += line.slice(cursor);
    } else {
      prepared += renderTableInline(line, lineOffset, context, tokens, citations);
    }
    lineOffset += line.length;
  }
  return { html: restoreTokens(markdown.render(prepared), tokens), citations };
}

function renderTableInline(
  segment: string,
  segmentFrom: number,
  context: RenderContext,
  tokens: Token[],
  citations: string[],
): string {
  const token = (html: string, raw: string): string => `\ue000${tokens.push({ html, raw }) - 1}\ue001`;
  let prepared = '';
  let cursor = 0;
  for (const match of segment.matchAll(TABLE_INLINE_PATTERN)) {
    prepared += segment.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    const groups = match.groups!;
    const offset = segmentFrom + match.index;
    const end = offset + match[0].length;
    if (groups.display !== undefined) {
      prepared += token(
        `<span class="math-inline" data-source-offset="${offset}" data-source-end="${end}">${renderMath(groups.display.trim(), true)}</span>`,
        match[0],
      );
    } else if (groups.math !== undefined) {
      prepared += token(
        `<span class="math-inline" data-source-offset="${offset}" data-source-end="${end}">${renderMath(groups.math, false)}</span>`,
        match[0],
      );
    } else if (groups.cites !== undefined) {
      const localContext: RenderContext = { ...context, state: { ...context.state, citations } };
      prepared += token(renderBracketCitation(groups.cites, offset, end, localContext, true), match[0]);
    } else if (groups.key !== undefined) {
      const key = groups.key;
      const rendered = renderTextCitation(key, offset, end, context, citations, true);
      if (rendered) {
        prepared += token(rendered, match[0]);
      } else if (CROSSREF_PREFIX.test(key)) {
        prepared += token(
          `<a class="crossref" data-xref="${encodeURIComponent(key)}" data-source-offset="${offset}" data-source-end="${end}"></a>`,
          match[0],
        );
      } else prepared += match[0];
    } else prepared += match[0];
  }
  return prepared + segment.slice(cursor);
}

function tableSeparatorColumnCount(line: string): number {
  const trimmed = line.trim();
  if (!trimmed || !/^[-:|\s]+$/.test(trimmed)) return 0;
  const cells = trimmed.split('|');
  let count = 0;
  for (let index = 0; index < cells.length; index += 1) {
    const cell = cells[index]!.trim();
    if (!cell) {
      if (index === 0 || index === cells.length - 1) continue;
      return 0;
    }
    if (!/^:?-+:?$/.test(cell)) return 0;
    count += 1;
  }
  return count;
}

function splitTableCellRanges(line: string): readonly { readonly from: number; readonly to: number }[] {
  const body = line.replace(/[\r\n]+$/, '');
  const trimmedStart = body.length - body.trimStart().length;
  const trimmedEnd = body.trimEnd().length;
  const ranges: { from: number; to: number }[] = [];
  let start = trimmedStart;
  let escaped = false;
  for (let index = trimmedStart; index < trimmedEnd; index += 1) {
    const ch = body[index]!;
    if (ch === '|' && !escaped) {
      ranges.push({ from: start, to: index });
      start = index + 1;
    }
    escaped = ch === '\\';
  }
  ranges.push({ from: start, to: trimmedEnd });
  if (ranges.length && ranges[0]!.from === ranges[0]!.to) ranges.shift();
  if (ranges.length && ranges.at(-1)!.from === ranges.at(-1)!.to) ranges.pop();
  return ranges;
}

function renderFigures(html: string, blockFrom: number, state: ScholarlyState): string {
  return html.replace(
    /<p>\s*(<img\s+[^>]*alt="([^"]*)"[^>]*>)\s*(?:\{#([\p{L}\p{N}_:.\-]+)[^}]*\})?\s*<\/p>/gu,
    (whole, image: string, caption: string, id: string | undefined) => {
      if (!caption && !id) return whole;
      state.figure += 1;
      const figureId = uniqueIdentifier(id ?? `mr-figure-${state.figure}`, state);
      if (id && CROSSREF_PREFIX.test(id)) state.labels.push([figureId, `Figure ${state.figure}`]);
      state.outline.push({
        id: figureId,
        from: blockFrom,
        kind: 'figure',
        label: stripInlineMarkup(caption) || `Figure ${state.figure}`,
        number: String(state.figure),
      });
      return `<figure id="${escapeAttribute(figureId)}" data-source-offset="${blockFrom}">${image}<figcaption><span class="figure-label">Figure ${state.figure}.</span> ${caption}</figcaption></figure>`;
    },
  );
}

function createResourceUrls(dependencies: readonly RenderDependency[]): {
  urls: ReadonlyMap<string, string>;
  objectUrls: readonly string[];
} {
  const urls = new Map<string, string>();
  const objectUrls: string[] = [];
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return { urls, objectUrls };
  for (const dependency of dependencies) {
    const blob = dependency.content instanceof Blob ? dependency.content : new Blob([dependency.content]);
    const url = dependency.objectUrl ?? URL.createObjectURL(blob);
    objectUrls.push(url);
    const path = dependency.path.replace(/^\.\//, '');
    urls.set(path, url);
    urls.set(encodeURI(path), url);
  }
  return { urls, objectUrls };
}

/** Maps local images to object URLs, flags missing ones and, unless allowed, blocks remote images without fetching them. */
function replaceResourceUrls(
  html: string,
  resources: ReadonlyMap<string, string>,
  allowRemoteResources: boolean,
): string {
  return html.replace(
    /<img\b([^>]*?)\bsrc="([^"]+)"([^>]*)>/g,
    (whole, before: string, path: string, after: string) => {
      const local = resources.get(path.replace(/^\.\//, ''));
      if (local) return `<img${before}src="${local}" data-image-source="${escapeHtml(path)}"${after}>`;
      const alt = /\balt="([^"]*)"/.exec(whole)?.[1] ?? '';
      if (/^(?:https?:)?\/\//i.test(path)) {
        return allowRemoteResources
          ? whole
          : `<span class="remote-resource-placeholder" role="img" data-remote-resource-blocked="true" aria-label="${alt ? `Remote image blocked: ${alt}` : 'Remote image blocked'}">${alt ? `Remote image blocked: ${alt}` : 'Remote image blocked'}</span>`;
      }
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(path)) return whole;
      return `<span class="image-missing" role="img" aria-label="Image unavailable: ${escapeHtml(alt || path)}"><strong>Image unavailable</strong><code>${escapeHtml(path)}</code></span>`;
    },
  );
}

function renderReferences(
  keys: ReadonlySet<string>,
  citations: ReadonlyMap<string, RenderCitation>,
  explicitPlacement = false,
): string {
  const entries = [...keys]
    .map((key) => citations.get(key))
    .filter((citation): citation is RenderCitation => Boolean(citation));
  if (!entries.length) return '';
  const list = `<ol>${entries
    .map((citation) => {
      const url = doiUrl(citation.doi);
      return `<li id="ref-${escapeAttribute(citation.key)}">${escapeHtml(referenceLabel(citation))}${url ? ` <a class="doi-link" href="${escapeHtml(url)}">https://doi.org/${escapeHtml(citation.doi!)}</a>` : ''}</li>`;
    })
    .join('')}</ol>`;
  return explicitPlacement
    ? `<div class="references references-explicit" id="refs" aria-label="References">${list}</div>`
    : `<section class="references" aria-label="References"><h2>References</h2>${list}</section>`;
}

function endsWithReferencesSection(outline: readonly DocumentOutlineItem[]): boolean {
  const sections = outline.filter((item) => item.kind === 'section').reverse();
  const index = sections.findIndex((item) => /^(?:references|bibliography)$/i.test(item.label.trim()));
  const level = sections[index]?.level ?? 1;
  return index >= 0 && !sections.slice(0, index).some((later) => (later.level ?? 1) <= level);
}

function isReferencesPlaceholder(source: string): boolean {
  const lines = source.trim().split(/\r\n|\r|\n/);
  const opening = /^:{3,}\s*\{([^}]*)\}\s*$/.exec(lines[0] ?? '');
  const closing = /^:{3,}\s*$/.test(lines.at(-1) ?? '');
  return Boolean(
    opening &&
    closing &&
    lines.length >= 2 &&
    parsePandocAttributes(opening[1]).id === 'refs' &&
    !lines.slice(1, -1).join('\n').trim(),
  );
}

function renderHeadingIdentifiers(html: string): string {
  return html.replace(
    /<(h[1-6])>([\s\S]*?)\s*\{#([\p{L}\p{N}_:.\-]+)\}<\/h[1-6]>/gu,
    (_whole, tag: string, content: string, id: string) => `<${tag} id="${escapeAttribute(id)}">${content}</${tag}>`,
  );
}

function citationLabel(citation: RenderCitation | undefined, key: string, textual: boolean): string {
  return escapeHtml(citationTextLabel(citation, key, textual));
}

function citationItem(
  citation: RenderCitation | undefined,
  key: string,
  label: string,
  status: RenderCitationStatus | undefined,
): string {
  if (citation) return citationAnchor(citation, key, label);
  if (status?.state === 'pending') {
    const title = status.message ?? `Looking up @${key}…`;
    return `<span class="citation-pending" title="${escapeHtml(title)}">${label}</span>`;
  }
  if (status?.state === 'error') {
    const title = status.message ?? `Could not resolve @${key}.`;
    return `<span class="citation-error" title="${escapeHtml(title)}">${label}</span>`;
  }
  return `<span class="citation-unresolved" title="Citation @${escapeHtml(key)} was not found.">${label}</span>`;
}

function citationAnchor(citation: RenderCitation, key: string, label: string): string {
  const url = doiUrl(citation.doi);
  const doiAttributes = url ? ` data-doi-url="${escapeHtml(url)}" title="Ctrl/Cmd-click to open DOI in a new tab"` : '';
  return `<a href="#ref-${escapeAttribute(key)}"${doiAttributes}>${label}</a>`;
}

export function doiUrl(doi?: string): string | undefined {
  const normalized = doi
    ?.trim()
    .replace(/^doi:\s*/i, '')
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  if (!normalized || !/^10\.\d{4,9}\/\S+$/i.test(normalized)) return undefined;
  const url = new URL('https://doi.org/');
  url.pathname = `/${normalized}`;
  return url.href;
}

function referenceLabel(citation: RenderCitation): string {
  return [
    displayText(citation.author ?? ''),
    citation.year ? `(${citation.year}).` : undefined,
    displayText(citation.title ?? ''),
  ]
    .filter(Boolean)
    .join(' ');
}

function stripInlineMarkup(value: string): string {
  return value
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function unwrapReference(value: string): string {
  return value.replace(/^<([\s\S]*)>$/, '$1');
}

interface PandocAttributes {
  readonly id?: string;
  readonly classes: readonly string[];
  readonly values: ReadonlyMap<string, string>;
}

function parsePandocAttributes(source?: string): PandocAttributes {
  let id: string | undefined;
  const classes: string[] = [];
  const values = new Map<string, string>();
  if (source) {
    const pattern =
      /(?:^|\s)(#[\p{L}\p{N}_:.\-]+|\.[\p{L}\p{N}_:\-]+|([\p{L}\p{N}_:\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))/gu;
    for (const match of source.matchAll(pattern)) {
      const token = match[1]!;
      if (token.startsWith('#')) id = token.slice(1);
      else if (token.startsWith('.')) classes.push(token.slice(1));
      else if (match[2]) values.set(match[2], match[3] ?? match[4] ?? match[5] ?? '');
    }
  }
  return { ...(id ? { id } : {}), classes, values };
}

function figureAlignment(value?: string): 'left' | 'center' | 'right' | undefined {
  return value === 'left' || value === 'center' || value === 'right' ? value : undefined;
}

function safeCssLength(value?: string): boolean {
  return Boolean(value && /^(?:auto|\d+(?:\.\d+)?(?:%|px|em|rem|vw|vh)?)$/i.test(value));
}

/** Claims a document-unique id (escaped only when written) and records the claim for render-cache replay. */
function uniqueIdentifier(preferred: string, state: ScholarlyState): string {
  const base = preferred.replace(/\s+/g, '-') || 'markroot-item';
  let candidate = base;
  let suffix = 2;
  while (state.usedIds.has(candidate)) candidate = `${base}-${suffix++}`;
  state.usedIds.add(candidate);
  state.ids.push([base, candidate]);
  return candidate;
}

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

/** Previous ASCII-only slugs remain addressable through collision-aware aliases. */
function legacySlugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function tableHeaderLabel(line: string): string {
  return line
    .split('|')
    .map((cell) => stripInlineMarkup(cell))
    .filter(Boolean)
    .slice(0, 3)
    .join(' / ');
}

/** Avoid touching ordinary punctuation in names already decoded by the citation provider. */
function displayText(value: string): string {
  return /[{}\\]/.test(value) ? decodeLatex(value) : value;
}

function findMissingImageWarnings(source: string, dependencies: readonly RenderDependency[]): readonly string[] {
  const available = new Set(dependencies.map((dependency) => dependency.path.replace(/^\.\//, '')));
  const missing = new Set<string>();
  for (const match of source.matchAll(/!\[(?:[^\[\]]|\[[^\]]*\])*\]\((<[^>]+>|[^\s)>]+)(?:\s+["'][^"']*["'])?\)/g)) {
    const reference = unwrapReference(match[1]!);
    if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(reference) || available.has(reference.replace(/^\.\//, ''))) continue;
    missing.add(reference);
  }
  return [...missing].map((reference) => `Local image not found: ${reference}`);
}

function findExecutableWarnings(source: string): readonly string[] {
  return /```\{(?:python|r|julia|ojs|bash|sh|node|javascript)\b/i.test(source)
    ? ['Code cells are never executed in Markroot; computed output may be unavailable.']
    : [];
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replaceAll("'", '&#39;');
}
function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
