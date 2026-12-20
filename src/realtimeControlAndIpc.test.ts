import { describe, expect, it, vi } from 'vitest';
import {
  AdaptiveFeedControlLoop,
  buildClampedNurbsCurve,
  interpolateNurbsFiveAxis,
  MachinedPieceTelemetryRegistry,
  runProfilePhysicsFem,
} from './extensions/manufacturing';
import { CpuGpuComputeScheduler, routeTaskToDomain } from './app/cpuGpuComputeScheduler';
import {
  BVH_FLOATS_PER_NODE,
  SharedMemoryIpcChannel,
  TOOLPATH_FLOATS_PER_POINT,
} from './app/sharedMemoryIpc';

describe('realtime 5-axis NURBS, adaptive control, telemetry, FEM physics, CPU/GPU scheduler & shared-memory IPC', () => {
  it('interpoluje 5-osou NURBS křivku s omezením chordální odchylky a aplikuje dynamické ofsety nástroje', () => {
    const curve = buildClampedNurbsCurve(
      'c_miter_arc',
      [
        { x: 0, y: 0, z: 0, aDeg: 0, cDeg: 0, weight: 1 },
        { x: 40, y: 50, z: 10, aDeg: 15, cDeg: 30, weight: 1.5 },
        { x: 100, y: 50, z: 15, aDeg: 30, cDeg: 60, weight: 1.2 },
        { x: 150, y: 0, z: 0, aDeg: 45, cDeg: 90, weight: 1 },
      ],
      3,
    );

    const res = interpolateNurbsFiveAxis(curve, {
      targetFeedMmMin: 3000,
      maxChordErrorMm: 0.25,
      controllerPeriodMs: 4,
      offsetProvider: (u) => ({
        xMm: 0,
        yMm: 0,
        zMm: 0.1 * u,
        radialDeflectionMm: 0.05,
      }),
    });

    expect(res.points.length).toBeGreaterThan(8);
    expect(res.maxChordErrorMm).toBeLessThanOrEqual(0.25 + 1e-4);
    expect(res.maxOffsetMagnitudeMm).toBeGreaterThan(0.05);
    expect(res.totalArcLengthMm).toBeGreaterThan(150);

    const last = res.points[res.points.length - 1]!;
    expect(last.nominalX).toBeCloseTo(150, 2);
    expect(last.z).toBeCloseTo(0.1, 3);
    expect(last.aDeg).toBeCloseTo(45, 2);
  });

  it('uzavřená smyčka adaptivního posuvu reaguje na zatížení vřetena, vibrace i nouzové přetížení', () => {
    const loop = new AdaptiveFeedControlLoop();

    // Nízké zatížení -> posuv roste nad 100 %
    const boost = loop.step({
      timestampMs: 50,
      spindleLoadPct: 35,
      vibrationRmsG: 0.4,
      nominalFeedMmMin: 2000,
    });
    expect(boost.feedOverridePct).toBeGreaterThan(100);
    expect(boost.mode).toBe('boosting');

    // Vysoké vibrace -> tlumení chvění sníží posuv
    const chatter = loop.step({
      timestampMs: 100,
      spindleLoadPct: 55,
      vibrationRmsG: 2.3,
      nominalFeedMmMin: 2000,
    });
    expect(chatter.mode).toBe('chatter_damping');
    expect(chatter.feedOverridePct).toBeLessThan(boost.feedOverridePct);

    // Kritické přetížení -> okamžitý feed-hold
    const hold = loop.step({
      timestampMs: 150,
      spindleLoadPct: 122,
      vibrationRmsG: 1.0,
      nominalFeedMmMin: 2000,
    });
    expect(hold.mode).toBe('feed_hold');
    expect(hold.feedOverridePct).toBe(0);
    expect(hold.commandedFeedMmMin).toBe(0);
    expect(hold.alarmMessage_cs).toMatch(/přetížení/i);
  });

  it('registruje výrobní telemetrii a výsledky optické kontroly s vyhodnocením PASS/REWORK/SCRAP', () => {
    const registry = new MachinedPieceTelemetryRegistry();
    const baseTelemetry = {
      machineId: 'CNC-5X-01',
      cycleTimeSec: 42,
      avgSpindleLoadPct: 58,
      maxSpindleLoadPct: 79,
      maxVibrationRmsG: 0.9,
      workpieceTempC: 24,
      thermalCompensationMm: 0.14,
      toolWearCompensationMm: 0.05,
      feedHoldEventsCount: 0,
    };

    const okPiece = registry.registerPiece({
      serialId: 'SN-001',
      workOrderId: 'WO-100',
      componentId: 'rail-top',
      profileCode: 'C4600',
      telemetry: baseTelemetry,
      inspection: {
        cameraStationId: 'OPT-A',
        measuredLengthMm: 1200.12,
        nominalLengthMm: 1200,
        lengthToleranceMm: 0.3,
        measuredStartAngleDeg: 45.05,
        nominalStartAngleDeg: 45,
        measuredEndAngleDeg: 44.95,
        nominalEndAngleDeg: 45,
        angleToleranceDeg: 0.2,
        surfaceDefectCount: 0,
      },
    });
    const reworkPiece = registry.registerPiece({
      serialId: 'SN-002',
      workOrderId: 'WO-100',
      componentId: 'rail-bot',
      profileCode: 'C4600',
      telemetry: baseTelemetry,
      inspection: {
        cameraStationId: 'OPT-A',
        measuredLengthMm: 1200.85,
        nominalLengthMm: 1200,
        lengthToleranceMm: 0.3,
        measuredStartAngleDeg: 45,
        nominalStartAngleDeg: 45,
        measuredEndAngleDeg: 45,
        nominalEndAngleDeg: 45,
        angleToleranceDeg: 0.2,
        surfaceDefectCount: 0,
      },
    });
    const scrapPiece = registry.registerPiece({
      serialId: 'SN-003',
      workOrderId: 'WO-100',
      componentId: 'stile-left',
      profileCode: 'C4600',
      telemetry: baseTelemetry,
      inspection: {
        cameraStationId: 'OPT-A',
        measuredLengthMm: 1198.8,
        nominalLengthMm: 1200,
        lengthToleranceMm: 0.3,
        measuredStartAngleDeg: 45,
        nominalStartAngleDeg: 45,
        measuredEndAngleDeg: 45,
        nominalEndAngleDeg: 45,
        angleToleranceDeg: 0.2,
        surfaceDefectCount: 0,
      },
    });

    expect(okPiece.verdict).toBe('pass');
    expect(reworkPiece.verdict).toBe('rework');
    expect(scrapPiece.verdict).toBe('scrap');

    const stats = registry.getBatchStats('WO-100');
    expect(stats.totalPieces).toBe(3);
    expect(stats.passCount).toBe(1);
    expect(stats.reworkCount).toBe(1);
    expect(stats.scrapCount).toBe(1);
    expect(registry.exportAuditJson()).toContain('SN-002');
  });

  it('1D MKP engine vypočítá průhyb nosníku v souladu s analytickým řešením F·L³/(48·E·I) i tepelnou dilataci', () => {
    const L = 1200;
    const F = 500;
    const E = 69000;
    const I = 250000;
    const expectedMidDeflection = (F * L * L * L) / (48 * E * I);

    const fem = runProfilePhysicsFem({
      lengthMm: L,
      secondMomentInertiaMm4: I,
      sectionHalfHeightMm: 30,
      materialId: 'EN-AW-6063-T5',
      clampPositionsMm: [0, L],
      cuttingForceN: F,
      cuttingPositionMm: L / 2,
      machiningTempC: 30,
      referenceTempC: 20,
      elementCount: 16,
    });

    expect(fem.deflectionAtCutMm).toBeCloseTo(expectedMidDeflection, 2);
    expect(fem.recommendedToolZCompensationMm).toBeCloseTo(-fem.deflectionAtCutMm, 3);
    expect(fem.thermalExpansionMm).toBeCloseTo(1200 * 23.4e-6 * 10, 3);
    expect(fem.withinElasticLimit).toBe(true);
    expect(fem.safetyFactorYield).toBeGreaterThan(1);
  });

  it('CPU/GPU plánovač směruje úlohy do správných domén a běží bez blokování', async () => {
    expect(routeTaskToDomain('meshing')).toBe('cpu');
    expect(routeTaskToDomain('fem_physics')).toBe('cpu');
    expect(routeTaskToDomain('gpu_upload')).toBe('gpu');
    expect(routeTaskToDomain('shader_render')).toBe('gpu');

    const scheduler = new CpuGpuComputeScheduler({ cpuWorkerCount: 2, gpuFrameBudgetMs: 8 });
    const [cpuVal, gpuVal] = await Promise.all([
      scheduler.submit({
        id: 'mesh_1',
        category: 'meshing',
        payload: 21,
        execute: (n) => n * 2,
      }),
      scheduler.submit({
        id: 'upload_1',
        category: 'gpu_upload',
        payload: 'ok',
        execute: (s) => `${s}_gpu`,
      }),
    ]);

    expect(cpuVal).toBe(42);
    expect(gpuVal).toBe('ok_gpu');
    const stats = scheduler.getStats();
    expect(stats.routedToCpuCount).toBe(1);
    expect(stats.routedToGpuCount).toBe(1);
    expect(stats.cpuCompletedCount).toBe(1);
    expect(stats.gpuCompletedCount).toBe(1);
  });

  it('SharedMemoryIpcChannel přenáší dráhy i BVH uzly do WebGPU bufferů bez serializace', () => {
    const channel = new SharedMemoryIpcChannel({ maxToolpathPoints: 64, maxBvhNodes: 32 });
    const tpGen = channel.publishToolpath([
      { x: 10, y: 20, z: 30, aDeg: 15, cDeg: 45, feedMmMin: 3000 },
      { x: 50, y: 20, z: 10, aDeg: 15, cDeg: 45, feedMmMin: 3000 },
    ]);
    const bvhGen = channel.publishBvhNodes([
      {
        minX: 0,
        minY: 0,
        minZ: 0,
        maxX: 100,
        maxY: 50,
        maxZ: 50,
        leftOrLeafOffset: -1,
        rightOrCount: 2,
      },
    ]);

    expect(tpGen).toBe(1);
    expect(bvhGen).toBe(1);

    const tpView = channel.getToolpathGpuView();
    const bvhView = channel.getBvhGpuView();
    expect(tpView.length).toBe(2 * TOOLPATH_FLOATS_PER_POINT);
    expect(bvhView.length).toBe(1 * BVH_FLOATS_PER_NODE);
    expect(tpView[0]).toBe(10);
    expect(bvhView[4]).toBe(100);

    const writeBuffer = vi.fn();
    const upload = channel.uploadToWebGpuBuffers(
      { queue: { writeBuffer } },
      { toolpathBuffer: { id: 'tp' }, bvhBuffer: { id: 'bvh' } },
    );
    expect(upload.uploaded).toBe(true);
    expect(writeBuffer).toHaveBeenCalledTimes(2);
    expect(upload.toolpathBytes).toBe(tpView.byteLength);
    expect(upload.bvhBytes).toBe(bvhView.byteLength);
  });
});
