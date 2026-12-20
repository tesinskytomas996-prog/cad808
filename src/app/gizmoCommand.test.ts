import { describe, expect, it } from 'vitest';
import type { CadDocument, BoxFeature } from '../data/schema';
import { createGizmoTransformCommand, snapTransformToGrid } from './gizmoCommand';

describe('app/gizmoCommand', () => {
  it('snaps transform values to grid step correctly', () => {
    const snapped = snapTransformToGrid([102, 48, 5.5], 10);
    expect(snapped).toEqual([100, 50, 10]);
  });

  it('executes and undoes TransformFeatureCommand correctly', () => {
    const doc: CadDocument = {
      schemaVersion: 2,
      id: 'doc_1',
      name: 'Test Doc',
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'box_1',
          kind: 'box',
          name: 'Box 1',
          enabled: true,
          width: 100,
          height: 100,
          depth: 100,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          material: 'aluminum-brushed',
        },
      ],
    };

    const cmd = createGizmoTransformCommand(
      'box_1',
      [0, 0, 0],
      [105, 52, 10],
      [0, 0, 0],
      [0, 90, 0],
      10,
    );

    const executed = cmd.execute(doc);
    const boxFeat = executed.features[0] as BoxFeature;
    expect(boxFeat?.position).toEqual([110, 50, 10]);
    expect(boxFeat?.rotationDeg).toEqual([0, 90, 0]);

    const undone = cmd.undo(executed);
    const undoneBox = undone.features[0] as BoxFeature;
    expect(undoneBox?.position).toEqual([0, 0, 0]);
    expect(undoneBox?.rotationDeg).toEqual([0, 0, 0]);
  });
});
