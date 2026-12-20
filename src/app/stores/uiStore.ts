import { create } from 'zustand';

/**
 * Zustand store pro stav uživatelského rozhraní (KROK 6A).
 * ZÁMĚRNĚ nemá žádnou závislost na `selectionStore` ani jiných storech.
 * Perzistence do localStorage používá explicitní verzi a bezpečný fallback při chybě.
 */

export const UI_STORE_VERSION = 1 as const;
export const UI_STORE_STORAGE_KEY = 'parametric-cad:ui-store';

export type AppTheme = 'dark' | 'light';
export type WorkspaceId = 'design';
export type CommandRibbonTabId = 'solid' | 'surface' | 'mesh' | 'sheet' | 'utilities';

export interface PersistedUiSlice {
  readonly theme: AppTheme;
  readonly workspace: WorkspaceId;
  readonly activeRibbonTab: CommandRibbonTabId;
  readonly leftPanelWidth: number;
  readonly leftPanelVisible: boolean;
  readonly commentsExpanded: boolean;
  readonly showGrid: boolean;
}

interface PersistedEnvelope {
  readonly version: number;
  readonly state: Partial<PersistedUiSlice>;
}

export const DEFAULT_UI_PERSISTED: PersistedUiSlice = {
  theme: 'dark',
  workspace: 'design',
  activeRibbonTab: 'solid',
  leftPanelWidth: 260,
  leftPanelVisible: true,
  commentsExpanded: true,
  showGrid: true,
};

const VALID_TABS: readonly CommandRibbonTabId[] = [
  'solid',
  'surface',
  'mesh',
  'sheet',
  'utilities',
];

function clampWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_UI_PERSISTED.leftPanelWidth;
  }
  return Math.max(180, Math.min(440, Math.round(value)));
}

export function sanitizePersistedUi(raw: unknown): PersistedUiSlice {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_UI_PERSISTED;
  }
  const env = raw as Partial<PersistedEnvelope>;
  if (env.version !== UI_STORE_VERSION || !env.state || typeof env.state !== 'object') {
    return DEFAULT_UI_PERSISTED;
  }
  const s = env.state;
  const tab = VALID_TABS.includes(s.activeRibbonTab as CommandRibbonTabId)
    ? (s.activeRibbonTab as CommandRibbonTabId)
    : DEFAULT_UI_PERSISTED.activeRibbonTab;

  return {
    theme: s.theme === 'light' ? 'light' : 'dark',
    workspace: 'design',
    activeRibbonTab: tab,
    leftPanelWidth: clampWidth(s.leftPanelWidth),
    leftPanelVisible:
      typeof s.leftPanelVisible === 'boolean'
        ? s.leftPanelVisible
        : DEFAULT_UI_PERSISTED.leftPanelVisible,
    commentsExpanded:
      typeof s.commentsExpanded === 'boolean'
        ? s.commentsExpanded
        : DEFAULT_UI_PERSISTED.commentsExpanded,
    showGrid: typeof s.showGrid === 'boolean' ? s.showGrid : DEFAULT_UI_PERSISTED.showGrid,
  };
}

export function loadPersistedUiState(): PersistedUiSlice {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_UI_PERSISTED;
    }
    const raw = window.localStorage.getItem(UI_STORE_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_UI_PERSISTED;
    }
    return sanitizePersistedUi(JSON.parse(raw));
  } catch {
    return DEFAULT_UI_PERSISTED;
  }
}

export function savePersistedUiState(state: PersistedUiSlice): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    const envelope: PersistedEnvelope = {
      version: UI_STORE_VERSION,
      state,
    };
    window.localStorage.setItem(UI_STORE_STORAGE_KEY, JSON.stringify(envelope));
  } catch {
    // Bezpečný fallback při plném nebo blokovaném localStorage
  }
}

export interface UiStoreState extends PersistedUiSlice {
  readonly units: 'mm';
  readonly expandedNodeIds: readonly string[];
  readonly hiddenNodeIds: readonly string[];
  readonly statusMessage: string;

  setTheme: (theme: AppTheme) => void;
  setWorkspace: (workspace: WorkspaceId) => void;
  setActiveRibbonTab: (tab: CommandRibbonTabId) => void;
  setLeftPanelWidth: (width: number) => void;
  setLeftPanelVisible: (visible: boolean) => void;
  toggleLeftPanel: () => void;
  toggleComments: () => void;
  toggleGrid: () => void;
  toggleNodeExpanded: (id: string) => void;
  toggleNodeVisibility: (id: string) => void;
  setStatusMessage: (message: string) => void;
  resetUiState: () => void;
}

function persistFrom(state: UiStoreState): void {
  savePersistedUiState({
    theme: state.theme,
    workspace: state.workspace,
    activeRibbonTab: state.activeRibbonTab,
    leftPanelWidth: state.leftPanelWidth,
    leftPanelVisible: state.leftPanelVisible,
    commentsExpanded: state.commentsExpanded,
    showGrid: state.showGrid,
  });
}

const initialPersisted = loadPersistedUiState();

export const useUiStore = create<UiStoreState>((set) => ({
  ...initialPersisted,
  units: 'mm',
  expandedNodeIds: ['doc-root', 'doc-settings', 'origin'],
  hiddenNodeIds: [],
  statusMessage: 'Připraveno — prázdný dokument',

  setTheme: (theme) =>
    set((s) => {
      const next = { ...s, theme };
      persistFrom(next);
      return { theme };
    }),

  setWorkspace: (workspace) =>
    set((s) => {
      const next = { ...s, workspace };
      persistFrom(next);
      return { workspace };
    }),

  setActiveRibbonTab: (activeRibbonTab) =>
    set((s) => {
      const next = { ...s, activeRibbonTab };
      persistFrom(next);
      return { activeRibbonTab };
    }),

  setLeftPanelWidth: (width) =>
    set((s) => {
      const leftPanelWidth = clampWidth(width);
      const next = { ...s, leftPanelWidth };
      persistFrom(next);
      return { leftPanelWidth };
    }),

  setLeftPanelVisible: (leftPanelVisible) =>
    set((s) => {
      const next = { ...s, leftPanelVisible };
      persistFrom(next);
      return { leftPanelVisible };
    }),

  toggleLeftPanel: () =>
    set((s) => {
      const leftPanelVisible = !s.leftPanelVisible;
      const next = { ...s, leftPanelVisible };
      persistFrom(next);
      return { leftPanelVisible };
    }),

  toggleComments: () =>
    set((s) => {
      const commentsExpanded = !s.commentsExpanded;
      const next = { ...s, commentsExpanded };
      persistFrom(next);
      return { commentsExpanded };
    }),

  toggleGrid: () =>
    set((s) => {
      const showGrid = !s.showGrid;
      const next = { ...s, showGrid };
      persistFrom(next);
      return { showGrid };
    }),

  toggleNodeExpanded: (id) =>
    set((s) => ({
      expandedNodeIds: s.expandedNodeIds.includes(id)
        ? s.expandedNodeIds.filter((x) => x !== id)
        : [...s.expandedNodeIds, id],
    })),

  toggleNodeVisibility: (id) =>
    set((s) => ({
      hiddenNodeIds: s.hiddenNodeIds.includes(id)
        ? s.hiddenNodeIds.filter((x) => x !== id)
        : [...s.hiddenNodeIds, id],
    })),

  setStatusMessage: (statusMessage) => set({ statusMessage }),

  resetUiState: () =>
    set(() => {
      savePersistedUiState(DEFAULT_UI_PERSISTED);
      return {
        ...DEFAULT_UI_PERSISTED,
        units: 'mm',
        expandedNodeIds: ['doc-root', 'doc-settings', 'origin'],
        hiddenNodeIds: [],
        statusMessage: 'Připraveno — prázdný dokument',
      };
    }),
}));
