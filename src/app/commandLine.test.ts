import { describe, expect, it } from 'vitest';
import { parseCommandLine, suggestCommands } from './commandLine';

describe('app/commandLine', () => {
  it('parses command names, aliases, and numeric arguments', () => {
    const box = parseCommandLine('box 80 32 54');
    expect(box.ok).toBe(true);
    if (box.ok) {
      expect(box.command.name).toBe('BOX');
      expect(box.args).toEqual(['80', '32', '54']);
    }

    const undoAlias = parseCommandLine('u');
    expect(undoAlias.ok).toBe(true);
    if (undoAlias.ok) {
      expect(undoAlias.command.name).toBe('UNDO');
    }
  });

  it('returns clear Czech error for unknown commands and suggests prefixes', () => {
    const unknown = parseCommandLine('UNKNOWNCMD');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.message).toContain('Neznámý příkaz');
    }

    expect(suggestCommands('EX').map((c) => c.name)).toEqual(['EXTRUDE', 'EXPORT']);
  });
});
