import type { ProfileBoundary } from '../../data/cortizo/profileBoundaryParser';
import {
  buildBvhTree,
  testAabbOverlap,
  type BvhAabb,
  type BvhNode,
} from '../assembly/bvh';
import type {
  FiveAxisCncOperationContract,
  FiveAxisMiterTrajectoryPoint,
} from './fiveAxisNcContract';
import {
  postProcessFiveAxisOperationFromBvh,
  type BvhProtectedZone,
  type CncControllerDialect,
  type PostProcessedNcOutput,
  type PostProcessorToolSpec,
} from './fiveAxisPostProcessor';

/**
 * Modul `NcPathTransformer`:
 * 1. Napojuje BVH strom překážek na geometrii profilu (`ProfileBoundary`).
 * 2. Aplikuje geometrickou kompenzaci rádiusu frézy a opotřebení po normále dráhy.
 * 3. Provádí validační průchod kontrolující kinematické limity všech 5 os
 *    (`X, Y, Z, A, C`) a plynulost trajektorie před samotným generováním G-kódu.
 */

export interface NcAxisLimitsSpec {
  readonly xMinMm: number;
  readonly xMaxMm: number;
  readonly yMinMm: number;
  readonly yMaxMm: number;
  readonly zMinMm: number;
  readonly zMaxMm: number;
  readonly aMinDeg: number;
  readonly aMaxDeg: number;
  readonly cMinDeg: number;
  readonly cMaxDeg: number;
  readonly minFeedMmMin: number;
  readonly maxFeedMmMin: number;
  readonly maxAngularJumpDeg: number;
  readonly maxLinearStepMm: number;
  readonly maxFeedJumpMmMin: number;
}

export const DEFAULT_FIVE_AXIS_LIMITS: NcAxisLimitsSpec = {
  xMinMm: -200,
  xMaxMm: 6500,
  yMinMm: -300,
  yMaxMm: 600,
  zMinMm: -250,
  zMaxMm: 450,
  aMinDeg: -110,
  aMaxDeg: 110,
  cMinDeg: -360,
  cMaxDeg: 360,
  minFeedMmMin: 50,
  maxFeedMmMin: 12000,
  maxAngularJumpDeg: 60,
  maxLinearStepMm: 1500,
  maxFeedJumpMmMin: 4500,
};

export interface NcPathTransformInput {
  readonly operation: FiveAxisCncOperationContract;
  readonly boundary: ProfileBoundary;
  readonly toolRadiusMm: number;
  readonly toolWearMm?: number;
  readonly compSide?: 'left' | 'right';
  readonly bvhObstacles?: readonly BvhProtectedZone[];
  readonly existingBvhRoot?: BvhNode | null;
  readonly safetyClearanceMm?: number;
  readonly axisLimits?: Partial<NcAxisLimitsSpec>;
}

export interface TransformedNcWaypoint extends FiveAxisMiterTrajectoryPoint {
  readonly radiusCompDxMm: number;
  readonly radiusCompDyMm: number;
  readonly insideBoundaryEnvelope: boolean;
  readonly adjustedForBvh: boolean;
}

export interface AxisOrSmoothnessViolation {
  readonly kind: 'axis_limit' | 'smoothness_angular' | 'smoothness_linear' | 'smoothness_feed' | 'bvh_collision';
  readonly stepIndex: number;
  readonly axisOrMetric: string;
  readonly actualValue: number;
  readonly allowedRange: string;
  readonly message_cs: string;
}

export interface NcTrajectoryValidationReport {
  readonly valid: boolean;
  readonly checkedWaypoints: number;
  readonly maxAngularStepDeg: number;
  readonly maxLinearStepMm: number;
  readonly maxFeedStepMmMin: number;
  readonly bvhHitCount: number;
  readonly autoLiftedCount: number;
  readonly violations: readonly AxisOrSmoothnessViolation[];
}

export interface TransformAndExportResult {
  readonly canEmitGcode: boolean;
  readonly transformedOperation: FiveAxisCncOperationContract;
  readonly waypoints: readonly TransformedNcWaypoint[];
  readonly validation: NcTrajectoryValidationReport;
  readonly exported: PostProcessedNcOutput | null;
  readonly summary_cs: string;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function queryBvhHits(node: BvhNode | null, box: BvhAabb, hits: string[]): void {
  if (!node || !testAabbOverlap(node.aabb, box)) return;
  if (node.isLeaf && node.item) {
    hits.push(node.item.id);
    return;
  }
  queryBvhHits(node.left, box, hits);
  queryBvhHits(node.right, box, hits);
}

function normalOffset2D(
  pts: readonly FiveAxisMiterTrajectoryPoint[],
  index: number,
  radiusMm: number,
  side: 'left' | 'right',
): { readonly dx: number; readonly dy: number } {
  if (Math.abs(radiusMm) < 1e-9 || pts.length < 2) {
    return { dx: 0, dy: 0 };
  }
  const prev = pts[Math.max(0, index - 1)]!;
  const next = pts[Math.min(pts.length - 1, index + 1)]!;
  const tx = next.xMm - prev.xMm;
  const ty = next.yMm - prev.yMm;
  const len = Math.hypot(tx, ty);
  if (len < 1e-6) {
    return { dx: 0, dy: side === 'left' ? radiusMm : -radiusMm };
  }
  const sign = side === 'left' ? 1 : -1;
  return {
    dx: r3(sign * (-ty / len) * radiusMm),
    dy: r3(sign * (tx / len) * radiusMm),
  };
}

export class NcPathTransformer {
  /**
   * Napojí BVH strom na geometrii profilu (`ProfileBoundary`) a aplikuje
   * kompenzaci rádiusu frézy + opotřebení po normále dráhy nástroje.
   */
  transformPath(input: NcPathTransformInput): {
    readonly waypoints: readonly TransformedNcWaypoint[];
    readonly bvhViolations: readonly AxisOrSmoothnessViolation[];
    readonly autoLiftedCount: number;
    readonly bvhHitCount: number;
  } {
    const effectiveRadius = r3(
      Math.max(0, input.toolRadiusMm) + Math.max(0, input.toolWearMm ?? 0),
    );
    const clearance = Math.max(0, input.safetyClearanceMm ?? 2);
    const inflate = effectiveRadius + clearance;
    const side = input.compSide ?? 'left';

    const obstacles = input.bvhObstacles ?? [];
    const obstacleMap = new Map(obstacles.map((o) => [o.id, o]));
    const bvhRoot =
      input.existingBvhRoot !== undefined
        ? input.existingBvhRoot
        : buildBvhTree(obstacles.map((o) => ({ id: o.id, aabb: o.aabb })));

    const traj = input.operation.trajectory;
    const waypoints: TransformedNcWaypoint[] = [];
    const bvhViolations: AxisOrSmoothnessViolation[] = [];
    let autoLiftedCount = 0;
    let bvhHitCount = 0;

    for (let i = 0; i < traj.length; i += 1) {
      const pt = traj[i]!;
      const { dx, dy } = normalOffset2D(traj, i, effectiveRadius, side);
      const xMm = r3(pt.xMm + dx);
      const yMm = r3(pt.yMm + dy);
      let zMm = r3(pt.zMm);
      let adjustedForBvh = false;

      const queryBox: BvhAabb = {
        min: [xMm - inflate, yMm - inflate, zMm - inflate],
        max: [xMm + inflate, yMm + inflate, zMm + inflate],
      };
      const hits: string[] = [];
      queryBvhHits(bvhRoot, queryBox, hits);
      bvhHitCount += hits.length;

      for (const hitId of hits) {
        const obs = obstacleMap.get(hitId);
        const kind = obs?.kind ?? 'adjacent_profile';

        if ((pt.phase === 'approach' || pt.phase === 'retract') && obs && kind !== 'adjacent_profile') {
          const safeZ = r3(obs.aabb.max[2] + inflate + 5);
          if (safeZ > zMm) {
            zMm = safeZ;
            adjustedForBvh = true;
            autoLiftedCount += 1;
            continue;
          }
        }

        bvhViolations.push({
          kind: 'bvh_collision',
          stepIndex: pt.stepIndex,
          axisOrMetric: `BVH:${hitId}`,
          actualValue: effectiveRadius,
          allowedRange: `bez kolize (${kind})`,
          message_cs: `Krok #${pt.stepIndex} (${pt.phase}) zasahuje do BVH obálky "${hitId}" při kompenzaci R=${effectiveRadius} mm.`,
        });
      }

      const insideBoundaryEnvelope =
        xMm >= -effectiveRadius - 10 &&
        xMm <= input.boundary.widthMm + effectiveRadius + 25 &&
        yMm >= -effectiveRadius - 15 &&
        yMm <= input.boundary.heightMm + effectiveRadius + 25;

      waypoints.push({
        stepIndex: pt.stepIndex,
        phase: pt.phase,
        xMm,
        yMm,
        zMm,
        aDeg: pt.aDeg,
        cDeg: pt.cDeg,
        feedMmMin: pt.feedMmMin,
        radiusCompDxMm: dx,
        radiusCompDyMm: dy,
        insideBoundaryEnvelope,
        adjustedForBvh,
      });
    }

    return {
      waypoints,
      bvhViolations,
      autoLiftedCount,
      bvhHitCount,
    };
  }

  /**
   * Validační vrstva kontrolující limity všech 5 os stroje (`X, Y, Z, A, C`)
   * a plynulost trajektorie (úhlové skoky, délku kroku, skoky posuvu).
   */
  validateAxisLimitsAndSmoothness(
    waypoints: readonly TransformedNcWaypoint[],
    bvhViolations: readonly AxisOrSmoothnessViolation[],
    autoLiftedCount: number,
    bvhHitCount: number,
    limitsPatch?: Partial<NcAxisLimitsSpec>,
  ): NcTrajectoryValidationReport {
    const limits: NcAxisLimitsSpec = { ...DEFAULT_FIVE_AXIS_LIMITS, ...limitsPatch };
    const violations: AxisOrSmoothnessViolation[] = [...bvhViolations];

    let maxAngularStepDeg = 0;
    let maxLinearStepMm = 0;
    let maxFeedStepMmMin = 0;

    for (let i = 0; i < waypoints.length; i += 1) {
      const wp = waypoints[i]!;

      const checks: readonly [string, number, number, number, string][] = [
        ['X', wp.xMm, limits.xMinMm, limits.xMaxMm, 'mm'],
        ['Y', wp.yMm, limits.yMinMm, limits.yMaxMm, 'mm'],
        ['Z', wp.zMm, limits.zMinMm, limits.zMaxMm, 'mm'],
        ['A', wp.aDeg, limits.aMinDeg, limits.aMaxDeg, '°'],
        ['C', wp.cDeg, limits.cMinDeg, limits.cMaxDeg, '°'],
        ['F', wp.feedMmMin, limits.minFeedMmMin, limits.maxFeedMmMin, 'mm/min'],
      ];

      for (const [axis, val, min, max, unit] of checks) {
        if (!Number.isFinite(val) || val < min || val > max) {
          violations.push({
            kind: 'axis_limit',
            stepIndex: wp.stepIndex,
            axisOrMetric: axis,
            actualValue: val,
            allowedRange: `[${min}, ${max}] ${unit}`,
            message_cs: `Krok #${wp.stepIndex}: osa ${axis}=${val} ${unit} překračuje limit stroje [${min}, ${max}] ${unit}.`,
          });
        }
      }

      if (i > 0) {
        const prev = waypoints[i - 1]!;
        const dA = Math.abs(wp.aDeg - prev.aDeg);
        const dC = Math.abs(wp.cDeg - prev.cDeg);
        const angStep = Math.max(dA, dC);
        if (angStep > maxAngularStepDeg) maxAngularStepDeg = angStep;

        if (angStep > limits.maxAngularJumpDeg) {
          violations.push({
            kind: 'smoothness_angular',
            stepIndex: wp.stepIndex,
            axisOrMetric: dA >= dC ? 'ΔA' : 'ΔC',
            actualValue: r3(angStep),
            allowedRange: `<= ${limits.maxAngularJumpDeg}°`,
            message_cs: `Krok #${wp.stepIndex}: skok rotační osy ${angStep.toFixed(2)}° narušuje plynulost (limit ${limits.maxAngularJumpDeg}°).`,
          });
        }

        const linStep = r3(
          Math.hypot(wp.xMm - prev.xMm, wp.yMm - prev.yMm, wp.zMm - prev.zMm),
        );
        if (linStep > maxLinearStepMm) maxLinearStepMm = linStep;
        if (linStep > limits.maxLinearStepMm) {
          violations.push({
            kind: 'smoothness_linear',
            stepIndex: wp.stepIndex,
            axisOrMetric: 'ΔXYZ',
            actualValue: linStep,
            allowedRange: `<= ${limits.maxLinearStepMm} mm`,
            message_cs: `Krok #${wp.stepIndex}: délka úseku ${linStep} mm překračuje limit ${limits.maxLinearStepMm} mm.`,
          });
        }

        const feedStep = Math.abs(wp.feedMmMin - prev.feedMmMin);
        if (feedStep > maxFeedStepMmMin) maxFeedStepMmMin = feedStep;
        if (feedStep > limits.maxFeedJumpMmMin) {
          violations.push({
            kind: 'smoothness_feed',
            stepIndex: wp.stepIndex,
            axisOrMetric: 'ΔF',
            actualValue: feedStep,
            allowedRange: `<= ${limits.maxFeedJumpMmMin} mm/min`,
            message_cs: `Krok #${wp.stepIndex}: skok posuvu ${feedStep} mm/min překračuje limit ${limits.maxFeedJumpMmMin} mm/min.`,
          });
        }
      }
    }

    return {
      valid: violations.length === 0,
      checkedWaypoints: waypoints.length,
      maxAngularStepDeg: r3(maxAngularStepDeg),
      maxLinearStepMm: r3(maxLinearStepMm),
      maxFeedStepMmMin: r3(maxFeedStepMmMin),
      bvhHitCount,
      autoLiftedCount,
      violations,
    };
  }

  /**
   * Kompletní průchod: transformace s BVH a rádiusem -> validace os a plynulosti ->
   * předání do exportního 5-osého postprocesoru (pouze při úspěšné validaci).
   */
  transformValidateAndExport(
    input: NcPathTransformInput & {
      readonly dialect: CncControllerDialect;
      readonly tool: PostProcessorToolSpec;
      readonly programNumber?: number;
    },
  ): TransformAndExportResult {
    const transformed = this.transformPath(input);
    const validation = this.validateAxisLimitsAndSmoothness(
      transformed.waypoints,
      transformed.bvhViolations,
      transformed.autoLiftedCount,
      transformed.bvhHitCount,
      input.axisLimits,
    );

    const transformedOperation: FiveAxisCncOperationContract = {
      ...input.operation,
      compensatedOffsetMm: r3(
        input.toolRadiusMm + (input.toolWearMm ?? 0) + input.operation.tolerances.coatingAllowanceMm,
      ),
      trajectory: transformed.waypoints.map((w) => ({
        stepIndex: w.stepIndex,
        xMm: w.xMm,
        yMm: w.yMm,
        zMm: w.zMm,
        aDeg: w.aDeg,
        cDeg: w.cDeg,
        feedMmMin: w.feedMmMin,
        phase: w.phase,
      })),
    };

    if (!validation.valid) {
      return {
        canEmitGcode: false,
        transformedOperation,
        waypoints: transformed.waypoints,
        validation,
        exported: null,
        summary_cs: `Export G-kódu zablokován (${validation.violations.length} porušení): ${validation.violations[0]?.message_cs ?? ''}`,
      };
    }

    const exported = postProcessFiveAxisOperationFromBvh({
      programNumber: input.programNumber,
      dialect: input.dialect,
      operation: transformedOperation,
      tool: input.tool,
      bvhObstacles: input.bvhObstacles,
      existingBvhRoot: input.existingBvhRoot,
      safetyClearanceMm: input.safetyClearanceMm,
    });

    return {
      canEmitGcode: exported.safe,
      transformedOperation,
      waypoints: transformed.waypoints,
      validation,
      exported,
      summary_cs: exported.safe
        ? `Trajektorie validována (${validation.checkedWaypoints} bodů, max Δúhel=${validation.maxAngularStepDeg}°) a exportována do "${input.dialect}".`
        : `Postprocesor zablokoval export kvůli kolizi v BVH.`,
    };
  }
}
