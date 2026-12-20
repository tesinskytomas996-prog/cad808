import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EPDM_GASKET,
  DEFAULT_PA66_THERMAL_BREAK,
  solveCoupledStiffnessWithTolerances,
} from './extensions/assembly';
import {
  evaluateNonlinearBilinearStress,
  generateFiveAxisJointNcProgram,
  generateFiveAxisToleranceSpec,
  postProcessHybridManufacturingGcode,
  runSimplifiedSimpTopology,
  validateNcAgainstProfileBvhAsync,
} from './extensions/manufacturing';

describe('coupled stiffness, 5-axis joint NC + coating BVH validation & ecosystem extensions', () => {
  it('řeší matici tuhosti s tepelným mostem a elastickým těsněním a zachytí překročení tolerance', () => {
    const ok = solveCoupledStiffnessWithTolerances({
      profileLengthMm: 1200,
      profileAreaMm2: 520,
      nodalLoadsN: [35, 0],
      thermalBreak: DEFAULT_PA66_THERMAL_BREAK,
      gasket: DEFAULT_EPDM_GASKET,
    });
    expect(ok.stiffnessMatrixNPerMm[0][0]).toBeCloseTo(895, 1);
    expect(ok.withinTolerance).toBe(true);
    expect(ok.thermalBreakWithinTolerance).toBe(true);
    expect(ok.gasketWithinElasticRange).toBe(true);

    const overload = solveCoupledStiffnessWithTolerances({
      profileLengthMm: 1200,
      profileAreaMm2: 520,
      nodalLoadsN: [650, 0],
      thermalBreak: DEFAULT_PA66_THERMAL_BREAK,
      gasket: DEFAULT_EPDM_GASKET,
    });
    expect(overload.withinTolerance).toBe(false);
    expect(overload.diagnostics_cs.length).toBeGreaterThan(0);
  });

  it('generuje automatické tolerance a 5-osý NC/G-kód pro miter spoj s kompenzací laku', () => {
    const tol = generateFiveAxisToleranceSpec(60, 'fine', 100);
    expect(tol.coatingAllowanceMm).toBeCloseTo(0.2, 3);
    expect(tol.angleToleranceDeg).toBeLessThan(0.15);

    const prog = generateFiveAxisJointNcProgram({
      jointId: 'J_TL_45',
      profileCode: 'C4600',
      kind: 'miter_45',
      intersectionAngleDeg: 90,
      sectionWidthMm: 60,
      sectionHeightMm: 45,
      targetCutDepthMm: 30,
      nodePositionMm: [0, 0, 0],
      coatingThicknessUm: 80,
      toleranceClass: 'medium',
      toolDiameterMm: 10,
    });
    expect(prog.gcode).toContain('JOINT J_TL_45');
    expect(prog.gcode).toContain('COATING_COMP=0.16mm');
    expect(prog.gcode).toContain('A45.00 C45.00');
    expect(prog.compensatedCutOffsetMm).toBeCloseTo(5.16, 2);
  });

  it('asynchronně validuje NC/G-kód proti BVH obálkám profilů a zachytí narušení těla i laku', async () => {
    const envelopes = [
      {
        componentId: 'frame_left',
        profileCode: 'C4600',
        min: [0, 0, 0] as const,
        max: [60, 100, 45] as const,
        protectBodyIntegrity: true,
      },
    ];

    const gcode = [
      'G0 X-20 Y50 Z80',
      'G1 X25 Y50 Z20', // hluboko uvnitř těla profilu -> PROFILE_BODY_INTRUSION
    ].join('\n');

    const report = await validateNcAgainstProfileBvhAsync(gcode, envelopes, {
      coatingThicknessMm: 0.1,
      allowedCutPenetrationMm: 1.0,
      toolRadiusMm: 5,
      chunkSize: 1,
    });
    expect(report.safe).toBe(false);
    expect(report.violations.some((v) => v.kind === 'PROFILE_BODY_INTRUSION')).toBe(true);

    // Dotyk jen do ochranné vrstvy laku -> COATING_GOUGE
    const coatGouge = await validateNcAgainstProfileBvhAsync(
      [{ lineOrOpId: 'L1', kind: 'cut', x: -5.05, y: 50, z: 20, aDeg: 0, cDeg: 0 }],
      envelopes,
      { coatingThicknessMm: 0.2, allowedCutPenetrationMm: 0.05, toolRadiusMm: 5 },
    );
    expect(coatGouge.safe).toBe(false);
    expect(coatGouge.violations[0]?.kind).toBe('COATING_GOUGE');
  });

  it('poskytuje funkční 2D SIMP topologickou optimalizaci, nelineární model materiálu a hybridní postprocesor', () => {
    const topo = runSimplifiedSimpTopology({
      cols: 12,
      rows: 6,
      volumeFraction: 0.45,
      iterations: 6,
    });
    expect(topo.densities.length).toBe(72);
    expect(topo.weightSavingPct).toBeGreaterThan(30);
    expect(topo.retainedSolidCells).toBeGreaterThan(0);

    const elastic = evaluateNonlinearBilinearStress(0.001);
    expect(elastic.yielded).toBe(false);
    expect(elastic.stressMPa).toBeCloseTo(69, 1);

    const plastic = evaluateNonlinearBilinearStress(0.005);
    expect(plastic.yielded).toBe(true);
    expect(plastic.plasticStrain).toBeGreaterThan(0);
    expect(plastic.stressMPa).toBeGreaterThan(110);

    const hybrid = postProcessHybridManufacturingGcode({
      jobName: 'Rohovnik_Hybrid',
      layerPoints: [
        [0, 0, 0],
        [40, 0, 0],
        [40, 20, 0.4],
      ],
    });
    expect(hybrid).toContain('T1 M6');
    expect(hybrid).toContain('T2 M6');
    expect(hybrid).toContain('E');
  });
});
