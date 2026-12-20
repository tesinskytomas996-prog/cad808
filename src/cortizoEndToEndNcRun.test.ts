import { describe, expect, it } from 'vitest';
import { CortizoProfileBoundaryParser } from './data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from './data/cortizo/schema';
import { buildManufacturingReleasePackage, generateProductionBundleFiles } from './app/manufacturingReleasePackage';
import { ProjectContext } from './app/projectContext';
import { buildFiveAxisMiterOperationFromBoundary } from './extensions/manufacturing/fiveAxisNcContract';
import { validateNcAgainstProfileBvhAsync } from './extensions/manufacturing/continuousNcBvhValidator';

function makeCor70FrameSample(): ProfileRecord {
  return {
    schemaVersion: 1,
    code: 'COR-70-FRAME',
    category: 'frame',
    system: 'COR 70 Evolution',
    type: 'outer_frame',
    descriptionCs: 'Ukázkový obvodový rám COR 70 (čeká na ověřený DXF katalog)',
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: 70,
    ptmMm: 32,
    note: '',
    crossSection: {
      source: 'equivalent',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [70, 0] },
        { kind: 'line', start: [70, 0], end: [70, 48] },
        { kind: 'line', start: [70, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: true,
  };
}

describe('End-to-end 5-axis NC code generation, BVH validation & production bundle for Cortizo profile', () => {
  it('generates a real 5-axis miter NC program, validates it asynchronously against BVH, and packages BOM + docs', async () => {
    const profile = makeCor70FrameSample();
    const ctx = new ProjectContext({
      profiles: [profile],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 32,
        designWindForceN: 120,
        coatingThicknessUm: 80,
        toleranceClass: 'medium',
      },
    });

    const snapshot = ctx.getSnapshot();
    const parser = new CortizoProfileBoundaryParser();
    const section = parser.loadGeometricSection(profile);
    const isotherms = parser.extractIsothermPoints(section.boundary, {
      exteriorTempC: snapshot.workspaceState.activeParams.ambientTempC,
      interiorTempC: 21,
    });

    const ncOp = buildFiveAxisMiterOperationFromBoundary({
      operationId: 'OP-COR70-MITER-01',
      jointId: 'miter-bl',
      kind: 'miter_45',
      boundary: section.boundary,
      isotherms,
      miterAngleDeg: 45,
      originMm: [0, 0, 0],
      toolDiameterMm: 10,
      coatingThicknessUm: 80,
      toleranceClass: 'medium',
    });

    expect(ncOp.gcode).toContain('G90 G21 G17');
    expect(ncOp.gcode).toContain('A45.00 C45.00');
    expect(ncOp.gcode).toContain('COATING_COMP=0.16mm');
    expect(ncOp.trajectory.length).toBe(4);

    // Ověření asynchronním BVH validátorem mimo tělo neporušené části profilu
    const bvhReport = await validateNcAgainstProfileBvhAsync(
      ncOp.gcode,
      [
        {
          componentId: 'adjacent-sash',
          profileCode: 'COR-70-SASH',
          min: [300, 300, -100],
          max: [900, 900, 100],
          protectBodyIntegrity: true,
        },
      ],
      {
        coatingThicknessMm: 0.08,
        allowedCutPenetrationMm: 0.25,
        toolRadiusMm: 5,
      },
    );

    expect(bvhReport.safe).toBe(true);
    expect(bvhReport.checkedSteps).toBeGreaterThan(0);
    expect(bvhReport.violations).toEqual([]);

    const pkg = buildManufacturingReleasePackage(snapshot);
    const bundle = generateProductionBundleFiles(pkg);
    expect(bundle.readyForProduction).toBe(true);
    expect(bundle.files.some((f) => f.path === 'nc/miter-bl.nc')).toBe(true);
    expect(bundle.files.some((f) => f.path === 'bom.csv')).toBe(true);
  });
});
