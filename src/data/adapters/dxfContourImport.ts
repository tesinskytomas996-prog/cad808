import {
  ALUMINUM_DENSITY_G_PER_CM3,
  crossSectionSchema,
  type ClosedLoop2D,
  type ContourSegment2D,
  type CrossSection,
  type Point2D,
  type ProfileRecord,
} from '../cortizo/schema';

/**
 * Adaptér pro import uzavřených 2D DXF kontur do `crossSection.source = "contour"` (Krok 10).
 * Vrstva src/data nezná OpenCascade.js ani Three.js — veškerá geometrie a validace jsou čistý TypeScript.
 *
 * Podporované DXF entity v sekci ENTITIES:
 * - LINE (úsečky)
 * - ARC (kruhové oblouky -> přesný 3-bodový oblouk)
 * - CIRCLE (kružnice -> 2 půlkruhové oblouky)
 * - LWPOLYLINE (uzavřené i otevřené polyline s bulge oblouky)
 * - POLYLINE + VERTEX + SEQEND (klasické DXF polyline s bulge oblouky)
 */

export const DEFAULT_ENDPOINT_TOLERANCE_MM = 1e-3;
export const DEFAULT_MIN_LOOP_AREA_MM2 = 1e-4;
const EPS = 1e-9;

export interface DxfImportLocation {
  readonly layer: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly entityIndex?: number;
  readonly entityType?: string;
  readonly point?: Point2D;
}

export interface DxfImportError {
  readonly code:
    | 'INVALID_DXF'
    | 'UNSUPPORTED_ENTITY'
    | 'DEGENERATE_ENTITY'
    | 'OPEN_CONTOUR'
    | 'BRANCHING_CONTOUR'
    | 'SELF_INTERSECTION'
    | 'INTERSECTING_LOOPS'
    | 'NESTED_ISLAND'
    | 'MULTIPLE_OUTERS'
    | 'NO_CONTOUR'
    | 'DEGENERATE_LOOP'
    | 'SCHEMA_INVALID'
    | 'PROFILE_NOT_MATCHED';
  readonly message: string;
  readonly location: DxfImportLocation;
}

export interface DxfImportOptions {
  /** Název souboru (např. "COR-6022.dxf") pro záložní přiřazení profilu, pokud vrstva kód neobsahuje. */
  readonly fileName?: string;
  /** Známé kódy profilů z databáze pro přesné párování v názvu vrstvy nebo souboru. */
  readonly knownProfileCodes?: readonly string[];
  /** Tolerance pro spojení koncových bodů v mm (výchozí 0,001 mm). */
  readonly endpointToleranceMm?: number;
  /** Minimální absolutní plocha kontury v mm² (výchozí 0,0001 mm²). */
  readonly minLoopAreaMm2?: number;
}

export interface AreaMassComparison {
  readonly densityGPerCm3: number;
  readonly databaseWeightGPerM: number;
  readonly expectedAreaMm2: number;
  readonly contourAreaMm2: number;
  readonly derivedMassGPerM: number;
  readonly areaDiffMm2: number;
  readonly areaDiffPercent: number;
  readonly massDiffGPerM: number;
  readonly massDiffPercent: number;
}

export interface ImportedContourProfile {
  /** Přiřazený kód profilu (z názvu vrstvy nebo souboru), nebo null pokud nebyl určen. */
  readonly profileCode: string | null;
  readonly matchedBy: 'layer' | 'fileName' | 'unmatched';
  readonly sourceName: string;
  readonly layers: readonly string[];
  readonly crossSection: CrossSection;
  readonly outerAreaMm2: number;
  readonly holesAreaMm2: number;
  readonly netAreaMm2: number;
  readonly loopCount: number;
}

export interface DxfContourImportResult {
  readonly ok: boolean;
  readonly contours: readonly ImportedContourProfile[];
  readonly errors: readonly DxfImportError[];
}

export interface DxfProfileAssignmentResult {
  readonly ok: boolean;
  readonly updatedProfiles: readonly ProfileRecord[];
  readonly assignedCodes: readonly string[];
  readonly comparisons: Readonly<Record<string, AreaMassComparison>>;
  readonly errors: readonly DxfImportError[];
}

// ============================================================================
// Pomocné geometrické struktury (interní)
// ============================================================================

interface RawSegment {
  readonly segment: ContourSegment2D;
  readonly layer: string;
  readonly line: number;
  readonly entityIndex: number;
  readonly entityType: string;
}

interface RawLoop {
  readonly segments: RawSegment[];
  readonly layer: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly entityType: string;
}

interface DxfPair {
  readonly code: number;
  readonly value: string;
  readonly line: number;
}

interface ArcGeometry {
  readonly center: Point2D;
  readonly radius: number;
  readonly startAngle: number;
  readonly sweepAngle: number; // +CCW, -CW (v radiánech)
}

interface SampledEdge {
  readonly a: Point2D;
  readonly b: Point2D;
  readonly sourceIndex: number;
  readonly line: number;
  readonly isArcSub: boolean;
}

// ============================================================================
// Základní geometrie: oblouky, délky, orientace, plocha
// ============================================================================

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function samePoint(a: Point2D, b: Point2D, tol: number): boolean {
  return dist2D(a, b) <= tol;
}

function formatPoint(p: Point2D): string {
  return `(${p[0].toFixed(3)}, ${p[1].toFixed(3)})`;
}

function reverseContourSegment(seg: ContourSegment2D): ContourSegment2D {
  if (seg.kind === 'line') {
    return { kind: 'line', start: seg.end, end: seg.start };
  }
  return { kind: 'arc', start: seg.end, mid: seg.mid, end: seg.start };
}

function reverseLoop(loop: ClosedLoop2D): ClosedLoop2D {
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
 * Převod úseku polyline s DXF faktorem `bulge = tan(θ / 4)` na přesný 3-bodový oblouk.
 * Kladný bulge = oblouk proti směru hodinových ručiček (CCW), leží napravo od orientované tětivy.
 */
export function bulgeToContourSegment(
  start: Point2D,
  end: Point2D,
  bulge: number,
): ContourSegment2D {
  if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-9) {
    return { kind: 'line', start, end };
  }
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const chord = Math.hypot(dx, dy);
  if (chord < EPS) {
    return { kind: 'line', start, end };
  }
  const nx = dy / chord;
  const ny = -dx / chord;
  const sagitta = (bulge * chord) / 2;
  const mid: Point2D = [
    (start[0] + end[0]) / 2 + nx * sagitta,
    (start[1] + end[1]) / 2 + ny * sagitta,
  ];
  return { kind: 'arc', start, mid, end };
}

function normalizePositiveAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  let a = angle % twoPi;
  if (a < 0) a += twoPi;
  return a;
}

/**
 * Výpočet středu, poloměru a orientovaného úhlu oblouku z 3 bodů `(start, mid, end)`.
 * Vrátí `null`, pokud jsou body kolineární nebo splývají.
 */
function arcFromThreePoints(start: Point2D, mid: Point2D, end: Point2D): ArcGeometry | null {
  const [ax, ay] = start;
  const [bx, by] = mid;
  const [cx, cy] = end;

  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) {
    return null;
  }

  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;

  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const radius = Math.hypot(ax - ux, ay - uy);
  if (!Number.isFinite(radius) || radius < EPS) {
    return null;
  }

  const aStart = Math.atan2(ay - uy, ax - ux);
  const aMid = Math.atan2(by - uy, bx - ux);
  const aEnd = Math.atan2(cy - uy, cx - ux);

  const ccwMid = normalizePositiveAngle(aMid - aStart);
  const ccwEnd = normalizePositiveAngle(aEnd - aStart);

  // Pokud `mid` leží mezi `start` a `end` v CCW směru, je oblouk CCW (+sweep), jinak CW (-sweep).
  const isCcw = ccwMid > 0 && ccwMid < ccwEnd;
  const sweepAngle = isCcw ? ccwEnd : -(Math.PI * 2 - ccwEnd);

  return {
    center: [ux, uy],
    radius,
    startAngle: aStart,
    sweepAngle,
  };
}

/**
 * Přesná orientovaná plocha uzavřené kontury (`> 0` CCW, `< 0` CW).
 * Kombinuje Greenovu větu pro tětivy s přesnou plochou kruhových úsečí (`0.5 * r² * (Δθ - sin Δθ)`).
 */
export function computeLoopSignedAreaMm2(loop: ClosedLoop2D): number {
  let area = 0;
  for (const seg of loop) {
    const [x1, y1] = seg.start;
    const [x2, y2] = seg.end;
    area += 0.5 * (x1 * y2 - x2 * y1);

    if (seg.kind === 'arc') {
      const arc = arcFromThreePoints(seg.start, seg.mid, seg.end);
      if (arc) {
        area += 0.5 * arc.radius * arc.radius * (arc.sweepAngle - Math.sin(arc.sweepAngle));
      }
    }
  }
  return area;
}

/**
 * Přesná čistá plocha celého průřezu (vnější obrys minus všechny dutiny) v mm².
 */
export function computeCrossSectionAreaMm2(crossSection: CrossSection): number {
  const outer = Math.abs(computeLoopSignedAreaMm2(crossSection.outerLoop));
  const holes = crossSection.holes.reduce(
    (sum, h) => sum + Math.abs(computeLoopSignedAreaMm2(h)),
    0,
  );
  return Math.max(0, outer - holes);
}

/**
 * Diskretizace smyčky pro detekci průsečíků a test bod-uvnitř-polygonu.
 * Oblouky jsou vzorkovány maximálně po 3° (min. 12 dílků), aby přesně zachytily zakřivení.
 */
function sampleLoopEdges(
  segments: readonly { segment: ContourSegment2D; line: number }[],
  maxStepRad = (3 * Math.PI) / 180,
): SampledEdge[] {
  const edges: SampledEdge[] = [];

  for (let sIdx = 0; sIdx < segments.length; sIdx += 1) {
    const item = segments[sIdx];
    if (!item) continue;
    const seg = item.segment;

    if (seg.kind === 'line') {
      edges.push({
        a: seg.start,
        b: seg.end,
        sourceIndex: sIdx,
        line: item.line,
        isArcSub: false,
      });
      continue;
    }

    const arc = arcFromThreePoints(seg.start, seg.mid, seg.end);
    if (!arc) {
      // Kolineární 3-bodový oblouk fallback na 2 úsečky
      edges.push(
        { a: seg.start, b: seg.mid, sourceIndex: sIdx, line: item.line, isArcSub: true },
        { a: seg.mid, b: seg.end, sourceIndex: sIdx, line: item.line, isArcSub: true },
      );
      continue;
    }

    const steps = Math.max(12, Math.ceil(Math.abs(arc.sweepAngle) / maxStepRad));
    let prev: Point2D = seg.start;
    for (let k = 1; k <= steps; k += 1) {
      const next: Point2D =
        k === steps
          ? seg.end
          : [
              arc.center[0] + arc.radius * Math.cos(arc.startAngle + (arc.sweepAngle * k) / steps),
              arc.center[1] + arc.radius * Math.sin(arc.startAngle + (arc.sweepAngle * k) / steps),
            ];
      edges.push({
        a: prev,
        b: next,
        sourceIndex: sIdx,
        line: item.line,
        isArcSub: true,
      });
      prev = next;
    }
  }

  return edges;
}

function sampleSimpleLoopPoints(loop: ClosedLoop2D): Point2D[] {
  const sampled = sampleLoopEdges(loop.map((segment) => ({ segment, line: 0 })));
  return sampled.map((e) => e.a);
}

// ============================================================================
// Průsečíky úseček a test bod-uvnitř-polygonu
// ============================================================================

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function pointOnSegment(p: Point2D, a: Point2D, b: Point2D, tol: number): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < EPS) return dist2D(p, a) <= tol;
  const area = Math.abs(cross2D(p[0] - a[0], p[1] - a[1], dx, dy));
  if (area / len > tol) return false;
  const dot = (p[0] - a[0]) * dx + (p[1] - a[1]) * dy;
  return dot >= -tol * len && dot <= len * len + tol * len;
}

/**
 * Přesný test průsečíku dvou uzavřených úseček `[a,b]` a `[c,d]`.
 * Vrací průsečík `Point2D` nebo `null`. Při kolineárním překryvu vrací střed překryvu.
 */
function intersectSegments(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D,
  tol = 1e-7,
): { point: Point2D; collinearOverlap: boolean } | null {
  const rX = b[0] - a[0];
  const rY = b[1] - a[1];
  const sX = d[0] - c[0];
  const sY = d[1] - c[1];
  const rLen = Math.hypot(rX, rY);
  const sLen = Math.hypot(sX, sY);
  if (rLen < EPS || sLen < EPS) return null;

  const denom = cross2D(rX, rY, sX, sY);
  const qpx = c[0] - a[0];
  const qpy = c[1] - a[1];

  // Rovnoběžné / kolineární
  if (Math.abs(denom) <= 1e-9 * rLen * sLen) {
    const colDist = Math.abs(cross2D(qpx, qpy, rX, rY)) / rLen;
    if (colDist > tol) return null;

    // Projekce na osu prvního segmentu (parametr t in [0, 1])
    const r2 = rX * rX + rY * rY;
    const t0 = ((c[0] - a[0]) * rX + (c[1] - a[1]) * rY) / r2;
    const t1 = ((d[0] - a[0]) * rX + (d[1] - a[1]) * rY) / r2;
    const tMin = Math.max(0, Math.min(t0, t1));
    const tMax = Math.min(1, Math.max(t0, t1));
    if (tMax - tMin <= tol / rLen) {
      return null; // jen dotyk v bodě nebo oddělené
    }
    const tMid = (tMin + tMax) / 2;
    return {
      point: [a[0] + tMid * rX, a[1] + tMid * rY],
      collinearOverlap: true,
    };
  }

  const t = cross2D(qpx, qpy, sX, sY) / denom;
  const u = cross2D(qpx, qpy, rX, rY) / denom;
  const tEps = tol / rLen;
  const uEps = tol / sLen;

  if (t >= -tEps && t <= 1 + tEps && u >= -uEps && u <= 1 + uEps) {
    return {
      point: [a[0] + t * rX, a[1] + t * rY],
      collinearOverlap: false,
    };
  }
  return null;
}

function findSelfIntersectionInLoop(
  loop: RawLoop,
  tol: number,
): { point: Point2D; lineA: number; lineB: number; collinear: boolean } | null {
  const edges = sampleLoopEdges(loop.segments.map((s) => ({ segment: s.segment, line: s.line })));
  const n = edges.length;
  if (n < 3) return null;

  const sharedTol = Math.max(tol * 2, 1e-5);

  for (let i = 0; i < n; i += 1) {
    const e1 = edges[i];
    if (!e1) continue;
    for (let j = i + 1; j < n; j += 1) {
      const e2 = edges[j];
      if (!e2) continue;

      const isAdjacent = j === i + 1 || (i === 0 && j === n - 1);
      const hit = intersectSegments(e1.a, e1.b, e2.a, e2.b, 1e-6);
      if (!hit) continue;

      if (isAdjacent) {
        // Sousední hrany se smí potkat jen v jediném společném rohovém bodě, ne překrývat zpět.
        if (hit.collinearOverlap) {
          return {
            point: hit.point,
            lineA: e1.line,
            lineB: e2.line,
            collinear: true,
          };
        }
        continue;
      }

      // Pokud jde o těsně navazující bod dvou nesousedních sub-úseček na stejném konci? Ne — nesmí nastat.
      if (
        e1.isArcSub &&
        e2.isArcSub &&
        (samePoint(e1.b, e2.a, sharedTol) || samePoint(e2.b, e1.a, sharedTol)) &&
        Math.abs(j - i) === 1
      ) {
        continue;
      }

      return {
        point: hit.point,
        lineA: e1.line,
        lineB: e2.line,
        collinear: hit.collinearOverlap,
      };
    }
  }

  return null;
}

function findIntersectionBetweenLoops(
  loopA: RawLoop,
  loopB: RawLoop,
): { point: Point2D; lineA: number; lineB: number } | null {
  const edgesA = sampleLoopEdges(loopA.segments.map((s) => ({ segment: s.segment, line: s.line })));
  const edgesB = sampleLoopEdges(loopB.segments.map((s) => ({ segment: s.segment, line: s.line })));

  for (const ea of edgesA) {
    for (const eb of edgesB) {
      const hit = intersectSegments(ea.a, ea.b, eb.a, eb.b, 1e-6);
      if (hit) {
        return { point: hit.point, lineA: ea.line, lineB: eb.line };
      }
    }
  }
  return null;
}

/**
 * Ray-casting test, zda bod leží striktně uvnitř uzavřeného polygonu.
 */
function pointInPolygon(point: Point2D, poly: readonly Point2D[]): 'inside' | 'outside' | 'boundary' {
  const [px, py] = point;
  const n = poly.length;
  if (n < 3) return 'outside';

  for (let i = 0; i < n; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (a && b && pointOnSegment(point, a, b, 1e-6)) {
      return 'boundary';
    }
  }

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const pi = poly[i];
    const pj = poly[j];
    if (!pi || !pj) continue;
    const [xi, yi] = pi;
    const [xj, yj] = pj;
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }

  return inside ? 'inside' : 'outside';
}

function isLoopStrictlyInside(inner: ClosedLoop2D, outerPoly: readonly Point2D[]): boolean {
  const innerPoints = sampleSimpleLoopPoints(inner);
  for (const pt of innerPoints) {
    const status = pointInPolygon(pt, outerPoly);
    if (status === 'inside') return true;
    if (status === 'outside') return false;
  }
  return false;
}

// ============================================================================
// DXF tokenizer a parser entit
// ============================================================================

function tokenizeDxfPairs(dxfText: string): DxfPair[] {
  const lines = dxfText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: DxfPair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const rawCode = lines[i]?.trim() ?? '';
    const rawValue = lines[i + 1]?.trim() ?? '';
    if (rawCode === '' && rawValue === '') continue;
    const code = Number.parseInt(rawCode, 10);
    if (Number.isNaN(code)) {
      continue;
    }
    pairs.push({ code, value: rawValue, line: i + 1 });
  }
  return pairs;
}

interface ParsedDxfPrimitives {
  readonly standaloneLoops: RawLoop[];
  readonly openSegments: RawSegment[];
  readonly errors: DxfImportError[];
}

function toFiniteNumber(value: string): number | null {
  const num = Number.parseFloat(value);
  return Number.isFinite(num) ? num : null;
}

function parseEntitiesSection(dxfText: string, endpointTol: number): ParsedDxfPrimitives {
  const pairs = tokenizeDxfPairs(dxfText);
  const errors: DxfImportError[] = [];
  const standaloneLoops: RawLoop[] = [];
  const openSegments: RawSegment[] = [];

  if (pairs.length === 0) {
    errors.push({
      code: 'INVALID_DXF',
      message: 'DXF soubor je prázdný nebo neobsahuje platné páry kód/hodnota.',
      location: { layer: '', line: 1 },
    });
    return { standaloneLoops, openSegments, errors };
  }

  // Najdeme sekci ENTITIES
  let entitiesStart = -1;
  let entitiesEnd = pairs.length;
  for (let i = 0; i < pairs.length; i += 1) {
    const p = pairs[i];
    const next = pairs[i + 1];
    if (
      p?.code === 0 &&
      p.value.toUpperCase() === 'SECTION' &&
      next?.code === 2 &&
      next.value.toUpperCase() === 'ENTITIES'
    ) {
      entitiesStart = i + 2;
      break;
    }
  }

  if (entitiesStart === -1) {
    errors.push({
      code: 'INVALID_DXF',
      message: 'DXF soubor neobsahuje sekci ENTITIES.',
      location: { layer: '', line: 1 },
    });
    return { standaloneLoops, openSegments, errors };
  }

  for (let i = entitiesStart; i < pairs.length; i += 1) {
    const p = pairs[i];
    if (p?.code === 0 && p.value.toUpperCase() === 'ENDSEC') {
      entitiesEnd = i;
      break;
    }
  }

  // Rozdělíme entity po páru `0 / <TYP>`
  interface RawEntity {
    readonly type: string;
    readonly startLine: number;
    readonly pairs: DxfPair[];
  }
  const entities: RawEntity[] = [];
  let current: { type: string; startLine: number; pairs: DxfPair[] } | null = null;
  for (let i = entitiesStart; i < entitiesEnd; i += 1) {
    const p = pairs[i];
    if (!p) continue;
    if (p.code === 0) {
      if (current) entities.push(current);
      current = { type: p.value.toUpperCase(), startLine: p.line, pairs: [] };
    } else if (current) {
      current.pairs.push(p);
    }
  }
  if (current) entities.push(current);

  const getLayer = (ent: RawEntity): string => {
    const pair = ent.pairs.find((p) => p.code === 8);
    return pair?.value.trim() || '0';
  };

  const getNum = (ent: RawEntity, code: number): number | null => {
    const pair = ent.pairs.find((p) => p.code === code);
    return pair ? toFiniteNumber(pair.value) : null;
  };

  for (let idx = 0; idx < entities.length; idx += 1) {
    const ent = entities[idx];
    if (!ent) continue;
    const layer = getLayer(ent);

    if (ent.type === 'LINE') {
      const x1 = getNum(ent, 10);
      const y1 = getNum(ent, 20);
      const x2 = getNum(ent, 11);
      const y2 = getNum(ent, 21);
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        errors.push({
          code: 'INVALID_DXF',
          message: `Entita LINE na řádku ${ent.startLine} (vrstva "${layer}") nemá platné koncové souřadnice.`,
          location: { layer, line: ent.startLine, entityIndex: idx, entityType: 'LINE' },
        });
        continue;
      }
      const start: Point2D = [x1, y1];
      const end: Point2D = [x2, y2];
      if (dist2D(start, end) < EPS) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `Degenerovaná úsečka LINE nulové délky na řádku ${ent.startLine} (vrstva "${layer}") v bodě ${formatPoint(start)}.`,
          location: {
            layer,
            line: ent.startLine,
            entityIndex: idx,
            entityType: 'LINE',
            point: start,
          },
        });
        continue;
      }
      openSegments.push({
        segment: { kind: 'line', start, end },
        layer,
        line: ent.startLine,
        entityIndex: idx,
        entityType: 'LINE',
      });
      continue;
    }

    if (ent.type === 'ARC') {
      const cx = getNum(ent, 10);
      const cy = getNum(ent, 20);
      const r = getNum(ent, 40);
      const a0Deg = getNum(ent, 50);
      const a1Deg = getNum(ent, 51);
      if (cx === null || cy === null || r === null || a0Deg === null || a1Deg === null) {
        errors.push({
          code: 'INVALID_DXF',
          message: `Entita ARC na řádku ${ent.startLine} (vrstva "${layer}") postrádá střed, poloměr nebo úhly.`,
          location: { layer, line: ent.startLine, entityIndex: idx, entityType: 'ARC' },
        });
        continue;
      }
      if (r <= EPS) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `Entita ARC na řádku ${ent.startLine} (vrstva "${layer}") má neplatný poloměr ${r}.`,
          location: {
            layer,
            line: ent.startLine,
            entityIndex: idx,
            entityType: 'ARC',
            point: [cx, cy],
          },
        });
        continue;
      }
      const a0 = (a0Deg * Math.PI) / 180;
      let sweepDeg = (a1Deg - a0Deg) % 360;
      if (sweepDeg <= 0) sweepDeg += 360;
      if (sweepDeg < 1e-6) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `Entita ARC na řádku ${ent.startLine} (vrstva "${layer}") má nulový úhlový rozsah.`,
          location: {
            layer,
            line: ent.startLine,
            entityIndex: idx,
            entityType: 'ARC',
            point: [cx, cy],
          },
        });
        continue;
      }
      const sweep = (sweepDeg * Math.PI) / 180;
      const aMid = a0 + sweep / 2;
      const a1 = a0 + sweep;
      const start: Point2D = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)];
      const mid: Point2D = [cx + r * Math.cos(aMid), cy + r * Math.sin(aMid)];
      const end: Point2D = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];

      openSegments.push({
        segment: { kind: 'arc', start, mid, end },
        layer,
        line: ent.startLine,
        entityIndex: idx,
        entityType: 'ARC',
      });
      continue;
    }

    if (ent.type === 'CIRCLE') {
      const cx = getNum(ent, 10);
      const cy = getNum(ent, 20);
      const r = getNum(ent, 40);
      if (cx === null || cy === null || r === null || r <= EPS) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `Entita CIRCLE na řádku ${ent.startLine} (vrstva "${layer}") má neplatný střed nebo poloměr.`,
          location: { layer, line: ent.startLine, entityIndex: idx, entityType: 'CIRCLE' },
        });
        continue;
      }
      // Rozdělíme kružnici na 2 přesné půlkruhové CCW oblouky pro jednoznačný přenos do OCCT.
      const s1: RawSegment = {
        segment: {
          kind: 'arc',
          start: [cx + r, cy],
          mid: [cx, cy + r],
          end: [cx - r, cy],
        },
        layer,
        line: ent.startLine,
        entityIndex: idx,
        entityType: 'CIRCLE',
      };
      const s2: RawSegment = {
        segment: {
          kind: 'arc',
          start: [cx - r, cy],
          mid: [cx, cy - r],
          end: [cx + r, cy],
        },
        layer,
        line: ent.startLine,
        entityIndex: idx,
        entityType: 'CIRCLE',
      };
      standaloneLoops.push({
        segments: [s1, s2],
        layer,
        startLine: ent.startLine,
        endLine: ent.pairs[ent.pairs.length - 1]?.line ?? ent.startLine,
        entityType: 'CIRCLE',
      });
      continue;
    }

    if (ent.type === 'LWPOLYLINE') {
      const flags = getNum(ent, 70) ?? 0;
      const isFlagClosed = (Math.round(flags) & 1) === 1;
      const verts: { x: number; y: number; bulge: number; line: number }[] = [];

      let currentVert: { x?: number; y?: number; bulge: number; line: number } | null = null;
      for (const p of ent.pairs) {
        if (p.code === 10) {
          if (currentVert && currentVert.x !== undefined && currentVert.y !== undefined) {
            verts.push({
              x: currentVert.x,
              y: currentVert.y,
              bulge: currentVert.bulge,
              line: currentVert.line,
            });
          }
          const x = toFiniteNumber(p.value);
          currentVert = { x: x ?? undefined, bulge: 0, line: p.line };
        } else if (p.code === 20 && currentVert) {
          const y = toFiniteNumber(p.value);
          currentVert.y = y ?? undefined;
        } else if (p.code === 42 && currentVert) {
          currentVert.bulge = toFiniteNumber(p.value) ?? 0;
        }
      }
      if (currentVert && currentVert.x !== undefined && currentVert.y !== undefined) {
        verts.push({
          x: currentVert.x,
          y: currentVert.y,
          bulge: currentVert.bulge,
          line: currentVert.line,
        });
      }

      if (verts.length < 2) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `LWPOLYLINE na řádku ${ent.startLine} (vrstva "${layer}") má méně než 2 vrcholy.`,
          location: { layer, line: ent.startLine, entityIndex: idx, entityType: 'LWPOLYLINE' },
        });
        continue;
      }

      const rawSegs = buildPolylineSegments(verts, isFlagClosed, layer, idx, 'LWPOLYLINE', endpointTol);
      const first = verts[0];
      const last = verts[verts.length - 1];
      const closesGeometrically =
        first !== undefined &&
        last !== undefined &&
        dist2D([first.x, first.y], [last.x, last.y]) <= endpointTol;

      if (rawSegs.length === 0) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `LWPOLYLINE na řádku ${ent.startLine} (vrstva "${layer}") obsahuje pouze degenerované segmenty.`,
          location: { layer, line: ent.startLine, entityIndex: idx, entityType: 'LWPOLYLINE' },
        });
        continue;
      }

      if (isFlagClosed || closesGeometrically) {
        standaloneLoops.push({
          segments: rawSegs,
          layer,
          startLine: ent.startLine,
          endLine: ent.pairs[ent.pairs.length - 1]?.line ?? ent.startLine,
          entityType: 'LWPOLYLINE',
        });
      } else {
        openSegments.push(...rawSegs);
      }
      continue;
    }

    if (ent.type === 'POLYLINE') {
      const flags = getNum(ent, 70) ?? 0;
      const isFlagClosed = (Math.round(flags) & 1) === 1;
      const verts: { x: number; y: number; bulge: number; line: number }[] = [];
      let endLine = ent.startLine;

      let j = idx + 1;
      while (j < entities.length) {
        const sub = entities[j];
        if (!sub) break;
        if (sub.type === 'VERTEX') {
          const vx = getNum(sub, 10);
          const vy = getNum(sub, 20);
          const bulge = getNum(sub, 42) ?? 0;
          if (vx !== null && vy !== null) {
            verts.push({ x: vx, y: vy, bulge, line: sub.startLine });
          }
          endLine = sub.startLine;
          j += 1;
          continue;
        }
        if (sub.type === 'SEQEND') {
          endLine = sub.startLine;
          break;
        }
        break;
      }
      idx = j; // přeskočíme VERTEX/SEQEND

      if (verts.length < 2) {
        errors.push({
          code: 'DEGENERATE_ENTITY',
          message: `POLYLINE na řádku ${ent.startLine} (vrstva "${layer}") má méně než 2 vrcholy.`,
          location: { layer, line: ent.startLine, entityIndex: idx, entityType: 'POLYLINE' },
        });
        continue;
      }

      const rawSegs = buildPolylineSegments(verts, isFlagClosed, layer, idx, 'POLYLINE', endpointTol);
      const first = verts[0];
      const last = verts[verts.length - 1];
      const closesGeometrically =
        first !== undefined &&
        last !== undefined &&
        dist2D([first.x, first.y], [last.x, last.y]) <= endpointTol;

      if (isFlagClosed || closesGeometrically) {
        standaloneLoops.push({
          segments: rawSegs,
          layer,
          startLine: ent.startLine,
          endLine,
          entityType: 'POLYLINE',
        });
      } else {
        openSegments.push(...rawSegs);
      }
      continue;
    }

    if (ent.type === 'SPLINE' || ent.type === 'ELLIPSE') {
      errors.push({
        code: 'UNSUPPORTED_ENTITY',
        message: `Nepodporovaná křivka ${ent.type} na řádku ${ent.startLine} (vrstva "${layer}"). Převeďte ji na úsečky/oblouky/polyline.`,
        location: { layer, line: ent.startLine, entityIndex: idx, entityType: ent.type },
      });
    }
  }

  return { standaloneLoops, openSegments, errors };
}

function buildPolylineSegments(
  verts: readonly { x: number; y: number; bulge: number; line: number }[],
  isClosed: boolean,
  layer: string,
  entityIndex: number,
  entityType: string,
  endpointTol: number,
): RawSegment[] {
  const result: RawSegment[] = [];
  const count = isClosed ? verts.length : verts.length - 1;
  for (let i = 0; i < count; i += 1) {
    const v1 = verts[i];
    const v2 = verts[(i + 1) % verts.length];
    if (!v1 || !v2) continue;
    const start: Point2D = [v1.x, v1.y];
    const end: Point2D = [v2.x, v2.y];
    if (dist2D(start, end) <= Math.min(endpointTol * 0.1, 1e-6)) {
      continue;
    }
    const seg = bulgeToContourSegment(start, end, v1.bulge);
    result.push({
      segment: seg,
      layer,
      line: v1.line,
      entityIndex,
      entityType,
    });
  }
  return result;
}

// ============================================================================
// Spojování otevřených segmentů do uzavřených smyček
// ============================================================================

function stitchOpenSegmentsIntoLoops(
  segments: readonly RawSegment[],
  layer: string,
  tol: number,
): { loops: RawLoop[]; errors: DxfImportError[] } {
  const loops: RawLoop[] = [];
  const errors: DxfImportError[] = [];
  if (segments.length === 0) return { loops, errors };

  // Vybudujeme uzly (shlukování koncových bodů do tolerance)
  const nodes: { point: Point2D; incident: number[] }[] = [];
  const findOrCreateNode = (pt: Point2D, segIdx: number): number => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node && samePoint(node.point, pt, tol)) {
        node.incident.push(segIdx);
        return i;
      }
    }
    nodes.push({ point: pt, incident: [segIdx] });
    return nodes.length - 1;
  };

  const segEndpoints: { a: number; b: number }[] = segments.map((s, idx) => ({
    a: findOrCreateNode(s.segment.start, idx),
    b: findOrCreateNode(s.segment.end, idx),
  }));

  // Kontrola větvení (stupeň uzlu > 2)
  for (const node of nodes) {
    if (node.incident.length > 2) {
      const lines = node.incident
        .map((i) => segments[i]?.line)
        .filter((l): l is number => l !== undefined);
      errors.push({
        code: 'BRANCHING_CONTOUR',
        message: `Větvení kontury ve vrstvě "${layer}" v bodě ${formatPoint(node.point)} (napojeno ${node.incident.length} segmentů, řádky ${lines.join(', ')}).`,
        location: {
          layer,
          line: lines[0],
          point: node.point,
        },
      });
      return { loops, errors };
    }
  }

  const used = new Array<boolean>(segments.length).fill(false);

  for (let startIdx = 0; startIdx < segments.length; startIdx += 1) {
    if (used[startIdx]) continue;
    const first = segments[startIdx];
    const firstNodes = segEndpoints[startIdx];
    if (!first || !firstNodes) continue;

    used[startIdx] = true;
    const chain: RawSegment[] = [first];
    const startNode = firstNodes.a;
    let currentNode = firstNodes.b;

    let guard = 0;
    while (currentNode !== startNode && guard <= segments.length + 1) {
      guard += 1;
      const node = nodes[currentNode];
      if (!node) break;

      const nextSegIdx = node.incident.find((i) => !used[i]);
      if (nextSegIdx === undefined) {
        break;
      }
      const nextSeg = segments[nextSegIdx];
      const nextNodes = segEndpoints[nextSegIdx];
      if (!nextSeg || !nextNodes) break;

      used[nextSegIdx] = true;
      if (nextNodes.a === currentNode) {
        chain.push(nextSeg);
        currentNode = nextNodes.b;
      } else {
        chain.push({
          ...nextSeg,
          segment: reverseContourSegment(nextSeg.segment),
        });
        currentNode = nextNodes.a;
      }
    }

    const startPoint = nodes[startNode]?.point ?? first.segment.start;
    const endPoint = nodes[currentNode]?.point ?? chain[chain.length - 1]!.segment.end;
    const lineList = chain.map((c) => c.line);
    const minLine = Math.min(...lineList);
    const maxLine = Math.max(...lineList);

    if (currentNode !== startNode) {
      const gap = dist2D(startPoint, endPoint);
      errors.push({
        code: 'OPEN_CONTOUR',
        message: `Neuzavřená kontura ve vrstvě "${layer}" (řádky ${minLine}–${maxLine}): mezera ${gap.toFixed(4)} mm mezi body ${formatPoint(endPoint)} a ${formatPoint(startPoint)}.`,
        location: {
          layer,
          line: minLine,
          endLine: maxLine,
          point: endPoint,
        },
      });
      continue;
    }

    // Srovnáme přesně poslední koncový bod na první startovní bod (odstranění sub-toleranční odchylky).
    const lastSeg = chain[chain.length - 1]!;
    chain[chain.length - 1] = {
      ...lastSeg,
      segment:
        lastSeg.segment.kind === 'line'
          ? { kind: 'line', start: lastSeg.segment.start, end: first.segment.start }
          : {
              kind: 'arc',
              start: lastSeg.segment.start,
              mid: lastSeg.segment.mid,
              end: first.segment.start,
            },
    };

    loops.push({
      segments: chain,
      layer,
      startLine: minLine,
      endLine: maxLine,
      entityType: chain[0]?.entityType ?? 'LINE',
    });
  }

  return { loops, errors };
}

// ============================================================================
// Párování kódu profilu podle názvu vrstvy nebo souboru
// ============================================================================

function normalizeForTokenMatch(value: string): string {
  return value.trim().toUpperCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripFileExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  return base.replace(/\.dxf$/i, '').trim();
}

/**
 * Vyhledá kód profilu v názvu vrstvy nebo souboru.
 * Upřednostňuje nejdelší shodu se slovními hranicemi (např. `COR-60` nikdy nespáruje `COR-6022`).
 */
export function matchProfileCodeFromName(
  sourceName: string,
  knownCodes: readonly string[] = [],
): string | null {
  const cleaned = normalizeForTokenMatch(stripFileExtension(sourceName));
  if (!cleaned) return null;

  if (knownCodes.length > 0) {
    // 1. Přesná shoda
    const exact = knownCodes.find((code) => normalizeForTokenMatch(code) === cleaned);
    if (exact) return exact;

    // 2. Nejdelší shoda na hranici oddělovače (ne alfanumericky uvnitř delšího kódu)
    const sorted = [...knownCodes].sort((a, b) => b.length - a.length);
    for (const code of sorted) {
      const target = normalizeForTokenMatch(code);
      if (!target) continue;
      const pattern = new RegExp(`(?:^|[^A-Z0-9])${escapeRegExp(target)}(?:$|[^A-Z0-9])`);
      if (pattern.test(cleaned)) {
        return code;
      }
    }
    return null;
  }

  // Fallback bez seznamu známých kódů: zachytíme typické Cortizo kódy (např. COR-6022, 770297)
  const corMatch = cleaned.match(/(?:^|[^A-Z0-9])(COR[-\s]?\d{3,6})(?:$|[^A-Z0-9])/);
  if (corMatch?.[1]) {
    return corMatch[1].replace(/\s+/g, '-');
  }
  const numMatch = cleaned.match(/(?:^|[^A-Z0-9])(\d{5,8})(?:$|[^A-Z0-9])/);
  if (numMatch?.[1]) {
    return numMatch[1];
  }
  return null;
}

// ============================================================================
// Klasifikace vnějšího obrysu a dutin + validace jedné skupiny smyček
// ============================================================================

function validateAndClassifyGroup(
  loops: readonly RawLoop[],
  sourceLabel: string,
  profileCode: string | null,
  matchedBy: 'layer' | 'fileName' | 'unmatched',
  endpointTol: number,
  minAreaMm2: number,
): { profile: ImportedContourProfile | null; errors: DxfImportError[] } {
  const errors: DxfImportError[] = [];

  if (loops.length === 0) {
    errors.push({
      code: 'NO_CONTOUR',
      message: `Zdroj "${sourceLabel}" neobsahuje žádnou uzavřenou konturu.`,
      location: { layer: sourceLabel },
    });
    return { profile: null, errors };
  }

  const validLoops: {
    raw: RawLoop;
    loop: ClosedLoop2D;
    signedArea: number;
    absArea: number;
    poly: Point2D[];
  }[] = [];

  for (const raw of loops) {
    const loop: ClosedLoop2D = raw.segments.map((s) => s.segment);
    const first = loop[0];
    const last = loop[loop.length - 1];
    if (!first || !last) continue;

    const closureGap = dist2D(last.end, first.start);
    if (closureGap > endpointTol) {
      errors.push({
        code: 'OPEN_CONTOUR',
        message: `Kontura ve vrstvě "${raw.layer}" (řádky ${raw.startLine}–${raw.endLine}) není uzavřená — mezera ${closureGap.toFixed(4)} mm v bodě ${formatPoint(last.end)}.`,
        location: {
          layer: raw.layer,
          line: raw.startLine,
          endLine: raw.endLine,
          point: last.end,
        },
      });
      continue;
    }

    const selfHit = findSelfIntersectionInLoop(raw, endpointTol);
    if (selfHit) {
      errors.push({
        code: 'SELF_INTERSECTION',
        message: `Samoprotínající se kontura ve vrstvě "${raw.layer}" v bodě ${formatPoint(selfHit.point)} (řádky ${selfHit.lineA} a ${selfHit.lineB})${selfHit.collinear ? ' — překrývající se segmenty' : ''}.`,
        location: {
          layer: raw.layer,
          line: selfHit.lineA,
          endLine: selfHit.lineB,
          point: selfHit.point,
        },
      });
      continue;
    }

    const signedArea = computeLoopSignedAreaMm2(loop);
    const absArea = Math.abs(signedArea);
    if (absArea < minAreaMm2) {
      errors.push({
        code: 'DEGENERATE_LOOP',
        message: `Kontura ve vrstvě "${raw.layer}" (řádky ${raw.startLine}–${raw.endLine}) má zanedbatelnou plochu ${absArea.toFixed(6)} mm².`,
        location: {
          layer: raw.layer,
          line: raw.startLine,
          endLine: raw.endLine,
          point: first.start,
        },
      });
      continue;
    }

    validLoops.push({
      raw,
      loop,
      signedArea,
      absArea,
      poly: sampleSimpleLoopPoints(loop),
    });
  }

  if (errors.length > 0 || validLoops.length === 0) {
    return { profile: null, errors };
  }

  // Kontrola vzájemného protínání mezi různými smyčkami (např. dutina protínající vnější obrys)
  for (let i = 0; i < validLoops.length; i += 1) {
    for (let j = i + 1; j < validLoops.length; j += 1) {
      const a = validLoops[i]!;
      const b = validLoops[j]!;
      const hit = findIntersectionBetweenLoops(a.raw, b.raw);
      if (hit) {
        errors.push({
          code: 'INTERSECTING_LOOPS',
          message: `Dvě kontury ve zdroji "${sourceLabel}" se protínají v bodě ${formatPoint(hit.point)} (řádky ${hit.lineA} a ${hit.lineB}).`,
          location: {
            layer: a.raw.layer,
            line: hit.lineA,
            endLine: hit.lineB,
            point: hit.point,
          },
        });
      }
    }
  }
  if (errors.length > 0) {
    return { profile: null, errors };
  }

  // Vnoření (depth): sudý počet nadřazených = vnější obrys (0) nebo ostrov (2+), 1 = dutina
  const depths = validLoops.map((cand, idx) => {
    let depth = 0;
    for (let otherIdx = 0; otherIdx < validLoops.length; otherIdx += 1) {
      if (idx === otherIdx) continue;
      const other = validLoops[otherIdx]!;
      if (other.absArea <= cand.absArea) continue;
      if (isLoopStrictlyInside(cand.loop, other.poly)) {
        depth += 1;
      }
    }
    return depth;
  });

  const outerIndices: number[] = [];
  const holeIndices: number[] = [];
  for (let i = 0; i < validLoops.length; i += 1) {
    const depth = depths[i] ?? 0;
    if (depth === 0) {
      outerIndices.push(i);
    } else if (depth === 1) {
      holeIndices.push(i);
    } else {
      const island = validLoops[i]!;
      errors.push({
        code: 'NESTED_ISLAND',
        message: `Vnořený ostrov (hloubka ${depth}) uvnitř dutiny ve zdroji "${sourceLabel}" (řádky ${island.raw.startLine}–${island.raw.endLine}). Schéma podporuje 1 vnější obrys a dutiny.`,
        location: {
          layer: island.raw.layer,
          line: island.raw.startLine,
          endLine: island.raw.endLine,
          point: island.loop[0]?.start,
        },
      });
    }
  }

  if (outerIndices.length !== 1) {
    const locs = outerIndices.map((idx) => {
      const item = validLoops[idx]!;
      return `${item.raw.layer}:${item.raw.startLine}`;
    });
    const firstOuter = outerIndices[0] !== undefined ? validLoops[outerIndices[0]] : undefined;
    errors.push({
      code: outerIndices.length === 0 ? 'NO_CONTOUR' : 'MULTIPLE_OUTERS',
      message:
        outerIndices.length === 0
          ? `Ve zdroji "${sourceLabel}" nebyl nalezen žádný vnější obrys.`
          : `Ve zdroji "${sourceLabel}" je více oddělených vnějších obrysů (${outerIndices.length}: ${locs.join(', ')}). Oddělte profily do vrstev pojmenovaných podle kódu.`,
      location: {
        layer: firstOuter?.raw.layer ?? sourceLabel,
        line: firstOuter?.raw.startLine,
        point: firstOuter?.loop[0]?.start,
      },
    });
  }

  if (errors.length > 0) {
    return { profile: null, errors };
  }

  const outerItem = validLoops[outerIndices[0]!]!;
  // Normalizace orientace: vnější obrys CCW (+), dutiny CW (-)
  const outerLoop: ClosedLoop2D =
    outerItem.signedArea >= 0 ? outerItem.loop : reverseLoop(outerItem.loop);
  const holes: ClosedLoop2D[] = holeIndices.map((hIdx) => {
    const h = validLoops[hIdx]!;
    return h.signedArea <= 0 ? h.loop : reverseLoop(h.loop);
  });

  const candidate: CrossSection = {
    source: 'contour',
    outerLoop,
    holes,
  };
  const parsed = crossSectionSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    errors.push({
      code: 'SCHEMA_INVALID',
      message: `Neplatná struktura průřezu (${sourceLabel}): ${issue?.message ?? 'chyba schématu'}.`,
      location: { layer: outerItem.raw.layer, line: outerItem.raw.startLine },
    });
    return { profile: null, errors };
  }

  const outerAreaMm2 = outerItem.absArea;
  const holesAreaMm2 = holeIndices.reduce((sum, idx) => sum + validLoops[idx]!.absArea, 0);
  const netAreaMm2 = Math.max(0, outerAreaMm2 - holesAreaMm2);
  const layers = [...new Set(loops.map((l) => l.layer))];

  return {
    profile: {
      profileCode,
      matchedBy,
      sourceName: sourceLabel,
      layers,
      crossSection: parsed.data,
      outerAreaMm2,
      holesAreaMm2,
      netAreaMm2,
      loopCount: validLoops.length,
    },
    errors: [],
  };
}

// ============================================================================
// Veřejné API
// ============================================================================

/**
 * Hlavní funkce pro import uzavřených 2D kontur z textu DXF souboru.
 *
 * Pravidla přiřazení:
 * 1. Pokud název vrstvy obsahuje kód profilu (`knownProfileCodes` nebo vzor Cortizo), seskupí smyčky podle tohoto kódu.
 * 2. Jinak zkusí přiřadit celý soubor podle kódu v `options.fileName`.
 * 3. Pokud kód není určen ani z vrstvy ani ze souboru, vrátí `profileCode: null` (matchedBy: 'unmatched').
 */
export function importDxfCrossSections(
  dxfText: string,
  options: DxfImportOptions = {},
): DxfContourImportResult {
  const endpointTol = options.endpointToleranceMm ?? DEFAULT_ENDPOINT_TOLERANCE_MM;
  const minAreaMm2 = options.minLoopAreaMm2 ?? DEFAULT_MIN_LOOP_AREA_MM2;
  const knownCodes = options.knownProfileCodes ?? [];

  const parsed = parseEntitiesSection(dxfText, endpointTol);
  const errors: DxfImportError[] = [...parsed.errors];
  const allLoops: RawLoop[] = [...parsed.standaloneLoops];

  // Spojíme otevřené segmenty odděleně pro každou vrstvu
  const openByLayer = new Map<string, RawSegment[]>();
  for (const seg of parsed.openSegments) {
    const list = openByLayer.get(seg.layer) ?? [];
    list.push(seg);
    openByLayer.set(seg.layer, list);
  }
  for (const [layer, segs] of openByLayer.entries()) {
    const stitched = stitchOpenSegmentsIntoLoops(segs, layer, endpointTol);
    allLoops.push(...stitched.loops);
    errors.push(...stitched.errors);
  }

  if (allLoops.length === 0) {
    if (errors.length === 0) {
      errors.push({
        code: 'NO_CONTOUR',
        message: 'DXF soubor neobsahuje žádné uzavřené kontury.',
        location: { layer: options.fileName ?? '' },
      });
    }
    return { ok: false, contours: [], errors };
  }

  // Pokus o párování podle názvu vrstvy
  const loopsByLayer = new Map<string, RawLoop[]>();
  for (const loop of allLoops) {
    const list = loopsByLayer.get(loop.layer) ?? [];
    list.push(loop);
    loopsByLayer.set(loop.layer, list);
  }

  const matchedByLayerGroups = new Map<string, RawLoop[]>();
  const unmatchedLoops: RawLoop[] = [];
  for (const [layer, loops] of loopsByLayer.entries()) {
    const code = matchProfileCodeFromName(layer, knownCodes);
    if (code) {
      const existing = matchedByLayerGroups.get(code) ?? [];
      existing.push(...loops);
      matchedByLayerGroups.set(code, existing);
    } else {
      unmatchedLoops.push(...loops);
    }
  }

  const contours: ImportedContourProfile[] = [];

  if (matchedByLayerGroups.size > 0) {
    for (const [code, loops] of matchedByLayerGroups.entries()) {
      const res = validateAndClassifyGroup(
        loops,
        loops[0]?.layer ?? code,
        code,
        'layer',
        endpointTol,
        minAreaMm2,
      );
      errors.push(...res.errors);
      if (res.profile) contours.push(res.profile);
    }

    // Případné nespárované vrstvy zkusíme přiřadit souborem jen pokud soubor ukazuje na jiný kód
    if (unmatchedLoops.length > 0) {
      const fileCode = options.fileName ? matchProfileCodeFromName(options.fileName, knownCodes) : null;
      const res = validateAndClassifyGroup(
        unmatchedLoops,
        options.fileName ?? unmatchedLoops[0]?.layer ?? 'DXF',
        fileCode,
        fileCode ? 'fileName' : 'unmatched',
        endpointTol,
        minAreaMm2,
      );
      errors.push(...res.errors);
      if (res.profile) contours.push(res.profile);
    }
  } else {
    // Žádná vrstva neobsahovala kód profilu — přiřadíme všechny smyčky dohromady podle názvu souboru
    const fileCode = options.fileName ? matchProfileCodeFromName(options.fileName, knownCodes) : null;
    const res = validateAndClassifyGroup(
      allLoops,
      options.fileName ?? allLoops[0]?.layer ?? 'DXF',
      fileCode,
      fileCode ? 'fileName' : 'unmatched',
      endpointTol,
      minAreaMm2,
    );
    errors.push(...res.errors);
    if (res.profile) contours.push(res.profile);
  }

  return {
    ok: errors.length === 0 && contours.length > 0,
    contours,
    errors,
  };
}

/**
 * Aplikuje přesnou DXF konturu na záznam profilu a ODSTRANÍ příznak `approximate`.
 */
export function applyImportedContourToProfile(
  record: ProfileRecord,
  crossSection: CrossSection,
): ProfileRecord {
  const { approximate: _removedApprox, ...rest } = record;
  void _removedApprox;
  return {
    ...rest,
    crossSection: {
      source: 'contour',
      outerLoop: crossSection.outerLoop,
      holes: crossSection.holes,
    },
  };
}

/**
 * Vypočítá přesné srovnání plochy importované kontury s hmotností z databáze.
 * Používá hustotu hliníku `2,7 g/cm³` (`A_expected = hmotnost / 2,7`).
 * Tolerance se pouze přesně vypíše — NIKDY se nepřizpůsobuje ani neupravuje!
 */
export function compareCrossSectionAreaWithMass(
  crossSection: CrossSection,
  weightGPerM: number,
  densityGPerCm3 = ALUMINUM_DENSITY_G_PER_CM3,
): AreaMassComparison {
  const contourAreaMm2 = computeCrossSectionAreaMm2(crossSection);
  const expectedAreaMm2 = weightGPerM / densityGPerCm3;
  const derivedMassGPerM = contourAreaMm2 * densityGPerCm3;
  const areaDiffMm2 = contourAreaMm2 - expectedAreaMm2;
  const areaDiffPercent = expectedAreaMm2 > 0 ? (areaDiffMm2 / expectedAreaMm2) * 100 : 0;
  const massDiffGPerM = derivedMassGPerM - weightGPerM;
  const massDiffPercent = weightGPerM > 0 ? (massDiffGPerM / weightGPerM) * 100 : 0;

  return {
    densityGPerCm3,
    databaseWeightGPerM: weightGPerM,
    expectedAreaMm2,
    contourAreaMm2,
    derivedMassGPerM,
    areaDiffMm2,
    areaDiffPercent,
    massDiffGPerM,
    massDiffPercent,
  };
}

/**
 * Kompletní import DXF a přiřazení na seznam profilů Cortizo (podle kódu vrstvy nebo souboru).
 * U každého spárovaného profilu uloží `crossSection.source = "contour"`, odstraní `approximate`
 * a vypočítá přesnou odchylku plochy vůči hmotnosti z databáze.
 */
export function importDxfAndAssignProfiles(
  dxfText: string,
  profiles: readonly ProfileRecord[],
  options: Omit<DxfImportOptions, 'knownProfileCodes'> = {},
): DxfProfileAssignmentResult {
  const knownProfileCodes = profiles.map((p) => p.code);
  const imported = importDxfCrossSections(dxfText, { ...options, knownProfileCodes });
  const errors: DxfImportError[] = [...imported.errors];
  const byCode = new Map<string, CrossSection>();
  const comparisons: Record<string, AreaMassComparison> = {};
  const assignedCodes: string[] = [];

  for (const c of imported.contours) {
    if (!c.profileCode) {
      errors.push({
        code: 'PROFILE_NOT_MATCHED',
        message: `Konturu ze zdroje "${c.sourceName}" (vrstvy: ${c.layers.join(', ')}) nelze přiřadit žádnému profilu z databáze.`,
        location: { layer: c.layers[0] ?? c.sourceName },
      });
      continue;
    }
    const target = profiles.find((p) => p.code === c.profileCode);
    if (!target) {
      errors.push({
        code: 'PROFILE_NOT_MATCHED',
        message: `Kód profilu "${c.profileCode}" ze zdroje "${c.sourceName}" není v načtené databázi.`,
        location: { layer: c.layers[0] ?? c.sourceName },
      });
      continue;
    }
    byCode.set(target.code, c.crossSection);
    assignedCodes.push(target.code);
    comparisons[target.code] = compareCrossSectionAreaWithMass(c.crossSection, target.weightGPerM);
  }

  const updatedProfiles = profiles.map((p) => {
    const cs = byCode.get(p.code);
    return cs ? applyImportedContourToProfile(p, cs) : p;
  });

  return {
    ok: errors.length === 0 && assignedCodes.length > 0,
    updatedProfiles,
    assignedCodes,
    comparisons,
    errors,
  };
}
