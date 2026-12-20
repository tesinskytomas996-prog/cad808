/**
 * Uživatelské předvolby rozložení a ovládání pracovního prostředí CAD (Krok 6 UX).
 * Ukládají se lokálně v localStorage prohlížeče; v Node/testech fungují bezpečně bez window.
 */

export type WorkspaceTheme = 'light' | 'dark';
export type NavigationPreset = 'fusion' | 'autocad';
export type DisplayUnits = 'mm' | 'inch';

export interface WorkspacePreferences {
  readonly theme: WorkspaceTheme;
  readonly navMode: NavigationPreset;
  readonly leftWidth: number;
  readonly rightWidth: number;
  readonly leftOpen: boolean;
  readonly rightOpen: boolean;
  readonly timelineOpen: boolean;
  readonly showGrid: boolean;
  readonly showEdges: boolean;
  readonly wireframe: boolean;
  readonly snapEnabled: boolean;
  readonly snapStepMm: number;
  readonly units: DisplayUnits;
}

export const WORKSPACE_PREFS_STORAGE_KEY = 'parametric-cad:workspace-prefs:v1';

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferences = {
  theme: 'light',
  navMode: 'fusion',
  leftWidth: 244,
  rightWidth: 320,
  leftOpen: true,
  rightOpen: true,
  timelineOpen: true,
  showGrid: true,
  showEdges: true,
  wireframe: false,
  snapEnabled: true,
  snapStepMm: 1,
  units: 'mm',
};

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function sanitizeWorkspacePreferences(
  raw: Partial<WorkspacePreferences> | null | undefined,
): WorkspacePreferences {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_WORKSPACE_PREFERENCES;
  }
  return {
    theme: raw.theme === 'dark' ? 'dark' : 'light',
    navMode: raw.navMode === 'autocad' ? 'autocad' : 'fusion',
    leftWidth: clamp(raw.leftWidth ?? 244, 180, 420, DEFAULT_WORKSPACE_PREFERENCES.leftWidth),
    rightWidth: clamp(raw.rightWidth ?? 320, 240, 500, DEFAULT_WORKSPACE_PREFERENCES.rightWidth),
    leftOpen: typeof raw.leftOpen === 'boolean' ? raw.leftOpen : DEFAULT_WORKSPACE_PREFERENCES.leftOpen,
    rightOpen: typeof raw.rightOpen === 'boolean' ? raw.rightOpen : DEFAULT_WORKSPACE_PREFERENCES.rightOpen,
    timelineOpen: typeof raw.timelineOpen === 'boolean' ? raw.timelineOpen : DEFAULT_WORKSPACE_PREFERENCES.timelineOpen,
    showGrid: typeof raw.showGrid === 'boolean' ? raw.showGrid : DEFAULT_WORKSPACE_PREFERENCES.showGrid,
    showEdges: typeof raw.showEdges === 'boolean' ? raw.showEdges : DEFAULT_WORKSPACE_PREFERENCES.showEdges,
    wireframe: typeof raw.wireframe === 'boolean' ? raw.wireframe : DEFAULT_WORKSPACE_PREFERENCES.wireframe,
    snapEnabled: typeof raw.snapEnabled === 'boolean' ? raw.snapEnabled : DEFAULT_WORKSPACE_PREFERENCES.snapEnabled,
    snapStepMm: clamp(raw.snapStepMm ?? 1, 0.1, 100, DEFAULT_WORKSPACE_PREFERENCES.snapStepMm),
    units: raw.units === 'inch' ? 'inch' : 'mm',
  };
}

export function loadWorkspacePreferences(): WorkspacePreferences {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_WORKSPACE_PREFERENCES;
    }
    const raw = window.localStorage.getItem(WORKSPACE_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_WORKSPACE_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<WorkspacePreferences>;
    return sanitizeWorkspacePreferences(parsed);
  } catch {
    return DEFAULT_WORKSPACE_PREFERENCES;
  }
}

export function saveWorkspacePreferences(prefs: WorkspacePreferences): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(WORKSPACE_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Bezpečně ignorovat pokud je úložiště blokováno
  }
}
