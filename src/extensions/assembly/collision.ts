import type { ComponentTransform } from './schema';
import {
  mat4RotationEuler,
  type JointState,
} from './kinematics';

/**
 * Detekce kolizí s dynamickou odezvou pro hardware a profily Cortizo.
 * Podporuje orientované obalové tělesa (OBB), separaci kontaktních normál,
 * dynamické zastavení pohybu na hranici kontaktu a reset kontrol.
 */

export interface BoundingBox3D {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface OrientedBoundingBox {
  readonly id: string;
  readonly entityType: 'profile' | 'hardware';
  readonly center: readonly [number, number, number];
  readonly halfExtents: readonly [number, number, number]; // [hx, hy, hz]
  readonly rotationDeg: readonly [number, number, number];
}

export interface CollisionPair {
  readonly entityAId: string;
  readonly entityBId: string;
  readonly kindA: 'profile' | 'hardware';
  readonly kindB: 'profile' | 'hardware';
  readonly colliding: boolean;
  readonly penetrationDepthMm: number;
  readonly contactNormal: readonly [number, number, number];
  readonly message: string;
}

export interface CollisionCheckResult {
  readonly hasCollision: boolean;
  readonly pairs: readonly CollisionPair[];
  readonly maxPenetrationMm: number;
}

export interface DynamicCollisionResponse {
  readonly resolvedState: JointState;
  readonly stoppedByCollision: boolean;
  readonly collidingPairs: readonly CollisionPair[];
  readonly contactImpulseMm: number;
  readonly separationVector: readonly [number, number, number];
  readonly clearanceMm: number;
}

/**
 * Spočítá OBB z rozměrů a transformace komponenty nebo kování.
 */
export function buildOrientedBox(
  id: string,
  entityType: 'profile' | 'hardware',
  transform: ComponentTransform,
  dimensionsMm: { readonly width: number; readonly height: number; readonly length: number },
): OrientedBoundingBox {
  return {
    id,
    entityType,
    center: [transform.position[0], transform.position[1], transform.position[2]],
    halfExtents: [dimensionsMm.width * 0.5, dimensionsMm.height * 0.5, dimensionsMm.length * 0.5],
    rotationDeg: [transform.rotationDeg[0], transform.rotationDeg[1], transform.rotationDeg[2]],
  };
}

/**
 * Testuje kolizi dvou OBB v 3D pomocí Separating Axis Theorem (SAT).
 * Vrací informaci o průniku, hloubce vniku a normále separace.
 */
export function checkObbIntersection(
  boxA: OrientedBoundingBox,
  boxB: OrientedBoundingBox,
): { readonly intersecting: boolean; readonly depth: number; readonly normal: readonly [number, number, number] } {
  const rotA = mat4RotationEuler(boxA.rotationDeg[0], boxA.rotationDeg[1], boxA.rotationDeg[2]);
  const rotB = mat4RotationEuler(boxB.rotationDeg[0], boxB.rotationDeg[1], boxB.rotationDeg[2]);

  // Osy A a B
  const axesA: [number, number, number][] = [
    [rotA[0] ?? 1, rotA[4] ?? 0, rotA[8] ?? 0],
    [rotA[1] ?? 0, rotA[5] ?? 1, rotA[9] ?? 0],
    [rotA[2] ?? 0, rotA[6] ?? 0, rotA[10] ?? 1],
  ];
  const axesB: [number, number, number][] = [
    [rotB[0] ?? 1, rotB[4] ?? 0, rotB[8] ?? 0],
    [rotB[1] ?? 0, rotB[5] ?? 1, rotB[9] ?? 0],
    [rotB[2] ?? 0, rotB[6] ?? 0, rotB[10] ?? 1],
  ];

  const translation: [number, number, number] = [
    boxB.center[0] - boxA.center[0],
    boxB.center[1] - boxA.center[1],
    boxB.center[2] - boxA.center[2],
  ];

  const dot = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // Testovací osy pro SAT (3 z A + 3 z B + 9 křížových součinů)
  const testAxes: [number, number, number][] = [...axesA, ...axesB];

  for (const a of axesA) {
    for (const b of axesB) {
      const cross: [number, number, number] = [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
      const len = Math.hypot(cross[0], cross[1], cross[2]);
      if (len > 1e-4) {
        testAxes.push([cross[0] / len, cross[1] / len, cross[2] / len]);
      }
    }
  }

  let minOverlap = Number.POSITIVE_INFINITY;
  let smallestAxis: [number, number, number] = [0, 1, 0];

  for (const axis of testAxes) {
    const axLen = Math.hypot(axis[0], axis[1], axis[2]);
    if (axLen < 1e-6) continue;
    const normAxis: [number, number, number] = [axis[0] / axLen, axis[1] / axLen, axis[2] / axLen];

    const rA =
      boxA.halfExtents[0] * Math.abs(dot(axesA[0]!, normAxis)) +
      boxA.halfExtents[1] * Math.abs(dot(axesA[1]!, normAxis)) +
      boxA.halfExtents[2] * Math.abs(dot(axesA[2]!, normAxis));

    const rB =
      boxB.halfExtents[0] * Math.abs(dot(axesB[0]!, normAxis)) +
      boxB.halfExtents[1] * Math.abs(dot(axesB[1]!, normAxis)) +
      boxB.halfExtents[2] * Math.abs(dot(axesB[2]!, normAxis));

    const dist = Math.abs(dot(translation, normAxis));
    const overlap = rA + rB - dist;

    if (overlap <= 0) {
      // Nalezena separační osa -> žádná kolize
      return { intersecting: false, depth: 0, normal: normAxis };
    }

    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = dot(translation, normAxis) >= 0 ? 1 : -1;
      smallestAxis = [normAxis[0] * sign, normAxis[1] * sign, normAxis[2] * sign];
    }
  }

  return {
    intersecting: true,
    depth: minOverlap,
    normal: smallestAxis,
  };
}

/**
 * Zkontroluje kolize pro celou množinu obalových těles.
 */
export function checkAllCollisions(boxes: readonly OrientedBoundingBox[]): CollisionCheckResult {
  const pairs: CollisionPair[] = [];
  let maxPenetrationMm = 0;

  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const bA = boxes[i]!;
      const bB = boxes[j]!;
      const test = checkObbIntersection(bA, bB);

      if (test.intersecting && test.depth > 0.05) {
        maxPenetrationMm = Math.max(maxPenetrationMm, test.depth);
        pairs.push({
          entityAId: bA.id,
          entityBId: bB.id,
          kindA: bA.entityType,
          kindB: bB.entityType,
          colliding: true,
          penetrationDepthMm: Math.round(test.depth * 100) / 100,
          contactNormal: test.normal,
          message: `Kolize mezi "${bA.id}" a "${bB.id}": průnik ${test.depth.toFixed(2)} mm`,
        });
      }
    }
  }

  return {
    hasCollision: pairs.length > 0,
    pairs,
    maxPenetrationMm: Math.round(maxPenetrationMm * 100) / 100,
  };
}

/**
 * Řešič kolizí s dynamickou odezvou (Continuous Collision & Contact Stopping).
 * Pokud navrhovaný pohyb kloubu způsobí kolizi, interpoluje (bisekce) zpět k bodu kontaktu,
 * zabrání nepovolenému vniknutí a vrátí reakční impuls a vektor separace.
 */
export function solveDynamicCollision(
  boxesAtStart: readonly OrientedBoundingBox[],
  boxesAtTargetGenerator: (state: JointState) => readonly OrientedBoundingBox[],
  startState: JointState,
  targetState: JointState,
  maxIterations = 16,
  toleranceMm = 0.1,
): DynamicCollisionResponse {
  const targetBoxes = boxesAtTargetGenerator(targetState);
  const targetCollision = checkAllCollisions([...boxesAtStart, ...targetBoxes]);

  if (!targetCollision.hasCollision) {
    return {
      resolvedState: targetState,
      stoppedByCollision: false,
      collidingPairs: [],
      contactImpulseMm: 0,
      separationVector: [0, 0, 0],
      clearanceMm: 10,
    };
  }

  // Bisekce mezi bezpečným startem (t=0) a kolidujícím cílem (t=1)
  let lowT = 0;
  let highT = 1;
  let lastSafeState = startState;
  let criticalPairs = targetCollision.pairs;
  let contactNormal: readonly [number, number, number] = [0, 1, 0];
  let maxPen = targetCollision.maxPenetrationMm;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    const midT = (lowT + highT) * 0.5;
    const midState: JointState = {
      tx: startState.tx + (targetState.tx - startState.tx) * midT,
      ty: startState.ty + (targetState.ty - startState.ty) * midT,
      tz: startState.tz + (targetState.tz - startState.tz) * midT,
      rxDeg: startState.rxDeg + (targetState.rxDeg - startState.rxDeg) * midT,
      ryDeg: startState.ryDeg + (targetState.ryDeg - startState.ryDeg) * midT,
      rzDeg: startState.rzDeg + (targetState.rzDeg - startState.rzDeg) * midT,
    };

    const midBoxes = boxesAtTargetGenerator(midState);
    const midCheck = checkAllCollisions([...boxesAtStart, ...midBoxes]);

    if (midCheck.hasCollision) {
      highT = midT;
      criticalPairs = midCheck.pairs;
      maxPen = midCheck.maxPenetrationMm;
      if (midCheck.pairs[0]) {
        contactNormal = midCheck.pairs[0].contactNormal;
      }
    } else {
      lowT = midT;
      lastSafeState = midState;
    }

    if (highT - lowT < 1e-3) {
      break;
    }
  }

  const impulse = Math.max(0, maxPen);
  const sepVector: [number, number, number] = [
    contactNormal[0] * impulse,
    contactNormal[1] * impulse,
    contactNormal[2] * impulse,
  ];

  return {
    resolvedState: lastSafeState,
    stoppedByCollision: true,
    collidingPairs: criticalPairs,
    contactImpulseMm: impulse,
    separationVector: sepVector,
    clearanceMm: toleranceMm,
  };
}

/**
 * Reset / vynulování kontrol kompatibility pro manuální volné sestavování a testování.
 */
export function resetCompatibilityCheck(): {
  readonly bypassed: boolean;
  readonly message: string;
} {
  return {
    bypassed: true,
    message: 'Kontrola kompatibility kování byla vynulována / resetována — manuální manipulace aktivní.',
  };
}
