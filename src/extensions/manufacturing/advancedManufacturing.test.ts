import { describe, expect, it } from 'vitest';
import { createWindowFrameAssembly } from '../assembly/windowFrameSample';
import { AssociativeBomEngine } from '../assembly/associativeBom';
import {
  computeIntersectionFromNormals,
  generateMiterJointPlan,
} from './miterCutGenerator';
import { validateCortizoTolerances } from './cortizoToleranceValidator';
import { exportManufacturingDocumentation } from './manufacturingDocExporter';

describe('extensions/manufacturing - miter generator, associative BOM, tolerances, doc export', () => {
  it('vypočítá úhel průniku z normál, aplikuje odpočty kování a vygeneruje 5osá NC data', () => {
    const geom = computeIntersectionFromNormals([1, 0, 0], [0, 1, 0]);
    expect(geom.valid).toBe(true);
    expect(geom.intersectionAngleDeg).toBeCloseTo(90, 1);
    expect(geom.miterAngleDeg).toBeCloseTo(45, 1);

    const deg = computeIntersectionFromNormals([1, 0, 0], [1, 0, 0]);
    expect(deg.valid).toBe(false);
    expect(deg.error).toContain('kolineární');

    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const plan = generateMiterJointPlan(asm, [
      {
        nodeId: 'node_bl',
        componentAId: 'rail-bottom',
        componentBId: 'stile-left',
        normalA: [1, 0, 0],
        normalB: [0, 1, 0],
        nodePositionMm: [0, 0, 0],
        hardwareKind: 'tilt_turn_gear',
        endA: 'start',
        endB: 'start',
        bladeKerfMm: 3.2,
      },
    ]);

    expect(plan.valid).toBe(true);
    expect(plan.joints).toHaveLength(1);
    expect(plan.ncOperations).toHaveLength(2);
    expect(plan.ncOperations[0]?.ncBlock).toContain('A');
    expect(plan.ncOperations[0]?.ncBlock).toContain('C');
    const bottom = plan.members.find((m) => m.componentId === 'rail-bottom')!;
    expect(bottom.hardwareDeductionMm).toBe(4);
    expect(bottom.netCutLengthMm).toBe(1196);
    expect(bottom.grossCutLengthMm).toBeGreaterThan(bottom.netCutLengthMm);
  });

  it('asociativní BOM v reálném čase přepočítá délky, řezný plán, spojovací materiál i těsnění', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const engine = new AssociativeBomEngine(asm, [], {
      stockBarLengthMm: 6000,
      kerfMm: 3.2,
    });

    const snapshots: number[] = [];
    engine.subscribe((snap) => snapshots.push(snap.version));

    const initial = engine.getSnapshot();
    expect(initial.totals.stockBarsCount).toBeGreaterThanOrEqual(1);
    expect(initial.cuttingPlan.conservationErrorMm).toBeLessThan(1e-4);
    expect(initial.fasteners.length).toBeGreaterThanOrEqual(2);
    expect(initial.gaskets).toHaveLength(3);

    const updated = engine.updateDimensions({ widthMm: 1600, heightMm: 1800 });
    expect(updated.version).toBe(2);
    expect(snapshots).toEqual([1, 2]);
    expect(updated.dimensionsMm.widthMm).toBe(1600);
    expect(updated.dimensionsMm.heightMm).toBe(1800);
    expect(updated.totals.totalNetLengthM).toBeGreaterThan(initial.totals.totalNetLengthM);
    expect(updated.totals.totalGasketLengthM).toBeGreaterThan(initial.totals.totalGasketLengthM);
    expect(updated.cuttingPlan.conservationErrorMm).toBeLessThan(1e-4);
  });

  it('validátor tolerancí Cortizo detekuje úhlové, spárové i tepelné odchylky a označí neověřené tabulky', () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const okReport = validateCortizoTolerances(asm, 'COR 70 Evolution', {
      observations: [
        {
          jointId: 'corner_1',
          measuredAngleDeg: 45.05,
          expectedAngleDeg: 45,
          measuredGapMm: 0.1,
          thermalBreakMismatchMm: 0.1,
        },
      ],
    });
    expect(okReport.valid).toBe(true);
    expect(okReport.verifiedFromCatalog).toBe(false);
    expect(okReport.status).toBe('warning');

    const badReport = validateCortizoTolerances(asm, 'COR 70 Evolution', {
      observations: [
        {
          jointId: 'corner_1',
          measuredAngleDeg: 46.5,
          expectedAngleDeg: 45,
          measuredGapMm: 0.9,
          thermalBreakMismatchMm: 0.8,
        },
      ],
    });
    expect(badReport.valid).toBe(false);
    expect(badReport.status).toBe('fail');
    expect(badReport.violations.some((v) => v.code === 'E_TOL_ANGLE')).toBe(true);
    expect(badReport.violations.some((v) => v.code === 'E_TOL_GAP')).toBe(true);
    expect(badReport.violations.some((v) => v.code === 'E_TOL_THERMAL_BREAK')).toBe(true);
  });

  it('exportní modul vygeneruje validované STEP, IGES a DXF a blokuje export při chybě tolerancí', async () => {
    const asm = createWindowFrameAssembly({ widthMm: 1200, heightMm: 1500 });
    const bundle = await exportManufacturingDocumentation({
      assembly: asm,
      formats: ['step', 'iges', 'dxf'],
      projectionPlane: 'front',
    });

    expect(bundle.ok).toBe(true);
    expect(bundle.artifacts).toHaveLength(3);
    expect(bundle.artifacts.every((a) => a.validated)).toBe(true);
    expect(bundle.artifacts.find((a) => a.format === 'step')?.content).toContain('ISO-10303-21');
    expect(bundle.artifacts.find((a) => a.format === 'iges')?.content).toContain('S      1');
    expect(bundle.artifacts.find((a) => a.format === 'dxf')?.content).toContain('ENTITIES');

    const failedTol = validateCortizoTolerances(asm, 'COR 60', {
      observations: [{ jointId: 'j1', measuredAngleDeg: 49, expectedAngleDeg: 45 }],
    });
    const blocked = await exportManufacturingDocumentation({
      assembly: asm,
      formats: ['step'],
      toleranceReport: failedTol,
      blockOnToleranceFailure: true,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.errors[0]).toContain('zablokován');
  });
});
