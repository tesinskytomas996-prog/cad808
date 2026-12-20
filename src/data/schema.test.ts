import { describe, expect, it } from 'vitest';
import { createBlockWithHoleDocument } from './examples/blockWithHole';
import rawBlockWithHole from './examples/blockWithHole.json';
import { loadModelFromJson, updateParameterValue } from './loader';
import {
  getActiveOutputFeatureIds,
  resolveCadDocument,
  SCHEMA_VERSION,
} from './schema';

describe('data/schema v2 (feature tree)', () => {
  it('validates blockWithHole.json and resolves hole radius from holeDiameter', () => {
    const result = loadModelFromJson(JSON.stringify(rawBlockWithHole));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.schemaVersion).toBe(SCHEMA_VERSION);
    expect(Object.keys(result.data.parameters)).toEqual([
      'width',
      'height',
      'depth',
      'holeDiameter',
      'holeRadius',
    ]);

    const resolved = resolveCadDocument(result.data, 1);
    const block = resolved.features.find((f) => f.id === 'base-block');
    const holeTool = resolved.features.find((f) => f.id === 'hole-cylinder');
    const cutOp = resolved.features.find((f) => f.id === 'block-with-hole');

    expect(block?.kind).toBe('box');
    if (block?.kind === 'box') {
      expect(block.width).toBe(80);
      expect(block.height).toBe(32);
      expect(block.depth).toBe(54);
    }

    expect(holeTool?.kind).toBe('cylinder');
    if (holeTool?.kind === 'cylinder') {
      expect(holeTool.radius).toBe(10); // holeDiameter / 2
      expect(holeTool.height).toBe(34); // height + 2 mm přesah proti koplanárním stěnám
    }

    expect(cutOp?.kind).toBe('boolean');
    if (cutOp?.kind === 'boolean') {
      expect(cutOp.op).toBe('cut');
      expect(cutOp.targetId).toBe('base-block');
      expect(cutOp.toolId).toBe('hole-cylinder');
      expect(cutOp.keepTool).toBe(false);
    }

    expect(getActiveOutputFeatureIds(result.data)).toEqual(['block-with-hole']);
  });

  it('recomputes dependent dimensions when parameters change', () => {
    const doc = createBlockWithHoleDocument();
    const updated = updateParameterValue(doc, 'holeDiameter', 30);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;

    const resolved = resolveCadDocument(updated.data, 2);
    const holeTool = resolved.features.find((f) => f.id === 'hole-cylinder');
    expect(holeTool?.kind === 'cylinder' ? holeTool.radius : null).toBe(15);
  });

  it('supports sphere and all boolean operations (cut, union, intersect)', () => {
    const model = {
      schemaVersion: 2,
      id: 'all-ops',
      name: 'Všechny operace',
      units: 'mm',
      parameters: {
        r: { label: 'Poloměr', value: 12, min: 1, max: 50, step: 1, unit: 'mm' },
      },
      features: [
        {
          id: 'b1',
          name: 'Kvádr',
          kind: 'box',
          width: 30,
          height: 20,
          depth: 30,
        },
        {
          id: 's1',
          name: 'Koule',
          kind: 'sphere',
          radius: { param: 'r', scale: 1, offset: 0 },
        },
        {
          id: 'c1',
          name: 'Válec',
          kind: 'cylinder',
          radius: 5,
          height: 40,
        },
        {
          id: 'u1',
          name: 'Sjednocení',
          kind: 'boolean',
          op: 'union',
          targetId: 'b1',
          toolId: 's1',
          keepTool: false,
        },
        {
          id: 'i1',
          name: 'Průnik',
          kind: 'boolean',
          op: 'intersect',
          targetId: 'u1',
          toolId: 'c1',
          keepTool: false,
        },
      ],
    };

    const result = loadModelFromJson(JSON.stringify(model));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(getActiveOutputFeatureIds(result.data)).toEqual(['i1']);
  });

  it('rejects old schemaVersion 1 documents', () => {
    const invalid = { ...rawBlockWithHole, schemaVersion: 1 };
    const result = loadModelFromJson(JSON.stringify(invalid));
    expect(result.ok).toBe(false);
  });

  it('rejects forward references and self-referencing booleans in feature tree', () => {
    const forwardRef = {
      ...rawBlockWithHole,
      features: [
        {
          id: 'cut-first',
          name: 'Neplatný řez před definicí',
          kind: 'boolean',
          op: 'cut',
          targetId: 'base-block',
          toolId: 'hole-cylinder',
        },
        rawBlockWithHole.features[0],
        rawBlockWithHole.features[1],
      ],
    };
    expect(loadModelFromJson(JSON.stringify(forwardRef)).ok).toBe(false);

    const selfRef = {
      ...rawBlockWithHole,
      features: [
        rawBlockWithHole.features[0],
        {
          id: 'bad-self',
          name: 'Sebe-odečet',
          kind: 'boolean',
          op: 'cut',
          targetId: 'base-block',
          toolId: 'base-block',
        },
      ],
    };
    expect(loadModelFromJson(JSON.stringify(selfRef)).ok).toBe(false);
  });

  it('rejects negative or zero evaluated sphere radius', () => {
    const invalid = {
      schemaVersion: 2,
      id: 'bad-sphere',
      name: 'Neplatná koule',
      units: 'mm',
      parameters: {
        r: { label: 'Poloměr', value: 4, min: 1, max: 10, step: 1, unit: 'mm' },
      },
      features: [
        {
          id: 's1',
          name: 'Koule',
          kind: 'sphere',
          radius: { param: 'r', scale: 1, offset: -4 },
        },
      ],
    };
    expect(loadModelFromJson(JSON.stringify(invalid)).ok).toBe(false);
  });

  it('validates optional TopoRef with geometric fingerprint on boolean feature', () => {
    const withTopo = {
      ...rawBlockWithHole,
      features: [
        rawBlockWithHole.features[0],
        rawBlockWithHole.features[1],
        {
          ...rawBlockWithHole.features[2],
          referenceHint: {
            entityId: 'base-block:cap:top',
            expectedKind: 'face',
            fallbackFingerprint: {
              surfaceOrCurveType: 'plane',
              centroid: [0, 32, 0],
              normalOrDirection: [0, 1, 0],
              areaOrLength: 4320,
              bboxMin: [-40, 32, -27],
              bboxMax: [40, 32, 27],
              adjacentIds: ['base-block:side:0'],
            },
          },
        },
      ],
    };
    expect(loadModelFromJson(JSON.stringify(withTopo)).ok).toBe(true);
  });
});
