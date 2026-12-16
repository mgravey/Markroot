// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSearchPanel } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { workspacePath } from '@markroot/core';
import { DocumentSession } from '@markroot/document';
import { PairedPointerStore } from '../hooks/pointer-store.js';
import { SourceEditor } from './SourceEditor.js';

type Props = ComponentProps<typeof SourceEditor>;

const path = workspacePath('docs/draft.md');
const value = '# Heading\n\nalpha beta\n';
let cleanup: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  // CodeMirror measures selection ranges on animation frames, which jsdom cannot lay out.
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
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

function mount(overrides: Partial<Props> = {}) {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const callbacks = { onChange: vi.fn(), onSelection: vi.fn(), onScroll: vi.fn(), onSave: vi.fn(), onFind: vi.fn() };
  let props: Props = {
    path,
    workspacePaths: [],
    value,
    blocks: new DocumentSession(path, overrides.value ?? value).snapshot().blocks,
    showTrackChanges: false,
    readOnly: false,
    search: '',
    regularExpression: false,
    dark: false,
    fontFamily: 'sans',
    fontSize: 16,
    scrollAlignment: 'center',
    ...callbacks,
    ...overrides,
  };
  function render(next: Partial<Props> = {}) {
    props = { ...props, ...next };
    act(() => root.render(createElement(SourceEditor, props)));
  }
  function unmount() {
    act(() => root.unmount());
    host.remove();
    cleanup = undefined;
  }
  cleanup = unmount;
  render();
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  return { view, blocks: props.blocks, render, unmount, ...callbacks };
}

function nextFrame() {
  act(() => {
    vi.advanceTimersToNextFrame();
  });
}

describe('SourceEditor', () => {
  it('emits edits and selections, then preserves selection through parent echoes and external edits', () => {
    const { view, render, onChange, onSelection } = mount();
    expect(view.state.doc.toString()).toBe(value);
    expect(view.dom.querySelector('.cm-lineNumbers')?.textContent).toContain('3');

    const edited = value.replace('alpha', 'ALPHA');
    const from = value.indexOf('alpha');
    act(() => {
      view.dispatch({ changes: { from, to: from + 5, insert: 'ALPHA' }, selection: { anchor: from, head: from + 5 } });
    });

    expect(onChange).toHaveBeenCalledExactlyOnceWith(edited);
    expect(onSelection).toHaveBeenCalledExactlyOnceWith({ from, to: from + 5 });

    render({ value: edited });
    expect(view.state.selection.main).toMatchObject({ from, to: from + 5 });
    render({ value: `${edited}\nNew paragraph.\n`, readOnly: true, dark: true, fontFamily: 'mono', fontSize: 18 });
    expect(view.state.doc.toString()).toBe(`${edited}\nNew paragraph.\n`);
    expect(view.state.selection.main).toMatchObject({ from, to: from + 5 });
    expect(view.contentDOM.getAttribute('contenteditable')).toBe('false');
    expect(onChange).toHaveBeenCalledTimes(1);

    // A former local emission can later arrive as an external value in its own right.
    render({ value: edited, readOnly: false });
    expect(view.state.doc.toString()).toBe(edited);
    expect(view.contentDOM.getAttribute('contenteditable')).toBe('true');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('routes the editor shortcuts to the current Save and Find handlers', () => {
    const { view, render, onSave, onFind } = mount();
    const save = vi.fn();
    const find = vi.fn();
    render({ onSave: save, onFind: find });

    const mac = /Mac/.test(navigator.platform);
    for (const key of ['s', 'f']) {
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
        metaKey: mac,
        ctrlKey: !mac,
      });
      act(() => {
        view.contentDOM.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(true);
    }

    expect(save).toHaveBeenCalledOnce();
    expect(find).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    expect(onFind).not.toHaveBeenCalled();
  });

  it('keeps the search query until the search panel opens and updates literal and regex matches', () => {
    const { view, blocks, render } = mount({ value: 'a.b and acb\n\na.b again\n', search: 'a.b' });
    const matches = () => [...view.dom.querySelectorAll('.cm-searchMatch')].map((mark) => mark.textContent);
    act(() => {
      openSearchPanel(view);
    });
    render({ activeBlock: blocks[1]!.id });
    expect(view.dom.querySelector('.cm-current-block')?.textContent).toBe('a.b again');
    expect(matches()).toEqual(['a.b', 'a.b']);

    render({ activeBlock: blocks[0]!.id, regularExpression: true });
    expect(view.dom.querySelector('.cm-current-block')?.textContent).toBe('a.b and acb');
    expect(matches()).toEqual(['a.b', 'acb', 'a.b']);

    render({ search: '[' });
    expect(matches()).toEqual([]);
  });

  it('reports clamped cursor and line navigation as source selections', () => {
    const { view, render, onSelection } = mount();
    render({ cursorTarget: value.length + 100 });
    expect(view.hasFocus).toBe(true);
    expect(onSelection).toHaveBeenLastCalledWith({ from: value.length, to: value.length });
    render({ goToLine: 3 });
    const from = value.indexOf('alpha');
    expect(onSelection).toHaveBeenLastCalledWith({ from, to: from });
    render({ goToLine: -1 });
    expect(onSelection).toHaveBeenLastCalledWith({ from: 0, to: 0 });
  });

  it('selects the requested source range across CRLF line breaks', () => {
    const source = '# Title\r\n\r\nSelect this.\r\n';
    const { view, render } = mount({ value: source });
    const from = source.indexOf('Select');
    render({ selectionTarget: { from, to: from + 'Select this'.length } });
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('Select this');
    expect(view.hasFocus).toBe(true);
  });

  it('pastes known workspace paths relative to the open Markdown document', () => {
    const initial = '[Figure]()';
    const { view, onChange } = mount({ value: initial, workspacePaths: [workspacePath('assets/my figure.png')] });
    act(() => {
      view.dispatch({ selection: { anchor: initial.indexOf(')') } });
    });
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { getData: () => ' ./assets/my figure.png ' },
    });
    act(() => {
      view.contentDOM.dispatchEvent(paste);
    });

    expect(paste.defaultPrevented).toBe(true);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('[Figure](<../assets/my figure.png>)');
  });

  it('shows line and word changes against HEAD, then refreshes the diff after edits settle', () => {
    const initial = 'We kept gamma.\n';
    const restored = 'We kept delta.\n';
    const { view, render } = mount({ value: initial, comparisonBase: restored, showTrackChanges: true });
    expect(view.dom.querySelector('.cm-line-change-marker.modified')?.getAttribute('title')).toBe(
      'Modified line compared with HEAD',
    );
    expect(view.dom.querySelector('.cm-track-insert')?.textContent).toBe('gamma');
    expect(view.dom.querySelector('.cm-track-delete')?.textContent).toBe('delta');

    act(() => {
      view.dispatch({ changes: { from: initial.indexOf('gamma'), to: initial.indexOf('gamma') + 5, insert: 'delta' } });
    });
    render({ value: restored });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(view.dom.querySelector('.cm-line-change-marker, .cm-track-insert, .cm-track-delete')).toBeNull();
  });

  it('activates the review change attached to a deletion widget', () => {
    const onTrackChangeActivate = vi.fn();
    const { view, render } = mount({
      value: 'Kept.',
      showTrackChanges: true,
      trackChangesOverride: [{ kind: 'delete', at: 0, value: 'First\nSecond', changeId: 'delete-1' }],
      activeTrackChange: { from: 0, to: 0, baseText: 'First\nSecond' },
      onTrackChangeActivate,
    });
    const deletion = view.dom.querySelector<HTMLElement>('.cm-track-delete.cm-review-active')!;
    expect(deletion.textContent).toBe('First ↵ Second');
    act(() => {
      deletion.click();
    });
    expect(onTrackChangeActivate).toHaveBeenCalledExactlyOnceWith('delete-1');

    render({ showTrackChanges: false, activeTrackChange: undefined });
    expect(view.dom.querySelector('.cm-track-delete')).toBeNull();
  });

  it('publishes user scrolls by block and cancels pending updates on unmount', () => {
    const { view, blocks, onScroll, render, unmount } = mount();
    const target = blocks[1]!;
    const offset = target.from + 2;
    vi.spyOn(view, 'posAtCoords').mockReturnValue(offset);
    const scroll = () => act(() => void view.scrollDOM.dispatchEvent(new Event('scroll')));
    const wheel = () => act(() => void view.scrollDOM.dispatchEvent(new WheelEvent('wheel')));

    render({ scrollTarget: target.id, scrollProgress: 0.5 });
    scroll();
    nextFrame();
    expect(onScroll).not.toHaveBeenCalled();

    wheel();
    scroll();
    nextFrame();
    expect(onScroll).toHaveBeenCalledExactlyOnceWith(target.id, 2 / (target.to - target.from));

    const destroy = vi.spyOn(view, 'destroy');
    scroll();
    unmount();
    wheel();
    scroll();
    nextFrame();
    expect(destroy).toHaveBeenCalledOnce();
    expect(onScroll).toHaveBeenCalledTimes(1);
  });

  it('mirrors preview hover pointer and selection decorations via PairedPointerStore', () => {
    const pointerStore = new PairedPointerStore();
    const { view } = mount({ pointerStore, pairedPointerEnabled: true });
    const alphaFrom = value.indexOf('alpha');
    const alphaTo = alphaFrom + 'alpha'.length;

    vi.spyOn(view, 'coordsAtPos').mockReturnValue({ left: 40, right: 48, top: 30, bottom: 48 });
    vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 200));

    act(() => {
      pointerStore.setSelection({ origin: 'preview', range: { from: alphaFrom, to: alphaTo } });
      pointerStore.setHover({ origin: 'preview', offset: alphaFrom, range: { from: alphaFrom, to: alphaTo } });
    });
    expect(view.dom.querySelector('.cm-paired-selection')?.textContent).toBe('alpha');
    expect(view.dom.querySelector('.cm-paired-hover-range')?.textContent).toBe('alpha');
    const ghost = view.dom.parentElement?.querySelector<HTMLElement>('.source-ghost-pointer');
    expect(ghost?.dataset.visible).toBe('true');

    vi.spyOn(view, 'posAtCoords').mockReturnValue(alphaFrom + 2);
    act(() => {
      view.contentDOM.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 44, clientY: 36 }));
    });
    nextFrame();
    expect(pointerStore.get().hover).toEqual({
      origin: 'source',
      offset: alphaFrom + 2,
      range: { from: alphaFrom, to: alphaTo },
    });

    act(() => {
      view.dom.dispatchEvent(new MouseEvent('pointerleave', { bubbles: false }));
    });
    expect(pointerStore.get().hover).toBeUndefined();
  });

  it('applies previewSelectionTarget as a true CodeMirror selection without echoing onSelection', () => {
    const pointerStore = new PairedPointerStore();
    const { view, render, onSelection } = mount({ pointerStore });
    const betaFrom = value.indexOf('beta');
    const betaTo = betaFrom + 'beta'.length;

    render({ previewSelectionTarget: { from: betaFrom, to: betaTo } });
    expect(view.state.selection.main).toMatchObject({ from: betaFrom, to: betaTo });
    expect(onSelection).not.toHaveBeenCalled();

    view.contentDOM.blur();
    const alphaFrom = value.indexOf('alpha');
    const alphaTo = alphaFrom + 'alpha'.length;
    const focusSpy = vi.spyOn(view, 'focus');
    render({ previewSelectionTarget: { from: alphaFrom, to: alphaTo }, focusOnPreviewSelection: false });
    expect(view.state.selection.main).toMatchObject({ from: alphaFrom, to: alphaTo });
    expect(focusSpy).not.toHaveBeenCalled();
  });

  it('emits onSelectionComplete after a pointer selection or click in the editor', () => {
    const onSelectionComplete = vi.fn();
    const { view } = mount({ onSelectionComplete });
    const betaFrom = value.indexOf('beta');
    const betaTo = betaFrom + 'beta'.length;

    act(() => {
      view.contentDOM.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      view.dispatch({ selection: { anchor: betaFrom, head: betaTo } });
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    });
    vi.advanceTimersByTime(10);
    expect(onSelectionComplete).toHaveBeenCalledExactlyOnceWith({ from: betaFrom, to: betaTo });

    // An explicit click can anchor a point comment, including at the first character.
    act(() => {
      view.contentDOM.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      view.dispatch({ selection: { anchor: 0, head: 0 } });
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    });
    vi.advanceTimersByTime(10);
    expect(onSelectionComplete).toHaveBeenLastCalledWith({ from: 0, to: 0 });

    // Dragging/editing text during the gesture does not emit onSelectionComplete.
    act(() => {
      view.contentDOM.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      view.contentDOM.dispatchEvent(new Event('dragstart', { bubbles: true }));
      view.dispatch({ selection: { anchor: betaFrom, head: betaTo } });
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    });
    vi.advanceTimersByTime(10);
    expect(onSelectionComplete).toHaveBeenCalledTimes(2);
  });

  it('decorates pending and errored remote citations and clears them once resolved', () => {
    const citationValue = 'See [@doi:10.1000/pending; @doi:10.1000/bad].\n';
    const statuses = new Map([
      ['doi:10.1000/pending', { state: 'pending' as const, message: 'Looking up @doi:10.1000/pending on doi.org…' }],
      ['doi:10.1000/bad', { state: 'error' as const, message: 'No record found for @doi:10.1000/bad.' }],
    ]);
    const { view, render } = mount({ value: citationValue, citationStatuses: statuses });
    const pending = view.dom.querySelector<HTMLElement>('.cm-citation-pending');
    const errored = view.dom.querySelector<HTMLElement>('.cm-citation-error');
    expect(pending?.textContent).toBe('@doi:10.1000/pending');
    expect(pending?.getAttribute('title')).toBe('Looking up @doi:10.1000/pending on doi.org…');
    expect(errored?.textContent).toBe('@doi:10.1000/bad');
    expect(errored?.getAttribute('title')).toBe('No record found for @doi:10.1000/bad.');

    render({ citationStatuses: new Map() });
    expect(view.dom.querySelector('.cm-citation-pending')).toBeNull();
    expect(view.dom.querySelector('.cm-citation-error')).toBeNull();
  });
});
