import type { CrossSection } from './schema';
import {
  parseCortizoBimMetadata,
  type CortizoBimProfileNode,
} from './bimParser';

/**
 * Parser a extraktor geometrie profilů Cortizo do vnitřní B-Rep reprezentace.
 * Extrahuje uzlové body (eurodrážka, zasklení, těsnění, tepelný most, montážní body)
 * a mapuje BIM metadata přímo do uzlů grafu.
 */

export interface ParametricNodePoint {
  readonly id: string;
  readonly name: string;
  readonly purpose: 'eurogroove' | 'glazing' | 'gasket' | 'thermal_break' | 'corner_cleat' | 'drainage' | 'anchor';
  readonly coords2D: readonly [number, number];
  readonly localOffsetMm: readonly [number, number, number];
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export interface ExtractedProfileBRep {
  readonly profileCode: string;
  readonly boundingBox: {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
    readonly widthMm: number;
    readonly heightMm: number;
  };
  readonly outerContourPoints: readonly (readonly [number, number])[];
  readonly chamberCount: number;
  readonly nodePoints: readonly ParametricNodePoint[];
  readonly nodePointsById: Readonly<Record<string, ParametricNodePoint>>;
  readonly bimMetadata: CortizoBimProfileNode;
}

function extractPointsFromCrossSection(section?: CrossSection): [number, number][] {
  if (!section || !section.outerLoop || section.outerLoop.length === 0) {
    // Výchozí obrys profilu 60x45 mm
    return [
      [0, 0],
      [60, 0],
      [60, 45],
      [0, 45],
    ];
  }

  const pts: [number, number][] = [];
  for (const seg of section.outerLoop) {
    pts.push([seg.start[0], seg.start[1]]);
  }
  return pts;
}

/**
 * Převede profilovou geometrii Cortizo na vnitřní B-Rep reprezentaci s uzlovými body a BIM metadaty.
 */
export function extractProfileBRepWithNodes(
  profileCode: string,
  crossSection?: CrossSection,
  seriesName = 'COR 70 Evolution',
): ExtractedProfileBRep {
  const bimMetadata = parseCortizoBimMetadata(profileCode, seriesName);
  const rawPoints = extractPointsFromCrossSection(crossSection);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of rawPoints) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = bimMetadata.frameDepthMm;
    minY = 0;
    maxY = 45;
  }

  const widthMm = Math.round((maxX - minX) * 100) / 100;
  const heightMm = Math.round((maxY - minY) * 100) / 100;

  // 1. Eurodrážka pro kování (standardní Cortizo eurodrážka 16/20 mm na boku křídla/rámu)
  const eurogrooveNode: ParametricNodePoint = {
    id: 'node_eurogroove',
    name: 'Eurodrážka kování (16/20 mm)',
    purpose: 'eurogroove',
    coords2D: [minX + widthMm * 0.5, maxY - 18],
    localOffsetMm: [0, maxY - 18, 0],
    metadata: {
      grooveWidthMm: 16,
      grooveDepthMm: 20,
      standard: 'Eurogroove 16 mm',
    },
  };

  // 2. Zasklívací drážka
  const glazingNode: ParametricNodePoint = {
    id: 'node_glazing',
    name: 'Zasklívací lůžko',
    purpose: 'glazing',
    coords2D: [minX + 15, minY + heightMm * 0.5],
    localOffsetMm: [15, heightMm * 0.5, 0],
    metadata: {
      maxGlassThicknessMm: bimMetadata.glazingMaxThicknessMm,
      rebateDepthMm: 22,
    },
  };

  // 3. Tepelný most (polyamidová izolační vložka)
  const thermalBreakNode: ParametricNodePoint = {
    id: 'node_thermal_break',
    name: 'Polyamidový izolační most',
    purpose: 'thermal_break',
    coords2D: [minX + widthMm * 0.5, minY + heightMm * 0.5],
    localOffsetMm: [widthMm * 0.5, heightMm * 0.5, 0],
    metadata: {
      stripWidthMm: bimMetadata.thermalBreak.stripWidthMm,
      ufValueWPerM2K: bimMetadata.thermalBreak.ufValueWPerM2K,
      conductivity: bimMetadata.thermalBreak.thermalConductivityWPerMK,
    },
  };

  // 4. Středové a vnější těsnění (EPDM)
  const gasketCentralNode: ParametricNodePoint = {
    id: 'node_gasket_central',
    name: 'Středové vulkanizované těsnění EPDM',
    purpose: 'gasket',
    coords2D: [minX + widthMm * 0.45, maxY - 2],
    localOffsetMm: [widthMm * 0.45, maxY - 2, 0],
    metadata: {
      gasketType: bimMetadata.gaskets.centralGasketType,
      acousticDb: bimMetadata.gaskets.acousticRatingDb,
    },
  };

  // 5. Rohový spojovník (45° miter rohová spojka)
  const cornerCleatNode: ParametricNodePoint = {
    id: 'node_corner_cleat',
    name: 'Kotvicí komora rohové spojky',
    purpose: 'corner_cleat',
    coords2D: [minX + 8, minY + 8],
    localOffsetMm: [8, 8, 0],
    metadata: {
      cleatChamberWidthMm: 24,
      cleatChamberHeightMm: 14,
    },
  };

  // 6. Odvodňovací komora
  const drainageNode: ParametricNodePoint = {
    id: 'node_drainage',
    name: 'Odvodňovací kanál',
    purpose: 'drainage',
    coords2D: [minX + widthMm * 0.2, minY + 3],
    localOffsetMm: [widthMm * 0.2, 3, 0],
    metadata: {
      slotWidthMm: 8,
      slotLengthMm: 35,
    },
  };

  const nodePoints: ParametricNodePoint[] = [
    eurogrooveNode,
    glazingNode,
    thermalBreakNode,
    gasketCentralNode,
    cornerCleatNode,
    drainageNode,
  ];

  const nodePointsById: Record<string, ParametricNodePoint> = {};
  for (const n of nodePoints) {
    nodePointsById[n.id] = n;
  }

  const chamberCount = crossSection?.holes?.length ? crossSection.holes.length + 1 : 3;

  return {
    profileCode,
    boundingBox: {
      minX,
      maxX,
      minY,
      maxY,
      widthMm,
      heightMm,
    },
    outerContourPoints: rawPoints,
    chamberCount,
    nodePoints,
    nodePointsById,
    bimMetadata,
  };
}
