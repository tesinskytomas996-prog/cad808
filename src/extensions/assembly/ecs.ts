import {
  MAT4_IDENTITY,
  mat4RotationEuler,
  mat4Translation,
  multiplyMat4,
  transformToMat4,
  type AllowedDof,
  type JointKind,
  type JointState,
  type Mat4,
} from './kinematics';

/**
 * Entity-Component-System (ECS) model pro striktní separaci geometrických dat a logiky.
 * Entity drží pouze identifikátory a ukazatele, komponenty nesou čistá data
 * a systémy provádějí výpočty bez mutace vnitřního stavu (funkcionální styl).
 */

export type EntityId = string;

export interface TransformComponent {
  readonly position: readonly [number, number, number];
  readonly rotationDeg: readonly [number, number, number];
  readonly localMatrix: Mat4;
  readonly worldMatrix: Mat4;
}

export interface ProfileGeometryComponent {
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly sectionWidthMm: number;
  readonly sectionHeightMm: number;
  readonly wallThicknessMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly approximate: boolean;
}

export interface HardwareBindingComponent {
  readonly hardwareItemId: string;
  readonly parentEntityId: EntityId;
  readonly gripPointId: string;
  readonly weightLimitKg?: number | null;
  readonly machiningOpsCount: number;
}

export interface HierarchyComponent {
  readonly parentEntityId: EntityId | null;
  readonly childrenEntityIds: readonly EntityId[];
}

export interface KinematicJointComponent {
  readonly jointKind: JointKind;
  readonly allowedDof: AllowedDof;
  readonly state: JointState;
}

export interface EcsWorld {
  readonly entities: ReadonlySet<EntityId>;
  readonly transforms: ReadonlyMap<EntityId, TransformComponent>;
  readonly profiles: ReadonlyMap<EntityId, ProfileGeometryComponent>;
  readonly hardware: ReadonlyMap<EntityId, HardwareBindingComponent>;
  readonly hierarchies: ReadonlyMap<EntityId, HierarchyComponent>;
  readonly joints: ReadonlyMap<EntityId, KinematicJointComponent>;
}

export function createEmptyEcsWorld(): EcsWorld {
  return {
    entities: new Set(),
    transforms: new Map(),
    profiles: new Map(),
    hardware: new Map(),
    hierarchies: new Map(),
    joints: new Map(),
  };
}

/**
 * Čisté přidání entity do světa ECS.
 */
export function addEntityToWorld(
  world: EcsWorld,
  id: EntityId,
  data: {
    readonly transform?: Omit<TransformComponent, 'localMatrix' | 'worldMatrix'>;
    readonly profile?: ProfileGeometryComponent;
    readonly hardware?: HardwareBindingComponent;
    readonly hierarchy?: HierarchyComponent;
    readonly joint?: KinematicJointComponent;
  },
): EcsWorld {
  const nextEntities = new Set(world.entities);
  nextEntities.add(id);

  const nextTransforms = new Map(world.transforms);
  const pos = data.transform?.position ?? [0, 0, 0];
  const rot = data.transform?.rotationDeg ?? [0, 0, 0];
  const tMat = transformToMat4({
    position: [pos[0], pos[1], pos[2]],
    rotationDeg: [rot[0], rot[1], rot[2]],
  });
  nextTransforms.set(id, {
    position: pos,
    rotationDeg: rot,
    localMatrix: tMat,
    worldMatrix: tMat,
  });

  const nextProfiles = new Map(world.profiles);
  if (data.profile) nextProfiles.set(id, data.profile);

  const nextHardware = new Map(world.hardware);
  if (data.hardware) nextHardware.set(id, data.hardware);

  const nextHierarchies = new Map(world.hierarchies);
  if (data.hierarchy) nextHierarchies.set(id, data.hierarchy);

  const nextJoints = new Map(world.joints);
  if (data.joint) nextJoints.set(id, data.joint);

  return {
    entities: nextEntities,
    transforms: nextTransforms,
    profiles: nextProfiles,
    hardware: nextHardware,
    hierarchies: nextHierarchies,
    joints: nextJoints,
  };
}

/**
 * Čistý systém pro výpočet hierarchických světových transformací v ECS.
 */
export function runEcsKinematicSystem(world: EcsWorld, rootEntityId: EntityId): EcsWorld {
  const updatedTransforms = new Map(world.transforms);

  const traverse = (currentId: EntityId, parentWorldMat: Mat4) => {
    const transform = updatedTransforms.get(currentId);
    if (!transform) return;

    const joint = world.joints.get(currentId);
    let jointOffsetMat = MAT4_IDENTITY;
    if (joint) {
      const jTrans = mat4Translation(joint.state.tx, joint.state.ty, joint.state.tz);
      const jRot = mat4RotationEuler(joint.state.rxDeg, joint.state.ryDeg, joint.state.rzDeg);
      jointOffsetMat = multiplyMat4(jTrans, jRot);
    }

    const localCombined = multiplyMat4(transform.localMatrix, jointOffsetMat);
    const worldMat = multiplyMat4(parentWorldMat, localCombined);

    updatedTransforms.set(currentId, {
      ...transform,
      worldMatrix: worldMat,
    });

    const hier = world.hierarchies.get(currentId);
    if (hier) {
      for (const childId of hier.childrenEntityIds) {
        traverse(childId, worldMat);
      }
    }
  };

  const rootTransform = updatedTransforms.get(rootEntityId);
  const rootLocalMat = rootTransform?.localMatrix ?? MAT4_IDENTITY;
  traverse(rootEntityId, rootLocalMat);

  return {
    ...world,
    transforms: updatedTransforms,
  };
}

/**
 * Čistý parametrický systém pro aktualizaci profilů v ECS podle rozměrů okna.
 */
export function runEcsParametricSystem(
  world: EcsWorld,
  params: { readonly widthMm: number; readonly heightMm: number },
): EcsWorld {
  const updatedProfiles = new Map(world.profiles);

  for (const [id, prof] of world.profiles.entries()) {
    let newLen = prof.lengthMm;
    if (id.includes('rail') || id.includes('bottom') || id.includes('top')) {
      newLen = params.widthMm;
    } else if (id.includes('stile') || id.includes('left') || id.includes('right')) {
      newLen = params.heightMm;
    } else if (id.includes('transom')) {
      newLen = Math.max(50, params.widthMm - 2 * prof.sectionWidthMm);
    }

    updatedProfiles.set(id, {
      ...prof,
      lengthMm: newLen,
    });
  }

  return {
    ...world,
    profiles: updatedProfiles,
  };
}
