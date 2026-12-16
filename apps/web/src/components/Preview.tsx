import { observePaperLines, paperScale } from './paper-lines.js';
import { useEffect, useRef, type CSSProperties } from 'react';
import type { ParsedComments } from '@markroot/comments';
import type { SourceRange } from '@markroot/core';
import { documentBlockAt, type DocumentBlock } from '@markroot/document';
import { blockProgress, isScrollKey, ScrollIntentGate, viewportCenter } from './scroll-sync.js';
import { centerPoint, fontStack, isHtmlElement, revealPoint, type ViewerFont } from './dom-utils.js';
import { alignedRenderedToSource, alignedSourceToRendered, wordRangeAtOffset } from './inline-source-map.js';
import {
  decodeFragment,
  opensExternalPage,
  protectLocalObjectUrls,
  resolveWorkspaceLink,
  trustedDoiUrl,
} from './preview-utils.js';
import type { PairedPointerStore } from '../hooks/pointer-store.js';
import { replaceBlockedImages, sanitizePreviewHtml } from './preview-sanitize.js';
import {
  destroyAnimatedSvgControllers,
  mountAnimatedSvgFigure,
  updateAnimatedSvgColorSchemes,
} from './animated-svg-control.js';
import type { SvgColorScheme } from '../svg-figure.js';
import { applyRenderedTrackChanges, type RenderedReviewChange } from '../rendered-track-changes.js';

interface Props {
  html: string;
  objectUrls: readonly string[];
  animatedSvgs?: ReadonlyMap<string, string> | undefined;
  dark?: boolean | undefined;
  warnings: readonly string[];
  blocks: readonly DocumentBlock[];
  search: string;
  regularExpression: boolean;
  activeBlock?: string | undefined;
  scrollTarget?: string | undefined;
  scrollProgress?: number | undefined;
  scrollAlignment: 'center' | 'reveal';
  anchorTarget?: Readonly<{ id: string; request: number }> | undefined;
  allowRemoteResources: boolean;
  fontFamily: ViewerFont;
  /** Points on A4 paper, CSS pixels in continuous view. */
  fontSize: number;
  lineHeight?: number;
  justified: boolean;
  paper?: boolean;
  paperZoom?: number;
  lineNumbers?: boolean;
  trackChangesBaseHtml?: string | undefined;
  activeTrackChange?: Readonly<{ id: string; range: SourceRange; baseText: string }> | undefined;
  reviewChanges?: readonly RenderedReviewChange[] | undefined;
  reviewDecisions?: readonly Readonly<{ id: string; decision: 'pending' | 'accept' | 'reject' }>[] | undefined;
  comments?: ParsedComments | undefined;
  commenting?: boolean;
  activeCommentId?: string | undefined;
  onNavigate(id: string, sourceOffset?: number): void;
  onSelect(range: SourceRange): void;
  onCommentActivate(id: string): void;
  onScroll(id: string, progress: number): void;
  documentPath?: string | undefined;
  onOpenWorkspaceLink?(path: string, fragment?: string): void;
  pointerStore?: PairedPointerStore | undefined;
  pairedPointerEnabled?: boolean | undefined;
  mapSourceToPreviewOffset?: ((offset: number) => number) | undefined;
  mapPreviewToSourceOffset?: ((offset: number) => number) | undefined;
}

export function Preview({
  html,
  objectUrls,
  animatedSvgs,
  dark = false,
  warnings,
  blocks,
  search,
  regularExpression,
  activeBlock,
  scrollTarget,
  scrollProgress,
  scrollAlignment,
  anchorTarget,
  allowRemoteResources,
  fontFamily,
  fontSize,
  lineHeight,
  justified,
  paper = false,
  paperZoom = 100,
  lineNumbers = false,
  trackChangesBaseHtml,
  activeTrackChange,
  reviewChanges,
  reviewDecisions,
  comments,
  commenting = false,
  activeCommentId,
  onNavigate,
  onSelect,
  onCommentActivate,
  onScroll,
  documentPath,
  onOpenWorkspaceLink,
  pointerStore,
  pairedPointerEnabled = false,
  mapSourceToPreviewOffset,
  mapPreviewToSourceOffset,
}: Props) {
  const host = useRef<HTMLDivElement>(null);
  const preservedSelection = useRef<Range | undefined>(undefined);
  const preservedSourceSelection = useRef<SourceRange | undefined>(undefined);
  const pointerSelectionStart = useRef<{ offset: number; x: number; y: number; blockId: string } | undefined>(
    undefined,
  );
  const pointerSelectionActive = useRef(false);
  const selectionFinalizeTimer = useRef(0);
  const pendingNavigation = useRef<(() => void) | undefined>(undefined);
  const hoverFrame = useRef(0);
  const pendingHover = useRef<{ x: number; y: number } | undefined>(undefined);
  const clickPulse = useRef(0);
  const renderedSections = useRef<
    | {
        article: HTMLElement;
        allowRemoteResources: boolean;
        warningsKey: string;
        animatedSvgsKey: string;
        sections: RenderedSectionRecord[];
      }
    | undefined
  >(undefined);
  const latestColorScheme = useRef<SvgColorScheme>(dark ? 'dark' : 'light');
  latestColorScheme.current = dark ? 'dark' : 'light';
  const appliedReviewDecisions = useRef<{ article?: HTMLElement; decisions: Map<string, string> }>({
    decisions: new Map(),
  });
  const scrollIntent = useRef(new ScrollIntentGate());
  const latestOnScroll = useRef(onScroll);
  const latestOnNavigate = useRef(onNavigate);
  const latestOnSelect = useRef(onSelect);
  const latestOnCommentActivate = useRef(onCommentActivate);
  const latestBlocks = useRef(blocks);
  const latestPointerStore = useRef(pointerStore);
  const latestPairedPointerEnabled = useRef(pairedPointerEnabled);
  const latestMapToPreview = useRef(mapSourceToPreviewOffset);
  const latestMapToSource = useRef(mapPreviewToSourceOffset);
  latestOnScroll.current = onScroll;
  latestOnNavigate.current = onNavigate;
  latestOnSelect.current = onSelect;
  latestOnCommentActivate.current = onCommentActivate;
  latestBlocks.current = blocks;
  latestPointerStore.current = pointerStore;
  latestPairedPointerEnabled.current = pairedPointerEnabled;
  latestMapToPreview.current = mapSourceToPreviewOffset;
  latestMapToSource.current = mapPreviewToSourceOffset;
  const toCanonicalOffset = (offset: number) => latestMapToSource.current?.(offset) ?? offset;
  const toCanonicalRange = (range: SourceRange): SourceRange => {
    const from = toCanonicalOffset(range.from);
    const to = toCanonicalOffset(range.to);
    return { from: Math.min(from, to), to: Math.max(from, to) };
  };
  useEffect(() => {
    const hostElement = host.current;
    return () => {
      if (hostElement?.shadowRoot) destroyAnimatedSvgControllers(hostElement.shadowRoot);
      pendingNavigation.current?.();
      pendingNavigation.current = undefined;
      if (selectionFinalizeTimer.current) {
        const eventWindow = hostElement?.ownerDocument.defaultView ?? window;
        eventWindow.clearTimeout(selectionFinalizeTimer.current);
        selectionFinalizeTimer.current = 0;
      }
      if (hoverFrame.current) {
        const eventWindow = hostElement?.ownerDocument.defaultView ?? window;
        eventWindow.cancelAnimationFrame(hoverFrame.current);
        hoverFrame.current = 0;
      }
    };
  }, []);
  useEffect(() => {
    const shadow = host.current?.shadowRoot;
    if (!shadow) return;
    updateAnimatedSvgColorSchemes(shadow, dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => {
    if (!host.current) return;
    const ownerDocument = host.current.ownerDocument;
    const shadow = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' });
    const sanitizeOptions = { allowRemoteResources, baseUrl: ownerDocument.baseURI };
    const figureOptions = {
      animatedSvgs,
      allowRemoteResources,
      baseUrl: ownerDocument.baseURI,
      colorScheme: latestColorScheme.current,
    };
    const warningsKey = warnings.join('\0');
    const animatedSvgsKey = animatedSvgs ? [...animatedSvgs.keys()].join('\0') : '';

    const previous = renderedSections.current;
    const nextSections = !trackChangesBaseHtml && !search ? splitTopLevelSections(html) : undefined;
    if (
      previous &&
      previous.article.isConnected &&
      shadow.contains(previous.article) &&
      previous.allowRemoteResources === allowRemoteResources &&
      previous.warningsKey === warningsKey &&
      previous.animatedSvgsKey === animatedSvgsKey &&
      nextSections
    ) {
      previous.article.classList.toggle('justified', justified);
      const patched = patchArticleSections(
        previous.article,
        previous.sections,
        nextSections,
        objectUrls,
        sanitizeOptions,
        figureOptions,
        activeBlock,
      );
      if (patched) {
        preservedSelection.current = undefined;
        preservedSourceSelection.current = undefined;
        shadow.querySelector('.preserved-selection-layer')?.remove();
        renderedSections.current = {
          article: previous.article,
          allowRemoteResources,
          warningsKey,
          animatedSvgsKey,
          sections: patched,
        };
        return;
      }
    }

    destroyAnimatedSvgControllers(shadow);
    const article = ownerDocument.createElement('article');
    article.classList.toggle('justified', justified);
    // Remote references are stripped during sanitization so no fetch can start before a post-pass sees the element.
    article.innerHTML = sanitizePreviewHtml(protectLocalObjectUrls(html, objectUrls), sanitizeOptions);
    restoreLocalObjectUrls(article, objectUrls);
    secureLinks(article);
    replaceBlockedImages(article);
    prepareFigureImages(article, figureOptions);
    if (trackChangesBaseHtml) {
      const baseArticle = ownerDocument.createElement('article');
      baseArticle.innerHTML = sanitizePreviewHtml(trackChangesBaseHtml, sanitizeOptions);
      replaceBlockedImages(baseArticle);
      applyRenderedTrackChanges(article, baseArticle);
    }
    appendViewerWarnings(article, warnings);
    if (search) highlight(article, search, regularExpression);
    if (activeBlock)
      article.querySelector(`[data-block-id="${CSS.escape(activeBlock)}"]`)?.classList.add('active-block');
    const previousArticle = shadow.querySelector('article');
    if (previousArticle) previousArticle.replaceWith(article);
    else {
      const style = ownerDocument.createElement('style');
      style.textContent = previewStyle;
      const layout = ownerDocument.createElement('div');
      layout.className = 'preview-layout';
      layout.append(article);
      shadow.append(style, layout);
    }

    if (nextSections) {
      const domSections = [...article.children].filter(
        (child): child is HTMLElement => isHtmlElement(child) && child.localName === 'section',
      );
      renderedSections.current =
        domSections.length === nextSections.length
          ? {
              article,
              allowRemoteResources,
              warningsKey,
              animatedSvgsKey,
              sections: nextSections.map((section, index) => ({ ...section, element: domSections[index]! })),
            }
          : undefined;
    } else {
      renderedSections.current = undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- The active-block effect updates selection separately; rebuilding HTML on navigation destroys native selections.
  }, [
    html,
    objectUrls,
    animatedSvgs,
    warnings,
    search,
    regularExpression,
    allowRemoteResources,
    fontFamily,
    justified,
    trackChangesBaseHtml,
    reviewChanges,
  ]);
  useEffect(() => {
    const shadow = host.current?.shadowRoot;
    if (paper && shadow) return drawPaperSheets(shadow);
  }, [paper]);
  useEffect(() => {
    const layout = host.current?.shadowRoot?.querySelector<HTMLElement>('.preview-layout');
    if (layout && paper && lineNumbers) return observePaperLines(layout);
  }, [
    paper,
    lineNumbers,
    fontSize,
    html,
    lineHeight,
    fontFamily,
    justified,
    search,
    regularExpression,
    trackChangesBaseHtml,
    reviewChanges,
    reviewDecisions,
    warnings,
    animatedSvgs,
    objectUrls,
    allowRemoteResources,
  ]);
  useEffect(() => {
    const hostElement = host.current;
    const shadow = hostElement?.shadowRoot;
    const store = pointerStore;
    if (!hostElement || !shadow || !store) return;
    const mapOffset = (offset: number) => latestMapToPreview.current?.(offset) ?? offset;
    const mapRange = (range: SourceRange): SourceRange => {
      const from = mapOffset(range.from);
      const to = mapOffset(range.to);
      return { from: Math.min(from, to), to: Math.max(from, to) };
    };
    const draw = () => {
      const state = store.get();
      if (state.selection?.origin === 'source') {
        preservedSelection.current = undefined;
        preservedSourceSelection.current = undefined;
        shadow.querySelector('.preserved-selection-layer')?.remove();
      }
      const currentBlocks = latestBlocks.current;
      const sourceSel =
        state.selection &&
        (state.selection.origin === 'source' || (commenting && state.selection.range.from === state.selection.range.to))
          ? mapRange(state.selection.range)
          : undefined;
      drawPairedCaretLayer(shadow, currentBlocks, sourceSel);
      const sourceHover =
        latestPairedPointerEnabled.current && state.hover?.origin === 'source'
          ? {
              offset: mapOffset(state.hover.offset),
              range: state.hover.range ? mapRange(state.hover.range) : undefined,
            }
          : undefined;
      drawPairedHoverLayer(shadow, currentBlocks, sourceHover);
    };
    draw();
    const unsubscribe = store.subscribe(draw);
    const eventWindow = hostElement.ownerDocument.defaultView;
    const ResizeObserverClass = eventWindow?.ResizeObserver;
    const observer = ResizeObserverClass ? new ResizeObserverClass(draw) : undefined;
    if (!paper) observer?.observe(hostElement);
    return () => {
      unsubscribe();
      observer?.disconnect();
      shadow.querySelector('.paired-caret-layer')?.remove();
      shadow.querySelector('.paired-hover-layer')?.remove();
    };
  }, [
    pointerStore,
    commenting,
    pairedPointerEnabled,
    html,
    blocks,
    fontFamily,
    fontSize,
    lineHeight,
    justified,
    paper,
    trackChangesBaseHtml,
  ]);
  useEffect(() => {
    const hostElement = host.current;
    const store = pointerStore;
    if (!hostElement || !store) return;
    const ownerDocument = hostElement.ownerDocument;
    const eventWindow = ownerDocument.defaultView ?? window;
    let selectionFrame = 0;
    const onSelectionChange = () => {
      if (selectionFrame) return;
      selectionFrame = eventWindow.requestAnimationFrame(() => {
        selectionFrame = 0;
        const domRange = renderedSelectionRange(hostElement);
        if (!domRange) return;
        const sourceRange = renderedSourceRange(hostElement, latestBlocks.current, domRange);
        if (!sourceRange) return;
        const from = latestMapToSource.current?.(sourceRange.from) ?? sourceRange.from;
        const to = latestMapToSource.current?.(sourceRange.to) ?? sourceRange.to;
        store.setSelection({ origin: 'preview', range: { from: Math.min(from, to), to: Math.max(from, to) } });
      });
    };
    ownerDocument.addEventListener('selectionchange', onSelectionChange);
    return () => {
      eventWindow.cancelAnimationFrame(selectionFrame);
      ownerDocument.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [pointerStore]);
  useEffect(() => {
    const article = host.current?.shadowRoot?.querySelector<HTMLElement>('article');
    if (!article || !reviewDecisions || !reviewChanges) return;
    if (appliedReviewDecisions.current.article !== article)
      appliedReviewDecisions.current = { article, decisions: new Map() };
    const previous = appliedReviewDecisions.current.decisions;
    const changes = new Map(reviewChanges.map((change) => [change.id, change]));
    const restoreScroll = captureRenderedScrollAnchor(host.current?.parentElement, article, blocks, activeTrackChange);
    let changed = false;
    for (const { id, decision } of reviewDecisions) {
      if (previous.get(id) === decision) continue;
      const change = changes.get(id);
      if (change && decision !== 'pending') {
        applyRenderedReviewDecision(article, blocks, change, decision);
        changed = true;
      }
      previous.set(id, decision);
    }
    if (changed) restoreScroll();
  }, [html, trackChangesBaseHtml, blocks, activeTrackChange, reviewChanges, reviewDecisions]);
  useEffect(() => {
    const article = host.current?.shadowRoot?.querySelector<HTMLElement>('article');
    if (article) updateRenderedActiveChange(article, blocks, activeTrackChange);
  }, [html, trackChangesBaseHtml, blocks, activeTrackChange]);
  useEffect(() => {
    const shadow = host.current?.shadowRoot;
    shadow?.querySelectorAll('.active-block').forEach((element) => element.classList.remove('active-block'));
    if (activeBlock)
      shadow?.querySelector(`[data-block-id="${CSS.escape(activeBlock)}"]`)?.classList.add('active-block');
  }, [activeBlock, html]);
  useEffect(() => {
    const hostElement = host.current;
    const shadow = hostElement?.shadowRoot;
    if (!hostElement || !shadow) return;
    const draw = () =>
      drawCommentGutter(shadow, comments, blocks, activeCommentId, (id) => latestOnCommentActivate.current(id));
    draw();
    const eventWindow = hostElement.ownerDocument.defaultView;
    const ResizeObserverClass = eventWindow?.ResizeObserver;
    let width = hostElement.clientWidth;
    const observer = ResizeObserverClass
      ? new ResizeObserverClass(() => {
          const nextWidth = hostElement.clientWidth;
          if (Math.abs(nextWidth - width) < 1) return;
          width = nextWidth;
          draw();
        })
      : undefined;
    if (!paper) observer?.observe(hostElement);
    let cancelled = false;
    void hostElement.ownerDocument.fonts?.ready.then(() => {
      if (!cancelled) draw();
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [
    html,
    comments,
    blocks,
    activeCommentId,
    fontFamily,
    fontSize,
    lineHeight,
    justified,
    paper,
    trackChangesBaseHtml,
  ]);
  useEffect(() => {
    const target = scrollTarget
      ? host.current?.shadowRoot?.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(scrollTarget)}"]`)
      : undefined;
    if (target) {
      const container = host.current?.parentElement;
      const next = isHtmlElement(target.nextElementSibling) ? target.nextElementSibling : undefined;
      const eventWindow = target.ownerDocument.defaultView ?? window;
      scrollIntent.current.beginProgrammatic();
      const moved = container
        ? (scrollAlignment === 'center' ? centerPoint : revealPoint)(container, target, next, scrollProgress ?? 0)
        : (target.scrollIntoView({ block: 'center' }), true);
      if (!moved) scrollIntent.current.endProgrammatic();
      else eventWindow.requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
    }
  }, [scrollTarget, scrollProgress, scrollAlignment, html, paper, trackChangesBaseHtml]);
  useEffect(() => {
    if (anchorTarget)
      navigatePreviewAnchor(host.current, anchorTarget.id, blocks, scrollIntent.current, latestOnNavigate.current);
  }, [anchorTarget, blocks, html]);
  useEffect(() => {
    const container = host.current?.parentElement;
    if (!container) return;
    const eventWindow = container.ownerDocument.defaultView ?? window;
    let frame = 0;
    const handle = () => {
      if (!scrollIntent.current.shouldPublish()) return;
      scrollIntent.current.continueScroll();
      eventWindow.cancelAnimationFrame(frame);
      frame = eventWindow.requestAnimationFrame(() => {
        const blocks = [...(host.current?.shadowRoot?.querySelectorAll<HTMLElement>('[data-block-id]') ?? [])];
        if (!blocks.length) return;
        const center = viewportCenter(container.getBoundingClientRect());
        const current =
          [...blocks].reverse().find((block) => block.getBoundingClientRect().top <= center) ?? blocks[0]!;
        const index = blocks.indexOf(current);
        const next = blocks[index + 1];
        const start = current.getBoundingClientRect().top;
        latestOnScroll.current(
          current.dataset.blockId!,
          blockProgress(center, {
            from: start,
            to: next?.getBoundingClientRect().top ?? current.getBoundingClientRect().bottom,
          }),
        );
      });
    };
    const beginPointer = () => scrollIntent.current.beginPointer();
    const endPointer = () => scrollIntent.current.endPointer();
    const markWheel = () => scrollIntent.current.markIntent();
    const markKeyboard = (event: KeyboardEvent) => {
      if (isScrollKey(event)) scrollIntent.current.markIntent();
    };
    container.addEventListener('scroll', handle, { passive: true });
    container.addEventListener('wheel', markWheel, { passive: true });
    container.addEventListener('pointerdown', beginPointer, { passive: true });
    container.addEventListener('keydown', markKeyboard);
    eventWindow.addEventListener('pointerup', endPointer, { passive: true });
    eventWindow.addEventListener('pointercancel', endPointer, { passive: true });
    return () => {
      eventWindow.cancelAnimationFrame(frame);
      container.removeEventListener('scroll', handle);
      container.removeEventListener('wheel', markWheel);
      container.removeEventListener('pointerdown', beginPointer);
      container.removeEventListener('keydown', markKeyboard);
      eventWindow.removeEventListener('pointerup', endPointer);
      eventWindow.removeEventListener('pointercancel', endPointer);
    };
  }, [html]);
  const cancelPendingNavigation = () => {
    pendingNavigation.current?.();
    pendingNavigation.current = undefined;
  };
  const cancelPendingSelectionFinalize = () => {
    if (!selectionFinalizeTimer.current) return;
    const eventWindow = host.current?.ownerDocument.defaultView ?? window;
    eventWindow.clearTimeout(selectionFinalizeTimer.current);
    selectionFinalizeTimer.current = 0;
  };
  const finalizeRenderedSelection = () => {
    const currentBlocks = latestBlocks.current;
    const domRange = renderedSelectionRange(host.current) ?? preservedSelection.current;
    const selectedText = host.current?.ownerDocument.defaultView?.getSelection()?.toString() ?? '';
    const sourceRange =
      (domRange ? renderedSourceRange(host.current, currentBlocks, domRange) : undefined) ??
      preservedSourceSelection.current ??
      sourceRangeAroundPointer(currentBlocks, pointerSelectionStart.current, selectedText);
    if (!sourceRange) return false;
    cancelPendingNavigation();
    preservedSourceSelection.current = sourceRange;
    if (domRange) preservedSelection.current = domRange.cloneRange();
    if (host.current?.shadowRoot) drawPreservedSelection(host.current.shadowRoot, currentBlocks, sourceRange);
    latestPointerStore.current?.setSelection({ origin: 'preview', range: toCanonicalRange(sourceRange) });
    latestOnSelect.current(sourceRange);
    if (domRange)
      host.current?.ownerDocument.defaultView?.requestAnimationFrame(() =>
        restoreRenderedSelection(host.current, preservedSelection.current),
      );
    return true;
  };
  const finishSelectionAfterBrowserDefault = () => {
    const eventWindow = host.current?.ownerDocument.defaultView;
    if (!eventWindow) return;
    cancelPendingSelectionFinalize();
    selectionFinalizeTimer.current = eventWindow.setTimeout(() => {
      selectionFinalizeTimer.current = 0;
      finalizeRenderedSelection();
    }, 0);
  };
  useEffect(() => {
    const hostElement = host.current;
    if (!hostElement) return;
    const container = hostElement.parentElement ?? hostElement;
    const eventWindow = hostElement.ownerDocument.defaultView ?? window;
    const beginSelection = (event: PointerEvent) => {
      if (
        (typeof event.button === 'number' && event.button !== 0) ||
        isOnContainerScrollbar(container, event) ||
        event.composedPath().some((item) => isHtmlElement(item) && item.classList.contains('animated-svg-control'))
      )
        return;
      pointerSelectionActive.current = true;
      cancelPendingNavigation();
      cancelPendingSelectionFinalize();
      preservedSelection.current = undefined;
      preservedSourceSelection.current = undefined;
      pointerSelectionStart.current = sourcePointFromEvent(
        host.current,
        latestBlocks.current,
        event.composedPath(),
        event.clientX,
        event.clientY,
      );
      host.current?.shadowRoot?.querySelector('.preserved-selection-layer')?.remove();
    };
    const completeSelection = (event: PointerEvent) => {
      if (!pointerSelectionActive.current) return;
      pointerSelectionActive.current = false;
      const capturedRange = renderedSelectionRange(host.current)?.cloneRange();
      if (capturedRange) preservedSelection.current = capturedRange;
      const start = pointerSelectionStart.current;
      const end = sourcePointFromEvent(
        host.current,
        latestBlocks.current,
        event.composedPath(),
        event.clientX,
        event.clientY,
      );
      if (
        start &&
        end &&
        start.offset !== end.offset &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 3
      ) {
        preservedSourceSelection.current = {
          from: Math.min(start.offset, end.offset),
          to: Math.max(start.offset, end.offset),
        };
      }
      finishSelectionAfterBrowserDefault();
    };
    const cancelSelection = () => {
      pointerSelectionActive.current = false;
    };
    container.addEventListener('pointerdown', beginSelection);
    eventWindow.addEventListener('pointerup', completeSelection, true);
    eventWindow.addEventListener('pointercancel', cancelSelection, true);
    return () => {
      pointerSelectionActive.current = false;
      container.removeEventListener('pointerdown', beginSelection);
      eventWindow.removeEventListener('pointerup', completeSelection, true);
      eventWindow.removeEventListener('pointercancel', cancelSelection, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Handlers read latest props through refs so active drags survive re-renders.
  }, []);
  return (
    <div
      className={`preview${paper ? ' paper' : ''}${comments?.threads.length ? ' has-comments' : ''}`}
      ref={host}
      style={
        {
          '--paper-zoom': paperZoom / 100,
          '--viewer-font':
            paper && fontFamily === 'serif'
              ? `"Markroot Paper Serif", ${fontStack(fontFamily)}`
              : fontStack(fontFamily),
          '--viewer-size': `${fontSize}${paper ? 'pt' : 'px'}`,
          lineHeight: lineHeight || (paper ? 1.32 : 1.72),
        } as CSSProperties
      }
      onPointerMove={(event) => {
        if (!latestPairedPointerEnabled.current || !latestPointerStore.current || event.buttons !== 0) return;
        pendingHover.current = { x: event.clientX, y: event.clientY };
        if (hoverFrame.current) return;
        const eventWindow = host.current?.ownerDocument.defaultView ?? window;
        hoverFrame.current = eventWindow.requestAnimationFrame(() => {
          hoverFrame.current = 0;
          const point = pendingHover.current;
          pendingHover.current = undefined;
          const store = latestPointerStore.current;
          if (!point || !store || !latestPairedPointerEnabled.current) return;
          const hovered = fastHoverSourceAtPoint(host.current?.shadowRoot, latestBlocks.current, point.x, point.y);
          if (!hovered) {
            store.clearHover('preview');
            return;
          }
          store.setHover({
            origin: 'preview',
            offset: toCanonicalOffset(hovered.offset),
            range: hovered.range ? toCanonicalRange(hovered.range) : undefined,
          });
        });
      }}
      onPointerLeave={() => {
        pendingHover.current = undefined;
        if (hoverFrame.current) {
          const eventWindow = host.current?.ownerDocument.defaultView ?? window;
          eventWindow.cancelAnimationFrame(hoverFrame.current);
          hoverFrame.current = 0;
        }
        latestPointerStore.current?.clearHover('preview');
      }}
      onClick={(event) => {
        const selectedRange = renderedSelectionRange(host.current) ?? preservedSelection.current;
        if (
          preservedSourceSelection.current ||
          (selectedRange && renderedSourceRange(host.current, blocks, selectedRange))
        ) {
          event.preventDefault();
          finishSelectionAfterBrowserDefault();
          return;
        }
        const path = event.nativeEvent.composedPath();
        if (path.some((item) => isHtmlElement(item) && item.classList.contains('animated-svg-control'))) return;
        const doiLink = path.find(
          (item): item is HTMLElement => isHtmlElement(item) && item.hasAttribute('data-doi-url'),
        );
        if (doiLink && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          openTrustedDoi(doiLink.dataset.doiUrl, doiLink.ownerDocument.defaultView ?? window);
          return;
        }
        const link = path.find((item): item is HTMLElement => isHtmlElement(item) && item.localName === 'a');
        const href = link ? linkHref(link) : '';
        if (link && opensExternalPage(href)) {
          // Always a new browsing context: neither the app window nor the detached viewer popup may navigate away.
          event.preventDefault();
          (link.ownerDocument.defaultView ?? window).open(href, '_blank', 'noopener,noreferrer');
          return;
        }
        if (href.startsWith('#')) {
          event.preventDefault();
          navigatePreviewAnchor(host.current, decodeFragment(href.slice(1)), blocks, scrollIntent.current, onNavigate);
          return;
        }
        if (link && !opensExternalPage(href) && !/^mailto:/i.test(href)) {
          // Relative links would otherwise navigate the application window away from unsaved work.
          event.preventDefault();
          const target = documentPath ? resolveWorkspaceLink(href, documentPath) : undefined;
          if (target) onOpenWorkspaceLink?.(target.path, target.fragment);
          return;
        }
        if (link) return;
        const block = path.find(
          (item): item is HTMLElement => isHtmlElement(item) && item.hasAttribute('data-block-id'),
        );
        if (!block?.dataset.blockId) return;
        if (event.detail > 1) {
          event.preventDefault();
          finishSelectionAfterBrowserDefault();
          return;
        }
        const mapped = path.find((item): item is HTMLElement => isHtmlElement(item) && isAtomicSourceElement(item));
        const exact = mapped?.dataset.sourceOffset ? Number(mapped.dataset.sourceOffset) : undefined;
        const exactEnd = mapped?.dataset.sourceEnd ? Number(mapped.dataset.sourceEnd) : undefined;
        const sourceBlock = blocks.find((candidate) => candidate.id === block.dataset.blockId);
        const sourceOffset = Number.isFinite(exact)
          ? exact
          : sourceBlock
            ? sourceOffsetAtPoint(host.current?.shadowRoot, block, sourceBlock, event.clientX, event.clientY)
            : undefined;
        const blockId = block.dataset.blockId;
        if (sourceOffset !== undefined && latestPointerStore.current) {
          const canonicalFrom = toCanonicalOffset(sourceOffset);
          const canonicalTo =
            Number.isFinite(exactEnd) && exactEnd! > sourceOffset ? toCanonicalOffset(exactEnd!) : canonicalFrom;
          clickPulse.current += 1;
          latestPointerStore.current.setSelection({
            origin: 'preview',
            range: { from: Math.min(canonicalFrom, canonicalTo), to: Math.max(canonicalFrom, canonicalTo) },
            pulse: clickPulse.current,
          });
        }
        const eventWindow = block.ownerDocument.defaultView ?? window;
        const timer = eventWindow.setTimeout(() => {
          pendingNavigation.current = undefined;
          if (finalizeRenderedSelection()) return;
          if (commenting && sourceOffset !== undefined) {
            latestOnSelect.current({ from: sourceOffset, to: sourceOffset });
            return;
          }
          onNavigate(blockId, sourceOffset);
        }, 400);
        pendingNavigation.current = () => eventWindow.clearTimeout(timer);
      }}
      onDoubleClick={(event) => {
        event.preventDefault();
        finishSelectionAfterBrowserDefault();
      }}
    />
  );
}

// Chromium lays out one column per row, including a full-height final column.
// Only the decorative sheets need counting. Text stays in a single selectable article.
function drawPaperSheets(shadow: ShadowRoot) {
  const doc = shadow.ownerDocument;
  const view = doc.defaultView;
  const sheets = doc.createElement('div');
  sheets.className = 'paper-sheets';
  sheets.setAttribute('aria-hidden', 'true');
  const layout = shadow.querySelector<HTMLElement>('.preview-layout')!;
  const host = shadow.host as HTMLElement;
  layout.prepend(sheets);
  let lastScale: number | undefined;
  const draw = () => {
    const article = shadow.querySelector('article');
    if (!article) return;
    const scale = host.getBoundingClientRect().width / parseFloat(view?.getComputedStyle(layout).width ?? '') || 1;
    const previousScale = lastScale ?? scale;
    lastScale = scale;
    const pane = host.parentElement;
    const center = pane && pane.scrollTop > 0 ? pane.scrollTop + pane.clientHeight / 2 : 0;
    layout.style.setProperty('--paper-scale', String(scale));
    host.style.height = `${layout.getBoundingClientRect().height}px`;
    if (pane && center && previousScale !== scale) {
      pane.scrollTo({ top: (center * scale) / previousScale - pane.clientHeight / 2, behavior: 'instant' });
    }
    const style = view?.getComputedStyle(article);
    const height = parseFloat(style?.getPropertyValue('column-height') ?? '');
    const gap = parseFloat(style?.getPropertyValue('row-gap') ?? '');
    const count = height > 0 && gap >= 0 ? Math.max(1, Math.round((article.offsetHeight + gap) / (height + gap))) : 1;
    while (sheets.childElementCount < count) sheets.append(doc.createElement('div'));
    while (sheets.childElementCount > count) sheets.lastElementChild!.remove();
  };
  draw();
  const observer = view?.ResizeObserver ? new view.ResizeObserver(draw) : undefined;
  // The host height changes during draw. Observe only its available width to avoid a resize loop.
  const widthProbe = doc.createElement('div');
  widthProbe.style.cssText = 'position: absolute; inset: 0 0 auto; height: 0';
  shadow.prepend(widthProbe);
  observer?.observe(widthProbe);
  observer?.observe(layout);
  return () => {
    observer?.disconnect();
    widthProbe.remove();
    sheets.remove();
    layout.style.removeProperty('--paper-scale');
    host.style.removeProperty('height');
  };
}

const previewStyle = `
  :host { color: var(--ink); }
  article { position: relative; min-height: 100%; overflow-anchor: none; font-family: var(--viewer-font); font-size: var(--viewer-size); line-height: inherit; }
  .preview-layout { display: contents; }
  :host(.paper) .preview-layout {
    position: relative;
    display: flow-root;
    width: 210mm;
    font-size: var(--viewer-size);
    transform-origin: top left;
    transform: scale(var(--paper-scale, 1));
    --paper-height: 297mm;
    --paper-margin: 20mm;
    --paper-body: calc(var(--paper-height) - 2 * var(--paper-margin));
    --paper-gap: 18px;
  }
  :host(.paper) article {
    margin: var(--paper-margin);
    min-height: var(--paper-body);
    font-size: inherit;
    overflow-wrap: anywhere;
    column-count: 1;
    column-height: var(--paper-body);
    column-wrap: wrap;
    column-fill: auto;
    row-gap: calc(2 * var(--paper-margin) + var(--paper-gap));
  }
  :host(.paper) article p { margin-block: .55em; }
  :host(.paper) :is(h1,h2,h3,h4,h5,h6) { break-after: avoid; }
  :host(.paper) section:has(> :is(h1,h2,h3,h4,h5,h6)) { break-after: avoid; }
  :host(.paper) :is(figure, pre, .math-display, .mr-authors, tr) { break-inside: avoid; }
  :host(.paper) :is(pre, .table-scroll) { max-height: calc(var(--paper-body) - 5em); overflow: auto; }
  :host(.paper) img { max-height: calc(var(--paper-body) - 5em); object-fit: contain; }
  .paper-lines { position: absolute; inset: 0 auto 0 0; width: calc(var(--paper-margin) - 22px); pointer-events: none; user-select: none; color: var(--muted); font: 11px/1 Manrope, sans-serif; font-variant-numeric: tabular-nums; }
  .paper-lines span { position: absolute; right: 0; transform: translateY(-50%); }
  .paper-sheets { position: absolute; inset: 0; display: grid; grid-auto-rows: 1fr; gap: var(--paper-gap); pointer-events: none; user-select: none; counter-reset: sheet; }
  .paper-sheets > div {
    position: relative;
    background: var(--surface-strong);
    box-shadow: 0 0 0 1px var(--line), 0 2px 4px #0001, 0 6px 16px #0000000a;
    counter-increment: sheet;
  }
  .paper-sheets > div::after {
    content: counter(sheet);
    position: absolute;
    inset: auto 0 0;
    height: var(--paper-margin);
    display: grid;
    place-items: center;
    color: var(--muted);
    font: 500 11px Manrope, sans-serif;
    font-variant-numeric: tabular-nums;
  }
  .comment-gutter { position: absolute; inset: 0 0 auto 0; pointer-events: none; font-family: 'Manrope', sans-serif; font-size: max(11px, .68em); line-height: 1.4; }
  .preserved-selection-layer { position: absolute; inset: 0 0 auto 0; pointer-events: none; }
  .preserved-selection-highlight { position: absolute; z-index: 1; border-radius: .18em; background: color-mix(in srgb, var(--accent) 22%, transparent); box-shadow: inset 0 -.12em 0 color-mix(in srgb, var(--accent) 62%, transparent); }
  .paired-caret-layer { position: absolute; inset: 0 0 auto 0; pointer-events: none; z-index: 4; }
  .paired-selection-highlight { position: absolute; border-radius: .18em; background: color-mix(in srgb, var(--accent) 22%, transparent); box-shadow: inset 0 -.12em 0 color-mix(in srgb, var(--accent) 70%, transparent); }
  .paired-caret-word { position: absolute; border-radius: .16em; background: color-mix(in srgb, var(--accent) 11%, transparent); }
  .paired-caret-bar { position: absolute; width: 2px; border-radius: 1px; background: var(--accent); box-shadow: 0 0 0 1px var(--surface-strong); }
  .paired-caret-bar::before { content: ''; position: absolute; top: -3px; left: -2px; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 1px var(--surface-strong); }
  .paired-hover-layer { position: absolute; inset: 0 0 auto 0; pointer-events: none; z-index: 5; }
  .paired-hover-highlight { position: absolute; border-radius: .16em; background: color-mix(in srgb, var(--orange) 15%, transparent); box-shadow: inset 0 -.1em 0 color-mix(in srgb, var(--orange) 80%, transparent); }
  .paired-ghost-pointer { position: absolute; top: 0; left: 0; pointer-events: none; opacity: 0; transform: translate3d(var(--pointer-x, 0px), var(--pointer-y, 0px), 0); transition: transform 45ms linear, opacity 120ms ease; }
  .paired-ghost-pointer[data-visible="true"] { opacity: 1; }
  .paired-ghost-caret { display: block; width: 2px; height: var(--pointer-h, 18px); border-radius: 1px; background: var(--orange); box-shadow: 0 0 0 1px var(--surface-strong); }
  .paired-ghost-arrow { position: absolute; top: calc(var(--pointer-h, 18px) - 2px); left: -1px; fill: var(--orange); stroke: var(--surface-strong); stroke-width: 1.5; stroke-linejoin: round; filter: drop-shadow(0 2px 4px rgba(0, 0, 0, .22)); }
  .comment-highlight { position: absolute; z-index: 1; border-radius: .18em; background: color-mix(in srgb, var(--accent) 13%, transparent); box-shadow: inset 0 -.1em 0 color-mix(in srgb, var(--accent) 48%, transparent); transition: background-color 120ms ease, box-shadow 120ms ease; }
  .comment-highlight.active, .comment-highlight.hovered { background: color-mix(in srgb, var(--accent) 30%, transparent); box-shadow: inset 0 -.14em 0 var(--accent); }
  .comment-highlight.point { width: 2px; background: var(--accent); border-radius: 1px; }
  .comment-highlight.point::before { content: ''; position: absolute; top: -4px; left: -3px; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 1px var(--surface-strong); }
  .comment-highlight.point:is(.active, .hovered)::before { box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 25%, transparent); }
  .comment-card { position: absolute; z-index: 2; left: calc(100% + .65em); width: min(11em, 34%); padding: .7em .75em; pointer-events: auto; color: var(--ink); background: color-mix(in srgb, var(--surface-strong) 96%, transparent); border: max(1px, .07em) solid var(--line); border-left: .22em solid var(--accent); border-radius: .45em; box-shadow: 0 .3em 1.1em color-mix(in srgb, #000 12%, transparent); text-align: left; cursor: pointer; transition: border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease; }
  .comment-card:hover, .comment-card.active { border-color: var(--accent); box-shadow: 0 .4em 1.25em color-mix(in srgb, #000 17%, transparent); transform: translateX(-.12em); }
  .comment-card.resolved { opacity: .62; border-left-color: var(--muted); }
  .comment-card strong, .comment-card span { display: block; overflow: hidden; text-overflow: ellipsis; }
  .comment-card strong { margin-bottom: .28em; font-size: .95em; white-space: nowrap; }
  .comment-card span { display: -webkit-box; color: var(--muted); -webkit-box-orient: vertical; -webkit-line-clamp: 3; }
  .comment-card small { display: block; margin-top: .4em; color: var(--accent-strong); font-size: .78em; }
  article.justified p, article.justified li, article.justified blockquote { text-align: justify; text-justify: inter-word; hyphens: auto; }
  h1, h2, h3 { line-height: 1.18; letter-spacing: -.02em; }
  h1 { margin-top: .6em; font-size: 2.25em; }
  h2 { margin-top: 1.6em; font-size: 1.55em; }
  h3 { margin-top: 1.45em; font-size: 1.2em; }
  a { color: var(--accent-strong); }
  /* Title block: follows the layout of Pandoc's default Typst (PDF) template. */
  .mr-title-block { container-type: inline-size; margin: .4em 0 2.2em; text-align: center; }
  .mr-title-block .mr-title { margin: 0; font-size: 2em; line-height: 1.2; }
  .mr-thanks-mark { font-size: .55em; vertical-align: super; line-height: 0; }
  .mr-subtitle { margin: .45em 0 0; font-size: 1.3em; font-weight: 700; line-height: 1.3; }
  .mr-authors { display: grid; gap: 1.5em 1.2em; margin-top: 1.6em; }
  .mr-authors-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mr-authors-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .mr-author > span { display: block; overflow-wrap: anywhere; }
  .mr-author-affiliation, .mr-author-contact { font-size: .92em; line-height: 1.45; }
  .mr-author-contact a { color: inherit; }
  .mr-date { margin: 1.1em 0 0; }
  .mr-abstract { margin: 1.4em 2em 0; text-align: left; }
  article.justified .mr-abstract p { text-align: justify; }
  .mr-abstract p { margin: .5em 0 0; }
  .mr-abstract p:first-child { margin-top: 0; }
  .mr-abstract-title { margin-right: .6em; font-weight: 600; }
  .mr-thanks { margin: 1.4em 0 0; color: var(--muted); font-size: .85em; text-align: left; }
  @container (max-width: 34em) { .mr-authors-2, .mr-authors-3 { grid-template-columns: minmax(0, 1fr); } .mr-abstract { margin-inline: 0; } }
  [data-block-id] { position: relative; margin-inline: -.706em; padding-inline: .706em; border-radius: .294em; scroll-margin-block: 40vh; transition: background-color 120ms ease, box-shadow 120ms ease; }
  [data-block-id].active-block { background: color-mix(in srgb, var(--accent) 9%, transparent); box-shadow: -.176em 0 0 var(--accent); }
  .mr-hidden, [data-block-id].mr-hidden.active-block { height: 0; min-height: 0; margin: 0; padding: 0; overflow: hidden; background: transparent; box-shadow: none; }
  .chunk-output-placeholder, .computed-caption { color: var(--muted); font-size: .85em; font-style: italic; }
  .chunk-figure-placeholder { display: grid; place-items: center; min-height: 8em; padding: 1em; color: var(--muted); background: var(--surface-strong); border: 1px dashed var(--line); border-radius: .35em; font-size: .85em; }
  :not(pre) > code.inline-expression { color: var(--muted); background: color-mix(in srgb, var(--muted) 8%, transparent); border-bottom: 1px dotted var(--line-strong); font-size: .8em; }
  pre { overflow: auto; padding: .824em; color: #d5e7e2; background: #111a18; border-radius: .412em; }
  code { font-family: 'IBM Plex Mono', monospace; font-size: .86em; }
  :not(pre) > code { padding: .12em .34em; color: var(--accent-strong); background: var(--accent-soft); border-radius: .205em; }
  figure { margin: 1.7em auto; text-align: center; }
  figure img { display: block; max-width: 100%; height: auto; margin: auto; border-radius: .235em; }
  .animated-svg-figure { position: relative; display: inline-block; max-width: 100%; vertical-align: middle; }
  figure .animated-svg-figure { display: block; width: fit-content; max-width: 100%; margin: auto; }
  .animated-svg-stage { display: block; width: 100%; }
  .animated-svg-control { position: absolute; top: .45em; right: .45em; z-index: 2; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; color: var(--ink); background: color-mix(in srgb, var(--surface-strong) 88%, transparent); border: max(1px, .06em) solid var(--line-strong); border-radius: 50%; box-shadow: 0 .18em .6em color-mix(in srgb, #000 14%, transparent); cursor: pointer; opacity: .78; backdrop-filter: blur(6px); transition: opacity 120ms ease, border-color 120ms ease, background-color 120ms ease, color 120ms ease; }
  .animated-svg-figure:hover .animated-svg-control, .animated-svg-control:hover, .animated-svg-control:focus-visible, .animated-svg-control[data-animation-state="paused"], .animated-svg-control[data-animation-state="finished"] { opacity: 1; }
  .animated-svg-control:hover, .animated-svg-control:focus-visible { border-color: var(--accent); color: var(--accent-strong); background: var(--surface-strong); }
  figure.figure-align-left, figure.figure-align-left figcaption { text-align: left; }
  figure.figure-align-left img, figure.figure-align-left .animated-svg-figure { margin-left: 0; margin-right: auto; }
  figure.figure-align-right, figure.figure-align-right figcaption { text-align: right; }
  figure.figure-align-right img, figure.figure-align-right .animated-svg-figure { margin-left: auto; margin-right: 0; }
  figcaption { max-width: 68ch; margin: .65em auto 0; color: var(--muted); font-size: .88em; line-height: 1.45; text-align: center; }
  figure[data-caption-location="top"] figcaption { margin-top: 0; margin-bottom: .65em; }
  .figure-label { color: var(--ink); font-weight: 600; }
  .section-number { margin-right: .18em; color: var(--accent-strong); font-variant-numeric: tabular-nums; }
  .table-figure { text-align: left; }
  .table-figure figcaption { max-width: none; margin: 0 0 .55em; text-align: left; }
  .table-label { color: var(--ink); font-weight: 600; }
  .table-scroll { overflow-x: auto; }
  .image-missing { display: grid; place-items: center; min-height: 8.824em; padding: 1.294em; color: var(--muted); background: color-mix(in srgb, var(--surface-strong) 76%, transparent); border: max(1px, .059em) dashed var(--line-strong); border-radius: .353em; font-family: 'Manrope', sans-serif; text-align: center; }
  .image-missing strong { color: var(--ink); font-size: .86em; }
  .image-missing code { max-width: 100%; margin-top: .4em; overflow-wrap: anywhere; color: var(--muted); background: transparent; }
  .viewer-warnings { margin: 0 0 1.3em; padding: .65em .8em; color: var(--muted); background: var(--surface-strong); border: max(1px, .077em) solid var(--line); border-radius: .464em; font: .76em/1.45 'Manrope', sans-serif; }
  .viewer-warnings summary { cursor: pointer; color: var(--ink); font-weight: 600; }
  .viewer-warnings ul { margin: .55em 0 0; padding-left: 1.3em; }
  .figure-layout { display: grid; gap: 1.25em; align-items: start; }
  .figure-layout.layout-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .figure-layout.layout-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .figure-layout.layout-cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .figure-layout figure { margin-block: .7em; }
  .math-inline { display: inline-flex; align-items: baseline; margin-inline: .08em; }
  .math-display { position: relative; display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 1em; margin: 1.35em 0; overflow-x: auto; padding: .6em 0; }
  .math-display > .katex { justify-self: center; }
  .equation-number { color: var(--muted); font-size: .86em; font-variant-numeric: tabular-nums; }
  math { font-size: 1.06em; }
  .citation a { color: var(--accent-strong); text-decoration: none; border-bottom: 1px dotted currentColor; }
  .citation-pending { color: var(--orange); background: color-mix(in srgb, var(--orange) 12%, transparent); border-bottom: 1px dotted currentColor; border-radius: .16em; padding-inline: .14em; }
  .citation-error { color: var(--danger); background: var(--danger-soft); text-decoration: underline wavy currentColor; text-underline-offset: .14em; border-radius: .16em; padding-inline: .14em; }
  .citation-unresolved { color: var(--danger); border-bottom: 1px dotted currentColor; }
  .doi-link { overflow-wrap: anywhere; font-size: .86em; }
  .references { margin-top: 3em; padding-top: 1em; border-top: 1px solid var(--line); }
  .references.references-explicit { margin-top: 0; padding-top: 0; border-top: 0; }
  .references ol { padding-left: 1.4em; }
  .references li { margin: .7em 0; padding-left: .35em; }
  table { width: 100%; margin: 1.4em 0; border-collapse: collapse; font-size: .94em; }
  th, td { padding: .55em .7em; border-bottom: 1px solid var(--line); text-align: left; }
  th { font-family: 'Manrope', sans-serif; font-size: .86em; letter-spacing: .02em; }
  tbody tr:hover { background: color-mix(in srgb, var(--accent) 6%, transparent); }
  mark { color: inherit; background: #ffd76a; border-radius: .118em; }
  ins.render-track-insert { color: var(--accent-strong); background: var(--accent-soft); text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: .12em; border-radius: .12em; }
  del.render-track-delete { margin-inline: .06em; padding-inline: .08em; color: var(--danger); background: var(--danger-soft); text-decoration: line-through; text-decoration-thickness: .09em; border-radius: .12em; white-space: pre-wrap; }
  ins.render-track-insert[data-review-decision="accept"] { color: inherit; background: transparent; text-decoration: none; }
  del.render-track-delete[data-review-decision="accept"] { display: none; }
  ins.render-track-insert[data-review-decision="reject"] { display: none; }
  del.render-track-delete[data-review-decision="reject"] { margin-inline: 0; padding-inline: 0; color: inherit; background: transparent; text-decoration: none; }
  .render-review-active { font-weight: 700; }
  .remote-resource-placeholder { display: block; padding: 1.333em; color: var(--muted); background: var(--surface-strong); border: max(1px, .083em) dashed var(--line-strong); border-radius: .5em; font-family: 'Manrope', sans-serif; font-size: .706em; text-align: center; }
  @media (max-width: 640px) { .figure-layout { grid-template-columns: 1fr !important; } }
`;

const GENERATED_TEXT_SELECTOR =
  'del.render-track-delete, .section-number, .figure-label, .table-label, .equation-number, .animated-svg-control';
const NON_ATOMIC_SOURCE_TAGS = new Set(['section', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

interface ParsedSection {
  readonly raw: string;
  readonly key: string;
  readonly baseFrom: number;
  readonly normalized: string;
}

interface RenderedSectionRecord extends ParsedSection {
  readonly element: HTMLElement;
}

interface TextMappingScope {
  readonly root: HTMLElement;
  readonly sourceFrom: number;
  readonly sourceText: string;
}

function isAtomicSourceElement(element: HTMLElement): boolean {
  return element.hasAttribute('data-source-offset') && !NON_ATOMIC_SOURCE_TAGS.has(element.localName);
}

function isIgnoredRenderedText(node: Text, ignoreDeleted = true): boolean {
  const parent = node.parentElement;
  if (!parent) return false;
  if (ignoreDeleted && parent.closest(GENERATED_TEXT_SELECTOR)) return true;
  return false;
}

function atomicSourceRange(element: Element | null, scopeRoot: HTMLElement): SourceRange | undefined {
  let current = element?.closest<HTMLElement>('[data-source-offset][data-source-end]') ?? null;
  while (current && current !== scopeRoot && scopeRoot.contains(current)) {
    if (isAtomicSourceElement(current)) {
      const from = Number(current.dataset.sourceOffset);
      const to = Number(current.dataset.sourceEnd);
      if (Number.isFinite(from) && Number.isFinite(to) && to > from) return { from, to };
    }
    current = current.parentElement?.closest<HTMLElement>('[data-source-offset][data-source-end]') ?? null;
  }
  return undefined;
}

function findAtomicElementForOffset(scopeRoot: HTMLElement, sourceOffset: number): HTMLElement | undefined {
  let best: { element: HTMLElement; span: number } | undefined;
  for (const element of scopeRoot.querySelectorAll<HTMLElement>('[data-source-offset][data-source-end]')) {
    if (!isAtomicSourceElement(element)) continue;
    const from = Number(element.dataset.sourceOffset);
    const to = Number(element.dataset.sourceEnd);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    if (sourceOffset < from || sourceOffset > to) continue;
    const span = to - from;
    if (!best || span < best.span) best = { element, span };
  }
  return best?.element;
}

function mappingScopeFor(element: Element | null, blockElement: HTMLElement, block: DocumentBlock): TextMappingScope {
  const caption = element?.closest<HTMLElement>('figcaption[data-caption-from][data-caption-to]');
  if (caption && blockElement.contains(caption)) {
    const from = Number(caption.dataset.captionFrom);
    const to = Number(caption.dataset.captionTo);
    if (Number.isFinite(from) && Number.isFinite(to) && to > from && from >= block.from && to <= block.to) {
      return { root: caption, sourceFrom: from, sourceText: block.text.slice(from - block.from, to - block.from) };
    }
  }
  return { root: blockElement, sourceFrom: block.from, sourceText: block.text };
}

function findCaptionScopeForOffset(
  blockElement: HTMLElement,
  block: DocumentBlock,
  sourceOffset: number,
): TextMappingScope | undefined {
  for (const caption of blockElement.querySelectorAll<HTMLElement>('figcaption[data-caption-from][data-caption-to]')) {
    const from = Number(caption.dataset.captionFrom);
    const to = Number(caption.dataset.captionTo);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    if (sourceOffset >= from && sourceOffset <= to && from >= block.from && to <= block.to) {
      return { root: caption, sourceFrom: from, sourceText: block.text.slice(from - block.from, to - block.from) };
    }
  }
  return undefined;
}

function splitTopLevelSections(html: string): ParsedSection[] | undefined {
  const trimmed = html.trim();
  if (!trimmed.startsWith('<section')) return undefined;
  const sections: ParsedSection[] = [];
  let cursor = 0;
  let refCount = 0;
  while (cursor < trimmed.length) {
    while (cursor < trimmed.length && /\s/.test(trimmed[cursor]!)) cursor += 1;
    if (cursor >= trimmed.length) break;
    if (!trimmed.startsWith('<section', cursor)) return undefined;
    let depth = 0;
    let scan = cursor;
    let end = -1;
    while (scan < trimmed.length) {
      const nextOpen = trimmed.indexOf('<section', scan);
      const nextClose = trimmed.indexOf('</section>', scan);
      if (nextClose < 0) return undefined;
      if (nextOpen >= 0 && nextOpen < nextClose && /[\s>]/.test(trimmed[nextOpen + 8] ?? '')) {
        depth += 1;
        scan = nextOpen + 8;
      } else {
        depth -= 1;
        scan = nextClose + 10;
        if (depth === 0) {
          end = scan;
          break;
        }
      }
    }
    if (end < 0) return undefined;
    const raw = trimmed.slice(cursor, end);
    const tagEnd = raw.indexOf('>');
    const openTag = tagEnd >= 0 ? raw.slice(0, tagEnd + 1) : '';
    const blockId = /data-block-id="([^"]+)"/.exec(openTag)?.[1];
    const baseFromMatch = /data-source-from="(\d+)"/.exec(openTag)?.[1];
    const baseFrom = baseFromMatch ? Number(baseFromMatch) : 0;
    const key = blockId ?? `__section_${refCount++}`;
    const normalized =
      baseFrom === 0
        ? raw
        : raw.replace(
            / (data-(?:source-from|source-to|source-offset|source-end|caption-from|caption-to))="(\d+)"/g,
            (_whole, attr: string, value: string) => ` ${attr}="${Number(value) - baseFrom}"`,
          );
    sections.push({ raw, key, baseFrom, normalized });
    cursor = end;
  }
  return sections.length ? sections : undefined;
}

function shiftElementSourceAttributes(element: HTMLElement, delta: number): void {
  if (!delta) return;
  const attrs = [
    'data-source-from',
    'data-source-to',
    'data-source-offset',
    'data-source-end',
    'data-caption-from',
    'data-caption-to',
  ];
  const shiftOne = (target: Element) => {
    for (const attr of attrs) {
      const value = target.getAttribute(attr);
      if (value === null) continue;
      const numeric = Number(value);
      if (Number.isFinite(numeric)) target.setAttribute(attr, String(numeric + delta));
    }
  };
  shiftOne(element);
  for (const descendant of element.querySelectorAll(
    '[data-source-offset], [data-source-end], [data-caption-from], [data-caption-to]',
  )) {
    shiftOne(descendant);
  }
}

interface FigurePrepareOptions {
  readonly animatedSvgs: ReadonlyMap<string, string> | undefined;
  readonly allowRemoteResources: boolean;
  readonly baseUrl: string;
  readonly colorScheme: SvgColorScheme;
}

function buildSectionElement(
  ownerDocument: Document,
  sectionHtml: string,
  objectUrls: readonly string[],
  sanitizeOptions: { allowRemoteResources: boolean; baseUrl: string },
  figureOptions: FigurePrepareOptions,
  activeBlock: string | undefined,
): HTMLElement | undefined {
  const wrapper = ownerDocument.createElement('div');
  wrapper.innerHTML = sanitizePreviewHtml(protectLocalObjectUrls(sectionHtml, objectUrls), sanitizeOptions);
  const element = wrapper.firstElementChild;
  if (!isHtmlElement(element) || element.localName !== 'section') return undefined;
  restoreLocalObjectUrls(element, objectUrls);
  secureLinks(element);
  replaceBlockedImages(element);
  prepareFigureImages(element, figureOptions);
  if (activeBlock && element.dataset.blockId === activeBlock) element.classList.add('active-block');
  return element;
}

function patchArticleSections(
  article: HTMLElement,
  previous: readonly RenderedSectionRecord[],
  next: readonly ParsedSection[],
  objectUrls: readonly string[],
  sanitizeOptions: { allowRemoteResources: boolean; baseUrl: string },
  figureOptions: FigurePrepareOptions,
  activeBlock: string | undefined,
): RenderedSectionRecord[] | undefined {
  const ownerDocument = article.ownerDocument;
  // Fast path: identical section sequence (typical typing inside one paragraph/caption/heading).
  if (previous.length === next.length && previous.every((item, index) => item.key === next[index]!.key)) {
    const updated: RenderedSectionRecord[] = [];
    for (let i = 0; i < next.length; i += 1) {
      const prevItem = previous[i]!;
      const nextItem = next[i]!;
      if (prevItem.normalized === nextItem.normalized) {
        if (prevItem.baseFrom !== nextItem.baseFrom) {
          shiftElementSourceAttributes(prevItem.element, nextItem.baseFrom - prevItem.baseFrom);
        }
        updated.push({ ...nextItem, element: prevItem.element });
      } else {
        const replacement = buildSectionElement(
          ownerDocument,
          nextItem.raw,
          objectUrls,
          sanitizeOptions,
          figureOptions,
          activeBlock,
        );
        if (!replacement) return undefined;
        destroyAnimatedSvgControllers(prevItem.element);
        prevItem.element.replaceWith(replacement);
        updated.push({ ...nextItem, element: replacement });
      }
    }
    return updated;
  }

  // Structural change (block split/inserted/deleted): reuse unchanged sections by normalized HTML.
  const reusable = new Map<string, RenderedSectionRecord[]>();
  for (const item of previous) {
    const bucket = reusable.get(item.normalized);
    if (bucket) bucket.push(item);
    else reusable.set(item.normalized, [item]);
  }
  const used = new Set<HTMLElement>();
  const updated: RenderedSectionRecord[] = [];
  for (const nextItem of next) {
    const bucket = reusable.get(nextItem.normalized);
    const reused = bucket?.shift();
    if (reused) {
      used.add(reused.element);
      if (reused.baseFrom !== nextItem.baseFrom) {
        shiftElementSourceAttributes(reused.element, nextItem.baseFrom - reused.baseFrom);
      }
      if (reused.key !== nextItem.key && !nextItem.key.startsWith('__section_')) {
        reused.element.dataset.blockId = nextItem.key;
      }
      reused.element.classList.toggle(
        'active-block',
        Boolean(activeBlock && reused.element.dataset.blockId === activeBlock),
      );
      updated.push({ ...nextItem, element: reused.element });
    } else {
      const created = buildSectionElement(
        ownerDocument,
        nextItem.raw,
        objectUrls,
        sanitizeOptions,
        figureOptions,
        activeBlock,
      );
      if (!created) return undefined;
      updated.push({ ...nextItem, element: created });
    }
  }
  for (const item of previous) {
    if (!used.has(item.element)) {
      destroyAnimatedSvgControllers(item.element);
      item.element.remove();
    }
  }
  // Keep overlays (comment-gutter, paired layers) after all sections, inserting only moved/new nodes.
  const firstOverlay = [...article.children].find(
    (child) => isHtmlElement(child) && child.localName !== 'section' && !child.classList.contains('viewer-warnings'),
  );
  let anchor: Element | null = article.querySelector(':scope > .viewer-warnings');
  for (const record of updated) {
    const expectedNext = anchor ? anchor.nextElementSibling : article.firstElementChild;
    if (record.element !== expectedNext) {
      if (anchor) anchor.after(record.element);
      else article.insertBefore(record.element, firstOverlay ?? article.firstChild);
    }
    anchor = record.element;
  }
  return updated;
}

function caretAtPoint(
  ownerDocument: Document,
  shadow: ShadowRoot,
  x: number,
  y: number,
): { node: Node; offset: number } | undefined {
  const documentWithCaret = ownerDocument as Document & {
    caretPositionFromPoint?(
      x: number,
      y: number,
      options?: { shadowRoots?: readonly ShadowRoot[] },
    ): { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?(x: number, y: number): Range | null;
  };
  const caret = documentWithCaret.caretPositionFromPoint?.(x, y, { shadowRoots: [shadow] });
  if (caret) return { node: caret.offsetNode, offset: caret.offset };
  const legacy = documentWithCaret.caretRangeFromPoint?.(x, y);
  return legacy ? { node: legacy.startContainer, offset: legacy.startOffset } : undefined;
}

function visibleTextOffsetAtDomPosition(blockElement: HTMLElement, node: Node, offset: number): number {
  const ownerDocument = blockElement.ownerDocument;
  const range = ownerDocument.createRange();
  range.selectNodeContents(blockElement);
  try {
    range.setEnd(node, offset);
  } catch {
    return 0;
  }
  const showText = ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = ownerDocument.createTreeWalker(blockElement, showText);
  let consumed = 0;
  while (walker.nextNode()) {
    const textNode = walker.currentNode as Text;
    if (isIgnoredRenderedText(textNode, true)) continue;
    if (textNode === node) return consumed + Math.max(0, Math.min(offset, textNode.length));
    if (range.comparePoint(textNode, textNode.length) === 0) {
      consumed += textNode.length;
    } else if (range.comparePoint(textNode, 0) > 0) {
      break;
    }
  }
  return consumed;
}

function fastHoverSourceAtPoint(
  shadow: ShadowRoot | null | undefined,
  blocks: readonly DocumentBlock[],
  x: number,
  y: number,
): { offset: number; range?: SourceRange | undefined } | undefined {
  if (!shadow) return undefined;
  const ownerDocument = shadow.host.ownerDocument;
  const hitElement =
    typeof shadow.elementFromPoint === 'function'
      ? shadow.elementFromPoint(x, y)
      : ownerDocument.elementFromPoint(x, y);
  const blockElement = hitElement?.closest<HTMLElement>('[data-block-id]');
  if (!blockElement?.dataset.blockId) return undefined;
  const block = blocks.find((candidate) => candidate.id === blockElement.dataset.blockId);
  if (!block) return undefined;

  const atomic = atomicSourceRange(hitElement, blockElement);
  if (atomic) return { offset: atomic.from, range: atomic };

  const caret = caretAtPoint(ownerDocument, shadow, x, y);
  if (!caret || !blockElement.contains(caret.node)) return undefined;
  const caretElement = elementForNode(caret.node);
  const caretAtomic = atomicSourceRange(caretElement, blockElement);
  if (caretAtomic) return { offset: caretAtomic.from, range: caretAtomic };

  const scope = mappingScopeFor(caretElement ?? hitElement, blockElement, block);
  const rendered = currentRenderedText(scope.root);
  if (!rendered) return { offset: scope.sourceFrom };
  const visibleOffset = visibleTextOffsetAtDomPosition(scope.root, caret.node, caret.offset);
  const localSource = alignedRenderedToSource(scope.sourceText, rendered, visibleOffset);
  const word = wordRangeAtOffset(rendered, visibleOffset);
  const rangeFrom = scope.sourceFrom + alignedRenderedToSource(scope.sourceText, rendered, word.from);
  const rangeTo = scope.sourceFrom + alignedRenderedToSource(scope.sourceText, rendered, word.to);
  return {
    offset: scope.sourceFrom + localSource,
    range: rangeTo > rangeFrom ? { from: rangeFrom, to: rangeTo } : undefined,
  };
}

function sourceOffsetAtPoint(
  shadow: ShadowRoot | null | undefined,
  blockElement: HTMLElement,
  block: DocumentBlock,
  x: number,
  y: number,
): number {
  if (!shadow) return block.from;
  const ownerDocument = blockElement.ownerDocument;
  const caret = caretAtPoint(ownerDocument, shadow, x, y);
  let node = caret?.node;
  let offset = caret?.offset;
  if (!node || offset === undefined || !blockElement.contains(node)) {
    const nearest = nearestTextCaret(blockElement, x, y);
    node = nearest?.node;
    offset = nearest?.offset;
  }
  if (!node || offset === undefined) return block.from;
  const nodeElement = elementForNode(node);
  const atomic = atomicSourceRange(nodeElement, blockElement);
  if (atomic) return atomic.from;
  const scope = mappingScopeFor(nodeElement, blockElement, block);
  const rendered = currentRenderedText(scope.root);
  const visibleOffset = visibleTextOffsetAtDomPosition(scope.root, node, offset);
  return scope.sourceFrom + alignedRenderedToSource(scope.sourceText, rendered, visibleOffset);
}

function sourcePointFromEvent(
  host: HTMLDivElement | null,
  blocks: readonly DocumentBlock[],
  path: readonly EventTarget[],
  x: number,
  y: number,
): { offset: number; x: number; y: number; blockId: string } | undefined {
  const blockElement = path.find(
    (item): item is HTMLElement => isHtmlElement(item) && item.hasAttribute('data-block-id'),
  );
  const block = blocks.find((candidate) => candidate.id === blockElement?.dataset.blockId);
  if (!host?.shadowRoot || !blockElement || !block) return undefined;
  return { offset: sourceOffsetAtPoint(host.shadowRoot, blockElement, block, x, y), x, y, blockId: block.id };
}

function sourceRangeAroundPointer(
  blocks: readonly DocumentBlock[],
  pointer: { offset: number; blockId: string } | undefined,
  selectedText: string,
): SourceRange | undefined {
  const needle = selectedText.trim();
  const block = blocks.find((candidate) => candidate.id === pointer?.blockId);
  if (!pointer || !block || !needle) return undefined;
  const source = block.text.toLocaleLowerCase();
  const target = needle.toLocaleLowerCase();
  const candidates: number[] = [];
  let index = source.indexOf(target);
  while (index >= 0) {
    candidates.push(index);
    index = source.indexOf(target, index + Math.max(1, target.length));
  }
  if (!candidates.length) return undefined;
  const localPointer = pointer.offset - block.from;
  const start = candidates.reduce((nearest, candidate) => {
    const distance =
      localPointer < candidate
        ? candidate - localPointer
        : localPointer > candidate + target.length
          ? localPointer - candidate - target.length
          : 0;
    const nearestDistance =
      localPointer < nearest
        ? nearest - localPointer
        : localPointer > nearest + target.length
          ? localPointer - nearest - target.length
          : 0;
    return distance < nearestDistance ? candidate : nearest;
  });
  return { from: block.from + start, to: block.from + start + needle.length };
}

function isOnContainerScrollbar(container: HTMLElement, event: PointerEvent): boolean {
  if (event.target !== container) return false;
  const rect = container.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const x = event.clientX - rect.left - container.clientLeft;
  const y = event.clientY - rect.top - container.clientTop;
  return x < 0 || x >= container.clientWidth || y < 0 || y >= container.clientHeight;
}

function selectionEndpoints(
  selection: Selection,
  shadow: ShadowRoot,
): { startContainer: Node; startOffset: number; endContainer: Node; endOffset: number } | undefined {
  if (typeof selection.getComposedRanges === 'function') {
    try {
      const composed = selection.getComposedRanges({ shadowRoots: [shadow] })[0];
      if (composed) return composed.collapsed ? undefined : composed;
    } catch {
      /* Fall back to getRangeAt for engines without dictionary-argument getComposedRanges. */
    }
  }
  if (selection.isCollapsed || selection.rangeCount === 0) return undefined;
  return selection.getRangeAt(0);
}

function renderedSelectionRange(host: HTMLDivElement | null): Range | undefined {
  const shadow = host?.shadowRoot;
  const selection = host?.ownerDocument.defaultView?.getSelection();
  if (!host || !shadow || !selection) return undefined;
  const raw = selectionEndpoints(selection, shadow);
  if (!raw) return undefined;
  const startInShadow = shadow.contains(raw.startContainer);
  const endInShadow = shadow.contains(raw.endContainer);
  if (startInShadow && endInShadow) {
    const range = host.ownerDocument.createRange();
    try {
      range.setStart(raw.startContainer, raw.startOffset);
      range.setEnd(raw.endContainer, raw.endOffset);
      return range.collapsed ? undefined : range;
    } catch {
      return undefined;
    }
  }
  const article = shadow.querySelector<HTMLElement>('article');
  if (!article) return undefined;
  if (!startInShadow && !endInShadow) {
    const container = host.parentElement;
    if (!container || raw.startContainer !== container || raw.endContainer !== container) return undefined;
    const hostIndex = [...container.childNodes].indexOf(host);
    if (hostIndex < 0 || raw.startOffset > hostIndex || raw.endOffset <= hostIndex) return undefined;
  }
  const range = host.ownerDocument.createRange();
  try {
    if (startInShadow) range.setStart(raw.startContainer, raw.startOffset);
    else range.setStart(article, 0);
    if (endInShadow) range.setEnd(raw.endContainer, raw.endOffset);
    else range.setEnd(article, article.childNodes.length);
    return range.collapsed ? undefined : range;
  } catch {
    return undefined;
  }
}

function renderedSourceRange(
  host: HTMLDivElement | null,
  blocks: readonly DocumentBlock[],
  range = renderedSelectionRange(host),
): SourceRange | undefined {
  const shadow = host?.shadowRoot;
  if (!shadow || !range || !shadow.contains(range.startContainer) || !shadow.contains(range.endContainer))
    return undefined;
  const startElement = elementForNode(range.startContainer);
  const endElement = elementForNode(range.endContainer);
  const directStartBlockElement = startElement?.closest<HTMLElement>('[data-block-id]');
  const directEndBlockElement = endElement?.closest<HTMLElement>('[data-block-id]');
  let intersected: Array<{ element: HTMLElement; block: DocumentBlock }> | undefined;
  const intersectedBlocks = () => {
    if (intersected) return intersected;
    const byId = new Map(blocks.map((block) => [block.id, block]));
    intersected = [...shadow.querySelectorAll<HTMLElement>('[data-block-id]')]
      .filter((element) => !element.classList.contains('mr-hidden') && safelyIntersects(range, element))
      .map((element) => ({ element, block: element.dataset.blockId ? byId.get(element.dataset.blockId) : undefined }))
      .filter((entry): entry is { element: HTMLElement; block: DocumentBlock } => Boolean(entry.block));
    return intersected;
  };
  const directStartBlock = directStartBlockElement
    ? blocks.find((block) => block.id === directStartBlockElement.dataset.blockId)
    : undefined;
  const directEndBlock = directEndBlockElement
    ? blocks.find((block) => block.id === directEndBlockElement.dataset.blockId)
    : undefined;
  const from =
    directStartBlockElement && directStartBlock
      ? sourceOffsetAtDomPosition(
          directStartBlockElement,
          directStartBlock,
          range.startContainer,
          range.startOffset,
          'start',
        )
      : intersectedBlocks()[0]?.block.from;
  const to =
    directEndBlockElement && directEndBlock
      ? sourceOffsetAtDomPosition(directEndBlockElement, directEndBlock, range.endContainer, range.endOffset, 'end')
      : intersectedBlocks()[intersectedBlocks().length - 1]?.block.to;
  if (from === undefined || to === undefined) return undefined;
  const normalized = { from: Math.min(from, to), to: Math.max(from, to) };
  return normalized.to > normalized.from ? normalized : undefined;
}

function restoreRenderedSelection(host: HTMLDivElement | null, range: Range | undefined): void {
  if (!host?.shadowRoot || !range || !range.startContainer.isConnected || !range.endContainer.isConnected) return;
  if (!host.shadowRoot.contains(range.startContainer) || !host.shadowRoot.contains(range.endContainer)) return;
  const activeElement = host.ownerDocument.activeElement;
  if (activeElement?.closest('.source-editor, input, textarea, [contenteditable]')) return;
  const selection = host.ownerDocument.defaultView?.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

function drawPreservedSelection(shadow: ShadowRoot, blocks: readonly DocumentBlock[], sourceRange: SourceRange): void {
  shadow.querySelector('.preserved-selection-layer')?.remove();
  const article = shadow.querySelector<HTMLElement>('article');
  if (!article) return;
  const articleRect = article.getBoundingClientRect();
  const scale = paperScale(article.parentElement!);
  const layer = article.ownerDocument.createElement('span');
  layer.className = 'preserved-selection-layer';
  layer.setAttribute('aria-hidden', 'true');
  const rectangles = renderedDomRanges(shadow, blocks, sourceRange)
    .flatMap((range) => [...range.getClientRects()])
    .filter((rectangle) => rectangle.width > 0 && rectangle.height > 0);
  for (const rectangle of rectangles) {
    const highlight = article.ownerDocument.createElement('span');
    highlight.className = 'preserved-selection-highlight';
    highlight.style.left = `${(rectangle.left - articleRect.left) / scale}px`;
    highlight.style.top = `${(rectangle.top - articleRect.top) / scale}px`;
    highlight.style.width = `${rectangle.width / scale}px`;
    highlight.style.height = `${rectangle.height / scale}px`;
    layer.append(highlight);
  }
  if (layer.childElementCount) article.append(layer);
}

function sourceOffsetAtDomPosition(
  blockElement: HTMLElement,
  block: DocumentBlock,
  node: Node,
  offset: number,
  edge: 'start' | 'end' = 'start',
): number {
  const nodeElement = elementForNode(node);
  const atomic = atomicSourceRange(nodeElement, blockElement);
  if (atomic) return edge === 'end' ? atomic.to : atomic.from;
  const scope = mappingScopeFor(nodeElement, blockElement, block);
  const rendered = currentRenderedText(scope.root);
  const visibleOffset = visibleTextOffsetAtDomPosition(scope.root, node, offset);
  return scope.sourceFrom + alignedRenderedToSource(scope.sourceText, rendered, visibleOffset);
}

function rangeClientRects(range: Range): DOMRect[] {
  if (typeof range.getClientRects !== 'function') return [];
  return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
}

function rangeBoundingRect(range: Range): DOMRect | undefined {
  return typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : undefined;
}

function drawPairedCaretLayer(
  shadow: ShadowRoot,
  blocks: readonly DocumentBlock[],
  sourceRange: SourceRange | undefined,
): void {
  shadow.querySelector('.paired-caret-layer')?.remove();
  const article = shadow.querySelector<HTMLElement>('article');
  if (!article || !sourceRange) return;
  const articleRect = article.getBoundingClientRect();
  const scale = paperScale(article.parentElement!);
  const ownerDocument = article.ownerDocument;
  const layer = ownerDocument.createElement('span');
  layer.className = 'paired-caret-layer';
  layer.setAttribute('aria-hidden', 'true');

  if (sourceRange.to > sourceRange.from) {
    const rects = renderedDomRanges(shadow, blocks, sourceRange).flatMap(rangeClientRects);
    for (const rect of rects) {
      const mark = ownerDocument.createElement('span');
      mark.className = 'paired-selection-highlight';
      mark.style.left = `${(rect.left - articleRect.left) / scale}px`;
      mark.style.top = `${(rect.top - articleRect.top) / scale}px`;
      mark.style.width = `${rect.width / scale}px`;
      mark.style.height = `${rect.height / scale}px`;
      layer.append(mark);
    }
  } else {
    const point = renderedPointGeometry(shadow, blocks, sourceRange.from);
    if (point) {
      for (const wordRect of point.wordRects) {
        const tint = ownerDocument.createElement('span');
        tint.className = 'paired-caret-word';
        tint.style.left = `${(wordRect.left - articleRect.left) / scale}px`;
        tint.style.top = `${(wordRect.top - articleRect.top) / scale}px`;
        tint.style.width = `${wordRect.width / scale}px`;
        tint.style.height = `${wordRect.height / scale}px`;
        layer.append(tint);
      }
      const bar = ownerDocument.createElement('span');
      bar.className = 'paired-caret-bar';
      bar.style.left = `${(point.caretRect.left - articleRect.left) / scale}px`;
      bar.style.top = `${(point.caretRect.top - articleRect.top) / scale}px`;
      bar.style.height = `${Math.max(14, point.caretRect.height / scale)}px`;
      layer.append(bar);
    }
  }

  if (layer.childElementCount) article.append(layer);
}

function drawPairedHoverLayer(
  shadow: ShadowRoot,
  blocks: readonly DocumentBlock[],
  hover: { readonly offset: number; readonly range?: SourceRange | undefined } | undefined,
): void {
  const article = shadow.querySelector<HTMLElement>('article');
  if (!article) return;
  const ownerDocument = article.ownerDocument;
  let layer = shadow.querySelector<HTMLElement>('.paired-hover-layer');
  if (!hover) {
    if (layer) {
      layer.querySelectorAll('.paired-hover-highlight').forEach((element) => element.remove());
      const pointer = layer.querySelector<HTMLElement>('.paired-ghost-pointer');
      if (pointer) pointer.dataset.visible = 'false';
    }
    return;
  }

  if (!layer) {
    layer = ownerDocument.createElement('span');
    layer.className = 'paired-hover-layer';
    layer.setAttribute('aria-hidden', 'true');
    const pointer = ownerDocument.createElement('span');
    pointer.className = 'paired-ghost-pointer';
    pointer.dataset.visible = 'false';
    const caret = ownerDocument.createElement('span');
    caret.className = 'paired-ghost-caret';
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = ownerDocument.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'paired-ghost-arrow');
    svg.setAttribute('viewBox', '0 0 18 20');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '18');
    const path = ownerDocument.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M2 1.5L15.5 11.2L9.4 11.9L12.1 17.6L9.5 18.8L6.8 13.1L2.6 16.8Z');
    svg.append(path);
    pointer.append(caret, svg);
    layer.append(pointer);
    article.append(layer);
  }

  layer.querySelectorAll('.paired-hover-highlight').forEach((element) => element.remove());
  const pointer = layer.querySelector<HTMLElement>('.paired-ghost-pointer')!;
  const point = renderedPointGeometry(shadow, blocks, hover.offset, hover.range);
  if (!point) {
    pointer.dataset.visible = 'false';
    return;
  }

  const articleRect = article.getBoundingClientRect();
  const scale = paperScale(article.parentElement!);
  for (const rect of point.wordRects) {
    const highlight = ownerDocument.createElement('span');
    highlight.className = 'paired-hover-highlight';
    highlight.style.left = `${(rect.left - articleRect.left) / scale}px`;
    highlight.style.top = `${(rect.top - articleRect.top) / scale}px`;
    highlight.style.width = `${rect.width / scale}px`;
    highlight.style.height = `${rect.height / scale}px`;
    layer.insertBefore(highlight, pointer);
  }

  const x = Math.round((point.caretRect.left - articleRect.left) / scale);
  const y = Math.round((point.caretRect.top - articleRect.top) / scale);
  const height = Math.max(14, Math.round(point.caretRect.height / scale));
  pointer.style.setProperty('--pointer-x', `${x}px`);
  pointer.style.setProperty('--pointer-y', `${y}px`);
  pointer.style.setProperty('--pointer-h', `${height}px`);
  pointer.dataset.visible = 'true';
}

function renderedPointGeometry(
  root: ParentNode,
  blocks: readonly DocumentBlock[],
  sourceOffset: number,
  highlightRange?: SourceRange,
): { caretRect: DOMRect; wordRects: DOMRect[] } | undefined {
  const block = documentBlockAt(blocks, sourceOffset);
  if (!block) return undefined;
  const blockElement = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`);
  if (!blockElement || blockElement.classList.contains('mr-hidden')) return undefined;

  const captionScope = findCaptionScopeForOffset(blockElement, block, sourceOffset);
  const scopeRoot = captionScope?.root ?? blockElement;
  const scopeFrom = captionScope?.sourceFrom ?? block.from;
  const scopeText = captionScope?.sourceText ?? block.text;

  const atomic = findAtomicElementForOffset(scopeRoot, sourceOffset);
  if (atomic) {
    const rects = [...atomic.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    const first = rects[0] ?? atomic.getBoundingClientRect();
    if (first.width <= 0 && first.height <= 0) return undefined;
    return { caretRect: first, wordRects: rects.length ? rects : [first] };
  }

  const rendered = currentRenderedText(scopeRoot);
  if (!rendered) {
    const rect = scopeRoot.getBoundingClientRect();
    return rect.height > 0 ? { caretRect: rect, wordRects: [] } : undefined;
  }
  const localSource = Math.max(0, Math.min(scopeText.length, sourceOffset - scopeFrom));
  const renderedOffset = alignedSourceToRendered(scopeText, rendered, localSource);
  const position = textPositionAt(scopeRoot, renderedOffset, true);
  if (!position) return undefined;

  const ownerDocument = scopeRoot.ownerDocument;
  const caretRange = ownerDocument.createRange();
  try {
    caretRange.setStart(position.node, position.offset);
    caretRange.collapse(true);
  } catch {
    return undefined;
  }
  let caretRect = rangeBoundingRect(caretRange);
  if (!caretRect || caretRect.height <= 0) {
    const probeRange = ownerDocument.createRange();
    const start = Math.max(0, Math.min(position.offset, Math.max(0, position.node.length - 1)));
    const end = Math.min(position.node.length, start + 1);
    if (end > start) {
      probeRange.setStart(position.node, start);
      probeRange.setEnd(position.node, end);
      const probed = rangeBoundingRect(probeRange);
      if (probed && probed.height > 0) caretRect = probed;
    }
  }
  if (!caretRect || caretRect.height <= 0) return undefined;

  const targetRange =
    highlightRange && highlightRange.to > highlightRange.from
      ? highlightRange
      : (() => {
          const word = wordRangeAtOffset(rendered, renderedOffset);
          return word.to > word.from
            ? {
                from: scopeFrom + alignedRenderedToSource(scopeText, rendered, word.from),
                to: scopeFrom + alignedRenderedToSource(scopeText, rendered, word.to),
              }
            : undefined;
        })();
  const wordRects = targetRange ? renderedDomRanges(root, [block], targetRange).flatMap(rangeClientRects) : [];
  return { caretRect, wordRects };
}

function elementForNode(node: Node): Element | null {
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

function nearestTextCaret(root: HTMLElement, x: number, y: number): { node: Text; offset: number } | undefined {
  const ownerDocument = root.ownerDocument;
  const showText = ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = ownerDocument.createTreeWalker(root, showText);
  let best: { node: Text; offset: number; distance: number } | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.length || !node.nodeValue?.trim()) continue;
    const stride = Math.max(1, Math.ceil(node.length / 1024));
    for (let offset = 0; offset <= node.length; offset += stride) {
      const range = ownerDocument.createRange();
      range.setStart(node, Math.min(offset, node.length));
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      const distance = pointDistance(rect, x, y);
      if (!best || distance < best.distance) best = { node, offset: Math.min(offset, node.length), distance };
    }
  }
  if (!best) return undefined;
  const radius = Math.max(2, Math.ceil(best.node.length / 1024));
  const from = Math.max(0, best.offset - radius);
  const to = Math.min(best.node.length, best.offset + radius);
  for (let offset = from; offset <= to; offset += 1) {
    const range = ownerDocument.createRange();
    range.setStart(best.node, offset);
    range.collapse(true);
    const distance = pointDistance(range.getBoundingClientRect(), x, y);
    if (distance < best.distance) best = { node: best.node, offset, distance };
  }
  return { node: best.node, offset: best.offset };
}

function pointDistance(rect: DOMRect, x: number, y: number): number {
  const horizontal = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const vertical = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return horizontal * horizontal + vertical * vertical;
}

function drawCommentGutter(
  shadow: ShadowRoot,
  comments: ParsedComments | undefined,
  blocks: readonly DocumentBlock[],
  activeCommentId: string | undefined,
  onActivate: (id: string) => void,
): void {
  shadow.querySelector('.comment-gutter')?.remove();
  const article = shadow.querySelector<HTMLElement>('article');
  if (!article) return;
  article.style.removeProperty('min-height');
  if (!comments?.threads.length) return;
  const baseHeight = article.scrollHeight;
  const articleRect = article.getBoundingClientRect();
  const scale = paperScale(article.parentElement!);
  const gutter = article.ownerDocument.createElement('aside');
  gutter.className = 'comment-gutter';
  gutter.setAttribute('aria-label', 'Document comments');
  const placements: Array<{ card: HTMLButtonElement; anchorTop: number }> = [];

  for (const thread of comments.threads) {
    const sourceRange = comments.ranges.get(thread.id);
    if (!sourceRange) continue;
    const point = sourceRange.from === sourceRange.to;
    const rectangles: DOMRect[] = [];
    if (point) {
      const geometry = renderedPointGeometry(shadow, blocks, sourceRange.from);
      if (geometry) rectangles.push(geometry.caretRect);
    } else {
      rectangles.push(...renderedDomRanges(shadow, blocks, sourceRange).flatMap(rangeClientRects));
    }
    if (!rectangles.length) continue;
    for (const rectangle of rectangles) {
      const highlight = article.ownerDocument.createElement('span');
      highlight.className = `comment-highlight${thread.id === activeCommentId ? ' active' : ''}`;
      highlight.dataset.commentId = thread.id;
      highlight.style.left = `${(rectangle.left - articleRect.left) / scale}px`;
      highlight.style.top = `${(rectangle.top - articleRect.top) / scale}px`;
      if (point) highlight.classList.add('point');
      else highlight.style.width = `${rectangle.width / scale}px`;
      highlight.style.height = `${rectangle.height / scale}px`;
      gutter.append(highlight);
    }
    const latest = thread.messages.at(-1);
    const card = article.ownerDocument.createElement('button');
    card.type = 'button';
    card.className = `comment-card${thread.status === 'resolved' ? ' resolved' : ''}${thread.id === activeCommentId ? ' active' : ''}`;
    card.dataset.commentId = thread.id;
    card.setAttribute('aria-label', `Open comment by ${latest?.author.displayName ?? 'Unknown author'}`);
    const author = article.ownerDocument.createElement('strong');
    author.textContent = latest?.author.displayName ?? 'Unknown author';
    const body = article.ownerDocument.createElement('span');
    body.textContent = latest?.body ?? '';
    card.append(author, body);
    if (thread.messages.length > 1) {
      const replies = article.ownerDocument.createElement('small');
      replies.textContent = `${thread.messages.length - 1} ${thread.messages.length === 2 ? 'reply' : 'replies'}`;
      card.append(replies);
    }
    const toggleHover = (hovered: boolean) => {
      for (const highlight of gutter.querySelectorAll<HTMLElement>('.comment-highlight')) {
        if (highlight.dataset.commentId === thread.id) highlight.classList.toggle('hovered', hovered);
      }
    };
    card.addEventListener('mouseenter', () => toggleHover(true));
    card.addEventListener('mouseleave', () => toggleHover(false));
    card.addEventListener('click', (event) => {
      event.stopPropagation();
      onActivate(thread.id);
    });
    gutter.append(card);
    placements.push({ card, anchorTop: Math.max(0, (rectangles[0]!.top - articleRect.top) / scale) });
  }

  if (!placements.length) {
    return;
  }
  article.append(gutter);
  let nextTop = 0;
  for (const placement of placements.sort((left, right) => left.anchorTop - right.anchorTop)) {
    const top = Math.max(placement.anchorTop, nextTop);
    placement.card.style.top = `${top}px`;
    nextTop = top + placement.card.offsetHeight + 8;
  }
  if (!shadow.host.classList.contains('paper')) article.style.minHeight = `${Math.max(baseHeight, nextTop)}px`;
}

function markRenderedSourceRange(root: ParentNode, blocks: readonly DocumentBlock[], sourceRange: SourceRange): void {
  for (const range of renderedDomRanges(root, blocks, sourceRange)) {
    const container = elementForNode(range.commonAncestorContainer);
    if (!container) continue;
    const ownerDocument = container.ownerDocument;
    const showText = ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
    const walker = ownerDocument.createTreeWalker(container, showText);
    const portions: Array<{ node: Text; from: number; to: number }> = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.length || !range.intersectsNode(node)) continue;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : node.length;
      if (from < to) portions.push({ node, from, to });
    }
    for (const { node, from, to } of portions) {
      const fragment = ownerDocument.createDocumentFragment();
      if (from > 0) fragment.append(node.data.slice(0, from));
      const strong = ownerDocument.createElement('strong');
      strong.className = 'render-review-active';
      strong.textContent = node.data.slice(from, to);
      fragment.append(strong);
      if (to < node.length) fragment.append(node.data.slice(to));
      node.replaceWith(fragment);
    }
  }
}

function updateRenderedActiveChange(
  article: HTMLElement,
  blocks: readonly DocumentBlock[],
  active: Props['activeTrackChange'],
): void {
  const wrappers = article.querySelectorAll<HTMLElement>('strong.render-review-active');
  for (const wrapper of wrappers) wrapper.replaceWith(...wrapper.childNodes);
  if (wrappers.length) article.normalize();
  article
    .querySelectorAll('.render-review-active')
    .forEach((element) => element.classList.remove('render-review-active'));
  if (!active) return;
  if (active.range.from < active.range.to) {
    markRenderedSourceRange(article, blocks, active.range);
    return;
  }
  const block = documentBlockAt(blocks, active.range.from);
  const blockElement = block
    ? article.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`)
    : undefined;
  if (!block || !blockElement) return;
  const normalizedBase = normalizeReviewText(active.baseText);
  const candidates = [...blockElement.querySelectorAll<HTMLElement>('del.render-track-delete')].filter((element) =>
    normalizedBase.includes(normalizeReviewText(element.textContent ?? '')),
  );
  for (const deletion of nearestRenderedDeletions(blockElement, block, active.range.from, candidates)) {
    deletion.classList.add('render-review-active');
  }
}

function captureRenderedScrollAnchor(
  container: HTMLElement | null | undefined,
  article: HTMLElement,
  blocks: readonly DocumentBlock[],
  active: Props['activeTrackChange'],
): () => void {
  if (!container) return () => undefined;
  let anchor: Range | HTMLElement | undefined;
  if (active?.range.from !== undefined && active.range.from < active.range.to) {
    anchor = renderedDomRanges(article, blocks, active.range)[0];
  } else if (active) {
    const block = documentBlockAt(blocks, active.range.from);
    const blockElement = block
      ? article.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`)
      : undefined;
    const normalizedBase = normalizeReviewText(active.baseText);
    const candidates = [...(blockElement?.querySelectorAll<HTMLElement>('del.render-track-delete') ?? [])].filter(
      (element) => normalizedBase.includes(normalizeReviewText(element.textContent ?? '')),
    );
    anchor =
      block && blockElement
        ? nearestRenderedDeletions(blockElement, block, active.range.from, candidates)[0]
        : undefined;
  }
  if (!anchor) {
    const viewport = container.getBoundingClientRect();
    anchor = [...article.querySelectorAll<HTMLElement>('[data-block-id]')].find(
      (element) => element.getBoundingClientRect().bottom >= viewport.top,
    );
  }
  if (!anchor) return () => undefined;
  const scrollTop = container.scrollTop;
  const top = anchor.getBoundingClientRect().top;
  return () => {
    const nextTop = anchor?.getBoundingClientRect().top;
    if (nextTop === undefined || !Number.isFinite(nextTop) || !Number.isFinite(top)) return;
    container.scrollTop = scrollTop + nextTop - top;
  };
}

function applyRenderedReviewDecision(
  article: HTMLElement,
  blocks: readonly DocumentBlock[],
  change: RenderedReviewChange,
  decision: 'accept' | 'reject',
): void {
  const domRanges =
    change.compareRange.from < change.compareRange.to ? renderedDomRanges(article, blocks, change.compareRange) : [];
  const affected = new Set<HTMLElement>();
  if (change.compareText) {
    for (const element of article.querySelectorAll<HTMLElement>('ins.render-track-insert')) {
      if (domRanges.some((range) => safelyIntersects(range, element))) affected.add(element);
    }
  }
  const candidateBlocks =
    change.compareRange.from === change.compareRange.to
      ? [documentBlockAt(blocks, change.compareRange.from)].filter((block): block is DocumentBlock => Boolean(block))
      : blocks.filter((block) => change.compareRange.to > block.from && change.compareRange.from < block.to);
  if (!change.baseText) {
    for (const element of affected) {
      element.dataset.reviewChangeId = change.id;
      element.dataset.reviewDecision = decision;
    }
    return;
  }
  const normalizedBase = normalizeReviewText(change.baseText);
  for (const block of candidateBlocks) {
    const blockElement = article.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`);
    if (!blockElement) continue;
    const deletions = [...blockElement.querySelectorAll<HTMLElement>('del.render-track-delete')];
    const matching = normalizedBase
      ? deletions.filter((element) => {
          const value = normalizeReviewText(element.textContent ?? '');
          return value && (normalizedBase.includes(value) || value.includes(normalizedBase));
        })
      : deletions;
    for (const deletion of nearestRenderedDeletions(blockElement, block, change.compareRange.from, matching))
      affected.add(deletion);
  }
  for (const element of affected) {
    element.dataset.reviewChangeId = change.id;
    element.dataset.reviewDecision = decision;
  }
}

function safelyIntersects(range: Range, element: HTMLElement): boolean {
  try {
    return range.intersectsNode(element);
  } catch {
    return false;
  }
}

function nearestRenderedDeletions(
  blockElement: HTMLElement,
  block: DocumentBlock,
  sourceOffset: number,
  candidates: readonly HTMLElement[],
): HTMLElement[] {
  if (!candidates.length) return [];
  const rendered = currentRenderedText(blockElement);
  const target = alignedSourceToRendered(
    block.text,
    rendered,
    Math.max(0, Math.min(block.text.length, sourceOffset - block.from)),
  );
  let shortestDistance = Number.POSITIVE_INFINITY;
  const nearest: HTMLElement[] = [];
  for (const element of candidates) {
    const offset = visibleTextOffsetBefore(blockElement, element);
    const distance = Math.abs(offset - target);
    if (distance < shortestDistance) {
      shortestDistance = distance;
      nearest.splice(0, nearest.length, element);
    } else if (distance === shortestDistance) {
      nearest.push(element);
    }
  }
  return nearest;
}

function visibleTextOffsetBefore(root: HTMLElement, target: HTMLElement): number {
  const showText = root.ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = root.ownerDocument.createTreeWalker(root, showText);
  let offset = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (target.contains(node)) return offset;
    if (!node.parentElement?.closest('del.render-track-delete')) offset += node.length;
  }
  return offset;
}

function normalizeReviewText(value: string): string {
  return value.replace(/[^\p{L}\p{N}]+/gu, '').toLocaleLowerCase();
}

function renderedDomRanges(root: ParentNode, blocks: readonly DocumentBlock[], sourceRange: SourceRange): Range[] {
  const ranges: Range[] = [];
  for (const block of blocks) {
    if (sourceRange.to <= block.from || sourceRange.from >= block.to) continue;
    const element = root.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`);
    if (!element) continue;
    const clampedFrom = Math.max(block.from, sourceRange.from);
    const clampedTo = Math.min(block.to, sourceRange.to);
    const captionStart = findCaptionScopeForOffset(element, block, clampedFrom);
    const captionEnd = findCaptionScopeForOffset(element, block, Math.max(clampedFrom, clampedTo - 1));
    const scope = captionStart && captionStart.root === captionEnd?.root ? captionStart : undefined;
    const scopeRoot = scope?.root ?? element;
    const scopeFrom = scope?.sourceFrom ?? block.from;
    const scopeText = scope?.sourceText ?? block.text;
    const atomicStart = findAtomicElementForOffset(scopeRoot, clampedFrom);
    const atomicEnd = findAtomicElementForOffset(scopeRoot, Math.max(clampedFrom, clampedTo - 1));
    if (atomicStart && atomicStart === atomicEnd) {
      const range = scopeRoot.ownerDocument.createRange();
      try {
        range.selectNode(atomicStart);
        ranges.push(range);
        continue;
      } catch {
        /* Fallback to text alignment below. */
      }
    }
    const rendered = currentRenderedText(scopeRoot);
    if (!rendered) continue;
    const from = alignedSourceToRendered(scopeText, rendered, Math.max(0, sourceRange.from - scopeFrom));
    const to = alignedSourceToRendered(scopeText, rendered, Math.min(scopeText.length, sourceRange.to - scopeFrom));
    const start = textPositionAt(scopeRoot, Math.min(from, to), true);
    const end = textPositionAt(scopeRoot, Math.max(from, to), true);
    if (!start || !end || from === to) continue;
    const range = scopeRoot.ownerDocument.createRange();
    try {
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset);
      ranges.push(range);
    } catch {
      /* Skip a stale layout range. */
    }
  }
  return ranges;
}

function currentRenderedText(root: HTMLElement): string {
  const ownerDocument = root.ownerDocument;
  const showText = ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = ownerDocument.createTreeWalker(root, showText);
  let value = '';
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!isIgnoredRenderedText(node, true)) value += node.data;
  }
  return value;
}

function textPositionAt(
  root: HTMLElement,
  targetOffset: number,
  ignoreDeleted = false,
): { node: Text; offset: number } | undefined {
  const ownerDocument = root.ownerDocument;
  const showText = ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = ownerDocument.createTreeWalker(root, showText);
  let consumed = 0;
  let last: Text | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (ignoreDeleted && isIgnoredRenderedText(node, true)) continue;
    last = node;
    if (targetOffset <= consumed + node.length) return { node, offset: Math.max(0, targetOffset - consumed) };
    consumed += node.length;
  }
  return last ? { node: last, offset: last.length } : undefined;
}

function prepareFigureImages(root: HTMLElement, options: FigurePrepareOptions): void {
  const ownerDocument = root.ownerDocument;
  for (const image of [...root.querySelectorAll<HTMLImageElement>('img')]) {
    const src = image.getAttribute('src') ?? '';
    const animatedMarkup = options.animatedSvgs?.get(src);
    if (
      animatedMarkup &&
      mountAnimatedSvgFigure(image, animatedMarkup, {
        allowRemoteResources: options.allowRemoteResources,
        baseUrl: options.baseUrl,
        colorScheme: options.colorScheme,
      })
    ) {
      continue;
    }
    const width = image.dataset.figureWidth;
    const height = image.dataset.figureHeight;
    if (safeCssLength(width)) image.style.width = width!;
    if (safeCssLength(height)) image.style.height = height!;
    image.addEventListener(
      'error',
      () => {
        const source = image.dataset.imageSource ?? image.getAttribute('src') ?? image.alt;
        const placeholder = ownerDocument.createElement('span');
        placeholder.className = 'image-missing';
        placeholder.setAttribute('role', 'img');
        placeholder.setAttribute('aria-label', `Image unavailable: ${image.alt || source}`);
        const heading = ownerDocument.createElement('strong');
        heading.textContent = 'Image unavailable';
        const code = ownerDocument.createElement('code');
        code.textContent = source;
        placeholder.append(heading, code);
        image.replaceWith(placeholder);
      },
      { once: true },
    );
  }
}

function restoreLocalObjectUrls(root: HTMLElement, objectUrls: readonly string[]): void {
  for (const element of root.querySelectorAll<HTMLElement>('[data-markroot-object-url]')) {
    const index = Number.parseInt(element.dataset.markrootObjectUrl ?? '', 10);
    element.removeAttribute('data-markroot-object-url');
    if (element.tagName !== 'IMG' || !Number.isInteger(index) || index < 0 || index >= objectUrls.length) continue;
    (element as HTMLImageElement).src = objectUrls[index]!;
  }
}

function appendViewerWarnings(root: HTMLElement, warnings: readonly string[]): void {
  if (!warnings.length) return;
  const ownerDocument = root.ownerDocument;
  const details = ownerDocument.createElement('details');
  details.className = 'viewer-warnings';
  const summary = ownerDocument.createElement('summary');
  summary.textContent = `${warnings.length} viewer ${warnings.length === 1 ? 'note' : 'notes'}`;
  const list = ownerDocument.createElement('ul');
  for (const warning of warnings) {
    const item = ownerDocument.createElement('li');
    item.textContent = warning;
    list.append(item);
  }
  details.append(summary, list);
  root.prepend(details);
}

function safeCssLength(value?: string): boolean {
  return Boolean(value && /^(?:auto|\d+(?:\.\d+)?(?:%|px|em|rem|vw|vh)?)$/i.test(value));
}

function secureLinks(root: HTMLElement): void {
  // Includes SVG anchors, whose target/rel are not writable reflected properties.
  for (const link of root.querySelectorAll('a')) {
    if (opensExternalPage(linkHref(link))) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } else {
      link.removeAttribute('target');
      link.removeAttribute('rel');
    }
  }
}

function linkHref(link: Element): string {
  return link.getAttribute('href') ?? link.getAttribute('xlink:href') ?? '';
}

function openTrustedDoi(value: string | undefined, targetWindow: Window): void {
  const url = trustedDoiUrl(value);
  if (!url) return;
  targetWindow.open(url, '_blank', 'noopener,noreferrer');
}

function navigatePreviewAnchor(
  host: HTMLDivElement | null,
  id: string,
  blocks: readonly DocumentBlock[],
  gate: ScrollIntentGate,
  onNavigate: Props['onNavigate'],
): void {
  if (!host || !id) return;
  const target = host.shadowRoot?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (!target) return;
  const container = host.parentElement;
  if (container) {
    const eventWindow = container.ownerDocument.defaultView ?? window;
    gate.beginProgrammatic();
    const moved = revealPoint(container, target, undefined, 0);
    if (!moved) gate.endProgrammatic();
    else eventWindow.requestAnimationFrame(() => gate.endProgrammatic());
  }
  const block = target.closest<HTMLElement>('[data-block-id]');
  if (!block?.dataset.blockId) return;
  const sourceBlock = blocks.find((candidate) => candidate.id === block.dataset.blockId);
  const exact = Number(target.dataset.sourceOffset ?? block.dataset.sourceFrom);
  onNavigate(block.dataset.blockId, Number.isFinite(exact) ? exact : sourceBlock?.from);
}

function highlight(root: HTMLElement, query: string, regularExpression: boolean): void {
  let expression: RegExp;
  try {
    expression = new RegExp(regularExpression ? query : escapeRegExp(query), 'giu');
  } catch {
    return;
  }
  const ownerDocument = root.ownerDocument;
  const showText = ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
  const walker = ownerDocument.createTreeWalker(root, showText);
  const nodes: Text[] = [];
  while (walker.nextNode())
    if (expression.test(walker.currentNode.nodeValue ?? '')) {
      nodes.push(walker.currentNode as Text);
      expression.lastIndex = 0;
    }
  for (const node of nodes) {
    const value = node.nodeValue ?? '';
    const fragment = ownerDocument.createDocumentFragment();
    let cursor = 0;
    expression.lastIndex = 0;
    for (const match of value.matchAll(expression)) {
      if (!match[0]) continue;
      fragment.append(value.slice(cursor, match.index));
      const mark = ownerDocument.createElement('mark');
      mark.textContent = match[0];
      fragment.append(mark);
      cursor = match.index + match[0].length;
    }
    fragment.append(value.slice(cursor));
    node.replaceWith(fragment);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
