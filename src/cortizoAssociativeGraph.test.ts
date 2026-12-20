import { describe, expect, it } from 'vitest';
import {
  assertCortizoProfileForDag,
  isProfileRecordLike,
  isValidatedCortizoDagProfile,
  validateCortizoProfileForDag,
} from './data/cortizo/dagProfileGuards';
import type { ProfileRecord } from './data/cortizo/schema';
import {
  ASSOCIATIVE_NODE_IDS,
  createAssociativeCortizoEngine,
  transformBimBindingsToDagNodes,
} from './app/cortizoAssociativeGraph';

function makeCatalogProfile(
  code: string,
  source: 'contour' | 'equivalent' | undefined,
  weightGPerM = 1520,
): ProfileRecord {
  const base: ProfileRecord = {
    schemaVersion: 1,
    code,
    category: 'frame',
    system: 'COR 60',
    type: 'outer_frame',
    descriptionCs: `Hliníkový profil ${code}`,
    descriptionEs: '',
    weightGPerM,
    surfaceDm2PerM: 4.3,
    depthMm: 60,
    ptmMm: 24,
    note: '',
  };

  if (!source) return base;
  return {
    ...base,
    crossSection: {
      source,
      outerLoop: [
        { kind: 'line', start: [0, 0], end: [60, 0] },
        { kind: 'line', start: [60, 0], end: [60, 42] },
        { kind: 'line', start: [60, 42], end: [0, 42] },
        { kind: 'line', start: [0, 42], end: [0, 0] },
      ],
      holes: [],
    },
    approximate: source === 'equivalent',
  };
}

describe('Cortizo strict type guards & unified associative DAG engine', () => {
  it('validates real Cortizo profiles and rejects malformed inputs via runtime type guards', () => {
    const raw = makeCatalogProfile('COR-60-FRAME', 'contour');
    expect(isProfileRecordLike(raw)).toBe(true);

    const validated = assertCortizoProfileForDag(raw);
    expect(isValidatedCortizoDagProfile(validated)).toBe(true);
    expect(validated.hasThermalBreak).toBe(true);
    expect(validated.verifiedFromCatalog).toBe(true);
    expect(validated.approximate).toBe(false);
    expect(validated.estimatedInertiaMm4).toBeGreaterThan(0);
    expect(validated.areaMm2).toBeGreaterThan(100);

    // Malformed inputs must fail cleanly without throwing inside solver
    expect(isValidatedCortizoDagProfile(null)).toBe(false);
    expect(isValidatedCortizoDagProfile({ ...validated, weightGPerM: Number.NaN })).toBe(false);
    expect(isValidatedCortizoDagProfile({ ...validated, areaMm2: 1 })).toBe(false);
    expect(isValidatedCortizoDagProfile({ ...validated, crossSectionSource: 'unknown' })).toBe(false);

    const bad = validateCortizoProfileForDag({
      code: '',
      weightGPerM: -50,
      surfaceDm2PerM: 4,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.length).toBeGreaterThan(0);
    }

    expect(() => assertCortizoProfileForDag({ code: 'BAD', weightGPerM: 1 })).toThrow(
      /Neplatný Cortizo profil/,
    );
  });

  it('transforms validated BIM bindings and material properties directly into DAG nodes', () => {
    const frame = makeCatalogProfile('COR-60-FRAME', 'equivalent');
    const transom = makeCatalogProfile('COR-60-TRANSOM', 'equivalent', 1320);

    const transformed = transformBimBindingsToDagNodes({
      profiles: [frame, transom],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 20,
        designWindForceN: 140,
        coatingThicknessUm: 80,
      },
    });

    expect(transformed.validatedProfiles.length).toBe(2);
    const profileNode = transformed.nodes.find((n) => n.id === 'profile:COR-60-FRAME');
    expect(profileNode).toBeDefined();
    expect(profileNode!.payload['thermalBreakMaterial']).toBe('PA66 GF25');
    expect(profileNode!.payload['hasThermalBreak']).toBe(true);
    expect(profileNode!.payload['estimatedInertiaMm4']).toBeGreaterThan(0);
    expect(profileNode!.approximate).toBe(true);

    const docsNode = transformed.nodes.find((n) => n.id === ASSOCIATIVE_NODE_IDS.docs);
    expect(docsNode).toBeDefined();
    expect(docsNode!.dependsOn).toContain(ASSOCIATIVE_NODE_IDS.bim);
    expect(docsNode!.dependsOn).toContain(ASSOCIATIVE_NODE_IDS.cam);
  });

  it('recomputes geometry, thermal/stiffness, BIM/BOM, 5-axis NC G-code, and docs reactively on every parameter change', () => {
    const frame = makeCatalogProfile('COR-60-FRAME', 'contour');
    const transom = makeCatalogProfile('COR-60-TRANSOM', 'contour', 1320);

    const engine = createAssociativeCortizoEngine({
      profiles: [frame, transom],
      initialParams: {
        widthMm: 1200,
        heightMm: 1400,
        ambientTempC: 20,
        designWindForceN: 120,
        coatingThicknessUm: 80,
        toleranceClass: 'medium',
      },
    });

    const initial = engine.getSnapshot();
    expect(initial.camOutput.allProfilesVerified).toBe(true);
    expect(initial.camOutput.jointNcPrograms.length).toBeGreaterThan(0);
    expect(initial.docsOutput.totalNcLines).toBeGreaterThan(0);
    expect(initial.thermalStiffness.maxThermalExpansionMm).toBe(0);

    // 1. Change width -> updates BOM weight, 5-axis cut lengths & docs; skips unrelated branch
    const wider = engine.updateParameter('widthMm', 1800);
    expect(wider.lastDiff.recomputedNodeIds).toContain(ASSOCIATIVE_NODE_IDS.geometry);
    expect(wider.lastDiff.recomputedNodeIds).toContain(ASSOCIATIVE_NODE_IDS.bim);
    expect(wider.lastDiff.recomputedNodeIds).toContain(ASSOCIATIVE_NODE_IDS.cam);
    expect(wider.lastDiff.recomputedNodeIds).toContain(ASSOCIATIVE_NODE_IDS.docs);
    expect(wider.lastDiff.skippedCleanNodeIds).toContain(ASSOCIATIVE_NODE_IDS.staticMeta);
    expect(wider.bimBundle.totalWeightKg).toBeGreaterThan(initial.bimBundle.totalWeightKg);
    expect(wider.camOutput.totalGrossCutLengthMm).toBeGreaterThan(
      initial.camOutput.totalGrossCutLengthMm,
    );

    // 2. Change ambient temperature -> updates thermal expansion & nonlinear stress
    const hot = engine.updateParameter('ambientTempC', 55);
    expect(hot.thermalStiffness.maxThermalExpansionMm).toBeGreaterThan(0);
    expect(hot.bimBundle.maxThermalExpansionMm).toBeGreaterThan(0);
    expect(hot.bimBundle.nonlinearMaxStressMPa).toBeGreaterThan(
      wider.bimBundle.nonlinearMaxStressMPa,
    );
    expect(hot.lastDiff.skippedCleanNodeIds).toContain(ASSOCIATIVE_NODE_IDS.staticMeta);

    // 3. Change powder coating thickness -> immediately recalculates 5-axis NC tool offset & G-code
    const coated = engine.updateParameter('coatingThicknessUm', 140);
    expect(coated.camOutput.jointNcPrograms[0]!.compensatedCutOffsetMm).toBeGreaterThan(
      hot.camOutput.jointNcPrograms[0]!.compensatedCutOffsetMm,
    );
    expect(coated.camOutput.jointNcPrograms[0]!.gcode).toContain('COATING_COMP=0.28mm');
    expect(coated.lastDiff.skippedCleanNodeIds).toContain(ASSOCIATIVE_NODE_IDS.staticMeta);

    // 4. Reject out-of-range parameter updates safely
    expect(() => engine.updateParameter('widthMm', 50)).toThrow(/Neplatná hodnota/);
  });

  it('rejects corrupt profiles before creating the associative DAG', () => {
    expect(() =>
      createAssociativeCortizoEngine({
        profiles: [{ code: 'BROKEN', weightGPerM: -10 } as unknown as ProfileRecord],
        initialParams: {
          widthMm: 1000,
          heightMm: 1200,
          ambientTempC: 20,
          designWindForceN: 100,
          coatingThicknessUm: 80,
        },
      }),
    ).toThrow(/Neplatný Cortizo profil/);
  });
});
