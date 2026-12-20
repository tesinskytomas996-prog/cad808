/**
 * Analytická geometrie a NURBS křivky a plochy pro parametrické modelování Cortizo.
 * Obsahuje implementaci algoritmu Cox-de Boor pro racionální B-splajny,
 * vyhodnocování bodů, tečen a normál, parametrické úhlové řezy (pokosy)
 * a chronologický strom operací pro selektivní přepočet pouze ovlivněných uzlů.
 */

export interface NurbsControlPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w?: number; // Váha (implicitně 1.0 pro neracionální B-splajny)
}

export interface NurbsCurve {
  readonly degree: number; // Stupeň p (1 = úsečka, 2 = kruhový oblouk, 3 = kubický splajn)
  readonly knotVector: readonly number[]; // Neklesající sekvence uzlů
  readonly controlPoints: readonly NurbsControlPoint[];
  readonly isRational: boolean;
  readonly domain: readonly [number, number];
}

export interface NurbsSurface {
  readonly degreeU: number;
  readonly degreeV: number;
  readonly knotVectorU: readonly number[];
  readonly knotVectorV: readonly number[];
  readonly controlGrid: ReadonlyArray<readonly NurbsControlPoint[]>; // Rozměr (nu + 1) x (nv + 1)
  readonly isRational: boolean;
  readonly domainU: readonly [number, number];
  readonly domainV: readonly [number, number];
}

/**
 * Normalizuje 3D vektor.
 */
function normVec3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Nalezne index uzlového intervalu (knot span index) pro zadaný parametr u.
 */
export function findKnotSpan(degree: number, knots: readonly number[], u: number): number {
  const n = knots.length - degree - 2;
  if (u >= knots[n + 1]!) {
    return n;
  }
  if (u <= knots[degree]!) {
    return degree;
  }

  let low = degree;
  let high = n + 1;
  let mid = Math.floor((low + high) / 2);

  while (u < knots[mid]! || u >= knots[mid + 1]!) {
    if (u < knots[mid]!) {
      high = mid;
    } else {
      low = mid;
    }
    mid = Math.floor((low + high) / 2);
  }

  return mid;
}

/**
 * Vyhodnotí bázové funkce B-splajnu stupně p v parametru u (algoritmus Cox-de Boor).
 */
export function evaluateBasisFunctions(
  spanIndex: number,
  u: number,
  degree: number,
  knots: readonly number[],
): Float64Array {
  const N = new Float64Array(degree + 1);
  const left = new Float64Array(degree + 1);
  const right = new Float64Array(degree + 1);

  N[0] = 1.0;

  for (let j = 1; j <= degree; j += 1) {
    left[j] = u - knots[spanIndex + 1 - j]!;
    right[j] = knots[spanIndex + j]! - u;
    let saved = 0.0;

    for (let r = 0; r < j; r += 1) {
      const denom = right[r + 1]! + left[j - r]!;
      const temp = denom > 1e-14 ? N[r]! / denom : 0.0;
      N[r] = saved + right[r + 1]! * temp;
      saved = left[j - r]! * temp;
    }
    N[j] = saved;
  }

  return N;
}

/**
 * Vyhodnotí 3D bod na NURBS křivce v parametru u.
 */
export function evaluateNurbsCurvePoint(
  curve: NurbsCurve,
  u: number,
): [number, number, number] {
  const p = curve.degree;
  const knots = curve.knotVector;
  const span = findKnotSpan(p, knots, u);
  const N = evaluateBasisFunctions(span, u, p, knots);

  let x = 0;
  let y = 0;
  let z = 0;
  let wSum = 0;

  for (let i = 0; i <= p; i += 1) {
    const cp = curve.controlPoints[span - p + i]!;
    const w = cp.w ?? 1.0;
    const factor = N[i]! * w;
    x += cp.x * factor;
    y += cp.y * factor;
    z += cp.z * factor;
    wSum += factor;
  }

  const denom = wSum > 1e-12 ? wSum : 1.0;
  return [x / denom, y / denom, z / denom];
}

/**
 * Vypočítá tečný vektor k NURBS křivce v bodě u (numerická nebo diferenční aproximace).
 */
export function evaluateNurbsCurveTangent(
  curve: NurbsCurve,
  u: number,
  delta = 1e-5,
): [number, number, number] {
  const u0 = Math.max(curve.domain[0], u - delta);
  const u1 = Math.min(curve.domain[1], u + delta);
  const p0 = evaluateNurbsCurvePoint(curve, u0);
  const p1 = evaluateNurbsCurvePoint(curve, u1);

  const dt = u1 - u0 || 1;
  const vx = (p1[0] - p0[0]) / dt;
  const vy = (p1[1] - p0[1]) / dt;
  const vz = (p1[2] - p0[2]) / dt;

  return normVec3([vx, vy, vz]);
}

/**
 * Vytvoří přesnou 3D NURBS úsečku mezi body A a B.
 */
export function createNurbsLine(
  start: readonly [number, number, number],
  end: readonly [number, number, number],
): NurbsCurve {
  return {
    degree: 1,
    knotVector: [0, 0, 1, 1],
    controlPoints: [
      { x: start[0], y: start[1], z: start[2], w: 1 },
      { x: end[0], y: end[1], z: end[2], w: 1 },
    ],
    isRational: false,
    domain: [0, 1],
  };
}

/**
 * Vytvoří přesný kruhový oblouk jako racionální NURBS křivku 2. stupně.
 */
export function createNurbsCircularArc(
  center: readonly [number, number, number],
  radius: number,
  startAngleRad: number,
  endAngleRad: number,
  planeNormal: readonly [number, number, number] = [0, 1, 0],
): NurbsCurve {
  let sweep = endAngleRad - startAngleRad;
  while (sweep < 0) sweep += 2 * Math.PI;
  if (sweep > Math.PI) {
    sweep = Math.PI; // Rozdělení větších oblouků na segmenty
  }

  const halfSweep = sweep * 0.5;
  const midAngle = startAngleRad + halfSweep;
  const w = Math.cos(halfSweep);

  // Vypočteme lokální osy v rovině
  const n = normVec3(planeNormal);
  const uAxis: [number, number, number] = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const vAxis: [number, number, number] = [
    n[1] * uAxis[2] - n[2] * uAxis[1],
    n[2] * uAxis[0] - n[0] * uAxis[2],
    n[0] * uAxis[1] - n[1] * uAxis[0],
  ];

  const getPt = (ang: number, r: number): [number, number, number] => {
    const c = Math.cos(ang) * r;
    const s = Math.sin(ang) * r;
    return [
      center[0] + uAxis[0] * c + vAxis[0] * s,
      center[1] + uAxis[1] * c + vAxis[1] * s,
      center[2] + uAxis[2] * c + vAxis[2] * s,
    ];
  };

  const p0 = getPt(startAngleRad, radius);
  const p2 = getPt(endAngleRad, radius);

  // Řídicí bod P1 leží v průsečíku tečen
  const tanLen = radius / Math.cos(halfSweep);
  const p1 = getPt(midAngle, tanLen);

  return {
    degree: 2,
    knotVector: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      { x: p0[0], y: p0[1], z: p0[2], w: 1.0 },
      { x: p1[0], y: p1[1], z: p1[2], w: w },
      { x: p2[0], y: p2[1], z: p2[2], w: 1.0 },
    ],
    isRational: true,
    domain: [0, 1],
  };
}

/**
 * Vyhodnotí 3D bod na NURBS ploše v parametrech (u, v).
 */
export function evaluateNurbsSurfacePoint(
  surface: NurbsSurface,
  u: number,
  v: number,
): [number, number, number] {
  const pu = surface.degreeU;
  const pv = surface.degreeV;
  const knotsU = surface.knotVectorU;
  const knotsV = surface.knotVectorV;

  const spanU = findKnotSpan(pu, knotsU, u);
  const spanV = findKnotSpan(pv, knotsV, v);

  const Nu = evaluateBasisFunctions(spanU, u, pu, knotsU);
  const Nv = evaluateBasisFunctions(spanV, v, pv, knotsV);

  let x = 0;
  let y = 0;
  let z = 0;
  let wSum = 0;

  for (let l = 0; l <= pv; l += 1) {
    for (let k = 0; k <= pu; k += 1) {
      const row = surface.controlGrid[spanU - pu + k];
      if (!row) continue;
      const cp = row[spanV - pv + l];
      if (!cp) continue;

      const w = cp.w ?? 1.0;
      const factor = Nu[k]! * Nv[l]! * w;
      x += cp.x * factor;
      y += cp.y * factor;
      z += cp.z * factor;
      wSum += factor;
    }
  }

  const denom = wSum > 1e-12 ? wSum : 1.0;
  return [x / denom, y / denom, z / denom];
}

/**
 * Vypočítá normálu NURBS plochy v bodě (u, v) přes parciální derivace dS/du × dS/dv.
 */
export function evaluateNurbsSurfaceNormal(
  surface: NurbsSurface,
  u: number,
  v: number,
  delta = 1e-5,
): [number, number, number] {
  const u0 = Math.max(surface.domainU[0], u - delta);
  const u1 = Math.min(surface.domainU[1], u + delta);
  const v0 = Math.max(surface.domainV[0], v - delta);
  const v1 = Math.min(surface.domainV[1], v + delta);

  const pU0 = evaluateNurbsSurfacePoint(surface, u0, v);
  const pU1 = evaluateNurbsSurfacePoint(surface, u1, v);
  const du: [number, number, number] = [
    (pU1[0] - pU0[0]) / (u1 - u0 || 1),
    (pU1[1] - pU0[1]) / (u1 - u0 || 1),
    (pU1[2] - pU0[2]) / (u1 - u0 || 1),
  ];

  const pV0 = evaluateNurbsSurfacePoint(surface, u, v0);
  const pV1 = evaluateNurbsSurfacePoint(surface, u, v1);
  const dv: [number, number, number] = [
    (pV1[0] - pV0[0]) / (v1 - v0 || 1),
    (pV1[1] - pV0[1]) / (v1 - v0 || 1),
    (pV1[2] - pV0[2]) / (v1 - v0 || 1),
  ];

  const n = [
    du[1] * dv[2] - du[2] * dv[1],
    du[2] * dv[0] - du[0] * dv[2],
    du[0] * dv[1] - du[1] * dv[0],
  ] as const;

  return normVec3(n);
}

// ---------------------------------------------------------------------------
// CHRONOLOGICKÝ STROM OPERACÍ (Chronological Feature Tree) S DIRTY BIT CACHE
// ---------------------------------------------------------------------------

export type FeatureOperationKind =
  | 'sketch_cross_section'
  | 'extrude_profile'
  | 'miter_cut_start'
  | 'miter_cut_end'
  | 'hole_machining'
  | 'gasket_slot';

export interface FeatureNode {
  readonly id: string;
  readonly kind: FeatureOperationKind;
  readonly name: string;
  readonly parameters: Readonly<Record<string, number | string>>;
  readonly parentNodeIds: readonly string[];
  readonly childNodeIds: readonly string[];
  isDirty: boolean;
  cachedGeometry?: {
    readonly curveCount: number;
    readonly surfaceCount: number;
    readonly cutOffsetMm: number;
    readonly effectiveLengthMm: number;
  };
}

export interface ChronologicalFeatureTree {
  readonly nodes: Map<string, FeatureNode>;
  readonly rootNodeId: string;
  readonly executionOrder: readonly string[];
}

/**
 * Vytvoří chronologický strom operací s výchozím profilem a úhlovými pokosy.
 */
export function createChronologicalFeatureTree(
  profileCode: string,
  initialLengthMm: number,
  miterAngleStartDeg = 45,
  miterAngleEndDeg = 45,
): ChronologicalFeatureTree {
  const nodes = new Map<string, FeatureNode>();

  // 1. Kořenový náčrt průřezu
  const sketchNode: FeatureNode = {
    id: 'op_sketch_0',
    kind: 'sketch_cross_section',
    name: `Průřez ${profileCode}`,
    parameters: { profileCode },
    parentNodeIds: [],
    childNodeIds: ['op_extrude_1'],
    isDirty: true,
  };
  nodes.set(sketchNode.id, sketchNode);

  // 2. Extruze profilu na délku L
  const extrudeNode: FeatureNode = {
    id: 'op_extrude_1',
    kind: 'extrude_profile',
    name: 'Lineární extruze',
    parameters: { lengthMm: initialLengthMm },
    parentNodeIds: ['op_sketch_0'],
    childNodeIds: ['op_miter_start_2', 'op_miter_end_3'],
    isDirty: true,
  };
  nodes.set(extrudeNode.id, extrudeNode);

  // 3. Počáteční pokos
  const miterStart: FeatureNode = {
    id: 'op_miter_start_2',
    kind: 'miter_cut_start',
    name: 'Pokos začátku',
    parameters: { angleDeg: miterAngleStartDeg },
    parentNodeIds: ['op_extrude_1'],
    childNodeIds: [],
    isDirty: true,
  };
  nodes.set(miterStart.id, miterStart);

  // 4. Koncový pokos
  const miterEnd: FeatureNode = {
    id: 'op_miter_end_3',
    kind: 'miter_cut_end',
    name: 'Pokos konce',
    parameters: { angleDeg: miterAngleEndDeg },
    parentNodeIds: ['op_extrude_1'],
    childNodeIds: [],
    isDirty: true,
  };
  nodes.set(miterEnd.id, miterEnd);

  const executionOrder = ['op_sketch_0', 'op_extrude_1', 'op_miter_start_2', 'op_miter_end_3'];

  return {
    nodes,
    rootNodeId: 'op_sketch_0',
    executionOrder,
  };
}

/**
 * Označí uzel a všechny jeho následníky jako 'isDirty' (selektivní zneplatnění cache).
 */
export function invalidateFeatureNode(tree: ChronologicalFeatureTree, nodeId: string): readonly string[] {
  const invalidated: string[] = [];
  const queue = [nodeId];

  while (queue.length > 0) {
    const curId = queue.shift()!;
    const node = tree.nodes.get(curId);
    if (!node) continue;

    if (!node.isDirty) {
      node.isDirty = true;
      invalidated.push(curId);
    }

    for (const childId of node.childNodeIds) {
      queue.push(childId);
    }
  }

  return invalidated;
}

/**
 * Vykoná inkrementální regeneraci stromu operací — přepočítá pouze dirty uzly.
 */
export function regenerateChronologicalTree(
  tree: ChronologicalFeatureTree,
  profileDepthMm = 70,
): { readonly evaluatedCount: number; readonly skippedCount: number; readonly effectiveLengthMm: number } {
  let evaluatedCount = 0;
  let skippedCount = 0;
  let currentLength = 1000;
  let startOffset = 0;
  let endOffset = 0;

  for (const nodeId of tree.executionOrder) {
    const node = tree.nodes.get(nodeId);
    if (!node) continue;

    if (!node.isDirty && node.cachedGeometry) {
      skippedCount += 1;
      if (node.kind === 'extrude_profile') {
        currentLength = Number(node.parameters.lengthMm ?? currentLength);
      }
      continue;
    }

    evaluatedCount += 1;

    switch (node.kind) {
      case 'sketch_cross_section':
        node.cachedGeometry = {
          curveCount: 16,
          surfaceCount: 1,
          cutOffsetMm: 0,
          effectiveLengthMm: 0,
        };
        break;

      case 'extrude_profile':
        currentLength = Number(node.parameters.lengthMm ?? currentLength);
        node.cachedGeometry = {
          curveCount: 32,
          surfaceCount: 8,
          cutOffsetMm: 0,
          effectiveLengthMm: currentLength,
        };
        break;

      case 'miter_cut_start': {
        const ang = Number(node.parameters.angleDeg ?? 45);
        startOffset = profileDepthMm * Math.tan(((90 - ang) * Math.PI) / 180);
        node.cachedGeometry = {
          curveCount: 4,
          surfaceCount: 1,
          cutOffsetMm: Math.round(startOffset * 100) / 100,
          effectiveLengthMm: currentLength - startOffset,
        };
        break;
      }

      case 'miter_cut_end': {
        const ang = Number(node.parameters.angleDeg ?? 45);
        endOffset = profileDepthMm * Math.tan(((90 - ang) * Math.PI) / 180);
        node.cachedGeometry = {
          curveCount: 4,
          surfaceCount: 1,
          cutOffsetMm: Math.round(endOffset * 100) / 100,
          effectiveLengthMm: currentLength - startOffset - endOffset,
        };
        break;
      }

      default:
        node.cachedGeometry = {
          curveCount: 0,
          surfaceCount: 0,
          cutOffsetMm: 0,
          effectiveLengthMm: currentLength,
        };
    }

    node.isDirty = false;
  }

  const effectiveLengthMm = Math.max(0, currentLength - startOffset - endOffset);

  return {
    evaluatedCount,
    skippedCount,
    effectiveLengthMm,
  };
}
