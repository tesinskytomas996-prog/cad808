import { calculateMiterOffset } from '../../data/cortizo/miterCutOffsets';
import type { IsothermPoint, ProfileBoundary } from '../../data/cortizo/profileBoundaryParser';
import {
  generateFiveAxisToleranceSpec,
  type FiveAxisToleranceSpec,
  type JointMillingKind,
  type ToleranceClass,
} from './jointNcGenerator';

/**
 * Přísné rozhraní pro 5-osé CNC operace navázané přímo na přesnou
 * geometrii profilu (`ProfileBoundary`) a izotermické body tepelného mostu.
 * Trajektorie nástroje na miter spojích se přímo odvozuje z obálky průřezu.
 */

export interface FiveAxisMiterTrajectoryPoint {
  readonly stepIndex: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly feedMmMin: number;
  readonly phase: 'approach' | 'plunge' | 'miter_cut' | 'retract';
}

export interface FiveAxisCncOperationContract {
  readonly operationId: string;
  readonly jointId: string;
  readonly profileCode: string;
  readonly kind: JointMillingKind;
  readonly miterAngleDeg: number;
  readonly boundaryWidthMm: number;
  readonly boundaryHeightMm: number;
  readonly miterOffsetMm: number;
  readonly compensatedOffsetMm: number;
  readonly tolerances: FiveAxisToleranceSpec;
  readonly thermalBreakCenterMm: number | null;
  readonly thermalBreakMinTempC: number | null;
  readonly respectsThermalBreakClearance: boolean;
  readonly trajectory: readonly FiveAxisMiterTrajectoryPoint[];
  readonly gcode: string;
  readonly verifiedFromCatalog: boolean;
  readonly notice_cs: string;
}

export interface BuildFiveAxisFromBoundaryInput {
  readonly operationId: string;
  readonly jointId: string;
  readonly kind: JointMillingKind;
  readonly boundary: ProfileBoundary;
  readonly isotherms: readonly IsothermPoint[];
  readonly miterAngleDeg: number;
  readonly originMm: readonly [number, number, number];
  readonly toolDiameterMm?: number;
  readonly coatingThicknessUm?: number;
  readonly toleranceClass?: ToleranceClass;
  readonly safeZMm?: number;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Sestaví 5-osou CNC operaci a pohybovou trajektorii nástroje pro pokosový (miter)
 * spoj přímo z geometrie `ProfileBoundary` a izotermických bodů.
 */
export function buildFiveAxisMiterOperationFromBoundary(
  input: BuildFiveAxisFromBoundaryInput,
): FiveAxisCncOperationContract {
  const { boundary, isotherms } = input;
  const tol = generateFiveAxisToleranceSpec(
    boundary.heightMm,
    input.toleranceClass ?? 'medium',
    input.coatingThicknessUm ?? 80,
  );
  const toolRadius = Math.max(0, input.toolDiameterMm ?? 10) * 0.5;
  const miterOffsetMm = r3(calculateMiterOffset(boundary.heightMm, input.miterAngleDeg));
  const compensatedOffsetMm = r3(toolRadius + tol.coatingAllowanceMm);

  const tbIsotherms = isotherms.filter((p) => p.zone === 'thermal_break_pa66');
  const thermalBreakCenterMm = boundary.hasThermalBreak
    ? r3((boundary.thermalBreakStartMm + boundary.thermalBreakEndMm) * 0.5)
    : null;
  const thermalBreakMinTempC =
    tbIsotherms.length > 0
      ? Math.min(...tbIsotherms.map((p) => p.temperatureC))
      : isotherms.length > 0
        ? Math.min(...isotherms.map((p) => p.temperatureC))
        : null;

  const [x0, y0, z0] = input.originMm;
  const safeZ = Math.max(z0 + 40, input.safeZMm ?? 60);
  const cAngle = input.kind === 'tee_coped' ? 90 : input.miterAngleDeg;
  const aAngle = input.kind === 'tee_coped' ? 0 : 90 - input.miterAngleDeg;
  const cutEndX = r3(x0 + compensatedOffsetMm + boundary.widthMm);
  const cutStartX = r3(x0 + compensatedOffsetMm);
  const cutEndY = r3(y0 + miterOffsetMm);
  const cutDepthZ = r3(z0 - Math.min(boundary.heightMm * 0.65, 32));

  // Ověření vůle vůči tepelnému mostu (nástroj při zařezu respektuje polohu PA66 pásku)
  const respectsThermalBreakClearance =
    !boundary.hasThermalBreak || boundary.ptmMm >= 8;

  const trajectory: FiveAxisMiterTrajectoryPoint[] = [
    {
      stepIndex: 0,
      xMm: cutStartX,
      yMm: r3(y0),
      zMm: r3(safeZ),
      aDeg: r3(aAngle),
      cDeg: r3(cAngle),
      feedMmMin: tol.recommendedFeedMmMin * 2,
      phase: 'approach',
    },
    {
      stepIndex: 1,
      xMm: cutStartX,
      yMm: r3(y0),
      zMm: r3(z0),
      aDeg: r3(aAngle),
      cDeg: r3(cAngle),
      feedMmMin: Math.round(tol.recommendedFeedMmMin * 0.35),
      phase: 'plunge',
    },
    {
      stepIndex: 2,
      xMm: cutEndX,
      yMm: cutEndY,
      zMm: cutDepthZ,
      aDeg: r3(aAngle),
      cDeg: r3(cAngle),
      feedMmMin: tol.recommendedFeedMmMin,
      phase: 'miter_cut',
    },
    {
      stepIndex: 3,
      xMm: cutEndX,
      yMm: cutEndY,
      zMm: r3(safeZ),
      aDeg: r3(aAngle),
      cDeg: r3(cAngle),
      feedMmMin: tol.recommendedFeedMmMin * 2,
      phase: 'retract',
    },
  ];

  const gcodeLines = [
    `(OP ${input.operationId} | JOINT ${input.jointId} | PROFILE ${boundary.profileCode})`,
    `(BOUNDARY ${boundary.widthMm}x${boundary.heightMm}mm | MITER=${input.miterAngleDeg}deg | OFFSET=${miterOffsetMm}mm)`,
    `(COATING_COMP=${tol.coatingAllowanceMm}mm | TOOL_COMP=${compensatedOffsetMm}mm | TB_CENTER=${thermalBreakCenterMm ?? 'NONE'})`,
    'G90 G21 G17',
    `G0 X${trajectory[0]!.xMm.toFixed(3)} Y${trajectory[0]!.yMm.toFixed(3)} Z${trajectory[0]!.zMm.toFixed(3)} A${aAngle.toFixed(2)} C${cAngle.toFixed(2)}`,
    `G1 Z${trajectory[1]!.zMm.toFixed(3)} F${trajectory[1]!.feedMmMin}`,
    `G1 X${trajectory[2]!.xMm.toFixed(3)} Y${trajectory[2]!.yMm.toFixed(3)} Z${trajectory[2]!.zMm.toFixed(3)} A${aAngle.toFixed(2)} C${cAngle.toFixed(2)} F${trajectory[2]!.feedMmMin}`,
    `G0 Z${trajectory[3]!.zMm.toFixed(3)}`,
    'M30',
  ];

  const notice_cs = boundary.verifiedFromCatalog
    ? `Trajektorie spoje "${input.jointId}" vychází z ověřené kontury ${boundary.profileCode}; před spuštěním ověřit postprocesor.`
    : `Trajektorie spoje "${input.jointId}" používá náhradní obálku (${boundary.sourceKind}) — před obráběním doplňte DXF konturu.`;

  return {
    operationId: input.operationId,
    jointId: input.jointId,
    profileCode: boundary.profileCode,
    kind: input.kind,
    miterAngleDeg: input.miterAngleDeg,
    boundaryWidthMm: boundary.widthMm,
    boundaryHeightMm: boundary.heightMm,
    miterOffsetMm,
    compensatedOffsetMm,
    tolerances: tol,
    thermalBreakCenterMm,
    thermalBreakMinTempC,
    respectsThermalBreakClearance,
    trajectory,
    gcode: gcodeLines.join('\n'),
    verifiedFromCatalog: boundary.verifiedFromCatalog,
    notice_cs,
  };
}
