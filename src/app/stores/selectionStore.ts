import { create } from 'zustand';

/**
 * Zustand store pro výběr entit, hover a filtr výběru (KROK 6A).
 * ZÁMĚRNĚ nemá žádnou závislost na `uiStore` ani jiných storech.
 */

export type SelectionFilter = 'all' | 'body' | 'face' | 'edge' | 'sketch' | 'origin';

export interface SelectionStoreState {
  readonly selectedIds: readonly string[];
  readonly hoverId: string | null;
  readonly filter: SelectionFilter;

  selectOnly: (id: string) => void;
  toggleSelected: (id: string) => void;
  setSelectedIds: (ids: readonly string[]) => void;
  clearSelection: () => void;
  setHoverId: (id: string | null) => void;
  setFilter: (filter: SelectionFilter) => void;
  resetSelection: () => void;
}

export const useSelectionStore = create<SelectionStoreState>((set) => ({
  selectedIds: [],
  hoverId: null,
  filter: 'all',

  selectOnly: (id) =>
    set({
      selectedIds: [id],
    }),

  toggleSelected: (id) =>
    set((s) => ({
      selectedIds: s.selectedIds.includes(id)
        ? s.selectedIds.filter((item) => item !== id)
        : [...s.selectedIds, id],
    })),

  setSelectedIds: (ids) =>
    set({
      selectedIds: [...new Set(ids)],
    }),

  clearSelection: () =>
    set({
      selectedIds: [],
    }),

  setHoverId: (hoverId) => set({ hoverId }),

  setFilter: (filter) => set({ filter }),

  resetSelection: () =>
    set({
      selectedIds: [],
      hoverId: null,
      filter: 'all',
    }),
}));
