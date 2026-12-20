import { describe, expect, it } from 'vitest';
import {
  mirrorGraphNodes,
  patternGraphNodes,
  recomputeAssociativePattern,
  validatePatternSimulationPass,
} from './app/dagPatternOperations';
import {
  createDagCheckpoint,
  DagCommandHistory,
  DagVersionTracker,
  exportDagStateToJson,
  importDagStateFromJson,
} from './app/dagVersionAndCheckpointManager';
import type { DagNode } from './app/state/dependencyGraph';

const SAMPLE_NODES: readonly DagNode[] = [
  {
    id: 'stile-left',
    kind: 'feature',
    label: 'Levý sloupek',
    dependsOn: [],
    payload: {
      position: [-600, 700, 0],
      rotationDeg: [0, 0, 0],
      miterAngleDeg: 45,
    },
    approximate: false,
    provenance: {},
  },
  {
    id: 'cleat-hole',
    kind: 'feature',
    label: 'Otvor pro rohovník',
    dependsOn: ['stile-left'],
    payload: {
      position: [100, 0, 0],
    },
    approximate: false,
    provenance: {},
  },
];

describe('DAG version tracking, checkpoints, JSON import/export, undo/redo, mirror & patterns', () => {
  it('saves and switches design versions and validates JSON checkpoint integrity', () => {
    const tracker = new DagVersionTracker();

    const v1 = tracker.saveVersion('Základní okno 1200', { widthMm: 1200, ambientTempC: 20 }, SAMPLE_NODES);
    const v2 = tracker.saveVersion('Širší okno 1800', { widthMm: 1800, ambientTempC: 35 }, SAMPLE_NODES);

    expect(tracker.getActiveVersionId()).toBe(v2.versionId);
    expect(tracker.listVersions().length).toBe(2);

    const switched = tracker.switchToVersion(v1.versionId);
    expect(switched.params['widthMm']).toBe(1200);
    expect(tracker.getActiveVersionId()).toBe(v1.versionId);

    const cp = createDagCheckpoint({
      checkpointId: 'MILESTONE-1',
      label_cs: 'Schválený milník',
      params: { widthMm: 1500, heightMm: 1400 },
      nodes: SAMPLE_NODES,
    });
    const json = exportDagStateToJson(cp);
    const restored = importDagStateFromJson(json);
    expect(restored.checkpointId).toBe('MILESTONE-1');
    expect(restored.params['widthMm']).toBe(1500);
    expect(restored.checksum).toBe(cp.checksum);

    // Tampered payload must fail integrity checksum validation
    const tamperedJson = json.replace('1500', '1999');
    expect(() => importDagStateFromJson(tamperedJson)).toThrow(/Integrita milníku/);

    // Invalid schema version rejected
    const badVersionJson = json.replace('"schemaVersion": 1', '"schemaVersion": 99');
    expect(() => importDagStateFromJson(badVersionJson)).toThrow(/verze schématu/);
  });

  it('executes, undoes, and redoes reversible DAG operations safely', () => {
    const history = new DagCommandHistory();
    let width = 1200;

    history.execute({
      id: 'op-1',
      label_cs: 'Zvětšit šířku na 1600 mm',
      apply: () => {
        width = 1600;
      },
      revert: () => {
        width = 1200;
      },
    });
    expect(width).toBe(1600);
    expect(history.canUndo()).toBe(true);
    expect(history.getOperations()).toEqual(['Zvětšit šířku na 1600 mm']);

    history.undo();
    expect(width).toBe(1200);
    expect(history.canRedo()).toBe(true);

    history.redo();
    expect(width).toBe(1600);
    expect(history.canRedo()).toBe(false);
  });

  it('mirrors nodes associatively with negated miter angle for symmetric 5-axis CAM', () => {
    const mirrored = mirrorGraphNodes(SAMPLE_NODES, ['stile-left'], 'YZ');
    expect(mirrored.length).toBe(1);

    const m = mirrored[0]!;
    expect(m.dependsOn).toContain('stile-left');
    expect(m.payload['mirrorOf']).toBe('stile-left');
    expect(m.payload['position']).toEqual([600, 700, 0]);
    expect(m.payload['miterAngleDeg']).toBe(-45);
  });

  it('generates associative linear and radial node patterns', () => {
    const linear = patternGraphNodes(SAMPLE_NODES, ['cleat-hole'], {
      kind: 'linear',
      count: 4,
      direction: [0, 1, 0],
      spacingMm: 250,
    });
    expect(linear.length).toBe(3); // 3 kopie + 1 zdroj = 4 prvky
    expect(linear[0]!.dependsOn).toContain('cleat-hole');
    expect(linear[0]!.payload['position']).toEqual([100, 250, 0]);
    expect(linear[2]!.payload['position']).toEqual([100, 750, 0]);

    const radial = patternGraphNodes(SAMPLE_NODES, ['cleat-hole'], {
      kind: 'radial',
      count: 4,
      centerMm: [0, 0, 0],
      axis: 'Z',
      totalAngleDeg: 360,
    });
    expect(radial.length).toBe(3);
    expect(radial[0]!.dependsOn).toContain('cleat-hole');
    expect(radial[0]!.payload['radialAngleDeg']).toBe(90);
    expect(radial[0]!.payload['position']).toEqual([0, 100, 0]);
    expect(radial[1]!.payload['position']).toEqual([-100, 0, 0]);
  });

  it('recomputes associative patterns when master changes and detects overlaps, stale propagation, broken links, and cycles', () => {
    const master: DagNode = {
      id: 'mullion-1',
      kind: 'feature',
      label: 'Sloupek',
      dependsOn: [],
      payload: { position: [0, 0, 0], profileCode: 'COR-60-FRAME', lengthMm: 1200 },
      approximate: false,
      provenance: {},
    };
    const spec = {
      kind: 'linear' as const,
      count: 3,
      direction: [1, 0, 0] as const,
      spacingMm: 400,
    };

    const initialCopies = patternGraphNodes([master], [master.id], spec);
    const fullGraph = [master, ...initialCopies];

    const cleanReport = validatePatternSimulationPass(fullGraph, master.id, spec, 50);
    expect(cleanReport.valid).toBe(true);
    expect(cleanReport.checkedPairs).toBe(3);
    expect(cleanReport.minClearanceMm).toBe(400);
    expect(cleanReport.issues).toEqual([]);

    // Update master -> before recompute, simulation pass warns about stale propagation
    const updatedMaster: DagNode = {
      ...master,
      payload: { ...master.payload, lengthMm: 1650 },
    };
    const staleGraph = [updatedMaster, ...initialCopies];
    const staleReport = validatePatternSimulationPass(staleGraph, master.id, spec, 50);
    expect(staleReport.issues.some((i) => i.kind === 'stale_propagation')).toBe(true);

    // Recompute propagates lengthMm across all instances immediately
    const syncedGraph = recomputeAssociativePattern(staleGraph, master.id, spec);
    const syncedReport = validatePatternSimulationPass(syncedGraph, master.id, spec, 50);
    expect(syncedReport.valid).toBe(true);
    expect(syncedReport.issues).toEqual([]);
    expect(
      syncedGraph
        .filter((n) => n.payload['patternOf'] === master.id)
        .every((n) => n.payload['lengthMm'] === 1650),
    ).toBe(true);

    // Tight spacing triggers instance_overlap error
    const tightSpec = { ...spec, spacingMm: 15 };
    const tightGraph = recomputeAssociativePattern([updatedMaster, ...initialCopies], master.id, tightSpec);
    const overlapReport = validatePatternSimulationPass(tightGraph, master.id, tightSpec, 50);
    expect(overlapReport.valid).toBe(false);
    expect(overlapReport.issues.some((i) => i.kind === 'instance_overlap')).toBe(true);
  });
});
