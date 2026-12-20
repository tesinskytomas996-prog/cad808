import { describe, expect, it } from 'vitest';
import { CortizoProfileBoundaryParser } from '../../data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from '../../data/cortizo/schema';
import { buildFiveAxisMiterOperationFromBoundary } from './fiveAxisNcContract';
import { postProcessFiveAxisOperationFromBvh } from './fiveAxisPostProcessor';

function makeSampleOperation() {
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
  return buildFiveAxisMiterOperationFromBoundary({
    operationId: 'OP-POST-01',
    jointId: 'miter-bl',
    kind: 'miter_45',
    boundary: sec.boundary,
    isotherms: iso,
    miterAngleDeg: 45,
    originMm: [0, 0, 0],
    toolDiameterMm: 10,
    coatingThicknessUm: 80,
  });
}

describe('5-axis CNC postprocessor with BVH collision filtering & cutter radius compensation', () => {
  it('exports Fanuc 31i, Siemens 840D, and Heidenhain TNC 640 controller dialects with cutter comp', () => {
    const op = makeSampleOperation();

    const fanuc = postProcessFiveAxisOperationFromBvh({
      dialect: 'fanuc_31i',
      programNumber: 42,
      operation: op,
      tool: {
        toolNumber: 3,
        lengthOffsetRegister: 3,
        radiusOffsetRegister: 13,
        toolRadiusMm: 5,
        toolWearMm: 0.05,
        spindleRpm: 16000,
        compMode: 'controller_g41',
      },
    });
    expect(fanuc.safe).toBe(true);
    expect(fanuc.fileExtension).toBe('.nc');
    expect(fanuc.effectiveRadiusCompMm).toBe(5.05);
    expect(fanuc.ncProgram).toContain('O0042');
    expect(fanuc.ncProgram).toContain('G43.4 H3');
    expect(fanuc.ncProgram).toContain('G1 G41 D13');

    const siemens = postProcessFiveAxisOperationFromBvh({
      dialect: 'siemens_840d',
      operation: op,
      tool: {
        toolNumber: 3,
        lengthOffsetRegister: 1,
        radiusOffsetRegister: 2,
        toolRadiusMm: 5,
        spindleRpm: 16000,
        compMode: 'controller_g42',
      },
    });
    expect(siemens.fileExtension).toBe('.mpf');
    expect(siemens.ncProgram).toContain('TRAORI(1)');
    expect(siemens.ncProgram).toContain('G1 G42 D2');
    expect(siemens.ncProgram).toContain('A3=45.00 C3=45.00');
    expect(siemens.ncProgram).toContain('TRAFOOF');

    const heidenhain = postProcessFiveAxisOperationFromBvh({
      dialect: 'heidenhain_tnc640',
      operation: op,
      tool: {
        toolNumber: 3,
        lengthOffsetRegister: 3,
        radiusOffsetRegister: 3,
        toolRadiusMm: 5,
        spindleRpm: 16000,
        compMode: 'controller_g41',
      },
    });
    expect(heidenhain.fileExtension).toBe('.h');
    expect(heidenhain.ncProgram).toContain('TOOL CALL 3 Z S16000');
    expect(heidenhain.ncProgram).toContain('M128');
    expect(heidenhain.ncProgram).toContain('RL F1800');
    expect(heidenhain.ncProgram).toContain('M129');
  });

  it('automatically lifts rapid approach/retract steps over BVH clamps and blocks cutting intrusion into protected bodies', () => {
    const op = makeSampleOperation();
    const approachPt = op.trajectory[0]!; // z = 60

    // Upínka zasahuje do Z=60 při započtení R=5 + clearance=2 -> musí být zvednuta
    const lifted = postProcessFiveAxisOperationFromBvh({
      dialect: 'fanuc_31i',
      operation: op,
      tool: {
        toolNumber: 1,
        lengthOffsetRegister: 1,
        radiusOffsetRegister: 1,
        toolRadiusMm: 5,
        spindleRpm: 16000,
        compMode: 'controller_g41',
      },
      bvhObstacles: [
        {
          id: 'clamp-front',
          kind: 'clamp',
          aabb: {
            min: [approachPt.xMm - 10, approachPt.yMm - 10, 54],
            max: [approachPt.xMm + 10, approachPt.yMm + 10, 58],
          },
        },
      ],
    });
    expect(lifted.safe).toBe(true);
    expect(lifted.autoLiftedStepCount).toBe(1);
    expect(lifted.waypoints[0]!.adjustedForBvhClearance).toBe(true);
    expect(lifted.waypoints[0]!.zMm).toBeGreaterThan(approachPt.zMm);

    // Sousední profil zasahující do řezné dráhy musí export zablokovat
    const cutPt = op.trajectory[2]!;
    const blocked = postProcessFiveAxisOperationFromBvh({
      dialect: 'iso_generic',
      operation: op,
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
            min: [cutPt.xMm - 5, cutPt.yMm - 5, cutPt.zMm - 5],
            max: [cutPt.xMm + 5, cutPt.yMm + 5, cutPt.zMm + 5],
          },
        },
      ],
    });
    expect(blocked.safe).toBe(false);
    expect(blocked.violations.length).toBeGreaterThan(0);
    expect(blocked.violations[0]!.obstacleId).toBe('adjacent-mullion');
    // Geometric pre-offset shifted XY coordinates cleanly
    expect(blocked.waypoints[2]!.xMm !== cutPt.xMm || blocked.waypoints[2]!.yMm !== cutPt.yMm).toBe(true);
  });
});
