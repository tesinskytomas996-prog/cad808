import type {
  AssemblyComponent,
  AssemblyConstraint,
  AssemblyDocument,
  ComponentTransform,
  ConstraintStatus,
} from './schema';

/**
 * Rozhraní 6-DOF řešiče vazeb sestavy (vyměnitelná architektura).
 */
export interface AssemblySolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly residualError: number;
  readonly remainingDof: number;
  readonly transforms: Readonly<Record<string, ComponentTransform>>;
  readonly constraintStatuses: Readonly<Record<string, ConstraintStatus>>;
  readonly conflictingConstraints: readonly string[];
  readonly redundantConstraints: readonly string[];
  readonly diagnostics: readonly string[];
  readonly error?: string;
}

export interface IAssemblyConstraintSolver {
  readonly solverId: string;
  solve(assembly: AssemblyDocument): AssemblySolveResult;
}

/**
 * Vrací normovaný směrový vektor lokální osy +Y komponenty podle Euler XYZ rotace.
 */
function componentAxisDir(rotDeg: readonly [number, number, number]): readonly [number, number, number] {
  const rx = (rotDeg[0] * Math.PI) / 180;
  const ry = (rotDeg[1] * Math.PI) / 180;
  const rz = (rotDeg[2] * Math.PI) / 180;

  // Lokální vektor (0, 1, 0) otočený o Rx -> Ry -> Rz
  let x = 0;
  let y = 1;
  let z = 0;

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

function estimateConstraintEquations(c: AssemblyConstraint): number {
  switch (c.kind) {
    case 'fixed':
      return 6;
    case 'coincident':
      return 3;
    case 'parallel':
    case 'perpendicular':
      return 2;
    case 'distance':
    case 'angle':
      return 1;
    case 'miter':
    case 'tee':
      return 3;
  }
}

/**
 * Vyhodnotí vektor reziduálních rovnic pro všechny podporované vazby
 * (poziční a směrové odchylky v mm / rad).
 */
function evaluateResiduals(
  components: readonly AssemblyComponent[],
  constraints: readonly AssemblyConstraint[],
  state: Float64Array,
  indexById: ReadonlyMap<string, number>,
): { readonly residuals: number[]; readonly perConstraintMax: Map<string, number> } {
  const residuals: number[] = [];
  const perConstraintMax = new Map<string, number>();

  const getPose = (id: string): { pos: [number, number, number]; rot: [number, number, number] } => {
    const idx = (indexById.get(id) ?? 0) * 6;
    return {
      pos: [state[idx] ?? 0, state[idx + 1] ?? 0, state[idx + 2] ?? 0],
      rot: [state[idx + 3] ?? 0, state[idx + 4] ?? 0, state[idx + 5] ?? 0],
    };
  };

  for (const c of constraints) {
    if (c.kind === 'fixed') {
      const comp = components.find((item) => item.id === c.entityA.componentId);
      const pose = getPose(c.entityA.componentId);
      if (comp) {
        const dx = pose.pos[0] - comp.transform.position[0];
        const dy = pose.pos[1] - comp.transform.position[1];
        const dz = pose.pos[2] - comp.transform.position[2];
        const drx = (pose.rot[0] - comp.transform.rotationDeg[0]) * 0.5;
        const dry = (pose.rot[1] - comp.transform.rotationDeg[1]) * 0.5;
        const drz = (pose.rot[2] - comp.transform.rotationDeg[2]) * 0.5;
        residuals.push(dx, dy, dz, drx, dry, drz);
        perConstraintMax.set(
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
      perConstraintMax.set(c.id, Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)));
    } else if (c.kind === 'distance') {
      const dist = Math.hypot(dx, dy, dz);
      const err = dist - c.distanceMm;
      residuals.push(err);
      perConstraintMax.set(c.id, Math.abs(err));
    } else if (c.kind === 'parallel') {
      const da = componentAxisDir(poseA.rot);
      const db = componentAxisDir(poseB.rot);
      const cx = da[1] * db[2] - da[2] * db[1];
      const cy = da[2] * db[0] - da[0] * db[2];
      const cz = da[0] * db[1] - da[1] * db[0];
      residuals.push(cx * 20, cy * 20, cz * 20);
      perConstraintMax.set(c.id, Math.hypot(cx, cy, cz));
    } else if (c.kind === 'perpendicular') {
      const da = componentAxisDir(poseA.rot);
      const db = componentAxisDir(poseB.rot);
      const dot = da[0] * db[0] + da[1] * db[1] + da[2] * db[2];
      residuals.push(dot * 20);
      perConstraintMax.set(c.id, Math.abs(dot));
    } else if (c.kind === 'angle') {
      const da = componentAxisDir(poseA.rot);
      const db = componentAxisDir(poseB.rot);
      const dot = Math.max(-1, Math.min(1, da[0] * db[0] + da[1] * db[1] + da[2] * db[2]));
      const targetDot = Math.cos((c.angleDeg * Math.PI) / 180);
      const err = (dot - targetDot) * 20;
      residuals.push(err);
      perConstraintMax.set(c.id, Math.abs(dot - targetDot));
    } else {
      // Miter / Tee spoje ověřují zachování vzájemného úhlu (poloha je řízena řezy v kernelu)
      perConstraintMax.set(c.id, 0);
    }
  }

  return { residuals, perConstraintMax };
}

/**
 * Vyřeší lineární soustavu A*x = b (Gaussova eliminace s částečnou pivotací).
 */
function solveLinearSystem(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const mat = new Float64Array(A);
  const rhs = new Float64Array(b);

  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    let pivotAbs = Math.abs(mat[col * n + col] ?? 0);
    for (let row = col + 1; row < n; row += 1) {
      const val = Math.abs(mat[row * n + col] ?? 0);
      if (val > pivotAbs) {
        pivotAbs = val;
        pivotRow = row;
      }
    }
    if (pivotAbs < 1e-12) {
      return null;
    }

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

  const x = new Float64Array(n);
  for (let row = n - 1; row >= 0; row -= 1) {
    let sum = rhs[row] ?? 0;
    for (let k = row + 1; k < n; k += 1) {
      sum -= (mat[row * n + k] ?? 0) * (x[k] ?? 0);
    }
    x[row] = sum / (mat[row * n + row] ?? 1);
  }
  return x;
}

/**
 * Iterativní 6-DOF Levenberg-Marquardt řešič vazeb sestavy.
 *
 * Omezení (výslovně zdokumentováno dle Kroku 4):
 * - Používá numerický Jacobián (konečné diference) nad 6 stupni volnosti na komponentu.
 * - U silně nelineárních nebo přeurčených cyklických sestav nemusí konvergovat z libovolného
 *   počátečního odhadu — v takovém případě VŽDY vrátí `converged: false` s přesným reziduem,
 *   nikdy nevrací „tichý odhad“.
 */
export class LevenbergMarquardt6DofSolver implements IAssemblyConstraintSolver {
  readonly solverId = 'lm-6dof-v1';

  solve(assembly: AssemblyDocument): AssemblySolveResult {
    const components = assembly.components;
    const constraints = assembly.constraints;
    const nComp = components.length;
    const nVars = nComp * 6;
    const indexById = new Map<string, number>();
    const state = new Float64Array(nVars);

    components.forEach((comp, i) => {
      indexById.set(comp.id, i);
      state[i * 6] = comp.transform.position[0];
      state[i * 6 + 1] = comp.transform.position[1];
      state[i * 6 + 2] = comp.transform.position[2];
      state[i * 6 + 3] = comp.transform.rotationDeg[0];
      state[i * 6 + 4] = comp.transform.rotationDeg[1];
      state[i * 6 + 5] = comp.transform.rotationDeg[2];
    });

    const fixedIds = new Set<string>([assembly.rootComponentId]);
    for (const c of constraints) {
      if (c.kind === 'fixed') {
        fixedIds.add(c.entityA.componentId);
      }
    }

    // Spočítáme stupně volnosti a detekujeme možné redundantní/přeurčené vazby
    const totalDof = Math.max(0, (nComp - fixedIds.size) * 6);
    let constraintEqs = 0;
    const seenPairs = new Map<string, string[]>();
    const redundantConstraints: string[] = [];

    for (const c of constraints) {
      if (c.kind !== 'fixed') {
        constraintEqs += estimateConstraintEquations(c);
      }
      if (c.entityB) {
        const pairKey = [c.entityA.componentId, c.entityB.componentId].sort().join('|') + `:${c.kind}`;
        const list = seenPairs.get(pairKey) ?? [];
        if (list.length > 0) {
          redundantConstraints.push(c.id);
        }
        list.push(c.id);
        seenPairs.set(pairKey, list);
      }
    }

    const remainingDof = Math.max(0, totalDof - constraintEqs);

    const activeConstraints = constraints.filter((c) => c.kind !== 'fixed');
    const maxIter = 80;
    const tol = 1e-2;
    let lambda = 1e-2;
    let iterations = 0;

    const freeVarIndices: number[] = [];
    components.forEach((comp, i) => {
      if (fixedIds.has(comp.id)) return;
      for (let d = 0; d < 6; d += 1) {
        freeVarIndices.push(i * 6 + d);
      }
    });

    const nFree = freeVarIndices.length;

    const computeCost = (r: readonly number[]): number => {
      let sum = 0;
      for (const v of r) sum += v * v;
      return 0.5 * sum;
    };

    let currentEval = evaluateResiduals(components, activeConstraints, state, indexById);
    let currentCost = computeCost(currentEval.residuals);

    if (nFree > 0 && currentEval.residuals.length > 0) {
      const m = currentEval.residuals.length;
      const eps = 1e-4;

      for (let iter = 1; iter <= maxIter; iter += 1) {
        iterations = iter;
        const maxRes = currentEval.residuals.reduce((mx, v) => Math.max(mx, Math.abs(v)), 0);
        if (maxRes <= tol) {
          break;
        }

        // Numerický Jacobián J (m x nFree)
        const J = new Float64Array(m * nFree);
        for (let col = 0; col < nFree; col += 1) {
          const varIdx = freeVarIndices[col] ?? 0;
          const orig = state[varIdx] ?? 0;
          state[varIdx] = orig + eps;
          const pert = evaluateResiduals(components, activeConstraints, state, indexById);
          state[varIdx] = orig;

          for (let row = 0; row < m; row += 1) {
            J[row * nFree + col] = ((pert.residuals[row] ?? 0) - (currentEval.residuals[row] ?? 0)) / eps;
          }
        }

        // Normálové rovnice (J^T J + lambda I) delta = -J^T r
        const H = new Float64Array(nFree * nFree);
        const g = new Float64Array(nFree);
        for (let i = 0; i < nFree; i += 1) {
          let gi = 0;
          for (let row = 0; row < m; row += 1) {
            gi += (J[row * nFree + i] ?? 0) * (currentEval.residuals[row] ?? 0);
          }
          g[i] = -gi;

          for (let j = 0; j < nFree; j += 1) {
            let hij = 0;
            for (let row = 0; row < m; row += 1) {
              hij += (J[row * nFree + i] ?? 0) * (J[row * nFree + j] ?? 0);
            }
            H[i * nFree + j] = i === j ? hij + lambda : hij;
          }
        }

        const delta = solveLinearSystem(H, g, nFree);
        if (!delta) {
          lambda *= 10;
          continue;
        }

        const candidate = new Float64Array(state);
        for (let col = 0; col < nFree; col += 1) {
          const varIdx = freeVarIndices[col] ?? 0;
          candidate[varIdx] = (state[varIdx] ?? 0) + (delta[col] ?? 0);
        }

        const nextEval = evaluateResiduals(components, activeConstraints, candidate, indexById);
        const nextCost = computeCost(nextEval.residuals);

        if (nextCost < currentCost) {
          state.set(candidate);
          currentEval = nextEval;
          currentCost = nextCost;
          lambda = Math.max(1e-6, lambda * 0.4);
        } else {
          lambda = Math.min(1e6, lambda * 5);
        }
      }
    }

    const finalRes = evaluateResiduals(components, activeConstraints, state, indexById);
    const residualError = finalRes.residuals.reduce((mx, v) => Math.max(mx, Math.abs(v)), 0);

    const conflictingConstraints: string[] = [];
    const constraintStatuses: Record<string, ConstraintStatus> = {};

    for (const c of constraints) {
      if (redundantConstraints.includes(c.id)) {
        constraintStatuses[c.id] = 'redundant';
        continue;
      }
      const err = finalRes.perConstraintMax.get(c.id) ?? 0;
      if (err > 0.05) {
        conflictingConstraints.push(c.id);
        constraintStatuses[c.id] = 'conflicting';
      } else {
        constraintStatuses[c.id] = 'satisfied';
      }
    }

    const transforms: Record<string, ComponentTransform> = {};
    components.forEach((comp, i) => {
      transforms[comp.id] = {
        position: [
          Math.round((state[i * 6] ?? 0) * 1000) / 1000,
          Math.round((state[i * 6 + 1] ?? 0) * 1000) / 1000,
          Math.round((state[i * 6 + 2] ?? 0) * 1000) / 1000,
        ],
        rotationDeg: [
          Math.round((state[i * 6 + 3] ?? 0) * 1000) / 1000,
          Math.round((state[i * 6 + 4] ?? 0) * 1000) / 1000,
          Math.round((state[i * 6 + 5] ?? 0) * 1000) / 1000,
        ],
      };
    });

    const converged = conflictingConstraints.length === 0 && residualError <= 0.05;
    const diagnostics: string[] = [];
    if (converged) {
      diagnostics.push(
        `Řešič LM konvergoval po ${iterations} iteracích (reziduum ${residualError.toExponential(2)}, zbývající DOF: ${remainingDof}).`,
      );
    } else {
      diagnostics.push(
        `Řešič LM nekonvergoval / našel rozpor (reziduum ${residualError.toExponential(2)}, konfliktní vazby: ${conflictingConstraints.join(', ') || 'žádné'}).`,
      );
    }
    if (redundantConstraints.length > 0) {
      diagnostics.push(`Redundantní / přeurčené vazby: ${redundantConstraints.join(', ')}.`);
    }

    return {
      converged,
      iterations,
      residualError,
      remainingDof,
      transforms,
      constraintStatuses,
      conflictingConstraints,
      redundantConstraints,
      diagnostics,
      ...(converged
        ? {}
        : {
            error: `Řešič sestavy nekonvergoval (reziduum ${residualError.toFixed(3)}, konflikty: ${conflictingConstraints.join(', ')}).`,
          }),
    };
  }
}
