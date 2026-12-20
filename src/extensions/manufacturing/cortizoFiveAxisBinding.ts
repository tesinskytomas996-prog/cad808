import { calculateMiterOffset } from '../../data/cortizo/miterCutOffsets';
import type { ProfileRecord } from '../../data/cortizo/schema';

/**
 * Přímé napojení parsovaného Cortizo profilu (`ProfileRecord`) na přípravu
 * dat pro 5-osé CNC frézování/řezání. Přepočítá čistou vs hrubou řeznou délku
 * z geometrického odpočtu pokosu, odvodí základní řezné limity pro hliník a nese
 * poctivou informaci o původu dat (`verifiedFromCatalog` / `approximate`).
 */

export interface CortizoFiveAxisCutSpec {
  readonly profileCode: string;
  readonly system: string;
  readonly profileType: string;
  readonly nominalLengthMm: number;
  readonly startMiterAngleDeg: number;
  readonly endMiterAngleDeg: number;
  readonly startMiterOffsetMm: number;
  readonly endMiterOffsetMm: number;
  readonly netCutLengthMm: number;
  readonly grossCutLengthMm: number;
  readonly crossSectionWidthMm: number;
  readonly crossSectionHeightMm: number;
  readonly weightKgPerPiece: number;
  readonly recommendedRpm: number;
  readonly recommendedFeedMmMin: number;
  readonly verifiedFromCatalog: boolean;
  readonly sourceKind: 'contour' | 'pdf_vector' | 'equivalent';
  readonly notice_cs: string;
}

function getProfileBoundingSize(profile: ProfileRecord): { readonly widthMm: number; readonly heightMm: number } {
  const pts = profile.crossSection?.outerLoop;
  if (!pts || pts.length === 0) {
    return { widthMm: 60, heightMm: profile.depthMm ?? 45 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const seg of pts) {
    const coords = seg.kind === 'arc' ? [seg.start, seg.mid, seg.end] : [seg.start, seg.end];
    for (const [x, y] of coords) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    return { widthMm: 60, heightMm: 45 };
  }
  return {
    widthMm: Math.round((maxX - minX) * 100) / 100,
    heightMm: Math.round((maxY - minY) * 100) / 100,
  };
}

/**
 * Sestaví přesnou výrobní specifikaci pro 5-osé CNC přímo z `ProfileRecord` Cortizo.
 */
export function buildCortizoFiveAxisCutSpec(input: {
  readonly profile: ProfileRecord;
  readonly nominalLengthMm: number;
  readonly startMiterAngleDeg: number;
  readonly endMiterAngleDeg: number;
  readonly bladeKerfMm?: number;
  readonly machiningAllowanceMm?: number;
}): CortizoFiveAxisCutSpec {
  const { profile, nominalLengthMm, startMiterAngleDeg, endMiterAngleDeg } = input;
  const kerf = Math.max(0, input.bladeKerfMm ?? 4);
  const allowance = Math.max(0, input.machiningAllowanceMm ?? 0.5);

  const bbox = getProfileBoundingSize(profile);
  const startOffset = calculateMiterOffset(bbox.heightMm, startMiterAngleDeg);
  const endOffset = calculateMiterOffset(bbox.heightMm, endMiterAngleDeg);
  const netCutLengthMm = Math.round(nominalLengthMm * 100) / 100;
  const grossCutLengthMm =
    Math.round((nominalLengthMm + startOffset + endOffset + kerf + allowance) * 100) / 100;

  const weightKgPerPiece =
    Math.round(((profile.weightGPerM * grossCutLengthMm) / 1_000_000) * 10000) / 10000;

  // Orientační parametry pro tenkostěnné hliníkové profily EN AW-6063
  const heavyProfile = profile.weightGPerM > 1800;
  const recommendedRpm = heavyProfile ? 14000 : 18000;
  const recommendedFeedMmMin = heavyProfile ? 1400 : 2200;

  const sourceKind = profile.crossSection?.source ?? 'equivalent';
  const verifiedFromCatalog = sourceKind === 'contour' || sourceKind === 'pdf_vector';
  const notice_cs = verifiedFromCatalog
    ? `Kontura profilu ${profile.code} načtena ze zdroje "${sourceKind}"; řezné parametry jsou orientační — ověřit na konkrétním 5-osém CNC.`
    : `Profil ${profile.code} používá náhradní průřez (equivalent) — před odesláním do 5-osé výroby doplňte přesný DXF řez dodavatele.`;

  return {
    profileCode: profile.code,
    system: profile.system,
    profileType: profile.type,
    nominalLengthMm,
    startMiterAngleDeg,
    endMiterAngleDeg,
    startMiterOffsetMm: Math.round(startOffset * 1000) / 1000,
    endMiterOffsetMm: Math.round(endOffset * 1000) / 1000,
    netCutLengthMm,
    grossCutLengthMm,
    crossSectionWidthMm: bbox.widthMm,
    crossSectionHeightMm: bbox.heightMm,
    weightKgPerPiece,
    recommendedRpm,
    recommendedFeedMmMin,
    verifiedFromCatalog,
    sourceKind,
    notice_cs,
  };
}
