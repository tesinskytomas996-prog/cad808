import { describe, expect, it } from 'vitest';
import { deserializeProjectFromJson } from './data/projectSerializer';
import { createWindowFrameAssembly } from './extensions/assembly/windowFrameSample';
import { generateMiterJointPlan, translateJointPlanToToolpaths } from './extensions/manufacturing';
import { runVersionApprovalGate } from './app/projectIntegrityGate';
import { DEFAULT_WORKFLOW_PARAMS } from './app/stores/workflowStore';
import { CadUiValidationController } from './app/uiValidationController';

describe('project integrity gate & UI validation controller', () => {
  it('release gate schválí čistý projekt a zablokuje nekonzistentní vazby kování, NC i procesních parametrů', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const jointPlan = generateMiterJointPlan(asm, [
      {
        nodeId: 'n1',
        componentAId: asm.components[0]!.id,
        componentBId: asm.components[1]!.id,
        normalA: [1, 0, 0],
        normalB: [0, 1, 0],
        nodePositionMm: [0, 0, 0],
        hardwareKind: 'corner_cleat',
      },
    ]);
    const toolpath = translateJointPlanToToolpaths(jointPlan);

    const okReport = runVersionApprovalGate({
      projectId: 'p1',
      revisionHash: 'abc123',
      assembly: asm,
      jointPlan,
      toolpathPlan: toolpath,
      camParams: DEFAULT_WORKFLOW_PARAMS.cam,
      containsApproximate: false,
    });
    expect(okReport.approved).toBe(true);
    expect(okReport.blockingIssues.length).toBe(0);

    // Porušené vazby: neznámé kování, sirotek v NC a nekompatibilní přísuv > pracovní posuv
    const badReport = runVersionApprovalGate({
      projectId: 'p1',
      revisionHash: 'bad123',
      assembly: asm,
      jointPlan,
      knownHardwareIds: new Set(['hinge']), // corner_cleat chybí v DB kování
      toolpathPlan: {
        ...toolpath,
        operations: [
          ...toolpath.operations,
          {
            opId: 'orphan_op',
            nodeId: 'ghost_node',
            componentId: 'ghost_comp',
            profileCode: 'C4600',
            operationKind: 'straight_cut',
            estimatedLengthMm: 10,
            moves: [],
          },
        ],
      },
      camParams: {
        ...DEFAULT_WORKFLOW_PARAMS.cam,
        safeZMm: -2,
        topZMm: 0,
        plungeFeedMmMin: 2000,
        cutFeedMmMin: 500,
      },
    });

    expect(badReport.approved).toBe(false);
    const codes = new Set(badReport.blockingIssues.map((i) => i.code));
    expect(codes.has('E_UNKNOWN_HARDWARE')).toBe(true);
    expect(codes.has('E_NC_ORPHAN_COMPONENT')).toBe(true);
    expect(codes.has('E_NC_ORPHAN_NODE')).toBe(true);
    expect(codes.has('E_SAFE_Z_UNSAFE')).toBe(true);
    expect(codes.has('E_PLUNGE_EXCEEDS_CUT')).toBe(true);
  });

  it('UI kontrolér okamžitě validuje změny, propaguje zastarání do grafu a serializuje CRC32 snapshot', () => {
    const ctrl = new CadUiValidationController({
      windowDims: DEFAULT_WORKFLOW_PARAMS.windowDims,
      camParams: DEFAULT_WORKFLOW_PARAMS.cam,
      simParams: DEFAULT_WORKFLOW_PARAMS.simulation,
      containsApproximate: true,
    });

    // Neplatná šířka je okamžitě zachycena
    const badDim = ctrl.handleWindowDimsChange({ widthMm: 50 });
    expect(badDim.valid).toBe(false);
    expect(badDim.fieldErrors.widthMm).toBeTruthy();

    // Platná změna rozměrů zastará release_gate uzel v grafu závislostí
    const goodDim = ctrl.handleWindowDimsChange({ widthMm: 1400 });
    expect(goodDim.valid).toBe(true);
    expect(goodDim.affectedNodeIds).toContain('release_gate');
    expect(goodDim.gateReport.approved).toBe(false);

    // Po přepočtu release gate projde schválením
    ctrl.markReleaseGateRecalculated();
    const approval = ctrl.approveCurrentVersion();
    expect(approval.approved).toBe(true);
    expect(ctrl.getApprovedRevisions().length).toBe(1);

    // Zmetek z optické kontroly okamžitě zablokuje release gate
    const scrap = ctrl.handleRecordPieceTelemetry({
      serialId: 'SN-99',
      workOrderId: 'WO-1',
      componentId: 'rail-top',
      profileCode: 'C4600',
      telemetry: {
        machineId: 'CNC-1',
        cycleTimeSec: 30,
        avgSpindleLoadPct: 50,
        maxSpindleLoadPct: 70,
        maxVibrationRmsG: 0.7,
        workpieceTempC: 22,
        thermalCompensationMm: 0.05,
        toolWearCompensationMm: 0.02,
        feedHoldEventsCount: 0,
      },
      inspection: {
        cameraStationId: 'OPT-1',
        measuredLengthMm: 1190,
        nominalLengthMm: 1200,
        lengthToleranceMm: 0.5,
        measuredStartAngleDeg: 45,
        nominalStartAngleDeg: 45,
        measuredEndAngleDeg: 45,
        nominalEndAngleDeg: 45,
        angleToleranceDeg: 0.2,
        surfaceDefectCount: 0,
      },
    });
    expect(scrap.recordVerdict).toBe('scrap');
    expect(scrap.gateReport.approved).toBe(false);

    // Serializace projektu se zpětnou kontrolou CRC32 integrity
    const snap = ctrl.serializeSnapshotJson();
    expect(snap.checksumHex).toMatch(/^[0-9a-f]{8}$/);
    const restored = deserializeProjectFromJson(snap.json);
    expect(restored.ok).toBe(true);
    expect(restored.checksumVerified).toBe(true);
    expect(restored.payload?.parameters.widthMm).toBe(1400);
  });
});
