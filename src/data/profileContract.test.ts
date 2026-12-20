import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ALUMINUM_MATERIAL,
  loadProfileGeometry,
  migrateProfileInputToLatest,
  PROFILE_CONTRACT_VERSION,
  toProfileGeometry,
  type ProfileGeometry,
  type ProfileInputV2,
} from './profileContract';
import { profileRecordSchema } from './cortizo/schema';

describe('data/profileContract (schémata, z.infer, superRefine, migrace a ProfileGeometry)', () => {
  const validV2Input: ProfileInputV2 = {
    schemaVersion: PROFILE_CONTRACT_VERSION,
    metadata: {
      code: 'COR-6022',
      system: 'COR 60',
      type: 'Okenní rám',
      category: 'COR 60 – Okenní rám',
      descriptionCs: 'Okenní rám 60 mm',
      descriptionEs: 'Marco ventana 60',
      note: 'Hloubka 60 mm, PTM 24 mm',
      source: 'dxf',
      approximate: false,
      createdAtIso: '2026-12-19T12:00:00Z',
    },
    material: {
      ...DEFAULT_ALUMINUM_MATERIAL,
    },
    dimensions: {
      weightGPerM: 1028.7,
      surfaceDm2PerM: 32.4,
      depthMm: 60,
      ptmMm: 24,
      outerWidthMm: 60,
      outerHeightMm: 45,
      wallThicknessMm: 2.2,
      lengthMm: 1000,
    },
    entities: [
      {
        kind: 'polyline',
        vertices: [
          [0, 0],
          [60, 0],
          [60, 45],
          [0, 45],
        ],
        closed: true,
        isHole: false,
      },
    ],
  };

  it('validuje vstupní v2 data a vytvoří výstupní kontrakt ProfileGeometry odvozený přes z.infer', () => {
    const res = loadProfileGeometry(validV2Input);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const geom: ProfileGeometry = res.data;
    expect(geom.schemaVersion).toBe(2);
    expect(geom.metadata.code).toBe('COR-6022');
    expect(geom.material.densityGPerCm3).toBe(2.7);
    expect(geom.dimensions.derivedAreaMm2).toBeCloseTo(1028.7 / 2.7, 4);
    expect(geom.approximate).toBe(false);
    expect(geom.provenance.originalVersion).toBe(2);
    expect(geom.provenance.migrated).toBe(false);
  });

  it('odhalí porušení pravidel v refine/superRefine a vrátí českou zprávu i přesnou cestu k poli', () => {
    // 1. PTM > depthMm
    const badPtm = {
      ...validV2Input,
      dimensions: { ...validV2Input.dimensions, depthMm: 40, ptmMm: 50 },
    };
    const rPtm = loadProfileGeometry(badPtm);
    expect(rPtm.ok).toBe(false);
    if (!rPtm.ok) {
      expect(rPtm.errors.some((e) => e.path === 'dimensions.ptmMm')).toBe(true);
      expect(rPtm.errors.some((e) => e.message.includes('PTM'))).toBe(true);
    }

    // 2. 2 * wallThicknessMm >= outerWidthMm
    const badWall = {
      ...validV2Input,
      dimensions: { ...validV2Input.dimensions, outerWidthMm: 10, wallThicknessMm: 5 },
    };
    const rWall = loadProfileGeometry(badWall);
    expect(rWall.ok).toBe(false);
    if (!rWall.ok) {
      expect(rWall.errors.some((e) => e.path === 'dimensions.wallThicknessMm')).toBe(true);
    }

    // 3. Nulová úsečka a kolineární oblouk v entitách
    const badEntities = {
      ...validV2Input,
      entities: [
        { kind: 'line', start: [10, 10], end: [10, 10] },
        { kind: 'arc', start: [0, 0], mid: [5, 0], end: [10, 0] },
      ],
    };
    const rEnt = loadProfileGeometry(badEntities);
    expect(rEnt.ok).toBe(false);
    if (!rEnt.ok) {
      expect(rEnt.errors.some((e) => e.path === 'entities.0.end')).toBe(true);
      expect(rEnt.errors.some((e) => e.path === 'entities.1.mid')).toBe(true);
    }

    // 4. Nereálná hustota hliníku
    const badMaterial = {
      ...validV2Input,
      material: { ...validV2Input.material, densityGPerCm3: 7.85 },
    };
    const rMat = loadProfileGeometry(badMaterial);
    expect(rMat.ok).toBe(false);
    if (!rMat.ok) {
      expect(rMat.errors.some((e) => e.path === 'material.densityGPerCm3')).toBe(true);
    }
  });

  it('zmigruje starší záznam profilu v1 na v2 a převede ho na ProfileGeometry', () => {
    const legacyV1 = profileRecordSchema.parse({
      schemaVersion: 1,
      code: 'COR-7022',
      category: 'COR 70 – Rám',
      system: 'COR 70',
      type: 'Rám',
      descriptionCs: 'Okenní rám 70 mm',
      weightGPerM: 1215,
      surfaceDm2PerM: 35.5,
      depthMm: 70,
      ptmMm: 30,
      approximate: true,
    });

    const migrated = migrateProfileInputToLatest(legacyV1);
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;

    expect(migrated.originalVersion).toBe(1);
    expect(migrated.migrated).toBe(true);
    expect(migrated.steps[0]?.fromVersion).toBe(1);
    expect(migrated.steps[0]?.toVersion).toBe(2);

    const geom = toProfileGeometry(legacyV1);
    expect(geom.schemaVersion).toBe(2);
    expect(geom.metadata.code).toBe('COR-7022');
    expect(geom.dimensions.derivedAreaMm2).toBeCloseTo(450, 3);
    expect(geom.approximate).toBe(true);
    expect(geom.provenance.migrated).toBe(true);
  });

  it('odmítne nepodporované nebo chybějící schemaVersion s českou chybou a cestou', () => {
    const rMissing = migrateProfileInputToLatest({ metadata: {} });
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) {
      expect(rMissing.errors[0]?.path).toBe('schemaVersion');
    }

    const rFuture = migrateProfileInputToLatest({ ...validV2Input, schemaVersion: 99 });
    expect(rFuture.ok).toBe(false);
    if (!rFuture.ok) {
      expect(rFuture.errors[0]?.path).toBe('schemaVersion');
      expect(rFuture.errors[0]?.message).toContain('v99');
    }
  });
});
