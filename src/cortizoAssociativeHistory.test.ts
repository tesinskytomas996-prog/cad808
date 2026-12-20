import { describe, expect, it } from 'vitest';
import { CortizoProfileBoundaryParser } from './data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from './data/cortizo/schema';
import { CortizoThermalBridgeCalculator } from './data/cortizo/thermalBridgeCalculator';
import { CortizoAssociativeHistory } from './app/cortizoAssociativeHistory';

function makeProfile(
  code: string,
  system: string,
  ptmMm?: number,
): ProfileRecord {
  return {
    schemaVersion: 1,
    code,
    category: 'frame',
    system,
    type: 'outer_frame',
    descriptionCs: `Profil ${code}`,
    descriptionEs: '',
    weightGPerM: 1680,
    surfaceDm2PerM: 4.8,
    depthMm: ptmMm ? 70 : 45,
    ptmMm,
    note: '',
    crossSection: {
      source: 'contour',
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [ptmMm ? 70 : 45, 0] },
        { kind: 'line', start: [ptmMm ? 70 : 45, 0], end: [ptmMm ? 70 : 45, 48] },
        { kind: 'line', start: [ptmMm ? 70 : 45, 48], end: [0, 48] },
        { kind: 'line', start: [0, 48], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: false,
  };
}

describe('CortizoThermalBridgeCalculator & CortizoAssociativeHistory', () => {
  it('maps Cortizo catalog material constants and thermal-break Uf estimates onto DAG node specs', () => {
    const parser = new CortizoProfileBoundaryParser();
    const calc = new CortizoThermalBridgeCalculator(parser);

    const cor70 = parser.loadGeometricSection(makeProfile('COR-70-EVO', 'COR 70 Evolution', 32));
    const cor2000 = parser.loadGeometricSection(makeProfile('COR-2000-STD', 'COR 2000'));

    const res70 = calc.evaluate({
      profile: cor70.validated,
      boundary: cor70.boundary,
      lengthMm: 1400,
      exteriorTempC: -10,
      interiorTempC: 21,
      designLoadN: 160,
    });
    const res2000 = calc.evaluate({
      profile: cor2000.validated,
      boundary: cor2000.boundary,
      lengthMm: 1400,
      exteriorTempC: -10,
      interiorTempC: 21,
      designLoadN: 160,
    });

    expect(res70.constants.hasThermalBreak).toBe(true);
    expect(res70.ufEstimateWPerM2K).toBeLessThan(res2000.ufEstimateWPerM2K);
    expect(res70.condensationRisk).toBe(false);
    expect(res2000.condensationRisk).toBe(true);
    expect(res70.axialThermalExpansionMm).toBeLessThan(0);
    expect(res70.thermalBowEstimateMm).toBeGreaterThan(0);
    expect(res70.thermalStressEstimateMPa).toBeGreaterThan(0);

    const nodeSpec = calc.toDagNodeSpec(res70, ['profile:COR-70-EVO', 'boundary:COR-70-EVO']);
    expect(nodeSpec.id).toBe('thermal_bridge:COR-70-EVO');
    expect(nodeSpec.payload['ufEstimateWPerM2K']).toBe(res70.ufEstimateWPerM2K);
    expect(nodeSpec.payload['conductivityWPerMK']).toBe(0.3);
    expect(nodeSpec.payload['isothermCount']).toBe(9);
  });

  it('automatically recalculates ProfileBoundary, thermal bridge, and 5-axis NC toolpaths across modeling history with undo/redo', () => {
    const history = new CortizoAssociativeHistory({
      profile: makeProfile('COR-70-EVO', 'COR 70 Evolution', 32),
      jointId: 'miter-bl',
      initialParams: {
        lengthMm: 1200,
        exteriorTempC: 20,
        interiorTempC: 21,
        coatingThicknessUm: 80,
        miterAngleDeg: 45,
        toleranceClass: 'medium',
        designLoadN: 120,
      },
    });

    const s0 = history.getSnapshot();
    expect(s0.canUndo).toBe(false);
    expect(s0.thermalBridge.axialThermalExpansionMm).toBe(0);
    expect(s0.ncOperation.miterAngleDeg).toBe(45);

    const nodes0 = s0.graph.getActiveRevision().nodes;
    expect(nodes0['cam_5axis:miter-bl']!.dependsOn).toContain('thermal_bridge:COR-70-EVO');

    // Parametric edits automatically update thermal bridge & 5-axis NC toolpath
    const s1 = history.applyFeature('temp_shift', 'Zimní provoz -12 °C', {
      exteriorTempC: -12,
    });
    expect(s1.thermalBridge.axialThermalExpansionMm).toBeLessThan(0);

    const s2 = history.applyFeature('coating_change', 'Silnější práškový lak 150 µm', {
      coatingThicknessUm: 150,
    });
    expect(s2.ncOperation.compensatedOffsetMm).toBeGreaterThan(
      s1.ncOperation.compensatedOffsetMm,
    );
    expect(s2.ncOperation.gcode).toContain('COATING_COMP=0.3mm');

    const s3 = history.applyFeature('miter_angle_change', 'Šikmý roh 30°', {
      miterAngleDeg: 30,
    });
    expect(s3.ncOperation.miterAngleDeg).toBe(30);
    expect(s3.ncOperation.miterOffsetMm).not.toBe(s2.ncOperation.miterOffsetMm);

    // Undo restores previous NC code & geometry deterministically
    const back = history.undo();
    expect(back.ncOperation.miterAngleDeg).toBe(45);
    expect(back.ncOperation.gcode).toContain('COATING_COMP=0.3mm');
    expect(back.canRedo).toBe(true);

    // Redo re-applies 30° miter operation
    const fwd = history.redo();
    expect(fwd.ncOperation.miterAngleDeg).toBe(30);
    expect(fwd.canRedo).toBe(false);

    // New edit after undo truncates old redo branch
    history.undo();
    const branched = history.applyFeature('profile_resize', 'Prodloužení profilu', {
      lengthMm: 1850,
    });
    expect(branched.canRedo).toBe(false);
    expect(history.getTimeline().length).toBe(4);
    expect(Math.abs(branched.thermalBridge.axialThermalExpansionMm)).toBeGreaterThan(
      Math.abs(s1.thermalBridge.axialThermalExpansionMm),
    );
  });
});
