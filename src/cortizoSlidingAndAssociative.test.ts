import { describe, expect, it } from 'vitest';
import {
  createCortizoAssociativeDagSession,
  updateCortizoAssemblyAndPropagate,
} from './app/cortizoSlidingDagIntegration';
import {
  computeCrossSectionThermalMatrix,
  isValidatedCortizoDagProfile,
  registerCortizoSystemProfilesForDag,
} from './data/cortizo';
import {
  evaluateAngularJointTolerances,
  solveLinearSlidingKinematics,
} from './extensions/assembly';

describe('Cortizo COR 2000 / Corredera / Vision / 4200 — kinematický posuv, dorazy, úhlové vazby a asociativní moduly', () => {
  it('registruje systémy COR 2000, COR 2000 Corredera, COR Vision a COR 4200 do DAG solveru včetně tepelných matic průřezu', () => {
    const registry = registerCortizoSystemProfilesForDag();
    expect(Object.keys(registry)).toEqual([
      'COR-2000',
      'COR-2000-CORREDERA',
      'COR-VISION',
      'COR-4200',
    ]);

    for (const entry of Object.values(registry)) {
      expect(isValidatedCortizoDagProfile(entry.dagProfile)).toBe(true);
      expect(entry.crossSectionMatrix.inertiaIxMm4).toBeGreaterThan(0);
      expect(entry.crossSectionMatrix.inertiaIyMm4).toBeGreaterThan(0);
    }

    expect(registry['COR-2000-CORREDERA'].slidingSpec.supportsLinearSlide).toBe(true);
    expect(registry['COR-VISION'].dagProfile.hasThermalBreak).toBe(true);
    expect(registry['COR-4200'].dagProfile.hasThermalBreak).toBe(true);

    // Ověření tepelné dilatace a teplotní korekce matice průřezu pro COR Vision
    const cold = computeCrossSectionThermalMatrix(registry['COR-VISION'], 3000, 0);
    const hot = computeCrossSectionThermalMatrix(registry['COR-VISION'], 3000, 40);
    expect(cold.linearThermalDilationMm).toBe(0);
    expect(hot.linearThermalDilationMm).toBeGreaterThan(2.5);
    expect(hot.effectiveInertiaIxMm4).toBeGreaterThan(cold.effectiveInertiaIxMm4);
    expect(hot.thermallyAdjustedClearanceMm).toBeLessThan(cold.thermallyAdjustedClearanceMm);
    expect(hot.effectiveYoungsModulusMPa).toBeLessThan(cold.effectiveYoungsModulusMPa);
  });

  it('řeší lineární posuvný uzel COR 2000 Corredera / COR Vision včetně koncových dorazů a tepelné korekce dráhy', () => {
    const normalSlide = solveLinearSlidingKinematics({
      systemKey: 'COR-2000-CORREDERA',
      sashId: 'sash-corredera-1',
      trackAxis: 'x',
      trackLengthMm: 2400,
      sashWidthMm: 1200,
      sashWeightKg: 95,
      requestedDisplacementMm: 450,
      deltaTempC: 15,
    });

    expect(normalSlide.hitMinStop).toBe(false);
    expect(normalSlide.hitMaxStop).toBe(false);
    expect(normalSlide.clampedDisplacementMm).toBe(450);
    expect(normalSlide.endStopReactionForceN).toBe(0);
    expect(normalSlide.rollingFrictionForceN).toBeGreaterThan(0);
    expect(normalSlide.worldMatrix[3]).toBe(450);

    // Přejetí za maximální doraz při vysoké teplotě vyvolá reakční sílu dorazu a omezí posun
    const hotStopSlide = solveLinearSlidingKinematics({
      systemKey: 'COR-4200',
      sashId: 'sash-4200-1',
      trackAxis: 'x',
      trackLengthMm: 2400,
      sashWidthMm: 1200,
      sashWeightKg: 110,
      requestedDisplacementMm: 1500,
      deltaTempC: 45,
      endStopStiffnessNPerMm: 150,
    });

    expect(hotStopSlide.hitMaxStop).toBe(true);
    expect(hotStopSlide.clampedDisplacementMm).toBe(hotStopSlide.thermallyAdjustedMaxTravelMm);
    expect(hotStopSlide.thermallyAdjustedMaxTravelMm).toBeLessThan(hotStopSlide.maxTravelMm);
    expect(hotStopSlide.endStopReactionForceN).toBeGreaterThan(0);
    expect(hotStopSlide.worldMatrix[3]).toBe(hotStopSlide.thermallyAdjustedMaxTravelMm);

    // Otvíravý COR-2000 bez kolejnice odmítne lineární posuvný uzel
    expect(() =>
      solveLinearSlidingKinematics({
        systemKey: 'COR-2000',
        sashId: 'invalid-slide',
        trackAxis: 'x',
        trackLengthMm: 1200,
        sashWidthMm: 600,
        requestedDisplacementMm: 100,
        deltaTempC: 0,
      }),
    ).toThrow(/nepodporuje lineární posuvný uzel/i);
  });

  it('vyhodnocuje geometrické tolerance úhlových vazeb i při šikmých a arkýřových úhlech', () => {
    const evals = evaluateAngularJointTolerances(
      [
        {
          jointId: 'bay-135-ok',
          segmentAId: 'frame-front',
          segmentBId: 'frame-wing',
          nominalAngleDeg: 135,
          solvedAngleDeg: 135.08,
          toleranceDeg: 0.25,
          profileDepthMm: 82,
          segmentLengthMm: 1800,
        },
        {
          jointId: 'gable-60-bad',
          segmentAId: 'frame-left',
          segmentBId: 'gable-top',
          nominalAngleDeg: 60,
          solvedAngleDeg: 60.85,
          toleranceDeg: 0.2,
          profileDepthMm: 116,
          segmentLengthMm: 2200,
        },
      ],
      30,
    );

    expect(evals[0]!.sawMiterBevelDeg).toBe(67.5);
    expect(evals[0]!.withinGeometricTolerance).toBe(true);
    expect(evals[0]!.thermalExpansionMm).toBeGreaterThan(1);

    expect(evals[1]!.sawMiterBevelDeg).toBe(30);
    expect(evals[1]!.withinGeometricTolerance).toBe(false);
    expect(evals[1]!.miterTipGapMm).toBeGreaterThan(0.35);
  });

  it('váže asociativní moduly (rám, nadsvětlík, dveře, práh, těsnící gumy) na hlavní uzel v DAG a automaticky přepočítá kusovník, CAM i termomechaniku', async () => {
    const init = await createCortizoAssociativeDagSession({
      systemKey: 'COR-2000-CORREDERA',
      widthMm: 2200,
      heightMm: 2500,
      deltaTempC: 20,
      windPressurePa: 1200,
      requestedSlideMm: 600,
      includeDoor: true,
      includeFanlight: true,
      fanlightHeightMm: 450,
      includeThreshold: true,
      gasketSystem: 'stepped-epdm-dual',
    });

    expect(init.evaluation.modules.map((m: { kind: string }) => m.kind)).toEqual(
      expect.arrayContaining([
        'frame',
        'threshold',
        'fanlight',
        'door',
        'sliding-sash',
        'stepped-gasket',
      ]),
    );
    expect(init.evaluation.slidingKinematics).not.toBeNull();
    expect(init.evaluation.allAngularTolerancesMet).toBe(true);

    const bomMassBefore = init.evaluation.thermomechanical.totalAssemblyMassKg;
    const gasketLenBefore = init.evaluation.thermomechanical.totalGasketLengthMm;

    // Zvětšení rozměrů, teploty a přepnutí na COR Vision v DAG
    const updated = await updateCortizoAssemblyAndPropagate(
      init.session,
      {
        systemKey: 'COR-VISION',
        widthMm: 3400,
        heightMm: 2800,
        deltaTempC: 35,
        gasketSystem: 'triple-epdm-acoustic',
      },
      [
        {
          jointId: 'complex-gable-corner',
          segmentAId: 'mod-frame-horiz',
          segmentBId: 'mod-frame-vert',
          nominalAngleDeg: 75,
          solvedAngleDeg: 75.05,
          toleranceDeg: 0.2,
          profileDepthMm: 116,
          segmentLengthMm: 2800,
        },
      ],
    );

    expect(updated.staledNodeIds).toEqual(
      expect.arrayContaining([
        'result-associative-bom',
        'result-cam-milling',
        'result-thermomechanical-kinematics',
      ]),
    );
    expect(updated.computedNodeIds).toEqual(
      expect.arrayContaining([
        'result-associative-bom',
        'result-cam-milling',
        'result-thermomechanical-kinematics',
      ]),
    );
    expect(updated.revision.nodeStatuses['result-associative-bom']).toBe('current');
    expect(updated.revision.nodeStatuses['result-cam-milling']).toBe('current');
    expect(updated.revision.nodeStatuses['result-thermomechanical-kinematics']).toBe('current');

    // Kusovník, těsnění i termomechanika se okamžitě přepočítaly na nové rozměry a systém COR Vision
    expect(updated.evaluation.thermomechanical.totalAssemblyMassKg).toBeGreaterThan(bomMassBefore);
    expect(updated.evaluation.thermomechanical.totalGasketLengthMm).toBeGreaterThan(gasketLenBefore);
    expect(updated.evaluation.thermomechanical.effectiveUfWPerM2K).toBeLessThan(2.0);
    expect(updated.evaluation.thermomechanical.crossSectionThermalState.linearThermalDilationMm).toBeGreaterThan(2.5);
    expect(updated.evaluation.allAngularTolerancesMet).toBe(true);
    expect(updated.evaluation.angularEvaluations[0]!.sawMiterBevelDeg).toBe(37.5);
    expect(updated.evaluation.millingOperations.length).toBeGreaterThanOrEqual(6);
    expect(updated.evaluation.totalCamCycleSec).toBeGreaterThan(0);
    expect(updated.evaluation.millingOperations.some((op: { xMm: number }) => op.xMm > 1500)).toBe(true);
  });
});
