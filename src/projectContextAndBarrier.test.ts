import { describe, expect, it } from 'vitest';
import type { ProfileRecord } from './data/cortizo/schema';
import { BarrierManager } from './app/barrierManager';
import { ProjectContext } from './app/projectContext';
import type { DagNode } from './app/state/dependencyGraph';
import { WebGpuThermalDeformationPipeline } from './render/webgpuThermalDeformationPipeline';

function makeProfile(code: string): ProfileRecord {
  return {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 48] },
        { kind: 'line', start: [70, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('BarrierManager & unified ProjectContext', () => {
  it('locks and unlocks DAG branches safely, tracks version tags, and detects cycles', () => {
    const bm = new BarrierManager();

    const initialDesignTag = bm.getVersionTag('design');
    expect(initialDesignTag).toBe('design:v1');

    bm.lockNodes(['geometry:assembly', 'bim:bom'], 'tx-1', 'design');
    expect(bm.isLocked('geometry:assembly')).toBe(true);
    expect(bm.getActiveLocks().length).toBe(2);

    // Conflicting owner rejected
    expect(() => bm.lockNodes(['bim:bom'], 'tx-2', 'manufacture')).toThrow(/uzamčen transakcí/);
    // Mismatched unlock rejected
    expect(() => bm.unlockNodes(['bim:bom'], 'tx-2')).toThrow(/jiná transakce/);

    // Releasing owner succeeds and bumps version tag
    bm.unlockNodes(['geometry:assembly', 'bim:bom'], 'tx-1', 'design');
    expect(bm.isLocked('geometry:assembly')).toBe(false);
    expect(bm.getVersionTag('design')).toBe('design:v2');
    expect(() => bm.assertConsistentVersion('design', initialDesignTag)).toThrow(/Nekonzistentní/);

    // Cycle detection
    const cyclic: DagNode[] = [
      { id: 'a', kind: 'feature', label: 'A', dependsOn: ['c'], payload: {}, approximate: false, provenance: {} },
      { id: 'b', kind: 'feature', label: 'B', dependsOn: ['a'], payload: {}, approximate: false, provenance: {} },
      { id: 'c', kind: 'feature', label: 'C', dependsOn: ['b'], payload: {}, approximate: false, provenance: {} },
    ];
    const cycleRes = bm.detectCycles(cyclic);
    expect(cycleRes.hasCycle).toBe(true);
    expect(cycleRes.cyclePath.length).toBeGreaterThanOrEqual(3);

    // runWithBarrier always releases locks even when callback throws
    expect(() =>
      bm.runWithBarrier({
        nodeIds: ['node-x'],
        ownerToken: 'tx-err',
        moduleTag: 'simulation',
        fn: () => {
          throw new Error('simulovaná chyba');
        },
      }),
    ).toThrow(/simulovaná chyba/);
    expect(bm.isLocked('node-x')).toBe(false);
  });

  it('synchronizes model, history, simulation matrix reference, 5-axis CAM, and BOM inside ProjectContext transactions', async () => {
    const ctx = new ProjectContext({
      profiles: [makeProfile('COR-70-FRAME'), makeProfile('COR-70-TRANSOM')],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 20,
        designWindForceN: 120,
        coatingThicknessUm: 80,
      },
    });

    const initial = ctx.getSnapshot();
    expect(initial.cycleFree).toBe(true);
    expect(initial.activeLockCount).toBe(0);
    expect(initial.deformMatrixRef.bindGroup).toBe(1);
    expect(initial.deformMatrixRef.binding).toBe(0);

    // Transaction updating ambient temperature updates thermal gradient reference, history, BOM & CAM tags
    const hot = ctx.updateParameterTransaction('ambientTempC', 52, 'simulation', 'Letní simulace');
    expect(hot.activeLockCount).toBe(0);
    expect(hot.cycleFree).toBe(true);
    expect(hot.historyLength).toBe(2);
    expect(hot.versionTags.simulation).toBe('simulation:v2');
    expect(hot.versionTags.bom).toBe('bom:v2');
    expect(hot.versionTags.manufacture).toBe('manufacture:v2');
    expect(Math.abs(hot.deformMatrixRef.thermalBowMm)).toBeGreaterThan(
      Math.abs(initial.deformMatrixRef.thermalBowMm),
    );

    // Feed live deformation matrix reference straight into WebGPU pipeline
    const pipeline = new WebGpuThermalDeformationPipeline();
    await pipeline.initialize();
    const frame = pipeline.dispatch({
      instances: [
        {
          nodeId: 'rail-top',
          worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          sectionWidthMm: 70,
          sectionHeightMm: 48,
          lengthMm: 1200,
          axialThermalStrain: 0.0007,
          temperatureNorm: 0.9,
          hasThermalBreak: true,
        },
      ],
      baseVertices: new Float32Array([0, 0, 0, 1, 0, 0, 1200, 1]),
      deformation: {
        axialStrain: 0.0002,
        bendingScaleMm: hot.deformMatrixRef.thermalBowMm,
        ctePerK: 23.4e-6,
        deltaT: 32,
        referenceLengthMm: 1200,
      },
      cameraDistanceMm: 900,
      deformMatrixOverride: hot.deformMatrixRef.matrixColMajor,
    });
    expect(frame.deformUniformBuffer[13]).toBeCloseTo(hot.deformMatrixRef.thermalBowMm, 4);
    expect(frame.report.bindGroupRefreshed).toBe(true);
    pipeline.dispose();

    // Transaction updating coating thickness updates 5-axis NC code seamlessly
    const coated = ctx.updateParameterTransaction(
      'coatingThicknessUm',
      140,
      'manufacture',
      'Práškový lak 140 µm',
    );
    expect(coated.workspaceState.snapshot.camOutput.jointNcPrograms[0]!.gcode).toContain(
      'COATING_COMP=0.28mm',
    );
    expect(coated.activeLockCount).toBe(0);
  });
});
