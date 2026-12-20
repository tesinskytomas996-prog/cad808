import { describe, expect, it } from 'vitest';
import {
  SharedInstancedBufferPool,
  computeAdaptiveTessellationParams,
  tessellateCylinderAdaptive,
} from './render/adaptiveTessellation';
import {
  CURRENT_PROJECT_FORMAT_VERSION,
  deserializeProjectFromBinary,
  deserializeProjectFromJson,
  serializeProjectToBinary,
  serializeProjectToJson,
  type ProjectPersistencePayload,
} from './data/projectSerializer';
import { ParallelComputeWorkerPool } from './app/computeWorkerPool';
import { createWindowFrameAssembly } from './extensions/assembly/windowFrameSample';
import { runBvhCollisionFeedback } from './extensions/assembly/bvhSolverFeedback';
import { generateMiterJointPlan } from './extensions/manufacturing/miterCutGenerator';
import { translateJointPlanToToolpaths } from './extensions/manufacturing/jointToToolpath';

describe('adaptive tessellation, versioned serialization, worker pool, BVH feedback, joint-to-toolpath', () => {
  it('adaptivní teselace řídí odchylku tětivy podle kamery a sdílí buffery v poolu', () => {
    const near = computeAdaptiveTessellationParams({ cameraDistanceMm: 200 });
    const far = computeAdaptiveTessellationParams({ cameraDistanceMm: 6000 });
    expect(near.lodLevel).toBe('ultra');
    expect(far.lodLevel).toBe('low');
    expect(near.chordalDeflectionMm).toBeLessThan(far.chordalDeflectionMm);

    const meshNear = tessellateCylinderAdaptive(25, 1000, near, 'cor70_round');
    const meshFar = tessellateCylinderAdaptive(25, 1000, far, 'cor70_round');
    expect(meshNear.triangleCount).toBeGreaterThan(meshFar.triangleCount);

    const pool = new SharedInstancedBufferPool();
    const r1 = pool.acquire('cor70_round', near.lodLevel, () => meshNear);
    const r2 = pool.acquire('cor70_round', near.lodLevel, () => meshNear);
    expect(r1.key).toBe(r2.key);
    expect(pool.getStats().uniqueBuffers).toBe(1);
    expect(pool.getStats().totalReferences).toBe(2);
    pool.release(r1.key);
    pool.release(r2.key);
    expect(pool.getStats().uniqueBuffers).toBe(0);
  });

  it('verzovaná serializace (JSON i binární) ověřuje CRC32 integritu a detekuje poškození', () => {
    const sample: ProjectPersistencePayload = {
      projectId: 'proj_cor70',
      projectName: 'Okno COR 70 Evolution',
      savedAtIso: '2026-12-19T18:00:00.000Z',
      parameters: { widthMm: 1200, heightMm: 1500, thermalBreak: true },
      dependencyNodes: [{ id: 'param-width', kind: 'parameter' }],
      dependencyEdges: [{ fromId: 'param-width', toId: 'rail-bottom' }],
      parametricHistory: [{ label: 'Nastavit šířku 1200 mm', timestampIso: '2026-12-19T18:00:00.000Z' }],
      currentState: { activeTab: 'design' },
    };

    const jsonCompressed = serializeProjectToJson(sample, { compress: true });
    const parsedJson = deserializeProjectFromJson(jsonCompressed);
    expect(parsedJson.ok).toBe(true);
    expect(parsedJson.checksumVerified).toBe(true);
    expect(parsedJson.payload?.projectId).toBe('proj_cor70');
    expect(parsedJson.payload?.dependencyEdges).toHaveLength(1);

    // Porušený JSON kontrolní součet musí být odmítnut
    const corruptedJson = jsonCompressed.replace(
      /"checksumHex":"[0-9a-f]{8}"/,
      '"checksumHex":"deadbeef"',
    );
    const badJson = deserializeProjectFromJson(corruptedJson);
    expect(badJson.ok).toBe(false);
    expect(badJson.checksumVerified).toBe(false);
    expect(badJson.error).toContain('CRC32');

    // Binární formát s hlavičkou PCAD a CRC32
    const bin = serializeProjectToBinary(sample, { compress: true });
    expect(bin.byteLength).toBeGreaterThan(16);
    const parsedBin = deserializeProjectFromBinary(bin);
    expect(parsedBin.ok).toBe(true);
    expect(parsedBin.originalVersion).toBe(CURRENT_PROJECT_FORMAT_VERSION);
    expect(parsedBin.payload?.parameters.widthMm).toBe(1200);

    // Přetočení jediného bajtu v binárním souboru musí selhat na integritě
    const tampered = new Uint8Array(bin);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    const badBin = deserializeProjectFromBinary(tampered);
    expect(badBin.ok).toBe(false);
    expect(badBin.checksumVerified).toBe(false);
  });

  it('paralelní worker pool spouští úlohy podle priority, respektuje zrušení a neblokuje vlákno', async () => {
    const pool = new ParallelComputeWorkerPool(2);
    const order: string[] = [];

    const pLow = pool.submit({
      id: 'mesh_low',
      kind: 'meshing',
      priority: 1,
      payload: 10,
      execute: (v) => {
        order.push('mesh_low');
        return v * 2;
      },
    });
    const pHigh = pool.submit({
      id: 'tol_high',
      kind: 'tolerance',
      priority: 10,
      payload: 5,
      execute: (v) => {
        order.push('tol_high');
        return v * 3;
      },
    });

    const controller = new AbortController();
    const pCancelled = pool.submit({
      id: 'bool_cancel',
      kind: 'boolean',
      payload: 1,
      signal: controller.signal,
      execute: () => 99,
    });
    const cancelledExpectation = expect(pCancelled).rejects.toThrow(/zrušena/i);
    controller.abort();

    const [rLow, rHigh] = await Promise.all([pLow, pHigh]);
    expect(rLow).toBe(20);
    expect(rHigh).toBe(15);
    expect(order[0]).toBe('tol_high');
    await cancelledExpectation;
    expect(pool.getStats().completedCount).toBe(2);
    expect(pool.getStats().cancelledCount).toBe(1);
  });

  it('BVH kolizní vrstva detekuje průnik obálek a propíše separační korekci do sestavy', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    // Vytvoříme záměrný překryv dvou komponent
    const overlapping = {
      ...asm,
      components: [
        {
          ...asm.components[0]!,
          id: 'fixed_frame',
          transform: { position: [0, 0, 0] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] },
          sectionWidthMm: 60,
          sectionHeightMm: 45,
          lengthMm: 500,
        },
        {
          ...asm.components[1]!,
          id: 'moving_sash',
          transform: { position: [40, 0, 0] as [number, number, number], rotationDeg: [0, 0, 0] as [number, number, number] },
          sectionWidthMm: 60,
          sectionHeightMm: 45,
          lengthMm: 500,
        },
      ],
    };

    const report = runBvhCollisionFeedback(overlapping, {
      fixedComponentIds: new Set(['fixed_frame']),
      applyCorrections: true,
    });

    expect(report.hasCollisions).toBe(true);
    expect(report.antiPenetrationConstraints).toHaveLength(1);
    expect(report.maxPenetrationMm).toBeCloseTo(20, 1);

    const moved = report.resolvedAssembly.components.find((c) => c.id === 'moving_sash')!;
    expect(moved.transform.position[0]).toBeCloseTo(60, 1);
  });

  it('překladač spojů na CNC dráhy vygeneruje řezy i vrtání rohovníků z geometrie uzlů', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const jointPlan = generateMiterJointPlan(asm, [
      {
        nodeId: 'corner_tl',
        componentAId: 'rail-top',
        componentBId: 'stile-left',
        normalA: [1, 0, 0],
        normalB: [0, -1, 0],
        nodePositionMm: [0, 1500, 0],
        hardwareKind: 'corner_cleat',
      },
    ]);

    const toolpaths = translateJointPlanToToolpaths(jointPlan, {
      safeZMm: 60,
      cutDepthMm: 45,
      includeCornerCleatDrilling: true,
    });

    expect(toolpaths.operations.length).toBe(3); // 2 řezy + 1 vrtání rohovníku
    expect(toolpaths.totalCutLengthMm).toBe(108); // 45 + 45 + 18
    expect(toolpaths.operations.some((op) => op.operationKind === 'corner_cleat_drill')).toBe(true);
    expect(toolpaths.operations[0]?.moves.map((m) => m.kind)).toEqual([
      'rapid',
      'plunge',
      'cut',
      'retract',
    ]);
  });
});
