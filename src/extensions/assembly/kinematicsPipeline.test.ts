import { describe, expect, it } from 'vitest';
import {
  mat4Translation,
  mat4RotationZ,
  multiplyMat4,
  invertMat4,
  transformPoint3,
  solveKinematicChain,
  clampJointState,
  type KinematicChain,
  type HierarchicalJoint,
  type GripPoint,
} from './kinematics';
import {
  buildOrientedBox,
  checkObbIntersection,
  checkAllCollisions,
  solveDynamicCollision,
  resetCompatibilityCheck,
} from './collision';
import {
  propagateParametersToAssembly,
  propagateAssemblyMotionToParameters,
  solveInverseKinematicsForJoint,
  validateKinematicChainTolerances,
  transactionalAssemblyUpdate,
} from './parametricSync';
import {
  generateAssemblyBom,
  serializeAssemblyState,
  deserializeAssemblyState,
  type AttachedHardwareEntry,
} from './bomSerializer';
import {
  instantiateHardwareGeometry,
  predictTrajectoryCollisions,
  monitorAssemblyHealth,
} from './hardwareGeometry';
import {
  AssemblySceneGraph,
  AssemblyAsyncJobQueue,
} from './sceneGraphManager';
import {
  DefineHierarchicalJointCommand,
  ManipulateKinematicJointCommand,
  type AssemblyKinematicsState,
} from './commands';
import { createWindowFrameAssembly } from './windowFrameSample';
import type { HardwareItem } from '../../data/hardware/generatedSchemas';
import { checkHardwareCompatibility } from '../../data/hardware/hardwareCatalog';

describe('extensions/assembly - Kinematics, Collision & Hardware Integration Pipeline', () => {
  const sampleHardware: HardwareItem = {
    schemaVersion: 1,
    id: 'hw_tilt_turn_std',
    name_cs: 'Standardní okenní kování výklopně-otvíravé',
    name_en: 'Standard tilt-turn window gear',
    kind: 'tilt_turn_gear',
    compatibleFamilies: ['window_turn_tilt', 'balcony_door'],
    weightLimit_kg: 130,
    dimensions_mm: {
      width: 18,
      depth: 38,
      length: 1200,
    },
    machiningOps: [
      {
        operation: 'drill_handle_hole',
        diameter_mm: 12,
        depth_mm: 45,
        position_from_bottom_mm: 1050,
      },
    ],
    source: {
      document: 'Cortizo Catalog',
      pages: [14],
      hash: null,
    },
  };

  it('1. Transformation matrices: multiplication, inversion, and point transform', () => {
    const t = mat4Translation(100, 200, 300);
    const r = mat4RotationZ(90);
    const m = multiplyMat4(t, r);

    const pt = transformPoint3(m, [10, 0, 0]);
    // rotace [10, 0, 0] o 90 deg kolem Z dá [0, 10, 0], plus posun [100, 200, 300] => [100, 210, 300]
    expect(pt[0]).toBeCloseTo(100, 2);
    expect(pt[1]).toBeCloseTo(210, 2);
    expect(pt[2]).toBeCloseTo(300, 2);

    const inv = invertMat4(m);
    const back = transformPoint3(inv, pt);
    expect(back[0]).toBeCloseTo(10, 2);
    expect(back[1]).toBeCloseTo(0, 2);
    expect(back[2]).toBeCloseTo(0, 2);
  });

  it('2. Kinematic chain: forward kinematics, allowed DOFs clamping and geometric limits', () => {
    const rootGrip: GripPoint = {
      id: 'grip_frame_hinge',
      name: 'Panty rámu',
      localPosition: [600, 50, 0],
      localRotationDeg: [0, 0, 0],
      purpose: 'hinge',
    };
    const sashGrip: GripPoint = {
      id: 'grip_sash_hinge',
      name: 'Panty křídla',
      localPosition: [0, 0, 0],
      localRotationDeg: [0, 0, 0],
      purpose: 'hinge',
    };

    const joint: HierarchicalJoint = {
      id: 'joint_sash_turn',
      name: 'Otočný čep křídla',
      parentComponentId: 'rail-bottom',
      childComponentId: 'sash_frame',
      parentGripId: 'grip_frame_hinge',
      childGripId: 'grip_sash_hinge',
      jointKind: 'revolute',
      allowedDof: {
        rz: true,
        limits: { minRzDeg: 0, maxRzDeg: 90 },
      },
      state: { tx: 50, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 120 }, // Tx nepovoleno, Rz překračuje 90°
    };

    // Ověření clampování limitů
    const clamped = clampJointState(joint.state, joint.allowedDof);
    expect(clamped.tx).toBe(0); // Nepovolený posun vynulován
    expect(clamped.rzDeg).toBe(90); // Omezeno na maxRzDeg 90°

    const chain: KinematicChain = {
      id: 'window_kinematics',
      rootComponentId: 'rail-bottom',
      joints: [{ ...joint, state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 45 } }],
      gripPointsByComponent: {
        'rail-bottom': [rootGrip],
        sash_frame: [sashGrip],
      },
    };

    const solved = solveKinematicChain(chain);
    expect(solved.transforms.sash_frame).toBeDefined();
    expect(solved.transforms.sash_frame?.position[0]).toBeCloseTo(600, 1);
    expect(solved.transforms.sash_frame?.rotationDeg[2]).toBeCloseTo(45, 1);
    expect(solved.globalGripPoints['rail-bottom']?.[0]?.worldPos[0]).toBeCloseTo(600, 1);
  });

  it('3. Collision detection and dynamic collision response (contact stopping)', () => {
    const boxA = buildOrientedBox('profile_frame', 'profile', { position: [0, 0, 0], rotationDeg: [0, 0, 0] }, { width: 60, height: 40, length: 1200 });
    const boxB_colliding = buildOrientedBox('sash_part', 'profile', { position: [20, 0, 0], rotationDeg: [0, 0, 0] }, { width: 60, height: 40, length: 1200 });

    const sat = checkObbIntersection(boxA, boxB_colliding);
    expect(sat.intersecting).toBe(true);
    expect(sat.depth).toBeGreaterThan(0);

    // Dynamická odezva: zastavení pohybu na hranici kontaktu
    const startState = { tx: 100, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 };
    const targetCollidingState = { tx: 20, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 };

    const dynamicRes = solveDynamicCollision(
      [boxA],
      (state) => [buildOrientedBox('sash_part', 'profile', { position: [state.tx, 0, 0], rotationDeg: [0, 0, 0] }, { width: 60, height: 40, length: 1200 })],
      startState,
      targetCollidingState,
    );

    expect(dynamicRes.stoppedByCollision).toBe(true);
    expect(dynamicRes.resolvedState.tx).toBeGreaterThan(20);
    expect(dynamicRes.contactImpulseMm).toBeGreaterThan(0);
  });

  it('4. Collision prediction layer filters unsafe trajectory states', () => {
    const chain: KinematicChain = {
      id: 'chain_test',
      rootComponentId: 'frame',
      joints: [
        {
          id: 'slide_joint',
          name: 'Posuv',
          parentComponentId: 'frame',
          childComponentId: 'panel',
          jointKind: 'prismatic',
          allowedDof: { tx: true },
          state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
        },
      ],
      gripPointsByComponent: {},
    };

    const obstacle = buildOrientedBox('column', 'profile', { position: [50, 0, 0], rotationDeg: [0, 0, 0] }, { width: 20, height: 100, length: 100 });
    const trajectory = [
      { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
      { tx: 20, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
      { tx: 50, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 }, // Kolizní stav
      { tx: 80, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
    ];

    const pred = predictTrajectoryCollisions(
      chain,
      'slide_joint',
      trajectory,
      [obstacle],
      (simChain) => {
        const tx = simChain.joints[0]?.state.tx ?? 0;
        return [buildOrientedBox('panel', 'profile', { position: [tx, 0, 0], rotationDeg: [0, 0, 0] }, { width: 30, height: 100, length: 100 })];
      },
    );

    expect(pred.safe).toBe(false);
    expect(pred.firstCollisionIndex).toBe(2);
    expect(pred.safeTrajectory).toHaveLength(2);

    // Test dynamického načtení geometrie hardwaru a monitorování stavu
    const hwInstance = instantiateHardwareGeometry(
      sampleHardware,
      'stile-left',
      'grip_h1',
      { position: [0, 100, 0], rotationDeg: [0, 0, 0] },
      [0, 1050, 0],
    );
    expect(hwInstance.worldTransform.position[1]).toBeCloseTo(1150, 1);
    expect(hwInstance.obb.entityType).toBe('hardware');

    const allBoxes = [obstacle, hwInstance.obb];
    const collisions = checkAllCollisions(allBoxes);
    expect(collisions.hasCollision).toBe(false);

    const health = monitorAssemblyHealth(chain, allBoxes);
    expect(health.status).toBe('healthy');
  });

  it('5. Bidirectional parameter sync and inverse kinematics (IK)', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const chain: KinematicChain = {
      id: 'asm_chain',
      rootComponentId: 'rail-bottom',
      joints: [
        {
          id: 'turn_joint',
          name: 'Otočné křídlo',
          parentComponentId: 'rail-bottom',
          childComponentId: 'stile-left',
          jointKind: 'revolute',
          allowedDof: { rz: true },
          state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
          parameterMapping: { sash_open_angle: 'rz' },
        },
      ],
      gripPointsByComponent: {},
    };

    // Forward sync: změna parametrů W a úhlu
    const fwd = propagateParametersToAssembly(asm, chain, {
      widthMm: 1400,
      heightMm: 1600,
      sash_open_angle: 35,
    });
    expect(fwd.updatedAssembly.components.find((c) => c.id === 'rail-bottom')?.lengthMm).toBe(1400);
    expect(fwd.updatedChain.joints[0]?.state.rzDeg).toBe(35);

    // Inverse sync: manipulace kloubu změní parametr
    const inv = propagateAssemblyMotionToParameters(chain, 'turn_joint', { rzDeg: 60 }, { sash_open_angle: 35 });
    expect(inv.updatedParameters.sash_open_angle).toBe(60);

    // Inverse Kinematics (IK)
    const ikState = solveInverseKinematicsForJoint(
      chain.joints[0]!,
      [10, 10, 0],
      [0, 0, 0],
    );
    expect(ikState.rzDeg).toBeCloseTo(45, 1);
  });

  it('6. Transactional rollback and tolerance validation', () => {
    const chain: KinematicChain = {
      id: 'chain_tol',
      rootComponentId: 'root',
      joints: [
        {
          id: 'j1',
          name: 'J1',
          parentComponentId: 'root',
          childComponentId: 'c1',
          jointKind: 'prismatic',
          allowedDof: { tx: true },
          state: { tx: 10, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
        },
      ],
      gripPointsByComponent: {},
    };

    const tol = validateKinematicChainTolerances(chain);
    expect(tol.valid).toBe(true);

    // Transactional rollback on invalid update
    const initVal = 100;
    const txRes = transactionalAssemblyUpdate(
      initVal,
      (val) => val + 50,
      (candidate) => ({ ok: candidate <= 120, reason: 'Překročen maximální rozměr' }),
    );
    expect(txRes.success).toBe(false);
    expect(txRes.rolledBack).toBe(true);
    expect(txRes.data).toBe(100);
  });

  it('7. State serialization and Bill of Materials (BOM / Kusovník)', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const chain: KinematicChain = {
      id: 'chain_bom',
      rootComponentId: 'rail-bottom',
      joints: [],
      gripPointsByComponent: {},
    };

    const attachedHardware: AttachedHardwareEntry[] = [
      {
        hardwareItem: sampleHardware,
        componentId: 'stile-right',
        gripPointId: 'grip_handle',
        quantity: 1,
        status: 'ok',
      },
    ];

    const bom = generateAssemblyBom(asm, attachedHardware);
    expect(bom.profiles).toHaveLength(5);
    expect(bom.hardware).toHaveLength(1);
    expect(bom.totals.hardwarePiecesCount).toBe(1);
    expect(bom.totals.totalMachiningOpsCount).toBe(1);

    const serialized = serializeAssemblyState(asm, chain, { W: 1200, H: 1500 }, attachedHardware);
    expect(typeof serialized).toBe('string');

    const deserialized = deserializeAssemblyState(serialized);
    expect(deserialized.ok).toBe(true);
    expect(deserialized.state?.assemblyId).toBe(asm.id);
  });

  it('8. Scene Graph Manager and Async Job Queue', async () => {
    const sg = new AssemblySceneGraph();
    sg.setRoot('frame', 'Rám');
    sg.addNode('sash', 'Křídlo', 'frame', mat4Translation(100, 0, 0));

    const updatedFirst = sg.updateMatrices();
    expect(updatedFirst).toBe(2);

    // Opakovaný update bez změny nepřekresluje (dirty=false) -> vysoké FPS
    const updatedNoChange = sg.updateMatrices();
    expect(updatedNoChange).toBe(0);

    sg.setLocalMatrix('sash', mat4Translation(150, 0, 0));
    const updatedChanged = sg.updateMatrices();
    expect(updatedChanged).toBe(1);

    // Asynchronní fronta úloh
    const queue = new AssemblyAsyncJobQueue();
    let jobExecuted = false;
    queue.enqueue({
      id: 'heavy_compute',
      description: 'Výpočet řezného plánu',
      execute: () => {
        jobExecuted = true;
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(jobExecuted).toBe(true);
  });

  it('9. Commands for hierarchical joint definition, manipulation and compatibility reset', () => {
    const joint: HierarchicalJoint = {
      id: 'hinge_j',
      name: 'Panty',
      parentComponentId: 'rail-bottom',
      childComponentId: 'stile-left',
      jointKind: 'revolute',
      allowedDof: { rz: true },
      state: { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
    };

    const initState: AssemblyKinematicsState = {
      chain: {
        id: 'test_chain',
        rootComponentId: 'rail-bottom',
        joints: [],
        gripPointsByComponent: {},
      },
      parameters: { sash_open_angle: 0 },
      attachedHardware: [],
    };

    const cmdDefine = new DefineHierarchicalJointCommand(joint);
    const stateWithJoint = cmdDefine.execute(initState);
    expect(stateWithJoint.chain.joints).toHaveLength(1);

    const cmdManipulate = new ManipulateKinematicJointCommand(
      'hinge_j',
      { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 0 },
      { tx: 0, ty: 0, tz: 0, rxDeg: 0, ryDeg: 0, rzDeg: 45 },
    );
    const manipulatedState = cmdManipulate.execute(stateWithJoint);
    expect(manipulatedState.chain.joints[0]?.state.rzDeg).toBe(45);
    expect(manipulatedState.parameters.sash_open_angle).toBe(45);

    const undoneState = cmdManipulate.undo(manipulatedState);
    expect(undoneState.chain.joints[0]?.state.rzDeg).toBe(0);

    // Vynulování kontroly kompatibility
    const resetRes = resetCompatibilityCheck();
    expect(resetRes.bypassed).toBe(true);

    const compBypassed = checkHardwareCompatibility(sampleHardware, 'unsupported_family', 500, {
      bypassCompatibilityCheck: true,
    });
    expect(compBypassed.compatible).toBe(true);
    expect(compBypassed.reasons).toHaveLength(0);
  });
});
