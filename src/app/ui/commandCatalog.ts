import type { CommandRibbonTabId, WorkspaceId } from '../stores/uiStore';

/**
 * Datový registr pásu příkazů (KROK 6A).
 * Komponenta AppShell z něj pouze vykresluje karty, skupiny a zástupné příkazy.
 * Všechny příkazy jsou zatím ve stavu `coming-soon` ("připravuje se").
 */

export type CommandIconKey =
  | 'box'
  | 'cylinder'
  | 'sphere'
  | 'pen-tool'
  | 'move'
  | 'layers'
  | 'sparkles'
  | 'scissors'
  | 'link'
  | 'compass'
  | 'ruler'
  | 'eye'
  | 'upload'
  | 'download'
  | 'mouse-pointer'
  | 'filter'
  | 'grid'
  | 'wrench'
  | 'sheet'
  | 'triangle';

export interface CommandItemSpec {
  readonly id: string;
  readonly label: string;
  readonly icon: CommandIconKey;
  readonly status: 'coming-soon';
  readonly tooltip: string;
  readonly hasDropdown?: boolean;
}

export interface CommandGroupSpec {
  readonly id: string;
  readonly label: string;
  readonly commands: readonly CommandItemSpec[];
}

export interface CommandTabSpec {
  readonly id: CommandRibbonTabId;
  readonly label: string;
  readonly groups: readonly CommandGroupSpec[];
}

export interface WorkspaceSpec {
  readonly id: WorkspaceId;
  readonly label: string;
}

export const WORKSPACE_CATALOG: readonly WorkspaceSpec[] = [
  { id: 'design', label: 'Návrh' },
];

function cmd(
  id: string,
  label: string,
  icon: CommandIconKey,
  hasDropdown = false,
): CommandItemSpec {
  return {
    id,
    label,
    icon,
    status: 'coming-soon',
    tooltip: `${label} — připravuje se`,
    hasDropdown,
  };
}

function buildStandardGroups(prefix: string, primaryLabel: string, primaryIcon: CommandIconKey): readonly CommandGroupSpec[] {
  return [
    {
      id: `${prefix}-create`,
      label: 'Vytvořit',
      commands: [
        cmd(`${prefix}-sketch`, 'Skica', 'pen-tool'),
        cmd(`${prefix}-primary`, primaryLabel, primaryIcon, true),
        cmd(`${prefix}-prim`, 'Tvar', 'cylinder', true),
      ],
    },
    {
      id: `${prefix}-modify`,
      label: 'Upravit',
      commands: [
        cmd(`${prefix}-fillet`, 'Zaoblení', 'sparkles', true),
        cmd(`${prefix}-cut`, 'Řez / Dělit', 'scissors'),
        cmd(`${prefix}-move`, 'Posunout', 'move'),
      ],
    },
    {
      id: `${prefix}-assemble`,
      label: 'Sestavit',
      commands: [
        cmd(`${prefix}-joint`, 'Vazba', 'link', true),
      ],
    },
    {
      id: `${prefix}-construct`,
      label: 'Konstrukce',
      commands: [
        cmd(`${prefix}-plane`, 'Rovina', 'compass', true),
      ],
    },
    {
      id: `${prefix}-inspect`,
      label: 'Zkontrolovat',
      commands: [
        cmd(`${prefix}-measure`, 'Měření', 'ruler'),
        cmd(`${prefix}-analysis`, 'Analýza', 'eye', true),
      ],
    },
    {
      id: `${prefix}-insert`,
      label: 'Vložit',
      commands: [
        cmd(`${prefix}-import`, 'Vložit DXF', 'upload', true),
        cmd(`${prefix}-export`, 'Export', 'download', true),
      ],
    },
    {
      id: `${prefix}-select`,
      label: 'Vybrat',
      commands: [
        cmd(`${prefix}-select`, 'Výběr', 'mouse-pointer', true),
        cmd(`${prefix}-filter`, 'Filtr', 'filter', true),
      ],
    },
  ];
}

export const COMMAND_TAB_CATALOG: readonly CommandTabSpec[] = [
  {
    id: 'solid',
    label: 'Těleso',
    groups: buildStandardGroups('solid', 'Vysunout', 'box'),
  },
  {
    id: 'surface',
    label: 'Plochy',
    groups: buildStandardGroups('surface', 'Plocha', 'layers'),
  },
  {
    id: 'mesh',
    label: 'Síť',
    groups: buildStandardGroups('mesh', 'Tesselace', 'triangle'),
  },
  {
    id: 'sheet',
    label: 'Plech',
    groups: buildStandardGroups('sheet', 'Příruba', 'sheet'),
  },
  {
    id: 'utilities',
    label: 'Utility',
    groups: buildStandardGroups('utilities', 'Nástroj', 'wrench'),
  },
];
