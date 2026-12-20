import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MASS_TOLERANCE_PCT,
  applyContourToProfileRecord,
  computeSectionPropertiesFromCrossSection,
  computeSourceHash,
  detectDxfSplines,
  detectDxfUnits,
  extractProfileCodeFromFileName,
  importDxfCrossSections,
  mapJsonPayloadToProfiles,
} from './index';
import type { ProfileRecord } from '../cortizo/schema';

function makeLProfileDxf(): string {
  // L-profil: 40×40 mm, tloušťka ramene 10 mm -> plocha = 40*10 + 30*10 = 700 mm²
  const lines = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'COR-L40', '90', '6', '70', '1',
    '10', '0', '20', '0',
    '10', '40', '20', '0',
    '10', '40', '20', '10',
    '10', '10', '20', '10',
    '10', '10', '20', '40',
    '10', '0', '20', '40',
    '0', 'ENDSEC', '0', 'EOF',
  ];
  return lines.join('\n');
}

function makeHollowRectWithArcCornerDxf(): string {
  // Dutý obdélník 40×30 mm s kruhovým otvorem r=5 mm
  return [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'COR-HOLLOW', '90', '4', '70', '1',
    '10', '0', '20', '0',
    '10', '40', '20', '0',
    '10', '40', '20', '30',
    '10', '0', '20', '30',
    '0', 'CIRCLE', '8', 'COR-HOLLOW', '10', '20', '20', '15', '40', '5',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
}

function makeInvalidOpenContourDxf(): string {
  return [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', 'OPEN', '10', '0', '20', '0', '11', '20', '20', '21', '0',
    '0', 'LINE', '8', 'OPEN', '10', '20', '20', '21', '0', '11', '20', '21', '15',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');
}

describe('data/adapters/profileSource (KROK 11)', () => {
  it('načte L-profil DXF, detekuje jednotky mm a spočítá plochu, těžiště, momenty setrvačnosti a hmotnost', () => {
    const dxf = makeLProfileDxf();
    expect(detectDxfUnits(dxf).units).toBe('mm');
    expect(detectDxfSplines(dxf).splineCount).toBe(0);

    const res = importDxfCrossSections(dxf, { fileName: 'COR-L40.dxf' });
    expect(res.ok).toBe(true);
    expect(res.contours).toHaveLength(1);

    const props = computeSectionPropertiesFromCrossSection(res.contours[0]!.crossSection);
    expect(props.areaMm2).toBeCloseTo(700, 2);
    expect(props.outerWidthMm).toBeCloseTo(40, 2);
    expect(props.outerHeightMm).toBeCloseTo(40, 2);
    expect(props.perimeterMm).toBeCloseTo(160, 2);
    expect(props.massGPerM).toBeCloseTo(700 * 2.7, 1);
    expect(props.ixMm4).toBeGreaterThan(0);
    expect(props.iyMm4).toBeGreaterThan(0);
    expect(computeSourceHash(dxf)).toHaveLength(8);
  });

  it('načte dutý obdélník s kruhovým otvorem (oblouky) a odečte plochu dutiny', () => {
    const res = importDxfCrossSections(makeHollowRectWithArcCornerDxf(), {
      fileName: 'COR-HOLLOW.dxf',
    });
    expect(res.ok).toBe(true);
    const props = computeSectionPropertiesFromCrossSection(res.contours[0]!.crossSection);
    const expectedArea = 40 * 30 - Math.PI * 5 * 5;
    expect(Math.abs(props.areaMm2 - expectedArea)).toBeLessThan(15);
  });

  it('odmítne nevalidní otevřenou konturu s polohou chyby', () => {
    const res = importDxfCrossSections(makeInvalidOpenContourDxf(), {
      fileName: 'INVALID.dxf',
    });
    expect(res.ok).toBe(false);
    expect(res.errors.length).toBeGreaterThan(0);
    expect(res.errors[0]?.location.layer).toBe('OPEN');
  });

  it('ponechá approximate při odchylce nad toleranci a odebere ho při shodě', () => {
    const res = importDxfCrossSections(makeLProfileDxf(), { fileName: 'COR-L40.dxf' });
    const crossSection = res.contours[0]!.crossSection;
    const props = computeSectionPropertiesFromCrossSection(crossSection);

    const matchingDb: ProfileRecord = {
      schemaVersion: 1,
      code: 'COR-L40',
      category: 'Test',
      system: 'COR 60',
      type: 'Úhelník',
      descriptionCs: 'L profil 40x40',
      descriptionEs: '',
      weightGPerM: 700 * 2.7,
      surfaceDm2PerM: 16,
      note: '',
      approximate: true,
    };
    const okResult = applyContourToProfileRecord(matchingDb, crossSection, props, DEFAULT_MASS_TOLERANCE_PCT);
    expect(okResult.comparison.withinTolerance).toBe(true);
    expect(okResult.record.approximate).toBeUndefined();
    expect(okResult.record.crossSection?.source).toBe('contour');

    const mismatchDb: ProfileRecord = { ...matchingDb, weightGPerM: 700 * 2.7 * 1.25 };
    const warnResult = applyContourToProfileRecord(mismatchDb, crossSection, props, DEFAULT_MASS_TOLERANCE_PCT);
    expect(warnResult.comparison.withinTolerance).toBe(false);
    expect(warnResult.record.approximate).toBe(true);
    expect(warnResult.comparison.warning).toContain('překračuje nastavenou toleranci');
  });

  it('mapuje JSON/HTTP payload přes uživatelskou konfiguraci a odvozuje kód ze jména souboru', () => {
    expect(extractProfileCodeFromFileName('profiles/COR-6022_rev2.dxf')).toBe('COR-6022_rev2');
    const mapped = mapJsonPayloadToProfiles(
      {
        data: {
          items: [
            { sku: 'COR-7011', name: 'Rám 70', kgm: 1450, surf: 34 },
          ],
        },
      },
      {
        id: 'vendor-api',
        url: 'https://example.invalid/profiles',
        method: 'GET',
        auth: { kind: 'none' },
        itemsPath: 'data.items',
        fieldMapping: {
          code: 'sku',
          descriptionCs: 'name',
          weightGPerM: 'kgm',
          surfaceDm2PerM: 'surf',
        },
      },
    );
    expect(mapped.ok).toBe(true);
    expect(mapped.records[0]?.code).toBe('COR-7011');
  });
});
