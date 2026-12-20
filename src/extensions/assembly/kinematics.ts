import type { ComponentTransform } from './schema';

/**
 * Kinematický řetězec, transformační matice 4x4 a body úchopu (grip points)
 * pro sestavy Cortizo a navazující komponenty/kování.
 */

export type Mat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

export const MAT4_IDENTITY: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

export function mat4Translation(tx: number, ty: number, tz: number): Mat4 {
  return [
    1, 0, 0, tx,
    0, 1, 0, ty,
    0, 0, 1, tz,
    0, 0, 0, 1,
  ];
}

export function mat4RotationX(deg: number): Mat4 {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    1, 0, 0, 0,
    0, c, -s, 0,
    0, s, c, 0,
    0, 0, 0, 1,
  ];
}

export function mat4RotationY(deg: number): Mat4 {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    c, 0, s, 0,
    0, 1, 0, 0,
    -s, 0, c, 0,
    0, 0, 0, 1,
  ];
}

export function mat4RotationZ(deg: number): Mat4 {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    c, -s, 0, 0,
    s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

export function mat4RotationEuler(rxDeg: number, ryDeg: number, rzDeg: number): Mat4 {
  // Pořadí rotací XYZ: R = Rz * Ry * Rx
  const rx = mat4RotationX(rxDeg);
  const ry = mat4RotationY(ryDeg);
  const rz = mat4RotationZ(rzDeg);
  return multiplyMat4(rz, multiplyMat4(ry, rx));
}

export function multiplyMat4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) {
        sum += (a[row * 4 + k] ?? 0) * (b[k * 4 + col] ?? 0);
      }
      out[row * 4 + col] = sum;
    }
  }
  return [
    out[0] ?? 1, out[1] ?? 0, out[2] ?? 0, out[3] ?? 0,
    out[4] ?? 0, out[5] ?? 1, out[6] ?? 0, out[7] ?? 0,
    out[8] ?? 0, out[9] ?? 0, out[10] ?? 1, out[11] ?? 0,
    out[12] ?? 0, out[13] ?? 0, out[14] ?? 0, out[15] ?? 1,
  ];
}

export function invertMat4(m: Mat4): Mat4 {
  const a00 = m[0] ?? 1; const a01 = m[1] ?? 0; const a02 = m[2] ?? 0; const a03 = m[3] ?? 0;
  const a10 = m[4] ?? 0; const a11 = m[5] ?? 1; const a12 = m[6] ?? 0; const a13 = m[7] ?? 0;
  const a20 = m[8] ?? 0; const a21 = m[9] ?? 0; const a22 = m[10] ?? 1; const a23 = m[11] ?? 0;
  const a30 = m[12] ?? 0; const a31 = m[13] ?? 0; const a32 = m[14] ?? 0; const a33 = m[15] ?? 1;

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) {
    return MAT4_IDENTITY;
  }
  const invDet = 1 / det;

  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * invDet,
    (-a01 * b11 + a02 * b10 - a03 * b09) * invDet,
    (a31 * b05 - a32 * b04 + a33 * b03) * invDet,
    (-a21 * b05 + a22 * b04 - a23 * b03) * invDet,
    (-a10 * b11 + a12 * b08 - a13 * b07) * invDet,
    (a00 * b11 - a02 * b08 + a03 * b07) * invDet,
    (-a30 * b05 + a32 * b02 - a33 * b01) * invDet,
    (a20 * b05 - a22 * b02 + a23 * b01) * invDet,
    (a10 * b10 - a11 * b08 + a13 * b06) * invDet,
    (-a00 * b10 + a01 * b08 - a03 * b06) * invDet,
    (a30 * b04 - a31 * b02 + a33 * b00) * invDet,
    (-a20 * b04 + a21 * b02 - a23 * b00) * invDet,
    (-a10 * b09 + a11 * b07 - a12 * b06) * invDet,
    (a00 * b09 - a01 * b07 + a02 * b06) * invDet,
    (-a30 * b03 + a31 * b01 - a32 * b00) * invDet,
    (a20 * b03 - a21 * b01 + a22 * b00) * invDet,
  ];
}

export function transformPoint3(m: Mat4, pt: readonly [number, number, number]): readonly [number, number, number] {
  const x = pt[0];
  const y = pt[1];
  const z = pt[2];
  const w = (m[12] ?? 0) * x + (m[13] ?? 0) * y + (m[14] ?? 0) * z + (m[15] ?? 1);
  const invW = Math.abs(w) > 1e-12 ? 1 / w : 1;
  const outX = ((m[0] ?? 0) * x + (m[1] ?? 0) * y + (m[2] ?? 0) * z + (m[3] ?? 0)) * invW;
  const outY = ((m[4] ?? 0) * x + (m[5] ?? 0) * y + (m[6] ?? 0) * z + (m[7] ?? 0)) * invW;
  const outZ = ((m[8] ?? 0) * x + (m[9] ?? 0) * y + (m[10] ?? 0) * z + (m[11] ?? 0)) * invW;
  return [outX, outY, outZ];
}

export function mat4ToTransform(m: Mat4): ComponentTransform {
  const pos: [number, number, number] = [m[3] ?? 0, m[7] ?? 0, m[11] ?? 0];

  // Extrakce Eulerových úhlů (XYZ)
  const r20 = m[8] ?? 0;
  const r21 = m[9] ?? 0;
  const r22 = m[10] ?? 1;
  const r10 = m[4] ?? 0;
  const r00 = m[0] ?? 1;

  let rx = 0;
  let ry = 0;
  let rz = 0;

  if (Math.abs(r20) < 0.999999) {
    ry = -Math.asin(Math.max(-1, Math.min(1, r20)));
    rx = Math.atan2(r21, r22);
    rz = Math.atan2(r10, r00);
  } else {
    // Gimbal lock
    ry = r20 > 0 ? -Math.PI / 2 : Math.PI / 2;
    rx = Math.atan2(-(m[6] ?? 0), m[5] ?? 1);
    rz = 0;
  }

  const toDeg = (rad: number) => Math.round(((rad * 180) / Math.PI) * 1000) / 1000;
  return {
    position: [Math.round(pos[0] * 1000) / 1000, Math.round(pos[1] * 1000) / 1000, Math.round(pos[2] * 1000) / 1000],
    rotationDeg: [toDeg(rx), toDeg(ry), toDeg(rz)],
  };
}

export function transformToMat4(t: ComponentTransform): Mat4 {
  const rot = mat4RotationEuler(t.rotationDeg[0], t.rotationDeg[1], t.rotationDeg[2]);
  const trans = mat4Translation(t.position[0], t.position[1], t.position[2]);
  return multiplyMat4(trans, rot);
}

/**
 * Bod úchopu / kotvení (Grip point) na profilu nebo kování s lokálními souřadnicemi.
 */
export interface GripPoint {
  readonly id: string;
  readonly name: string;
  readonly localPosition: readonly [number, number, number];
  readonly localRotationDeg: readonly [number, number, number];
  readonly purpose?: 'hinge' | 'handle' | 'lock' | 'roller' | 'corner' | 'general';
}

export interface DofLimits {
  readonly minTxMm?: number;
  readonly maxTxMm?: number;
  readonly minTyMm?: number;
  readonly maxTyMm?: number;
  readonly minTzMm?: number;
  readonly maxTzMm?: number;
  readonly minRxDeg?: number;
  readonly maxRxDeg?: number;
  readonly minRyDeg?: number;
  readonly maxRyDeg?: number;
  readonly minRzDeg?: number;
  readonly maxRzDeg?: number;
}

export interface AllowedDof {
  readonly tx?: boolean;
  readonly ty?: boolean;
  readonly tz?: boolean;
  readonly rx?: boolean;
  readonly ry?: boolean;
  readonly rz?: boolean;
  readonly limits?: DofLimits;
}

export interface JointState {
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  readonly rxDeg: number;
  readonly ryDeg: number;
  readonly rzDeg: number;
}

export const ZERO_JOINT_STATE: JointState = {
  tx: 0,
  ty: 0,
  tz: 0,
  rxDeg: 0,
  ryDeg: 0,
  rzDeg: 0,
};

export type JointKind =
  | 'revolute'
  | 'prismatic'
  | 'cylindrical'
  | 'planar'
  | 'rigid'
  | 'spherical'
  | 'custom';

export interface HierarchicalJoint {
  readonly id: string;
  readonly name: string;
  readonly parentComponentId: string | null;
  readonly childComponentId: string;
  readonly parentGripId?: string;
  readonly childGripId?: string;
  readonly jointKind: JointKind;
  readonly allowedDof: AllowedDof;
  readonly state: JointState;
  readonly parameterMapping?: Readonly<Record<string, 'tx' | 'ty' | 'tz' | 'rx' | 'ry' | 'rz'>>;
}

export interface KinematicChain {
  readonly id: string;
  readonly rootComponentId: string;
  readonly joints: readonly HierarchicalJoint[];
  readonly gripPointsByComponent: Readonly<Record<string, readonly GripPoint[]>>;
}

/**
 * Omezí hodnoty stavu kloubu podle povolených stupňů volnosti a geometrických limitů.
 */
export function clampJointState(state: JointState, allowed: AllowedDof): JointState {
  const lim = allowed.limits ?? {};
  const clamp = (val: number, isAllowed: boolean | undefined, min?: number, max?: number): number => {
    if (!isAllowed) return 0;
    let res = val;
    if (min !== undefined && res < min) res = min;
    if (max !== undefined && res > max) res = max;
    return res;
  };

  return {
    tx: clamp(state.tx, allowed.tx, lim.minTxMm, lim.maxTxMm),
    ty: clamp(state.ty, allowed.ty, lim.minTyMm, lim.maxTyMm),
    tz: clamp(state.tz, allowed.tz, lim.minTzMm, lim.maxTzMm),
    rxDeg: clamp(state.rxDeg, allowed.rx, lim.minRxDeg, lim.maxRxDeg),
    ryDeg: clamp(state.ryDeg, allowed.ry, lim.minRyDeg, lim.maxRyDeg),
    rzDeg: clamp(state.rzDeg, allowed.rz, lim.minRzDeg, lim.maxRzDeg),
  };
}

export function jointKindToAllowedDof(kind: JointKind, limits?: DofLimits): AllowedDof {
  switch (kind) {
    case 'rigid':
      return { limits };
    case 'revolute':
      return { rz: true, limits };
    case 'prismatic':
      return { tx: true, limits };
    case 'cylindrical':
      return { tx: true, rx: true, limits };
    case 'planar':
      return { tx: true, ty: true, rz: true, limits };
    case 'spherical':
      return { rx: true, ry: true, rz: true, limits };
    case 'custom':
      return { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true, limits };
  }
}

export interface KinematicSolveResult {
  readonly globalMatrices: Readonly<Record<string, Mat4>>;
  readonly transforms: Readonly<Record<string, ComponentTransform>>;
  readonly globalGripPoints: Readonly<Record<string, readonly { readonly id: string; readonly worldPos: readonly [number, number, number] }[]>>;
}

/**
 * Vyřeší dopřednou kinematiku (Forward Kinematics) přes strom vazeb od kořenové komponenty.
 */
export function solveKinematicChain(
  chain: KinematicChain,
  baseTransforms: Readonly<Record<string, ComponentTransform>> = {},
): KinematicSolveResult {
  const globalMatrices: Record<string, Mat4> = {};
  const transforms: Record<string, ComponentTransform> = {};
  const globalGripPoints: Record<string, { id: string; worldPos: readonly [number, number, number] }[]> = {};

  const rootBase = baseTransforms[chain.rootComponentId] ?? {
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
  };
  globalMatrices[chain.rootComponentId] = transformToMat4(rootBase);
  transforms[chain.rootComponentId] = rootBase;

  // Mapa potomků podle rodiče
  const jointsByParent = new Map<string | null, HierarchicalJoint[]>();
  for (const j of chain.joints) {
    const list = jointsByParent.get(j.parentComponentId) ?? [];
    list.push(j);
    jointsByParent.set(j.parentComponentId, list);
  }

  // Rekurzivní průchod stromem od kořene
  const traverse = (parentId: string, parentMat: Mat4) => {
    const children = jointsByParent.get(parentId) ?? [];
    for (const joint of children) {
      const childId = joint.childComponentId;

      // Nalezení úchopu na rodiči
      const parentGrips = chain.gripPointsByComponent[parentId] ?? [];
      const parentGrip = joint.parentGripId ? parentGrips.find((g) => g.id === joint.parentGripId) : undefined;
      const tParentGrip = parentGrip
        ? transformToMat4({
            position: [parentGrip.localPosition[0], parentGrip.localPosition[1], parentGrip.localPosition[2]],
            rotationDeg: [parentGrip.localRotationDeg[0], parentGrip.localRotationDeg[1], parentGrip.localRotationDeg[2]],
          })
        : MAT4_IDENTITY;

      // Nalezení úchopu na dítěti
      const childGrips = chain.gripPointsByComponent[childId] ?? [];
      const childGrip = joint.childGripId ? childGrips.find((g) => g.id === joint.childGripId) : undefined;
      const tChildGripInv = childGrip
        ? invertMat4(
            transformToMat4({
              position: [childGrip.localPosition[0], childGrip.localPosition[1], childGrip.localPosition[2]],
              rotationDeg: [childGrip.localRotationDeg[0], childGrip.localRotationDeg[1], childGrip.localRotationDeg[2]],
            }),
          )
        : MAT4_IDENTITY;

      // Transformace samotného kloubu z aktuálního stavu (s uplatněním limitů)
      const clampedState = clampJointState(joint.state, joint.allowedDof);
      const jointTrans = mat4Translation(clampedState.tx, clampedState.ty, clampedState.tz);
      const jointRot = mat4RotationEuler(clampedState.rxDeg, clampedState.ryDeg, clampedState.rzDeg);
      const tJoint = multiplyMat4(jointTrans, jointRot);

      // T_child = T_parent * T_parentGrip * T_joint * (T_childGrip)^-1
      const childMat = multiplyMat4(
        parentMat,
        multiplyMat4(tParentGrip, multiplyMat4(tJoint, tChildGripInv)),
      );

      globalMatrices[childId] = childMat;
      transforms[childId] = mat4ToTransform(childMat);

      traverse(childId, childMat);
    }
  };

  traverse(chain.rootComponentId, globalMatrices[chain.rootComponentId] ?? MAT4_IDENTITY);

  // Spočítáme globální souřadnice všech bodů úchopu
  for (const [compId, grips] of Object.entries(chain.gripPointsByComponent)) {
    const compMat = globalMatrices[compId] ?? MAT4_IDENTITY;
    globalGripPoints[compId] = grips.map((g) => ({
      id: g.id,
      worldPos: transformPoint3(compMat, g.localPosition),
    }));
  }

  return {
    globalMatrices,
    transforms,
    globalGripPoints,
  };
}
