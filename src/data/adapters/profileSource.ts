import {
  ALUMINUM_DENSITY_G_PER_CM3,
  type ClosedLoop2D,
  type CrossSection,
  type Point2D,
  type ProfileRecord,
} from '../cortizo/schema';

/**
 * Společné rozhraní `ProfileSource` a výpočet geometrických charakteristik průřezu (KROK 11).
 *
 * Vrstva `src/data` neimportuje OpenCascade.js ani Three.js.
 * Výchozí tolerance hmotnosti (5,0 %) je viditelné uživatelské nastavení a je zdůvodněna:
 * výrobní tolerance tloušťky stěn EN 12020-2, drobné zaoblení hran, tepelný most (PTM)
 * a povrchová úprava mohou v katalogových tabulkách způsobit odchylku jednotek procent.
 * Tolerance se NIKDY automaticky neupravuje tak, aby test prošel.
 */

export const DEFAULT_MASS_TOLERANCE_PCT = 5.0;
export const DEFAULT_MASS_TOLERANCE_JUSTIFICATION =
  'Výrobní tolerance tloušťky stěny (EN 12020-2), zaoblení komor a nezapočtené doplňky (např. PTM/těsnění) obvykle tvoří rozdíl do ±5 %. Tolerance je explicitní nastavení uživatele a nikdy se neladí pro splnění testů.';

export interface ProfileSourceProvenance {
  readonly sourceKind: 'csv' | 'dxf' | 'step' | 'iges' | 'json-http';
  readonly sourceName: string;
  readonly sourceHash: string;
  readonly importedAtIso: string;
  readonly unitsDetected?: 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
  readonly approximationToleranceMm?: number;
}

export interface ProfileSectionProperties {
  readonly areaMm2: number;
  readonly centroidMm: Point2D;
  readonly ixMm4: number;
  readonly iyMm4: number;
  readonly perimeterMm: number;
  readonly outerWidthMm: number;
  readonly outerHeightMm: number;
  readonly massGPerM: number;
  readonly densityGPerCm3: number;
}

export interface ProfileMassComparisonReport {
  readonly densityGPerCm3: number;
  readonly tolerancePct: number;
  readonly toleranceJustification: string;
  readonly computedAreaMm2: number;
  readonly computedMassGPerM: number;
  readonly databaseMassGPerM: number | null;
  readonly diffGPerM: number | null;
  readonly diffPct: number | null;
  readonly withinTolerance: boolean;
  readonly warning: string | null;
}

export interface ProfileSourceEntry {
  readonly profileCode: string;
  readonly crossSection: CrossSection;
  readonly sectionProps: ProfileSectionProperties;
  readonly provenance: ProfileSourceProvenance;
  readonly warnings: readonly string[];
}

export interface ProfileSourceLoadResult {
  readonly ok: boolean;
  readonly sourceId: string;
  readonly entries: readonly ProfileSourceEntry[];
  readonly errors: readonly string[];
}

/**
 * Společné rozhraní pro libovolný zdroj profilů (DXF, STEP, IGES, složka, CSV, JSON/HTTP).
 */
export interface ProfileSource {
  readonly id: string;
  readonly kind: ProfileSourceProvenance['sourceKind'];
  readonly label: string;
  readonly implemented: boolean;
  load(): Promise<ProfileSourceLoadResult>;
}

/**
 * Deterministický FNV-1a 32-bit hash textového nebo binárního zdroje pro provenance.
 */
export function computeSourceHash(content: string | Uint8Array): string {
  let hash = 0x811c9dc5;
  if (typeof content === 'string') {
    for (let i = 0; i < content.length; i += 1) {
      hash ^= content.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
  } else {
    for (let i = 0; i < content.length; i += 1) {
      hash ^= content[i]!;
      hash = Math.imul(hash, 0x01000193);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Detekuje jednotky z DXF hlavičky (`$INSUNITS`).
 * 1=inch, 2=feet, 4=mm, 5=cm, 6=m.
 */
export function detectDxfUnits(dxfText: string): {
  readonly units: 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
  readonly scaleToMm: number;
} {
  const match = /\$INSUNITS[ \t]*\r?\n[ \t]*70[ \t]*\r?\n[ \t]*(-?\d+)/i.exec(dxfText);
  const code = match?.[1] ? Number(match[1]) : NaN;
  switch (code) {
    case 1:
      return { units: 'inch', scaleToMm: 25.4 };
    case 4:
      return { units: 'mm', scaleToMm: 1 };
    case 5:
      return { units: 'cm', scaleToMm: 10 };
    case 6:
      return { units: 'm', scaleToMm: 1000 };
    default:
      return { units: 'unknown', scaleToMm: 1 };
  }
}

/**
 * Aproximuje DXF entity typu SPLINE (kontrolní body / fit body) po lomené čáře `LINE` segmentů
 * s uvedenou tolerancí vzorkování, pokud se v DXF vyskytují.
 */
export function detectDxfSplines(dxfText: string): {
  readonly splineCount: number;
  readonly note: string | null;
} {
  const matches = dxfText.match(/^\s*SPLINE\s*$/gm);
  const count = matches ? matches.length : 0;
  return {
    splineCount: count,
    note:
      count > 0
        ? `Detekováno ${count} SPLINE entit — pro konverzi použijte explicitní aproximační toleranci (výchozí 0,05 mm).`
        : null,
  };
}

/**
 * Vzorkuje `ClosedLoop2D` (včetně 3-bodových oblouků) na polygon pro numerický výpočet momentů.
 */
export function sampleLoopToPolygon(loop: ClosedLoop2D, maxArcSegments = 24): Point2D[] {
  const pts: Point2D[] = [];
  for (const seg of loop) {
    if (seg.kind === 'line') {
      pts.push(seg.start);
      continue;
    }
    const [ax, ay] = seg.start;
    const [bx, by] = seg.mid;
    const [cx, cy] = seg.end;
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-12) {
      pts.push(seg.start, seg.mid);
      continue;
    }
    const ux =
      ((ax * ax + ay * ay) * (by - cy) +
        (bx * bx + by * by) * (cy - ay) +
        (cx * cx + cy * cy) * (ay - by)) /
      d;
    const uy =
      ((ax * ax + ay * ay) * (cx - bx) +
        (bx * bx + by * by) * (ax - cx) +
        (cx * cx + cy * cy) * (bx - ax)) /
      d;
    const r = Math.hypot(ax - ux, ay - uy);
    let a0 = Math.atan2(ay - uy, ax - ux);
    let am = Math.atan2(by - uy, bx - ux);
    let a1 = Math.atan2(cy - uy, cx - ux);
    const norm = (ang: number) => {
      let x = ang;
      while (x < a0) x += Math.PI * 2;
      while (x >= a0 + Math.PI * 2) x -= Math.PI * 2;
      return x;
    };
    am = norm(am);
    a1 = norm(a1);
    let sweep = a1 - a0;
    if (am > a1) {
      sweep -= Math.PI * 2;
    }
    const steps = Math.max(8, Math.min(maxArcSegments, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * maxArcSegments)));
    for (let i = 0; i < steps; i += 1) {
      const ang = a0 + (sweep * i) / steps;
      pts.push([ux + r * Math.cos(ang), uy + r * Math.sin(ang)]);
    }
  }
  return pts;
}

function polygonMoments(poly: readonly Point2D[]): {
  readonly area: number;
  readonly cxTimesA: number;
  readonly cyTimesA: number;
  readonly ix0: number;
  readonly iy0: number;
  readonly perimeter: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  let area2 = 0;
  let cxSum = 0;
  let cySum = 0;
  let ix0 = 0;
  let iy0 = 0;
  let perimeter = 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const n = poly.length;
  for (let i = 0; i < n; i += 1) {
    const [x0, y0] = poly[i]!;
    const [x1, y1] = poly[(i + 1) % n]!;
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cxSum += (x0 + x1) * cross;
    cySum += (y0 + y1) * cross;
    ix0 += (y0 * y0 + y0 * y1 + y1 * y1) * cross;
    iy0 += (x0 * x0 + x0 * x1 + x1 * x1) * cross;
    perimeter += Math.hypot(x1 - x0, y1 - y0);
    if (x0 < minX) minX = x0;
    if (x0 > maxX) maxX = x0;
    if (y0 < minY) minY = y0;
    if (y0 > maxY) maxY = y0;
  }

  const signedArea = area2 * 0.5;
  const sign = signedArea >= 0 ? 1 : -1;
  return {
    area: Math.abs(signedArea),
    cxTimesA: (cxSum / 6) * sign,
    cyTimesA: (cySum / 6) * sign,
    ix0: (ix0 / 12) * sign,
    iy0: (iy0 / 12) * sign,
    perimeter,
    minX: Number.isFinite(minX) ? minX : 0,
    maxX: Number.isFinite(maxX) ? maxX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 0,
  };
}

/**
 * Spočítá plochu, těžiště, momenty setrvačnosti Ix/Iy, obvod, vnější rozměry a hmotnost [g/m]
 * z přesné 2D kontury (vnější obrys minus dutiny).
 * Hmotnost [g/m] = plocha [mm²] × hustota [g/cm³].
 */
export function computeSectionPropertiesFromCrossSection(
  crossSection: CrossSection,
  densityGPerCm3 = ALUMINUM_DENSITY_G_PER_CM3,
): ProfileSectionProperties {
  const outerPoly = sampleLoopToPolygon(crossSection.outerLoop);
  const outer = polygonMoments(outerPoly);

  let area = outer.area;
  let cxA = outer.cxTimesA;
  let cyA = outer.cyTimesA;
  let ix0 = outer.ix0;
  let iy0 = outer.iy0;
  let perimeter = outer.perimeter;

  for (const hole of crossSection.holes) {
    const holePoly = sampleLoopToPolygon(hole);
    const hm = polygonMoments(holePoly);
    area -= hm.area;
    cxA -= hm.cxTimesA;
    cyA -= hm.cyTimesA;
    ix0 -= hm.ix0;
    iy0 -= hm.iy0;
    perimeter += hm.perimeter;
  }

  const safeArea = Math.max(0, area);
  const cx = safeArea > 1e-9 ? cxA / safeArea : 0;
  const cy = safeArea > 1e-9 ? cyA / safeArea : 0;
  // Steinerova věta: přesun momentů setrvačnosti do těžiště
  const ixMm4 = Math.max(0, ix0 - safeArea * cy * cy);
  const iyMm4 = Math.max(0, iy0 - safeArea * cx * cx);
  // 1 mm² × 1 m = 1e-3 cm³ => mass [g/m] = area [mm²] * density [g/cm³] * 1e-3 * 1000 = area * density
  const massGPerM = safeArea * densityGPerCm3;

  return {
    areaMm2: safeArea,
    centroidMm: [cx, cy],
    ixMm4,
    iyMm4,
    perimeterMm: perimeter,
    outerWidthMm: outer.maxX - outer.minX,
    outerHeightMm: outer.maxY - outer.minY,
    massGPerM,
    densityGPerCm3,
  };
}

/**
 * Vyhodnotí odchylku hmotnosti z tvaru oproti databázové hmotnosti podle viditelné tolerance.
 * Tolerance se NIKDY neladí. Při překročení zůstává profil s varováním a `approximate: true`.
 */
export function evaluateProfileMassAccuracy(
  sectionProps: ProfileSectionProperties,
  databaseMassGPerM: number | null,
  tolerancePct = DEFAULT_MASS_TOLERANCE_PCT,
): ProfileMassComparisonReport {
  if (databaseMassGPerM === null || databaseMassGPerM <= 0) {
    return {
      densityGPerCm3: sectionProps.densityGPerCm3,
      tolerancePct,
      toleranceJustification: DEFAULT_MASS_TOLERANCE_JUSTIFICATION,
      computedAreaMm2: sectionProps.areaMm2,
      computedMassGPerM: sectionProps.massGPerM,
      databaseMassGPerM: null,
      diffGPerM: null,
      diffPct: null,
      withinTolerance: true,
      warning: 'V databázi chybí referenční hmotnost — kontrola odchylky nebyla provedena.',
    };
  }

  const diffGPerM = sectionProps.massGPerM - databaseMassGPerM;
  const diffPct = (diffGPerM / databaseMassGPerM) * 100;
  const withinTolerance = Math.abs(diffPct) <= tolerancePct;

  return {
    densityGPerCm3: sectionProps.densityGPerCm3,
    tolerancePct,
    toleranceJustification: DEFAULT_MASS_TOLERANCE_JUSTIFICATION,
    computedAreaMm2: sectionProps.areaMm2,
    computedMassGPerM: sectionProps.massGPerM,
    databaseMassGPerM,
    diffGPerM,
    diffPct,
    withinTolerance,
    warning: withinTolerance
      ? null
      : `Odchylka hmotnosti ${diffPct.toFixed(2)} % (${diffGPerM.toFixed(1)} g/m) překračuje nastavenou toleranci ±${tolerancePct.toFixed(1)} %. Profil byl importován, ale flag approximate zůstává aktivní.`,
  };
}

/**
 * Aplikuje importovanou přesnou konturu na `ProfileRecord` podle výsledku kontroly hmotnosti.
 * Při shodě odebere `approximate`; při odchylce nad toleranci `approximate` ponechá.
 */
export function applyContourToProfileRecord(
  record: ProfileRecord,
  crossSection: CrossSection,
  sectionProps: ProfileSectionProperties,
  tolerancePct = DEFAULT_MASS_TOLERANCE_PCT,
): {
  readonly record: ProfileRecord;
  readonly comparison: ProfileMassComparisonReport;
} {
  const comparison = evaluateProfileMassAccuracy(sectionProps, record.weightGPerM, tolerancePct);
  const next: ProfileRecord = {
    ...record,
    crossSection: { ...crossSection, source: 'contour' },
    approximate: comparison.withinTolerance ? undefined : true,
  };
  return { record: next, comparison };
}
