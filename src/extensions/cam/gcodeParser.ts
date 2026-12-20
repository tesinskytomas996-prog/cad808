import type { Point3D, ToolpathMoveKind, ToolpathPlan } from './toolpath2d';

/**
 * Lehký parser a validátor G-kódu pro backplot a round-trip test (KROK 9/10).
 * Čistá funkce bez závislosti na DOM, Three.js nebo OpenCascade.js.
 */

export interface ParsedGcodeMove {
  readonly lineNumber: number;
  readonly kind: ToolpathMoveKind;
  readonly from: Point3D;
  readonly to: Point3D;
  readonly feedRate?: number;
  readonly rawLine: string;
}

export interface ParsedGcodeProgram {
  readonly units: 'mm' | 'inch' | 'unknown';
  readonly absoluteMode: boolean;
  readonly spindleRpm: number | null;
  readonly moves: readonly ParsedGcodeMove[];
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
  readonly boundsMm: {
    readonly min: Point3D;
    readonly max: Point3D;
  };
}

export interface GcodeRoundTripReport {
  readonly ok: boolean;
  readonly expectedMoveCount: number;
  readonly parsedMoveCount: number;
  readonly maxCoordinateErrorMm: number;
  readonly rapidCount: number;
  readonly linearCount: number;
  readonly unitsMatched: boolean;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

function stripComment(line: string): string {
  const withoutParens = line.replace(/\([^)]*\)/g, '');
  const semiIdx = withoutParens.indexOf(';');
  return (semiIdx >= 0 ? withoutParens.slice(0, semiIdx) : withoutParens).trim();
}

function extractAxisValue(code: string, axis: 'X' | 'Y' | 'Z' | 'F' | 'S'): number | null {
  const regex = new RegExp(`${axis}\\s*(-?\\d+(?:\\.\\d+)?)`, 'i');
  const match = regex.exec(code);
  if (!match || !match[1]) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

/**
 * Zparsuje text G-kódu na strukturované pojezdy v mm (při G20 násobí 25.4).
 */
export function parseGcodeProgram(gcode: string): ParsedGcodeProgram {
  const lines = gcode.split(/\r?\n/);
  let units: 'mm' | 'inch' | 'unknown' = 'unknown';
  let absoluteMode = true;
  let spindleRpm: number | null = null;
  let currentMotion: 'G0' | 'G1' = 'G0';
  let cur: [number, number, number] = [0, 0, 0];
  let hasPosition = false;
  let currentFeed: number | undefined;

  const moves: ParsedGcodeMove[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  const recordBounds = (p: Point3D) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    const cleaned = stripComment(rawLine).replace(/^N\d+\s+/i, '').trim();
    if (!cleaned || cleaned === '%' || /^O\d+$/i.test(cleaned)) {
      continue;
    }

    if (/\bG20\b/i.test(cleaned)) units = 'inch';
    if (/\bG21\b/i.test(cleaned)) units = 'mm';
    if (/\bG90\b/i.test(cleaned)) absoluteMode = true;
    if (/\bG91\b/i.test(cleaned)) absoluteMode = false;

    const sVal = extractAxisValue(cleaned, 'S');
    if (sVal !== null) spindleRpm = sVal;

    const fVal = extractAxisValue(cleaned, 'F');
    if (fVal !== null) currentFeed = fVal;

    if (/\bG0(?:0)?\b/i.test(cleaned)) currentMotion = 'G0';
    if (/\bG0?1\b/i.test(cleaned)) currentMotion = 'G1';

    const scaleToMm = units === 'inch' ? 25.4 : 1;
    const xRaw = extractAxisValue(cleaned, 'X');
    const yRaw = extractAxisValue(cleaned, 'Y');
    const zRaw = extractAxisValue(cleaned, 'Z');

    if (xRaw === null && yRaw === null && zRaw === null) {
      continue;
    }

    if (units === 'unknown') {
      warnings.push(`Řádek ${i + 1}: chybí explicitní definice jednotek (G20/G21) před pohybem.`);
    }

    const next: [number, number, number] = [
      xRaw !== null ? (absoluteMode ? xRaw * scaleToMm : cur[0] + xRaw * scaleToMm) : cur[0],
      yRaw !== null ? (absoluteMode ? yRaw * scaleToMm : cur[1] + yRaw * scaleToMm) : cur[1],
      zRaw !== null ? (absoluteMode ? zRaw * scaleToMm : cur[2] + zRaw * scaleToMm) : cur[2],
    ];

    if (!Number.isFinite(next[0]) || !Number.isFinite(next[1]) || !Number.isFinite(next[2])) {
      errors.push(`Řádek ${i + 1}: nekonečná nebo neplatná souřadnice.`);
      continue;
    }

    const from: Point3D = hasPosition ? [...cur] : [...next];
    const to: Point3D = [...next];
    let kind: ToolpathMoveKind = 'cut';
    if (currentMotion === 'G0') {
      kind = to[2] > from[2] + 1e-4 ? 'retract' : 'rapid';
    } else if (to[2] < from[2] - 1e-4 && Math.hypot(to[0] - from[0], to[1] - from[1]) < 1e-4) {
      kind = 'plunge';
    }

    moves.push({
      lineNumber: i + 1,
      kind,
      from,
      to,
      feedRate: currentMotion === 'G1' ? currentFeed : undefined,
      rawLine,
    });
    recordBounds(from);
    recordBounds(to);
    cur = next;
    hasPosition = true;
  }

  return {
    units,
    absoluteMode,
    spindleRpm,
    moves,
    warnings,
    errors,
    boundsMm: Number.isFinite(minX)
      ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      : { min: [0, 0, 0], max: [0, 0, 0] },
  };
}

/**
 * Porovná naparsovaný G-kód vůči původnímu plánu drah (round-trip kontrola bez umělého ladění).
 */
export function verifyGcodeRoundTrip(
  plan: ToolpathPlan,
  gcode: string,
  expectedUnits: 'mm' | 'inch',
): GcodeRoundTripReport {
  const parsed = parseGcodeProgram(gcode);
  const errors = [...parsed.errors];
  const warnings = [...parsed.warnings];

  const unitsMatched = parsed.units === expectedUnits;
  if (!unitsMatched) {
    errors.push(`Očekávány jednotky ${expectedUnits}, v G-kódu nalezeno ${parsed.units}.`);
  }

  const count = Math.min(plan.moves.length, parsed.moves.length);
  let maxCoordinateErrorMm = 0;

  for (let i = 0; i < count; i += 1) {
    const exp = plan.moves[i]!.to;
    const act = parsed.moves[i]!.to;
    const err = Math.hypot(exp[0] - act[0], exp[1] - act[1], exp[2] - act[2]);
    if (err > maxCoordinateErrorMm) {
      maxCoordinateErrorMm = err;
    }
  }

  if (plan.moves.length !== parsed.moves.length) {
    errors.push(
      `Počet pojezdů nesouhlasí: plán=${plan.moves.length}, G-kód=${parsed.moves.length}.`,
    );
  }

  const rapidCount = parsed.moves.filter((m) => m.kind === 'rapid' || m.kind === 'retract').length;
  const linearCount = parsed.moves.filter((m) => m.kind === 'cut' || m.kind === 'plunge').length;

  return {
    ok: errors.length === 0 && unitsMatched && plan.moves.length === parsed.moves.length,
    expectedMoveCount: plan.moves.length,
    parsedMoveCount: parsed.moves.length,
    maxCoordinateErrorMm,
    rapidCount,
    linearCount,
    unitsMatched,
    warnings,
    errors,
  };
}
