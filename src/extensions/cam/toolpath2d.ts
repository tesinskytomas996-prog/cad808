import type { ClosedLoop2D, Point2D } from '../../data/cortizo/schema';

/**
 * 2D generátor drah nástroje (kontura, kapsa, vrtání) — Krok 12 (src/extensions/cam).
 *
 * BEZPEČNOSTNÍ ZÁSADA:
 * - Veškeré řezné parametry (průměr nástroje, otáčky, posuvy, bezpečná výška, hloubka, krok)
 *   MUSÍ zadat uživatel. Žádné předvolby nejsou vydávány za ověřené.
 * - Každý výstupní plán nese varování, že uživatel musí program zkontrolovat a ověřit na stroji.
 */

export const CAM_SAFETY_WARNING =
  'UŽIVATELSKÉ NEOVĚŘENÉ PARAMETRY: Před spuštěním na stroji vždy ručně zkontrolujte dráhy, bezpečné výšky, posuvy, otáčky i upnutí obrobku a proveďte zkušební běh nasucho.';

export type Point3D = readonly [number, number, number];
export type ToolpathMoveKind = 'rapid' | 'plunge' | 'cut' | 'retract';

export interface ToolpathMove {
  readonly kind: ToolpathMoveKind;
  readonly from: Point3D;
  readonly to: Point3D;
  readonly feedRateMmMin?: number;
  readonly comment?: string;
}

/**
 * Všechny řezné parametry zadává výhradně uživatel (žádné skryté "ověřené" předvolby).
 */
export interface UserCuttingParams {
  /** Průměr nástroje [mm] (> 0). */
  readonly toolDiameterMm: number;
  /** Otáčky vřetena [ot/min] (> 0). */
  readonly spindleRpm: number;
  /** Pracovní posuv [mm/min] (> 0). */
  readonly cutFeedMmMin: number;
  /** Přísuv do materiálu v ose Z [mm/min] (> 0). */
  readonly plungeFeedMmMin: number;
  /** Bezpečná přejezdová výška Z [mm] (musí být > topZMm). */
  readonly safeZMm: number;
  /** Výška horní plochy obrobku Z [mm]. */
  readonly topZMm: number;
  /** Celková hloubka obrábění pod topZMm [mm] (> 0). */
  readonly targetDepthMm: number;
  /** Maximální hloubka jednoho záběru v ose Z [mm] (> 0). */
  readonly stepDownMm: number;
  /** Rychloposuv stroje pro odhad času [mm/min] (volitelné). */
  readonly rapidFeedEstimateMmMin?: number;
}

export interface ToolpathStats {
  readonly rapidLengthMm: number;
  readonly plungeLengthMm: number;
  readonly cutLengthMm: number;
  readonly retractLengthMm: number;
  readonly totalLengthMm: number;
  readonly estimatedDurationSec: number;
  readonly moveCount: number;
  readonly bounds: {
    readonly min: Point3D;
    readonly max: Point3D;
  };
}

export interface ToolpathPlan {
  readonly operationName: string;
  readonly operationKind: 'contour' | 'pocket' | 'drill';
  readonly params: UserCuttingParams;
  readonly moves: readonly ToolpathMove[];
  readonly stats: ToolpathStats;
  readonly warnings: readonly string[];
  readonly parametersVerified: false;
}

export type CamPoint2D = readonly [number, number];

export interface ContourToolpathSpec {
  readonly name?: string;
  readonly contour: ClosedLoop2D | readonly CamPoint2D[];
  /** Strana kompenzace průměru nástroje vůči kontuře. */
  readonly compensation: 'outside' | 'inside' | 'center';
  readonly params: UserCuttingParams;
}

export interface PocketToolpathSpec {
  readonly name?: string;
  readonly boundary: ClosedLoop2D | readonly CamPoint2D[];
  /** Boční krok jako zlomek průměru nástroje (0 < stepOverRatio < 1), zadává uživatel. */
  readonly stepOverRatio: number;
  readonly params: UserCuttingParams;
}

export interface DrillToolpathSpec {
  readonly name?: string;
  readonly holes: readonly CamPoint2D[];
  /** Volitelný hloubkový krok pro dělené vrtání (peck drilling) [mm]. */
  readonly peckDepthMm?: number;
  readonly params: UserCuttingParams;
}

// ============================================================================
// Validace uživatelských parametrů
// ============================================================================

export function validateUserCuttingParams(params: UserCuttingParams): void {
  const positiveFields: readonly [string, number][] = [
    ['toolDiameterMm (průměr nástroje)', params.toolDiameterMm],
    ['spindleRpm (otáčky vřetena)', params.spindleRpm],
    ['cutFeedMmMin (pracovní posuv)', params.cutFeedMmMin],
    ['plungeFeedMmMin (přísuv Z)', params.plungeFeedMmMin],
    ['targetDepthMm (hloubka)', params.targetDepthMm],
    ['stepDownMm (krok Z)', params.stepDownMm],
  ];
  for (const [label, value] of positiveFields) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`Neplatný uživatelský parametr ${label}: musí být kladné konečné číslo.`);
    }
  }
  if (!Number.isFinite(params.safeZMm) || !Number.isFinite(params.topZMm)) {
    throw new Error('safeZMm a topZMm musí být konečná čísla.');
  }
  if (params.safeZMm <= params.topZMm) {
    throw new Error(
      `Bezpečná výška safeZMm (${params.safeZMm} mm) musí být striktně nad povrchem obrobku topZMm (${params.topZMm} mm).`,
    );
  }
  if (
    params.rapidFeedEstimateMmMin !== undefined &&
    (!Number.isFinite(params.rapidFeedEstimateMmMin) || params.rapidFeedEstimateMmMin <= 0)
  ) {
    throw new Error('rapidFeedEstimateMmMin musí být kladné konečné číslo.');
  }
}

// ============================================================================
// Geometrické pomocné funkce (2D polygon, offset, smyčky)
// ============================================================================

function isClosedLoop2D(input: ClosedLoop2D | readonly CamPoint2D[]): input is ClosedLoop2D {
  const first = input[0];
  return first !== undefined && !Array.isArray(first) && typeof first === 'object' && 'kind' in first;
}

function sampleClosedLoopToPolygon(
  loop: ClosedLoop2D,
  maxArcStepRad = (10 * Math.PI) / 180,
): Point2D[] {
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
    const a2 = ax * ax + ay * ay;
    const b2 = bx * bx + by * by;
    const c2 = cx * cx + cy * cy;
    const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    const r = Math.hypot(ax - ux, ay - uy);

    const norm = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const aStart = Math.atan2(ay - uy, ax - ux);
    const ccwMid = norm(Math.atan2(by - uy, bx - ux) - aStart);
    const ccwEnd = norm(Math.atan2(cy - uy, cx - ux) - aStart);
    const sweep = ccwMid > 0 && ccwMid < ccwEnd ? ccwEnd : -(Math.PI * 2 - ccwEnd);

    const steps = Math.max(8, Math.ceil(Math.abs(sweep) / maxArcStepRad));
    for (let i = 0; i < steps; i += 1) {
      const ang = aStart + (sweep * i) / steps;
      pts.push([ux + r * Math.cos(ang), uy + r * Math.sin(ang)]);
    }
  }
  return dedupeClosingPoints(pts);
}

function dedupeClosingPoints(raw: readonly CamPoint2D[], tol = 1e-7): Point2D[] {
  const out: Point2D[] = [];
  for (const pt of raw) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > tol) {
      out.push([pt[0], pt[1]]);
    }
  }
  while (
    out.length >= 2 &&
    Math.hypot(
      out[out.length - 1]![0] - out[0]![0],
      out[out.length - 1]![1] - out[0]![1],
    ) <= tol
  ) {
    out.pop();
  }
  return out;
}

export function normalizeToPolygon(contour: ClosedLoop2D | readonly CamPoint2D[]): Point2D[] {
  const pts = isClosedLoop2D(contour)
    ? sampleClosedLoopToPolygon(contour)
    : dedupeClosingPoints(contour);
  if (pts.length < 3) {
    throw new Error('Uzavřená 2D kontura musí mít alespoň 3 různé vrcholy.');
  }
  return ensureCcw(pts);
}

export function polygonSignedArea(poly: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function ensureCcw(poly: readonly Point2D[]): Point2D[] {
  return polygonSignedArea(poly) >= 0 ? [...poly] : [...poly].reverse();
}

function polygonBounds2D(poly: readonly Point2D[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Miter-offset uzavřeného CCW polygonu o vzdálenost `offsetMm`.
 * - `offsetMm > 0`: směrem VEN (kompenzace vnější kontury).
 * - `offsetMm < 0`: směrem DOVNITŘ (kompenzace vnitřní kontury / kapsy).
 * Pokud se při záporném offsetu polygon zhroutí (překříží), vrátí `null`.
 */
export function offsetClosedPolygonCcw(polyCcw: readonly Point2D[], offsetMm: number): Point2D[] | null {
  if (Math.abs(offsetMm) < 1e-9) {
    return [...polyCcw];
  }
  const n = polyCcw.length;
  if (n < 3) return null;

  // Vypočítáme vnější jednotkové normály každé hrany (pro CCW: napravo od směru hrany = (dy, -dx)/len)
  const normals: Point2D[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = polyCcw[i]!;
    const b = polyCcw[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return null;
    normals.push([dy / len, -dx / len]);
  }

  const out: Point2D[] = [];
  const miterLimit = 4;

  for (let i = 0; i < n; i += 1) {
    const prevIdx = (i - 1 + n) % n;
    const p = polyCcw[i]!;
    const nPrev = normals[prevIdx]!;
    const nCurr = normals[i]!;

    const bx = nPrev[0] + nCurr[0];
    const by = nPrev[1] + nCurr[1];
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-6) {
      out.push([p[0] + nCurr[0] * offsetMm, p[1] + nCurr[1] * offsetMm]);
      continue;
    }
    const ux = bx / bLen;
    const uy = by / bLen;
    const dot = ux * nCurr[0] + uy * nCurr[1];
    const miterScale = Math.abs(dot) > 1e-4 ? 1 / dot : miterLimit;
    const clampedScale = Math.max(-miterLimit, Math.min(miterLimit, miterScale));

    out.push([p[0] + ux * offsetMm * clampedScale, p[1] + uy * offsetMm * clampedScale]);
  }

  const origArea = polygonSignedArea(polyCcw);
  const newArea = polygonSignedArea(out);
  if (newArea <= 1e-6) return null;

  // Pokud při vnitřním offsetu některá hrana obrátila směr (zhroucený tvar), vrátíme null
  if (offsetMm < 0) {
    if (newArea >= origArea) return null;
    for (let i = 0; i < n; i += 1) {
      const a0 = polyCcw[i]!;
      const b0 = polyCcw[(i + 1) % n]!;
      const a1 = out[i]!;
      const b1 = out[(i + 1) % n]!;
      const dot = (b0[0] - a0[0]) * (b1[0] - a1[0]) + (b0[1] - a0[1]) * (b1[1] - a1[1]);
      if (dot <= 0) return null;
    }
    // Dodatečná kontrola rozměrů obálky
    const bOrig = polygonBounds2D(polyCcw);
    const bNew = polygonBounds2D(out);
    if (bNew.minX <= bOrig.minX || bNew.maxX >= bOrig.maxX || bNew.minY <= bOrig.minY || bNew.maxY >= bOrig.maxY) {
      return null;
    }
  }

  return out;
}

function buildZPasses(params: UserCuttingParams): number[] {
  const passes: number[] = [];
  const finalZ = params.topZMm - params.targetDepthMm;
  let z = params.topZMm;
  while (z - finalZ > 1e-6) {
    z = Math.max(finalZ, z - params.stepDownMm);
    passes.push(z);
  }
  return passes;
}

function computeStats(moves: readonly ToolpathMove[], params: UserCuttingParams): ToolpathStats {
  let rapidLengthMm = 0;
  let plungeLengthMm = 0;
  let cutLengthMm = 0;
  let retractLengthMm = 0;
  let durationMin = 0;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const rapidRate = params.rapidFeedEstimateMmMin ?? params.cutFeedMmMin * 3;

  const includePt = (p: Point3D) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };

  for (const m of moves) {
    includePt(m.from);
    includePt(m.to);
    const len = Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1], m.to[2] - m.from[2]);
    switch (m.kind) {
      case 'rapid':
        rapidLengthMm += len;
        durationMin += len / rapidRate;
        break;
      case 'plunge':
        plungeLengthMm += len;
        durationMin += len / (m.feedRateMmMin ?? params.plungeFeedMmMin);
        break;
      case 'cut':
        cutLengthMm += len;
        durationMin += len / (m.feedRateMmMin ?? params.cutFeedMmMin);
        break;
      case 'retract':
        retractLengthMm += len;
        durationMin += len / rapidRate;
        break;
    }
  }

  if (moves.length === 0) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  return {
    rapidLengthMm,
    plungeLengthMm,
    cutLengthMm,
    retractLengthMm,
    totalLengthMm: rapidLengthMm + plungeLengthMm + cutLengthMm + retractLengthMm,
    estimatedDurationSec: durationMin * 60,
    moveCount: moves.length,
    bounds: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    },
  };
}

// ============================================================================
// Generátory 2D operací
// ============================================================================

/**
 * Vygeneruje 2D konturovou dráhu nástroje s kompenzací poloměru nástroje,
 * bezpečnou výškou Z, více průchody v ose Z a odděleným přísuvem / pracovním posuvem.
 */
export function generateContourToolpath(spec: ContourToolpathSpec): ToolpathPlan {
  validateUserCuttingParams(spec.params);
  const poly = normalizeToPolygon(spec.contour);
  const radius = spec.params.toolDiameterMm / 2;
  const signedOffset =
    spec.compensation === 'outside' ? radius : spec.compensation === 'inside' ? -radius : 0;

  const offsetPoly = offsetClosedPolygonCcw(poly, signedOffset);
  if (!offsetPoly) {
    throw new Error(
      `Vnitřní kompenzace pro nástroj Ø${spec.params.toolDiameterMm} mm se do kontury nevejde (obrys by se zhroutil).`,
    );
  }

  const moves: ToolpathMove[] = [];
  const start = offsetPoly[0]!;
  let cur: Point3D = [start[0], start[1], spec.params.safeZMm];

  // Úvodní rychloposuv nad startovní bod na bezpečné výšce
  moves.push({
    kind: 'rapid',
    from: cur,
    to: [start[0], start[1], spec.params.safeZMm],
    comment: 'Nájezd nad start kontury',
  });
  cur = [start[0], start[1], spec.params.safeZMm];

  const zPasses = buildZPasses(spec.params);
  for (let passIdx = 0; passIdx < zPasses.length; passIdx += 1) {
    const z = zPasses[passIdx]!;
    const plungeTarget: Point3D = [start[0], start[1], z];
    moves.push({
      kind: 'plunge',
      from: cur,
      to: plungeTarget,
      feedRateMmMin: spec.params.plungeFeedMmMin,
      comment: `Přísuv Z=${z.toFixed(3)} (průchod ${passIdx + 1}/${zPasses.length})`,
    });
    cur = plungeTarget;

    for (let i = 1; i <= offsetPoly.length; i += 1) {
      const pt = offsetPoly[i % offsetPoly.length]!;
      const next: Point3D = [pt[0], pt[1], z];
      moves.push({
        kind: 'cut',
        from: cur,
        to: next,
        feedRateMmMin: spec.params.cutFeedMmMin,
      });
      cur = next;
    }
  }

  // Vyjetí do bezpečné výšky
  const retractTarget: Point3D = [cur[0], cur[1], spec.params.safeZMm];
  moves.push({
    kind: 'retract',
    from: cur,
    to: retractTarget,
    comment: 'Odjezd na bezpečnou výšku',
  });

  return {
    operationName: spec.name ?? `Kontura (${spec.compensation})`,
    operationKind: 'contour',
    params: spec.params,
    moves,
    stats: computeStats(moves, spec.params),
    warnings: [CAM_SAFETY_WARNING],
    parametersVerified: false,
  };
}

/**
 * Vygeneruje 2D kapsování (offsetové soustředné smyčky uvnitř hranice).
 * Střed nástroje nikdy nepřekročí vzdálenost `toolDiameterMm / 2` od hranice kapsy.
 */
export function generatePocketToolpath(spec: PocketToolpathSpec): ToolpathPlan {
  validateUserCuttingParams(spec.params);
  if (
    !Number.isFinite(spec.stepOverRatio) ||
    spec.stepOverRatio <= 0 ||
    spec.stepOverRatio >= 1
  ) {
    throw new Error('stepOverRatio musí být v otevřeném intervalu (0, 1).');
  }

  const boundary = normalizeToPolygon(spec.boundary);
  const radius = spec.params.toolDiameterMm / 2;
  const stepOver = spec.params.toolDiameterMm * spec.stepOverRatio;

  const rings: Point2D[][] = [];
  let offset = radius;
  let guard = 0;
  while (guard < 500) {
    guard += 1;
    const ring = offsetClosedPolygonCcw(boundary, -offset);
    if (!ring) break;
    rings.push(ring);
    offset += stepOver;
  }

  if (rings.length === 0) {
    throw new Error(
      `Nástroj Ø${spec.params.toolDiameterMm} mm je příliš velký pro zadanou kapsu.`,
    );
  }

  // Obrábíme od vnitřku směrem ven (standardní postup pro rovnoměrné zatížení)
  rings.reverse();

  const moves: ToolpathMove[] = [];
  const zPasses = buildZPasses(spec.params);
  const firstPt = rings[0]![0]!;
  let cur: Point3D = [firstPt[0], firstPt[1], spec.params.safeZMm];

  for (let passIdx = 0; passIdx < zPasses.length; passIdx += 1) {
    const z = zPasses[passIdx]!;
    for (let rIdx = 0; rIdx < rings.length; rIdx += 1) {
      const ring = rings[rIdx]!;
      const start = ring[0]!;

      if (rIdx === 0) {
        moves.push({
          kind: 'rapid',
          from: cur,
          to: [start[0], start[1], spec.params.safeZMm],
          comment: `Nájezd do středu kapsy (průchod ${passIdx + 1}/${zPasses.length})`,
        });
        cur = [start[0], start[1], spec.params.safeZMm];
        moves.push({
          kind: 'plunge',
          from: cur,
          to: [start[0], start[1], z],
          feedRateMmMin: spec.params.plungeFeedMmMin,
        });
        cur = [start[0], start[1], z];
      } else {
        // Krok mezi soustřednými prstenci uvnitř už vyfrézované oblasti v řezné výšce
        moves.push({
          kind: 'cut',
          from: cur,
          to: [start[0], start[1], z],
          feedRateMmMin: spec.params.cutFeedMmMin,
        });
        cur = [start[0], start[1], z];
      }

      for (let i = 1; i <= ring.length; i += 1) {
        const pt = ring[i % ring.length]!;
        moves.push({
          kind: 'cut',
          from: cur,
          to: [pt[0], pt[1], z],
          feedRateMmMin: spec.params.cutFeedMmMin,
        });
        cur = [pt[0], pt[1], z];
      }
    }

    moves.push({
      kind: 'retract',
      from: cur,
      to: [cur[0], cur[1], spec.params.safeZMm],
      comment: 'Odjezd na bezpečnou výšku po vrstvě',
    });
    cur = [cur[0], cur[1], spec.params.safeZMm];
  }

  return {
    operationName: spec.name ?? 'Kapsa 2D',
    operationKind: 'pocket',
    params: spec.params,
    moves,
    stats: computeStats(moves, spec.params),
    warnings: [CAM_SAFETY_WARNING],
    parametersVerified: false,
  };
}

/**
 * Vygeneruje vrtací dráhu nástroje s volitelným děleným vrtáním (peck drilling).
 */
export function generateDrillToolpath(spec: DrillToolpathSpec): ToolpathPlan {
  validateUserCuttingParams(spec.params);
  if (spec.holes.length === 0) {
    throw new Error('Vrtací operace vyžaduje alespoň jednu souřadnici otvoru.');
  }
  if (spec.peckDepthMm !== undefined && (!Number.isFinite(spec.peckDepthMm) || spec.peckDepthMm <= 0)) {
    throw new Error('peckDepthMm musí být kladné konečné číslo.');
  }

  const moves: ToolpathMove[] = [];
  const finalZ = spec.params.topZMm - spec.params.targetDepthMm;
  const peck = spec.peckDepthMm ?? spec.params.targetDepthMm;
  let cur: Point3D = [spec.holes[0]![0], spec.holes[0]![1], spec.params.safeZMm];

  for (let hIdx = 0; hIdx < spec.holes.length; hIdx += 1) {
    const [hx, hy] = spec.holes[hIdx]!;
    moves.push({
      kind: 'rapid',
      from: cur,
      to: [hx, hy, spec.params.safeZMm],
      comment: `Otvor ${hIdx + 1}/${spec.holes.length}`,
    });
    cur = [hx, hy, spec.params.safeZMm];

    let depth = 0;
    while (depth < spec.params.targetDepthMm - 1e-6) {
      depth = Math.min(spec.params.targetDepthMm, depth + peck);
      const z = Math.max(finalZ, spec.params.topZMm - depth);
      moves.push({
        kind: 'plunge',
        from: cur,
        to: [hx, hy, z],
        feedRateMmMin: spec.params.plungeFeedMmMin,
      });
      cur = [hx, hy, z];
      moves.push({
        kind: 'retract',
        from: cur,
        to: [hx, hy, spec.params.safeZMm],
      });
      cur = [hx, hy, spec.params.safeZMm];
    }
  }

  return {
    operationName: spec.name ?? `Vrtání (${spec.holes.length} otvorů)`,
    operationKind: 'drill',
    params: spec.params,
    moves,
    stats: computeStats(moves, spec.params),
    warnings: [CAM_SAFETY_WARNING],
    parametersVerified: false,
  };
}
