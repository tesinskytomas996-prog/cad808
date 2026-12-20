import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKSPACE_PREFERENCES,
  sanitizeWorkspacePreferences,
} from './workspacePrefs';

describe('app/workspacePrefs', () => {
  it('vrátí výchozí nastavení pro prázdný nebo neplatný vstup', () => {
    expect(sanitizeWorkspacePreferences(null)).toEqual(DEFAULT_WORKSPACE_PREFERENCES);
    expect(sanitizeWorkspacePreferences(undefined)).toEqual(DEFAULT_WORKSPACE_PREFERENCES);
  });

  it('správně omezí šířky panelů a rozpozná tmavé téma i AutoCAD navigaci', () => {
    const res = sanitizeWorkspacePreferences({
      theme: 'dark',
      navMode: 'autocad',
      leftWidth: 999,
      rightWidth: 80,
      units: 'inch',
      snapEnabled: false,
    });
    expect(res.theme).toBe('dark');
    expect(res.navMode).toBe('autocad');
    expect(res.leftWidth).toBe(420);
    expect(res.rightWidth).toBe(240);
    expect(res.units).toBe('inch');
    expect(res.snapEnabled).toBe(false);
  });
});
