import type {
  ConstraintSolveInput,
  ConstraintSolveResult,
  IConstraintSolverPlugin,
  Sketch2DSystem,
  SketchConstraint2D,
} from './contracts';

interface MutablePoint {
  id: string;
  x: number;
  y: number;
  fixed: boolean;
}

/**
 * Jednoduchý iterativní 2D řešič geometrických vazeb (Krok 11).
 * Podporované vazby:
 * - `distance`: vzdálenost mezi dvěma body (např. délka úsečky)
 * - `parallel`: rovnoběžnost dvou úseček (nulový 2D vektorový součin směrů)
 */
export function solveSketch2D(
  system: Sketch2DSystem,
  maxIterations = 120,
  tolerance = 1e-5,
): ConstraintSolveResult {
  const points = new Map<string, MutablePoint>();
  for (const pt of system.points) {
    points.set(pt.id, {
      id: pt.id,
      x: pt.x,
      y: pt.y,
      fixed: pt.fixed === true,
    });
  }

  const lines = new Map(system.lines.map((line) => [line.id, line]));
  const diagnostics: string[] = [];

  const applyDistance = (c: Extract<SketchConstraint2D, { kind: 'distance' }>): number => {
    const a = points.get(c.p1);
    const b = points.get(c.p2);
    if (!a || !b) {
      diagnostics.push(`Vazba "${c.id}": chybějící bod (${c.p1} / ${c.p2}).`);
      return 0;
    }

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    const err = dist - c.targetDistance;
    if (Math.abs(err) < 1e-9) {
      return 0;
    }

    const ux = dist > 1e-9 ? dx / dist : 1;
    const uy = dist > 1e-9 ? dy / dist : 0;

    const wA = a.fixed ? 0 : 1;
    const wB = b.fixed ? 0 : 1;
    const wSum = wA + wB;
    if (wSum === 0) {
      return Math.abs(err);
    }

    const step = err * 0.7;
    if (!a.fixed) {
      a.x += (wA / wSum) * step * ux;
      a.y += (wA / wSum) * step * uy;
    }
    if (!b.fixed) {
      b.x -= (wB / wSum) * step * ux;
      b.y -= (wB / wSum) * step * uy;
    }
    return Math.abs(err);
  };

  const applyParallel = (c: Extract<SketchConstraint2D, { kind: 'parallel' }>): number => {
    const la = lines.get(c.lineA);
    const lb = lines.get(c.lineB);
    if (!la || !lb) {
      diagnostics.push(`Vazba "${c.id}": chybějící úsečka (${c.lineA} / ${c.lineB}).`);
      return 0;
    }

    const a1 = points.get(la.p1);
    const a2 = points.get(la.p2);
    const b1 = points.get(lb.p1);
    const b2 = points.get(lb.p2);
    if (!a1 || !a2 || !b1 || !b2) {
      return 0;
    }

    const vax = a2.x - a1.x;
    const vay = a2.y - a1.y;
    const lenA = Math.hypot(vax, vay);
    const vbx = b2.x - b1.x;
    const vby = b2.y - b1.y;
    const lenB = Math.hypot(vbx, vby);

    if (lenA < 1e-9 || lenB < 1e-9) {
      return 0;
    }

    const uax = vax / lenA;
    const uay = vay / lenA;
    const ubx = vbx / lenB;
    const uby = vby / lenB;

    // Sin úhlu mezi směry (0 = rovnoběžné)
    const cross = uax * uby - uay * ubx;
    const dot = uax * ubx + uay * uby;
    const absCross = Math.abs(cross);
    if (absCross < 1e-9) {
      return 0;
    }

    const sign = dot >= 0 ? 1 : -1;
    // Zvolíme úsečku, kterou můžeme natočit při zachování její délky
    if (!b2.fixed) {
      const targetAngle = Math.atan2(uay * sign, uax * sign);
      const currentAngle = Math.atan2(uby, ubx);
      let delta = targetAngle - currentAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const nextAngle = currentAngle + delta * 0.6;
      b2.x = b1.x + Math.cos(nextAngle) * lenB;
      b2.y = b1.y + Math.sin(nextAngle) * lenB;
    } else if (!b1.fixed) {
      const targetAngle = Math.atan2(uay * sign, uax * sign);
      const currentAngle = Math.atan2(uby, ubx);
      let delta = targetAngle - currentAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const nextAngle = currentAngle + delta * 0.6;
      b1.x = b2.x - Math.cos(nextAngle) * lenB;
      b1.y = b2.y - Math.sin(nextAngle) * lenB;
    } else if (!a2.fixed) {
      const targetAngle = Math.atan2(uby * sign, ubx * sign);
      const currentAngle = Math.atan2(uay, uax);
      let delta = targetAngle - currentAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const nextAngle = currentAngle + delta * 0.6;
      a2.x = a1.x + Math.cos(nextAngle) * lenA;
      a2.y = a1.y + Math.sin(nextAngle) * lenA;
    }

    return absCross;
  };

  let residualError = Infinity;
  let iterations = 0;

  for (let iter = 1; iter <= maxIterations; iter += 1) {
    iterations = iter;
    let maxErr = 0;
    for (const c of system.constraints) {
      const e = c.kind === 'distance' ? applyDistance(c) : applyParallel(c);
      if (e > maxErr) maxErr = e;
    }
    residualError = maxErr;
    if (residualError <= tolerance) {
      break;
    }
  }

  const solvedPoints: Record<string, readonly [number, number]> = {};
  for (const [id, pt] of points.entries()) {
    solvedPoints[id] = [Math.round(pt.x * 1e4) / 1e4, Math.round(pt.y * 1e4) / 1e4];
  }

  const converged = residualError <= tolerance;
  diagnostics.unshift(
    converged
      ? `Řešič konvergoval po ${iterations} iteracích (chyba ${residualError.toExponential(2)}).`
      : `Řešič nedosáhl tolerance ${tolerance} po ${iterations} iteracích (chyba ${residualError.toExponential(2)}).`,
  );

  return {
    converged,
    iterations,
    residualError,
    updatedParameters: {},
    solvedPoints,
    diagnostics,
  };
}

export const simple2DConstraintSolverPlugin: IConstraintSolverPlugin = {
  id: 'solver-2d-basic',
  name: '2D Constraint Solver (distance + parallel)',
  version: '1.0.0',
  kind: 'constraint-solver',
  implemented: true,
  async solve(input: ConstraintSolveInput): Promise<ConstraintSolveResult> {
    const payload = input.constraintPayload as Sketch2DSystem | undefined;
    if (!payload || !Array.isArray(payload.points) || !Array.isArray(payload.constraints)) {
      return {
        converged: false,
        iterations: 0,
        residualError: Infinity,
        updatedParameters: input.parameterValues,
        diagnostics: ['Neplatný vstupní payload 2D skici.'],
      };
    }
    return solveSketch2D(payload);
  },
};
