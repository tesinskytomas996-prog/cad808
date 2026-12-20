import { describe, expect, it } from 'vitest';
import type { MeshExportScene } from '../../data/adapters';
import { createWindowFrameAssembly } from '../assembly/windowFrameSample';
import {
  compensateJointToolpathPlan,
  computeThermalExpansionMm,
  DEFAULT_5AXIS_PROFILE_MACHINE,
  exportDrawingTemplateToDxf,
  exportValidatedManufacturingStandards,
  generateMiterJointPlan,
  generateOptimalProfileNesting,
  ParametricDrawingSyncEngine,
  parseGCodeToVerificationSteps,
  toolpathPlanToVerificationSteps,
  translateJointPlanToToolpaths,
  validateMeshSceneIntegrity,
  verifyNcWithDigitalTwinAsync,
} from './index';

function createClosedBoxScene(partId = 'frame_solid'): MeshExportScene {
  // Jednotková krychle 100×100×100 s konzistentní vnější orientací trojúhelníků
  const positions = new Float32Array([
    0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0,
    0, 0, 100, 100, 0, 100, 100, 100, 100, 0, 100, 100,
  ]);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array([
    // bottom (z=0, normal -z)
    0, 2, 1, 0, 3, 2,
    // top (z=100, normal +z)
    4, 5, 6, 4, 6, 7,
    // front (y=0, normal -y)
    0, 1, 5, 0, 5, 4,
    // back (y=100, normal +y)
    2, 3, 7, 2, 7, 6,
    // left (x=0, normal -x)
    0, 4, 7, 0, 7, 3,
    // right (x=100, normal +x)
    1, 2, 6, 1, 6, 5,
  ]);
  return {
    name: 'ClosedSolid',
    parts: [{ partId, name: 'Rám', positions, normals, indices }],
    edgeSegments: [],
  };
}

describe('CNC closed-loop manufacturing pipeline', () => {
  it('kompenzuje tepelnou dilataci hliníku i poloměr/opotřebení nástroje na 5-osých drahách', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const jointPlan = generateMiterJointPlan(asm, [
      {
        nodeId: 'n_tl',
        componentAId: asm.components[0]!.id,
        componentBId: asm.components[1]!.id,
        normalA: [1, 0, 0],
        normalB: [0, 1, 0],
        nodePositionMm: [1000, 0, 0],
        hardwareKind: 'corner_cleat',
      },
    ]);
    const rawToolpath = translateJointPlanToToolpaths(jointPlan);
    const compensated = compensateJointToolpathPlan(rawToolpath, {
      materialId: 'EN-AW-6063-T5',
      machiningTempC: 35, // +15 K oproti 20 °C
      toolDiameterMm: 10,
      toolWearOffsetMm: 0.2,
      compensationSide: 'left_g41',
    });

    const expectedThermal1000 = computeThermalExpansionMm(1000, 35, 23.4e-6, 20);
    expect(expectedThermal1000).toBeCloseTo(0.351, 3);
    expect(compensated.config.effectiveToolRadiusMm).toBeCloseTo(4.8, 3);
    expect(compensated.maxThermalShiftMm).toBeGreaterThan(0.2);

    const cutMove = compensated.operations.flatMap((o) => o.moves).find((m) => m.kind === 'cut');
    expect(cutMove).toBeDefined();
    expect(cutMove!.totalDeviationMm).toBeGreaterThan(4);
    expect(cutMove!.thermalDeltaMm[0]).not.toBe(0);
  });

  it('synchronizuje 3D geometrii spojů do 2D šablon a při změně přegeneruje pouze ovlivněné díly', () => {
    const syncEngine = new ParametricDrawingSyncEngine();
    const asm1 = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const nodes = [
      {
        nodeId: 'node_1',
        componentAId: asm1.components[0]!.id,
        componentBId: asm1.components[1]!.id,
        normalA: [1, 0, 0] as const,
        normalB: [0, 1, 0] as const,
        nodePositionMm: [0, 0, 0] as const,
        hardwareKind: 'corner_cleat' as const,
      },
    ];
    const first = syncEngine.sync(asm1, generateMiterJointPlan(asm1, nodes));
    expect(first.revision).toBe(1);
    expect(first.diff.addedIds.length).toBe(asm1.components.length);
    expect(first.totalFeatureCount).toBeGreaterThan(0);

    // Beze změny — nic se nepřegeneruje
    const unchanged = syncEngine.sync(asm1, generateMiterJointPlan(asm1, nodes));
    expect(unchanged.revision).toBe(1);
    expect(unchanged.diff.updatedIds).toEqual([]);

    // Změna délky první komponenty vyvolá inkrementální aktualizaci jen pro ni
    const targetId = asm1.components[0]!.id;
    const asm2 = {
      ...asm1,
      components: asm1.components.map((c) =>
        c.id === targetId ? { ...c, lengthMm: c.lengthMm + 120 } : c,
      ),
    };
    const updated = syncEngine.sync(asm2, generateMiterJointPlan(asm2, nodes));
    expect(updated.revision).toBe(2);
    expect(updated.diff.updatedIds).toEqual([targetId]);

    const dxf = exportDrawingTemplateToDxf(updated.templates.find((t) => t.componentId === targetId)!);
    expect(dxf).toContain('DRILL');
    expect(dxf).toContain('CIRCLE');
    expect(dxf).toContain('EOF');
  });

  it('validuje uzavřenost těles před exportem do STEP, IGES a DXF a zablokuje otevřenou síť', async () => {
    const asm = createWindowFrameAssembly({ widthMm: 1000, heightMm: 1000 });
    const closedScene = createClosedBoxScene();
    const closedCheck = validateMeshSceneIntegrity(closedScene);
    expect(closedCheck.valid).toBe(true);
    expect(closedCheck.allWatertight).toBe(true);
    expect(closedCheck.parts[0]!.signedVolumeMm3).toBeCloseTo(1_000_000, 1);

    const okExport = await exportValidatedManufacturingStandards({
      assembly: asm,
      formats: ['step', 'iges', 'dxf'],
      meshScene: closedScene,
      blockOnIntegrityFailure: true,
    });
    expect(okExport.ok).toBe(true);
    expect(okExport.artifacts.length).toBe(3);

    // Otevřená síť (odebereme jednu stěnu) musí být zablokována
    const openScene: MeshExportScene = {
      ...closedScene,
      parts: [
        {
          ...closedScene.parts[0]!,
          indices: closedScene.parts[0]!.indices.slice(0, 30),
        },
      ],
    };
    const blocked = await exportValidatedManufacturingStandards({
      assembly: asm,
      formats: ['step'],
      meshScene: openScene,
      blockOnIntegrityFailure: true,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.artifacts.length).toBe(0);
    expect(blocked.integrityReport?.allWatertight).toBe(false);
    expect(blocked.errors.some((e) => e.includes('otevřených hran'))).toBe(true);
  });

  it('minimalizuje odpad při 1D hnízdění prutů, využije zbytky a zachová bilanci materiálu', () => {
    const result = generateOptimalProfileNesting(
      [
        { id: 'p1', profileCode: 'C4600', lengthMm: 1850, startCutAngleDeg: 45, endCutAngleDeg: 45 },
        { id: 'p2', profileCode: 'C4600', lengthMm: 1850, startCutAngleDeg: 45, endCutAngleDeg: 45 },
        { id: 'p3', profileCode: 'C4600', lengthMm: 1450, startCutAngleDeg: 45, endCutAngleDeg: 45 },
        { id: 'p4', profileCode: 'C4600', lengthMm: 950, startCutAngleDeg: 90, endCutAngleDeg: 90 },
      ],
      {
        stockBars: [
          { id: 'rem_1', profileCode: 'C4600', lengthMm: 2100, isRemnant: true, availableCount: 1 },
          { id: 'new_6000', profileCode: 'C4600', lengthMm: 6000 },
        ],
        kerfMm: 4,
        leadingTrimMm: 15,
        trailingTrimMm: 15,
        minReusableRemnantMm: 500,
        miterPairSavingMm: 25,
      },
    );

    expect(result.oversizedPieces.length).toBe(0);
    expect(result.strategyComparison.length).toBe(3);
    expect(result.bars.some((b) => b.isFromRemnant)).toBe(true);
    expect(result.conservationErrorMm).toBeLessThan(0.01);
    expect(result.utilizationPct).toBeGreaterThan(70);
  });

  it('asynchronně verifikuje NC kód na digitálním dvojčeti stroje a zachytí limity os i kolizi se svěrákem', async () => {
    const gcode = [
      'G0 X0 Y0 Z80 A0 C0',
      'G1 X120 Y50 Z10 A120 C0 F15000 S28000',
      'G0 X120 Y50 Z10',
    ].join('\n');

    const steps = parseGCodeToVerificationSteps(gcode);
    const machine = {
      ...DEFAULT_5AXIS_PROFILE_MACHINE,
      clampingFixtures: [
        {
          id: 'clamp_1',
          label: 'Svěrák č. 1',
          min: [100, 30, 0] as const,
          max: [140, 70, 35] as const,
        },
      ],
    };

    const report = await verifyNcWithDigitalTwinAsync(steps, machine, {
      sampleSpacingMm: 10,
      chunkSize: 1,
    });
    expect(report.safeToRun).toBe(false);
    expect(report.cancelled).toBe(false);
    const codes = new Set(report.violations.map((v) => v.code));
    expect(codes.has('ROTARY_LIMIT_AC')).toBe(true);
    expect(codes.has('FEED_LIMIT_EXCEEDED')).toBe(true);
    expect(codes.has('SPINDLE_LIMIT_EXCEEDED')).toBe(true);
    expect(codes.has('CLAMP_COLLISION')).toBe(true);

    // Ověření průchodu také ze strukturálního plánu drah + zrušení přes AbortSignal
    const asm = createWindowFrameAssembly({ widthMm: 1000, heightMm: 1000 });
    const toolpath = translateJointPlanToToolpaths(
      generateMiterJointPlan(asm, [
        {
          nodeId: 'n1',
          componentAId: asm.components[0]!.id,
          componentBId: asm.components[1]!.id,
          normalA: [1, 0, 0],
          normalB: [0, 1, 0],
          nodePositionMm: [0, 0, 0],
        },
      ]),
    );
    const controller = new AbortController();
    controller.abort();
    const cancelled = await verifyNcWithDigitalTwinAsync(
      toolpathPlanToVerificationSteps(toolpath),
      DEFAULT_5AXIS_PROFILE_MACHINE,
      { signal: controller.signal },
    );
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.safeToRun).toBe(false);
  });
});
