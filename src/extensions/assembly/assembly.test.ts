import { describe, expect, it } from 'vitest';
import {
  assemblyDocumentSchema,
  createWindowFrameAssembly,
  deriveCuttingList,
  EN_AW_6063_T5_MATERIAL,
  LevenbergMarquardt6DofSolver,
  prepareSimulationModel,
} from './index';

describe('extensions/assembly', () => {
  const solver = new LevenbergMarquardt6DofSolver();

  it('vyřeší 6-DOF vazby coincident a distance na očekávané transformace', () => {
    const asm = assemblyDocumentSchema.parse({
      schemaVersion: 1,
      id: 'dist-test',
      name: 'Distance Test',
      rootComponentId: 'c1',
      components: [
        {
          id: 'c1',
          name: 'A',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        },
        {
          id: 'c2',
          name: 'B',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [30, 0, 0], rotationDeg: [0, 0, 0] },
        },
      ],
      constraints: [
        {
          id: 'd1',
          kind: 'distance',
          distanceMm: 80,
          entityA: { componentId: 'c1', geometryRef: { entityId: 'c1:face:0', expectedKind: 'face' } },
          entityB: { componentId: 'c2', geometryRef: { entityId: 'c2:face:0', expectedKind: 'face' } },
        },
      ],
    });

    const res = solver.solve(asm);
    expect(res.converged).toBe(true);
    const p2 = res.transforms.c2?.position ?? [0, 0, 0];
    expect(Math.hypot(p2[0], p2[1], p2[2])).toBeCloseTo(80, 1);
  });

  it('detekuje rozpornou/přeurčenou sestavu a vrátí chybu nekonvergence', () => {
    const conflicting = assemblyDocumentSchema.parse({
      schemaVersion: 1,
      id: 'conflict-test',
      name: 'Conflict',
      rootComponentId: 'c1',
      components: [
        {
          id: 'c1',
          name: 'A',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        },
        {
          id: 'c2',
          name: 'B',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [20, 0, 0], rotationDeg: [0, 0, 0] },
        },
      ],
      constraints: [
        {
          id: 'coinc',
          kind: 'coincident',
          entityA: { componentId: 'c1', geometryRef: { entityId: 'c1:face:0', expectedKind: 'face' } },
          entityB: { componentId: 'c2', geometryRef: { entityId: 'c2:face:0', expectedKind: 'face' } },
        },
        {
          id: 'dist',
          kind: 'distance',
          distanceMm: 100,
          entityA: { componentId: 'c1', geometryRef: { entityId: 'c1:face:0', expectedKind: 'face' } },
          entityB: { componentId: 'c2', geometryRef: { entityId: 'c2:face:0', expectedKind: 'face' } },
        },
      ],
    });

    const res = solver.solve(conflicting);
    expect(res.converged).toBe(false);
    expect(res.error).toBeDefined();
    expect(res.conflictingConstraints.length).toBeGreaterThan(0);
  });

  it('odmítne odkaz na neexistující komponentu i cyklickou podsestavu', () => {
    const badRef = assemblyDocumentSchema.safeParse({
      schemaVersion: 1,
      id: 'bad-ref',
      name: 'Bad Ref',
      rootComponentId: 'c1',
      components: [
        {
          id: 'c1',
          name: 'A',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        },
      ],
      constraints: [
        {
          id: 'bad',
          kind: 'coincident',
          entityA: { componentId: 'c1', geometryRef: { entityId: 'c1:f:0', expectedKind: 'face' } },
          entityB: { componentId: 'missing', geometryRef: { entityId: 'm:f:0', expectedKind: 'face' } },
        },
      ],
    });
    expect(badRef.success).toBe(false);
    if (!badRef.success) {
      expect(badRef.error.issues.some((i) => i.message.includes('neexistující'))).toBe(true);
    }

    const cycle = assemblyDocumentSchema.safeParse({
      schemaVersion: 1,
      id: 'cycle-sub',
      name: 'Cycle Sub',
      rootComponentId: 'c1',
      components: [
        {
          id: 'c1',
          name: 'A',
          profileCode: 'P1',
          lengthMm: 100,
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
        },
      ],
      subAssemblies: [
        { id: 's1', name: 'S1', subAssemblyIds: ['s2'] },
        { id: 's2', name: 'S2', subAssemblyIds: ['s1'] },
      ],
    });
    expect(cycle.success).toBe(false);
  });

  it('okenní rám má po změně rozměrů přesný cutting list (45° miter rohy + T-spoj) a orientační simulaci', () => {
    const frame = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1400 });
    const cutList = deriveCuttingList(frame);
    expect(cutList).toHaveLength(5);

    const bottom = cutList.find((e) => e.componentId === 'rail-bottom');
    const left = cutList.find((e) => e.componentId === 'stile-left');
    const transom = cutList.find((e) => e.componentId === 'transom-mid');

    expect(bottom?.lengthMm).toBe(1200);
    expect(bottom?.startCutAngleDeg).toBe(45);
    expect(bottom?.endCutAngleDeg).toBe(45);
    expect(left?.lengthMm).toBe(1400);
    expect(transom?.lengthMm).toBe(1080); // 1200 - 2*60
    expect(transom?.startCutAngleDeg).toBe(90);

    const sim = prepareSimulationModel(frame);
    expect(sim.materials['EN-AW-6063-T5']?.youngModulusGpa).toBe(EN_AW_6063_T5_MATERIAL.youngModulusGpa);
    expect(sim.containsApproximateProfiles).toBe(true);
    expect(sim.resultClassification).toBe('indicative-only');
  });
});
