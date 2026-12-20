import type { HardwareItem } from '../../data/hardware/generatedSchemas';
import type { ComponentTransform } from './schema';
import {
  buildOrientedBox,
  checkAllCollisions,
  type OrientedBoundingBox,
} from './collision';
import {
  transformPoint3,
  transformToMat4,
  type JointState,
  type KinematicChain,
} from './kinematics';

/**
 * Dynamické načítání geometrií hardwaru z knihovny, predikce kolizí před výpočtem
 * trajektorií a průběžný monitoring stavu sestavy.
 */

export interface HardwareGeometryInstance {
  readonly id: string;
  readonly hardwareItem: HardwareItem;
  readonly componentId: string;
  readonly gripPointId: string;
  readonly worldTransform: ComponentTransform;
  readonly obb: OrientedBoundingBox;
}

/**
 * Procedura pro dynamické načtení a umístění geometrie kování z knihovny
 * na konkrétní bod úchopu profilu.
 */
export function instantiateHardwareGeometry(
  hardwareItem: HardwareItem,
  componentId: string,
  gripPointId: string,
  componentTransform: ComponentTransform,
  gripLocalPos: readonly [number, number, number],
  gripLocalRot: readonly [number, number, number] = [0, 0, 0],
): HardwareGeometryInstance {
  const compMat = transformToMat4(componentTransform);
  const worldPos = transformPoint3(compMat, gripLocalPos);

  // Kombinace rotace profilu a lokální rotace úchopu
  const worldRot: [number, number, number] = [
    componentTransform.rotationDeg[0] + gripLocalRot[0],
    componentTransform.rotationDeg[1] + gripLocalRot[1],
    componentTransform.rotationDeg[2] + gripLocalRot[2],
  ];

  const hwTransform: ComponentTransform = {
    position: [worldPos[0], worldPos[1], worldPos[2]],
    rotationDeg: worldRot,
  };

  const dim = hardwareItem.dimensions_mm;
  const obb = buildOrientedBox(
    `hw_${hardwareItem.id}_on_${componentId}`,
    'hardware',
    hwTransform,
    {
      width: dim.width,
      height: dim.height ?? dim.depth ?? 30,
      length: dim.length,
    },
  );

  return {
    id: `hw_${hardwareItem.id}_${gripPointId}`,
    hardwareItem,
    componentId,
    gripPointId,
    worldTransform: hwTransform,
    obb,
  };
}

/**
 * Vrstva pro predikci kolizních stavů (Collision Prediction Layer).
 * Před provedením trajektorie ověří vzorkované stavy a odfiltruje nedovolené průniky.
 */
export function predictTrajectoryCollisions(
  chain: KinematicChain,
  jointId: string,
  trajectoryStates: readonly JointState[],
  staticObstacles: readonly OrientedBoundingBox[],
  boxesGenerator: (chainState: KinematicChain) => readonly OrientedBoundingBox[],
): {
  readonly safe: boolean;
  readonly firstCollisionIndex: number;
  readonly collisionInfo?: string;
  readonly safeTrajectory: readonly JointState[];
} {
  const safeTrajectory: JointState[] = [];

  for (let idx = 0; idx < trajectoryStates.length; idx += 1) {
    const candidateState = trajectoryStates[idx]!;
    const simulatedJoints = chain.joints.map((j) => (j.id === jointId ? { ...j, state: candidateState } : j));
    const simulatedChain: KinematicChain = { ...chain, joints: simulatedJoints };

    const simulatedBoxes = boxesGenerator(simulatedChain);
    const allBoxes = [...simulatedBoxes, ...staticObstacles];
    const check = checkAllCollisions(allBoxes);

    if (check.hasCollision) {
      return {
        safe: false,
        firstCollisionIndex: idx,
        collisionInfo: check.pairs[0]?.message ?? 'Detekován nedovolený průnik v trajektorii.',
        safeTrajectory,
      };
    }

    safeTrajectory.push(candidateState);
  }

  return {
    safe: true,
    firstCollisionIndex: -1,
    safeTrajectory,
  };
}

export interface AssemblyHealthStatus {
  readonly status: 'healthy' | 'warning' | 'error';
  readonly issues: readonly string[];
  readonly collisionsCount: number;
  readonly limitsExceededCount: number;
}

/**
 * Monitorování stavu sestavy pro okamžitou signalizaci chyb v reálném čase.
 */
export function monitorAssemblyHealth(
  chain: KinematicChain,
  allBoxes: readonly OrientedBoundingBox[],
): AssemblyHealthStatus {
  const issues: string[] = [];
  let limitsExceeded = 0;

  // 1. Kontrola limitů kloubů
  for (const j of chain.joints) {
    const lim = j.allowedDof.limits ?? {};
    if (lim.minTxMm !== undefined && j.state.tx < lim.minTxMm) {
      issues.push(`Kloub "${j.name}": překročen dolní limit posunu Tx (${j.state.tx} < ${lim.minTxMm} mm)`);
      limitsExceeded += 1;
    }
    if (lim.maxTxMm !== undefined && j.state.tx > lim.maxTxMm) {
      issues.push(`Kloub "${j.name}": překročen horní limit posunu Tx (${j.state.tx} > ${lim.maxTxMm} mm)`);
      limitsExceeded += 1;
    }
    if (lim.minRzDeg !== undefined && j.state.rzDeg < lim.minRzDeg) {
      issues.push(`Kloub "${j.name}": překročen dolní limit úhlu Rz (${j.state.rzDeg}° < ${lim.minRzDeg}°)`);
      limitsExceeded += 1;
    }
    if (lim.maxRzDeg !== undefined && j.state.rzDeg > lim.maxRzDeg) {
      issues.push(`Kloub "${j.name}": překročen horní limit úhlu Rz (${j.state.rzDeg}° > ${lim.maxRzDeg}°)`);
      limitsExceeded += 1;
    }
  }

  // 2. Kontrola kolizí
  const collisionResult = checkAllCollisions(allBoxes);
  for (const c of collisionResult.pairs) {
    issues.push(c.message);
  }

  const status: 'healthy' | 'warning' | 'error' =
    collisionResult.hasCollision ? 'error' : limitsExceeded > 0 ? 'warning' : 'healthy';

  return {
    status,
    issues,
    collisionsCount: collisionResult.pairs.length,
    limitsExceededCount: limitsExceeded,
  };
}
