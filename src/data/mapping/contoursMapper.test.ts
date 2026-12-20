import { describe, expect, it } from 'vitest';
import { computeLoopSignedAreaMm2 } from '../adapters/dxfContourImport';
import {
  mapContoursJsonToCrossSections,
  mappedCrossSectionToProfileGeometry,
} from './contoursMapper';

describe('data/mapping/contoursMapper (KROK 15)', () => {
  it('převede syntetický contours.json se shodou hmotnosti a best_candidate na čistý crossSection a odebere approximate', () => {
    const input = {
      source_file: 'Cor_60_ES.pdf',
      source_hash: 'ab12cd34',
      candidates: [
        {
          code: 'COR-6022',
          page: 14,
          outer_mm: [
            [0, 0],
            [60, 0],
            [60, 45],
            [0, 45],
          ],
          holes_mm: [
            [
              [10, 10],
              [50, 10],
              [50, 35],
              [10, 35],
            ],
          ],
          area_mm2: 1700,
          weight_from_shape_gm: 4590,
          weight_db_gm: 4590,
          deviation_pct: 0,
          status: 'ok',
          source: 'pdf_vector' as const,
          confidence: 'medium' as const,
          best_candidate: true,
        },
      ],
    };

    const res = mapContoursJsonToCrossSections(input);
    expect(res.ok).toBe(true);
    expect(res.manualReviewQueue).toHaveLength(0);
    expect(res.mapped).toHaveLength(1);

    const item = res.mapped[0]!;
    expect(item.code).toBe('COR-6022');
    expect(item.crossSection.source).toBe('pdf_vector');
    expect(item.crossSection.outerLoop).toHaveLength(4);
    expect(item.crossSection.holes).toHaveLength(1);
    expect(item.approximate).toBe(false);
    expect(item.sourceRef.file).toBe('Cor_60_ES.pdf');
    expect(item.sourceRef.page).toBe(14);
    expect(item.sourceRef.fileHash).toBe('ab12cd34');
  });

  it('při neshodě hmotnosti ponechá approximate = true a zařadí profil do ruční kontroly (bez změny tolerance)', () => {
    const input = [
      {
        code: 'COR-6099',
        page: 5,
        outer_mm: [
          [0, 0],
          [60, 0],
          [60, 45],
          [0, 45],
        ],
        holes_mm: [],
        area_mm2: 2700,
        weight_from_shape_gm: 7290,
        weight_db_gm: 5200,
        deviation_pct: 40.19,
        status: 'neshoda',
        source: 'contour' as const,
        confidence: 'high' as const,
        best_candidate: true,
      },
    ];

    const res = mapContoursJsonToCrossSections(input);
    expect(res.ok).toBe(true);
    expect(res.mapped[0]?.approximate).toBe(true);
    expect(res.mapped[0]?.deviationPct).toBeCloseTo(40.19, 2);
    expect(res.manualReviewQueue).toHaveLength(1);
    expect(res.manualReviewQueue[0]?.code).toBe('COR-6099');
    expect(res.manualReviewQueue[0]?.svgPreview).toContain('<svg');
  });

  it('při dvou kandidátech bez jednoznačného vítěze ponechá approximate a pošle do ruční kontroly', () => {
    const basePoly = [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ];
    const input = [
      {
        code: 'COR-MULTI',
        page: 3,
        outer_mm: basePoly,
        holes_mm: [],
        area_mm2: 1200,
        weight_from_shape_gm: 3240,
        weight_db_gm: 3240,
        deviation_pct: 0,
        status: 'ok',
        source: 'pdf_vector' as const,
        confidence: 'medium' as const,
        best_candidate: true,
      },
      {
        code: 'COR-MULTI',
        page: 4,
        outer_mm: basePoly,
        holes_mm: [],
        area_mm2: 1200,
        weight_from_shape_gm: 3240,
        weight_db_gm: 3250,
        deviation_pct: -0.31,
        status: 'ok',
        source: 'pdf_vector' as const,
        confidence: 'medium' as const,
        best_candidate: true,
      },
    ];

    const res = mapContoursJsonToCrossSections(input);
    expect(res.mapped[0]?.approximate).toBe(true);
    expect(res.manualReviewQueue).toHaveLength(1);
    expect(res.manualReviewQueue[0]?.candidateCount).toBe(2);
    expect(res.manualReviewQueue[0]?.pages).toEqual([3, 4]);
    expect(res.manualReviewQueue[0]?.reason).toContain('Více kandidátů');
  });

  it('vrátí chybu s polohou u neuzavřené kontury', () => {
    const input = [
      {
        code: 'COR-OPEN',
        page: 2,
        outer_mm: [
          [0, 0],
          [50, 0],
          [50, 30],
          [0, 30],
          [0.42, 0.1],
        ],
        holes_mm: [],
        area_mm2: 1500,
        weight_from_shape_gm: 4050,
        weight_db_gm: 4050,
        deviation_pct: 0,
        status: 'ok',
        source: 'pdf_vector' as const,
        confidence: 'medium' as const,
        best_candidate: true,
      },
    ];

    const res = mapContoursJsonToCrossSections(input);
    expect(res.ok).toBe(false);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.code).toBe('OPEN_CONTOUR');
    expect(res.errors[0]?.point).toEqual([0.42, 0.1]);
    expect(res.errors[0]?.gapMm).toBeGreaterThan(0.4);
  });

  it('rozpozná oblouky a kružnici z husté polylinie v toleranci', () => {
    // Vnější tvar: obdélník s čtvrtkruhovým zaoblením + vnitřní kruhová dutina z 16 bodů
    const arcPts: Array<[number, number]> = [];
    const rOuter = 10;
    for (let i = 0; i <= 8; i += 1) {
      const a = (Math.PI / 2) * (i / 8);
      arcPts.push([40 + rOuter * Math.cos(a), 30 + rOuter * Math.sin(a)]);
    }
    const outerPoly: Array<[number, number]> = [
      [0, 0],
      [50, 0],
      [50, 30],
      ...arcPts,
      [0, 40],
    ];

    const holeCircle: Array<[number, number]> = [];
    for (let i = 0; i < 16; i += 1) {
      const a = (2 * Math.PI * i) / 16;
      holeCircle.push([20 + 6 * Math.cos(a), 20 + 6 * Math.sin(a)]);
    }

    const res = mapContoursJsonToCrossSections([
      {
        code: 'COR-ARC',
        page: 7,
        outer_mm: outerPoly,
        holes_mm: [holeCircle],
        area_mm2: 1800,
        weight_from_shape_gm: 4860,
        weight_db_gm: 4860,
        deviation_pct: 0,
        status: 'ok',
        source: 'contour',
        confidence: 'high',
        best_candidate: true,
      },
    ]);

    expect(res.ok).toBe(true);
    const mapped = res.mapped[0]!;
    expect(mapped.recognizedArcCount).toBeGreaterThanOrEqual(3); // min. 1 rohový oblouk + 2 půlkruhy dutiny
    expect(mapped.crossSection.outerLoop.some((s) => s.kind === 'arc')).toBe(true);
    expect(mapped.crossSection.holes[0]?.every((s) => s.kind === 'arc')).toBe(true);
  });

  it('regrese: zachová tenký obdélník 20x2 jako 4 úsečky se správnou CCW/CW orientací a převede do ProfileGeometry', () => {
    const res = mapContoursJsonToCrossSections([
      {
        code: 'COR-THIN',
        page: 1,
        outer_mm: [
          [0, 0],
          [0, 20],
          [2, 20],
          [2, 0],
        ], // schválně CW na vstupu
        holes_mm: [
          [
            [0.5, 2],
            [1.5, 2],
            [1.5, 18],
            [0.5, 18],
          ], // schválně CCW na vstupu
        ],
        area_mm2: 24,
        weight_from_shape_gm: 64.8,
        weight_db_gm: 64.8,
        deviation_pct: 0,
        status: 'ok',
        source: 'contour',
        confidence: 'high',
        best_candidate: true,
      },
    ]);

    expect(res.ok).toBe(true);
    const item = res.mapped[0]!;
    expect(item.crossSection.outerLoop).toHaveLength(4);
    expect(item.crossSection.outerLoop.every((s) => s.kind === 'line')).toBe(true);
    expect(computeLoopSignedAreaMm2(item.crossSection.outerLoop)).toBeGreaterThan(0);
    expect(computeLoopSignedAreaMm2(item.crossSection.holes[0]!)).toBeLessThan(0);

    const geomRes = mappedCrossSectionToProfileGeometry(item, {
      metadata: {
        system: 'COR 60',
        type: 'Rám',
        category: 'COR 60 – Okenní rám',
        descriptionCs: 'Tenký testovací profil',
        descriptionEs: 'Perfil fino',
        note: '',
      },
      dimensions: {
        weightGPerM: 64.8,
        surfaceDm2PerM: 1.2,
        depthMm: 20,
        lengthMm: 1000,
      },
    });
    expect(geomRes.ok).toBe(true);
    if (geomRes.ok) {
      expect(geomRes.data.dimensions.derivedAreaMm2).toBeCloseTo(24, 3);
      expect(geomRes.data.approximate).toBe(false);
    }
  });

  it('regrese: zachytí dutinu částečně vyčnívající z obrysu, překryv dutin i NaN volby s JSON Pointer cestou', () => {
    const partialOutside = mapContoursJsonToCrossSections([
      {
        code: 'COR-HOLE-OUT',
        page: 1,
        outer_mm: [
          [0, 0],
          [40, 0],
          [40, 40],
          [0, 40],
        ],
        holes_mm: [
          [
            [10, 10], // první bod uvnitř
            [50, 10], // vyčnívá vpravo ven
            [50, 30],
            [10, 30],
          ],
        ],
        area_mm2: 1000,
        weight_from_shape_gm: 2700,
        weight_db_gm: 2700,
        deviation_pct: 0,
        status: 'ok',
        source: 'contour',
        confidence: 'high',
        best_candidate: true,
      },
    ]);
    expect(partialOutside.ok).toBe(false);
    expect(partialOutside.errors[0]?.code).toBe('HOLE_OUTSIDE_OUTER');
    expect(partialOutside.issues[0]?.path).toBe('/candidates/COR-HOLE-OUT/holes_mm/0');

    const badOpts = mapContoursJsonToCrossSections([], { arcFitToleranceMm: Number.NaN });
    expect(badOpts.ok).toBe(false);
    expect(badOpts.issues[0]?.code).toBe('E_OPTIONS_INVALID');
    expect(badOpts.issues[0]?.path).toBe('/options/arcFitToleranceMm');
  });
});

