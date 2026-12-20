import { describe, expect, it } from 'vitest';
import { COMMAND_TAB_CATALOG, WORKSPACE_CATALOG } from './commandCatalog';

describe('app/ui/commandCatalog', () => {
  it('definuje pracovní prostor Návrh, všech 5 karet a 7 skupin se zástupnými příkazy', () => {
    expect(WORKSPACE_CATALOG.map((w) => w.label)).toEqual(['Návrh']);
    expect(COMMAND_TAB_CATALOG.map((t) => t.label)).toEqual([
      'Těleso',
      'Plochy',
      'Síť',
      'Plech',
      'Utility',
    ]);

    const expectedGroups = [
      'Vytvořit',
      'Upravit',
      'Sestavit',
      'Konstrukce',
      'Zkontrolovat',
      'Vložit',
      'Vybrat',
    ];

    for (const tab of COMMAND_TAB_CATALOG) {
      expect(tab.groups.map((g) => g.label)).toEqual(expectedGroups);
      for (const group of tab.groups) {
        expect(group.commands.length).toBeGreaterThan(0);
        for (const cmd of group.commands) {
          expect(cmd.status).toBe('coming-soon');
          expect(cmd.tooltip).toContain('připravuje se');
        }
      }
    }
  });
});
