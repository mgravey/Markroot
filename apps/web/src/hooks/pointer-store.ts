import type { SourceRange } from '@markroot/core';

export type PointerOrigin = 'source' | 'preview';

export interface PairedHover {
  readonly origin: PointerOrigin;
  /** Character offset in the canonical document source. */
  readonly offset: number;
  /** Optional surrounding word or atomic construct range in canonical source coordinates. */
  readonly range?: SourceRange | undefined;
}

export interface PairedMirrorSelection {
  readonly origin: PointerOrigin;
  readonly range: SourceRange;
  /** Optional click pulse counter so repeated clicks in Preview flash a bright landing beacon in Source. */
  readonly pulse?: number | undefined;
}

export interface PairedPointerState {
  readonly hover: PairedHover | undefined;
  readonly selection: PairedMirrorSelection | undefined;
}

function sameRange(left: SourceRange | undefined, right: SourceRange | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.from === right.from && left.to === right.to;
}

function sameHover(left: PairedHover | undefined, right: PairedHover | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.origin === right.origin && left.offset === right.offset && sameRange(left.range, right.range);
}

function sameSelection(left: PairedMirrorSelection | undefined, right: PairedMirrorSelection | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.origin === right.origin && left.pulse === right.pulse && sameRange(left.range, right.range);
}

/**
 * Imperative store for paired hover pointers and mirror carets/selections.
 * Kept outside React state so 60fps pointer movement never triggers full app re-renders
 * and works seamlessly with detached viewer windows.
 */
export class PairedPointerStore {
  private state: PairedPointerState = { hover: undefined, selection: undefined };
  private readonly listeners = new Set<() => void>();

  readonly get = (): PairedPointerState => this.state;

  setHover(hover: PairedHover | undefined): void {
    if (sameHover(this.state.hover, hover)) return;
    this.state = { ...this.state, hover };
    this.emit();
  }

  clearHover(origin?: PointerOrigin): void {
    if (!this.state.hover) return;
    if (origin && this.state.hover.origin !== origin) return;
    this.state = { ...this.state, hover: undefined };
    this.emit();
  }

  setSelection(selection: PairedMirrorSelection | undefined): void {
    if (sameSelection(this.state.selection, selection)) return;
    this.state = { ...this.state, selection };
    this.emit();
  }

  clear(): void {
    if (!this.state.hover && !this.state.selection) return;
    this.state = { hover: undefined, selection: undefined };
    this.emit();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
