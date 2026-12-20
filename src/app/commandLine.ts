/**
 * Registr a bezpečný parser CAD příkazové řádky (Krok 8).
 * Podporuje jména příkazů, aliasy, našeptávání, argumenty i českou nápovědu.
 */

export interface CommandDefinition {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly syntax: string;
  readonly description: string;
}

export interface ParsedCommandInput {
  readonly ok: true;
  readonly command: CommandDefinition;
  readonly args: readonly string[];
}

export interface ParsedCommandError {
  readonly ok: false;
  readonly message: string;
  readonly suggestions: readonly string[];
}

export const CAD_COMMAND_REGISTRY: readonly CommandDefinition[] = [
  { name: 'BOX', aliases: ['B'], syntax: 'BOX <šířka> <výška> <hloubka>', description: 'Vytvoří kvádr' },
  { name: 'CYLINDER', aliases: ['CYL'], syntax: 'CYLINDER <poloměr> <výška>', description: 'Vytvoří válec' },
  { name: 'MOVE', aliases: ['M'], syntax: 'MOVE <dx> <dy> <dz>', description: 'Posune vybraný prvek' },
  { name: 'ROTATE', aliases: ['RO'], syntax: 'ROTATE <rx> <ry> <rz>', description: 'Otočí vybraný prvek' },
  { name: 'DIST', aliases: ['DI'], syntax: 'DIST', description: 'Změří vzdálenost dvou vybraných bodů' },
  { name: 'EXTRUDE', aliases: ['EXT'], syntax: 'EXTRUDE <výška>', description: 'Vysune profil' },
  { name: 'FILLET', aliases: ['F'], syntax: 'FILLET <poloměr>', description: 'Nastaví poloměr zaoblení' },
  { name: 'UNDO', aliases: ['U'], syntax: 'UNDO', description: 'Vrátí poslední příkaz zpět' },
  { name: 'REDO', aliases: ['RE'], syntax: 'REDO', description: 'Zopakuje vrácený příkaz' },
  { name: 'ZOOM', aliases: ['Z'], syntax: 'ZOOM [iso|top|front|right]', description: 'Přepne pohled kamery' },
  { name: 'EXPORT', aliases: ['EXP'], syntax: 'EXPORT <stl|obj|step|iges|dxf|svg>', description: 'Exportuje model' },
  { name: 'HELP', aliases: ['?'], syntax: 'HELP', description: 'Vypíše přehled příkazů a zkratek' },
];

export function suggestCommands(prefix: string): CommandDefinition[] {
  const q = prefix.trim().toUpperCase();
  if (!q) return [...CAD_COMMAND_REGISTRY];
  return CAD_COMMAND_REGISTRY.filter(
    (cmd) =>
      cmd.name.startsWith(q) || cmd.aliases.some((alias) => alias.startsWith(q)),
  );
}

export function parseCommandLine(input: string): ParsedCommandInput | ParsedCommandError {
  const trimmed = input.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: 'Zadejte příkaz (např. BOX, FILLET, UNDO, ZOOM, EXPORT).',
      suggestions: CAD_COMMAND_REGISTRY.map((c) => c.name),
    };
  }

  const parts = trimmed.split(/\s+/);
  const head = (parts[0] ?? '').toUpperCase();
  const args = parts.slice(1);

  const command = CAD_COMMAND_REGISTRY.find(
    (cmd) => cmd.name === head || cmd.aliases.includes(head),
  );

  if (!command) {
    const suggestions = suggestCommands(head).map((c) => c.name);
    return {
      ok: false,
      message: `Neznámý příkaz "${head}". Zadejte HELP pro seznam příkazů.`,
      suggestions,
    };
  }

  return { ok: true, command, args };
}
