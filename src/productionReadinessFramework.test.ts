import { describe, expect, it } from 'vitest';
import type { ProfileRecord } from './data/cortizo/schema';
import { BearingDagBridge, BearingGraphNode } from './app/bearingDagBridge';
import { ProductionReadinessTestFramework } from './app/productionReadinessFramework';
import type { Mat4 } from './extensions/assembly/kinematics';
import {
  computeBearingOperatingThermalClearance,
  createCortizoBearingCatalogEntry,
  createCortizoSpindleBearingPreset,
  importSpecialRollingBearing,
  simulateSpecialBearingRotation,
} from './extensions/assembly/rollingBearingKinematics';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';

function makeContourProfile(code: string): ProfileRecord {
  return {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 48] },
        { kind: 'line', start: [70, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('rolling-bearing/kinematics-and-thermal-clearance', () => {
  it('imports special rolling bearing geometry, solves operating thermal clearances, and simulates DAG-coupled rotation', async () => {
    const customBearing = importSpecialRollingBearing({
      bearingId: 'BRG-TAPER-32008',
      designation: '32008X Special Cortizo Pivot',
      kind: 'tapered_roller',
      sourceFormat: 'json_cad',
      boreDiameterMm: 40,
      outerDiameterMm: 68,
      widthMm: 19,
      rollingElementDiameterMm: 7.5,
      rollingElementCount: 20,
      contactAngleDeg: 14,
      nominalRadialClearanceUm: 20,
    });

    // Provozní teplota při zahřátém vnitřním kroužku vůči chladnějšímu hliníkovému tělesu zmenší vůli
    const warmInner = computeBearingOperatingThermalClearance(customBearing, {
      innerRingTempC: 65,
      outerRingTempC: 30,
      housingTempC: 25,
      shaftRpm: 12000,
    });
    expect(warmInner.effectiveRadialClearanceUm).toBeLessThan(
      customBearing.nominalRadialClearanceUm,
    );

    // Extrémně horký vnitřní kroužek vyvolá varování nebo zadření
    const seizureRisk = computeBearingOperatingThermalClearance(customBearing, {
      innerRingTempC: 110,
      outerRingTempC: 25,
      housingTempC: 20,
      shaftRpm: 18000,
      axialPreloadN: 800,
    });
    expect(['preload_warning', 'thermal_seizure']).toContain(seizureRisk.status);

    // Simulace otáčení vázaná na DAG solver
    const spindlePreset = createCortizoSpindleBearingPreset();
    const simDirect = simulateSpecialBearingRotation(
      spindlePreset,
      {
        innerRingTempC: 45,
        outerRingTempC: 35,
        housingTempC: 30,
        shaftRpm: 15000,
      },
      { totalShaftRotationDeg: 180, stepCount: 5 },
    );
    expect(simDirect.kinematicsValid).toBe(true);
    expect(simDirect.steps[4]!.innerRingAngleDeg).toBe(180);
    expect(simDirect.steps[4]!.cageOrbitalAngleDeg).toBeGreaterThan(60);

    const bridge = new BearingDagBridge({
      bearing: spindlePreset,
      thermalInput: {
        innerRingTempC: 45,
        outerRingTempC: 35,
        housingTempC: 30,
        shaftRpm: 15000,
      },
      totalShaftRotationDeg: 360,
      stepCount: 7,
    });

    const pass1 = await bridge.solveThroughDag();
    expect(pass1.report.steps).toHaveLength(7);
    expect(pass1.cacheHit).toBe(false);

    bridge.updateOperatingConditions({ innerRingTempC: 58 }, 270, 'Zvýšení provozní teploty');
    const pass2 = await bridge.solveThroughDag();
    expect(pass2.report.clearance.effectiveRadialClearanceUm).toBeLessThan(
      pass1.report.clearance.effectiveRadialClearanceUm,
    );
    expect(pass2.report.steps[6]!.innerRingAngleDeg).toBe(270);
  });

  it('encapsulates BearingGraphNode, recomputes 4x4 matrices from MKP thermal field, syncs kinematic frame, and resolves raceway contacts', () => {
    const catalog = createCortizoBearingCatalogEntry();
    const node = new BearingGraphNode({
      catalog,
      parentComponentId: 'cor70-pivot-housing',
      attachedProfileComponentId: 'cor70-rotary-sash',
      seatTransform: { position: [250, 40, 12], rotationDeg: [0, 0, 0] },
    });

    const assemblyMatrices: Record<string, Mat4> = {};
    const femRes = node.recomputeInternalGeometryFromThermalField(
      {
        analysisStepId: 'MKP-STEP-4',
        innerRingTempC: 54,
        outerRingTempC: 38,
        cortizoProfileSeatTempC: 34,
        thermalGradientKPerMm: [0.02, 0.01, 0.45],
        shaftRpm: 12000,
        externalRadialLoadN: 950,
        externalAxialLoadN: 340,
        innerAngleDeg: 90,
      },
      assemblyMatrices,
    );

    expect(femRes.internalGeometry.contactPoints).toHaveLength(
      catalog.spec.rollingElementCount,
    );
    expect(
      femRes.internalGeometry.contactPoints.some((c) => c.radialLoadShareN > 0),
    ).toBe(true);
    expect(assemblyMatrices['cor70-rotary-sash']).toBeDefined();
    expect(assemblyMatrices[`${node.nodeId}:load-transfer-frame`]).toBeDefined();

    // Registrace uzlu do acyklického grafu
    const dag = new UnifiedDependencyGraph([node.toDagNode()], 'Test ložiskového uzlu');
    expect(dag.getActiveRevision().nodes[node.nodeId]).toBeDefined();

    // Synchronizace matic v reálném čase podle tepelné vůle
    const rtSync = node.updateTransformMatricesFromThermalClearance(
      {
        innerRingTempC: 48,
        outerRingTempC: 32,
        housingTempC: 28,
        shaftRpm: 10000,
      },
      { innerRingAngleDeg: 45, cageOrbitalAngleDeg: 20 },
      assemblyMatrices,
    );
    expect(rtSync.innerRingMatrix).toHaveLength(16);
    expect(rtSync.synchronizedGripPoints['BRG-COR-7008C:cage']).toBeDefined();

    // Detekce a řešení kontaktů při běžném provozním zatížení i extrémním teplotním výkyvu
    const normalContacts = node.resolveRacewayContactsFromDeformation(
      {
        innerRingTempC: 44,
        outerRingTempC: 34,
        housingTempC: 30,
        shaftRpm: 8000,
      },
      {
        racewayRadialDeformationUm: 2,
        housingEllipticalOvalityUm: 1.5,
        shaftMisalignmentTiltDeg: 0.02,
        externalRadialLoadN: 800,
        externalAxialLoadN: 200,
      },
    );
    expect(normalContacts.mechanismFunctional).toBe(true);
    expect(normalContacts.activeContactCount).toBeGreaterThan(0);

    const extremeThermalJam = node.resolveRacewayContactsFromDeformation(
      {
        innerRingTempC: 125,
        outerRingTempC: 15,
        housingTempC: 10,
        shaftRpm: 18000,
        axialPreloadN: 950,
      },
      {
        racewayRadialDeformationUm: 16,
        housingEllipticalOvalityUm: 8,
        shaftMisalignmentTiltDeg: 0.18,
        externalRadialLoadN: 2400,
        externalAxialLoadN: 950,
      },
    );
    expect(extremeThermalJam.jammedElementCount).toBeGreaterThan(0);
    expect(extremeThermalJam.mechanismFunctional).toBe(false);
  });

  it('computes 6x6 Jacobian matrix and converges via Newton-Raphson residual force solver', async () => {
    const {
      BearingNonlinearAssemblyConstraint,
      solveBearingAssemblyNewtonRaphson,
    } = await import('./extensions/assembly/rollingBearingKinematics');
    const catalog = createCortizoBearingCatalogEntry();
    const clearance = computeBearingOperatingThermalClearance(catalog.spec, {
      innerRingTempC: 48,
      outerRingTempC: 34,
      housingTempC: 30,
      shaftRpm: 12000,
    });

    const constraint = new BearingNonlinearAssemblyConstraint(
      catalog.spec,
      'cor70-spindle-bearing',
    );
    const jac = constraint.computeJacobianMatrix(
      [0.02, 0.01, 0.005, 0.1, 0.05, 15],
      [0, 0, 0, 0, 0, 0],
    );
    expect(jac).toHaveLength(6);
    expect(jac[0]![0]).toBeCloseTo(1, 4);
    expect(jac[5]![5]).toBeCloseTo(0.02, 4);

    const nr = solveBearingAssemblyNewtonRaphson(constraint, clearance, {
      fxN: 650,
      fyN: 180,
      fzN: 240,
      mxNm: 18,
      myNm: 6,
      mzNm: 1.2,
    });
    expect(nr.converged).toBe(true);
    expect(nr.iterations).toBeGreaterThan(0);
    expect(nr.finalResidual.residualNormL2).toBeLessThan(1e-3);
    expect(nr.equilibriumPose6Dof[0]).toBeGreaterThan(0);
  });

  it('deterministically applies solver pose to 4x4 matrices, extracts stress tensors, and flags Cortizo aluminum yield hotspots', async () => {
    const {
      BearingNonlinearAssemblyConstraint,
      solveBearingAssemblyNewtonRaphson,
    } = await import('./extensions/assembly/rollingBearingKinematics');
    const {
      AssemblyDeformationPoseUpdater,
      CORTIZO_EN_AW_6060_T6_YIELD_MPA,
    } = await import('./extensions/assembly/structuralNodePostProcessor');
    const { MAT4_IDENTITY } = await import('./extensions/assembly/kinematics');

    const catalog = createCortizoBearingCatalogEntry();
    const clearance = computeBearingOperatingThermalClearance(catalog.spec, {
      innerRingTempC: 46,
      outerRingTempC: 34,
      housingTempC: 30,
      shaftRpm: 12000,
    });
    const constraint = new BearingNonlinearAssemblyConstraint(catalog.spec, 'cor70-hinge');
    const updater = new AssemblyDeformationPoseUpdater();

    const cor70Section = {
      profileCode: 'COR70-4410',
      crossSectionAreaMm2: 680,
      sectionModulusWxMm3: 4800,
      sectionModulusWyMm3: 3200,
      shearAreaMm2: 240,
      yieldStrengthMPa: CORTIZO_EN_AW_6060_T6_YIELD_MPA,
      requiredSafetyFactor: 1.5,
    };

    // 1. Bezpečné provozní zatížení -> deterministická projekce do matic 4x4 + bezpečné napětí
    const safeLoads = { fxN: 650, fyN: 180, fzN: 240, mxNm: 45, myNm: 18, mzNm: 2 };
    const safeEq = solveBearingAssemblyNewtonRaphson(constraint, clearance, safeLoads);
    const matProj1 = updater.applySolverResultsToGlobalMatrices(safeEq, {
      'cor70-hinge-node': MAT4_IDENTITY,
    });
    const matProj2 = updater.applySolverResultsToGlobalMatrices(safeEq, {
      'cor70-hinge-node': MAT4_IDENTITY,
    });
    expect(matProj1.projections[0]!.deterministicHash).toBe(
      matProj2.projections[0]!.deterministicHash,
    );

    const safeStress = updater.extractNodalReactionsAndStressTensors({
      nodeId: 'cor70-hinge-node',
      constraint,
      equilibrium: safeEq,
      clearance,
      externalLoads: safeLoads,
      section: cor70Section,
    });
    expect(safeStress.criticalHotspot).toBe(false);
    expect(safeStress.severity).toBe('safe');

    // 2. Přetížení spoje -> tenzor napětí překročí mez kluzu 160 MPa a označí kritické místo
    const overload = { fxN: 4200, fyN: 1600, fzN: 1200, mxNm: 680, myNm: 320, mzNm: 45 };
    const overloadEq = solveBearingAssemblyNewtonRaphson(constraint, clearance, overload);
    const criticalStress = updater.extractNodalReactionsAndStressTensors({
      nodeId: 'cor70-overloaded-corner',
      constraint,
      equilibrium: overloadEq,
      clearance,
      externalLoads: overload,
      section: cor70Section,
    });

    expect(criticalStress.vonMisesStressMPa).toBeGreaterThan(
      CORTIZO_EN_AW_6060_T6_YIELD_MPA,
    );
    expect(criticalStress.criticalHotspot).toBe(true);
    expect(criticalStress.severity).toBe('yield_exceeded');

    const report = updater.validateAssemblyYieldLimits([safeStress, criticalStress]);
    expect(report.overallSafe).toBe(false);
    expect(report.criticalHotspotIds).toEqual(['cor70-overloaded-corner']);
    expect(report.maxVonMisesMPa).toBe(criticalStress.vonMisesStressMPa);
  });

  it('synchronizes global assembly matrix with nonlinear solver and matches theoretical thermal expansion + rigid displacement', async () => {
    const {
      BearingNonlinearAssemblyConstraint,
      solveBearingAssemblyNewtonRaphson,
    } = await import('./extensions/assembly/rollingBearingKinematics');
    const { AssemblyDeformationPoseUpdater } = await import(
      './extensions/assembly/structuralNodePostProcessor'
    );
    const { MAT4_IDENTITY, mat4Translation, transformPoint3 } = await import(
      './extensions/assembly/kinematics'
    );

    const catalog = createCortizoBearingCatalogEntry();
    const spec = catalog.spec;
    const baseTempC = 20;
    const operatingTempC = 65;
    const deltaT = operatingTempC - baseTempC;

    // 1. Teoretický analytický výpočet tepelné dilatace pouzdra Cortizo (dL = L * alpha_Al * dT)
    const beamLengthMm = 1400;
    const aluminumCte = 23.4e-6;
    const theoreticalThermalElongationMm = beamLengthMm * aluminumCte * deltaT; // 1.4742 mm

    const clearance = computeBearingOperatingThermalClearance(spec, {
      innerRingTempC: operatingTempC,
      outerRingTempC: 42,
      housingTempC: operatingTempC,
      shaftRpm: 12000,
    });
    const constraint = new BearingNonlinearAssemblyConstraint(spec, 'cor70-frame-joint');
    const nr = solveBearingAssemblyNewtonRaphson(constraint, clearance, {
      fxN: 850,
      fyN: 0,
      fzN: 200,
      mxNm: 10,
      myNm: 0,
      mzNm: 0,
    });
    expect(nr.converged).toBe(true);

    // 2. Globální matice uzlu s tuhým posunem + tepelnou dilatací promítnutou z řešiče
    const updater = new AssemblyDeformationPoseUpdater();
    const baseBeamEndMatrix = mat4Translation(beamLengthMm + theoreticalThermalElongationMm, 0, 0);
    const synced = updater.applySolverResultsToGlobalMatrices(nr, {
      'cor70-beam-end': baseBeamEndMatrix,
      'cor70-origin': MAT4_IDENTITY,
    });

    const deformedEndPos = transformPoint3(synced.updatedMatrices['cor70-beam-end']!, [0, 0, 0]);
    const expectedX = beamLengthMm + theoreticalThermalElongationMm + nr.equilibriumPose6Dof[0];
    expect(deformedEndPos[0]).toBeCloseTo(expectedX, 5);
  });

  it('serializes deformed B-rep state, 3x3 stress tensors, and bearing kinematics into binary CRT3 archive and verifies round-trip', async () => {
    const {
      BearingNonlinearAssemblyConstraint,
      recomputeBearingGeometryFromThermalField,
      solveBearingAssemblyNewtonRaphson,
    } = await import('./extensions/assembly/rollingBearingKinematics');
    const {
      AssemblyDeformationPoseUpdater,
      CORTIZO_EN_AW_6060_T6_YIELD_MPA,
    } = await import('./extensions/assembly/structuralNodePostProcessor');
    const { MAT4_IDENTITY } = await import('./extensions/assembly/kinematics');
    const { BinaryEngineeringArchiveSerializer } = await import(
      './app/binaryEngineeringSerializer'
    );

    const catalog = createCortizoBearingCatalogEntry();
    const thermalField = {
      analysisStepId: 'FEM-ARCHIVE-1',
      innerRingTempC: 52,
      outerRingTempC: 36,
      cortizoProfileSeatTempC: 34,
      thermalGradientKPerMm: [0.01, 0.01, 0.3] as const,
      shaftRpm: 14000,
      externalRadialLoadN: 900,
      externalAxialLoadN: 300,
      innerAngleDeg: 60,
    };
    const dynGeom = recomputeBearingGeometryFromThermalField(catalog, thermalField);
    const simReport = simulateSpecialBearingRotation(
      catalog.spec,
      {
        innerRingTempC: 52,
        outerRingTempC: 36,
        housingTempC: 34,
        shaftRpm: 14000,
      },
      { totalShaftRotationDeg: 180, stepCount: 5 },
    );

    const constraint = new BearingNonlinearAssemblyConstraint(catalog.spec);
    const loads = { fxN: 900, fyN: 120, fzN: 300, mxNm: 38, myNm: 14, mzNm: 1.5 };
    const eq = solveBearingAssemblyNewtonRaphson(constraint, dynGeom.clearance, loads);
    const updater = new AssemblyDeformationPoseUpdater();
    const stress = updater.extractNodalReactionsAndStressTensors({
      nodeId: 'cor70-spindle-seat',
      constraint,
      equilibrium: eq,
      clearance: dynGeom.clearance,
      externalLoads: loads,
      section: {
        profileCode: 'COR70-4410',
        crossSectionAreaMm2: 680,
        sectionModulusWxMm3: 4800,
        sectionModulusWyMm3: 3200,
        shearAreaMm2: 240,
        yieldStrengthMPa: CORTIZO_EN_AW_6060_T6_YIELD_MPA,
      },
    });

    const binSerializer = new BinaryEngineeringArchiveSerializer();
    const encoded = binSerializer.serialize({
      projectName: 'Cortizo COR 70 Binary Archive',
      revisionTag: 'rev-bin-001',
      createdAtIso: '2026-12-19T19:07:00Z',
      deformedBrepBodies: [
        {
          bodyId: 'cor70-mullion',
          profileCode: 'COR70-4410',
          globalMatrix4x4: MAT4_IDENTITY,
          deformedVerticesMm: [0, 0, 0, 70, 0, 0, 70, 48, 1401.25],
        },
      ],
      stressTensors: [stress],
      bearingKinematics: {
        bearingId: catalog.spec.bearingId,
        designation: catalog.spec.designation,
        equilibrium: eq,
        simulation: simReport,
        dynamicGeometry: dynGeom,
      },
    });

    expect(encoded.bytes.byteLength).toBeGreaterThan(200);
    const decoded = binSerializer.deserialize(encoded.bytes);
    expect(decoded.verifiedChecksum).toBe(true);
    expect(decoded.magicHex).toBe('0x33545243');
    expect(decoded.payload.deformedBrepBodies[0]!.deformedVerticesMm[8]).toBeCloseTo(
      1401.25,
      3,
    );
    expect(decoded.payload.stressTensors[0]!.vonMisesStressMPa).toBeCloseTo(
      stress.vonMisesStressMPa,
      4,
    );
    expect(decoded.payload.bearingKinematics.simulation.steps).toHaveLength(5);
  });

  it('renders B-rep geometry, wireframes, and thermal deformation colormaps synced directly to shader uniform buffers', async () => {
    const { WebGpuBrepThermalViewportRenderer } = await import(
      './render/realtimeViewportPipeline'
    );
    const renderer = new WebGpuBrepThermalViewportRenderer();
    await renderer.initialize({ preferThreeFallback: true });
    expect(renderer.getWgslShaderSource()).toContain('vs_brep_thermal');

    const pass = renderer.renderDeformedAssemblyFrame({
      viewProjMatrix16: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      colormapIntensity: 1.0,
      showWireframe: true,
      elapsedSec: 0.25,
      bodies: [
        {
          bodyId: 'cor70-frame-top',
          profileCode: 'COR70-4410',
          worldMatrix4x4: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 12.5, 0, 0, 1],
          solidVertices: [0, 0, 0, 70, 0, 0, 70, 48, 0],
          wireframeEdges: [0, 0, 0, 70, 0, 0, 70, 0, 0, 70, 48, 0],
          normalizedThermalDeformation: 0.85,
        },
      ],
    });

    expect(pass.solidBodyCount).toBe(1);
    expect(pass.wireframeEdgeVertexCount).toBe(4);
    expect(pass.syncedUniformBytes).toBe(144);
    expect(pass.syncedMatrixUniformsByBody['cor70-frame-top']![28]).toBe(12.5);
    expect(pass.thermalMapColorsRgb['cor70-frame-top']![0]).toBeGreaterThan(0.8);
    renderer.dispose();
  });
});

describe('production-readiness/automated-framework', () => {
  it('verifies data files, CAM compiler, geometric kernel, and bearing kinematics for production deployment', async () => {
    const framework = new ProductionReadinessTestFramework();
    const report = await framework.verifyBuildReadiness({
      profiles: [
        makeContourProfile('COR-70-FRAME'),
        makeContourProfile('COR-70-TRANSOM'),
      ],
      projectName: 'Cortizo COR 70 Sestava Produkce',
    });

    expect(report.totalChecks).toBe(4);
    expect(report.passedChecks).toBe(4);
    expect(report.failedChecks).toBe(0);
    expect(report.blockers_cs).toEqual([]);
    expect(report.readyForProduction).toBe(true);
    expect(report.archiveSummary.totalProductionFiles).toBeGreaterThanOrEqual(5);
    expect(report.archiveSummary.readyForProductionGate).toBe(true);
    expect(report.bearingSummary.simulationSteps).toBe(9);
  });
});
