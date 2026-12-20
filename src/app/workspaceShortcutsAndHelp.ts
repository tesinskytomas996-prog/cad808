import type { UnifiedWorkspaceKind } from './unifiedWorkspaceDataStore';

/**
 * Správce klávesových zkratek a kontextové nápovědy vázaný na aktivní
 * pracovní prostor (`design`, `simulation`, `manufacture`, `global`).
 */

export type ShortcutScope = UnifiedWorkspaceKind | 'global';

export interface WorkspaceShortcutEntry {
  readonly id: string;
  readonly commandId: string;
  readonly scope: ShortcutScope;
  /** Normalizovaná kombinace kláves, např. `ctrl+s`, `shift+m`, `f1`. */
  readonly keyCombo: string;
  readonly label_cs: string;
  readonly helpSummary_cs: string;
}

export interface ContextualHelpTopic {
  readonly id: string;
  readonly scope: ShortcutScope;
  readonly title_cs: string;
  readonly body_cs: string;
  readonly relatedCommandIds: readonly string[];
}

export interface KeyEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
}

export function normalizeKeyCombo(event: KeyEventLike): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push('ctrl');
  if (event.altKey) parts.push('alt');
  if (event.shiftKey) parts.push('shift');
  parts.push(event.key.toLowerCase());
  return parts.join('+');
}

const DEFAULT_SHORTCUTS: readonly WorkspaceShortcutEntry[] = [
  {
    id: 'sc-save',
    commandId: 'project.save',
    scope: 'global',
    keyCombo: 'ctrl+s',
    label_cs: 'Uložit revizi projektu',
    helpSummary_cs: 'Uloží aktuální stav asociativního grafu a kusovníku s kontrolním součtem.',
  },
  {
    id: 'sc-help',
    commandId: 'help.contextual',
    scope: 'global',
    keyCombo: 'f1',
    label_cs: 'Kontextová nápověda',
    helpSummary_cs: 'Zobrazí příručku a zkratky pro právě aktivní pracovní prostor.',
  },
  {
    id: 'sc-design-miter',
    commandId: 'design.miterJoint',
    scope: 'design',
    keyCombo: 'm',
    label_cs: 'Přidat pokosový (Miter) spoj',
    helpSummary_cs: 'Vytvoří 45° rohovou vazbu mezi vybranými profily a aktualizuje délky řezů.',
  },
  {
    id: 'sc-design-param',
    commandId: 'design.editParameters',
    scope: 'design',
    keyCombo: 'p',
    label_cs: 'Upravit parametry rámu',
    helpSummary_cs: 'Otevře sdílené rozměry rámu, které okamžitě přepočítají simulaci i NC kód.',
  },
  {
    id: 'sc-sim-thermal',
    commandId: 'simulation.runThermal',
    scope: 'simulation',
    keyCombo: 't',
    label_cs: 'Spustit tepelnou deformaci',
    helpSummary_cs: 'Vyhodnotí izotermy tepelného mostu a odešle deformaci přes compute pás do WebGPU.',
  },
  {
    id: 'sc-sim-stiffness',
    commandId: 'simulation.solveStiffness',
    scope: 'simulation',
    keyCombo: 'k',
    label_cs: 'Kontrola matice tuhosti',
    helpSummary_cs: 'Ověří posuvy tepelného mostu PA66 a těsnění EPDM proti toleranci.',
  },
  {
    id: 'sc-mfg-nc',
    commandId: 'manufacture.generateNc',
    scope: 'manufacture',
    keyCombo: 'g',
    label_cs: 'Přegenerovat 5-osý NC kód',
    helpSummary_cs: 'Sestaví G-kód pro všechny spoje s kompenzací tloušťky laku a nástroje.',
  },
  {
    id: 'sc-mfg-bom',
    commandId: 'manufacture.openBom',
    scope: 'manufacture',
    keyCombo: 'b',
    label_cs: 'Otevřít asociativní kusovník',
    helpSummary_cs: 'Zobrazí aktuální hmotnosti, plochy a revizní vazbu na výkresovou dokumentaci.',
  },
];

const DEFAULT_HELP_TOPICS: readonly ContextualHelpTopic[] = [
  {
    id: 'help-design',
    scope: 'design',
    title_cs: 'Pracovní prostor Návrh (Design)',
    body_cs: 'Úprava šířky, výšky a vazeb okamžitě přepočítává společný graf závislostí bez nutnosti exportu.',
    relatedCommandIds: ['design.miterJoint', 'design.editParameters'],
  },
  {
    id: 'help-simulation',
    scope: 'simulation',
    title_cs: 'Pracovní prostor Simulace',
    body_cs: 'Tepelná roztažnost a napjatost z tepelných mostů se přenášejí přes compute pás a uniform buffer přímo do rendereru.',
    relatedCommandIds: ['simulation.runThermal', 'simulation.solveStiffness'],
  },
  {
    id: 'help-manufacture',
    scope: 'manufacture',
    title_cs: 'Pracovní prostor Výroba (CAM / BOM)',
    body_cs: 'Asociativní kusovník, výrobní výkresy a 5-osé NC programy čtou stejnou revizi geometrie a tolerancí.',
    relatedCommandIds: ['manufacture.generateNc', 'manufacture.openBom'],
  },
];

export class WorkspaceShortcutsAndHelpManager {
  private readonly shortcuts = new Map<string, WorkspaceShortcutEntry>();
  private readonly helpTopics: readonly ContextualHelpTopic[];

  constructor(
    initialShortcuts: readonly WorkspaceShortcutEntry[] = DEFAULT_SHORTCUTS,
    helpTopics: readonly ContextualHelpTopic[] = DEFAULT_HELP_TOPICS,
  ) {
    this.helpTopics = helpTopics;
    for (const entry of initialShortcuts) {
      this.registerShortcut(entry);
    }
  }

  registerShortcut(entry: WorkspaceShortcutEntry): void {
    const normalizedCombo = entry.keyCombo.toLowerCase();
    for (const existing of this.shortcuts.values()) {
      if (
        existing.id !== entry.id &&
        existing.keyCombo === normalizedCombo &&
        (existing.scope === entry.scope || existing.scope === 'global' || entry.scope === 'global')
      ) {
        throw new Error(
          `Konflikt klávesové zkratky "${normalizedCombo}" mezi "${existing.commandId}" (${existing.scope}) a "${entry.commandId}" (${entry.scope}).`,
        );
      }
    }
    this.shortcuts.set(entry.id, { ...entry, keyCombo: normalizedCombo });
  }

  getShortcutsForWorkspace(workspace: UnifiedWorkspaceKind): readonly WorkspaceShortcutEntry[] {
    return [...this.shortcuts.values()].filter(
      (s) => s.scope === workspace || s.scope === 'global',
    );
  }

  resolveKeyBinding(
    event: KeyEventLike,
    workspace: UnifiedWorkspaceKind,
  ): WorkspaceShortcutEntry | null {
    const combo = normalizeKeyCombo(event);
    const activeMatch = [...this.shortcuts.values()].find(
      (s) => s.scope === workspace && s.keyCombo === combo,
    );
    if (activeMatch) return activeMatch;
    return (
      [...this.shortcuts.values()].find(
        (s) => s.scope === 'global' && s.keyCombo === combo,
      ) ?? null
    );
  }

  getContextualHelp(workspace: UnifiedWorkspaceKind): {
    readonly topic: ContextualHelpTopic | null;
    readonly shortcuts: readonly WorkspaceShortcutEntry[];
  } {
    const topic = this.helpTopics.find((t) => t.scope === workspace) ?? null;
    return {
      topic,
      shortcuts: this.getShortcutsForWorkspace(workspace),
    };
  }
}
