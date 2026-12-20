import {
  DEFAULT_MASS_TOLERANCE_PCT,
  computeSectionPropertiesFromCrossSection,
  computeSourceHash,
  evaluateProfileMassAccuracy,
  type ProfileSectionProperties,
} from './profileSource';
import type { ClosedLoop2D, ContourSegment2D, CrossSection, Point2D } from '../cortizo/schema';

/**
 * Adaptér pro vektorové výkresy profilů z PDF katalogů (KROK 14).
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Zpracovává extrahované 2D vektorové segmenty PDF stránky (např. z `pdf.js` nebo PyMuPDF `get_drawings`).
 * - Pokud stránka obsahuje pouze rastr nebo nelze konturu spolehlivě uzavřít, profil přeskočí a vrátí jasný důvod (nic nehádá).
 * - Kalibruje měřítko podle uvedené kóty nebo známé hloubky profilu z databáze.
 * - Každý úspěšný výsledek nese `source = "pdf_vector"` a `confidence = "medium"`.
 */

export type ShapeSourceKind = 'contour' | 'pdf_vector' | 'equivalent';
export type ShapeConfidence = 'high' | 'medium' | 'low';

export interface PdfVectorSegment {
  readonly start: Point2D;
  readonly end: Point2D;
}

export interface PdfVectorPageInput {
  readonly fileName: string;
  readonly pageNumber: number;
  readonly profileCode: string;
  /** True, pokud stránka obsahuje pouze rastrový obrázek bez vektorových křivek. */
  readonly rasterOnly: boolean;
  readonly segments: readonly PdfVectorSegment[];
  /** Známá hloubka/šířka profilu v mm pro kalibraci měřítka. */
  readonly calibrationDepthMm?: number;
  /** Pokud je znám přesný poměr (mm na PDF bod), použije se přednostně. */
  readonly explicitScaleMmPerUnit?: number;
  readonly databaseWeightGPerM?: number | null;
}

export interface PdfVectorImportResult {
  readonly ok: boolean;
  readonly profileCode: string;
  readonly source: ShapeSourceKind;
  readonly confidence: ShapeConfidence;
  readonly sourceHash: string;
  readonly crossSection?: CrossSection;
  readonly sectionProps?: ProfileSectionProperties;
  readonly scaleMmPerUnit?: number;
  readonly approximate: boolean;
  readonly withinTolerance?: boolean;
  readonly diffPct?: number | null;
  readonly skippedReason?: string;
}

function ptsClose(a: Point2D, b: Point2D, tol = 0.05): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
}

function signedArea(pts: readonly Point2D[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[(i + 1) % pts.length]!;
    s += x0 * y1 - x1 * y0;
  }
  return s * 0.5;
}

/**
 * Převede vektorové segmenty PDF stránky na zkalibrovaný `CrossSection` se štítkem `pdf_vector` / `medium`.
 */
export function importPdfVectorProfileDrawing(
  input: PdfVectorPageInput,
  tolerancePct = DEFAULT_MASS_TOLERANCE_PCT,
): PdfVectorImportResult {
  const hash = computeSourceHash(JSON.stringify({ fileName: input.fileName, page: input.pageNumber, segs: input.segments }));

  if (input.rasterOnly) {
    return {
      ok: false,
      profileCode: input.profileCode,
      source: 'equivalent',
      confidence: 'low',
      sourceHash: hash,
      approximate: true,
      skippedReason: `Stránka ${input.pageNumber} souboru ${input.fileName} obsahuje pouze rastr — vektorový import přeskočen.`,
    };
  }

  if (input.segments.length < 3) {
    return {
      ok: false,
      profileCode: input.profileCode,
      source: 'equivalent',
      confidence: 'low',
      sourceHash: hash,
      approximate: true,
      skippedReason: `Nedostatek vektorových segmentů (${input.segments.length}) pro uzavření kontury.`,
    };
  }

  // Složení segmentů do uzavřených smyček
  const pool = [...input.segments];
  const rawLoops: Point2D[][] = [];
  while (pool.length > 0) {
    const first = pool.shift()!;
    const chain: Point2D[] = [first.start, first.end];
    let guard = 0;
    while (!ptsClose(chain[0]!, chain[chain.length - 1]!) && guard < 1000) {
      guard += 1;
      const tail = chain[chain.length - 1]!;
      const idx = pool.findIndex((s) => ptsClose(s.start, tail) || ptsClose(s.end, tail));
      if (idx < 0) break;
      const next = pool.splice(idx, 1)[0]!;
      chain.push(ptsClose(next.start, tail) ? next.end : next.start);
    }
    if (!ptsClose(chain[0]!, chain[chain.length - 1]!) || chain.length < 4) {
      return {
        ok: false,
        profileCode: input.profileCode,
        source: 'equivalent',
        confidence: 'low',
        sourceHash: hash,
        approximate: true,
        skippedReason: `Konturu profilu ${input.profileCode} z PDF stránky ${input.pageNumber} nelze spolehlivě uzavřít.`,
      };
    }
    chain.pop();
    rawLoops.push(chain);
  }

  // Kalibrace měřítka podle explicitního poměru nebo známé hloubky z databáze
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const loop of rawLoops) {
    for (const [x, y] of loop) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const rawSpanX = maxX - minX;
  const rawSpanY = maxY - minY;
  const scale =
    input.explicitScaleMmPerUnit ??
    (input.calibrationDepthMm && Math.max(rawSpanX, rawSpanY) > 1e-6
      ? input.calibrationDepthMm / Math.max(rawSpanX, rawSpanY)
      : null);

  if (scale === null || !Number.isFinite(scale) || scale <= 0) {
    return {
      ok: false,
      profileCode: input.profileCode,
      source: 'equivalent',
      confidence: 'low',
      sourceHash: hash,
      approximate: true,
      skippedReason: `Chybí kalibrační kóta nebo hloubka z databáze pro profil ${input.profileCode}.`,
    };
  }

  const scaledLoops = rawLoops.map((loop) =>
    loop.map(([x, y]): Point2D => [(x - minX) * scale, (y - minY) * scale]),
  );
  scaledLoops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));

  const toClosedLoop = (pts: Point2D[], wantCcw: boolean): ClosedLoop2D => {
    const ordered =
      (wantCcw && signedArea(pts) >= 0) || (!wantCcw && signedArea(pts) <= 0)
        ? pts
        : [...pts].reverse();
    return ordered.map((pt, i): ContourSegment2D => ({
      kind: 'line',
      start: pt,
      end: ordered[(i + 1) % ordered.length]!,
    }));
  };

  const crossSection: CrossSection = {
    source: 'contour',
    outerLoop: toClosedLoop(scaledLoops[0]!, true),
    holes: scaledLoops.slice(1).map((h) => toClosedLoop(h, false)),
  };

  const props = computeSectionPropertiesFromCrossSection(crossSection);
  const acc = evaluateProfileMassAccuracy(
    props,
    input.databaseWeightGPerM ?? null,
    tolerancePct,
  );

  return {
    ok: true,
    profileCode: input.profileCode,
    source: 'pdf_vector',
    confidence: 'medium',
    sourceHash: hash,
    crossSection,
    sectionProps: props,
    scaleMmPerUnit: scale,
    approximate: !acc.withinTolerance,
    withinTolerance: acc.withinTolerance,
    diffPct: acc.diffPct,
    skippedReason: acc.warning ?? undefined,
  };
}
