import { describe, expect, it } from 'vitest';
import { evaluateCortizoCut } from './data/cortizo/miterCutOffsets';
import type { ProfileRecord } from './data/cortizo/schema';
import { ReactiveStateBridge } from './app/reactiveStateBridge';
import type { DagNode } from './app/state/dependencyGraph';
import { createWindowFrameAssembly } from './extensions/assembly/windowFrameSample';
import {
  buildCortizoBimAssociativeBundle,
  type BimAssociativeBundle,
} from './extensions/manufacturing';

function makeProfile(
  code: string,
  source: 'contour' | 'equivalent' | undefined,
): ProfileRecord {
  const base: ProfileRecord = {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 60',
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1520,
    surfaceDm2PerM: 4.3,
    depthMm: 60,
    note: '',
  };

  if (!source) return base;
  return {
    ...base,
    crossSection: {
      source,
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [60, 0] },
        { kind: 'line', start: [60, 0], end: [60, 40] },
        { kind: 'line', start: [60, 40], end: [0, 40] },
        { kind: 'line', start: [0, 40], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: source === 'equivalent',
  };
}

describe('Cortizo BIM associative bundle & DAG stability', () => {
  it('computes thermal expansion, inertia, IFC classes and honest catalog verification flags', () => {
    const assembly = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1400 });
    const unverifiedCatalog = new Map<string, ProfileRecord>([
      ['COR-60-FRAME', makeProfile('COR-60-FRAME', 'equivalent')],
      ['COR-60-TRANSOM', makeProfile('COR-60-TRANSOM', undefined)],
    ]);

    const cold = buildCortizoBimAssociativeBundle({
      assembly,
      profileCatalog: unverifiedCatalog,
      ambientTempC: -10,
      referenceTempC: 20,
      designWindForceN: 150,
    });
    const hot = buildCortizoBimAssociativeBundle({
      assembly,
      profileCatalog: unverifiedCatalog,
      ambientTempC: 45,
      referenceTempC: 20,
      designWindForceN: 150,
    });

    expect(cold.ifcWindowClass).toBe('IfcWindow');
    expect(cold.items.length).toBe(assembly.components.length);
    expect(cold.items.every((i) => i.ifcClass === 'IfcMember')).toBe(true);
    expect(cold.items.every((i) => i.estimatedInertiaMm4 > 0)).toBe(true);
    expect(cold.items.every((i) => i.verifiedFromCatalog === false)).toBe(true);
    expect(cold.bomNotices_cs.some((n) => n.includes('DXF/PDF'))).toBe(true);

    expect(cold.maxThermalExpansionMm).toBeLessThan(0);
    expect(hot.maxThermalExpansionMm).toBeGreaterThan(0);
    expect(hot.nonlinearMaxStressMPa).toBeGreaterThan(0);
    expect(typeof hot.coupledStiffnessWithinTolerance).toBe('boolean');

    // When all profiles provide verified contour cross-sections, notice disappears
    const verifiedCatalog = new Map<string, ProfileRecord>([
      ['COR-60-FRAME', makeProfile('COR-60-FRAME', 'contour')],
      ['COR-60-TRANSOM', makeProfile('COR-60-TRANSOM', 'contour')],
    ]);
    const verified = buildCortizoBimAssociativeBundle({
      assembly,
      profileCatalog: verifiedCatalog,
      ambientTempC: 20,
    });
    expect(verified.items.every((i) => i.verifiedFromCatalog === true)).toBe(true);
    expect(verified.bomNotices_cs.some((n) => n.includes('DXF/PDF'))).toBe(false);
    expect(verified.maxThermalExpansionMm).toBe(0);
  });

  it('propagates parameter updates selectively across ReactiveStateBridge to BIM/BOM outputs', () => {
    const nodes: DagNode[] = [
      {
        id: 'param-window',
        kind: 'parameter',
        label: 'Parametry okna',
        dependsOn: [],
        payload: { widthMm: 1200, ambientTempC: 20 },
        approximate: true,
        provenance: {},
      },
      {
        id: 'assembly-node',
        kind: 'feature',
        label: 'Sestava rámu',
        dependsOn: ['param-window'],
        payload: {},
        approximate: true,
        provenance: {},
      },
      {
        id: 'bim-node',
        kind: 'result',
        label: 'BIM a kusovník',
        dependsOn: ['assembly-node', 'param-window'],
        payload: {},
        approximate: true,
        provenance: {},
      },
      {
        id: 'unrelated-branch',
        kind: 'result',
        label: 'Nezávislá větev',
        dependsOn: [],
        payload: { staticLabel: 'OK' },
        approximate: false,
        provenance: {},
      },
    ];

    const catalog = new Map<string, ProfileRecord>([
      ['COR-60-FRAME', makeProfile('COR-60-FRAME', 'contour')],
      ['COR-60-TRANSOM', makeProfile('COR-60-TRANSOM', 'contour')],
    ]);

    const bridge = new ReactiveStateBridge(nodes, [
      { id: 'widthMm', label: 'Šířka', expression: '1200', unit: 'mm', min: 400, max: 3000 },
      { id: 'ambientTempC', label: 'Teplota', expression: '20', unit: 'count', min: -30, max: 70 },
    ]);

    let bimComputes = 0;
    bridge.registerComputeHandler('assembly-node', (_node, _deps, params) =>
      createWindowFrameAssembly({ widthMm: params['widthMm'] ?? 1200, heightMm: 1400 }),
    );
    bridge.registerComputeHandler('bim-node', (_node, deps, params) => {
      bimComputes += 1;
      const asm = deps['assembly-node'] as ReturnType<typeof createWindowFrameAssembly>;
      return buildCortizoBimAssociativeBundle({
        assembly: asm,
        profileCatalog: catalog,
        ambientTempC: params['ambientTempC'] ?? 20,
      });
    });

    const initial = bridge.recomputeDirty();
    expect(initial.recomputedNodeIds).toContain('bim-node');
    const bimInitial = bridge.getNodeValue<BimAssociativeBundle>('bim-node')!;
    expect(bimInitial.totalWeightKg).toBeGreaterThan(0);

    // Update ambient temperature — must selectively recompute dependent nodes and skip unrelated branch
    const updateTemp = bridge.updateParameterFromUi('ambientTempC', '50', 'param-window');
    expect(updateTemp.paramResult.valid).toBe(true);
    const diffTemp = bridge.recomputeDirty();
    expect(diffTemp.recomputedNodeIds).toContain('bim-node');
    expect(diffTemp.skippedCleanNodeIds).toContain('unrelated-branch');
    expect(bimComputes).toBe(2);

    const bimHot = bridge.getNodeValue<BimAssociativeBundle>('bim-node')!;
    expect(bimHot.maxThermalExpansionMm).toBeGreaterThan(0);
    expect(bimHot.totalWeightKg).toBe(bimInitial.totalWeightKg);

    // Update width — must increase total BOM weight and keep unrelated branch untouched
    bridge.updateParameterFromUi('widthMm', '1800', 'param-window');
    const diffWidth = bridge.recomputeDirty();
    expect(diffWidth.skippedCleanNodeIds).toContain('unrelated-branch');
    const bimWider = bridge.getNodeValue<BimAssociativeBundle>('bim-node')!;
    expect(bimWider.totalWeightKg).toBeGreaterThan(bimHot.totalWeightKg);
  });

  it('flags out-of-range polyamide thermal break offsets in miterCutOffsets', () => {
    const valid = evaluateCortizoCut({
      profileCode: 'COR-60-FRAME',
      systemSeries: 'COR 60',
      overallDimensionMm: 1200,
      profileDepthMm: 60,
      sightWidthMm: 50,
      startCutAngleDeg: 45,
      endCutAngleDeg: 45,
      polyamideOffsetMm: 27,
    });
    expect(valid.thermalBreakMismatchMm).toBe(0);
    expect(valid.thermalBreakContinuous).toBe(true);

    const invalid = evaluateCortizoCut({
      profileCode: 'COR-60-FRAME',
      systemSeries: 'COR 60',
      overallDimensionMm: 1200,
      profileDepthMm: 60,
      sightWidthMm: 50,
      startCutAngleDeg: 45,
      endCutAngleDeg: 45,
      polyamideOffsetMm: 80,
    });
    expect(invalid.thermalBreakMismatchMm).toBeGreaterThan(0);
    expect(invalid.thermalBreakContinuous).toBe(false);
  });
});
