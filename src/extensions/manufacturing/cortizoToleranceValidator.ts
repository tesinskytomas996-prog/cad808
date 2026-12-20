import type { AssemblyDocument } from '../assembly/schema';
import type { MiterJointCutRecord } from './miterCutGenerator';

/**
 * Real-time validátor tolerancí a geometrické správnosti spojů podle specifikace Cortizo.
 * Výchozí hodnoty vycházejí z `profile_pipeline/config/tolerances.yaml` (ČSN EN 12020-2)
 * a z obecných výrobních limitů profilových systémů; přesné katalogové meze jsou označeny
 * příznakem `verifiedFromCatalog` (u pilotních systémů bez PDF katalogu je `false`).
 */

export interface CortizoSystemToleranceSpec {
  readonly systemCode: string;
  readonly verifiedFromCatalog: boolean;
  readonly sourceNote_cs: string;
  /** Povolená úhlová odchylka pokosového nebo T-spoje (°). */
  readonly maxAngleDeviationDeg: number;
  /** Povolená mezera / přesah v uzlu spoje (mm). */
  readonly maxJointGapMm: number;
  /** Povolená nesouosost tepelného mostu (polyamidového pásku) (mm). */
  readonly maxThermalBreakMismatchMm: number;
  /** Povolená odchylka rozměru / hloubky profilu (mm) — dle tolerances.yaml: 0.5 mm. */
  readonly depthDeviationMm: number;
  /** Povolená odchylka délky řezu (mm). */
  readonly maxCutLengthDeviationMm: number;
  /** Povolená odchylka hmotnosti (%) — dle tolerances.yaml / ČSN EN 12020-2: 3.0 %. */
  readonly weightDeviationPct: number;
  /** Minimální délka profilu pro bezpečné upnutí na pile (mm). */
  readonly minClampLengthMm: number;
  /** Maximální délka surové tyče (mm). */
  readonly maxBarLengthMm: number;
}

const UNVERIFIED_NOTE =
  'Výchozí normová tolerance (ČSN EN 12020-2 / tolerances.yaml) — čeká na ověření proti PDF katalogu Cortizo.';

export const CORTIZO_TOLERANCE_SPECS: Readonly<Record<string, CortizoSystemToleranceSpec>> = {
  'COR 2000': {
    systemCode: 'COR 2000',
    verifiedFromCatalog: false,
    sourceNote_cs: UNVERIFIED_NOTE,
    maxAngleDeviationDeg: 0.35,
    maxJointGapMm: 0.4,
    maxThermalBreakMismatchMm: 0.5,
    depthDeviationMm: 0.5,
    maxCutLengthDeviationMm: 0.5,
    weightDeviationPct: 3.0,
    minClampLengthMm: 220,
    maxBarLengthMm: 6500,
  },
  'COR 60': {
    systemCode: 'COR 60',
    verifiedFromCatalog: false,
    sourceNote_cs: UNVERIFIED_NOTE,
    maxAngleDeviationDeg: 0.25,
    maxJointGapMm: 0.3,
    maxThermalBreakMismatchMm: 0.4,
    depthDeviationMm: 0.5,
    maxCutLengthDeviationMm: 0.4,
    weightDeviationPct: 3.0,
    minClampLengthMm: 220,
    maxBarLengthMm: 6500,
  },
  'COR 70 Evolution': {
    systemCode: 'COR 70 Evolution',
    verifiedFromCatalog: false,
    sourceNote_cs: UNVERIFIED_NOTE,
    maxAngleDeviationDeg: 0.2,
    maxJointGapMm: 0.25,
    maxThermalBreakMismatchMm: 0.3,
    depthDeviationMm: 0.5,
    maxCutLengthDeviationMm: 0.3,
    weightDeviationPct: 3.0,
    minClampLengthMm: 220,
    maxBarLengthMm: 6500,
  },
  'COR 4200 Sliding': {
    systemCode: 'COR 4200 Sliding',
    verifiedFromCatalog: false,
    sourceNote_cs: UNVERIFIED_NOTE,
    maxAngleDeviationDeg: 0.3,
    maxJointGapMm: 0.35,
    maxThermalBreakMismatchMm: 0.45,
    depthDeviationMm: 0.5,
    maxCutLengthDeviationMm: 0.5,
    weightDeviationPct: 3.0,
    minClampLengthMm: 240,
    maxBarLengthMm: 6500,
  },
  'COR 4600': {
    systemCode: 'COR 4600',
    verifiedFromCatalog: false,
    sourceNote_cs: UNVERIFIED_NOTE,
    maxAngleDeviationDeg: 0.2,
    maxJointGapMm: 0.25,
    maxThermalBreakMismatchMm: 0.3,
    depthDeviationMm: 0.5,
    maxCutLengthDeviationMm: 0.3,
    weightDeviationPct: 3.0,
    minClampLengthMm: 240,
    maxBarLengthMm: 6500,
  },
};

export interface ToleranceCheckObservation {
  readonly jointId: string;
  readonly measuredAngleDeg: number;
  readonly expectedAngleDeg: number;
  readonly measuredGapMm?: number;
  readonly thermalBreakMismatchMm?: number;
  readonly measuredCutLengthDeviationMm?: number;
}

export interface ToleranceViolation {
  readonly code:
    | 'E_TOL_ANGLE'
    | 'E_TOL_GAP'
    | 'E_TOL_THERMAL_BREAK'
    | 'E_TOL_CUT_LENGTH'
    | 'E_TOL_BAR_LENGTH'
    | 'W_TOL_MIN_CLAMP'
    | 'W_TOL_UNVERIFIED_SPEC';
  readonly severity: 'error' | 'warning';
  readonly targetId: string;
  readonly measured: number;
  readonly limit: number;
  readonly unit: 'deg' | 'mm';
  readonly message_cs: string;
}

export interface CortizoToleranceReport {
  readonly valid: boolean;
  readonly status: 'pass' | 'warning' | 'fail';
  readonly systemCode: string;
  readonly verifiedFromCatalog: boolean;
  readonly spec: CortizoSystemToleranceSpec;
  readonly checkedJointsCount: number;
  readonly checkedComponentsCount: number;
  readonly violations: readonly ToleranceViolation[];
}

export function getCortizoToleranceSpec(systemCode: string): CortizoSystemToleranceSpec {
  const normalized = systemCode.trim().toLowerCase();
  for (const [key, spec] of Object.entries(CORTIZO_TOLERANCE_SPECS)) {
    if (key.toLowerCase() === normalized) return spec;
  }
  if (normalized.includes('70')) return CORTIZO_TOLERANCE_SPECS['COR 70 Evolution']!;
  if (normalized.includes('2000')) return CORTIZO_TOLERANCE_SPECS['COR 2000']!;
  if (normalized.includes('4200')) return CORTIZO_TOLERANCE_SPECS['COR 4200 Sliding']!;
  if (normalized.includes('4600')) return CORTIZO_TOLERANCE_SPECS['COR 4600']!;
  return CORTIZO_TOLERANCE_SPECS['COR 60']!;
}

/**
 * Validuje geometrickou správnost spojů a délek profilů sestavy vůči specifikaci Cortizo.
 */
export function validateCortizoTolerances(
  assembly: AssemblyDocument,
  systemCode: string,
  options?: {
    readonly observations?: readonly ToleranceCheckObservation[];
    readonly generatedJoints?: readonly MiterJointCutRecord[];
  },
): CortizoToleranceReport {
  const spec = getCortizoToleranceSpec(systemCode);
  const violations: ToleranceViolation[] = [];

  if (!spec.verifiedFromCatalog) {
    violations.push({
      code: 'W_TOL_UNVERIFIED_SPEC',
      severity: 'warning',
      targetId: spec.systemCode,
      measured: 0,
      limit: 0,
      unit: 'mm',
      message_cs: spec.sourceNote_cs,
    });
  }

  // 1. Kontrola délek komponent proti limitům surových tyčí a upínání
  for (const comp of assembly.components) {
    if (comp.lengthMm > spec.maxBarLengthMm) {
      violations.push({
        code: 'E_TOL_BAR_LENGTH',
        severity: 'error',
        targetId: comp.id,
        measured: comp.lengthMm,
        limit: spec.maxBarLengthMm,
        unit: 'mm',
        message_cs: `Komponenta "${comp.id}" (${comp.lengthMm} mm) překračuje maximální délku tyče ${spec.maxBarLengthMm} mm (${spec.systemCode}).`,
      });
    } else if (comp.lengthMm < spec.minClampLengthMm) {
      violations.push({
        code: 'W_TOL_MIN_CLAMP',
        severity: 'warning',
        targetId: comp.id,
        measured: comp.lengthMm,
        limit: spec.minClampLengthMm,
        unit: 'mm',
        message_cs: `Komponenta "${comp.id}" (${comp.lengthMm} mm) je pod minimem bezpečného upnutí ${spec.minClampLengthMm} mm.`,
      });
    }
  }

  let checkedJointsCount = 0;

  // 2. Kontrola explicitních měřených tolerancí spojů
  for (const obs of options?.observations ?? []) {
    checkedJointsCount += 1;
    const angleDiff = Math.abs(obs.measuredAngleDeg - obs.expectedAngleDeg);
    if (angleDiff > spec.maxAngleDeviationDeg) {
      violations.push({
        code: 'E_TOL_ANGLE',
        severity: 'error',
        targetId: obs.jointId,
        measured: Math.round(angleDiff * 1000) / 1000,
        limit: spec.maxAngleDeviationDeg,
        unit: 'deg',
        message_cs: `Spoj "${obs.jointId}": úhlová odchylka ${angleDiff.toFixed(2)}° překračuje toleranci ±${spec.maxAngleDeviationDeg}° (${spec.systemCode}).`,
      });
    }

    if (obs.measuredGapMm !== undefined && Math.abs(obs.measuredGapMm) > spec.maxJointGapMm) {
      violations.push({
        code: 'E_TOL_GAP',
        severity: 'error',
        targetId: obs.jointId,
        measured: Math.round(Math.abs(obs.measuredGapMm) * 1000) / 1000,
        limit: spec.maxJointGapMm,
        unit: 'mm',
        message_cs: `Spoj "${obs.jointId}": mezera ${Math.abs(obs.measuredGapMm).toFixed(2)} mm překračuje limit ${spec.maxJointGapMm} mm.`,
      });
    }

    if (
      obs.thermalBreakMismatchMm !== undefined &&
      Math.abs(obs.thermalBreakMismatchMm) > spec.maxThermalBreakMismatchMm
    ) {
      violations.push({
        code: 'E_TOL_THERMAL_BREAK',
        severity: 'error',
        targetId: obs.jointId,
        measured: Math.round(Math.abs(obs.thermalBreakMismatchMm) * 1000) / 1000,
        limit: spec.maxThermalBreakMismatchMm,
        unit: 'mm',
        message_cs: `Spoj "${obs.jointId}": nesouosost tepelného mostu ${Math.abs(obs.thermalBreakMismatchMm).toFixed(2)} mm překračuje limit ${spec.maxThermalBreakMismatchMm} mm.`,
      });
    }

    if (
      obs.measuredCutLengthDeviationMm !== undefined &&
      Math.abs(obs.measuredCutLengthDeviationMm) > spec.maxCutLengthDeviationMm
    ) {
      violations.push({
        code: 'E_TOL_CUT_LENGTH',
        severity: 'error',
        targetId: obs.jointId,
        measured: Math.round(Math.abs(obs.measuredCutLengthDeviationMm) * 1000) / 1000,
        limit: spec.maxCutLengthDeviationMm,
        unit: 'mm',
        message_cs: `Spoj "${obs.jointId}": délková odchylka řezu ${Math.abs(obs.measuredCutLengthDeviationMm).toFixed(2)} mm překračuje limit ±${spec.maxCutLengthDeviationMm} mm.`,
      });
    }
  }

  // 3. Kontrola vygenerovaných pokosových uzlů (pokud byly předány)
  for (const joint of options?.generatedJoints ?? []) {
    checkedJointsCount += 1;
    if (!joint.geometry.valid) {
      violations.push({
        code: 'E_TOL_ANGLE',
        severity: 'error',
        targetId: joint.nodeId,
        measured: joint.geometry.intersectionAngleDeg,
        limit: 179,
        unit: 'deg',
        message_cs: `Uzel "${joint.nodeId}": ${joint.geometry.error ?? 'Neplatný úhel pokosu.'}`,
      });
    }
  }

  const hasErrors = violations.some((v) => v.severity === 'error');
  const hasWarnings = violations.some((v) => v.severity === 'warning');
  const status: CortizoToleranceReport['status'] = hasErrors
    ? 'fail'
    : hasWarnings
      ? 'warning'
      : 'pass';

  return {
    valid: !hasErrors,
    status,
    systemCode: spec.systemCode,
    verifiedFromCatalog: spec.verifiedFromCatalog,
    spec,
    checkedJointsCount,
    checkedComponentsCount: assembly.components.length,
    violations,
  };
}
