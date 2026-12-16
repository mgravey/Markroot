import { useEffect, useRef } from 'react';
import { sourceSetup } from './source-setup.js';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { SearchQuery, setSearchQuery } from '@codemirror/search';
import {
  Compartment,
  EditorState,
  Transaction,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type Text,
} from '@codemirror/state';
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, keymap, type DecorationSet } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { documentBlockAt, type DocumentBlock } from '@markroot/document';
import { remoteCitationMatches } from '@markroot/citations';
import { relativeWorkspaceReference, type SourceRange, type WorkspacePath } from '@markroot/core';
import type { RenderCitationStatus } from '@markroot/rendering';
import { blockProgress, isScrollKey, ScrollIntentGate, viewportCenter } from './scroll-sync.js';
import { fontStack, type ViewerFont } from './dom-utils.js';
import { wordRangeAtOffset } from './inline-source-map.js';
import type { PairedPointerStore } from '../hooks/pointer-store.js';
import { editorLineChanges, type EditorLineChange, type EditorLineChangeKind } from '../editor-line-changes.js';
import { editorTrackChanges, type EditorTrackChange } from '../editor-track-changes.js';

interface Props {
  path: WorkspacePath;
  workspacePaths: readonly WorkspacePath[];
  value: string;
  comparisonBase?: string | undefined;
  trackChangesOverride?: readonly EditorTrackChange[] | undefined;
  showTrackChanges: boolean;
  activeTrackChange?: Readonly<{ from: number; to: number; baseText: string }> | undefined;
  readOnly: boolean;
  blocks: readonly DocumentBlock[];
  search: string;
  regularExpression: boolean;
  dark: boolean;
  fontFamily: ViewerFont;
  fontSize: number;
  activeBlock?: string | undefined;
  citationStatuses?: ReadonlyMap<string, RenderCitationStatus> | undefined;
  scrollTarget?: string | undefined;
  scrollProgress?: number | undefined;
  scrollAlignment: 'center' | 'reveal';
  cursorTarget?: number | undefined;
  goToLine?: number | undefined;
  selectionTarget?: SourceRange | undefined;
  previewSelectionTarget?: SourceRange | undefined;
  focusOnPreviewSelection?: boolean | undefined;
  pointerStore?: PairedPointerStore | undefined;
  pairedPointerEnabled?: boolean | undefined;
  onChange(value: string): void;
  onSelection(range: SourceRange): void;
  onSelectionComplete?(range: SourceRange): void;
  onTrackChangeActivate?(changeId: string): void;
  onScroll(blockId: string, progress: number): void;
  onSave(): void;
  onFind(): void;
}

export function SourceEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ghostPointer = useRef<HTMLDivElement>(null);
  const clickBeacon = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const changing = useRef(false);
  const scrollIntent = useRef(new ScrollIntentGate());
  const appearance = useRef(new Compartment());
  const editing = useRef(new Compartment());
  const latest = useRef(props);
  const emitted = useRef<string | undefined>(undefined);
  const diffed = useRef<{
    value?: string;
    doc?: Text;
    base?: string | undefined;
    trackDoc?: Text;
    trackBase?: string | undefined;
    track: readonly EditorTrackChange[];
  }>({ track: [] });
  latest.current = props;

  useEffect(() => {
    if (!host.current) return;
    let pointerSelectionActive = false;
    let pointerEdited = false;
    let selectionCompleteTimer = 0;
    const extensions: Extension[] = [
      markdown(),
      EditorView.lineWrapping,
      keymap.of([
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            latest.current.onSave();
            return true;
          },
        },
        {
          key: 'Mod-f',
          preventDefault: true,
          run: () => {
            latest.current.onFind();
            return true;
          },
        },
      ]),
      sourceSetup,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !changing.current) {
          pointerEdited = true;
          const next = update.state.doc.toString();
          emitted.current = next;
          latest.current.onChange(next);
        }
        if (
          update.selectionSet &&
          !update.transactions.some(
            (transaction) => transaction.isUserEvent('select.agent') || transaction.isUserEvent('select.preview'),
          )
        ) {
          const selection = update.state.selection.main;
          const source = emitted.current ?? latest.current.value;
          latest.current.onSelection({
            from: cmToSourceOffset(source, selection.from),
            to: cmToSourceOffset(source, selection.to),
          });
        }
      }),
      EditorView.domEventHandlers({
        paste(event, editor) {
          const pasted = event.clipboardData?.getData('text/plain').trim();
          if (!pasted || pasted.includes('\n')) return false;
          const normalized = pasted.replace(/^\.\//, '');
          const target = latest.current.workspacePaths.find((path) => path === normalized);
          if (!target) return false;
          const selection = editor.state.selection.main;
          const relative = relativeWorkspaceReference(latest.current.path, target);
          const insertion = markdownPathAtCursor(editor.state.doc.toString(), selection.from, relative);
          event.preventDefault();
          editor.dispatch({
            changes: { from: selection.from, to: selection.to, insert: insertion },
            selection: { anchor: selection.from + insertion.length },
            userEvent: 'input.paste',
          });
          return true;
        },
      }),
      activeBlockField,
      pairedSelectionField,
      pairedClickFlashField,
      pairedHoverField,
      lineChangeGutter,
      trackChangesField,
      activeTrackChangeField,
      citationStatusField,
      editing.current.of([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
      appearance.current.of(editorAppearance(props.dark, props.fontFamily, props.fontSize)),
    ];
    const editor = new EditorView({
      state: EditorState.create({ doc: props.value, extensions }),
      parent: host.current,
    });
    const activateTrackChange = (event: MouseEvent) => {
      const ElementClass = editor.dom.ownerDocument.defaultView?.HTMLElement;
      const target = ElementClass
        ? event
            .composedPath()
            .find((item): item is HTMLElement => item instanceof ElementClass && Boolean(item.dataset.reviewChangeId))
        : undefined;
      if (!target?.dataset.reviewChangeId || !latest.current.onTrackChangeActivate) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onTrackChangeActivate(target.dataset.reviewChangeId);
    };
    let frame = 0;
    let hoverFrame = 0;
    let pendingHoverPoint: { x: number; y: number } | undefined;
    const syncGhostPointer = () => {
      const pointerElement = ghostPointer.current;
      const store = latest.current.pointerStore;
      if (!pointerElement) return;
      const hover = latest.current.pairedPointerEnabled ? store?.get().hover : undefined;
      if (!hover || hover.origin !== 'preview') {
        pointerElement.dataset.visible = 'false';
        return;
      }
      const cmPos = sourceToCmOffset(latest.current.value, editor.state.doc.length, hover.offset);
      const coords = editor.coordsAtPos(cmPos);
      const hostRect = host.current?.getBoundingClientRect();
      const viewport = editor.scrollDOM.getBoundingClientRect();
      if (
        !coords ||
        !hostRect ||
        coords.bottom < viewport.top ||
        coords.top > viewport.bottom ||
        coords.right < viewport.left ||
        coords.left > viewport.right
      ) {
        pointerElement.dataset.visible = 'false';
        return;
      }
      const x = Math.round(coords.left - hostRect.left);
      const y = Math.round(coords.top - hostRect.top);
      const height = Math.max(14, Math.round(coords.bottom - coords.top));
      pointerElement.style.setProperty('--pointer-x', `${x}px`);
      pointerElement.style.setProperty('--pointer-y', `${y}px`);
      pointerElement.style.setProperty('--pointer-h', `${height}px`);
      pointerElement.dataset.visible = 'true';
    };
    const onScroll = () => {
      syncGhostPointer();
      if (!scrollIntent.current.shouldPublish()) return;
      scrollIntent.current.continueScroll();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const viewport = editor.scrollDOM.getBoundingClientRect();
        const position =
          editor.posAtCoords({ x: viewport.left + Math.min(80, viewport.width / 2), y: viewportCenter(viewport) }) ??
          editor.viewport.from;
        const block = documentBlockAt(latest.current.blocks, position);
        if (!block) return;
        latest.current.onScroll(block.id, blockProgress(position, block));
      });
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!latest.current.pairedPointerEnabled || !latest.current.pointerStore) return;
      if (event.buttons !== 0) return;
      pendingHoverPoint = { x: event.clientX, y: event.clientY };
      if (hoverFrame) return;
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        const point = pendingHoverPoint;
        pendingHoverPoint = undefined;
        if (!point || !latest.current.pairedPointerEnabled || !latest.current.pointerStore) return;
        const cmPos = editor.posAtCoords(point);
        if (cmPos === null) {
          latest.current.pointerStore.clearHover('source');
          return;
        }
        const sourceOffset = cmToSourceOffset(latest.current.value, cmPos);
        const range = wordRangeAtOffset(latest.current.value, sourceOffset);
        latest.current.pointerStore.setHover({ origin: 'source', offset: sourceOffset, range });
      });
    };
    const onPointerLeave = () => {
      pendingHoverPoint = undefined;
      if (hoverFrame) {
        cancelAnimationFrame(hoverFrame);
        hoverFrame = 0;
      }
      latest.current.pointerStore?.clearHover('source');
    };
    const beginPointer = () => scrollIntent.current.beginPointer();
    const endPointer = () => scrollIntent.current.endPointer();
    const beginContentPointer = (event: PointerEvent) => {
      if (typeof event.button === 'number' && event.button !== 0) return;
      pointerSelectionActive = true;
      pointerEdited = false;
      window.clearTimeout(selectionCompleteTimer);
      selectionCompleteTimer = 0;
    };
    const markPointerEdit = () => {
      pointerEdited = true;
    };
    const finishContentPointer = () => {
      if (!pointerSelectionActive) return;
      pointerSelectionActive = false;
      if (pointerEdited) return;
      window.clearTimeout(selectionCompleteTimer);
      selectionCompleteTimer = window.setTimeout(() => {
        selectionCompleteTimer = 0;
        if (pointerEdited) return;
        const selection = editor.state.selection.main;
        const source = emitted.current ?? latest.current.value;
        latest.current.onSelectionComplete?.({
          from: cmToSourceOffset(source, selection.from),
          to: cmToSourceOffset(source, selection.to),
        });
      }, 0);
    };
    const cancelContentPointer = () => {
      pointerSelectionActive = false;
    };
    const markWheel = () => scrollIntent.current.markIntent();
    const markKeyboard = (event: KeyboardEvent) => {
      if (isScrollKey(event)) scrollIntent.current.markIntent();
    };
    editor.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    editor.scrollDOM.addEventListener('wheel', markWheel, { passive: true });
    editor.scrollDOM.addEventListener('pointerdown', beginPointer, { passive: true });
    editor.scrollDOM.addEventListener('keydown', markKeyboard);
    editor.contentDOM.addEventListener('pointerdown', beginContentPointer, { passive: true });
    editor.contentDOM.addEventListener('dragstart', markPointerEdit, { passive: true });
    editor.contentDOM.addEventListener('pointermove', onPointerMove, { passive: true });
    editor.dom.addEventListener('pointerleave', onPointerLeave, { passive: true });
    editor.dom.addEventListener('click', activateTrackChange, true);
    window.addEventListener('pointerup', endPointer, { passive: true });
    window.addEventListener('pointerup', finishContentPointer, { passive: true });
    window.addEventListener('pointercancel', endPointer, { passive: true });
    window.addEventListener('pointercancel', cancelContentPointer, { passive: true });
    view.current = editor;
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(hoverFrame);
      window.clearTimeout(selectionCompleteTimer);
      editor.scrollDOM.removeEventListener('scroll', onScroll);
      editor.scrollDOM.removeEventListener('wheel', markWheel);
      editor.scrollDOM.removeEventListener('pointerdown', beginPointer);
      editor.scrollDOM.removeEventListener('keydown', markKeyboard);
      editor.contentDOM.removeEventListener('pointerdown', beginContentPointer);
      editor.contentDOM.removeEventListener('dragstart', markPointerEdit);
      editor.contentDOM.removeEventListener('pointermove', onPointerMove);
      editor.dom.removeEventListener('pointerleave', onPointerLeave);
      editor.dom.removeEventListener('click', activateTrackChange, true);
      window.removeEventListener('pointerup', endPointer);
      window.removeEventListener('pointerup', finishContentPointer);
      window.removeEventListener('pointercancel', endPointer);
      window.removeEventListener('pointercancel', cancelContentPointer);
      editor.destroy();
      view.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Create one editor per mount; effects below synchronize content, appearance and editability.
  }, []);

  useEffect(() => {
    view.current?.dispatch({
      effects: appearance.current.reconfigure(editorAppearance(props.dark, props.fontFamily, props.fontSize)),
    });
  }, [props.dark, props.fontFamily, props.fontSize]);

  useEffect(() => {
    view.current?.dispatch({
      effects: editing.current.reconfigure([
        EditorState.readOnly.of(props.readOnly),
        EditorView.editable.of(!props.readOnly),
      ]),
    });
  }, [props.readOnly]);

  useEffect(() => {
    const editor = view.current;
    // The common typing echo: the parent hands back the exact string this editor just emitted.
    if (!editor || props.value === emitted.current) return;
    // Forget the echo once the parent diverges, so a later external value equal to an old emission still syncs.
    emitted.current = undefined;
    const previous = editor.state.doc.toString();
    if (previous === props.value) return;
    const change = minimalDocumentChange(previous, props.value);
    changing.current = true;
    // External syncs (file loads, visual edits, review decisions) must not become undoable local edits.
    editor.dispatch({ changes: change, annotations: Transaction.addToHistory.of(false) });
    changing.current = false;
  }, [props.value]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    // Diffs against HEAD are recomputed from the live document; while typing they are debounced and the
    // existing decorations are mapped through each change so they stay anchored until the refresh lands.
    const refresh = () => {
      const { comparisonBase, showTrackChanges, trackChangesOverride, activeTrackChange } = latest.current;
      const doc = editor.state.doc;
      const cache = diffed.current;
      let text: string | undefined;
      const source = () => (text ??= doc.toString());
      const effects: StateEffect<unknown>[] = [];
      if (cache.doc !== doc || cache.base !== comparisonBase) {
        Object.assign(cache, { doc, base: comparisonBase });
        effects.push(setLineChanges.of(editorLineChanges(comparisonBase, source())));
      }
      let track: readonly EditorTrackChange[] = [];
      if (showTrackChanges && trackChangesOverride) track = trackChangesOverride;
      else if (showTrackChanges) {
        if (cache.trackDoc !== doc || cache.trackBase !== comparisonBase)
          Object.assign(cache, {
            trackDoc: doc,
            trackBase: comparisonBase,
            track: editorTrackChanges(comparisonBase, source()),
          });
        track = cache.track;
      }
      effects.push(setTrackChanges.of({ changes: track, active: activeTrackChange }));
      editor.dispatch({ effects });
    };
    const typing =
      diffed.current.value !== undefined && diffed.current.value !== props.value && !props.trackChangesOverride;
    diffed.current.value = props.value;
    if (!typing) {
      refresh();
      return;
    }
    const timer = window.setTimeout(refresh, DECORATION_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [props.value, props.comparisonBase, props.showTrackChanges, props.trackChangesOverride, props.activeTrackChange]);

  useEffect(() => {
    view.current?.dispatch({ effects: setActiveTrackChange.of(props.activeTrackChange) });
  }, [props.activeTrackChange]);

  useEffect(() => {
    view.current?.dispatch({ effects: setCitationStatuses.of(props.citationStatuses) });
  }, [props.citationStatuses, props.value]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    editor.dispatch({
      effects: setSearchQuery.of(
        new SearchQuery({ search: props.search, literal: !props.regularExpression, regexp: props.regularExpression }),
      ),
    });
  }, [props.search, props.regularExpression]);

  useEffect(() => {
    const editor = view.current;
    const block = props.blocks.find((candidate) => candidate.id === props.scrollTarget);
    if (editor && block) {
      const progress = Math.max(0, Math.min(1, props.scrollProgress ?? 0));
      const position = Math.min(block.to, block.from + Math.round((block.to - block.from) * progress));
      scrollIntent.current.beginProgrammatic();
      const aligned =
        props.scrollAlignment === 'center' ? positionCentered(editor, position) : positionVisible(editor, position);
      if (!aligned) {
        editor.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) });
      }
      requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
    }
  }, [props.scrollTarget, props.scrollProgress, props.scrollAlignment, props.blocks]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || props.cursorTarget === undefined) return;
    const position = Math.max(0, Math.min(props.cursorTarget, editor.state.doc.length));
    scrollIntent.current.beginProgrammatic();
    editor.dispatch({
      selection: { anchor: position },
      ...(positionVisible(editor, position) ? {} : { effects: EditorView.scrollIntoView(position, { y: 'center' }) }),
    });
    editor.focus();
    requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
  }, [props.cursorTarget]);

  useEffect(() => {
    const editor = view.current;
    const block = props.blocks.find((candidate) => candidate.id === props.activeBlock);
    editor?.dispatch({ effects: setActiveBlock.of(block ? { from: block.from, to: block.to } : undefined) });
  }, [props.activeBlock, props.blocks]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || props.goToLine === undefined) return;
    const lineNumber = Math.max(1, Math.min(props.goToLine, editor.state.doc.lines));
    const position = editor.state.doc.line(lineNumber).from;
    scrollIntent.current.beginProgrammatic();
    editor.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) });
    editor.focus();
    requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
  }, [props.goToLine]);

  useEffect(() => {
    const editor = view.current;
    const range = props.selectionTarget;
    if (!editor || !range) return;
    // CodeMirror stores each line break as one character, including CRLF.
    const offset = (position: number) =>
      Math.min(editor.state.doc.length, latest.current.value.slice(0, position).replace(/\r\n/g, '\n').length);
    const anchor = offset(range.from);
    scrollIntent.current.beginProgrammatic();
    editor.dispatch({
      selection: { anchor, head: offset(range.to) },
      effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
      userEvent: 'select.agent',
    });
    editor.focus();
    requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
  }, [props.selectionTarget]);

  useEffect(() => {
    const editor = view.current;
    const range = props.previewSelectionTarget;
    if (!editor || !range) return;
    const docLength = editor.state.doc.length;
    const anchor = sourceToCmOffset(latest.current.value, docLength, range.from);
    const head = sourceToCmOffset(latest.current.value, docLength, range.to);
    scrollIntent.current.beginProgrammatic();
    editor.dispatch({
      selection: { anchor, head },
      effects: [
        setPairedSelection.of(undefined),
        ...(positionVisible(editor, anchor) ? [] : [EditorView.scrollIntoView(anchor, { y: 'center' })]),
      ],
      userEvent: 'select.preview',
    });
    if (!latest.current.readOnly && latest.current.focusOnPreviewSelection !== false) editor.focus();
    requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
  }, [props.previewSelectionTarget]);

  useEffect(() => {
    const editor = view.current;
    const store = props.pointerStore;
    if (!editor || !store) {
      if (ghostPointer.current) ghostPointer.current.dataset.visible = 'false';
      return;
    }
    let lastPreviewSelection: SourceRange | undefined;
    let lastPulse: number | undefined;
    let flashTimer = 0;
    const triggerClickBeacon = (cmPos: number, flashRange: SourceRange | undefined) => {
      window.clearTimeout(flashTimer);
      if (flashRange && flashRange.to > flashRange.from) {
        editor.dispatch({ effects: setPairedClickFlash.of(flashRange) });
        flashTimer = window.setTimeout(() => {
          editor.dispatch({ effects: setPairedClickFlash.of(undefined) });
        }, 920);
      }
      const beacon = clickBeacon.current;
      const hostRect = host.current?.getBoundingClientRect();
      if (!beacon || !hostRect) return;
      const place = () => {
        const coords = editor.coordsAtPos(cmPos);
        const viewport = editor.scrollDOM.getBoundingClientRect();
        if (!coords || coords.bottom < viewport.top || coords.top > viewport.bottom) return;
        beacon.style.setProperty('--beacon-x', `${Math.round(coords.left - hostRect.left)}px`);
        beacon.style.setProperty('--beacon-y', `${Math.round(coords.top - hostRect.top)}px`);
        beacon.style.setProperty('--beacon-h', `${Math.max(16, Math.round(coords.bottom - coords.top))}px`);
        beacon.classList.remove('pulsing');
        // Force reflow so rapid consecutive clicks restart the CSS keyframe animation.
        void beacon.offsetWidth;
        beacon.classList.add('pulsing');
      };
      requestAnimationFrame(place);
    };
    const sync = () => {
      const state = store.get();
      const docLength = editor.state.doc.length;
      const sourceText = latest.current.value;
      const hover = latest.current.pairedPointerEnabled && state.hover?.origin === 'preview' ? state.hover : undefined;
      const hoverRange = hover?.range
        ? {
            from: sourceToCmOffset(sourceText, docLength, hover.range.from),
            to: sourceToCmOffset(sourceText, docLength, hover.range.to),
          }
        : undefined;
      const previewSel = state.selection?.origin === 'preview' ? state.selection.range : undefined;
      const cmSel = previewSel
        ? {
            from: sourceToCmOffset(sourceText, docLength, previewSel.from),
            to: sourceToCmOffset(sourceText, docLength, previewSel.to),
          }
        : undefined;

      const effects: StateEffect<unknown>[] = [setPairedHover.of(hoverRange), setPairedSelection.of(cmSel)];
      const selectionChanged =
        previewSel &&
        (!lastPreviewSelection ||
          lastPreviewSelection.from !== previewSel.from ||
          lastPreviewSelection.to !== previewSel.to);
      lastPreviewSelection = previewSel;

      if (selectionChanged && cmSel && !positionVisible(editor, cmSel.from)) {
        scrollIntent.current.beginProgrammatic();
        effects.push(EditorView.scrollIntoView(cmSel.from, { y: 'center' }));
        requestAnimationFrame(() => scrollIntent.current.endProgrammatic());
      }
      editor.dispatch({ effects });

      const pulse = state.selection?.origin === 'preview' ? state.selection.pulse : undefined;
      if (pulse !== undefined && pulse !== lastPulse && cmSel && previewSel) {
        lastPulse = pulse;
        const word = previewSel.to > previewSel.from ? previewSel : wordRangeAtOffset(sourceText, previewSel.from);
        const cmFlash =
          word.to > word.from
            ? {
                from: sourceToCmOffset(sourceText, docLength, word.from),
                to: sourceToCmOffset(sourceText, docLength, word.to),
              }
            : undefined;
        triggerClickBeacon(cmSel.from, cmFlash);
      }

      const pointerElement = ghostPointer.current;
      if (!pointerElement) return;
      if (!hover) {
        pointerElement.dataset.visible = 'false';
        return;
      }
      const cmPos = sourceToCmOffset(sourceText, docLength, hover.offset);
      const coords = editor.coordsAtPos(cmPos);
      const hostRect = host.current?.getBoundingClientRect();
      const viewport = editor.scrollDOM.getBoundingClientRect();
      if (
        !coords ||
        !hostRect ||
        coords.bottom < viewport.top ||
        coords.top > viewport.bottom ||
        coords.right < viewport.left ||
        coords.left > viewport.right
      ) {
        pointerElement.dataset.visible = 'false';
        return;
      }
      pointerElement.style.setProperty('--pointer-x', `${Math.round(coords.left - hostRect.left)}px`);
      pointerElement.style.setProperty('--pointer-y', `${Math.round(coords.top - hostRect.top)}px`);
      pointerElement.style.setProperty('--pointer-h', `${Math.max(14, Math.round(coords.bottom - coords.top))}px`);
      pointerElement.dataset.visible = 'true';
    };
    sync();
    const unsubscribe = store.subscribe(sync);
    return () => {
      window.clearTimeout(flashTimer);
      unsubscribe();
    };
  }, [props.pointerStore, props.pairedPointerEnabled, props.value]);

  return (
    <div className="source-editor" ref={host} aria-label="Markdown source editor">
      <div className="source-click-beacon" ref={clickBeacon} aria-hidden="true">
        <span className="click-beacon-ring" />
        <span className="click-beacon-bar" />
      </div>
      <div className="source-ghost-pointer" ref={ghostPointer} data-visible="false" aria-hidden="true">
        <span className="ghost-caret-bar" />
        <svg className="ghost-arrow" viewBox="0 0 18 20" width="16" height="18" aria-hidden="true">
          <path d="M2 1.5L15.5 11.2L9.4 11.9L12.1 17.6L9.5 18.8L6.8 13.1L2.6 16.8Z" />
        </svg>
      </div>
    </div>
  );
}

const DECORATION_DEBOUNCE_MS = 250;

function minimalDocumentChange(
  previous: string,
  next: string,
): { readonly from: number; readonly to: number; readonly insert: string } {
  let from = 0;
  const shared = Math.min(previous.length, next.length);
  while (from < shared && previous.charCodeAt(from) === next.charCodeAt(from)) from += 1;
  let previousTo = previous.length;
  let nextTo = next.length;
  while (previousTo > from && nextTo > from && previous.charCodeAt(previousTo - 1) === next.charCodeAt(nextTo - 1)) {
    previousTo -= 1;
    nextTo -= 1;
  }
  return { from, to: previousTo, insert: next.slice(from, nextTo) };
}

const setActiveBlock = StateEffect.define<SourceRange | undefined>();
const activeBlockField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setActiveBlock)) next = blockDecorations(transaction.state.doc, effect.value);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

class PairedCaretWidget extends WidgetType {
  override eq() {
    return true;
  }
  toDOM() {
    const caret = document.createElement('span');
    caret.className = 'cm-paired-caret';
    caret.setAttribute('aria-hidden', 'true');
    return caret;
  }
  override ignoreEvent() {
    return true;
  }
}

const setPairedSelection = StateEffect.define<SourceRange | undefined>();
const pairedSelectionField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setPairedSelection)) {
        const range = effect.value;
        if (!range) {
          next = Decoration.none;
        } else {
          const from = Math.max(0, Math.min(range.from, transaction.state.doc.length));
          const to = Math.max(from, Math.min(range.to, transaction.state.doc.length));
          next =
            to > from
              ? Decoration.set([Decoration.mark({ class: 'cm-paired-selection' }).range(from, to)])
              : Decoration.set([Decoration.widget({ widget: new PairedCaretWidget(), side: 1 }).range(from)]);
        }
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const setPairedClickFlash = StateEffect.define<SourceRange | undefined>();
const pairedClickFlashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setPairedClickFlash)) {
        const range = effect.value;
        if (!range) {
          next = Decoration.none;
        } else {
          const from = Math.max(0, Math.min(range.from, transaction.state.doc.length));
          const to = Math.max(from, Math.min(range.to, transaction.state.doc.length));
          next =
            to > from
              ? Decoration.set([Decoration.mark({ class: 'cm-paired-click-flash' }).range(from, to)])
              : Decoration.none;
        }
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const setPairedHover = StateEffect.define<SourceRange | undefined>();
const pairedHoverField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setPairedHover)) {
        const range = effect.value;
        if (!range) {
          next = Decoration.none;
        } else {
          const from = Math.max(0, Math.min(range.from, transaction.state.doc.length));
          const to = Math.max(from, Math.min(range.to, transaction.state.doc.length));
          next =
            to > from
              ? Decoration.set([Decoration.mark({ class: 'cm-paired-hover-range' }).range(from, to)])
              : Decoration.none;
        }
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const setLineChanges = StateEffect.define<readonly EditorLineChange[]>();

class LineChangeMarker extends GutterMarker {
  constructor(readonly kind: EditorLineChangeKind) {
    super();
  }
  override toDOM() {
    const marker = document.createElement('span');
    marker.className = `cm-line-change-marker ${this.kind}`;
    marker.title = `${this.kind[0]!.toUpperCase()}${this.kind.slice(1)} line compared with HEAD`;
    return marker;
  }
}

const lineChangeField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(markers, transaction) {
    let next = markers.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setLineChanges)) next = lineChangeMarkers(transaction.state.doc, effect.value);
    return next;
  },
});

const lineChangeGutter = [
  lineChangeField,
  gutter({ class: 'cm-line-change-gutter', markers: (view) => view.state.field(lineChangeField) }),
];

type ActiveTrackChange = Readonly<{ from: number; to: number; baseText: string }>;
const setTrackChanges =
  StateEffect.define<Readonly<{ changes: readonly EditorTrackChange[]; active?: ActiveTrackChange | undefined }>>();
const setActiveTrackChange = StateEffect.define<ActiveTrackChange | undefined>();
const setCitationStatuses = StateEffect.define<ReadonlyMap<string, RenderCitationStatus> | undefined>();

class DeletedTextWidget extends WidgetType {
  constructor(
    readonly value: string,
    readonly active: boolean,
    readonly changeId?: string,
  ) {
    super();
  }
  override eq(other: DeletedTextWidget) {
    return this.value === other.value && this.active === other.active && this.changeId === other.changeId;
  }
  toDOM() {
    const deleted = document.createElement('span');
    deleted.className = `cm-track-delete${this.active ? ' cm-review-active' : ''}`;
    deleted.textContent = this.value.replaceAll('\n', ' ↵ ');
    deleted.title = 'Deleted text';
    if (this.changeId) deleted.dataset.reviewChangeId = this.changeId;
    return deleted;
  }
  override ignoreEvent() {
    return true;
  }
}

const trackChangesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setTrackChanges)) next = trackChangeDecorations(effect.value.changes, effect.value.active);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const activeTrackChangeField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setActiveTrackChange)) {
        const active = effect.value;
        next =
          active && active.from < active.to
            ? Decoration.set([Decoration.mark({ class: 'cm-review-active' }).range(active.from, active.to)])
            : Decoration.none;
      }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const citationStatusField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects)
      if (effect.is(setCitationStatuses)) next = citationStatusDecorations(transaction.state.doc, effect.value);
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function citationStatusDecorations(
  document: Text,
  statuses: ReadonlyMap<string, RenderCitationStatus> | undefined,
): DecorationSet {
  if (!statuses?.size) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  for (const match of remoteCitationMatches(document.toString())) {
    const status = statuses.get(match.key);
    if (!status) continue;
    const className = status.state === 'pending' ? 'cm-citation-pending' : 'cm-citation-error';
    const title =
      status.message ?? (status.state === 'pending' ? `Looking up @${match.key}…` : `Could not resolve @${match.key}.`);
    builder.add(match.from, match.to, Decoration.mark({ class: className, attributes: { title } }));
  }
  return builder.finish();
}

function trackChangeDecorations(changes: readonly EditorTrackChange[], active?: ActiveTrackChange): DecorationSet {
  return Decoration.set(
    changes.map((change) =>
      change.kind === 'insert'
        ? Decoration.mark({
            class: `cm-track-insert${active && change.from < active.to && change.to > active.from ? ' cm-review-active' : ''}`,
            attributes: {
              title: 'Added text',
              ...(change.changeId ? { 'data-review-change-id': change.changeId } : {}),
            },
          }).range(change.from, change.to)
        : Decoration.widget({
            widget: new DeletedTextWidget(
              change.value,
              Boolean(active && change.at === active.from && active.baseText.includes(change.value)),
              change.changeId,
            ),
            side: -1,
          }).range(change.at),
    ),
    true,
  );
}

function lineChangeMarkers(document: Text, changes: readonly EditorLineChange[]): RangeSet<GutterMarker> {
  const markers = new RangeSetBuilder<GutterMarker>();
  for (const change of changes) {
    const line = document.line(Math.max(1, Math.min(document.lines, change.line)));
    markers.add(line.from, line.from, new LineChangeMarker(change.kind));
  }
  return markers.finish();
}

function blockDecorations(document: Text, range: SourceRange | undefined): DecorationSet {
  if (!range || range.from >= range.to || range.from > document.length) return Decoration.none;
  const decorations = [];
  let position = Math.max(0, range.from);
  const to = Math.min(range.to, document.length);
  while (position <= to) {
    const line = document.lineAt(position);
    decorations.push(Decoration.line({ class: 'cm-current-block' }).range(line.from));
    if (line.to >= to || line.to >= document.length) break;
    position = line.to + 1;
  }
  return Decoration.set(decorations);
}

function editorTheme(dark: boolean, fontFamily: Props['fontFamily'], fontSize: number): Extension {
  const scale = fontSize / 14;
  return EditorView.theme(
    {
      '&': { height: '100%', fontSize: `${fontSize}px`, backgroundColor: 'transparent' },
      '.cm-scroller': { fontFamily: fontStack(fontFamily), lineHeight: '1.65' },
      '.cm-gutters': { backgroundColor: 'transparent', border: 'none' },
      '.cm-line-change-gutter': { width: `${5 * scale}px` },
      '.cm-line-change-gutter .cm-gutterElement': { display: 'flex', alignItems: 'stretch', padding: '0' },
      '.cm-line-change-marker': {
        display: 'block',
        width: `${3 * scale}px`,
        minHeight: '100%',
        backgroundColor: 'var(--accent)',
        borderRadius: `0 ${2 * scale}px ${2 * scale}px 0`,
      },
      '.cm-line-change-marker.modified': { backgroundColor: 'var(--orange)' },
      '.cm-line-change-marker.deleted': {
        alignSelf: 'flex-start',
        width: `${4 * scale}px`,
        minHeight: `${3 * scale}px`,
        marginTop: `${2 * scale}px`,
        backgroundColor: 'var(--danger)',
        borderRadius: `0 ${2 * scale}px ${2 * scale}px 0`,
      },
      '.cm-track-insert': {
        color: 'var(--accent-strong)',
        backgroundColor: 'var(--accent-soft)',
        textDecoration: 'underline',
        textDecorationColor: 'var(--accent)',
        textUnderlineOffset: `${2 * scale}px`,
        borderRadius: `${2 * scale}px`,
      },
      '.cm-track-delete': {
        color: 'var(--danger)',
        backgroundColor: 'var(--danger-soft)',
        textDecoration: 'line-through',
        textDecorationThickness: `${1.5 * scale}px`,
        margin: `0 ${1 * scale}px`,
        padding: `0 ${1.5 * scale}px`,
        borderRadius: `${2 * scale}px`,
        whiteSpace: 'pre-wrap',
      },
      '.cm-review-active': { fontWeight: '700' },
      '.cm-content': { padding: `${24 * scale}px ${12 * scale}px ${64 * scale}px` },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--active-line)' },
      '.cm-current-block': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 9%, transparent)',
        boxShadow: `inset ${3 * scale}px 0 0 var(--accent)`,
      },
      '.cm-paired-selection': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 26%, transparent)',
        boxShadow: `inset 0 ${-2 * scale}px 0 var(--accent)`,
        borderRadius: `${2 * scale}px`,
      },
      '.cm-paired-caret': {
        display: 'inline-block',
        position: 'relative',
        width: '0',
        height: '0',
        overflow: 'visible',
        pointerEvents: 'none',
      },
      '.cm-paired-caret::after': {
        content: '""',
        position: 'absolute',
        left: `${-Math.max(1, Math.round(scale))}px`,
        top: '-0.95em',
        width: `${Math.max(2, Math.round(2 * scale))}px`,
        height: '1.2em',
        backgroundColor: 'var(--accent)',
        borderRadius: '1px',
      },
      '.cm-paired-hover-range': {
        backgroundColor: 'color-mix(in srgb, var(--orange) 16%, transparent)',
        boxShadow: `inset 0 ${-1.5 * scale}px 0 color-mix(in srgb, var(--orange) 80%, transparent)`,
        borderRadius: `${2 * scale}px`,
      },
      '.cm-paired-click-flash': {
        '--click-flash-bg': dark ? 'rgba(255, 168, 52, 0.38)' : 'rgba(255, 118, 24, 0.34)',
        '--click-flash-ring': dark ? 'rgba(255, 184, 77, 0.72)' : 'rgba(240, 98, 12, 0.65)',
        borderRadius: `${3 * scale}px`,
        animation: 'mr-click-flash 900ms ease-out forwards',
      },
      '.cm-citation-pending': {
        color: 'var(--orange)',
        backgroundColor: 'color-mix(in srgb, var(--orange) 12%, transparent)',
        textDecoration: 'underline dotted var(--orange)',
        textUnderlineOffset: `${2 * scale}px`,
        borderRadius: `${2 * scale}px`,
      },
      '.cm-citation-error': {
        color: 'var(--danger)',
        backgroundColor: 'var(--danger-soft)',
        textDecoration: 'underline wavy var(--danger)',
        textUnderlineOffset: `${2 * scale}px`,
        borderRadius: `${2 * scale}px`,
      },
    },
    { dark },
  );
}

function editorAppearance(dark: boolean, fontFamily: Props['fontFamily'], fontSize: number): Extension {
  return [
    editorTheme(dark, fontFamily, fontSize),
    syntaxHighlighting(
      HighlightStyle.define([
        {
          tag: tags.url,
          color: dark ? '#8fd8ff' : '#075f82',
          textDecoration: 'underline',
        },
      ]),
    ),
  ];
}

function positionVisible(editor: EditorView, position: number): boolean {
  const coords = editor.coordsAtPos(position);
  const viewport = editor.scrollDOM.getBoundingClientRect();
  if (!coords) return false;
  const margin = Math.min(48, viewport.height * 0.12);
  return coords.top >= viewport.top + margin && coords.bottom <= viewport.bottom - margin;
}

function positionCentered(editor: EditorView, position: number): boolean {
  const coords = editor.coordsAtPos(position);
  if (!coords) return false;
  const viewport = editor.scrollDOM.getBoundingClientRect();
  const positionCenter = (coords.top + coords.bottom) / 2;
  return Math.abs(positionCenter - viewportCenter(viewport)) <= 1;
}

function sourceToCmOffset(source: string, docLength: number, offset: number): number {
  const clamped = Math.max(0, Math.min(offset, source.length));
  if (!source.includes('\r\n')) return Math.min(docLength, clamped);
  return Math.min(docLength, source.slice(0, clamped).replace(/\r\n/g, '\n').length);
}

function cmToSourceOffset(source: string, cmOffset: number): number {
  const target = Math.max(0, cmOffset);
  if (!source.includes('\r\n')) return Math.min(source.length, target);
  let cm = 0;
  let i = 0;
  while (i < source.length && cm < target) {
    i += source[i] === '\r' && source[i + 1] === '\n' ? 2 : 1;
    cm += 1;
  }
  return i;
}

function markdownPathAtCursor(source: string, offset: number, path: string): string {
  if (!/\s/.test(path)) return path;
  const lineStart = source.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  return /!?\[[^\]]*\]\([^)]*$/.test(source.slice(lineStart, offset)) ? `<${path}>` : path;
}
