import type { ProfileRecord } from '../data/cortizo/schema';
import {
  createCortizoSpindleBearingPreset,
  type BearingRotationSimulationReport,
} from '../extensions/assembly/rollingBearingKinematics';
import {
  buildFiveAxisMiterOperationFromBoundary,
  CncHardwareAbstractionLayer,
  CortizoThermalAndGasketToleranceValidator,
  createCortizoTwinObstaclesPreset,
  fiveAxisOperationToSteps,
  NcPathTransformer,
  runMultiAxisDigitalTwinCheck,
} from '../extensions/manufacturing';
import { BearingDagBridge } from './bearingDagBridge';
import {
  exportCompleteAssemblyManufacturingBundle,
  type PortableVersionedAssemblyArchive,
} from './manufacturingReleasePackage';
import { ProjectContext } from './projectContext';
import { LocalProjectPersistenceManager } from './scenePersistenceSerializer';
import { CommandDispatcher, SceneObjectModel } from './sceneTransactionSystem';
import { UnifiedDependencyGraph } from './state/dependencyGraph';

/**
 * Automatizovaný testovací a verifikační framework, který propojuje:
 * 1. Validaci projektových dat, serializovaných souborů a přenositelných výrobních balíků,
 * 2. Geometrické a kinematické jádro (B-rep profily Cortizo, DAG solver, kinematiku ložisek),
 * 3. CAM kompilátor (5osá kompenzace dráhy, ochrana můstků/těsnění, digitální dvojče a CNC HAL),
 * a vydává souhrnné potvrzení, zda je build připraven pro produkční nasazení.
 */

export type CriticalPathSubsystem = 'data_files' | 'geometry_kernel' | 'cam_compiler';

export interface CriticalPathCheckResult {
  readonly id: string;
  readonly subsystem: CriticalPathSubsystem;
  readonly title_cs: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly diagnostics_cs: readonly string[];
}

export interface ProductionReadinessReport {
  readonly schemaVersion: 1;
  readonly verifiedAtIso: string;
  readonly readyForProduction: boolean;
  readonly totalChecks: number;
  readonly passedChecks: number;
  readonly failedChecks: number;
  readonly checks: readonly CriticalPathCheckResult[];
  readonly archiveSummary: {
    readonly archiveId: string;
    readonly archiveChecksum: string;
    readonly totalProductionFiles: number;
    readonly readyForProductionGate: boolean;
  };
  readonly bearingSummary: {
    readonly designation: string;
    readonly effectiveRadialClearanceUm: number;
    readonly status: BearingRotationSimulationReport['clearance']['status'];
    readonly simulationSteps: number;
  };
  readonly blockers_cs: readonly string[];
}

export interface ProductionReadinessOptions {
  readonly profiles: readonly ProfileRecord[];
  readonly projectName?: string;
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly ambientTempC?: number;
  readonly bearingInnerTempC?: number;
  readonly bearingOuterTempC?: number;
  readonly spindleRpm?: number;
}

export class ProductionReadinessTestFramework {
  /**
   * Spustí kritické integrační cesty napříč datovými soubory, geometrickým jádrem,
   * kinematikou valivých ložisek a CAM kompilátorem.
   */
  async verifyBuildReadiness(
    options: ProductionReadinessOptions,
  ): Promise<ProductionReadinessReport> {
    const checks: CriticalPathCheckResult[] = [];
    const blockers: string[] = [];

    const projectName = options.projectName ?? 'Cortizo COR 70 Produkční Sestava';
    const widthMm = options.widthMm ?? 1400;
    const heightMm = options.heightMm ?? 1500;
    const ambientTempC = options.ambientTempC ?? 32;

    // -----------------------------------------------------------------------
    // KRITICKÁ CESTA 1: Geometrické jádro + DAG + asociativní ProjectContext
    // -----------------------------------------------------------------------
    const tGeomStart = performance.now();
    const projectCtx = new ProjectContext({
      profiles: options.profiles,
      initialParams: {
        widthMm,
        heightMm,
        ambientTempC,
        designWindForceN: 120,
        coatingThicknessUm: 100,
      },
      initialWorkspace: 'manufacture',
    });
    const txSnap = projectCtx.updateParameterTransaction(
      'widthMm',
      widthMm + 50,
      'design',
      'Automatický produkční test změny šířky',
    );
    const geomValid =
      txSnap.cycleFree &&
      txSnap.activeLockCount === 0 &&
      txSnap.workspaceState.snapshot.assembly.components.length >= 4 &&
      txSnap.deformMatrixRef.matrixColMajor.length === 16;

    if (!geomValid) {
      blockers.push('Geometrické jádro nebo asociativní DAG nesplnily test integrity.');
    }
    checks.push({
      id: 'crit-geometry-dag-kernel',
      subsystem: 'geometry_kernel',
      title_cs: 'Integrita B-rep profilů Cortizo a acyklického DAGu',
      passed: geomValid,
      durationMs: Math.round((performance.now() - tGeomStart) * 100) / 100,
      diagnostics_cs: [
        `Komponent sestavy: ${txSnap.workspaceState.snapshot.assembly.components.length}, cykly: ${txSnap.cycleFree ? 'NE' : 'ANO'}, tepelný průhyb: ${txSnap.deformMatrixRef.thermalBowMm} mm.`,
      ],
    });

    // -----------------------------------------------------------------------
    // KRITICKÁ CESTA 2: Kinematika speciálního ložiska + tepelná dilatace v DAGu
    // -----------------------------------------------------------------------
    const tBearingStart = performance.now();
    const spindleBearing = createCortizoSpindleBearingPreset();
    const bearingBridge = new BearingDagBridge({
      bearing: spindleBearing,
      thermalInput: {
        innerRingTempC: options.bearingInnerTempC ?? 48,
        outerRingTempC: options.bearingOuterTempC ?? 36,
        housingTempC: ambientTempC,
        shaftRpm: options.spindleRpm ?? 16000,
        axialPreloadN: 320,
      },
      totalShaftRotationDeg: 360,
      stepCount: 9,
    });
    const bearingSolved = await bearingBridge.solveThroughDag();
    const bearingValid =
      bearingSolved.report.kinematicsValid &&
      bearingSolved.report.steps.length === 9 &&
      bearingSolved.report.clearance.effectiveRadialClearanceUm > 0;

    if (!bearingValid) {
      blockers.push(
        `Kinematický / tepelný test ložiska ${spindleBearing.designation} selhal (${bearingSolved.report.clearance.status}).`,
      );
    }
    checks.push({
      id: 'crit-bearing-kinematics-thermal',
      subsystem: 'geometry_kernel',
      title_cs: 'Kinematická vazba valivého ložiska v DAGu a provozní tepelné vůle',
      passed: bearingValid,
      durationMs: Math.round((performance.now() - tBearingStart) * 100) / 100,
      diagnostics_cs: bearingSolved.report.clearance.diagnostics_cs,
    });

    // -----------------------------------------------------------------------
    // KRITICKÁ CESTA 3: CAM kompilátor, ochrana můstků/těsnění, digitální dvojče a HAL
    // -----------------------------------------------------------------------
    const tCamStart = performance.now();
    const primaryProfile = options.profiles[0]!;
    const boundary = {
      profileCode: primaryProfile.code,
      system: primaryProfile.system,
      widthMm: primaryProfile.depthMm || 70,
      heightMm: 48,
      depthMm: primaryProfile.depthMm || 70,
      ptmMm: primaryProfile.ptmMm ?? 28,
      hasThermalBreak: true,
      thermalBreakStartMm: 24,
      thermalBreakEndMm: 46,
      thermalBreakMaterial: 'PA66 GF25',
      conductivityWPerMK: 0.3,
      outerVertices: [
        [0, 0],
        [primaryProfile.depthMm || 70, 0],
        [primaryProfile.depthMm || 70, 48],
        [0, 48],
      ] satisfies [number, number][],
      sourceKind: 'contour' as const,
      verifiedFromCatalog: true,
      approximate: Boolean(primaryProfile.approximate),
    };

    const camOp = buildFiveAxisMiterOperationFromBoundary({
      operationId: 'OP-PROD-5X',
      jointId: 'J-PROD-01',
      kind: 'miter_45',
      boundary,
      isotherms: [],
      miterAngleDeg: 45,
      originMm: [260, 0, 0],
      toolDiameterMm: 10,
      safeZMm: 65,
    });

    const transformer = new NcPathTransformer();
    const transformed = transformer.transformValidateAndExport({
      operation: camOp,
      boundary,
      toolRadiusMm: 5,
      dialect: 'siemens_840d',
      tool: {
        toolNumber: 4,
        lengthOffsetRegister: 4,
        radiusOffsetRegister: 4,
        toolRadiusMm: 5,
        spindleRpm: options.spindleRpm ?? 16000,
        compMode: 'controller_g41',
      },
      safetyClearanceMm: 3,
      axisLimits: { maxAngularJumpDeg: 60 },
    });

    const toleranceValidator = new CortizoThermalAndGasketToleranceValidator();
    const gasketAndBridgeGuard = toleranceValidator.validateSteps(
      [{ lineOrOpId: 'PROD-CUT#1', kind: 'cut', x: 262, y: 12, z: -15, aDeg: 45, cDeg: 45 }],
      boundary,
      {
        toolRadiusMm: 4,
        thermalBreakSafetyMarginMm: 1.5,
        gasketSafetyMarginMm: 1.0,
        profileToleranceEnvelopeMm: 0.5,
      },
      [260, 0, 0],
    );

    const twinScene = createCortizoTwinObstaclesPreset(widthMm + 50);
    const twinCheck = runMultiAxisDigitalTwinCheck(
      fiveAxisOperationToSteps(transformed.transformedOperation),
      twinScene,
    );

    const hal = new CncHardwareAbstractionLayer();
    const halRun = transformed.exported
      ? await hal.verifyAndSimulateGcode(
          'siemens_840d',
          transformed.exported.ncProgram,
          twinScene,
        )
      : null;

    const camValid = Boolean(
      transformed.canEmitGcode &&
        transformed.exported?.ncProgram.includes('TRAORI') &&
        gasketAndBridgeGuard.valid &&
        twinCheck.safeToRun &&
        halRun?.accepted,
    );

    if (!camValid) {
      blockers.push('CAM kompilátor, toleranční strážce Cortizo nebo CNC HAL neprošly.');
    }
    checks.push({
      id: 'crit-cam-compiler-hal',
      subsystem: 'cam_compiler',
      title_cs: 'CAM kompilátor, ochrana PA66/EPDM, digitální dvojče a CNC HAL',
      passed: camValid,
      durationMs: Math.round((performance.now() - tCamStart) * 100) / 100,
      diagnostics_cs: [
        `G-kód vygenerován: ${transformed.canEmitGcode ? 'ANO' : 'NE'}, kolize/singularity OK: ${twinCheck.safeToRun ? 'ANO' : 'NE'}, HAL protokol: ${halRun?.protocolPacket?.protocol ?? 'N/A'}.`,
      ],
    });

    // -----------------------------------------------------------------------
    // KRITICKÁ CESTA 4: Validace datových souborů, serializace a exportní balík
    // -----------------------------------------------------------------------
    const tDataStart = performance.now();
    const dagGraph = new UnifiedDependencyGraph(
      Object.values(projectCtx.history.getSnapshot().graph.getActiveRevision().nodes),
      'Produkční exportní revize',
    );
    const sceneModel = new SceneObjectModel(dagGraph, {
      brepBodies: txSnap.workspaceState.snapshot.assembly.components.map((c) => ({
        bodyId: c.id,
        profileCode: c.profileCode,
        label: c.name,
        dimensionsMm: [c.lengthMm, c.sectionWidthMm, c.sectionHeightMm],
        volumeMm3: c.lengthMm * c.sectionWidthMm * c.sectionHeightMm * 0.34,
        aabb: {
          min: [0, 0, 0],
          max: [c.lengthMm, c.sectionWidthMm, c.sectionHeightMm],
        },
        approximate: false,
      })),
      userParameters: { widthMm: widthMm + 50, heightMm, ambientTempC },
    });
    const dispatcher = new CommandDispatcher(sceneModel);
    dispatcher.updateSceneParameter('params:lengthMm', 'value', widthMm + 50, 'Sync pro export');

    const persistence = new LocalProjectPersistenceManager();
    const saved = persistence.saveProject({
      projectId: 'prod-readiness-check',
      projectName,
      model: sceneModel,
      configuration: {
        theme: 'dark',
        units: 'mm',
        activeWorkspace: 'manufacture',
        showGrid: true,
        showEdges: true,
        machineName: 'Generic 5-Axis Profile Center',
        safeRapidZMm: 40,
        activeProfileSystem: primaryProfile.system,
      },
      operationHistory: [],
    });
    const loadedBack = persistence.loadProject('prod-readiness-check');

    const portableArchive: PortableVersionedAssemblyArchive =
      exportCompleteAssemblyManufacturingBundle({
        ctxSnapshot: txSnap,
        dagNodes: Object.values(dagGraph.getActiveRevision().nodes).map((n) => ({
          id: n.id,
          kind: n.kind,
          label: n.label,
        })),
        brepTopologyCount: sceneModel.getState().brepBodies.length,
        camParamsSummary: {
          toleranceClass: txSnap.workspaceState.snapshot.camOutput.toleranceClass,
          coatingThicknessUm: txSnap.workspaceState.snapshot.camOutput.coatingThicknessUm,
          halAccepted: Boolean(halRun?.accepted),
        },
        projectName,
      });

    const dataFilesValid = Boolean(
      loadedBack &&
        saved.archive.bundleChecksumHex.length === 8 &&
        portableArchive.releasePackage.releaseGate.readyForProduction &&
        portableArchive.productionFiles.totalFiles >= 5 &&
        portableArchive.portableEnvelope.archiveChecksum.length === 8 &&
        portableArchive.productionFiles.files.some((f) => f.path === 'manifest.json') &&
        portableArchive.productionFiles.files.some((f) => f.path === 'bom.csv'),
    );

    if (!dataFilesValid) {
      blockers.push('Serializace projektu nebo integrita výrobního balíku selhala.');
    }
    checks.push({
      id: 'crit-data-files-bundle',
      subsystem: 'data_files',
      title_cs: 'Validace datové serializace, perzistence a výrobního archivu',
      passed: dataFilesValid,
      durationMs: Math.round((performance.now() - tDataStart) * 100) / 100,
      diagnostics_cs: [
        `Archiv ${portableArchive.archiveId}, souborů v balíku: ${portableArchive.productionFiles.totalFiles}, kontrolní součet: ${portableArchive.portableEnvelope.archiveChecksum}.`,
      ],
    });

    const passedChecks = checks.filter((c) => c.passed).length;
    const failedChecks = checks.length - passedChecks;

    return {
      schemaVersion: 1,
      verifiedAtIso: new Date().toISOString(),
      readyForProduction: failedChecks === 0 && blockers.length === 0,
      totalChecks: checks.length,
      passedChecks,
      failedChecks,
      checks,
      archiveSummary: {
        archiveId: portableArchive.archiveId,
        archiveChecksum: portableArchive.portableEnvelope.archiveChecksum,
        totalProductionFiles: portableArchive.productionFiles.totalFiles,
        readyForProductionGate: portableArchive.releasePackage.releaseGate.readyForProduction,
      },
      bearingSummary: {
        designation: spindleBearing.designation,
        effectiveRadialClearanceUm: bearingSolved.report.clearance.effectiveRadialClearanceUm,
        status: bearingSolved.report.clearance.status,
        simulationSteps: bearingSolved.report.steps.length,
      },
      blockers_cs: blockers,
    };
  }
}
