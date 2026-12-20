import { describe, expect, it } from 'vitest';
import { MemoizedExpressionCache } from '../../data/expressionCache';
import {
  buildAssemblyDag,
  detectDagCycles,
  findAffectedComponents,
  auditAssemblyConstraints,
} from './dependencyAudit';
import {
  createEmptyEcsWorld,
  addEntityToWorld,
  runEcsKinematicSystem,
  runEcsParametricSystem,
} from './ecs';
import { solveJacobianIk } from './jacobianIkSolver';
import {
  buildBvhTree,
  queryBvhCollisions,
  checkContinuousBvhCollision,
  type BvhItem,
} from './bvh';
import {
  parseCortizoBimMetadata,
  CORTIZO_BIM_SERIES_DEFAULTS,
} from '../../data/cortizo/bimParser';
import { createWindowFrameAssembly } from './windowFrameSample';
import type { KinematicChain } from './kinematics';

describe('extensions/assembly - ECS, BVH, Jacobian IK & BIM Metadata Pipeline', () => {
  it('1. MemoizedExpressionCache eliminates redundant computations and tracks hits', () => {
    const cache = new MemoizedExpressionCache(50);
    const scope = { W: 1200, sw: 60 };

    // První vyhodnocení -> miss
    const val1 = cache.evaluate('W - 2 * sw', scope);
    expect(val1).toBe(1080);
    expect(cache.getStats().misses).toBe(1);
    expect(cache.getStats().hits).toBe(0);

    // Druhé vyhodnocení se stejnými hodnotami -> hit bez přepočtu AST
    const val2 = cache.evaluate('W - 2 * sw', scope);
    expect(val2).toBe(1080);
    expect(cache.getStats().hits).toBe(1);

    // Selektivní invalidace změněné proměnné
    cache.invalidateVariables(['W']);
    const val3 = cache.evaluate('W - 2 * sw', { W: 1400, sw: 60 });
    expect(val3).toBe(1280);
    expect(cache.getStats().misses).toBe(2);
  });

  it('2. DAG dependency audit detects cycles and finds affected components', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const dag = buildAssemblyDag(
      asm,
      { widthMm: [], heightMm: [] },
      { 'rail-bottom': ['widthMm'], 'transom-mid': ['widthMm'], 'stile-left': ['heightMm'] },
    );

    expect(detectDagCycles(dag)).toBeNull();

    const affected = findAffectedComponents('widthMm', dag);
    expect(affected).toContain('rail-bottom');
    expect(affected).toContain('transom-mid');
    expect(affected).not.toContain('stile-left');

    // Detekce umělého cyklu
    const cyclicDag = {
      ...dag,
      nodes: {
        ...dag.nodes,
        'param:A': { id: 'param:A', kind: 'parameter' as const, label: 'A', dependsOn: ['param:B'], usedBy: [] },
        'param:B': { id: 'param:B', kind: 'parameter' as const, label: 'B', dependsOn: ['param:A'], usedBy: [] },
      },
    };
    const cycle = detectDagCycles(cyclicDag);
    expect(cycle).not.toBeNull();
    expect(cycle).toContain('param:A');

    const audit = auditAssemblyConstraints(asm, { widthMm: 1200, heightMm: 1500 });
    expect(audit.valid).toBe(true);
    expect(audit.hasCycle).toBe(false);
  });

  it('3. Entity Component System (ECS) separates data and logic without mutation', () => {
    let world = createEmptyEcsWorld();
    world = addEntityToWorld(world, 'rail_bottom', {
      transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
      profile: {
        profileCode: 'COR-60-FRAME',
        lengthMm: 1200,
        sectionWidthMm: 60,
        sectionHeightMm: 45,
        wallThicknessMm: 2.2,
        startCutAngleDeg: 45,
        endCutAngleDeg: 45,
        approximate: true,
      },
      hierarchy: { parentEntityId: null, childrenEntityIds: ['stile_left'] },
    });

    world = addEntityToWorld(world, 'stile_left', {
      transform: { position: [0, 50, 0], rotationDeg: [0, 0, 0] },
      hierarchy: { parentEntityId: 'rail_bottom', childrenEntityIds: [] },
      joint: {
        jointKind: 'prismatic',
        allowedDof: { tx: true },
        state: { tx: 15, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
      },
    });

    const updatedWorld = runEcsKinematicSystem(world, 'rail_bottom');
    const stileTrans = updatedWorld.transforms.get('stile_left');
    expect(stileTrans).toBeDefined();
    // lokální posun [0, 50, 0] + joint tx 15
    expect(stileTrans?.worldMatrix[3]).toBeCloseTo(15, 1);
    expect(stileTrans?.worldMatrix[7]).toBeCloseTo(50, 1);

    const paramWorld = runEcsParametricSystem(world, { widthMm: 1400, heightMm: 1800 });
    expect(paramWorld.profiles.get('rail_bottom')?.lengthMm).toBe(1400);
  });

  it('4. Jacobian IK solver computes real-time DOFs and moves to target position', () => {
    const chain: KinematicChain = {
      id: 'chain_ik',
      rootComponentId: 'frame',
      joints: [
        {
          id: 'turn_j',
          name: 'Hinge Turn',
          parentComponentId: 'frame',
          childComponentId: 'sash',
          jointKind: 'revolute',
          allowedDof: { rz: true, limits: { minRzDeg: 0, maxRzDeg: 90 } },
          state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
        },
      ],
      gripPointsByComponent: {
        frame: [{ id: 'f_origin', name: 'Origin', localPosition: [0, 0, 0], localRotationDeg: [0, 0, 0] }],
        sash: [{ id: 's_handle', name: 'Handle Grip', localPosition: [500, 0, 0], localRotationDeg: [0, 0, 0] }],
      },
    };

    const ikRes = solveJacobianIk(
      chain,
      {
        componentId: 'sash',
        gripPointId: 's_handle',
        targetPosition: [0, 0, 0], // Cílová pozice
      },
      15,
      0.5,
    );

    expect(ikRes.remainingDof).toBe(0);
    expect(ikRes.updatedJoints).toHaveLength(1);
  });

  it('5. Bounding Volume Hierarchy (BVH) creates tree and performs continuous collision pruning', () => {
    const items: BvhItem[] = [
      { id: 'box1', aabb: { min: [0, 0, 0], max: [100, 50, 50] } },
      { id: 'box2', aabb: { min: [200, 0, 0], max: [300, 50, 50] } },
      { id: 'box3', aabb: { min: [500, 0, 0], max: [600, 50, 50] } },
    ];

    const tree = buildBvhTree(items);
    expect(tree).not.toBeNull();
    expect(tree?.isLeaf).toBe(false);

    // Dotaz na kolizi v oblasti prvního boxu
    const hits = queryBvhCollisions(tree, { min: [10, 10, 10], max: [30, 30, 30] });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe('box1');

    // Dotaz v prázdné oblasti (oříznuto v O(log N))
    const misses = queryBvhCollisions(tree, { min: [120, 0, 0], max: [180, 50, 50] });
    expect(misses).toHaveLength(0);

    // Kontinuální kolize (swept AABB)
    const swept = checkContinuousBvhCollision(
      tree,
      'moving_sash',
      { min: [150, 0, 0], max: [180, 50, 50] },
      { min: [220, 0, 0], max: [250, 50, 50] },
    );
    expect(swept.potentialCollisions.some((c) => c.id === 'box2')).toBe(true);
  });

  it('6. Cortizo BIM metadata parser extracts thermal breaks, materials, and gaskets', () => {
    const bimNode = parseCortizoBimMetadata('COR-70-EVO-01', 'COR 70 Evolution');
    expect(bimNode.frameDepthMm).toBe(70);
    expect(bimNode.thermalBreak.stripWidthMm).toBe(34);
    expect(bimNode.thermalBreak.ufValueWPerM2K).toBe(1.2);
    expect(bimNode.material.alloy).toBe('EN-AW-6063');
    expect(bimNode.material.temper).toBe('T5');
    expect(bimNode.gaskets.acousticRatingDb).toBe(46);
    expect(bimNode.bRepAttributes.hasThermalBreakFace).toBe(true);

    expect(CORTIZO_BIM_SERIES_DEFAULTS['COR 60']?.thermalBreak.stripWidthMm).toBe(24);
  });
});
