import { z } from 'zod';
import {
  computeLoopSignedAreaMm2,
  computeCrossSectionAreaMm2,
} from '../adapters/dxfContourImport';
import { computeSourceHash } from '../adapters/profileSource';
import {
  crossSectionSchema,
  type ClosedLoop2D,
  type ContourSegment2D,
  type CrossSection,
  type Point2D,
} from '../cortizo/schema';
import { formatZodIssues, type ValidationIssue } from '../errors';
import {
  DEFAULT_ALUMINUM_MATERIAL,
  loadProfileGeometry,
  PROFILE_CONTRACT_VERSION,
  type LoadProfileGeometryResult,
  type MaterialSpec,
  type ProfileDimensions,
  type ProfileMetadata,
} from '../profileContract';

/**
 * KROK 15 — Čisté mapování výstupu `contours.json` (`extract_contours.py`) do schémat `src/data`.
 *
 * Pravidla:
 * - Převádí polygony v mm na uzavřené kontury z úseček a kruhových oblouků (rozpoznání kružnic a oblouků
 *   z hustých polylinií v zadané toleranci bez falešných pozitivů na hrubých rozích).
 * - Ověřuje uzavřenost (chyba s přesnou polohou), nesamoprotínání (vně i v dutinách), orientaci
 *   (vnější CCW, dutiny CW), nulovou délku segmentů a vnoření dutin uvnitř obrysu.
 * - Zachovává `source` (`"pdf_vector"` nebo `"contour"`), `confidence`, odkaz na zdroj (soubor, strana, hash)
 *   a `deviation_pct`.
 * - NIKDY nemění tolerance pro dosažení shody.
 * - Odebere `approximate` (`approximate = false`) JEN při `status = "ok"` a jednoznačném `best_candidate = true`.
 *   Při neshodě nebo více kandidátech bez jasného vítěze zůstává `approximate = true` a položka míří do fronty ruční kontroly.
 */

export const contourPointMmSchema = z.tuple([
  z.number('Souřadnice X musí být číslo.').finite('Souřadnice X musí být konečné číslo.'),
  z.number('Souřadnice Y musí být číslo.').finite('Souřadnice Y musí být konečné číslo.'),
]);

export const contourCandidateEntrySchema = z.object({
  code: z.string().min(1, 'Kód profilu v contours.json nesmí být prázdný.'),
  page: z.number().int().nonnegative(),
  outer_mm: z.array(contourPointMmSchema),
  holes_mm: z.array(z.array(contourPointMmSchema)).default([]),
  area_mm2: z.number().finite().nonnegative(),
  weight_from_shape_gm: z.number().finite().nonnegative(),
  weight_db_gm: z.number().finite().nullable(),
  deviation_pct: z.number().finite().nullable(),
  status: z.string().min(1),
  source: z.enum(['pdf_vector', 'contour']),
  confidence: z.enum(['high', 'medium', 'low']),
  best_candidate: z.boolean(),
  source_file: z.string().optional(),
  source_hash: z.string().optional(),
  /** Volitelný explicitní příznak otevřené smyčky z extraktoru. */
  closed: z.boolean().optional(),
});

export const contoursJsonSchema = z.union([
  z.array(contourCandidateEntrySchema),
  z.object({
    source_file: z.string().optional(),
    source_hash: z.string().optional(),
    candidates: z.array(contourCandidateEntrySchema),
  }),
]);

export const contourMappingOptionsSchema = z.object({
  endpointToleranceMm: z
    .number()
    .finite('Tolerance spojitosti musí být konečné číslo.')
    .positive('Tolerance spojitosti musí být kladná.')
    .optional(),
  openGapDetectMm: z
    .number()
    .finite('Mez mezery musí být konečné číslo.')
    .positive('Mez mezery musí být kladná.')
    .optional(),
  arcFitToleranceMm: z
    .number()
    .finite('Tolerance prokladu oblouku musí být konečné číslo.')
    .positive('Tolerance prokladu oblouku musí být kladná.')
    .optional(),
  defaultSourceFile: z.string().min(1).optional(),
});

export const contourLocationErrorSchema = z.object({
  code: z.enum([
    'OPEN_CONTOUR',
    'DEGENERATE_LOOP',
    'SELF_INTERSECTION',
    'HOLE_OUTSIDE_OUTER',
    'HOLE_OVERLAP',
    'ZERO_LENGTH_SEGMENT',
    'INVALID_SCHEMA',
  ]),
  profileCode: z.string(),
  message: z.string(),
  point: contourPointMmSchema.optional(),
  endPoint: contourPointMmSchema.optional(),
  gapMm: z.number().finite().optional(),
  loopKind: z.enum(['outer', 'hole', 'schema']),
});

export const mappedProfileCrossSectionSchema = z.object({
  code: z.string().min(1),
  crossSection: crossSectionSchema,
  source: z.enum(['pdf_vector', 'contour']),
  confidence: z.enum(['high', 'medium', 'low']),
  approximate: z.boolean(),
  status: z.string().min(1),
  deviationPct: z.number().finite().nullable(),
  sourceRef: z.object({
    file: z.string().min(1),
    page: z.number().int().nonnegative(),
    fileHash: z.string().min(1),
  }),
  recognizedArcCount: z.number().int().nonnegative(),
  totalSegmentCount: z.number().int().positive(),
});

export const manualReviewQueueItemSchema = z.object({
  code: z.string().min(1),
  reason: z.string().min(1),
  status: z.string().min(1),
  deviationPct: z.number().finite().nullable(),
  source: z.enum(['pdf_vector', 'contour']),
  confidence: z.enum(['high', 'medium', 'low']),
  approximate: z.literal(true),
  candidateCount: z.number().int().positive(),
  pages: z.array(z.number().int().nonnegative()),
  svgPreview: z.string(),
});

export const mapperValidationIssueSchema = z.object({
  path: z.string(),
  message: z.string(),
  code: z.string().optional(),
});

export const mapContoursResultSchema = z.object({
  ok: z.boolean(),
  mapped: z.array(mappedProfileCrossSectionSchema),
  manualReviewQueue: z.array(manualReviewQueueItemSchema),
  errors: z.array(contourLocationErrorSchema),
  issues: z.array(mapperValidationIssueSchema),
  schemaIssues: z.array(mapperValidationIssueSchema),
});

export type ContourCandidateEntry = z.infer<typeof contourCandidateEntrySchema>;
export type ContoursJsonInput = z.infer<typeof contoursJsonSchema>;
export type ContourMappingOptions = z.infer<typeof contourMappingOptionsSchema>;
export type ContourLocationError = z.infer<typeof contourLocationErrorSchema>;
export type MappedProfileCrossSection = z.infer<typeof mappedProfileCrossSectionSchema>;
export type ManualReviewQueueItem = z.infer<typeof manualReviewQueueItemSchema>;
export type MapContoursResult = z.infer<typeof mapContoursResultSchema>;

const EPS = 1e-8;
const MIN_ARC_SPAN_RAD = (12 * Math.PI) / 180;
const MAX_CHORD_ANGLE_STEP_RAD = Math.PI / 2;

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function toJsonPointer(segments: readonly (string | number)[]): string {
  if (segments.length === 0) return '/root';
  return `/${segments.map((seg) => escapePointer(String(seg))).join('/')}`;
}

function dist2d(a: Point2D, b: Point2D): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function signedPolygonArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    if (!p0 || !p1) continue;
    sum += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return sum * 0.5;
}

function normalizeAnglePositive(angle: number): number {
  const twoPi = Math.PI * 2;
  let x = angle % twoPi;
  if (x < 0) x += twoPi;
  return x;
}

function signedDeltaAngle(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

function fitCircleThreePoints(
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
): { readonly cx: number; readonly cy: number; readonly r: number } | null {
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const [x3, y3] = p3;
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (!Number.isFinite(d) || Math.abs(d) < 1e-9) return null;

  const ux =
    ((x1 * x1 + y1 * y1) * (y2 - y3) +
      (x2 * x2 + y2 * y2) * (y3 - y1) +
      (x3 * x3 + y3 * y3) * (y1 - y2)) /
    d;
  const uy =
    ((x1 * x1 + y1 * y1) * (x3 - x2) +
      (x2 * x2 + y2 * y2) * (x1 - x3) +
      (x3 * x3 + y3 * y3) * (x2 - x1)) /
    d;
  const r = Math.hypot(x1 - ux, y1 - uy);
  if (!Number.isFinite(ux) || !Number.isFinite(uy) || !Number.isFinite(r) || r < 0.1 || r > 50000) {
    return null;
  }
  return { cx: ux, cy: uy, r };
}

function arcMidpointFromThreePoints(
  start: Point2D,
  sample: Point2D,
  end: Point2D,
  cx: number,
  cy: number,
  r: number,
): Point2D | null {
  const a0 = Math.atan2(start[1] - cy, start[0] - cx);
  const as = Math.atan2(sample[1] - cy, sample[0] - cx);
  const a1 = Math.atan2(end[1] - cy, end[0] - cx);

  const dCcw = (from: number, to: number) => normalizeAnglePositive(to - from);
  const spanCcw = dCcw(a0, a1);
  const spanSample = dCcw(a0, as);
  const sampleOnCcw = spanSample <= spanCcw + 1e-6;
  const span = sampleOnCcw ? spanCcw : -dCcw(a1, a0);
  if (!Number.isFinite(span) || Math.abs(span) < 1e-6) {
    return null;
  }
  const midAngle = a0 + span * 0.5;
  const mid: Point2D = [cx + r * Math.cos(midAngle), cy + r * Math.sin(midAngle)];
  if (!Number.isFinite(mid[0]) || !Number.isFinite(mid[1])) {
    return null;
  }
  return mid;
}

function computeMinimumInteriorEdgeLength(rawPoints: readonly Point2D[]): number {
  let minEdge = Number.POSITIVE_INFINITY;
  for (let i = 0; i + 1 < rawPoints.length; i += 1) {
    const a = rawPoints[i];
    const b = rawPoints[i + 1];
    if (!a || !b) continue;
    const len = dist2d(a, b);
    if (len > EPS && len < minEdge) {
      minEdge = len;
    }
  }
  return minEdge;
}

function checkChordSequenceFitsCircle(
  pts: readonly Point2D[],
  startIdx: number,
  endIdx: number,
  cx: number,
  cy: number,
  r: number,
  arcTol: number,
): { readonly fits: boolean; readonly totalSpanRad: number } {
  const n = pts.length;
  let directionSign = 0;
  let totalSpan = 0;

  for (let k = startIdx; k <= endIdx; k += 1) {
    const pk = pts[k % n];
    if (!pk) return { fits: false, totalSpanRad: 0 };
    if (Math.abs(Math.hypot(pk[0] - cx, pk[1] - cy) - r) > arcTol) {
      return { fits: false, totalSpanRad: 0 };
    }
    if (k < endIdx) {
      const pNext = pts[(k + 1) % n];
      if (!pNext) return { fits: false, totalSpanRad: 0 };
      const chord = dist2d(pk, pNext);
      if (chord <= EPS || chord > 2 * r + arcTol) {
        return { fits: false, totalSpanRad: 0 };
      }
      // Střed každé tětivy se nesmí odchýlit od kružnice o více než arcTol (odmítne obdélníky/hrubé rohy)
      const midX = (pk[0] + pNext[0]) * 0.5;
      const midY = (pk[1] + pNext[1]) * 0.5;
      const midDev = Math.abs(Math.hypot(midX - cx, midY - cy) - r);
      if (midDev > arcTol) {
        return { fits: false, totalSpanRad: 0 };
      }

      const ak = Math.atan2(pk[1] - cy, pk[0] - cx);
      const aNext = Math.atan2(pNext[1] - cy, pNext[0] - cx);
      const step = signedDeltaAngle(ak, aNext);
      if (Math.abs(step) < 1e-6 || Math.abs(step) > MAX_CHORD_ANGLE_STEP_RAD) {
        return { fits: false, totalSpanRad: 0 };
      }
      const stepSign = step > 0 ? 1 : -1;
      if (directionSign === 0) {
        directionSign = stepSign;
      } else if (directionSign !== stepSign) {
        return { fits: false, totalSpanRad: 0 };
      }
      totalSpan += step;
    }
  }

  return {
    fits: Math.abs(totalSpan) >= MIN_ARC_SPAN_RAD && Math.abs(totalSpan) <= Math.PI * 1.99,
    totalSpanRad: totalSpan,
  };
}

function validateProducedLoopSegments(
  loop: ClosedLoop2D,
  endpointTol: number,
): { readonly ok: true } | { readonly ok: false; readonly error: Omit<ContourLocationError, 'profileCode' | 'loopKind'> } {
  for (let idx = 0; idx < loop.length; idx += 1) {
    const seg = loop[idx];
    if (!seg) continue;
    const len = dist2d(seg.start, seg.end);
    if (seg.kind === 'line') {
      if (!Number.isFinite(len) || len <= EPS) {
        return {
          ok: false,
          error: {
            code: 'ZERO_LENGTH_SEGMENT',
            message: `Segment #${idx} má nulovou délku v bodě [${seg.start[0].toFixed(3)}; ${seg.start[1].toFixed(3)}].`,
            point: seg.start,
          },
        };
      }
    } else {
      const d1 = dist2d(seg.start, seg.mid);
      const d2 = dist2d(seg.mid, seg.end);
      if (!Number.isFinite(d1) || !Number.isFinite(d2) || d1 <= EPS || d2 <= EPS) {
        return {
          ok: false,
          error: {
            code: 'ZERO_LENGTH_SEGMENT',
            message: `Obloukový segment #${idx} má nulovou délku v bodě [${seg.start[0].toFixed(3)}; ${seg.start[1].toFixed(3)}].`,
            point: seg.start,
          },
        };
      }
    }

    const nextSeg = loop[(idx + 1) % loop.length];
    if (nextSeg) {
      const gap = dist2d(seg.end, nextSeg.start);
      if (gap > endpointTol) {
        return {
          ok: false,
          error: {
            code: 'OPEN_CONTOUR',
            message: `Kontura není spojitá mezi segmentem #${idx} a #${(idx + 1) % loop.length} (mezera ${gap.toFixed(3)} mm).`,
            point: seg.end,
            endPoint: nextSeg.start,
            gapMm: gap,
          },
        };
      }
    }
  }
  return { ok: true };
}

function reverseContourSegment(seg: ContourSegment2D): ContourSegment2D {
  if (seg.kind === 'line') {
    return { kind: 'line', start: seg.end, end: seg.start };
  }
  return { kind: 'arc', start: seg.end, mid: seg.mid, end: seg.start };
}

function orientLoop(loop: ClosedLoop2D, wantCcw: boolean): ClosedLoop2D {
  const area = computeLoopSignedAreaMm2(loop);
  const matches = (wantCcw && area > 0) || (!wantCcw && area < 0);
  if (matches) {
    return loop;
  }
  const reversed: ContourSegment2D[] = [];
  for (let i = loop.length - 1; i >= 0; i -= 1) {
    const seg = loop[i];
    if (seg) {
      reversed.push(reverseContourSegment(seg));
    }
  }
  return reversed;
}

/**
 * Rozpozná plnou kružnici nebo souvislé kruhové oblouky z husté polylinie a zbytek převede na úsečky.
 */
export function polygonPointsToSegments(
  rawPoints: readonly Point2D[],
  wantCcw: boolean,
  options: {
    readonly endpointToleranceMm?: number;
    readonly openGapDetectMm?: number;
    readonly arcFitToleranceMm?: number;
    readonly explicitClosed?: boolean;
  } = {},
): {
  readonly ok: boolean;
  readonly loop?: ClosedLoop2D;
  readonly sampledPoly?: readonly Point2D[];
  readonly recognizedArcCount: number;
  readonly error?: Omit<ContourLocationError, 'profileCode' | 'loopKind'>;
} {
  const endpointTol = options.endpointToleranceMm ?? 0.01;
  const openGapThreshold = options.openGapDetectMm ?? 3.0;
  const arcTol = options.arcFitToleranceMm ?? 0.05;

  for (let i = 0; i < rawPoints.length; i += 1) {
    const pt = rawPoints[i];
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      return {
        ok: false,
        recognizedArcCount: 0,
        error: {
          code: 'DEGENERATE_LOOP',
          message: `Vrchol #${i} kontury obsahuje neplatnou (nekonečnou nebo NaN) souřadnici.`,
        },
      };
    }
  }

  if (options.explicitClosed === false) {
    const first = rawPoints[0];
    const last = rawPoints[rawPoints.length - 1];
    const gapMm = first && last ? dist2d(first, last) : undefined;
    return {
      ok: false,
      recognizedArcCount: 0,
      error: {
        code: 'OPEN_CONTOUR',
        message: `Kontura není uzavřená (mezera ${(gapMm ?? 0).toFixed(3)} mm mezi [${last?.[0] ?? 0}; ${last?.[1] ?? 0}] a [${first?.[0] ?? 0}; ${first?.[1] ?? 0}]).`,
        point: last,
        endPoint: first,
        gapMm,
      },
    };
  }

  if (rawPoints.length < 3) {
    return {
      ok: false,
      recognizedArcCount: 0,
      error: {
        code: 'DEGENERATE_LOOP',
        message: `Kontura má pouze ${rawPoints.length} bodů (minimum jsou 3 vrcholy).`,
        point: rawPoints[0],
      },
    };
  }

  const first = rawPoints[0];
  const last = rawPoints[rawPoints.length - 1];
  if (first && last) {
    const endGap = dist2d(first, last);
    const minInteriorEdge = computeMinimumInteriorEdgeLength(rawPoints);
    // Skutečná mezera u nedovřené polylinie je menší než otevřený práh i výrazně kratší než okolní hrany
    // (aby se uzavřený jemně vzorkovaný N-úhelník bez opakovaného prvního bodu nehlásil jako otevřený).
    if (
      endGap > endpointTol &&
      endGap <= openGapThreshold &&
      rawPoints.length >= 4 &&
      Number.isFinite(minInteriorEdge) &&
      minInteriorEdge > EPS &&
      endGap < minInteriorEdge * 0.5
    ) {
      return {
        ok: false,
        recognizedArcCount: 0,
        error: {
          code: 'OPEN_CONTOUR',
          message: `Kontura není uzavřená: mezera ${endGap.toFixed(3)} mm mezi [${last[0].toFixed(2)}; ${last[1].toFixed(2)}] a [${first[0].toFixed(2)}; ${first[1].toFixed(2)}].`,
          point: last,
          endPoint: first,
          gapMm: endGap,
        },
      };
    }
  }

  // Odstranění duplicitních koncových / sousedních vrcholů
  const deduped: Point2D[] = [];
  for (const pt of rawPoints) {
    const prev = deduped[deduped.length - 1];
    if (!prev || dist2d(prev, pt) > EPS) {
      deduped.push(pt);
    }
  }
  const dedupFirst = deduped[0];
  const dedupLast = deduped[deduped.length - 1];
  if (deduped.length >= 2 && dedupFirst && dedupLast && dist2d(dedupFirst, dedupLast) <= endpointTol) {
    deduped.pop();
  }

  if (deduped.length < 3) {
    return {
      ok: false,
      recognizedArcCount: 0,
      error: {
        code: 'DEGENERATE_LOOP',
        message: 'Kontura po odstranění duplicitních bodů nemá alespoň 3 vrcholy.',
        point: deduped[0],
      },
    };
  }

  const polyArea = signedPolygonArea(deduped);
  if (!Number.isFinite(polyArea) || Math.abs(polyArea) < 1e-4) {
    return {
      ok: false,
      recognizedArcCount: 0,
      error: {
        code: 'DEGENERATE_LOOP',
        message: 'Kontura má nulovou plochu.',
        point: deduped[0],
      },
    };
  }

  const pts =
    (wantCcw && polyArea >= 0) || (!wantCcw && polyArea <= 0) ? deduped : [...deduped].reverse();
  const n = pts.length;

  // 1. Rozpoznání plné kružnice z husté smyčky (>= 8 vrcholů)
  if (n >= 8) {
    const pA = pts[0];
    const pB = pts[Math.floor(n / 3)];
    const pC = pts[Math.floor((2 * n) / 3)];
    if (pA && pB && pC) {
      const fullCircle = fitCircleThreePoints(pA, pB, pC);
      if (fullCircle) {
        let isFullCircle = true;
        let dirSign = 0;
        let angleAccum = 0;
        for (let k = 0; k < n; k += 1) {
          const pk = pts[k];
          const pNext = pts[(k + 1) % n];
          if (!pk || !pNext) {
            isFullCircle = false;
            break;
          }
          if (Math.abs(Math.hypot(pk[0] - fullCircle.cx, pk[1] - fullCircle.cy) - fullCircle.r) > arcTol) {
            isFullCircle = false;
            break;
          }
          const ak = Math.atan2(pk[1] - fullCircle.cy, pk[0] - fullCircle.cx);
          const aNext = Math.atan2(pNext[1] - fullCircle.cy, pNext[0] - fullCircle.cx);
          const step = signedDeltaAngle(ak, aNext);
          if (Math.abs(step) < 1e-6 || Math.abs(step) > Math.PI / 3) {
            isFullCircle = false;
            break;
          }
          const s = step > 0 ? 1 : -1;
          if (dirSign === 0) dirSign = s;
          else if (dirSign !== s) {
            isFullCircle = false;
            break;
          }
          angleAccum += step;
        }
        if (isFullCircle && Math.abs(Math.abs(angleAccum) - Math.PI * 2) < 0.2) {
          const opp = pts[Math.floor(n / 2)];
          const q1 = pts[Math.floor(n / 4)];
          const q3 = pts[Math.floor((3 * n) / 4)];
          if (opp && q1 && q3) {
            const mid1 = arcMidpointFromThreePoints(
              pA,
              q1,
              opp,
              fullCircle.cx,
              fullCircle.cy,
              fullCircle.r,
            );
            const mid2 = arcMidpointFromThreePoints(
              opp,
              q3,
              pA,
              fullCircle.cx,
              fullCircle.cy,
              fullCircle.r,
            );
            if (mid1 && mid2) {
              const rawCircleLoop: ClosedLoop2D = [
                { kind: 'arc', start: pA, mid: mid1, end: opp },
                { kind: 'arc', start: opp, mid: mid2, end: pA },
              ];
              const orientedCircle = orientLoop(rawCircleLoop, wantCcw);
              const segCheck = validateProducedLoopSegments(orientedCircle, endpointTol);
              if (!segCheck.ok) {
                return { ok: false, recognizedArcCount: 0, error: segCheck.error };
              }
              return {
                ok: true,
                loop: orientedCircle,
                sampledPoly: pts,
                recognizedArcCount: 2,
              };
            }
          }
        }
      }
    }
  }

  // 2. Rozpoznání částečných kruhových oblouků v polylinii (s kontrolou sagitty tětiv)
  const segments: ContourSegment2D[] = [];
  let recognizedArcCount = 0;
  let i = 0;

  while (i < n) {
    let bestEnd = -1;
    let bestCircle: { readonly cx: number; readonly cy: number; readonly r: number } | null = null;

    if (i + 3 <= n) {
      for (let end = Math.min(n, i + 40); end >= i + 3; end -= 1) {
        const startPt = pts[i];
        const endPt = pts[end % n];
        const midSample = pts[(i + Math.floor((end - i) / 2)) % n];
        if (!startPt || !endPt || !midSample) continue;

        const circle = fitCircleThreePoints(startPt, midSample, endPt);
        if (!circle) continue;

        const chordFit = checkChordSequenceFitsCircle(
          pts,
          i,
          end,
          circle.cx,
          circle.cy,
          circle.r,
          arcTol,
        );
        if (!chordFit.fits) continue;

        bestEnd = end;
        bestCircle = circle;
        break;
      }
    }

    if (bestEnd > i && bestCircle) {
      const startPt = pts[i];
      const endPt = pts[bestEnd % n];
      const samplePt = pts[(i + Math.floor((bestEnd - i) / 2)) % n];
      if (startPt && endPt && samplePt) {
        const midPt = arcMidpointFromThreePoints(
          startPt,
          samplePt,
          endPt,
          bestCircle.cx,
          bestCircle.cy,
          bestCircle.r,
        );
        if (midPt && dist2d(startPt, endPt) > EPS) {
          segments.push({
            kind: 'arc',
            start: startPt,
            mid: midPt,
            end: endPt,
          });
          recognizedArcCount += 1;
          i = bestEnd;
          continue;
        }
      }
    }

    const segStart = pts[i];
    const segEnd = pts[(i + 1) % n];
    if (segStart && segEnd) {
      segments.push({
        kind: 'line',
        start: segStart,
        end: segEnd,
      });
    }
    i += 1;
  }

  if (segments.length === 0) {
    return {
      ok: false,
      recognizedArcCount: 0,
      error: {
        code: 'DEGENERATE_LOOP',
        message: 'Kontura po konverzi neobsahuje žádné platné segmenty.',
        point: pts[0],
      },
    };
  }

  const oriented = orientLoop(segments, wantCcw);
  const segValidation = validateProducedLoopSegments(oriented, endpointTol);
  if (!segValidation.ok) {
    return {
      ok: false,
      recognizedArcCount: 0,
      error: segValidation.error,
    };
  }

  return {
    ok: true,
    loop: oriented,
    sampledPoly: pts,
    recognizedArcCount,
  };
}

function segmentsIntersect2D(a0: Point2D, a1: Point2D, b0: Point2D, b1: Point2D): Point2D | null {
  const rX = a1[0] - a0[0];
  const rY = a1[1] - a0[1];
  const sX = b1[0] - b0[0];
  const sY = b1[1] - b0[1];
  const rLen = Math.hypot(rX, rY);
  const sLen = Math.hypot(sX, sY);
  if (rLen < EPS || sLen < EPS) return null;

  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;
  const denom = cross(rX, rY, sX, sY);
  if (Math.abs(denom) <= 1e-9 * rLen * sLen) {
    return null;
  }

  const qpx = b0[0] - a0[0];
  const qpy = b0[1] - a0[1];
  const t = cross(qpx, qpy, sX, sY) / denom;
  const u = cross(qpx, qpy, rX, rY) / denom;

  if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
    return [a0[0] + t * rX, a0[1] + t * rY];
  }
  return null;
}

function hasPolygonSelfIntersection(pts: readonly Point2D[]): Point2D | null {
  const n = pts.length;
  for (let i = 0; i < n; i += 1) {
    const a0 = pts[i];
    const a1 = pts[(i + 1) % n];
    if (!a0 || !a1 || dist2d(a0, a1) <= EPS) continue;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      const b0 = pts[j];
      const b1 = pts[(j + 1) % n];
      if (!b0 || !b1 || dist2d(b0, b1) <= EPS) continue;
      const hit = segmentsIntersect2D(a0, a1, b0, b1);
      if (hit) {
        return hit;
      }
    }
  }
  return null;
}

function findLoopsBoundaryIntersection(
  polyA: readonly Point2D[],
  polyB: readonly Point2D[],
): Point2D | null {
  const nA = polyA.length;
  const nB = polyB.length;
  for (let i = 0; i < nA; i += 1) {
    const a0 = polyA[i];
    const a1 = polyA[(i + 1) % nA];
    if (!a0 || !a1 || dist2d(a0, a1) <= EPS) continue;
    for (let j = 0; j < nB; j += 1) {
      const b0 = polyB[j];
      const b1 = polyB[(j + 1) % nB];
      if (!b0 || !b1 || dist2d(b0, b1) <= EPS) continue;
      const hit = segmentsIntersect2D(a0, a1, b0, b1);
      if (hit) return hit;
    }
  }
  return null;
}

function pointInsidePolygon(pt: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const pi = poly[i];
    const pj = poly[j];
    if (!pi || !pj) continue;
    const [xi, yi] = pi;
    const [xj, yj] = pj;
    const denom = yj - yi;
    if (Math.abs(denom) <= 1e-18) continue;
    const intersect = yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / denom + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function buildSvgPreview(outer: readonly Point2D[], holes: readonly (readonly Point2D[])[]): string {
  const allPts = [...outer, ...holes.flat()];
  if (allPts.length === 0) return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>';
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of allPts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const w = Math.max(1, maxX - minX);
  const h = Math.max(1, maxY - minY);
  const pathFrom = (pts: readonly Point2D[]) =>
    pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' ') + ' Z';
  const holePaths = holes
    .map((hPts) => `<path d="${pathFrom(hPts)}" fill="#1e293b" stroke="#f59e0b" stroke-width="0.4"/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${(minX - 2).toFixed(1)} ${(minY - 2).toFixed(1)} ${(w + 4).toFixed(1)} ${(h + 4).toFixed(1)}"><path d="${pathFrom(outer)}" fill="#334155" stroke="#38bdf8" stroke-width="0.5"/>${holePaths}</svg>`;
}

/**
 * Čistá mapovací funkce převádějící `contours.json` z `extract_contours.py` do `CrossSection`
 * schémat a fronty ruční kontroly. Nikdy nevyhazuje neošetřenou výjimku.
 */
export function mapContoursJsonToCrossSections(
  rawInput: unknown,
  options: ContourMappingOptions = {},
): MapContoursResult {
  const optionsCheck = contourMappingOptionsSchema.safeParse(options);
  if (!optionsCheck.success) {
    const schemaIssues = formatZodIssues(optionsCheck.error);
    const pointerIssues: ValidationIssue[] = optionsCheck.error.issues.map((iss) => ({
      code: 'E_OPTIONS_INVALID',
      path: toJsonPointer(['options', ...iss.path.map((p) => String(p))]),
      message: iss.message,
    }));
    return {
      ok: false,
      mapped: [],
      manualReviewQueue: [],
      errors: pointerIssues.map((iss) => ({
        code: 'INVALID_SCHEMA',
        profileCode: '—',
        message: `${iss.path}: ${iss.message}`,
        loopKind: 'schema',
      })),
      issues: pointerIssues,
      schemaIssues: [...schemaIssues],
    };
  }
  const validOptions = optionsCheck.data;

  const parsed = contoursJsonSchema.safeParse(rawInput);
  if (!parsed.success) {
    const schemaIssues = formatZodIssues(parsed.error);
    const pointerIssues: ValidationIssue[] = parsed.error.issues.map((iss, idx) => ({
      code: 'E_SCHEMA_INVALID',
      path: toJsonPointer(iss.path.map((p) => String(p))),
      message: schemaIssues[idx]?.message ?? iss.message,
    }));
    return {
      ok: false,
      mapped: [],
      manualReviewQueue: [],
      errors: pointerIssues.map((iss) => ({
        code: 'INVALID_SCHEMA',
        profileCode: '—',
        message: `${iss.path}: ${iss.message}`,
        loopKind: 'schema',
      })),
      issues: pointerIssues,
      schemaIssues: [...schemaIssues],
    };
  }

  const rootFile = Array.isArray(parsed.data)
    ? validOptions.defaultSourceFile ?? 'contours.json'
    : parsed.data.source_file ?? validOptions.defaultSourceFile ?? 'contours.json';
  const rootHash = Array.isArray(parsed.data)
    ? computeSourceHash(JSON.stringify(parsed.data))
    : parsed.data.source_hash ?? computeSourceHash(JSON.stringify(parsed.data));
  const entries = Array.isArray(parsed.data) ? parsed.data : parsed.data.candidates;

  // Seskupení podle kódu profilu pro detekci vícero kandidátů
  const byCode = new Map<string, ContourCandidateEntry[]>();
  for (const entry of entries) {
    const list = byCode.get(entry.code) ?? [];
    list.push(entry);
    byCode.set(entry.code, list);
  }

  const mapped: MappedProfileCrossSection[] = [];
  const manualReviewQueue: ManualReviewQueueItem[] = [];
  const errors: ContourLocationError[] = [];
  const issues: ValidationIssue[] = [];

  const pushError = (
    err: ContourLocationError,
    pointerSegments: readonly (string | number)[],
  ): void => {
    errors.push(err);
    issues.push({
      code: err.code,
      path: toJsonPointer(pointerSegments),
      message: err.message,
    });
  };

  for (const [code, candidates] of byCode.entries()) {
    const bestCandidates = candidates.filter((c) => c.best_candidate);
    const hasUniqueBestWinner =
      candidates.length === 1
        ? Boolean(candidates[0]?.best_candidate)
        : bestCandidates.length === 1;

    const chosen = bestCandidates[0] ?? candidates[0];
    if (!chosen) continue;
    const multipleAmbiguous = candidates.length > 1 && bestCandidates.length !== 1;

    const outerCheck = polygonPointsToSegments(chosen.outer_mm, true, {
      endpointToleranceMm: validOptions.endpointToleranceMm,
      openGapDetectMm: validOptions.openGapDetectMm,
      arcFitToleranceMm: validOptions.arcFitToleranceMm,
      explicitClosed: chosen.closed,
    });
    if (!outerCheck.ok || !outerCheck.loop || !outerCheck.sampledPoly) {
      pushError(
        {
          code: outerCheck.error?.code ?? 'OPEN_CONTOUR',
          profileCode: code,
          message: outerCheck.error?.message ?? 'Neplatný vnější obrys.',
          point: outerCheck.error?.point,
          endPoint: outerCheck.error?.endPoint,
          gapMm: outerCheck.error?.gapMm,
          loopKind: 'outer',
        },
        ['candidates', code, 'outer_mm'],
      );
      continue;
    }

    const outerPoly = outerCheck.sampledPoly;
    const selfHitOuter = hasPolygonSelfIntersection(outerPoly);
    if (selfHitOuter) {
      pushError(
        {
          code: 'SELF_INTERSECTION',
          profileCode: code,
          message: `Vnější obrys profilu ${code} se sám protíná v okolí [${selfHitOuter[0].toFixed(2)}; ${selfHitOuter[1].toFixed(2)}].`,
          point: selfHitOuter,
          loopKind: 'outer',
        },
        ['candidates', code, 'outer_mm'],
      );
      continue;
    }

    const holeLoops: ClosedLoop2D[] = [];
    const holePolys: (readonly Point2D[])[] = [];
    let arcTotal = outerCheck.recognizedArcCount;
    let segTotal = outerCheck.loop.length;
    let holeFailed = false;

    for (let hIdx = 0; hIdx < chosen.holes_mm.length; hIdx += 1) {
      const holePts = chosen.holes_mm[hIdx];
      if (!holePts) continue;

      const holeCheck = polygonPointsToSegments(holePts, false, {
        endpointToleranceMm: validOptions.endpointToleranceMm,
        openGapDetectMm: validOptions.openGapDetectMm,
        arcFitToleranceMm: validOptions.arcFitToleranceMm,
      });
      if (!holeCheck.ok || !holeCheck.loop || !holeCheck.sampledPoly) {
        pushError(
          {
            code: holeCheck.error?.code ?? 'OPEN_CONTOUR',
            profileCode: code,
            message: holeCheck.error?.message ?? 'Neplatná dutina.',
            point: holeCheck.error?.point,
            endPoint: holeCheck.error?.endPoint,
            gapMm: holeCheck.error?.gapMm,
            loopKind: 'hole',
          },
          ['candidates', code, 'holes_mm', hIdx],
        );
        holeFailed = true;
        break;
      }

      const sampledHole = holeCheck.sampledPoly;
      const holeSelfHit = hasPolygonSelfIntersection(sampledHole);
      if (holeSelfHit) {
        pushError(
          {
            code: 'SELF_INTERSECTION',
            profileCode: code,
            message: `Dutina #${hIdx} profilu ${code} se sama protíná v okolí [${holeSelfHit[0].toFixed(2)}; ${holeSelfHit[1].toFixed(2)}].`,
            point: holeSelfHit,
            loopKind: 'hole',
          },
          ['candidates', code, 'holes_mm', hIdx],
        );
        holeFailed = true;
        break;
      }

      const boundaryHit = findLoopsBoundaryIntersection(outerPoly, sampledHole);
      if (boundaryHit) {
        pushError(
          {
            code: 'HOLE_OUTSIDE_OUTER',
            profileCode: code,
            message: `Dutina #${hIdx} profilu ${code} protíná vnější obrys v bodě [${boundaryHit[0].toFixed(2)}; ${boundaryHit[1].toFixed(2)}].`,
            point: boundaryHit,
            loopKind: 'hole',
          },
          ['candidates', code, 'holes_mm', hIdx],
        );
        holeFailed = true;
        break;
      }

      const outsideVertex = sampledHole.find((pt) => !pointInsidePolygon(pt, outerPoly));
      if (outsideVertex) {
        pushError(
          {
            code: 'HOLE_OUTSIDE_OUTER',
            profileCode: code,
            message: `Dutina #${hIdx} profilu ${code} leží mimo vnější obrys v bodě [${outsideVertex[0].toFixed(2)}; ${outsideVertex[1].toFixed(2)}].`,
            point: outsideVertex,
            loopKind: 'hole',
          },
          ['candidates', code, 'holes_mm', hIdx],
        );
        holeFailed = true;
        break;
      }

      for (let prevIdx = 0; prevIdx < holePolys.length; prevIdx += 1) {
        const prevHole = holePolys[prevIdx];
        if (!prevHole) continue;
        const holeCross = findLoopsBoundaryIntersection(prevHole, sampledHole);
        const firstCurr = sampledHole[0];
        const firstPrev = prevHole[0];
        const nestedInHole =
          (firstCurr !== undefined && pointInsidePolygon(firstCurr, prevHole)) ||
          (firstPrev !== undefined && pointInsidePolygon(firstPrev, sampledHole));
        if (holeCross || nestedInHole) {
          pushError(
            {
              code: 'HOLE_OVERLAP',
              profileCode: code,
              message: `Dutina #${hIdx} profilu ${code} se překrývá s dutinou #${prevIdx}.`,
              point: holeCross ?? firstCurr,
              loopKind: 'hole',
            },
            ['candidates', code, 'holes_mm', hIdx],
          );
          holeFailed = true;
          break;
        }
      }
      if (holeFailed) break;

      holeLoops.push(holeCheck.loop);
      holePolys.push(sampledHole);
      arcTotal += holeCheck.recognizedArcCount;
      segTotal += holeCheck.loop.length;
    }

    if (holeFailed) continue;

    // Ověření výsledné struktury a orientace proti CrossSection schématu
    const candidateSection: CrossSection = {
      source: chosen.source,
      outerLoop: outerCheck.loop,
      holes: holeLoops,
    };
    const validatedSection = crossSectionSchema.safeParse(candidateSection);
    if (!validatedSection.success) {
      const zodIssues = formatZodIssues(validatedSection.error);
      pushError(
        {
          code: 'INVALID_SCHEMA',
          profileCode: code,
          message: zodIssues[0]?.message ?? 'Výsledný průřez nevyhovuje schématu CrossSection.',
          loopKind: 'schema',
        },
        ['candidates', code, 'crossSection'],
      );
      continue;
    }

    const outerArea = computeLoopSignedAreaMm2(validatedSection.data.outerLoop);
    if (!Number.isFinite(outerArea) || outerArea <= 0) {
      pushError(
        {
          code: 'DEGENERATE_LOOP',
          profileCode: code,
          message: `Vnější obrys profilu ${code} nemá kladnou CCW plochu.`,
          loopKind: 'outer',
        },
        ['candidates', code, 'outer_mm'],
      );
      continue;
    }
    const invalidHoleCw = validatedSection.data.holes.findIndex(
      (h) => computeLoopSignedAreaMm2(h) >= 0,
    );
    if (invalidHoleCw >= 0) {
      pushError(
        {
          code: 'DEGENERATE_LOOP',
          profileCode: code,
          message: `Dutina #${invalidHoleCw} profilu ${code} nemá správnou CW orientaci.`,
          loopKind: 'hole',
        },
        ['candidates', code, 'holes_mm', invalidHoleCw],
      );
      continue;
    }

    // Značka approximate se odebere JEN při status = "ok" a jednoznačném best_candidate = true.
    const canClearApproximate =
      chosen.status === 'ok' && hasUniqueBestWinner && !multipleAmbiguous;
    const approximate = !canClearApproximate;

    const mappedEntry: MappedProfileCrossSection = {
      code,
      crossSection: validatedSection.data,
      source: chosen.source,
      confidence: chosen.confidence,
      approximate,
      status: chosen.status,
      deviationPct: chosen.deviation_pct,
      sourceRef: {
        file: chosen.source_file ?? rootFile,
        page: chosen.page,
        fileHash: chosen.source_hash ?? rootHash,
      },
      recognizedArcCount: arcTotal,
      totalSegmentCount: segTotal,
    };

    mapped.push(mappedEntry);

    if (approximate) {
      const reasons: string[] = [];
      if (multipleAmbiguous) {
        reasons.push(`Více kandidátů (${candidates.length}) bez jednoznačného vítěze`);
      } else if (!hasUniqueBestWinner) {
        reasons.push('Kandidát není označen jako best_candidate');
      }
      if (chosen.status !== 'ok') {
        reasons.push(
          `Stav hmotnostní kontroly "${chosen.status}" (odchylka ${chosen.deviation_pct !== null ? `${chosen.deviation_pct.toFixed(2)} %` : 'neznámá'})`,
        );
      }

      manualReviewQueue.push({
        code,
        reason: reasons.join('; '),
        status: chosen.status,
        deviationPct: chosen.deviation_pct,
        source: chosen.source,
        confidence: chosen.confidence,
        approximate: true,
        candidateCount: candidates.length,
        pages: candidates.map((c) => c.page),
        svgPreview: buildSvgPreview(chosen.outer_mm, chosen.holes_mm),
      });
    }
  }

  if (entries.length === 0) {
    issues.push({
      code: 'E_EMPTY_CANDIDATES',
      path: '/candidates',
      message: 'Vstupní contours.json neobsahuje žádné kandidáty profilů.',
    });
  }

  return {
    ok: errors.length === 0 && mapped.length > 0,
    mapped,
    manualReviewQueue,
    errors,
    issues,
    schemaIssues: [],
  };
}

/**
 * Bezpečný převod z výstupu mapperu do kontraktu `ProfileGeometry` (src/data/profileContract.ts).
 * Ověřuje plochu kontury, hmotnost, zachování příznaku `approximate` a vrací Result typ.
 */
export function mappedCrossSectionToProfileGeometry(
  mapped: MappedProfileCrossSection,
  input: {
    readonly metadata: Omit<ProfileMetadata, 'code' | 'source' | 'approximate'>;
    readonly dimensions: Omit<ProfileDimensions, 'derivedAreaMm2'>;
    readonly material?: MaterialSpec;
  },
): LoadProfileGeometryResult {
  const areaMm2 = computeCrossSectionAreaMm2(mapped.crossSection);
  if (!Number.isFinite(areaMm2) || areaMm2 <= 0) {
    return {
      ok: false,
      errors: [
        {
          code: 'E_CONTOUR_DEGENERATE',
          path: '/dimensions/derivedAreaMm2',
          message: `Vypočtená plocha průřezu profilu ${mapped.code} (${areaMm2}) není kladné konečné číslo.`,
        },
      ],
    };
  }

  const effectiveSource = mapped.crossSection.source === 'pdf_vector' ? 'pdf_vector' : 'dxf';
  const payload = {
    schemaVersion: PROFILE_CONTRACT_VERSION,
    metadata: {
      ...input.metadata,
      code: mapped.code,
      source: effectiveSource,
      approximate: mapped.approximate,
    },
    material: input.material ?? DEFAULT_ALUMINUM_MATERIAL,
    dimensions: {
      ...input.dimensions,
      derivedAreaMm2: areaMm2,
    },
    entities: [],
    crossSection: mapped.crossSection,
  };

  return loadProfileGeometry(payload);
}
