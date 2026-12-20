import { describe, expect, it } from 'vitest';
import { createBlockWithHoleFilletedDocument } from '../data/examples/blockWithHoleFilleted';
import type { CadDocument } from '../data/schema';
import {
  ReorderFeatureCommand,
  ReplaceDocumentCommand,
  ToggleFeatureCommand,
} from './cadCommands';
import { CommandHistory } from './commands';

describe('app/commands', () => {
  it('supports undo and redo for ReplaceDocumentCommand, ToggleFeatureCommand, and ReorderFeatureCommand', () => {
    const history = new CommandHistory<CadDocument>();
    let doc = createBlockWithHoleFilletedDocument();

    // 1. Vypnutí prvku + undo/redo
    doc = history.execute(
      new ToggleFeatureCommand('top-edge-fillet', 'Zaoblení horních hran', true, false),
      doc,
    );
    expect(doc.features.find((f) => f.id === 'top-edge-fillet')?.enabled).toBe(false);
    expect(history.getMeta().canUndo).toBe(true);

    const undoneToggle = history.undo(doc);
    expect(undoneToggle).not.toBeNull();
    doc = undoneToggle!;
    expect(doc.features.find((f) => f.id === 'top-edge-fillet')?.enabled).toBe(true);

    const redoneToggle = history.redo(doc);
    expect(redoneToggle).not.toBeNull();
    doc = redoneToggle!;
    expect(doc.features.find((f) => f.id === 'top-edge-fillet')?.enabled).toBe(false);

    // 2. Změna pořadí + undo
    doc = history.execute(
      new ReorderFeatureCommand('hole-cylinder', 'Válcový otvor', 'up'),
      doc,
    );
    expect(doc.features[0]?.id).toBe('hole-cylinder');

    const undoneReorder = history.undo(doc);
    expect(undoneReorder).not.toBeNull();
    doc = undoneReorder!;
    expect(doc.features[0]?.id).toBe('base-block');

    // 3. Nahrazení dokumentu
    const renamed: CadDocument = { ...doc, name: 'Přejmenovaný model' };
    doc = history.execute(new ReplaceDocumentCommand(doc, renamed, 'Přejmenovat'), doc);
    expect(doc.name).toBe('Přejmenovaný model');
    const undoneReplace = history.undo(doc);
    expect(undoneReplace?.name).toBe('Kvádr s otvorem a zaoblenými hranami');
  });
});
