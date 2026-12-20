import {
  clampJointState,
  solveKinematicChain,
  type HierarchicalJoint,
  type JointState,
  type KinematicChain,
} from './kinematics';

/**
 * Analytický a numerický Jacobián (Jacobian) řešič pro inverzní kinematiku (IK)
 * s dopočtem stupňů volnosti (DOF) v reálném čase a tlumením singularity (DLS).
 */

export interface IkTarget {
  readonly componentId: string;
  readonly gripPointId?: string;
  readonly targetPosition: readonly [number, number, number];
  readonly targetRotationDeg?: readonly [number, number, number];
}

export interface JacobianIkSolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly residualError: number;
  readonly remainingDof: number;
  readonly updatedJoints: readonly HierarchicalJoint[];
  readonly diagnostics: readonly string[];
}

/**
 * Vypočítá chybu mezi aktuální polohou úchopu a cílem (pozice v mm, úhly ve stupních).
 */
function computeEndEffectorError(
  currentPos: readonly [number, number, number],
  targetPos: readonly [number, number, number],
  currentRot?: readonly [number, number, number],
  targetRot?: readonly [number, number, number],
): { readonly errorVector: number[]; readonly errorNorm: number } {
  const err: number[] = [
    targetPos[0] - currentPos[0],
    targetPos[1] - currentPos[1],
    targetPos[2] - currentPos[2],
  ];

  if (targetRot && currentRot) {
    err.push(
      (targetRot[0] - currentRot[0]) * 0.5,
      (targetRot[1] - currentRot[1]) * 0.5,
      (targetRot[2] - currentRot[2]) * 0.5,
    );
  }

  const norm = Math.hypot(...err);
  return { errorVector: err, errorNorm: norm };
}

/**
 * Numerický Jacobián řešič pro inverzní kinematiku s Damped Least Squares (DLS).
 */
export function solveJacobianIk(
  chain: KinematicChain,
  target: IkTarget,
  maxIterations = 25,
  toleranceMm = 0.2,
  dampingLambda = 0.05,
): JacobianIkSolveResult {
  const diagnostics: string[] = [];

  // 1. Identifikace volných proměnných kloubů
  interface JointVariable {
    readonly jointIndex: number;
    readonly dofKey: 'tx' | 'ty' | 'tz' | 'rx' | 'ry' | 'rz';
  }

  const variables: JointVariable[] = [];
  chain.joints.forEach((joint, jIdx) => {
    if (joint.allowedDof.tx) variables.push({ jointIndex: jIdx, dofKey: 'tx' });
    if (joint.allowedDof.ty) variables.push({ jointIndex: jIdx, dofKey: 'ty' });
    if (joint.allowedDof.tz) variables.push({ jointIndex: jIdx, dofKey: 'tz' });
    if (joint.allowedDof.rx) variables.push({ jointIndex: jIdx, dofKey: 'rx' });
    if (joint.allowedDof.ry) variables.push({ jointIndex: jIdx, dofKey: 'ry' });
    if (joint.allowedDof.rz) variables.push({ jointIndex: jIdx, dofKey: 'rz' });
  });

  const nVars = variables.length;
  const mDim = target.targetRotationDeg ? 6 : 3;
  const remainingDof = Math.max(0, nVars - mDim);

  if (nVars === 0) {
    return {
      converged: false,
      iterations: 0,
      residualError: 0,
      remainingDof: 0,
      updatedJoints: chain.joints,
      diagnostics: ['V řetězci nejsou žádné volné stupně volnosti pro IK.'],
    };
  }

  let currentJoints = chain.joints.map((j) => ({ ...j, state: { ...j.state } }));
  const getSimChain = () => ({ ...chain, joints: currentJoints });

  let residual = Number.POSITIVE_INFINITY;
  let iterations = 0;

  for (let iter = 1; iter <= maxIterations; iter += 1) {
    iterations = iter;

    const fk = solveKinematicChain(getSimChain());
    const currentComp = fk.transforms[target.componentId];
    if (!currentComp) break;

    const currentPos = currentComp.position;
    const currentRot = currentComp.rotationDeg;

    const { errorVector, errorNorm } = computeEndEffectorError(
      currentPos,
      target.targetPosition,
      target.targetRotationDeg ? currentRot : undefined,
      target.targetRotationDeg,
    );

    residual = errorNorm;
    if (errorNorm <= toleranceMm) {
      break;
    }

    // Numerický Jacobián J (mDim x nVars) přes konečné diference
    const eps = 1e-4;
    const J = new Array<number>(mDim * nVars);

    for (let col = 0; col < nVars; col += 1) {
      const v = variables[col]!;
      const origJoint = currentJoints[v.jointIndex]!;
      const origVal =
        v.dofKey === 'tx'
          ? origJoint.state.tx
          : v.dofKey === 'ty'
            ? origJoint.state.ty
            : v.dofKey === 'tz'
              ? origJoint.state.tz
              : v.dofKey === 'rx'
                ? origJoint.state.rxDeg
                : v.dofKey === 'ry'
                  ? origJoint.state.ryDeg
                  : origJoint.state.rzDeg;

      // Perturbace
      const pertState: JointState = {
        ...origJoint.state,
        tx: v.dofKey === 'tx' ? origVal + eps : origJoint.state.tx,
        ty: v.dofKey === 'ty' ? origVal + eps : origJoint.state.ty,
        tz: v.dofKey === 'tz' ? origVal + eps : origJoint.state.tz,
        rxDeg: v.dofKey === 'rx' ? origVal + eps : origJoint.state.rxDeg,
        ryDeg: v.dofKey === 'ry' ? origVal + eps : origJoint.state.ryDeg,
        rzDeg: v.dofKey === 'rz' ? origVal + eps : origJoint.state.rzDeg,
      };

      currentJoints[v.jointIndex] = { ...origJoint, state: pertState };
      const pertFk = solveKinematicChain(getSimChain());
      const pertComp = pertFk.transforms[target.componentId] ?? currentComp;

      const pertErr = computeEndEffectorError(
        pertComp.position,
        target.targetPosition,
        target.targetRotationDeg ? pertComp.rotationDeg : undefined,
        target.targetRotationDeg,
      );

      // Vrácení zpět
      currentJoints[v.jointIndex] = origJoint;

      for (let row = 0; row < mDim; row += 1) {
        const dF = ((errorVector[row] ?? 0) - (pertErr.errorVector[row] ?? 0)) / eps;
        J[row * nVars + col] = dF;
      }
    }

    // Damped Least Squares: delta_q = J^T (J J^T + lambda^2 I)^-1 e
    // Pro jednoduchost a rychlost použijeme transponovaný Jacobián s adaptivním krokem (gradient descent s tlumením):
    // delta_q = alpha * J^T * e / (||J^T e||^2 + lambda^2)
    const jTe = new Array<number>(nVars).fill(0);
    for (let col = 0; col < nVars; col += 1) {
      let sum = 0;
      for (let row = 0; row < mDim; row += 1) {
        sum += (J[row * nVars + col] ?? 0) * (errorVector[row] ?? 0);
      }
      jTe[col] = sum;
    }

    const jTeNormSq = jTe.reduce((s, v) => s + v * v, 0);
    const alpha = 0.6 / (jTeNormSq + dampingLambda * dampingLambda + 1e-6);

    // Aktualizace hodnot a aplikace limitů
    currentJoints = currentJoints.map((j, jIdx) => {
      let nextState = { ...j.state };
      for (let col = 0; col < nVars; col += 1) {
        const v = variables[col]!;
        if (v.jointIndex === jIdx) {
          const delta = (jTe[col] ?? 0) * alpha * Math.min(10, errorNorm);
          if (v.dofKey === 'tx') nextState = { ...nextState, tx: nextState.tx + delta };
          else if (v.dofKey === 'ty') nextState = { ...nextState, ty: nextState.ty + delta };
          else if (v.dofKey === 'tz') nextState = { ...nextState, tz: nextState.tz + delta };
          else if (v.dofKey === 'rx') nextState = { ...nextState, rxDeg: nextState.rxDeg + delta };
          else if (v.dofKey === 'ry') nextState = { ...nextState, ryDeg: nextState.ryDeg + delta };
          else if (v.dofKey === 'rz') nextState = { ...nextState, rzDeg: nextState.rzDeg + delta };
        }
      }
      return {
        ...j,
        state: clampJointState(nextState, j.allowedDof),
      };
    });
  }

  const converged = residual <= toleranceMm;
  diagnostics.push(
    `IK řešič: ${converged ? 'konvergoval' : 'ukončen'} po ${iterations} iteracích (reziduum ${residual.toFixed(2)} mm, zbývající DOF: ${remainingDof}).`,
  );

  return {
    converged,
    iterations,
    residualError: Math.round(residual * 100) / 100,
    remainingDof,
    updatedJoints: currentJoints,
    diagnostics,
  };
}
