// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSelector, locateComments, type CommentThread } from '@markroot/comments';
import { workspacePath } from '@markroot/core';
import { DocumentSession, type DocumentBlock } from '@markroot/document';
import { PairedPointerStore } from '../hooks/pointer-store.js';
import { Preview } from './Preview.js';

type Props = ComponentProps<typeof Preview>;

const path = workspacePath('docs/draft.md');
const source = 'A **careful** result.\n\nThe conclusion.\n';
const blocks = new DocumentSession(path, source).snapshot().blocks;
const [result, conclusion] = [blocks[0]!, blocks[1]!];
let cleanup: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  Reflect.deleteProperty(Range.prototype, 'getClientRects');
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function paragraph(block: DocumentBlock, html: string) {
  return `<p data-block-id="${block.id}" data-source-from="${block.from}">${html}</p>`;
}

function mount(overrides: Partial<Props> = {}) {
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const callbacks = {
    onNavigate: vi.fn(),
    onSelect: vi.fn(),
    onCommentActivate: vi.fn(),
    onScroll: vi.fn(),
    onOpenWorkspaceLink: vi.fn(),
  };
  let props: Props = {
    html: paragraph(result, 'A <strong>careful</strong> result.') + paragraph(conclusion, 'The conclusion.'),
    blocks,
    documentPath: path,
    objectUrls: [],
    warnings: [],
    search: '',
    regularExpression: false,
    scrollAlignment: 'center',
    allowRemoteResources: false,
    fontFamily: 'serif',
    fontSize: 16,
    justified: false,
    ...callbacks,
    ...overrides,
  };
  function render(next: Partial<Props> = {}) {
    props = { ...props, ...next };
    act(() => root.render(createElement(Preview, props)));
  }
  function unmount() {
    act(() => root.unmount());
    container.remove();
    cleanup = undefined;
  }
  cleanup = unmount;
  render();
  const host = container.querySelector<HTMLDivElement>('.preview')!;
  return { container, host, shadow: host.shadowRoot!, render, unmount, ...callbacks };
}

function click(target: Element, options: MouseEventInit = {}) {
  const event = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, ...options });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function stubRangeGeometry(rect: DOMRect, text?: string) {
  // jsdom implements Range endpoints and text, but has no layout rectangles.
  Object.defineProperties(Range.prototype, {
    getClientRects: {
      configurable: true,
      value(this: Range) {
        return text === undefined || this.toString() === text ? [rect] : [];
      },
    },
    getBoundingClientRect: { configurable: true, value: () => rect },
  });
}

describe('Preview', () => {
  it('counts wrapped pages on resize and keeps the same mapped text when switching layouts', () => {
    const { host, shadow, render, unmount } = mount();
    const paragraph = shadow.querySelector('p')!;
    const article = shadow.querySelector('article')!;
    const observers = new Set<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly draw: () => void) {}
        observe() {
          observers.add(this.draw);
        }
        disconnect() {
          observers.delete(this.draw);
        }
      },
    );
    let height = 1300;
    vi.spyOn(article, 'offsetHeight', 'get').mockImplementation(() => height);
    const style = window.getComputedStyle(article);
    vi.spyOn(style, 'getPropertyValue').mockImplementation((name) => (name === 'column-height' ? '600px' : '100px'));
    vi.spyOn(window, 'getComputedStyle').mockReturnValue(style);
    expect(shadow.querySelector('.paper-sheets')).toBeNull();
    render({ paper: true });
    const sheets = shadow.querySelector('.paper-sheets')!;
    expect(host.classList.contains('paper')).toBe(true);
    expect(host.style.lineHeight).toBe('1.32');
    expect(host.style.getPropertyValue('--viewer-font')).toContain('Markroot Paper Serif');
    expect(sheets.getAttribute('aria-hidden')).toBe('true');
    expect(sheets.childElementCount).toBe(2);
    expect(shadow.querySelector('p')).toBe(paragraph);
    height = 600;
    observers.forEach((draw) => draw());
    expect(sheets.childElementCount).toBe(1);
    render({ paper: false });
    expect(shadow.querySelector('p')).toBe(paragraph);
    expect(shadow.contains(sheets)).toBe(false);
    unmount();
    expect(observers.size).toBe(0);
  });

  it('numbers wrapped prose outside the article and retains the selection target on zoom', () => {
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value() {
        return [new DOMRect(10, 10, 20, 16), new DOMRect(30, 11, 30, 15), new DOMRect(10, 36, 60, 16)];
      },
    });
    const { host, shadow, render } = mount({
      paper: true,
      lineNumbers: true,
      lineHeight: 2,
      html: '<p>Text</p><figure><p>Caption</p></figure>',
    });
    vi.advanceTimersByTime(20);
    const article = shadow.querySelector('article');
    const gutter = shadow.querySelector('.paper-lines')!;
    expect(gutter.getAttribute('aria-hidden')).toBe('true');
    expect(gutter.textContent).toBe('12');
    expect(article?.textContent).toBe('TextCaption');
    expect(host.style.lineHeight).toBe('2');
    render({ paperZoom: 150 });
    expect(host.style.getPropertyValue('--paper-zoom')).toBe('1.5');
    expect(host.style.getPropertyValue('--viewer-size')).toBe('16pt');
    expect(shadow.querySelector('article')).toBe(article);
    render({ fontSize: 14 });
    expect(host.style.getPropertyValue('--paper-zoom')).toBe('1.5');
    expect(host.style.getPropertyValue('--viewer-size')).toBe('14pt');
    expect(shadow.contains(gutter)).toBe(false);
    render({ paper: false });
    expect(shadow.querySelector('.paper-lines')).toBeNull();
  });

  it('keeps the paper background when search replaces the article without column support', () => {
    const { shadow, render } = mount({ paper: true });
    const sheets = shadow.querySelector('.paper-sheets')!;
    expect(sheets.childElementCount).toBe(1);
    render({ search: 'careful' });
    expect(shadow.querySelector('mark')?.textContent).toBe('careful');
    expect(shadow.querySelector('.paper-sheets')).toBe(sheets);
  });

  it('sanitizes HTML, gates remote images, and shows a fallback for broken local figures', () => {
    const local = 'blob:http://localhost/markroot-figure';
    const remote = 'https://example.org/graph.png';
    const { host, shadow, render } = mount({
      html: `<p onclick="alert(1)" style="color:red">A result.</p>
        <script>alert(1)</script><iframe src="https://example.org"></iframe>
        <a id="unsafe" href="javascript:alert(1)">Unsafe link</a>
        <img src="${local}" alt="Local plot" data-image-source="plots/local.png" data-figure-width="40%" data-figure-height="10em">
        <img src="${remote}" alt="Remote plot">`,
      objectUrls: [local],
      warnings: ['Figure label is missing.'],
      justified: true,
      fontSize: 20,
    });

    expect(shadow.querySelector('article')?.classList.contains('justified')).toBe(true);
    expect(host.style.getPropertyValue('--viewer-size')).toBe('20px');
    expect(shadow.querySelector('article p')?.textContent).toBe('A result.');
    expect(shadow.querySelector('script, iframe, [onclick], article p[style], #unsafe[href]')).toBeNull();
    expect(shadow.querySelector('.remote-resource-placeholder')?.textContent).toBe('Remote image blocked: Remote plot');
    expect(shadow.querySelector('.viewer-warnings summary')?.textContent).toBe('1 viewer note');
    expect(shadow.querySelector('.viewer-warnings li')?.textContent).toBe('Figure label is missing.');

    const image = shadow.querySelector<HTMLImageElement>('img[alt="Local plot"]')!;
    expect(image.getAttribute('src')).toBe(local);
    expect([image.style.width, image.style.height]).toEqual(['40%', '10em']);
    act(() => {
      image.dispatchEvent(new Event('error'));
    });
    expect(shadow.querySelector('.image-missing')?.getAttribute('aria-label')).toBe('Image unavailable: Local plot');
    expect(shadow.querySelector('.image-missing code')?.textContent).toBe('plots/local.png');

    render({ allowRemoteResources: true });
    expect(shadow.querySelector('.remote-resource-placeholder')).toBeNull();
    expect(shadow.querySelector('img[alt="Remote plot"]')?.getAttribute('src')).toBe(remote);
    expect(shadow.querySelector('script, iframe, [onclick], #unsafe[href]')).toBeNull();
  });

  it('updates literal and regex search marks and keeps the article when only the active block moves', () => {
    const { shadow, render } = mount({
      html: paragraph(result, 'A.b and acb') + paragraph(conclusion, '<em>A.B</em> again'),
      search: 'a.b',
      activeBlock: result.id,
    });
    const marks = () => [...shadow.querySelectorAll('mark')].map((mark) => mark.textContent);
    const article = shadow.querySelector('article');
    expect(marks()).toEqual(['A.b', 'A.B']);
    expect(shadow.querySelector('.active-block')?.getAttribute('data-block-id')).toBe(result.id);

    render({ activeBlock: conclusion.id });
    expect(shadow.querySelector('article')).toBe(article);
    expect(shadow.querySelector('.active-block')?.getAttribute('data-block-id')).toBe(conclusion.id);

    render({ regularExpression: true });
    expect(marks()).toEqual(['A.b', 'acb', 'A.B']);
    render({ search: '[' });
    expect(marks()).toEqual([]);
    expect(shadow.querySelector('em')?.textContent).toBe('A.B');
  });

  it('routes fragment, workspace, external and modified DOI links from the shadow document', () => {
    const offset = conclusion.from + 4;
    const { shadow, render, onNavigate, onOpenWorkspaceLink } = mount({
      html:
        paragraph(
          result,
          `<a id="fragment" href="#result%3Aend" target="_blank">Jump</a>
          <a id="workspace" href="../notes/next%20draft.qmd#methods">Next draft</a>
          <a id="external" href="https://example.org/paper">External paper</a>
          <span id="citation" data-doi-url="https://doi.org/10.1234/example.7">Citation</span>`,
        ) + paragraph(conclusion, `The <span id="result:end" data-source-offset="${offset}">conclusion</span>.`),
    });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const fragment = shadow.querySelector('#fragment')!;
    const external = shadow.querySelector('#external')!;
    expect(fragment.hasAttribute('target')).toBe(false);
    expect(external.getAttribute('target')).toBe('_blank');
    expect(external.getAttribute('rel')).toBe('noopener noreferrer');

    expect(click(fragment).defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith(conclusion.id, offset);
    render({ anchorTarget: { id: 'result:end', request: 1 } });
    expect(onNavigate).toHaveBeenLastCalledWith(conclusion.id, offset);
    expect(onNavigate).toHaveBeenCalledTimes(2);

    expect(click(shadow.querySelector('#workspace')!).defaultPrevented).toBe(true);
    expect(onOpenWorkspaceLink).toHaveBeenCalledExactlyOnceWith('notes/next draft.qmd', 'methods');
    expect(click(external).defaultPrevented).toBe(true);
    expect(click(shadow.querySelector('#citation')!, { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(open.mock.calls).toEqual([
      ['https://example.org/paper', '_blank', 'noopener,noreferrer'],
      ['https://doi.org/10.1234/example.7', '_blank', 'noopener,noreferrer'],
    ]);
  });

  it('delays ordinary block clicks and cancels pending source navigation on unmount', () => {
    const offset = source.indexOf('careful');
    const { shadow, onNavigate, unmount } = mount({
      html: paragraph(result, `A <strong data-source-offset="${offset}">careful</strong> result.`),
    });
    const word = shadow.querySelector('strong')!;
    click(word);
    advance(399);
    expect(onNavigate).not.toHaveBeenCalled();
    advance(1);
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith(result.id, offset);

    click(word);
    unmount();
    advance(400);
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('maps a formatted shadow selection back to Markdown and suppresses click navigation', () => {
    const { shadow, onNavigate, onSelect } = mount();
    const word = shadow.querySelector('strong')!;
    const node = word.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 'careful'.length);
    const selection = window.getSelection()!;
    // jsdom cannot install native selections inside a shadow tree. Expose the browser's range shape.
    vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
    vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
    vi.spyOn(selection, 'getRangeAt').mockReturnValue(range);
    const restore = vi.spyOn(selection, 'addRange');
    stubRangeGeometry(new DOMRect(20, 30, 40, 10), 'careful');

    expect(click(word).defaultPrevented).toBe(true);
    advance(400);
    const from = source.indexOf('careful');
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({ from, to: from + 'careful'.length });
    expect(onNavigate).not.toHaveBeenCalled();
    expect(shadow.querySelector<HTMLElement>('.preserved-selection-highlight')?.style.width).toBe('40px');
    expect(restore).toHaveBeenCalledOnce();
  });

  it('places a comment at a single rendered click and draws a pin for a zero-width range', () => {
    const from = source.indexOf('result');
    const point = { from, to: from };
    const thread: CommentThread = {
      id: 'point',
      status: 'open',
      selector: createSelector(source, point),
      messages: [{ id: 'note', author: { actorId: 'sam', displayName: 'Sam' }, body: 'Add here.', createdAt: 'now' }],
      createdAt: 'now',
      updatedAt: 'now',
    };
    stubRangeGeometry(new DOMRect(65, 12, 0, 20));
    const { shadow, onNavigate, onSelect, onCommentActivate } = mount({
      commenting: true,
      comments: locateComments(source, [thread]),
    });
    const pin = shadow.querySelector<HTMLElement>('.comment-highlight.point')!;
    expect(pin.style.left).toBe('65px');
    expect(pin.style.height).toBe('20px');
    click(shadow.querySelector('.comment-card')!);
    expect(onCommentActivate).toHaveBeenCalledWith('point');
    const paragraph = shadow.querySelector('p')!;
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: paragraph.lastChild, offset: 1 }),
    });
    try {
      click(paragraph);
      advance(450);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith(point);
      expect(onNavigate).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(document, 'caretPositionFromPoint');
    }
  });

  it('draws and activates anchored comment cards and disconnects their resize observer', () => {
    const from = source.indexOf('careful');
    const createdAt = '2026-01-01';
    const thread: CommentThread = {
      id: 'comment-1',
      status: 'open',
      selector: createSelector(source, { from, to: from + 'careful'.length }),
      createdAt,
      updatedAt: createdAt,
      messages: [
        { id: 'message-1', author: { actorId: 'ada', displayName: 'Ada' }, body: 'Clarify this.', createdAt },
        { id: 'message-2', author: { actorId: 'sam', displayName: 'Sam' }, body: 'Added context.', createdAt },
      ],
    };
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observe;
        disconnect = disconnect;
      },
    );
    stubRangeGeometry(new DOMRect(20, 30, 40, 10), 'careful');
    const { host, shadow, onCommentActivate, onNavigate, unmount } = mount({
      comments: locateComments(source, [thread]),
      activeCommentId: thread.id,
    });

    const card = shadow.querySelector<HTMLButtonElement>('.comment-card.active')!;
    const overlay = shadow.querySelector<HTMLElement>('.comment-highlight.active')!;
    expect(observe).toHaveBeenCalledExactlyOnceWith(host);
    expect(card.getAttribute('aria-label')).toBe('Open comment by Sam');
    expect(card.textContent).toContain('Added context.');
    expect(card.querySelector('small')?.textContent).toBe('1 reply');
    expect([overlay.style.top, overlay.style.width]).toEqual(['30px', '40px']);
    card.dispatchEvent(new MouseEvent('mouseenter'));
    expect(overlay.classList.contains('hovered')).toBe(true);
    card.dispatchEvent(new MouseEvent('mouseleave'));
    expect(overlay.classList.contains('hovered')).toBe(false);
    click(card);
    advance(400);
    expect(onCommentActivate).toHaveBeenCalledExactlyOnceWith(thread.id);
    expect(onNavigate).not.toHaveBeenCalled();

    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('renders and marks review replacements as the active change and decision move', () => {
    const initial = 'We kept gamma.';
    const [block] = new DocumentSession(path, initial).snapshot().blocks;
    const from = initial.indexOf('gamma');
    const range = { from, to: from + 'gamma'.length };
    const id = 'replace-1';
    stubRangeGeometry(new DOMRect(0, 30, 60, 10));
    const { shadow, render } = mount({
      html: paragraph(block!, initial),
      blocks: [block!],
      trackChangesBaseHtml: paragraph(block!, 'We kept delta.'),
      activeTrackChange: { id, range, baseText: 'delta' },
      reviewChanges: [{ id, compareRange: range, compareText: 'gamma', baseText: 'delta' }],
      reviewDecisions: [{ id, decision: 'pending' }],
    });
    const inserted = shadow.querySelector('ins.render-track-insert')!;
    const deleted = shadow.querySelector('del.render-track-delete')!;
    expect(inserted.textContent).toBe('gamma');
    expect(deleted.textContent).toBe('delta');
    expect(inserted.querySelector('strong.render-review-active')?.textContent).toBe('gamma');
    expect(inserted.hasAttribute('data-review-decision')).toBe(false);

    render({ reviewDecisions: [{ id, decision: 'reject' }] });
    for (const element of [inserted, deleted]) {
      expect(element.getAttribute('data-review-change-id')).toBe(id);
      expect(element.getAttribute('data-review-decision')).toBe('reject');
    }

    render({ activeTrackChange: { id, range: { from, to: from }, baseText: 'delta' } });
    expect(deleted.classList.contains('render-review-active')).toBe(true);
    expect(inserted.querySelector('strong.render-review-active')).toBeNull();
  });

  it('centers a requested block without publishing an echo, then reports and cleans up user scrolls', () => {
    const { shadow, container, onScroll, render, unmount } = mount();
    Object.defineProperty(container, 'scrollHeight', { value: 400 });
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 100));
    const [first, second] = [...shadow.querySelectorAll('p')];
    vi.spyOn(first!, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -container.scrollTop, 100, 80));
    vi.spyOn(second!, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 80 - container.scrollTop, 100, 80),
    );
    const scroll = () => container.dispatchEvent(new Event('scroll'));
    const wheel = () => container.dispatchEvent(new WheelEvent('wheel'));

    render({ scrollTarget: conclusion.id, scrollProgress: 0.5 });
    expect(container.scrollTop).toBe(70);
    scroll();
    advance(16);
    expect(onScroll).not.toHaveBeenCalled();

    wheel();
    scroll();
    advance(16);
    expect(onScroll).toHaveBeenCalledExactlyOnceWith(conclusion.id, 0.5);
    scroll();
    unmount();
    wheel();
    scroll();
    advance(16);
    expect(onScroll).toHaveBeenCalledTimes(1);
  });

  it('draws mirror caret, mirror selection, and ghost pointer from PairedPointerStore and publishes click/hover', () => {
    const pointerStore = new PairedPointerStore();
    const from = source.indexOf('careful');
    const to = from + 'careful'.length;
    const { shadow } = mount({
      html: paragraph(
        result,
        `A <strong data-source-offset="${from}" data-source-end="${to}">careful</strong> result.`,
      ),
      pointerStore,
      pairedPointerEnabled: true,
    });
    const word = shadow.querySelector<HTMLElement>('strong')!;
    stubRangeGeometry(new DOMRect(24, 42, 48, 16));
    vi.spyOn(word, 'getClientRects').mockReturnValue([new DOMRect(24, 42, 48, 16)] as unknown as DOMRectList);
    vi.spyOn(word, 'getBoundingClientRect').mockReturnValue(new DOMRect(24, 42, 48, 16));

    act(() => {
      pointerStore.setSelection({ origin: 'source', range: { from, to: from } });
    });
    expect(shadow.querySelector('.paired-caret-bar')).not.toBeNull();

    act(() => {
      pointerStore.setSelection({ origin: 'source', range: { from, to } });
    });
    expect(shadow.querySelectorAll('.paired-selection-highlight').length).toBeGreaterThan(0);

    act(() => {
      pointerStore.setHover({ origin: 'source', offset: from, range: { from, to } });
    });
    const ghost = shadow.querySelector<HTMLElement>('.paired-ghost-pointer');
    expect(ghost?.dataset.visible).toBe('true');

    act(() => {
      pointerStore.clearHover('source');
    });
    expect(ghost?.dataset.visible).toBe('false');

    // Single click publishes immediate preview selection + click pulse to PairedPointerStore before focus delay
    click(word);
    expect(pointerStore.get().selection).toEqual({ origin: 'preview', range: { from, to }, pulse: 1 });
  });

  it('patches only the edited section in place and maps words inside figure captions', () => {
    const docSource = 'First paragraph.\n\n![A detailed caption here.](fig.png)\n';
    const docBlocks = new DocumentSession(path, docSource).snapshot().blocks;
    const [pBlock, figBlock] = [docBlocks[0]!, docBlocks[1]!];
    const capFrom = docSource.indexOf('A detailed caption here.');
    const capTo = capFrom + 'A detailed caption here.'.length;
    const pointerStore = new PairedPointerStore();
    const section = (block: DocumentBlock, body: string) =>
      `<section class="mr-block mr-${block.kind}" data-block-id="${block.id}" data-source-from="${block.from}" data-source-to="${block.to}">${body}</section>`;
    const figureHtml = (offsetShift: number) =>
      `<figure id="fig-1" data-source-offset="${figBlock.from + offsetShift}"><img src="fig.png" alt="A detailed caption here." data-source-offset="${figBlock.from + offsetShift}" data-source-end="${figBlock.to + offsetShift}"><figcaption data-caption-from="${capFrom + offsetShift}" data-caption-to="${capTo + offsetShift}"><span class="figure-label">Figure 1.</span> A detailed caption here.</figcaption></figure>`;

    const { shadow, render } = mount({
      blocks: docBlocks,
      html: `${section(pBlock, '<p>First paragraph.</p>')}\n${section(figBlock, figureHtml(0))}`,
      pointerStore,
      pairedPointerEnabled: true,
    });
    const originalFigSection = shadow.querySelector(`[data-block-id="${figBlock.id}"]`)!;

    // Edit only the first paragraph (adds 5 chars) -> second section DOM node is reused in place with shifted offsets.
    const editedSource = 'First extra paragraph.\n\n![A detailed caption here.](fig.png)\n';
    const editedBlocks = new DocumentSession(path, editedSource).snapshot().blocks;
    const [pEdited, figEdited] = [editedBlocks[0]!, editedBlocks[1]!];
    const delta = figEdited.from - figBlock.from;
    render({
      blocks: editedBlocks,
      html: `${section(pEdited, '<p>First extra paragraph.</p>')}\n${section(figEdited, figureHtml(delta))}`,
    });
    const patchedFigSection = shadow.querySelector(`[data-block-id="${figEdited.id}"]`)!;
    expect(patchedFigSection).toBe(originalFigSection);
    expect(Number(patchedFigSection.getAttribute('data-source-from'))).toBe(figEdited.from);
    expect(Number(patchedFigSection.querySelector('figcaption')?.getAttribute('data-caption-from'))).toBe(
      capFrom + delta,
    );

    // Source cursor inside the caption maps directly to the mirrored caret inside <figcaption>.
    stubRangeGeometry(new DOMRect(12, 64, 42, 16));
    const captionWordOffset = editedSource.indexOf('detailed');
    act(() => {
      pointerStore.setSelection({ origin: 'source', range: { from: captionWordOffset, to: captionWordOffset } });
    });
    expect(shadow.querySelector('.paired-caret-bar')).not.toBeNull();
  });

  it('clears a preserved rendered selection once a new source selection arrives', () => {
    const pointerStore = new PairedPointerStore();
    const { shadow } = mount({ pointerStore });
    const word = shadow.querySelector('strong')!;
    const node = word.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 'careful'.length);
    const selection = window.getSelection()!;
    vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
    vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
    vi.spyOn(selection, 'getRangeAt').mockReturnValue(range);
    stubRangeGeometry(new DOMRect(20, 30, 40, 10));

    click(word);
    advance(10);
    expect(shadow.querySelector('.preserved-selection-layer')).not.toBeNull();

    const conclusionFrom = source.indexOf('conclusion');
    act(() => {
      pointerStore.setSelection({
        origin: 'source',
        range: { from: conclusionFrom, to: conclusionFrom + 'conclusion'.length },
      });
    });
    expect(shadow.querySelector('.preserved-selection-layer')).toBeNull();
    expect(shadow.querySelectorAll('.paired-selection-highlight').length).toBeGreaterThan(0);
  });

  it('finalizes a rendered selection when releasing the pointer outside the main text column', () => {
    const pointerStore = new PairedPointerStore();
    const { container, shadow, onSelect } = mount({ pointerStore });
    const word = shadow.querySelector('strong')!;
    const node = word.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 'careful'.length);
    const selection = window.getSelection()!;
    vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
    vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
    vi.spyOn(selection, 'getRangeAt').mockReturnValue(range);
    stubRangeGeometry(new DOMRect(20, 30, 40, 10), 'careful');

    act(() => {
      word.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      container.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, button: 0 }));
    });
    advance(10);

    const from = source.indexOf('careful');
    const expected = { from, to: from + 'careful'.length };
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expected);
    expect(pointerStore.get().selection).toEqual({ origin: 'preview', range: expected });
    expect(shadow.querySelector('.preserved-selection-layer')).not.toBeNull();

    // Starting the drag in the pane margin around the column and releasing outside the pane also commits selection.
    act(() => {
      container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, button: 0 }));
    });
    advance(10);
    expect(onSelect).toHaveBeenCalledTimes(2);

    // A pointer gesture that starts outside the preview pane must not hijack or re-emit selection.
    act(() => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      document.body.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, button: 0 }));
    });
    advance(10);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('maps a rendered selection whose endpoint lands on the article or crosses outside the shadow tree', () => {
    const { container, shadow, onSelect } = mount();
    const article = shadow.querySelector('article')!;
    const word = shadow.querySelector('strong')!;
    const node = word.firstChild!;
    const selection = window.getSelection()!;
    stubRangeGeometry(new DOMRect(20, 30, 40, 10));

    // Endpoint on <article> right after the first block.
    const articleRange = document.createRange();
    articleRange.setStart(node, 0);
    articleRange.setEnd(article, 1);
    vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
    vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
    const getRangeAt = vi.spyOn(selection, 'getRangeAt').mockReturnValue(articleRange);

    act(() => {
      word.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
      container.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, button: 0 }));
    });
    advance(10);
    const from = source.indexOf('careful');
    expect(onSelect).toHaveBeenLastCalledWith({ from, to: result.to });

    // Cross-shadow selection reported by getComposedRanges with the end outside the shadow root.
    getRangeAt.mockReset();
    Object.defineProperty(selection, 'getComposedRanges', {
      configurable: true,
      value: vi.fn(() => [
        {
          startContainer: node,
          startOffset: 0,
          endContainer: container,
          endOffset: container.childNodes.length,
          collapsed: false,
        },
      ]),
    });
    try {
      act(() => {
        word.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0 }));
        container.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, composed: true, button: 0 }));
      });
      advance(10);
      expect(onSelect).toHaveBeenLastCalledWith({ from, to: conclusion.to });
    } finally {
      Reflect.deleteProperty(selection, 'getComposedRanges');
    }
  });

  it('ignores pointerdown on the scroll container scrollbar', () => {
    const { container, shadow, onSelect } = mount();
    const word = shadow.querySelector('strong')!;
    const node = word.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 'careful'.length);
    const selection = window.getSelection()!;
    vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
    vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
    vi.spyOn(selection, 'getRangeAt').mockReturnValue(range);
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100));
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 185 });
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 100 });

    act(() => {
      container.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, composed: true, button: 0, clientX: 192, clientY: 40 }),
      );
      container.dispatchEvent(
        new MouseEvent('pointerup', { bubbles: true, composed: true, button: 0, clientX: 192, clientY: 60 }),
      );
    });
    advance(10);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('shows a single Pause / Play / Reload button only for animated SVGs and updates theme without restarting', () => {
    const animatedUrl = 'blob:http://localhost/markroot-animated-svg';
    const staticUrl = 'blob:http://localhost/markroot-static-svg';
    const animatedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
      <style>
        text { fill: #202124; }
        @media screen and (prefers-color-scheme: dark) { text { fill: #f5f5f5; } }
        .dot { animation: fade 400ms ease 1 both; }
        @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
      </style>
      <circle class="dot" cx="50" cy="50" r="20"/>
      <text x="50" y="90">Label</text>
    </svg>`;
    const { shadow, render, onNavigate } = mount({
      html: `<section data-block-id="${result.id}" data-source-offset="${result.from}" data-source-end="${result.to}">
        <figure><img src="${animatedUrl}" alt="Animated figure" data-image-source="figures/anim.svg" data-figure-width="220px"></figure>
        <figure><img src="${staticUrl}" alt="Static figure" data-image-source="figures/static.svg"></figure>
      </section>`,
      objectUrls: [animatedUrl, staticUrl],
      animatedSvgs: new Map([[animatedUrl, animatedSvg]]),
      dark: false,
    });

    // Only the animated SVG gets a control button; the static SVG stays a plain <img>.
    expect(shadow.querySelectorAll('.animated-svg-control')).toHaveLength(1);
    expect(shadow.querySelector<HTMLImageElement>('img[alt="Static figure"]')?.getAttribute('src')).toBe(staticUrl);

    const wrapper = shadow.querySelector<HTMLElement>('.animated-svg-figure')!;
    const stage = wrapper.querySelector<HTMLElement>('.animated-svg-stage')!;
    const button = wrapper.querySelector<HTMLButtonElement>('.animated-svg-control')!;
    const themeStyle = stage.shadowRoot!.querySelector<HTMLStyleElement>('style[data-svg-theme-style]')!;
    const svgStyle = stage.shadowRoot!.querySelector<HTMLStyleElement>('svg style')!;
    const initialSvgCss = svgStyle.textContent;
    expect(wrapper.style.width).toBe('220px');
    expect(stage.shadowRoot?.querySelector('svg')).not.toBeNull();
    // Icon-only button: no visible text label, accessible via aria-label / title.
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Pause animation');
    expect(themeStyle.textContent).not.toContain('#f5f5f5');

    // Click Pause -> proposes Play, pauses animation, does not trigger source navigation.
    act(() => {
      button.click();
    });
    expect(button.textContent).toBe('');
    expect(button.getAttribute('aria-label')).toBe('Play animation');
    expect(wrapper.dataset.animationState).toBe('paused');
    advance(600);
    expect(onNavigate).not.toHaveBeenCalled();
    // Staying paused does not advance to finished.
    expect(button.getAttribute('aria-label')).toBe('Play animation');

    // Toggle dark theme while paused: theme style updates without mutating the SVG's own <style>.
    render({ dark: true });
    expect(themeStyle.textContent).toContain('#f5f5f5');
    expect(svgStyle.textContent).toBe(initialSvgCss);
    expect(button.getAttribute('aria-label')).toBe('Play animation');

    // Click Play -> resumes playing -> finishes after remaining duration -> proposes Reload circle arrow.
    act(() => {
      button.click();
    });
    expect(button.getAttribute('aria-label')).toBe('Pause animation');
    advance(450);
    expect(button.textContent).toBe('');
    expect(button.getAttribute('aria-label')).toBe('Reload animation');
    expect(wrapper.dataset.animationState).toBe('finished');
    expect(button.querySelectorAll('svg path')).toHaveLength(2);

    // Click Reload -> replays from start and proposes Pause again.
    const previousSvg = stage.shadowRoot?.querySelector('svg');
    act(() => {
      button.click();
    });
    expect(button.getAttribute('aria-label')).toBe('Pause animation');
    expect(wrapper.dataset.animationState).toBe('playing');
    expect(stage.shadowRoot?.querySelector('svg')).not.toBe(previousSvg);
    expect(themeStyle.textContent).toContain('#f5f5f5');
  });

  it('hides playback when the SVG disables motion and restores it when the preference changes', () => {
    const preference = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', () => preference);
    const url = 'blob:http://localhost/optional-motion';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><style>
      @media screen and (prefers-reduced-motion: no-preference) { circle { animation: grow 3s both; } }
      @keyframes grow { from { opacity: 0; } to { opacity: 1; } }
    </style><circle r="10"/></svg>`;
    const { shadow, unmount } = mount({
      html: paragraph(result, `<img src="${url}" alt="Chart">`),
      objectUrls: [url],
      animatedSvgs: new Map([[url, svg]]),
    });
    const stage = shadow.querySelector('.animated-svg-stage')!.shadowRoot!;
    const button = shadow.querySelector<HTMLButtonElement>('.animated-svg-control')!;
    Object.defineProperty(stage, 'getAnimations', { value: () => [] });
    preference.dispatchEvent(new Event('change'));
    advance(80);
    expect(button.style.display).toBe('none');
    preference.matches = false;
    preference.dispatchEvent(new Event('change'));
    advance(80);
    expect(button.style.display).toBe('');
    expect(button.getAttribute('aria-label')).toBe('Pause animation');
    const remove = vi.spyOn(preference, 'removeEventListener');
    unmount();
    expect(remove).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('does not clobber a focused textarea when restoring a finalized rendered selection', () => {
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    try {
      const onSelect = vi.fn(() => {
        textarea.focus();
      });
      const { shadow } = mount({ onSelect });
      const word = shadow.querySelector('strong')!;
      const node = word.firstChild!;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 'careful'.length);
      const selection = window.getSelection()!;
      vi.spyOn(selection, 'rangeCount', 'get').mockReturnValue(1);
      vi.spyOn(selection, 'isCollapsed', 'get').mockReturnValue(false);
      vi.spyOn(selection, 'getRangeAt').mockReturnValue(range);
      const removeAllRanges = vi.spyOn(selection, 'removeAllRanges');
      const addRange = vi.spyOn(selection, 'addRange');
      stubRangeGeometry(new DOMRect(20, 30, 40, 10), 'careful');

      click(word);
      advance(50);

      expect(onSelect).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(textarea);
      expect(removeAllRanges).not.toHaveBeenCalled();
      expect(addRange).not.toHaveBeenCalled();
      expect(shadow.querySelector('.preserved-selection-layer')).not.toBeNull();
    } finally {
      textarea.remove();
    }
  });
});
