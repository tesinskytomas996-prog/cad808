import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_UI_PERSISTED,
  UI_STORE_STORAGE_KEY,
  UI_STORE_VERSION,
  sanitizePersistedUi,
  useUiStore,
} from './uiStore';

describe('app/stores/uiStore', () => {
  beforeEach(() => {
    useUiStore.getState().resetUiState();
  });

  it('spustí se s výchozím tmavým tématem a bezpečně ignoruje poškozená nebo stará data z úložiště', () => {
    expect(useUiStore.getState().theme).toBe('dark');
    expect(useUiStore.getState().activeRibbonTab).toBe('solid');
    expect(useUiStore.getState().leftPanelVisible).toBe(true);

    expect(sanitizePersistedUi(null)).toEqual(DEFAULT_UI_PERSISTED);
    expect(sanitizePersistedUi('broken')).toEqual(DEFAULT_UI_PERSISTED);
    expect(
      sanitizePersistedUi({ version: UI_STORE_VERSION + 99, state: { theme: 'light' } }),
    ).toEqual(DEFAULT_UI_PERSISTED);

    const valid = sanitizePersistedUi({
      version: UI_STORE_VERSION,
      state: { theme: 'light', activeRibbonTab: 'sheet', leftPanelWidth: 999, leftPanelVisible: false },
    });
    expect(valid.theme).toBe('light');
    expect(valid.activeRibbonTab).toBe('sheet');
    expect(valid.leftPanelWidth).toBe(440);
    expect(valid.leftPanelVisible).toBe(false);
    expect(UI_STORE_STORAGE_KEY).toBe('parametric-cad:ui-store');
  });

  it('přepíná karty, viditelnost uzlů i panelu a omezuje šířku levého panelu', () => {
    const store = useUiStore.getState();
    store.setActiveRibbonTab('mesh');
    store.setLeftPanelWidth(80);
    store.toggleLeftPanel();
    store.toggleNodeVisibility('origin-axis-x');
    store.toggleNodeExpanded('origin');
    store.setTheme('light');

    const next = useUiStore.getState();
    expect(next.activeRibbonTab).toBe('mesh');
    expect(next.leftPanelWidth).toBe(180);
    expect(next.leftPanelVisible).toBe(false);
    expect(next.hiddenNodeIds).toContain('origin-axis-x');
    expect(next.expandedNodeIds).not.toContain('origin');
    expect(next.theme).toBe('light');
  });
});
