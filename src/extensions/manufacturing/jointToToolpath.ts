import type { MiterJointPlanResult } from './miterCutGenerator';

/**
 * Překladač geometrie spojů a pokosů přímo na vykonatelné CNC dráhy nástroje.
 * Převede 5-osé řezné operace, čepování T-spojů a vrtání pro rohové spojovníky
 * do sjednocené sekvence pohybů (rapid / plunge / cut / retract).
 */

export type JointToolpathMoveKind = 'rapid' | 'plunge' | 'cut' | 'retract';

export interface JointToolpathMove {
  readonly kind: JointToolpathMoveKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly feedMmMin?: number;
  readonly comment?: string;
}

export interface JointToolpathOperation {
  readonly opId: string;
  readonly nodeId: string;
  readonly componentId: string;
  readonly profileCode: string;
  readonly operationKind: 'miter_cut' | 'bevel_cut' | 'straight_cut' | 'corner_cleat_drill';
  readonly estimatedLengthMm: number;
  readonly moves: readonly JointToolpathMove[];
}

export interface JointToolpathPlan {
  readonly assemblyId: string;
  readonly formatNotice: string;
  readonly operations: readonly JointToolpathOperation[];
  readonly totalMoveCount: number;
  readonly totalCutLengthMm: number;
  readonly totalRapidLengthMm: number;
}

function dist3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/**
 * Přeloží výstup generátoru pokosových spojů (`MiterJointPlanResult`) přímo na dráhy nástroje.
 */
export function translateJointPlanToToolpaths(
  jointPlan: MiterJointPlanResult,
  options?: {
    readonly safeZMm?: number;
    readonly cutDepthMm?: number;
    readonly plungeFeedMmMin?: number;
    readonly includeCornerCleatDrilling?: boolean;
  },
): JointToolpathPlan {
  const safeZ = options?.safeZMm ?? 55;
  const cutDepth = Math.max(5, options?.cutDepthMm ?? 45);
  const plungeFeed = options?.plungeFeedMmMin ?? 350;
  const includeDrilling = options?.includeCornerCleatDrilling ?? true;

  const operations: JointToolpathOperation[] = [];
  let totalCutLengthMm = 0;
  let totalRapidLengthMm = 0;
  let totalMoveCount = 0;

  for (const ncOp of jointPlan.ncOperations) {
    const { approachPosition: ap, startPosition: sp, retractPosition: rp } = ncOp;
    const moves: JointToolpathMove[] = [
      {
        kind: 'rapid',
        x: ap.x,
        y: ap.y,
        z: Math.max(ap.z, safeZ),
        aDeg: ap.aDeg,
        cDeg: ap.cDeg,
        comment: `Nájezd nad ${ncOp.opId}`,
      },
      {
        kind: 'plunge',
        x: sp.x,
        y: sp.y,
        z: sp.z,
        aDeg: sp.aDeg,
        cDeg: sp.cDeg,
        feedMmMin: plungeFeed,
        comment: 'Zanoření k rovině řezu',
      },
      {
        kind: 'cut',
        x: sp.x,
        y: sp.y,
        z: sp.z - cutDepth,
        aDeg: sp.aDeg,
        cDeg: sp.cDeg,
        feedMmMin: ncOp.feedRateMmMin,
        comment: `Řez ${ncOp.operationKind} (kerf ${ncOp.bladeKerfCompensationMm} mm)`,
      },
      {
        kind: 'retract',
        x: rp.x,
        y: rp.y,
        z: Math.max(rp.z, safeZ),
        aDeg: rp.aDeg,
        cDeg: rp.cDeg,
        comment: 'Bezpečný odjezd',
      },
    ];

    const cutLen = cutDepth;
    const rapidLen =
      dist3([ap.x, ap.y, Math.max(ap.z, safeZ)], [sp.x, sp.y, sp.z]) +
      dist3([sp.x, sp.y, sp.z - cutDepth], [rp.x, rp.y, Math.max(rp.z, safeZ)]);

    totalCutLengthMm += cutLen;
    totalRapidLengthMm += rapidLen;
    totalMoveCount += moves.length;

    operations.push({
      opId: ncOp.opId,
      nodeId: ncOp.nodeId,
      componentId: ncOp.componentId,
      profileCode: ncOp.profileCode,
      operationKind: ncOp.operationKind,
      estimatedLengthMm: Math.round(cutLen * 100) / 100,
      moves,
    });
  }

  // Automatické doplnění vrtání otvorů pro rohové spojovníky u pokosových uzlů
  if (includeDrilling) {
    for (const joint of jointPlan.joints) {
      if (joint.hardwareKind !== 'corner_cleat' && joint.hardwareKind !== 'tilt_turn_gear') {
        continue;
      }
      const firstOp = joint.ncOperations[0];
      if (!firstOp) continue;
      const dx = firstOp.startPosition.x;
      const dy = firstOp.startPosition.y;
      const dz = firstOp.startPosition.z;
      const drillDepth = 18;

      const moves: JointToolpathMove[] = [
        {
          kind: 'rapid',
          x: dx,
          y: dy,
          z: dz + safeZ,
          aDeg: 0,
          cDeg: 0,
          comment: `Nájezd vrtání rohovníku (${joint.nodeId})`,
        },
        {
          kind: 'plunge',
          x: dx,
          y: dy,
          z: dz - drillDepth,
          aDeg: 0,
          cDeg: 0,
          feedMmMin: plungeFeed,
          comment: 'Vrtání čepu rohovníku',
        },
        {
          kind: 'retract',
          x: dx,
          y: dy,
          z: dz + safeZ,
          aDeg: 0,
          cDeg: 0,
          comment: 'Vyjetí vrtáku',
        },
      ];

      totalCutLengthMm += drillDepth;
      totalRapidLengthMm += safeZ * 2;
      totalMoveCount += moves.length;

      operations.push({
        opId: `${joint.nodeId}_cleat_drill`,
        nodeId: joint.nodeId,
        componentId: joint.componentAId,
        profileCode: firstOp.profileCode,
        operationKind: 'corner_cleat_drill',
        estimatedLengthMm: drillDepth,
        moves,
      });
    }
  }

  return {
    assemblyId: jointPlan.assemblyId,
    formatNotice: jointPlan.formatNotice,
    operations,
    totalMoveCount,
    totalCutLengthMm: Math.round(totalCutLengthMm * 100) / 100,
    totalRapidLengthMm: Math.round(totalRapidLengthMm * 100) / 100,
  };
}
