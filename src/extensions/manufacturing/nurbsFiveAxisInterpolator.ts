/**
 * Reálný 5-osý interpolátor simultánního řízení os s přímou interpretací
 * racionálních B-spline (NURBS) křivek (De Boorův algoritmus) a aplikací
 * dynamických ofsetů pro kompenzaci odchylek nástroje.
 */

export interface NurbsControlPoint5D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Náklon nástroje / osa A (°). */
  readonly aDeg: number;
  /** Natočení hlavy / osa C (°). */
  readonly cDeg: number;
  /** Váha řídicího bodu (w > 0). */
  readonly weight: number;
}

export interface NurbsCurve5AxisSpec {
  readonly id: string;
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly NurbsControlPoint5D[];
}

export interface DynamicToolOffset {
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
  readonly aDegOffset?: number;
  readonly cDegOffset?: number;
  /** Radiální výchylka / opotřebení nástroje (mm). */
  readonly radialDeflectionMm?: number;
}

export type DynamicToolOffsetProvider = (
  u: number,
  nominal: {
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly aDeg: number;
    readonly cDeg: number;
  },
) => DynamicToolOffset;

export interface NurbsInterpolatorOptions {
  /** Cílový posuv na dráze (mm/min). */
  readonly targetFeedMmMin: number;
  /** Perioda řídicí smyčky interpolátoru (ms), např. 2 ms. */
  readonly controllerPeriodMs?: number;
  /** Maximální povolená chordální chyba od křivky (mm). */
  readonly maxChordErrorMm?: number;
  /** Maximální zrychlení na dráze pro look-ahead (mm/s²). */
  readonly maxAccelerationMmS2?: number;
  /** Callback pro dynamické ofsety odchylky nástroje v parametru u. */
  readonly offsetProvider?: DynamicToolOffsetProvider;
}

export interface InterpolatedFiveAxisPoint {
  readonly u: number;
  readonly timeS: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly nominalX: number;
  readonly nominalY: number;
  readonly nominalZ: number;
  readonly appliedOffsetMm: readonly [number, number, number];
  readonly commandedFeedMmMin: number;
  readonly estimatedChordErrorMm: number;
}

export interface NurbsInterpolationResult {
  readonly curveId: string;
  readonly points: readonly InterpolatedFiveAxisPoint[];
  readonly totalArcLengthMm: number;
  readonly totalDurationS: number;
  readonly maxChordErrorMm: number;
  readonly maxOffsetMagnitudeMm: number;
}

function validateNurbsCurve(curve: NurbsCurve5AxisSpec): void {
  const n = curve.controlPoints.length;
  const p = curve.degree;
  if (p < 1 || n <= p) {
    throw new Error(
      `Neplatná NURBS křivka "${curve.id}": stupeň ${p} vyžaduje alespoň ${p + 1} řídicích bodů.`,
    );
  }
  const expectedKnots = n + p + 1;
  if (curve.knots.length !== expectedKnots) {
    throw new Error(
      `Neplatný uzelový vektor u "${curve.id}": očekáváno ${expectedKnots} uzlů, zadáno ${curve.knots.length}.`,
    );
  }
  for (let i = 1; i < curve.knots.length; i += 1) {
    if (curve.knots[i]! < curve.knots[i - 1]!) {
      throw new Error(`Uzelový vektor u "${curve.id}" musí být neklesající.`);
    }
  }
  for (const cp of curve.controlPoints) {
    if (!Number.isFinite(cp.weight) || cp.weight <= 0) {
      throw new Error(`Váhy řídicích bodů u "${curve.id}" musí být kladné.`);
    }
  }
}

function findKnotSpan(n: number, p: number, u: number, knots: readonly number[]): number {
  const maxIdx = n - 1;
  if (u >= knots[maxIdx + 1]!) return maxIdx;
  if (u <= knots[p]!) return p;
  let low = p;
  let high = maxIdx + 1;
  let mid = Math.floor((low + high) / 2);
  while (u < knots[mid]! || u >= knots[mid + 1]!) {
    if (u < knots[mid]!) high = mid;
    else low = mid;
    mid = Math.floor((low + high) / 2);
  }
  return mid;
}

/**
 * De Boorovo vyhodnocení 5-osé racionální B-spline (NURBS) křivky v parametru u.
 */
export function evaluateNurbsFiveAxis(
  curve: NurbsCurve5AxisSpec,
  uRaw: number,
): {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly aDeg: number;
  readonly cDeg: number;
} {
  const p = curve.degree;
  const n = curve.controlPoints.length;
  const uMin = curve.knots[p]!;
  const uMax = curve.knots[n]!;
  const u = Math.max(uMin, Math.min(uMax, uRaw));
  const span = findKnotSpan(n, p, u, curve.knots);

  // Homogenní 6D souřadnice [wx, wy, wz, wa, wc, w]
  const d: number[][] = [];
  for (let j = 0; j <= p; j += 1) {
    const cp = curve.controlPoints[span - p + j]!;
    const w = cp.weight;
    d.push([cp.x * w, cp.y * w, cp.z * w, cp.aDeg * w, cp.cDeg * w, w]);
  }

  for (let r = 1; r <= p; r += 1) {
    for (let j = p; j >= r; j -= 1) {
      const kLeft = curve.knots[j + span - p]!;
      const kRight = curve.knots[j + 1 + span - r]!;
      const denom = kRight - kLeft;
      const alpha = Math.abs(denom) < 1e-12 ? 0 : (u - kLeft) / denom;
      const prev = d[j - 1]!;
      const cur = d[j]!;
      for (let c = 0; c < 6; c += 1) {
        cur[c] = (1 - alpha) * prev[c]! + alpha * cur[c]!;
      }
    }
  }

  const out = d[p]!;
  const w = Math.max(1e-12, out[5]!);
  return {
    x: out[0]! / w,
    y: out[1]! / w,
    z: out[2]! / w,
    aDeg: out[3]! / w,
    cDeg: out[4]! / w,
  };
}

function dist3(
  a: { readonly x: number; readonly y: number; readonly z: number },
  b: { readonly x: number; readonly y: number; readonly z: number },
): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/**
 * Vytvoří jednotnou clampled NURBS křivku ze seznamu 5-osých řídicích bodů.
 */
export function buildClampedNurbsCurve(
  id: string,
  controlPoints: readonly NurbsControlPoint5D[],
  requestedDegree = 3,
): NurbsCurve5AxisSpec {
  const degree = Math.max(1, Math.min(requestedDegree, controlPoints.length - 1));
  const n = controlPoints.length;
  const m = n + degree;
  const knots: number[] = [];
  const interior = n - degree - 1;
  for (let i = 0; i <= degree; i += 1) knots.push(0);
  for (let i = 1; i <= interior; i += 1) knots.push(i / (interior + 1));
  for (let i = m - degree; i <= m; i += 1) knots.push(1);
  return { id, degree, knots, controlPoints };
}

/**
 * Real-time simultánní 5-osá interpolace NURBS křivky s adaptivním řízením chordální
 * chyby, omezením rychlosti/zrychlení a aplikací dynamických ofsetů odchylek nástroje.
 */
export function interpolateNurbsFiveAxis(
  curve: NurbsCurve5AxisSpec,
  options: NurbsInterpolatorOptions,
): NurbsInterpolationResult {
  validateNurbsCurve(curve);
  const p = curve.degree;
  const n = curve.controlPoints.length;
  const uMin = curve.knots[p]!;
  const uMax = curve.knots[n]!;
  const spanU = uMax - uMin;
  if (spanU <= 1e-12) {
    throw new Error(`NURBS křivka "${curve.id}" má nulový rozsah parametrů.`);
  }

  const maxChordError = Math.max(0.001, options.maxChordErrorMm ?? 0.05);
  const targetFeedMmS = Math.max(0.5, options.targetFeedMmMin / 60);
  const maxAccelMmS2 = Math.max(50, options.maxAccelerationMmS2 ?? 1200);
  const periodS = Math.max(0.001, (options.controllerPeriodMs ?? 5) / 1000);
  const targetStepMm = Math.max(0.2, targetFeedMmS * periodS * 4);

  // Adaptivní dělení parametru u tak, aby odhad chordální odchylky <= maxChordError
  const uSamples: number[] = [uMin];
  const stack: Array<[number, number]> = [[uMin, uMax]];

  const maxSegments = 2000;
  const accepted: number[] = [];

  while (stack.length > 0 && accepted.length + stack.length < maxSegments) {
    const [a, b] = stack.pop()!;
    const mid = 0.5 * (a + b);
    const pa = evaluateNurbsFiveAxis(curve, a);
    const pb = evaluateNurbsFiveAxis(curve, b);
    const pm = evaluateNurbsFiveAxis(curve, mid);
    const segLen = dist3(pa, pb);
    const linearMid = {
      x: 0.5 * (pa.x + pb.x),
      y: 0.5 * (pa.y + pb.y),
      z: 0.5 * (pa.z + pb.z),
    };
    const chordErr = dist3(pm, linearMid);

    if ((chordErr > maxChordError || segLen > targetStepMm) && b - a > spanU / 4096) {
      stack.push([mid, b]);
      stack.push([a, mid]);
    } else {
      accepted.push(b);
    }
  }

  // Zbylé nerozdělené intervaly (pokud byl dosažen limit maxSegments)
  while (stack.length > 0) {
    const [, b] = stack.pop()!;
    accepted.push(b);
  }
  accepted.sort((a, b) => a - b);
  for (const u of accepted) {
    if (u > uSamples[uSamples.length - 1]! + 1e-12) uSamples.push(u);
  }

  const nominalPts = uSamples.map((u) => ({ u, val: evaluateNurbsFiveAxis(curve, u) }));
  const segLengths: number[] = [0];
  let totalArcLengthMm = 0;
  for (let i = 1; i < nominalPts.length; i += 1) {
    const ds = dist3(nominalPts[i - 1]!.val, nominalPts[i]!.val);
    totalArcLengthMm += ds;
    segLengths.push(ds);
  }

  // Look-ahead rychlostní profil (dopředný + zpětný průchod pro plynulý rozběh/doběh)
  const speeds = new Array<number>(nominalPts.length).fill(targetFeedMmS);
  speeds[0] = Math.min(targetFeedMmS, Math.sqrt(2 * maxAccelMmS2 * Math.max(0.1, segLengths[1] ?? 0.1)));
  speeds[nominalPts.length - 1] = Math.min(
    targetFeedMmS,
    Math.sqrt(2 * maxAccelMmS2 * Math.max(0.1, segLengths[nominalPts.length - 1] ?? 0.1)),
  );
  for (let i = 1; i < nominalPts.length; i += 1) {
    const ds = segLengths[i]!;
    const vCap = Math.sqrt(speeds[i - 1]! * speeds[i - 1]! + 2 * maxAccelMmS2 * ds);
    speeds[i] = Math.min(speeds[i]!, vCap);
  }
  for (let i = nominalPts.length - 2; i >= 0; i -= 1) {
    const ds = segLengths[i + 1]!;
    const vCap = Math.sqrt(speeds[i + 1]! * speeds[i + 1]! + 2 * maxAccelMmS2 * ds);
    speeds[i] = Math.min(speeds[i]!, vCap);
  }

  const points: InterpolatedFiveAxisPoint[] = [];
  let elapsedS = 0;
  let observedMaxChordErr = 0;
  let observedMaxOffset = 0;

  for (let i = 0; i < nominalPts.length; i += 1) {
    const { u, val } = nominalPts[i]!;
    if (i > 0) {
      const avgV = Math.max(0.5, 0.5 * (speeds[i - 1]! + speeds[i]!));
      elapsedS += segLengths[i]! / avgV;
    }

    let chordErr = 0;
    if (i > 0) {
      const prevU = nominalPts[i - 1]!.u;
      const midVal = evaluateNurbsFiveAxis(curve, 0.5 * (prevU + u));
      const prevVal = nominalPts[i - 1]!.val;
      chordErr = dist3(midVal, {
        x: 0.5 * (prevVal.x + val.x),
        y: 0.5 * (prevVal.y + val.y),
        z: 0.5 * (prevVal.z + val.z),
      });
      if (chordErr > observedMaxChordErr) observedMaxChordErr = chordErr;
    }

    const dynOffset = options.offsetProvider
      ? options.offsetProvider(u, val)
      : { xMm: 0, yMm: 0, zMm: 0 };

    // Promítnutí případné radiální výchylky nástroje podle směru osy C
    const cRad = (val.cDeg * Math.PI) / 180;
    const radDefl = dynOffset.radialDeflectionMm ?? 0;
    const ox = dynOffset.xMm + Math.cos(cRad) * radDefl;
    const oy = dynOffset.yMm + Math.sin(cRad) * radDefl;
    const oz = dynOffset.zMm;
    const offMag = Math.hypot(ox, oy, oz);
    if (offMag > observedMaxOffset) observedMaxOffset = offMag;

    points.push({
      u: round4(u),
      timeS: round4(elapsedS),
      x: round4(val.x + ox),
      y: round4(val.y + oy),
      z: round4(val.z + oz),
      aDeg: round4(val.aDeg + (dynOffset.aDegOffset ?? 0)),
      cDeg: round4(val.cDeg + (dynOffset.cDegOffset ?? 0)),
      nominalX: round4(val.x),
      nominalY: round4(val.y),
      nominalZ: round4(val.z),
      appliedOffsetMm: [round4(ox), round4(oy), round4(oz)],
      commandedFeedMmMin: round4(speeds[i]! * 60),
      estimatedChordErrorMm: round4(chordErr),
    });
  }

  return {
    curveId: curve.id,
    points,
    totalArcLengthMm: round4(totalArcLengthMm),
    totalDurationS: round4(elapsedS),
    maxChordErrorMm: round4(observedMaxChordErr),
    maxOffsetMagnitudeMm: round4(observedMaxOffset),
  };
}
