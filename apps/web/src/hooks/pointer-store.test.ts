import { describe, expect, it, vi } from 'vitest';
import { PairedPointerStore } from './pointer-store.js';

describe('PairedPointerStore', () => {
  it('deduplicates identical hover and selection updates and clears by origin', () => {
    const store = new PairedPointerStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.setHover({ origin: 'preview', offset: 12, range: { from: 10, to: 16 } });
    store.setHover({ origin: 'preview', offset: 12, range: { from: 10, to: 16 } });
    expect(listener).toHaveBeenCalledTimes(1);

    // Clearing from the other origin does not wipe an active hover.
    store.clearHover('source');
    expect(store.get().hover).toEqual({ origin: 'preview', offset: 12, range: { from: 10, to: 16 } });
    expect(listener).toHaveBeenCalledTimes(1);

    store.clearHover('preview');
    expect(store.get().hover).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);

    store.setSelection({ origin: 'source', range: { from: 4, to: 9 } });
    store.setSelection({ origin: 'source', range: { from: 4, to: 9 } });
    expect(listener).toHaveBeenCalledTimes(3);

    store.clear();
    expect(store.get()).toEqual({ hover: undefined, selection: undefined });
    expect(listener).toHaveBeenCalledTimes(4);

    unsubscribe();
    store.setHover({ origin: 'source', offset: 2 });
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
