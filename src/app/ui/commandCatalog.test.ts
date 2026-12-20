import { describe, expect, it } from 'vitest';
import { COMMAND_TAB_CATALOG, WORKSPACE_CATALOG } from './commandCatalog';

describe('app/ui/commandCatalog', () => {
  it('definuje pracovní prostor Návrh a 5 okenních karet s připravenými příkazy', () => {
    expect(WORKSPACE_CATALOG.map((w) => w.label)).toEqual(['Návrh']);
    expect(COMMAND_TAB_CATALOG.map((t) => t.label)).toEqual([
      'Sestava',
      'Křídla',
      'Fyzika',
      'Zakázka',
      'Výroba',
    ]);

    for (const tab of COMMAND_TAB_CATALOG) {
      expect(tab.groups.length).toBeGreaterThan(0);
      for (const group of tab.groups) {
        expect(group.commands.length).toBeGreaterThan(0);
        for (const cmd of group.commands) {
          expect(cmd.status).toBe('ready');
          expect(cmd.tooltip.length).toBeGreaterThan(0);
        }
      }
    }
  });
});
