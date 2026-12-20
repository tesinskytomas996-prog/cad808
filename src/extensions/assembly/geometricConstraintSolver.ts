import type {
  AssemblyComponent,
  AssemblyConstraint,
  AssemblyDocument,
  ComponentTransform,
  ConstraintStatus,
} from './schema';

/**
 * Globální geometrický vazební řešič (Geometric Constraint Solver) s numerickým/analytickým
 * Jacobiánem pro řešení rovnoběžností, kolmostí, totožností, vzdáleností a úhlů.
 * Vypočítává v reálném čase stupně volnosti (DOF), provádí Damped Least Squares (Levenberg-Marquardt)
 * optimalizaci a izoluje konfliktní vazby.
 */

export interface GeometricConstraintSolveOptions {
  readonly maxIterations?: number;
  readonly tolerance?: number;
  readonly dampingLambda?: number;
  readonly lockedComponentIds?: readonly string[];
}

export interface GeometricSolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly residualNorm: number;
  readonly totalDof: number;
  readonly constrainedDof: number;
  readonly freeDof: number;
  readonly updatedTransforms: Readonly<Record<string, ComponentTransform>>;
  readonly constraintStatuses: Readonly<Record<string, ConstraintStatus>>;
  readonly conflictingConstraintIds: readonly string[];
  readonly diagnostics: readonly string[];
}

/**
 * Vrací jednotkový směrový vektor lokální osy komponenty v globálních souřadnicích.
 */
function getTransformedAxis(
  rotDeg: readonly [number, number, number],
  axis: 'x' | 'y' | 'z' = 'y',
): [number, number, number] {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;

  let x = axis === 'x' ? 1 : 0;
  let y = axis === 'y' ? 1 : 0;
  let z = axis === 'z' ? 1 : 0;

  // Rx
  const y1 = y * Math.cos(rx) - z * Math.sin(rx);
  const z1 = y * Math.sin(rx) + z * Math.cos(rx);
  y = y1;
  z = z1;

  // Ry
  const x2 = x * Math.cos(ry) + z * Math.sin(ry);
  const z2 = -x * Math.sin(ry) + z * Math.cos(ry);
  x = x2;
  z = z2;

  // Rz
  const x3 = x * Math.cos(rz) - y * Math.sin(rz);
  const y3 = x * Math.sin(rz) + y * Math.cos(rz);
  x = x3;
  y = y3;

  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

/**
 * Vyhodnotí vektor reziduí F(X) pro všechny geometrické vazby.
 */
function evaluateGeometricResiduals(
  components: readonly AssemblyComponent[],
  constraints: readonly AssemblyConstraint[],
  state: Float64Array,
  compIndexMap: ReadonlyMap<string, number>,
): { readonly residuals: number[]; readonly perConstraintError: Map<string, number> } {
  const residuals: number[] = [];
  const perConstraintError = new Map<string, number>();

  const getPose = (id: string): { pos: [number, number, number]; rot: [number, number, number] } => {
    const idx = (compIndexMap.get(id) ?? 0) * 6;
    return {
      pos: [state[idx] ?? 0, state[idx + 1] ?? 0, state[idx + 2] ?? 0],
      rot: [state[idx + 3] ?? 0, state[idx + 4] ?? 0, state[idx + 5] ?? 0],
    };
  };

  for (const c of constraints) {
    if (c.kind === 'fixed') {
      const comp = components.find((item) => item.id === c.entityA.componentId);
      if (comp) {
        const pose = getPose(c.entityA.componentId);
        const dx = pose.pos[0] - comp.transform.position[0];
        const dy = pose.pos[1] - comp.transform.position[1];
        const dz = pose.pos[2] - comp.transform.position[2];
        const drx = pose.rot[0] - comp.transform.rotationDeg[0];
        const dry = pose.rot[1] - comp.transform.rotationDeg[1];
        const drz = pose.rot[2] - comp.transform.rotationDeg[2];
        residuals.push(dx, dy, dz, drx * 0.1, dry * 0.1, drz * 0.1);
        perConstraintError.set(
          c.id,
          Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz), Math.abs(drx), Math.abs(dry), Math.abs(drz)),
        );
      }
      continue;
    }

    if (!c.entityB) continue;
    const poseA = getPose(c.entityA.componentId);
    const poseB = getPose(c.entityB.componentId);

    const dx = poseB.pos[0] - poseA.pos[0];
    const dy = poseB.pos[1] - poseA.pos[1];
    const dz = poseB.pos[2] - poseA.pos[2];

    if (c.kind === 'coincident') {
      residuals.push(dx, dy, dz);
      perConstraintError.set(c.id, Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)));
    } else if (c.kind === 'distance') {
      const dist = Math.hypot(dx, dy, dz);
      const err = dist - c.distanceMm;
      residuals.push(err);
      perConstraintError.set(c.id, Math.abs(err));
    } else if (c.kind === 'parallel') {
      // Vektorový součin os musí být nulový: uA x uB = 0
      const uA = getTransformedAxis(poseA.rot, 'y');
      const uB = getTransformedAxis(poseB.rot, 'y');
      const cx = uA[1] * uB[2] - uA[2] * uB[1];
      const cy = uA[2] * uB[0] - uA[0] * uB[2];
      const cz = uA[0] * uB[1] - uA[1] * uB[0];
      // Váhováno koeficientem pro vyrovnání jednotek mm vs bezrozměrné
      residuals.push(cx * 10, cy * 10, cz * 10);
      perConstraintError.set(c.id, Math.hypot(cx, cy, cz));
    } else if (c.kind === 'perpendicular') {
      // Skalární součin os musí být nulový: uA . uB = 0
      const uA = getTransformedAxis(poseA.rot, 'y');
      const uB = getTransformedAxis(poseB.rot, 'y');
      const dot = uA[0] * uB[0] + uA[1] * uB[1] + uA[2] * uB[2];
      residuals.push(dot * 10);
      perConstraintError.set(c.id, Math.abs(dot));
    } else if (c.kind === 'angle') {
      const uA = getTransformedAxis(poseA.rot, 'y');
      const uB = getTransformedAxis(poseB.rot, 'y');
      const dot = Math.max(-1, Math.min(1, uA[0] * uB[0] + uA[1] * uB[1] + uA[2] * uB[2]));
      const targetDot = Math.cos((c.angleDeg * Math.PI) / 180);
      const err = (dot - targetDot) * 10;
      residuals.push(err);
      perConstraintError.set(c.id, Math.abs(dot - targetDot));
    } else {
      perConstraintError.set(c.id, 0);
    }
  }

  return { residuals, perConstraintError };
}

/**
 * Řeší lineární soustavu (H + lambda * I) * delta = g pomocí Gaussovy eliminace s pivotací.
 */
function solveLinearSystemDls(H: Float64Array, g: Float64Array, n: number): Float64Array | null {
  const mat = new Float64Array(H);
  const rhs = new Float64Array(g);

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let maxVal = Math.abs(mat[col * n + col] ?? 0);
    for (let row = col + 1; row < n; row += 1) {
      const val = Math.abs(mat[row * n + col] ?? 0);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }
    if (maxVal < 1e-12) return null;

    if (pivotRow !== col) {
      for (let k = col; k < n; k += 1) {
        const tmp = mat[col * n + k] ?? 0;
        mat[col * n + k] = mat[pivotRow * n + k] ?? 0;
        mat[pivotRow * n + k] = tmp;
      }
      const tr = rhs[col] ?? 0;
      rhs[col] = rhs[pivotRow] ?? 0;
      rhs[pivotRow] = tr;
    }

    const diag = mat[col * n + col] ?? 1;
    for (let row = col + 1; row < n; row += 1) {
      const factor = (mat[row * n + col] ?? 0) / diag;
      for (let k = col; k < n; k += 1) {
        mat[row * n + k] = (mat[row * n + k] ?? 0) - factor * (mat[col * n + k] ?? 0);
      }
      rhs[row] = (rhs[row] ?? 0) - factor * (rhs[col] ?? 0);
    }
  }

  const result = new Float64Array(n);
  for (let row = n - 1; row >= 0; row -= 1) {
    let sum = rhs[row] ?? 0;
    for (let k = row + 1; k < n; k += 1) {
      sum -= (mat[row * n + k] ?? 0) * (result[k] ?? 0);
    }
    result[row] = sum / (mat[row * n + row] ?? 1);
  }

  return result;
}

/**
 * Řešič geometrických vazeb sestavy založený na Jacobiánu a Levenberg-Marquardtově algoritmu.
 */
export class GeometricConstraintJacobianSolver {
  solve(
    document: AssemblyDocument,
    options: GeometricConstraintSolveOptions = {},
  ): GeometricSolveResult {
    const maxIterations = options.maxIterations ?? 60;
    const tol = options.tolerance ?? 1e-3;
    let lambda = options.dampingLambda ?? 1e-2;

    const components = document.components;
    const constraints = document.constraints;
    const nComp = components.length;
    const compIndexMap = new Map<string, number>();
    const state = new Float64Array(nComp * 6);

    components.forEach((c, idx) => {
      compIndexMap.set(c.id, idx);
      state[idx * 6] = c.transform.position[0];
      state[idx * 6 + 1] = c.transform.position[1];
      state[idx * 6 + 2] = c.transform.position[2];
      state[idx * 6 + 3] = c.transform.rotationDeg[0];
      state[idx * 6 + 4] = c.transform.rotationDeg[1];
      state[idx * 6 + 5] = c.transform.rotationDeg[2];
    });

    // Pevné a uzamčené komponenty
    const lockedIds = new Set<string>([document.rootComponentId, ...(options.lockedComponentIds ?? [])]);
    for (const c of constraints) {
      if (c.kind === 'fixed') {
        lockedIds.add(c.entityA.componentId);
      }
    }

    const freeIndices: number[] = [];
    components.forEach((c, idx) => {
      if (lockedIds.has(c.id)) return;
      for (let d = 0; d < 6; d += 1) {
        freeIndices.push(idx * 6 + d);
      }
    });

    const nFree = freeIndices.length;
    const totalDof = (nComp - lockedIds.size) * 6;

    let currentEval = evaluateGeometricResiduals(components, constraints, state, compIndexMap);
    let iterations = 0;
    const eps = 1e-4;

    for (let iter = 1; iter <= maxIterations; iter += 1) {
      iterations = iter;
      const m = currentEval.residuals.length;
      if (m === 0 || nFree === 0) break;

      const maxRes = currentEval.residuals.reduce((mx, r) => Math.max(mx, Math.abs(r)), 0);
      if (maxRes <= tol) break;

      // Sestavení Jacobiánu J (m x nFree)
      const J = new Float64Array(m * nFree);
      for (let col = 0; col < nFree; col += 1) {
        const varIdx = freeIndices[col]!;
        const origVal = state[varIdx]!;
        state[varIdx] = origVal + eps;
        const perturbed = evaluateGeometricResiduals(components, constraints, state, compIndexMap);
        state[varIdx] = origVal;

        for (let row = 0; row < m; row += 1) {
          J[row * nFree + col] = (perturbed.residuals[row]! - currentEval.residuals[row]!) / eps;
        }
      }

      // Sestavení normálových rovnic (J^T J + lambda I) delta = -J^T r
      const H = new Float64Array(nFree * nFree);
      const g = new Float64Array(nFree);

      for (let i = 0; i < nFree; i += 1) {
        let gi = 0;
        for (let row = 0; row < m; row += 1) {
          gi += J[row * nFree + i]! * currentEval.residuals[row]!;
        }
        g[i] = -gi;

        for (let j = 0; j < nFree; j += 1) {
          let hij = 0;
          for (let row = 0; row < m; row += 1) {
            hij += J[row * nFree + i]! * J[row * nFree + j]!;
          }
          H[i * nFree + j] = i === j ? hij + lambda : hij;
        }
      }

      const delta = solveLinearSystemDls(H, g, nFree);
      if (!delta) {
        lambda *= 10;
        continue;
      }

      // Aplikace kroku
      const candidateState = new Float64Array(state);
      for (let col = 0; col < nFree; col += 1) {
        const idx = freeIndices[col]!;
        candidateState[idx] = (candidateState[idx] ?? 0) + (delta[col] ?? 0);
      }

      const nextEval = evaluateGeometricResiduals(components, constraints, candidateState, compIndexMap);
      const prevCost = currentEval.residuals.reduce((sum, r) => sum + r * r, 0);
      const nextCost = nextEval.residuals.reduce((sum, r) => sum + r * r, 0);

      if (nextCost < prevCost) {
        state.set(candidateState);
        currentEval = nextEval;
        lambda = Math.max(1e-6, lambda * 0.5);
      } else {
        lambda = Math.min(1e6, lambda * 4);
      }
    }

    const finalEval = evaluateGeometricResiduals(components, constraints, state, compIndexMap);
    const residualNorm = finalEval.residuals.reduce((mx, r) => Math.max(mx, Math.abs(r)), 0);

    const conflictingConstraintIds: string[] = [];
    const constraintStatuses: Record<string, ConstraintStatus> = {};

    for (const c of constraints) {
      const err = finalEval.perConstraintError.get(c.id) ?? 0;
      if (err > 0.05) {
        conflictingConstraintIds.push(c.id);
        constraintStatuses[c.id] = 'conflicting';
      } else {
        constraintStatuses[c.id] = 'satisfied';
      }
    }

    const updatedTransforms: Record<string, ComponentTransform> = {};
    components.forEach((c, idx) => {
      updatedTransforms[c.id] = {
        position: [
          Math.round((state[idx * 6] ?? 0) * 1000) / 1000,
          Math.round((state[idx * 6 + 1] ?? 0) * 1000) / 1000,
          Math.round((state[idx * 6 + 2] ?? 0) * 1000) / 1000,
        ],
        rotationDeg: [
          Math.round((state[idx * 6 + 3] ?? 0) * 1000) / 1000,
          Math.round((state[idx * 6 + 4] ?? 0) * 1000) / 1000,
          Math.round((state[idx * 6 + 5] ?? 0) * 1000) / 1000,
        ],
      };
    });

    const constrainedDof = Math.min(totalDof, finalEval.residuals.length);
    const freeDof = Math.max(0, totalDof - constrainedDof);
    const converged = conflictingConstraintIds.length === 0 && residualNorm <= 0.05;

    const diagnostics: string[] = [
      `Geometrický řešič: ${converged ? 'KONVERGOVAL' : 'NEKONVERGOVAL'} po ${iterations} iteracích (reziduum: ${residualNorm.toExponential(2)}).`,
      `Stupně volnosti: Celkem=${totalDof}, Vázané=${constrainedDof}, Volné DOF=${freeDof}.`,
    ];
    if (conflictingConstraintIds.length > 0) {
      diagnostics.push(`Konfliktní geometrické vazby: ${conflictingConstraintIds.join(', ')}.`);
    }

    return {
      converged,
      iterations,
      residualNorm,
      totalDof,
      constrainedDof,
      freeDof,
      updatedTransforms,
      constraintStatuses,
      conflictingConstraintIds,
      diagnostics,
    };
  }
}
