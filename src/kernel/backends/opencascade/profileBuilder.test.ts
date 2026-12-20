import { beforeAll, describe, expect, it } from 'vitest';
import { ALUMINUM_DENSITY_G_PER_CM3, type ProfileGeometryInput } from '../../../data/cortizo';
import type { OpenCascadeInstance } from 'opencascade.js';
import { loadOpenCascade } from './occtLoader';
import { buildProfile, solveEquivalentHollowRect } from './profileBuilder';

describe('kernel/profileBuilder (Cortizo Krok 3)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadOpenCascade();
  }, 20000);

  it('objem L-profilu z přesné kontury odpovídá ploše × délce', () => {
    // L-profil: vnější 40×40 mm s ramenem 10 mm => plocha = 40*10 + 30*10 = 700 mm²
    const areaMm2 = 700;
    const lengthMm = 500;
    const input: ProfileGeometryInput = {
      code: 'TEST-L',
      system: 'TEST',
      type: 'L-profil',
      weightGPerM: areaMm2 * ALUMINUM_DENSITY_G_PER_CM3,
      surfaceDm2PerM: 16,
      note: 'Ručně zadaná kontura pro test',
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [0, 0], end: [40, 0] },
          { kind: 'line', start: [40, 0], end: [40, 10] },
          { kind: 'line', start: [40, 10], end: [10, 10] },
          { kind: 'line', start: [10, 10], end: [10, 40] },
          { kind: 'line', start: [10, 40], end: [0, 40] },
          { kind: 'line', start: [0, 40], end: [0, 0] },
        ],
        holes: [],
      },
    };

    const built = buildProfile(oc, input, { lengthMm });
    try {
      expect(built.metadata.source).toBe('contour');
      expect(built.metadata.approximate).toBe(false);
      expect(built.volumeMm3).toBeCloseTo(areaMm2 * lengthMm, 1);
    } finally {
      built.scope.dispose();
    }
  });

  it('sestaví dutý profil s obloukem (lines + arc + cavity hole)', () => {
    const input: ProfileGeometryInput = {
      code: 'TEST-ARC-HOLLOW',
      system: 'TEST',
      type: 'Kontura s obloukem',
      weightGPerM: 1000,
      surfaceDm2PerM: 20,
      note: 'Test oblouku a vnitřní dutiny',
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [0, 0], end: [30, 0] },
          { kind: 'line', start: [30, 0], end: [30, 20] },
          { kind: 'arc', start: [30, 20], mid: [15, 28], end: [0, 20] },
          { kind: 'line', start: [0, 20], end: [0, 0] },
        ],
        holes: [
          [
            { kind: 'line', start: [6, 4], end: [24, 4] },
            { kind: 'line', start: [24, 4], end: [24, 16] },
            { kind: 'line', start: [24, 16], end: [6, 16] },
            { kind: 'line', start: [6, 16], end: [6, 4] },
          ],
        ],
      },
    };

    const built = buildProfile(oc, input, { lengthMm: 200 });
    try {
      expect(built.metadata.source).toBe('contour');
      expect(built.volumeMm3).toBeGreaterThan(10000);
    } finally {
      built.scope.dispose();
    }
  });

  it('objem náhradního (equivalent) profilu délky 1000 mm odpovídá hmotnosti v toleranci 0,1 %', () => {
    // 60×40 mm, stěna 2 mm => A = 2*2*(60+40-4) = 384 mm², hmotnost = 384*2.7 = 1036.8 g/m
    // celkový obvod P = 4*(60+40-4) = 384 mm => povrch = 38.4 dm²/m
    const input: ProfileGeometryInput = {
      code: 'COR-60-TEST',
      system: 'COR 60',
      type: 'Okenní rám',
      weightGPerM: 1036.8,
      surfaceDm2PerM: 38.4,
      depthMm: 60,
      note: 'Hloubka 60 mm',
    };

    const built = buildProfile(oc, input, { lengthMm: 1000 });
    try {
      expect(built.metadata.source).toBe('equivalent');
      expect(built.metadata.approximate).toBe(true);
      expect(built.metadata.equivalentDimensions?.widthMm).toBeCloseTo(40, 3);
      expect(built.metadata.equivalentDimensions?.wallThicknessMm).toBeCloseTo(2, 3);
      // Objem [mm³] * 0,0027 = hmotnost [g] v toleranci 0,1 %
      const massFromVolume = built.volumeMm3 * 0.0027;
      expect(Math.abs(massFromVolume - input.weightGPerM) / input.weightGPerM).toBeLessThan(0.001);
      expect(built.metadata.relativeErrorPct).toBeLessThan(0.1);
    } finally {
      built.scope.dispose();
    }
  });

  it('vrátí srozumitelnou chybu pro nerealizovatelný náhradní profil i chybějící hloubku', () => {
    const missingDepth: ProfileGeometryInput = {
      code: 'COR-NO-DEPTH',
      system: 'COR 70',
      type: 'Bez hloubky',
      weightGPerM: 900,
      surfaceDm2PerM: 35,
      note: '',
    };
    expect(() => solveEquivalentHollowRect(missingDepth)).toThrow(/chybí hloubka/i);

    const impossible: ProfileGeometryInput = {
      code: 'COR-IMPOSSIBLE',
      system: 'COR 70',
      type: 'Nerealizovatelný',
      weightGPerM: 1500,
      surfaceDm2PerM: 16,
      depthMm: 60,
      note: 'Hloubka 60 mm',
    };
    expect(() => solveEquivalentHollowRect(impossible)).toThrow(/nemá reálné řešení/i);
  });
});
