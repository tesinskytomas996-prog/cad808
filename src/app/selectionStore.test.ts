import { describe, expect, it } from 'vitest';
import { createBlockWithHoleDocument } from '../data/examples/blockWithHole';
import type { CadDocument } from '../data/schema';
import { CommandHistory } from './commands';
import { createGizmoTransformCommand, snapTransformToGrid } from './gizmoCommand';
import { computeMeasureDistanceMm, SelectionStore } from './selectionStore';

describe('app/selectionStore & gizmoCommand', () => {
  it('synchronizuje výběr, viditelnost a měření v jediném store', () => {
    const store = new SelectionStore();
    const seen: (string | null)[] = [];
    const unsub = store.subscribe((s) => seen.push(s.selectedFeatureId));

    store.selectFeature('base-block');
    expect(store.getState().selectedFeatureId).toBe('base-block');

    store.toggleVisibility('base-block');
    expect(store.getState().hiddenPartIds).toEqual(['base-block']);
    store.toggleVisibility('base-block');
    expect(store.getState().hiddenPartIds).toEqual([]);

    store.addMeasurePoint([0, 0, 0]);
    store.addMeasurePoint([30, 40, 0]);
    expect(computeMeasureDistanceMm(store.getState().measurePoints)).toBeCloseTo(50, 5);

    store.clearMeasure();
    expect(computeMeasureDistanceMm(store.getState().measurePoints)).toBeNull();

    unsub();
    expect(seen).toContain('base-block');
  });

  it('převede pohyb gizma s přichytáváním k mřížce na undo/redo příkaz', () => {
    const doc = createBlockWithHoleDocument();
    const history = new CommandHistory<CadDocument>();

    expect(snapTransformToGrid([12.4, 3.6, -7.2], 5)).toEqual([10, 5, -5]);

    const cmd = createGizmoTransformCommand(
      'base-block',
      [0, 16, 0],
      [23.2, 16.4, -11.9],
      [0, 0, 0],
      [0, 15, 0],
      5,
    );

    const moved = history.execute(cmd, doc);
    const boxMoved = moved.features.find((f) => f.id === 'base-block');
    expect(boxMoved && 'position' in boxMoved ? boxMoved.position : null).toEqual([25, 15, -10]);
    expect(boxMoved && 'rotationDeg' in boxMoved ? boxMoved.rotationDeg : null).toEqual([0, 15, 0]);

    const undone = history.undo(moved);
    const boxRestored = undone?.features.find((f) => f.id === 'base-block');
    expect(boxRestored && 'position' in boxRestored ? boxRestored.position : null).toEqual([0, 16, 0]);
  });
});
