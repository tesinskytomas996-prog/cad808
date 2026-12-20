import { describe, expect, it } from 'vitest';
import { CortizoProfileBoundaryParser } from '../../data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from '../../data/cortizo/schema';
import {
  buildFiveAxisMiterOperationFromBoundary,
  type FiveAxisCncOperationContract,
} from './fiveAxisNcContract';
import { NcPathTransformer } from './ncPathTransformer';

function makeSectionAndOperation() {
  const parser = new CortizoProfileBoundaryParser();
  const profile: ProfileRecord = {
    schemaVersion: 1,
    code: 'COR-70-FRAME',
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: 'Rám COR 70',
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
  };
  const sec = parser.loadGeometricSection(profile);
  const iso = parser.extractIsothermPoints(sec.boundary, { exteriorTempC: 25, interiorTempC: 21 });
  const operation = buildFiveAxisMiterOperationFromBoundary({
    operationId: 'OP-TRANSFORM-01',
    jointId: 'miter-bl',
    kind: 'miter_45',
    boundary: sec.boundary,
    isotherms: iso,
    miterAngleDeg: 45,
    originMm: [0, 0, 0],
    toolDiameterMm: 10,
    coatingThicknessUm: 80,
  });
  return { boundary: sec.boundary, operation };
}

describe('NcPathTransformer (BVH + ProfileBoundary + cutter radius comp + axis/smoothness validation + postprocessor)', () => {
  it('connects BVH obstacles to profile geometry, applies cutter radius offset, validates smoothness, and exports G-code', () => {
    const { boundary, operation } = makeSectionAndOperation();
    const transformer = new NcPathTransformer();
    const approach = operation.trajectory[0]!;

    const result = transformer.transformValidateAndExport({
      operation,
      boundary,
      toolRadiusMm: 5,
      toolWearMm: 0.1,
      compSide: 'left',
      dialect: 'fanuc_31i',
      programNumber: 77,
      tool: {
        toolNumber: 3,
        lengthOffsetRegister: 3,
        radiusOffsetRegister: 13,
        toolRadiusMm: 5,
        toolWearMm: 0.1,
        spindleRpm: 16000,
        compMode: 'geometric_preoffset',
      },
      bvhObstacles: [
        {
          id: 'clamp-top',
          kind: 'clamp',
          aabb: {
            min: [approach.xMm - 12, approach.yMm - 12, 54],
            max: [approach.xMm + 12, approach.yMm + 12, 58],
          },
        },
      ],
    });

    expect(result.validation.valid).toBe(true);
    expect(result.validation.autoLiftedCount).toBe(1);
    expect(result.waypoints[0]!.adjustedForBvh).toBe(true);
    expect(result.waypoints.some((w) => Math.abs(w.radiusCompDxMm) > 0 || Math.abs(w.radiusCompDyMm) > 0)).toBe(true);
    expect(result.canEmitGcode).toBe(true);
    expect(result.exported).not.toBeNull();
    expect(result.exported!.ncProgram).toContain('O0077');
    expect(result.exported!.ncProgram).toContain('G43.4 H3');
  });

  it('blocks G-code emission when 5-axis limits or angular smoothness thresholds are violated', () => {
    const { boundary, operation } = makeSectionAndOperation();
    const transformer = new NcPathTransformer();

    // Uměle vložíme neplynulý skok osy A = 85° a překročení limitu A > 110°
    const faultyOp: FiveAxisCncOperationContract = {
      ...operation,
      trajectory: [
        operation.trajectory[0]!,
        {
          ...operation.trajectory[1]!,
          aDeg: 130, // překračuje limit [−110, 110] a ΔA = 85° > 60°
          feedMmMin: 9000, // skok posuvu > maxFeedJumpMmMin
        },
        operation.trajectory[2]!,
        operation.trajectory[3]!,
      ],
    };

    const blocked = transformer.transformValidateAndExport({
      operation: faultyOp,
      boundary,
      toolRadiusMm: 5,
      dialect: 'siemens_840d',
      tool: {
        toolNumber: 1,
        lengthOffsetRegister: 1,
        radiusOffsetRegister: 1,
        toolRadiusMm: 5,
        spindleRpm: 16000,
        compMode: 'controller_g41',
      },
    });

    expect(blocked.validation.valid).toBe(false);
    expect(blocked.canEmitGcode).toBe(false);
    expect(blocked.exported).toBeNull();
    expect(blocked.validation.violations.some((v) => v.kind === 'axis_limit')).toBe(true);
    expect(blocked.validation.violations.some((v) => v.kind === 'smoothness_angular')).toBe(true);
    expect(blocked.validation.violations.some((v) => v.kind === 'smoothness_feed')).toBe(true);
  });

  it('blocks export when cutting trajectory intrudes into an adjacent profile BVH envelope', () => {
    const { boundary, operation } = makeSectionAndOperation();
    const transformer = new NcPathTransformer();
    const cutPt = operation.trajectory[2]!;

    const collisionRes = transformer.transformValidateAndExport({
      operation,
      boundary,
      toolRadiusMm: 5,
      dialect: 'iso_generic',
      tool: {
        toolNumber: 1,
        lengthOffsetRegister: 1,
        radiusOffsetRegister: 1,
        toolRadiusMm: 5,
        spindleRpm: 16000,
        compMode: 'geometric_preoffset',
      },
      bvhObstacles: [
        {
          id: 'adjacent-mullion',
          kind: 'adjacent_profile',
          aabb: {
            min: [cutPt.xMm - 8, cutPt.yMm - 8, cutPt.zMm - 8],
            max: [cutPt.xMm + 8, cutPt.yMm + 8, cutPt.zMm + 8],
          },
        },
      ],
    });

    expect(collisionRes.canEmitGcode).toBe(false);
    expect(collisionRes.exported).toBeNull();
    expect(collisionRes.validation.violations.some((v) => v.kind === 'bvh_collision')).toBe(true);
  });
});
