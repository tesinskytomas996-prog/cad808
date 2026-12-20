import { beforeEach, describe, expect, it } from 'vitest';
import { useSelectionStore } from './selectionStore';

describe('app/stores/selectionStore', () => {
  beforeEach(() => {
    useSelectionStore.getState().resetSelection();
  });

  it('podporuje výběr jedné entity, vícenásobné přepnutí, hover, filtr a vyčištění', () => {
    const store = useSelectionStore.getState();
    expect(store.selectedIds).toEqual([]);
    expect(store.hoverId).toBeNull();
    expect(store.filter).toBe('all');

    store.selectOnly('origin-axis-x');
    expect(useSelectionStore.getState().selectedIds).toEqual(['origin-axis-x']);

    store.toggleSelected('origin-plane-xy');
    expect(useSelectionStore.getState().selectedIds).toEqual([
      'origin-axis-x',
      'origin-plane-xy',
    ]);

    store.toggleSelected('origin-axis-x');
    expect(useSelectionStore.getState().selectedIds).toEqual(['origin-plane-xy']);

    store.setHoverId('origin-axis-y');
    store.setFilter('origin');
    expect(useSelectionStore.getState().hoverId).toBe('origin-axis-y');
    expect(useSelectionStore.getState().filter).toBe('origin');

    store.clearSelection();
    expect(useSelectionStore.getState().selectedIds).toEqual([]);
  });
});
