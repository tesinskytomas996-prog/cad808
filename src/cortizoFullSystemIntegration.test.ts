import { describe, expect, it } from 'vitest';
import { NonLinearRevisionHistoryManager } from './app/nonLinearRevisionHistory';
import { LocalProjectPersistenceManager } from './app/scenePersistenceSerializer';
import { CommandDispatcher, SceneObjectModel } from './app/sceneTransactionSystem';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';
import { CortizoInputHandler } from './app/viewportEventCoordinator';
import {
  buildFiveAxisMiterOperationFromBoundary,
  CncHardwareAbstractionLayer,
  CortizoThermalAndGasketToleranceValidator,
  createCortizoTwinObstaclesPreset,
  fiveAxisOperationToSteps,
  NcPathTransformer,
  runMultiAxisDigitalTwinCheck,
} from './extensions/manufacturing';
import { RealtimeViewportRenderPipeline } from './render/realtimeViewportPipeline';

describe('cortizo/full-system-integration', () => {
  it('synchronizes hardware HAL, DAG core, render pipeline, non-linear history, UI input handler, and protects Cortizo thermal/gasket tolerances', async () => {
    // 1. Scénový graf + B-rep těleso Cortizo COR 70 + TransactionManager & Dispatcher
    const graph = new UnifiedDependencyGraph(
      [
        {
          id: 'params:window',
          kind: 'parameter',
          label: 'Parametry okna COR 70',
          dependsOn: [],
          payload: { widthMm: 1400, heightMm: 1600, systemCode: 'COR 70' },
          approximate: false,
          provenance: {},
        },
        {
          id: 'cam:ops',
          kind: 'result',
          label: '5-osé frézování pokosů',
          dependsOn: ['params:window'],
          payload: {},
          approximate: false,
          provenance: { engineVersion: 'cam-5axis-1.0' },
        },
      ],
      'Základní revize COR 70',
    );

    const model = new SceneObjectModel(graph, {
      brepBodies: [
        {
          bodyId: 'cor70-rail-bottom',
          profileCode: 'COR70-4410',
          label: 'Spodní příčel COR 70',
          dimensionsMm: [1400, 70, 45],
          volumeMm3: 1400 * 70 * 45 * 0.34,
          aabb: { min: [0, 0, 0], max: [1400, 70, 45] },
          approximate: false,
        },
      ],
      userParameters: { widthMm: 1400, heightMm: 1600, systemCode: 'COR 70' },
    });

    const dispatcher = new CommandDispatcher(model);
    const history = new NonLinearRevisionHistoryManager();

    const baseConfig = {
      theme: 'dark' as const,
      units: 'mm' as const,
      activeWorkspace: 'manufacture' as const,
      showGrid: true,
      showEdges: true,
      machineName: 'Generic 5-Axis Profile Center (Proxy Twin)',
      safeRapidZMm: 40,
      activeProfileSystem: 'COR 70',
    };

    const rev1 = history.commitRevision({
      projectId: 'int-cor70',
      projectName: 'Cortizo COR 70 Sestava',
      label_cs: 'Výchozí 1400 mm',
      model,
      configuration: baseConfig,
      operationHistory: [],
    });

    dispatcher.updateSceneParameter('params:window', 'widthMm', 1600, 'Šířka 1600 mm');
    const revMain2 = history.commitRevision({
      projectId: 'int-cor70',
      projectName: 'Cortizo COR 70 Sestava',
      label_cs: 'Varianta 1600 mm (main)',
      model,
      configuration: baseConfig,
      operationHistory: [{ label: 'Šířka 1600 mm', timestampIso: '2026-12-19T18:55:00Z' }],
    });

    // Nelineární větev z rev1
    const restoredFromRev1 = history.createBranchFromRevision(rev1.revisionId, 'alt-narrow');
    expect(restoredFromRev1.sceneState.userParameters['widthMm']).toBe(1400);
    expect(history.listBranches().length).toBe(2);

    // Přepnutí zpět na main + Undo/Redo na aktivní větvi
    const mainBundle = history.checkoutRevision(revMain2.revisionId);
    expect(mainBundle.sceneState.userParameters['widthMm']).toBe(1600);
    const undoneBundle = history.undoOnActiveBranch();
    expect(undoneBundle?.sceneState.userParameters['widthMm']).toBe(1400);
    const redoneBundle = history.redoOnActiveBranch();
    expect(redoneBundle?.sceneState.userParameters['widthMm']).toBe(1600);

    // 2. Real-time renderovací pipeline (scene uniform + instanced B-rep + thermal deform + toolpath GPU)
    const renderPipeline = new RealtimeViewportRenderPipeline();
    await renderPipeline.initialize({ preferThreeFallback: true });
    expect(renderPipeline.getShaderSources().thermalDeformWgsl).toContain('cs_deform');
    expect(renderPipeline.getShaderSources().toolpathOverlayWgsl).toContain('vs_toolpath');

    const baseVertices = new Float32Array([
      0, 0, 0, 1,
      0, 0, 1400, 1,
    ]);
    const frameMetrics = await renderPipeline.syncFrame({
      viewProjMatrix16: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      thermalScale: 2.5,
      elapsedSec: 0.4,
      instances: [
        {
          id: 'cor70-rail-bottom',
          profileCode: 'COR70-4410',
          worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          sectionWidthMm: 70,
          sectionHeightMm: 45,
          lengthMm: 1400,
          visible: true,
          selected: true,
          colorRgb: [0.22, 0.28, 0.35],
        },
      ],
      thermalPass: {
        unifiedInstances: [
          {
            nodeId: 'cor70-rail-bottom',
            worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            sectionWidthMm: 70,
            sectionHeightMm: 45,
            lengthMm: 1400,
            axialThermalStrain: 0.0006,
            temperatureNorm: 0.72,
            hasThermalBreak: true,
          },
        ],
        baseVertices,
        deformation: {
          axialStrain: 0.0006,
          bendingScaleMm: 1.8,
          ctePerK: 2.3e-5,
          deltaT: 25,
          referenceLengthMm: 1400,
        },
      },
      toolpathSegments: [
        { from: [260, 0, 65], to: [260, 0, 5], kind: 'plunge', hazardSeverity: 'none' },
        { from: [260, 0, 5], to: [330, 45, -15], kind: 'cut', hazardSeverity: 'none' },
      ],
    });
    expect(frameMetrics.sceneUniformByteLength).toBe(96);
    expect(frameMetrics.instancePipelineStats.totalInstances).toBe(1);
    expect(frameMetrics.thermalVertexCount).toBe(2);
    expect(frameMetrics.toolpathBufferBytes).toBe(2 * 8 * 4);
    renderPipeline.dispose();

    // 3. 5-osé CAM + NcPathTransformer + Validace můstků/těsnění Cortizo + CNC HAL + Multi-axis kolize
    const boundary = {
      profileCode: 'COR70-4410',
      system: 'COR 70',
      widthMm: 70,
      heightMm: 45,
      depthMm: 70,
      ptmMm: 28,
      hasThermalBreak: true,
      thermalBreakStartMm: 24,
      thermalBreakEndMm: 46,
      thermalBreakMaterial: 'PA66 GF25',
      conductivityWPerMK: 0.3,
      outerVertices: [
        [0, 0],
        [70, 0],
        [70, 45],
        [0, 45],
      ] satisfies [number, number][],
      sourceKind: 'contour' as const,
      verifiedFromCatalog: true,
      approximate: false,
    };

    const op = buildFiveAxisMiterOperationFromBoundary({
      operationId: 'OP-INT-5X',
      jointId: 'J-COR70-01',
      kind: 'miter_45',
      boundary,
      isotherms: [],
      miterAngleDeg: 45,
      originMm: [260, 0, 0],
      toolDiameterMm: 10,
      safeZMm: 65,
    });

    const transformer = new NcPathTransformer();
    const twinScene = createCortizoTwinObstaclesPreset(1400);
    const transformed = transformer.transformValidateAndExport({
      operation: op,
      boundary,
      toolRadiusMm: 5,
      dialect: 'siemens_840d',
      tool: {
        toolNumber: 4,
        lengthOffsetRegister: 4,
        radiusOffsetRegister: 4,
        toolRadiusMm: 5,
        spindleRpm: 18000,
        compMode: 'controller_g41',
      },
      safetyClearanceMm: 3,
      axisLimits: { maxAngularJumpDeg: 60 },
    });

    expect(transformed.canEmitGcode).toBe(true);
    expect(transformed.exported?.ncProgram).toContain('TRAORI');

    // Validátor geometrických tolerancí Cortizo: ověří, že bezpečná dráha nepoškodí můstky ani těsnění,
    // a naopak odchytí škodlivý řez přímo do polyamidového můstku / drážky těsnění
    const cortizoValidator = new CortizoThermalAndGasketToleranceValidator();
    const safeGuard = cortizoValidator.validateSteps(
      [
        { lineOrOpId: 'CUT-OUTER#1', kind: 'cut', x: 262, y: 12, z: -15, aDeg: 45, cDeg: 45 },
      ],
      boundary,
      {
        toolRadiusMm: 4,
        thermalBreakSafetyMarginMm: 1.5,
        gasketSafetyMarginMm: 1.0,
        profileToleranceEnvelopeMm: 0.5,
      },
      [260, 0, 0],
    );
    expect(safeGuard.valid).toBe(true);
    expect(safeGuard.thermalBreakProtected).toBe(true);
    expect(safeGuard.gasketChannelsProtected).toBe(true);

    const damagingGuard = cortizoValidator.validateSteps(
      [
        { lineOrOpId: 'BAD-TB#1', kind: 'cut', x: 295, y: 20, z: -12, aDeg: 45, cDeg: 45 },
        { lineOrOpId: 'BAD-GASKET#2', kind: 'cut', x: 265, y: 42, z: -4, aDeg: 45, cDeg: 45 },
      ],
      boundary,
      {
        toolRadiusMm: 4,
        thermalBreakSafetyMarginMm: 1.5,
        gasketSafetyMarginMm: 1.0,
        profileToleranceEnvelopeMm: 0.5,
      },
      [260, 0, 0],
    );
    expect(damagingGuard.valid).toBe(false);
    expect(damagingGuard.thermalBreakProtected).toBe(false);
    expect(damagingGuard.gasketChannelsProtected).toBe(false);
    expect(
      damagingGuard.violations.some((v) => v.code === 'THERMAL_BREAK_BRIDGE_DAMAGE'),
    ).toBe(true);
    expect(
      damagingGuard.violations.some((v) => v.code === 'EPDM_GASKET_CHANNEL_DAMAGE'),
    ).toBe(true);

    const multiAxisReport = runMultiAxisDigitalTwinCheck(
      fiveAxisOperationToSteps(transformed.transformedOperation),
      twinScene,
    );
    expect(multiAxisReport.safeToRun).toBe(true);

    const hal = new CncHardwareAbstractionLayer();
    const packet = hal.translateGcodeToProtocol('siemens_840d', transformed.exported!.ncProgram);
    expect(packet.protocol).toBe('SIEMENS_SINUMERIK_OPCUA');
    expect(packet.blockCount).toBeGreaterThan(3);

    let receivedTelemetryTemp = 0;
    const unsubTelemetry = hal.subscribeSensorFeedback((frame) => {
      receivedTelemetryTemp = frame.spindleTempC;
    });
    const okSensor = hal.ingestMachineSensorFrame({
      timestampIso: '2026-12-19T19:00:00Z',
      spindleLoadPercent: 42,
      spindleTempC: 36.5,
      activeAxisPositionMm: [260, 0, 65],
      rotaryAnglesDeg: [45, 45],
      emergencyStopActive: false,
      coolantFlowOk: true,
    });
    expect(okSensor.interlockTriggered).toBe(false);
    expect(receivedTelemetryTemp).toBe(36.5);

    const halRun = await hal.verifyAndSimulateGcode(
      'siemens_840d',
      transformed.exported!.ncProgram,
      twinScene,
    );
    expect(halRun.accepted).toBe(true);
    expect(halRun.protocolPacket?.protocol).toBe('SIEMENS_SINUMERIK_OPCUA');
    expect(halRun.machineState).toBe('completed_virtual_run');
    expect(halRun.parsedMotionLines).toBeGreaterThanOrEqual(3);

    // Obousměrná senzorová zpětná vazba při E-STOP zablokuje spuštění HAL
    const estopRes = hal.ingestMachineSensorFrame({
      timestampIso: '2026-12-19T19:00:02Z',
      spindleLoadPercent: 98,
      spindleTempC: 62,
      activeAxisPositionMm: [260, 0, 65],
      rotaryAnglesDeg: [45, 45],
      emergencyStopActive: true,
      coolantFlowOk: true,
    });
    expect(estopRes.interlockTriggered).toBe(true);
    const blockedByEstop = await hal.verifyAndSimulateGcode(
      'siemens_840d',
      transformed.exported!.ncProgram,
      twinScene,
    );
    expect(blockedByEstop.accepted).toBe(false);
    expect(blockedByEstop.machineState).toBe('blocked_by_safety_guard');
    unsubTelemetry();

    // 4. CortizoInputHandler (myš, grafický tablet stylus, pravé tlačítko, klávesnice)
    const inputHandler = new CortizoInputHandler(dispatcher, 1.25);
    const penAction = inputHandler.handlePointerInput(
      {
        pointerType: 'pen',
        button: 0,
        clientX: 400,
        clientY: 280,
        pressure: 0.8,
        tiltXDeg: 12,
      },
      {
        workspaceMode: 'manufacture',
        selectedIds: ['cor70-rail-bottom'],
        windowDims: { widthMm: 1600, heightMm: 1600, systemCode: 'COR 70', transomCount: 1 },
        canUndo: true,
        canRedo: false,
        hasToolpath: true,
        hasSimulationResult: false,
      },
    );
    expect(penAction.sceneIntent).toBe('sculpt_or_brush_param');
    expect(penAction.tabletPressureScale).toBe(1);

    const rightClickAction = inputHandler.handlePointerInput(
      { pointerType: 'mouse', button: 2, clientX: 520, clientY: 310 },
      {
        workspaceMode: 'manufacture',
        selectedIds: ['cor70-rail-bottom'],
        windowDims: { widthMm: 1600, heightMm: 1600, systemCode: 'COR 70', transomCount: 1 },
        canUndo: true,
        canRedo: false,
        hasToolpath: true,
        hasSimulationResult: false,
      },
    );
    expect(rightClickAction.sceneIntent).toBe('open_context_menu');
    expect(rightClickAction.contextMenu?.groups[0]?.id).toBe('grp-collision');

    const undoEvt = inputHandler.handleKeyboardShortcut({ key: 'z', ctrlKey: true });
    expect(undoEvt.handled).toBe(true);
    expect(model.getState().userParameters['widthMm']).toBe(1400);

    const rayInspect = inputHandler.handleRaycastPickAndInspect(
      {
        kind: 'face',
        partId: 'cor70-rail-bottom',
        partName: 'Spodní příčel COR 70',
        faceId: 'cor70-rail-bottom:face:2',
        edgeId: null,
        worldPoint: [700, 45, 0],
      },
      {
        profileLengthMm: 1400,
        profileSystemCode: 'COR 70',
        ambientTempC: 45,
        simulatedMaxStressMPa: 52.4,
      },
    );
    expect(rayInspect.picked).toBe(true);
    expect(rayInspect.inspection?.vonMisesStressMPa).toBe(52.4);
    expect(rayInspect.inspection?.structuralIntegrity).toBe('safe');
    expect(rayInspect.dispatcherResult?.canUndo).toBe(true);

    const persistence = new LocalProjectPersistenceManager();
    const saved = persistence.saveProject({
      projectId: 'int-cor70',
      projectName: 'Cortizo COR 70 Sestava',
      model,
      configuration: baseConfig,
      operationHistory: [],
    });
    expect(saved.archive.bundleChecksumHex).toMatch(/^[0-9a-f]{8}$/);
  });
});
