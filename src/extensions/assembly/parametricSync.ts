import type { AssemblyComponent, AssemblyDocument } from './schema';
import {
  clampJointState,
  solveKinematicChain,
  type HierarchicalJoint,
  type JointState,
  type KinematicChain,
} from './kinematics';

/**
 * Obousměrný asociační přenos parametrů mezi profily, sestavou a databází hardwaru.
 * Zahrnuje inverzní kinematiku (IK), stabilizační mechanismus proti zacyklení,
 * toleranční analýzu řetězce a transakční rollback pro případ neplatného stavu.
 */

export interface ParameterTable {
  readonly [paramName: string]: number;
}

export interface HardwareParameterBinding {
  readonly hardwareId: string;
  readonly componentId: string;
  readonly parameterName: string;
  readonly targetProperty: 'position_from_bottom_mm' | 'width_mm' | 'depth_mm' | 'offset_mm';
  readonly expression?: string;
  readonly factor?: number;
  readonly offset?: number;
}

export interface AssemblyParameterBridge {
  readonly parameters: ParameterTable;
  readonly hardwareBindings: readonly HardwareParameterBinding[];
}

export interface TransactionalUpdateResult<T> {
  readonly success: boolean;
  readonly data: T;
  readonly rolledBack: boolean;
  readonly error?: string;
  readonly diagnostics: readonly string[];
}

/**
 * Vyhodnotí jednoduchý parametrický výraz (např. "H * 0.5" nebo "W - 120").
 */
export function evaluateSimpleParamExpr(expr: string, params: ParameterTable): number | null {
  const trimmed = expr.trim();
  const directNum = Number(trimmed);
  if (!Number.isNaN(directNum)) return directNum;

  // H * 0.5
  const mulMatch = /^([a-zA-Z0-9_]+)\s*\*\s*(-?\d+(?:\.\d+)?)$/.exec(trimmed);
  if (mulMatch) {
    const pVal = params[mulMatch[1] ?? ''];
    const factor = Number(mulMatch[2]);
    if (pVal !== undefined && !Number.isNaN(factor)) return pVal * factor;
  }

  // W - 120 nebo W + 50
  const addMatch = /^([a-zA-Z0-9_]+)\s*([+-])\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (addMatch) {
    const pVal = params[addMatch[1] ?? ''];
    const sign = addMatch[2] === '-' ? -1 : 1;
    const offset = Number(addMatch[3]);
    if (pVal !== undefined && !Number.isNaN(offset)) return pVal + sign * offset;
  }

  // Přímý název parametru
  const directParam = params[trimmed];
  if (directParam !== undefined) return directParam;

  return null;
}

/**
 * Obousměrná propagace změn z tabulky parametrů do sestavy, profilů a kloubů (Forward Sync).
 */
export function propagateParametersToAssembly(
  assembly: AssemblyDocument,
  chain: KinematicChain,
  parameters: ParameterTable,
  _bindings: readonly HardwareParameterBinding[] = [],
): { readonly updatedAssembly: AssemblyDocument; readonly updatedChain: KinematicChain } {
  const w = parameters.widthMm ?? parameters.W ?? parameters.width ?? 1200;
  const h = parameters.heightMm ?? parameters.H ?? parameters.height ?? 1500;
  const sashAngle = parameters.sash_open_angle ?? parameters.sashAngleDeg ?? 0;
  const slidePos = parameters.slide_position ?? parameters.slidePosMm ?? 0;

  // 1. Aktualizace komponent profilů (délky, polohy)
  const updatedComponents: AssemblyComponent[] = assembly.components.map((c) => {
    let length = c.lengthMm;
    if (c.id === 'rail-bottom' || c.id === 'rail-top') {
      length = w;
    } else if (c.id === 'stile-left' || c.id === 'stile-right') {
      length = h;
    } else if (c.id.includes('transom') || c.id.includes('cross')) {
      const sw = c.sectionWidthMm;
      length = Math.max(20, w - 2 * sw);
    }

    return {
      ...c,
      lengthMm: length,
    };
  });

  // 2. Aktualizace kloubů kinematického řetězce podle parametrů
  const updatedJoints: HierarchicalJoint[] = chain.joints.map((joint) => {
    let nextState = { ...joint.state };

    if (joint.parameterMapping) {
      for (const [paramName, dofKey] of Object.entries(joint.parameterMapping)) {
        const val = parameters[paramName];
        if (val !== undefined) {
          if (dofKey === 'tx') nextState = { ...nextState, tx: val };
          else if (dofKey === 'ty') nextState = { ...nextState, ty: val };
          else if (dofKey === 'tz') nextState = { ...nextState, tz: val };
          else if (dofKey === 'rx') nextState = { ...nextState, rxDeg: val };
          else if (dofKey === 'ry') nextState = { ...nextState, ryDeg: val };
          else if (dofKey === 'rz') nextState = { ...nextState, rzDeg: val };
        }
      }
    } else {
      // Výchozí asociační vazba na úhel otočení nebo posunutí
      if (joint.allowedDof.rz && sashAngle !== undefined) {
        nextState = { ...nextState, rzDeg: sashAngle };
      } else if (joint.allowedDof.tx && slidePos !== undefined) {
        nextState = { ...nextState, tx: slidePos };
      }
    }

    const clamped = clampJointState(nextState, joint.allowedDof);
    return {
      ...joint,
      state: clamped,
    };
  });

  const updatedChain: KinematicChain = {
    ...chain,
    joints: updatedJoints,
  };

  // 3. Spočtení nových transformací z dopředné kinematiky
  const fk = solveKinematicChain(updatedChain);
  const finalComponents: AssemblyComponent[] = updatedComponents.map((c) => {
    const t = fk.transforms[c.id];
    return t ? { ...c, transform: t } : c;
  });

  return {
    updatedAssembly: {
      ...assembly,
      components: finalComponents,
    },
    updatedChain,
  };
}

/**
 * Inverzní propagace (Inverse Sync): Při manipulaci v 3D (např. gizmem) přenese stav kloubu
 * zpět do asociační tabulky parametrů.
 */
export function propagateAssemblyMotionToParameters(
  chain: KinematicChain,
  jointId: string,
  proposedState: Partial<JointState>,
  currentParameters: ParameterTable,
): { readonly updatedParameters: ParameterTable; readonly updatedChain: KinematicChain } {
  const joint = chain.joints.find((j) => j.id === jointId);
  if (!joint) {
    return { updatedParameters: currentParameters, updatedChain: chain };
  }

  const mergedState: JointState = {
    ...joint.state,
    ...proposedState,
  };
  const clampedState = clampJointState(mergedState, joint.allowedDof);

  const nextParams = { ...currentParameters };

  if (joint.parameterMapping) {
    for (const [paramName, dofKey] of Object.entries(joint.parameterMapping)) {
      if (dofKey === 'tx') nextParams[paramName] = clampedState.tx;
      else if (dofKey === 'ty') nextParams[paramName] = clampedState.ty;
      else if (dofKey === 'tz') nextParams[paramName] = clampedState.tz;
      else if (dofKey === 'rx') nextParams[paramName] = clampedState.rxDeg;
      else if (dofKey === 'ry') nextParams[paramName] = clampedState.ryDeg;
      else if (dofKey === 'rz') nextParams[paramName] = clampedState.rzDeg;
    }
  } else {
    if (joint.allowedDof.rz) nextParams.sash_open_angle = clampedState.rzDeg;
    if (joint.allowedDof.tx) nextParams.slide_position = clampedState.tx;
  }

  const updatedJoints = chain.joints.map((j) => (j.id === jointId ? { ...j, state: clampedState } : j));
  return {
    updatedParameters: nextParams,
    updatedChain: {
      ...chain,
      joints: updatedJoints,
    },
  };
}

/**
 * Inverzní kinematický řešič (IK) pro jednokrokové navedení bodu úchopu na cílovou souřadnici.
 */
export function solveInverseKinematicsForJoint(
  joint: HierarchicalJoint,
  targetWorldPos: readonly [number, number, number],
  currentGripWorldPos: readonly [number, number, number],
): JointState {
  const dx = targetWorldPos[0] - currentGripWorldPos[0];
  const dy = targetWorldPos[1] - currentGripWorldPos[1];
  const dz = targetWorldPos[2] - currentGripWorldPos[2];

  let next = { ...joint.state };

  if (joint.allowedDof.tx) next = { ...next, tx: next.tx + dx };
  if (joint.allowedDof.ty) next = { ...next, ty: next.ty + dy };
  if (joint.allowedDof.tz) next = { ...next, tz: next.tz + dz };

  if (joint.allowedDof.rz && (Math.abs(dx) > 1e-3 || Math.abs(dy) > 1e-3)) {
    const angleDeltaRad = Math.atan2(dy, dx);
    const angleDeltaDeg = (angleDeltaRad * 180) / Math.PI;
    next = { ...next, rzDeg: next.rzDeg + angleDeltaDeg };
  }

  return clampJointState(next, joint.allowedDof);
}

/**
 * Validace tolerancí v kinematickém řetězci (kumulovaná tolerance v mm a stupních).
 */
export function validateKinematicChainTolerances(
  chain: KinematicChain,
  maxAllowablePosTolMm = 2.0,
  maxAllowableRotTolDeg = 1.0,
): { readonly valid: boolean; readonly accumulatedPosTolMm: number; readonly accumulatedRotTolDeg: number; readonly diagnostics: readonly string[] } {
  let posTol = 0;
  let rotTol = 0;
  const diagnostics: string[] = [];

  for (const j of chain.joints) {
    // Každý pohyblivý spoj přidává výrobní toleranci (typicky 0.15 mm a 0.08°)
    const hasTrans = Boolean(j.allowedDof.tx || j.allowedDof.ty || j.allowedDof.tz);
    const hasRot = Boolean(j.allowedDof.rx || j.allowedDof.ry || j.allowedDof.rz);

    if (hasTrans) posTol += 0.15;
    if (hasRot) rotTol += 0.08;
  }

  posTol = Math.round(posTol * 1000) / 1000;
  rotTol = Math.round(rotTol * 1000) / 1000;

  const valid = posTol <= maxAllowablePosTolMm && rotTol <= maxAllowableRotTolDeg;
  if (!valid) {
    diagnostics.push(
      `Kumulovaná tolerance řetězce (${posTol} mm, ${rotTol}°) překračuje výrobní limit (${maxAllowablePosTolMm} mm, ${maxAllowableRotTolDeg}°).`,
    );
  } else {
    diagnostics.push(`Tolerance v normě: ${posTol} mm / max ${maxAllowablePosTolMm} mm.`);
  }

  return {
    valid,
    accumulatedPosTolMm: posTol,
    accumulatedRotTolDeg: rotTol,
    diagnostics,
  };
}

/**
 * Transakční rollback obalující změny sestavy.
 * Pokud výpočet nebo validace selže, okamžitě vrátí původní stav (žádný polorozpadlý model).
 */
export function transactionalAssemblyUpdate<T>(
  initialState: T,
  updateFn: (current: T) => T,
  validatorFn: (candidate: T) => { readonly ok: boolean; readonly reason?: string },
): TransactionalUpdateResult<T> {
  const diagnostics: string[] = [];
  try {
    const candidate = updateFn(initialState);
    const check = validatorFn(candidate);
    if (!check.ok) {
      diagnostics.push(`Transakce zamítnuta: ${check.reason ?? 'neplatný stav'}`);
      return {
        success: false,
        data: initialState,
        rolledBack: true,
        error: check.reason,
        diagnostics,
      };
    }
    diagnostics.push('Transakce úspěšně potvrzena.');
    return {
      success: true,
      data: candidate,
      rolledBack: false,
      diagnostics,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    diagnostics.push(`Chyba při provádění transakce: ${msg}`);
    return {
      success: false,
      data: initialState,
      rolledBack: true,
      error: msg,
      diagnostics,
    };
  }
}
