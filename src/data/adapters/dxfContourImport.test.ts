import { describe, expect, it } from 'vitest';
import {
  ALUMINUM_DENSITY_G_PER_CM3,
  type ProfileRecord,
} from '../cortizo/schema';
import {
  applyImportedContourToProfile,
  bulgeToContourSegment,
  compareCrossSectionAreaWithMass,
  computeLoopSignedAreaMm2,
  importDxfAndAssignProfiles,
  importDxfCrossSections,
  matchProfileCodeFromName,
} from './dxfContourImport';

function wrapEntitiesDxf(entities: readonly string[]): string {
  return [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$INSUNITS',
    '70',
    '4',
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    ...entities,
    '0',
    'ENDSEC',
    '0',
    'EOF',
  ].join('\n');
}

function dxfLine(layer: string, x1: number, y1: number, x2: number, y2: number): string[] {
  return [
    '0', 'LINE',
    '8', layer,
    '10', String(x1),
    '20', String(y1),
    '30', '0',
    '11', String(x2),
    '21', String(y2),
    '31', '0',
  ];
}

function dxfCircle(layer: string, cx: number, cy: number, r: number): string[] {
  return [
    '0', 'CIRCLE',
    '8', layer,
    '10', String(cx),
    '20', String(cy),
    '30', '0',
    '40', String(r),
  ];
}

function dxfArc(
  layer: string,
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
): string[] {
  return [
    '0', 'ARC',
    '8', layer,
    '10', String(cx),
    '20', String(cy),
    '30', '0',
    '40', String(r),
    '50', String(startDeg),
    '51', String(endDeg),
  ];
}

function dxfLwPolyline(
  layer: string,
  vertices: readonly { x: number; y: number; bulge?: number }[],
  closed = true,
): string[] {
  const out = [
    '0', 'LWPOLYLINE',
    '8', layer,
    '90', String(vertices.length),
    '70', closed ? '1' : '0',
  ];
  for (const v of vertices) {
    out.push('10', String(v.x), '20', String(v.y));
    if (v.bulge !== undefined && v.bulge !== 0) {
      out.push('42', String(v.bulge));
    }
  }
  return out;
}

function makeSampleProfile(
  code: string,
  weightGPerM: number,
  approximate = true,
): ProfileRecord {
  return {
    schemaVersion: 1,
    code,
    category: 'COR 60 – Okenní rám',
    system: 'COR 60',
    type: 'Okenní rám',
    descriptionCs: `Testovací profil ${code}`,
    descriptionEs: '',
    weightGPerM,
    surfaceDm2PerM: 25,
    depthMm: 60,
    note: '',
    approximate,
  };
}

describe('data/adapters/dxfContourImport', () => {
  it('načte uzavřený L-profil složený z úseček LINE, vypočítá přesnou plochu a spáruje podle názvu souboru', () => {
    // L-profil: vnější obdélník 40×40 minus výřez 25×25 => plocha = 1600 - 625 = 975 mm²
    const dxf = wrapEntitiesDxf([
      ...dxfLine('0', 0, 0, 40, 0),
      ...dxfLine('0', 40, 0, 40, 15),
      ...dxfLine('0', 40, 15, 15, 15),
      ...dxfLine('0', 15, 15, 15, 40),
      ...dxfLine('0', 15, 40, 0, 40),
      ...dxfLine('0', 0, 40, 0, 0),
    ]);

    const res = importDxfCrossSections(dxf, {
      fileName: 'profil_COR-6022.dxf',
      knownProfileCodes: ['COR-60', 'COR-6022', '770297'],
    });

    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.contours).toHaveLength(1);
    const c = res.contours[0]!;
    expect(c.profileCode).toBe('COR-6022');
    expect(c.matchedBy).toBe('fileName');
    expect(c.crossSection.source).toBe('contour');
    expect(c.crossSection.holes).toHaveLength(0);
    expect(c.netAreaMm2).toBeCloseTo(975, 4);
    expect(computeLoopSignedAreaMm2(c.crossSection.outerLoop)).toBeGreaterThan(0); // CCW
  });

  it('rozdělí vnější obrys a kruhovou dutinu, normalizuje orientaci (CCW / CW) a ověří plochu', () => {
    // Vnější obdélník 60×40 = 2400 mm², kruhová dutina r = 10 => π * 100 ≈ 314.159 mm²
    const dxf = wrapEntitiesDxf([
      ...dxfLwPolyline('COR-6022', [
        { x: 0, y: 0 },
        { x: 0, y: 40 },
        { x: 60, y: 40 },
        { x: 60, y: 0 },
      ]), // záměrně CW, importér otočí na CCW
      ...dxfCircle('COR-6022', 30, 20, 10),
    ]);

    const res = importDxfCrossSections(dxf, {
      knownProfileCodes: ['COR-6022'],
    });

    expect(res.ok).toBe(true);
    expect(res.contours).toHaveLength(1);
    const c = res.contours[0]!;
    expect(c.profileCode).toBe('COR-6022');
    expect(c.matchedBy).toBe('layer');
    expect(c.crossSection.holes).toHaveLength(1);
    expect(c.outerAreaMm2).toBeCloseTo(2400, 3);
    expect(c.holesAreaMm2).toBeCloseTo(Math.PI * 100, 3);
    expect(c.netAreaMm2).toBeCloseTo(2400 - Math.PI * 100, 3);
    expect(computeLoopSignedAreaMm2(c.crossSection.outerLoop)).toBeGreaterThan(0); // CCW
    expect(computeLoopSignedAreaMm2(c.crossSection.holes[0]!)).toBeLessThan(0); // CW
  });

  it('podporuje LWPOLYLINE s bulge oblouky i kombinaci LINE + ARC (stadium / drážka)', () => {
    // Zaoblený obdélník 30×10: obdélník 20×10 + 2 půlkruhy r=5 => plocha = 200 + π * 25
    const expectedArea = 200 + Math.PI * 25;
    const bulgeSemicircle = 1; // tan(180° / 4) = 1

    const dxfBulge = wrapEntitiesDxf(
      dxfLwPolyline('770297', [
        { x: 5, y: 0, bulge: 0 },
        { x: 25, y: 0, bulge: bulgeSemicircle },
        { x: 25, y: 10, bulge: 0 },
        { x: 5, y: 10, bulge: bulgeSemicircle },
      ]),
    );

    const resBulge = importDxfCrossSections(dxfBulge, { knownProfileCodes: ['770297'] });
    expect(resBulge.ok).toBe(true);
    expect(resBulge.contours[0]?.netAreaMm2).toBeCloseTo(expectedArea, 3);
    expect(
      resBulge.contours[0]?.crossSection.outerLoop.filter((s) => s.kind === 'arc'),
    ).toHaveLength(2);

    // Přímá kontrola pomocné funkce bulgeToContourSegment
    const semi = bulgeToContourSegment([0, 0], [2, 0], 1);
    expect(semi.kind).toBe('arc');
    if (semi.kind === 'arc') {
      expect(semi.mid[0]).toBeCloseTo(1, 6);
      expect(semi.mid[1]).toBeCloseTo(-1, 6);
    }

    // Stejný tvar složený z LINE + ARC
    const dxfLineArc = wrapEntitiesDxf([
      ...dxfLine('770297', 5, 0, 25, 0),
      ...dxfArc('770297', 25, 5, 5, -90, 90),
      ...dxfLine('770297', 25, 10, 5, 10),
      ...dxfArc('770297', 5, 5, 5, 90, 270),
    ]);
    const resLineArc = importDxfCrossSections(dxfLineArc, { knownProfileCodes: ['770297'] });
    expect(resLineArc.ok).toBe(true);
    expect(resLineArc.contours[0]?.netAreaMm2).toBeCloseTo(expectedArea, 3);
  });

  it('podporuje klasickou DXF POLYLINE + VERTEX + SEQEND s bulge obloukem', () => {
    const dxf = wrapEntitiesDxf([
      '0', 'POLYLINE', '8', 'PROFIL_COR-2022', '70', '1',
      '0', 'VERTEX', '8', 'PROFIL_COR-2022', '10', '0', '20', '0', '42', '0',
      '0', 'VERTEX', '8', 'PROFIL_COR-2022', '10', '20', '20', '0', '42', '0',
      '0', 'VERTEX', '8', 'PROFIL_COR-2022', '10', '20', '20', '10', '42', '1',
      '0', 'VERTEX', '8', 'PROFIL_COR-2022', '10', '0', '20', '10', '42', '0',
      '0', 'SEQEND', '8', 'PROFIL_COR-2022',
    ]);

    const res = importDxfCrossSections(dxf, { knownProfileCodes: ['COR-2022'] });
    expect(res.ok).toBe(true);
    // Obdélník 20×10 + půlkruh r=10 nahoře (plocha 0.5 * π * 100)
    expect(res.contours[0]?.netAreaMm2).toBeCloseTo(200 + 0.5 * Math.PI * 100, 3);
  });

  it('vrátí neuzavřenou konturu i samoprotínání jako chybu s polohou', () => {
    const openDxf = wrapEntitiesDxf([
      ...dxfLine('COR-6022', 0, 0, 20, 0),
      ...dxfLine('COR-6022', 20, 0, 20, 20),
      ...dxfLine('COR-6022', 20, 20, 0, 20),
      ...dxfLine('COR-6022', 0, 20, 0, 0.25), // mezera 0.25 mm
    ]);
    const openRes = importDxfCrossSections(openDxf, { knownProfileCodes: ['COR-6022'] });
    expect(openRes.ok).toBe(false);
    expect(openRes.errors[0]?.code).toBe('OPEN_CONTOUR');
    expect(openRes.errors[0]?.location.layer).toBe('COR-6022');
    expect(openRes.errors[0]?.location.line).toBeGreaterThan(0);
    expect(openRes.errors[0]?.location.point).toBeDefined();
    expect(openRes.errors[0]?.message).toContain('0.2500');

    // Motýlek (samoprotínání v bodě (10, 10))
    const bowtieDxf = wrapEntitiesDxf(
      dxfLwPolyline('COR-6022', [
        { x: 0, y: 0 },
        { x: 20, y: 20 },
        { x: 20, y: 0 },
        { x: 0, y: 20 },
      ]),
    );
    const selfRes = importDxfCrossSections(bowtieDxf, { knownProfileCodes: ['COR-6022'] });
    expect(selfRes.ok).toBe(false);
    expect(selfRes.errors[0]?.code).toBe('SELF_INTERSECTION');
    expect(selfRes.errors[0]?.location.point?.[0]).toBeCloseTo(10, 3);
    expect(selfRes.errors[0]?.location.point?.[1]).toBeCloseTo(10, 3);
    expect(selfRes.errors[0]?.location.line).toBeGreaterThan(0);
  });

  it('odmítne protínající se dutinu s vnějším obrysem i větvení segmentů', () => {
    const crossingHoleDxf = wrapEntitiesDxf([
      ...dxfLwPolyline('COR-6022', [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 40, y: 40 },
        { x: 0, y: 40 },
      ]),
      ...dxfCircle('COR-6022', 40, 20, 10), // protíná pravou stěnu x=40
    ]);
    const resCross = importDxfCrossSections(crossingHoleDxf, { knownProfileCodes: ['COR-6022'] });
    expect(resCross.ok).toBe(false);
    expect(resCross.errors[0]?.code).toBe('INTERSECTING_LOOPS');
    expect(resCross.errors[0]?.location.point?.[0]).toBeCloseTo(40, 2);

    const branchDxf = wrapEntitiesDxf([
      ...dxfLine('COR-6022', 0, 0, 20, 0),
      ...dxfLine('COR-6022', 20, 0, 20, 20),
      ...dxfLine('COR-6022', 20, 0, 40, 0), // 3 segmenty v bodě (20, 0)
    ]);
    const resBranch = importDxfCrossSections(branchDxf, { knownProfileCodes: ['COR-6022'] });
    expect(resBranch.ok).toBe(false);
    expect(resBranch.errors[0]?.code).toBe('BRANCHING_CONTOUR');
    expect(resBranch.errors[0]?.location.point).toEqual([20, 0]);
  });

  it('po importu odstraní approximate flag a vypíše přesnou odchylku plochy vůči hmotnosti (2,7 g/cm³)', () => {
    // Dutý obdélník 50×30 s dutinou 46×26 => A = 1500 - 1196 = 304 mm²
    // Teoretická hmotnost při 2,7 g/cm³ = 304 * 2,7 = 820,8 g/m.
    // Do databáze záměrně vložíme reálně lehce odlišnou katalogovou hmotnost 835,0 g/m
    // a ověříme, že adaptér odchylku PŘESNĚ VYPÍŠE a nepřizpůsobuje ji!
    const dxf = wrapEntitiesDxf([
      ...dxfLwPolyline('COR-6022', [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 30 },
        { x: 0, y: 30 },
      ]),
      ...dxfLwPolyline('COR-6022', [
        { x: 2, y: 2 },
        { x: 48, y: 2 },
        { x: 48, y: 28 },
        { x: 2, y: 28 },
      ]),
    ]);

    const profiles = [makeSampleProfile('COR-6022', 835.0, true)];
    const assigned = importDxfAndAssignProfiles(dxf, profiles, { fileName: 'export.dxf' });

    expect(assigned.ok).toBe(true);
    expect(assigned.assignedCodes).toEqual(['COR-6022']);

    const updated = assigned.updatedProfiles[0]!;
    expect(updated.crossSection?.source).toBe('contour');
    expect('approximate' in updated).toBe(false);
    expect(updated.approximate).toBeUndefined();

    const cmp = assigned.comparisons['COR-6022']!;
    const expectedArea = 835.0 / ALUMINUM_DENSITY_G_PER_CM3;
    expect(cmp.contourAreaMm2).toBeCloseTo(304, 4);
    expect(cmp.expectedAreaMm2).toBeCloseTo(expectedArea, 4);
    expect(cmp.derivedMassGPerM).toBeCloseTo(820.8, 4);
    expect(cmp.massDiffGPerM).toBeCloseTo(820.8 - 835.0, 4);
    expect(cmp.areaDiffPercent).toBeCloseTo(((304 - expectedArea) / expectedArea) * 100, 4);

    // Ověření přímého volání applyImportedContourToProfile a compareCrossSectionAreaWithMass
    const direct = applyImportedContourToProfile(profiles[0]!, updated.crossSection!);
    expect('approximate' in direct).toBe(false);
    const directCmp = compareCrossSectionAreaWithMass(updated.crossSection!, 820.8);
    expect(directCmp.areaDiffMm2).toBeCloseTo(0, 6);
    expect(directCmp.massDiffPercent).toBeCloseTo(0, 6);

    // Test přesného párování delšího kódu (COR-60 nesmí zachytit COR-6022)
    expect(matchProfileCodeFromName('LAYER_COR-6022_OUT', ['COR-60', 'COR-6022'])).toBe('COR-6022');
    expect(matchProfileCodeFromName('COR-60_frame.dxf', ['COR-60', 'COR-6022'])).toBe('COR-60');
  });
});
