import type { BvhAabb } from '../assembly/bvh';
import type { ToolpathPlan } from '../cam';
import type { FiveAxisCncOperationContract } from './fiveAxisNcContract';
import {
  DEFAULT_5AXIS_PROFILE_MACHINE,
  type ClampFixtureBox,
  type CncMachineDigitalTwinConfig,
  type NcVerificationStep,
} from './ncDigitalTwinVerifier';

/**
 * Modul pro multi-osou kolizní detekci v reálném čase vůči digitálnímu dvojčeti
 * 5-osého CNC stroje, včetně detekce singularit (gimbal lock kolem A ≈ 0°)
 * a varování při nebezpečných rychloposuvech (G0).
 *
 * Geometrický model sestavy vřetene v každém interpolovaném podkroku:
 *  - špička nástroje + řezná část (toolRadiusMm, toolGaugeLengthMm),
 *  - upínač / kleština (holderRadiusMm, holderLengthMm),
 *  - naklápěcí vřetenová hlava (headRadiusMm, headLengthMm) orientovaná
 *    podle skutečného vektoru osy nástroje z úhlů (A, C).
 */

export interface SpindleAssemblyEnvelope {
  readonly toolRadiusMm: number;
  readonly toolGaugeLengthMm: number;
  readonly holderRadiusMm: number;
  readonly holderLengthMm: number;
  readonly headRadiusMm: number;
  readonly headLengthMm: number;
  readonly safetyBufferMm: number;
}

export const DEFAULT_SPINDLE_ENVELOPE: SpindleAssemblyEnvelope = {
  toolRadiusMm: 5,
  toolGaugeLengthMm: 45,
  holderRadiusMm: 22,
  holderLengthMm: 55,
  headRadiusMm: 48,
  headLengthMm: 110,
  safetyBufferMm: 4,
};

export interface SingularityGuardConfig {
  /** Kužel kolem A = 0° (pól), kde osa C způsobuje extrémní zrychlení zápěstí (stupně). */
  readonly poleConeDeg: number;
  /** Minimální otočení osy C uvnitř pólového kužele vyvolávající varování singularity (stupně). */
  readonly minPoleCSwingDeg: number;
  /** Limit změny úhlu na jeden segment před hlášením úhlové špičky (stupně). */
  readonly maxSegmentRotaryJumpDeg: number;
  /** Limit úhlové rychlosti vůči lineární dráze (°/mm) pro detekci singularitního přetočení. */
  readonly maxDegPerMmRatio: number;
}

export const DEFAULT_SINGULARITY_CONFIG: SingularityGuardConfig = {
  poleConeDeg: 2.5,
  minPoleCSwingDeg: 18,
  maxSegmentRotaryJumpDeg: 45,
  maxDegPerMmRatio: 8,
};

export interface RapidMoveSafetyConfig {
  /** Minimální bezpečná výška Z pro rychloposuv G0 nad stolem/dílcem (mm). */
  readonly safeRapidZMm: number;
  /** Maximální povolený úhel natočení A/C během rychloposuvu G0 bez výstrahy (stupně). */
  readonly maxRapidRotarySwingDeg: number;
  /** Rozšířená ochranná obálka kolem upínek při rychloposuvu G0 (mm). */
  readonly rapidFixtureMarginMm: number;
  /** Minimální vzdálenost Z pod níž G0 směřující dolů vyvolá varování kolizního přísuvu (mm). */
  readonly minRapidPlungeApproachZMm: number;
}

export const DEFAULT_RAPID_SAFETY_CONFIG: RapidMoveSafetyConfig = {
  safeRapidZMm: 40,
  maxRapidRotarySwingDeg: 25,
  rapidFixtureMarginMm: 12,
  minRapidPlungeApproachZMm: 15,
};

export interface DigitalTwinSceneObstacles {
  readonly machine: CncMachineDigitalTwinConfig;
  readonly worktableTopZMm: number;
  readonly fixtures: readonly ClampFixtureBox[];
  readonly adjacentWorkpieces?: readonly ClampFixtureBox[];
  readonly spindle?: Partial<SpindleAssemblyEnvelope>;
  readonly singularity?: Partial<SingularityGuardConfig>;
  readonly rapidSafety?: Partial<RapidMoveSafetyConfig>;
}

export type MultiAxisHazardCode =
  | 'TOOL_CLAMP_COLLISION'
  | 'HOLDER_CLAMP_COLLISION'
  | 'SPINDLE_HEAD_CLAMP_COLLISION'
  | 'WORKPIECE_COLLISION'
  | 'TABLE_COLLISION'
  | 'SINGULARITY_GIMBAL_LOCK'
  | 'SINGULARITY_ROTARY_SPIKE'
  | 'RAPID_LOW_CLEARANCE'
  | 'RAPID_ROTARY_SWING'
  | 'RAPID_UNSAFE_PLUNGE'
  | 'RAPID_FIXTURE_PROXIMITY'
  | 'AXIS_LIMIT_EXCEEDED';

export interface MultiAxisHazardEvent {
  readonly id: string;
  readonly code: MultiAxisHazardCode;
  readonly category: 'collision' | 'singularity' | 'rapid_warning' | 'axis_limit';
  readonly severity: 'error' | 'warning';
  readonly stepIndex: number;
  readonly stepId: string;
  readonly assemblyPart: 'tool' | 'holder' | 'spindle_head' | 'rotary_wrist' | 'rapid_motion';
  readonly obstacleId?: string;
  readonly obstacleLabel?: string;
  readonly tipPositionMm: readonly [number, number, number];
  readonly aDeg: number;
  readonly cDeg: number;
  readonly clearanceMm: number;
  readonly message_cs: string;
}

export interface MultiAxisCollisionReport {
  readonly machineName: string;
  readonly safeToRun: boolean;
  readonly hasCollisions: boolean;
  readonly hasSingularities: boolean;
  readonly hasRapidWarnings: boolean;
  readonly checkedSteps: number;
  readonly checkedSubSamples: number;
  readonly minObservedClearanceMm: number;
  readonly hazards: readonly MultiAxisHazardEvent[];
  readonly summary_cs: string;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Spočítá jednotkový směrový vektor osy nástroje (od špičky směrem vzhůru do vřetene)
 * pro 5-osou kinematiku hlavy A (náklon kolem X) a C (rotace kolem Z).
 * Při A=0, C=0 směřuje osa nástroje přímo vzhůru [0, 0, +1].
 */
export function computeFiveAxisSpindleVector(
  aDeg: number,
  cDeg: number,
): readonly [number, number, number] {
  const aRad = (aDeg * Math.PI) / 180;
  const cRad = (cDeg * Math.PI) / 180;
  const sinA = Math.sin(aRad);
  const cosA = Math.cos(aRad);
  const sinC = Math.sin(cRad);
  const cosC = Math.cos(cRad);
  const vx = sinA * sinC;
  const vy = -sinA * cosC;
  const vz = cosA;
  const len = Math.hypot(vx, vy, vz) || 1;
  return [vx / len, vy / len, vz / len];
}

/**
 * Minimální vzdálenost úsečky AB od osově zarovnaného kvádru (AABB) mínus poloměr obálky.
 */
export function computeSegmentToBoxClearanceMm(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  radiusMm: number,
  box: ClampFixtureBox,
): number {
  const samples = 5;
  let minCenterDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const x = p0[0] + (p1[0] - p0[0]) * t;
    const y = p0[1] + (p1[1] - p0[1]) * t;
    const z = p0[2] + (p1[2] - p0[2]) * t;
    const cx = Math.max(box.min[0], Math.min(x, box.max[0]));
    const cy = Math.max(box.min[1], Math.min(y, box.max[1]));
    const cz = Math.max(box.min[2], Math.min(z, box.max[2]));
    const d = Math.hypot(x - cx, y - cy, z - cz);
    if (d < minCenterDist) minCenterDist = d;
  }
  return r3(minCenterDist - radiusMm);
}

/**
 * Vytvoří výchozí scénu digitálního dvojčete pro Cortizo profilový rám
 * se svěráky (clamping fixtures) a pracovním stolem.
 */
export function createCortizoTwinObstaclesPreset(
  profileLengthMm = 1200,
  machine: CncMachineDigitalTwinConfig = DEFAULT_5AXIS_PROFILE_MACHINE,
  extraBoxes: readonly { readonly id: string; readonly label: string; readonly aabb: BvhAabb }[] = [],
): DigitalTwinSceneObstacles {
  const clampSpan = Math.max(250, Math.min(profileLengthMm * 0.75, 1100));
  const fixtures: ClampFixtureBox[] = [
    ...machine.clampingFixtures,
    {
      id: 'clamp-left-pneumatic',
      label: 'Levý pneumatický svěrák',
      min: [110, -45, -18],
      max: [195, 55, 58],
    },
    {
      id: 'clamp-right-pneumatic',
      label: 'Pravý pneumatický svěrák',
      min: [clampSpan, -45, -18],
      max: [clampSpan + 85, 55, 58],
    },
    ...extraBoxes.map((b) => ({
      id: b.id,
      label: b.label,
      min: b.aabb.min,
      max: b.aabb.max,
    })),
  ];

  return {
    machine,
    worktableTopZMm: -42,
    fixtures,
    adjacentWorkpieces: [],
  };
}

/**
 * Převede kontrakt 5-osé operace na sekvenci kroků pro multi-osou detekci.
 */
export function fiveAxisOperationToSteps(
  op: FiveAxisCncOperationContract,
): readonly NcVerificationStep[] {
  return op.trajectory.map((pt) => ({
    lineOrOpId: `${op.operationId}#${pt.stepIndex}`,
    kind:
      pt.phase === 'approach' || pt.phase === 'retract'
        ? 'rapid'
        : pt.phase === 'plunge'
          ? 'plunge'
          : 'cut',
    x: pt.xMm,
    y: pt.yMm,
    z: pt.zMm,
    aDeg: pt.aDeg,
    cDeg: pt.cDeg,
    feedMmMin: pt.feedMmMin,
  }));
}

/**
 * Převede 2.5D / 3D `ToolpathPlan` (A=0, C=0) na kroky pro jednotnou kontrolu
 * kolizí vřetene a rychloposuvů v digitálním dvojčeti stroje.
 */
export function legacyToolpathToVerificationSteps(
  plan: ToolpathPlan,
): readonly NcVerificationStep[] {
  return plan.moves.map((m, idx) => ({
    lineOrOpId: `M#${idx + 1}`,
    kind: m.kind,
    x: m.to[0],
    y: m.to[1],
    z: m.to[2],
    aDeg: 0,
    cDeg: 0,
    feedMmMin: m.feedRateMmMin,
  }));
}

/**
 * Vyhodnotí v reálném čase jeden přechod dráhy (`prevStep -> step`) vůči
 * digitálnímu dvojčeti stroje:
 *  - kolize špičky nástroje, upínače a vřetenové hlavy se svěráky/stolem/dílcem,
 *  - singularita v pólu (|A| <= poleConeDeg při otočení C) a rotační špičky,
 *  - bezpečnostní varování pro rychloposuvy G0 (nízké Z, prudký nájezd, rotační švih).
 */
export function evaluateMultiAxisStepRealTime(
  step: NcVerificationStep,
  prevStep: NcVerificationStep | null,
  stepIndex: number,
  scene: DigitalTwinSceneObstacles,
  subSampleSpacingMm = 18,
): {
  readonly hazards: readonly MultiAxisHazardEvent[];
  readonly subSamplesChecked: number;
  readonly minClearanceMm: number;
} {
  const spindle: SpindleAssemblyEnvelope = { ...DEFAULT_SPINDLE_ENVELOPE, ...scene.spindle };
  const sing: SingularityGuardConfig = { ...DEFAULT_SINGULARITY_CONFIG, ...scene.singularity };
  const rapidCfg: RapidMoveSafetyConfig = { ...DEFAULT_RAPID_SAFETY_CONFIG, ...scene.rapidSafety };
  const machine = scene.machine;

  const hazards: MultiAxisHazardEvent[] = [];
  let minClearanceMm = Number.POSITIVE_INFINITY;
  let seq = 0;
  const nextId = (prefix: string) => {
    seq += 1;
    return `${prefix}_${stepIndex}_${seq}`;
  };

  // 1. Kinematické limity 5 os stroje
  if (
    step.x < machine.xRangeMm.min - 1e-6 ||
    step.x > machine.xRangeMm.max + 1e-6 ||
    step.y < machine.yRangeMm.min - 1e-6 ||
    step.y > machine.yRangeMm.max + 1e-6 ||
    step.z < machine.zRangeMm.min - 1e-6 ||
    step.z > machine.zRangeMm.max + 1e-6 ||
    step.aDeg < machine.aRangeDeg.min - 1e-6 ||
    step.aDeg > machine.aRangeDeg.max + 1e-6 ||
    step.cDeg < machine.cRangeDeg.min - 1e-6 ||
    step.cDeg > machine.cRangeDeg.max + 1e-6
  ) {
    hazards.push({
      id: nextId('axis'),
      code: 'AXIS_LIMIT_EXCEEDED',
      category: 'axis_limit',
      severity: 'error',
      stepIndex,
      stepId: step.lineOrOpId,
      assemblyPart: 'rotary_wrist',
      tipPositionMm: [step.x, step.y, step.z],
      aDeg: step.aDeg,
      cDeg: step.cDeg,
      clearanceMm: 0,
      message_cs: `Krok "${step.lineOrOpId}": souřadnice [${r3(step.x)}, ${r3(step.y)}, ${r3(step.z)}] / A=${r3(step.aDeg)}° C=${r3(step.cDeg)}° mimo pracovní obálku stroje.`,
    });
  }

  // 2. Detekce singularit (gimbal lock kolem pólu A ≈ 0° + prudké skoky rotačních os)
  if (prevStep) {
    const dA = Math.abs(step.aDeg - prevStep.aDeg);
    const dC = Math.abs(step.cDeg - prevStep.cDeg);
    const linearDistMm = Math.hypot(
      step.x - prevStep.x,
      step.y - prevStep.y,
      step.z - prevStep.z,
    );
    const nearPole =
      Math.abs(step.aDeg) <= sing.poleConeDeg || Math.abs(prevStep.aDeg) <= sing.poleConeDeg;

    if (nearPole && dC >= sing.minPoleCSwingDeg) {
      hazards.push({
        id: nextId('sing_pole'),
        code: 'SINGULARITY_GIMBAL_LOCK',
        category: 'singularity',
        severity: 'error',
        stepIndex,
        stepId: step.lineOrOpId,
        assemblyPart: 'rotary_wrist',
        tipPositionMm: [step.x, step.y, step.z],
        aDeg: step.aDeg,
        cDeg: step.cDeg,
        clearanceMm: 0,
        message_cs: `Singularita 5-osé hlavy (gimbal lock) v kroku "${step.lineOrOpId}": A=${r3(step.aDeg)}° je v kuželu pólu ±${sing.poleConeDeg}° při rotaci ΔC=${r3(dC)}°.`,
      });
    } else if (
      Math.max(dA, dC) > sing.maxSegmentRotaryJumpDeg ||
      (linearDistMm > 0.5 && Math.max(dA, dC) / linearDistMm > sing.maxDegPerMmRatio)
    ) {
      hazards.push({
        id: nextId('sing_spike'),
        code: 'SINGULARITY_ROTARY_SPIKE',
        category: 'singularity',
        severity: 'warning',
        stepIndex,
        stepId: step.lineOrOpId,
        assemblyPart: 'rotary_wrist',
        tipPositionMm: [step.x, step.y, step.z],
        aDeg: step.aDeg,
        cDeg: step.cDeg,
        clearanceMm: 0,
        message_cs: `Prudké přetočení rotačních os v kroku "${step.lineOrOpId}" (ΔA=${r3(dA)}°, ΔC=${r3(dC)}° na ${r3(linearDistMm)} mm).`,
      });
    }

    // 3. Kontroly bezpečnosti rychloposuvu G0
    if (step.kind === 'rapid') {
      const minZ = Math.min(prevStep.z, step.z);
      if (minZ < rapidCfg.safeRapidZMm && scene.fixtures.length > 0) {
        hazards.push({
          id: nextId('rapid_z'),
          code: 'RAPID_LOW_CLEARANCE',
          category: 'rapid_warning',
          severity: 'warning',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart: 'rapid_motion',
          tipPositionMm: [step.x, step.y, step.z],
          aDeg: step.aDeg,
          cDeg: step.cDeg,
          clearanceMm: r3(minZ - rapidCfg.safeRapidZMm),
          message_cs: `Rychloposuv G0 v kroku "${step.lineOrOpId}" klesá na Z=${r3(minZ)} mm pod bezpečnou rovinu Z=${rapidCfg.safeRapidZMm} mm.`,
        });
      }

      if (Math.max(dA, dC) > rapidCfg.maxRapidRotarySwingDeg) {
        hazards.push({
          id: nextId('rapid_rot'),
          code: 'RAPID_ROTARY_SWING',
          category: 'rapid_warning',
          severity: 'warning',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart: 'rapid_motion',
          tipPositionMm: [step.x, step.y, step.z],
          aDeg: step.aDeg,
          cDeg: step.cDeg,
          clearanceMm: 0,
          message_cs: `Rychloposuv G0 s velkou simultánní rotací v kroku "${step.lineOrOpId}" (ΔA=${r3(dA)}°, ΔC=${r3(dC)}° > ${rapidCfg.maxRapidRotarySwingDeg}°).`,
        });
      }

      const dz = step.z - prevStep.z;
      const horizontalDist = Math.hypot(step.x - prevStep.x, step.y - prevStep.y);
      if (dz < -5 && step.z < rapidCfg.minRapidPlungeApproachZMm && horizontalDist < 2) {
        hazards.push({
          id: nextId('rapid_plunge'),
          code: 'RAPID_UNSAFE_PLUNGE',
          category: 'rapid_warning',
          severity: 'error',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart: 'rapid_motion',
          tipPositionMm: [step.x, step.y, step.z],
          aDeg: step.aDeg,
          cDeg: step.cDeg,
          clearanceMm: r3(step.z),
          message_cs: `Nebezpečný vertikální přísuv rychloposuvem G0 do Z=${r3(step.z)} mm v kroku "${step.lineOrOpId}" — přepněte na G1.`,
        });
      }
    }
  } else if (step.kind === 'rapid' && step.z < rapidCfg.safeRapidZMm && scene.fixtures.length > 0) {
    hazards.push({
      id: nextId('rapid_init'),
      code: 'RAPID_LOW_CLEARANCE',
      category: 'rapid_warning',
      severity: 'warning',
      stepIndex,
      stepId: step.lineOrOpId,
      assemblyPart: 'rapid_motion',
      tipPositionMm: [step.x, step.y, step.z],
      aDeg: step.aDeg,
      cDeg: step.cDeg,
      clearanceMm: r3(step.z - rapidCfg.safeRapidZMm),
      message_cs: `Počáteční rychloposuv G0 v kroku "${step.lineOrOpId}" na Z=${r3(step.z)} mm pod bezpečnou výškou ${rapidCfg.safeRapidZMm} mm.`,
    });
  }

  // 4. Interpolovaná geometrická kontrola kolize celé sestavy (nástroj + upínač + hlava)
  const start = prevStep ?? step;
  const dist = Math.hypot(step.x - start.x, step.y - start.y, step.z - start.z);
  const rotDiff = Math.max(Math.abs(step.aDeg - start.aDeg), Math.abs(step.cDeg - start.cDeg));
  const subSamples = Math.max(
    1,
    Math.ceil(dist / Math.max(4, subSampleSpacingMm)),
    Math.ceil(rotDiff / 6),
  );

  const reportedFixtureCollision = new Set<string>();
  const reportedProximity = new Set<string>();
  let tableCollisionReported = false;

  for (let s = 0; s <= subSamples; s += 1) {
    const t = subSamples === 0 ? 1 : s / subSamples;
    const tx = start.x + (step.x - start.x) * t;
    const ty = start.y + (step.y - start.y) * t;
    const tz = start.z + (step.z - start.z) * t;
    const ta = start.aDeg + (step.aDeg - start.aDeg) * t;
    const tc = start.cDeg + (step.cDeg - start.cDeg) * t;

    const dir = computeFiveAxisSpindleVector(ta, tc);
    const tip: readonly [number, number, number] = [tx, ty, tz];
    const toolEnd: readonly [number, number, number] = [
      tx + dir[0] * spindle.toolGaugeLengthMm,
      ty + dir[1] * spindle.toolGaugeLengthMm,
      tz + dir[2] * spindle.toolGaugeLengthMm,
    ];
    const holderEnd: readonly [number, number, number] = [
      toolEnd[0] + dir[0] * spindle.holderLengthMm,
      toolEnd[1] + dir[1] * spindle.holderLengthMm,
      toolEnd[2] + dir[2] * spindle.holderLengthMm,
    ];
    const headEnd: readonly [number, number, number] = [
      holderEnd[0] + dir[0] * spindle.headLengthMm,
      holderEnd[1] + dir[1] * spindle.headLengthMm,
      holderEnd[2] + dir[2] * spindle.headLengthMm,
    ];

    // Kontrola vůči pracovnímu stolu
    if (!tableCollisionReported) {
      const lowestZ = Math.min(tip[2], toolEnd[2], holderEnd[2]);
      const tableClearance = r3(lowestZ - scene.worktableTopZMm);
      if (tableClearance < minClearanceMm) minClearanceMm = tableClearance;
      if (tableClearance < 0) {
        tableCollisionReported = true;
        hazards.push({
          id: nextId('table'),
          code: 'TABLE_COLLISION',
          category: 'collision',
          severity: 'error',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart: 'tool',
          tipPositionMm: [r3(tx), r3(ty), r3(tz)],
          aDeg: r3(ta),
          cDeg: r3(tc),
          clearanceMm: tableClearance,
          message_cs: `Kolize se stolem stroje (Z=${scene.worktableTopZMm} mm) v kroku "${step.lineOrOpId}" (přesah ${Math.abs(tableClearance)} mm).`,
        });
      }
    }

    // Kontrola vůči upínkám a svěrákům
    for (const fixture of scene.fixtures) {
      const toolCl = computeSegmentToBoxClearanceMm(
        tip,
        toolEnd,
        spindle.toolRadiusMm + spindle.safetyBufferMm,
        fixture,
      );
      const holderCl = computeSegmentToBoxClearanceMm(
        toolEnd,
        holderEnd,
        spindle.holderRadiusMm + spindle.safetyBufferMm,
        fixture,
      );
      const headCl = computeSegmentToBoxClearanceMm(
        holderEnd,
        headEnd,
        spindle.headRadiusMm + spindle.safetyBufferMm,
        fixture,
      );

      const worst = Math.min(toolCl, holderCl, headCl);
      if (worst < minClearanceMm) minClearanceMm = worst;

      if (worst <= 0 && !reportedFixtureCollision.has(fixture.id)) {
        reportedFixtureCollision.add(fixture.id);
        const code: MultiAxisHazardCode =
          headCl <= 0
            ? 'SPINDLE_HEAD_CLAMP_COLLISION'
            : holderCl <= 0
              ? 'HOLDER_CLAMP_COLLISION'
              : 'TOOL_CLAMP_COLLISION';
        const assemblyPart =
          headCl <= 0 ? 'spindle_head' : holderCl <= 0 ? 'holder' : 'tool';
        hazards.push({
          id: nextId('clamp_hit'),
          code,
          category: 'collision',
          severity: 'error',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart,
          obstacleId: fixture.id,
          obstacleLabel: fixture.label,
          tipPositionMm: [r3(tx), r3(ty), r3(tz)],
          aDeg: r3(ta),
          cDeg: r3(tc),
          clearanceMm: r3(worst),
          message_cs: `Kolize (${assemblyPart}) s upínacím prvkem "${fixture.label}" v kroku "${step.lineOrOpId}" při A=${r3(ta)}°, C=${r3(tc)}° (vůle ${r3(worst)} mm).`,
        });
      } else if (
        step.kind === 'rapid' &&
        worst > 0 &&
        worst < rapidCfg.rapidFixtureMarginMm &&
        !reportedProximity.has(fixture.id)
      ) {
        reportedProximity.add(fixture.id);
        hazards.push({
          id: nextId('rapid_prox'),
          code: 'RAPID_FIXTURE_PROXIMITY',
          category: 'rapid_warning',
          severity: 'warning',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart: 'rapid_motion',
          obstacleId: fixture.id,
          obstacleLabel: fixture.label,
          tipPositionMm: [r3(tx), r3(ty), r3(tz)],
          aDeg: r3(ta),
          cDeg: r3(tc),
          clearanceMm: r3(worst),
          message_cs: `Těsný průlet rychloposuvem G0 kolem "${fixture.label}" v kroku "${step.lineOrOpId}" (vůle jen ${r3(worst)} mm < ${rapidCfg.rapidFixtureMarginMm} mm).`,
        });
      }
    }

    // Kontrola vůči sousedním dílcům/profilům
    for (const wp of scene.adjacentWorkpieces ?? []) {
      const wpCl = computeSegmentToBoxClearanceMm(
        toolEnd,
        headEnd,
        spindle.headRadiusMm + spindle.safetyBufferMm,
        wp,
      );
      if (wpCl < minClearanceMm) minClearanceMm = wpCl;
      if (wpCl <= 0 && !reportedFixtureCollision.has(wp.id)) {
        reportedFixtureCollision.add(wp.id);
        hazards.push({
          id: nextId('wp_hit'),
          code: 'WORKPIECE_COLLISION',
          category: 'collision',
          severity: 'error',
          stepIndex,
          stepId: step.lineOrOpId,
          assemblyPart: 'spindle_head',
          obstacleId: wp.id,
          obstacleLabel: wp.label,
          tipPositionMm: [r3(tx), r3(ty), r3(tz)],
          aDeg: r3(ta),
          cDeg: r3(tc),
          clearanceMm: r3(wpCl),
          message_cs: `Kolize vřetenové hlavy/upínače se sousedním dílcem "${wp.label}" v kroku "${step.lineOrOpId}".`,
        });
      }
    }
  }

  return {
    hazards,
    subSamplesChecked: subSamples + 1,
    minClearanceMm: Number.isFinite(minClearanceMm) ? r3(minClearanceMm) : 999,
  };
}

/**
 * Provede kompletní multi-osou bezpečnostní kontrolu dráhy nástroje v digitálním
 * dvojčeti 5-osého stroje (kolize + singularity + rychloposuvy).
 */
export function runMultiAxisDigitalTwinCheck(
  steps: readonly NcVerificationStep[],
  scene: DigitalTwinSceneObstacles = createCortizoTwinObstaclesPreset(),
  subSampleSpacingMm = 18,
): MultiAxisCollisionReport {
  const allHazards: MultiAxisHazardEvent[] = [];
  let checkedSubSamples = 0;
  let minObservedClearanceMm = Number.POSITIVE_INFINITY;

  for (let i = 0; i < steps.length; i += 1) {
    const res = evaluateMultiAxisStepRealTime(
      steps[i]!,
      i > 0 ? steps[i - 1]! : null,
      i,
      scene,
      subSampleSpacingMm,
    );
    checkedSubSamples += res.subSamplesChecked;
    if (res.minClearanceMm < minObservedClearanceMm) {
      minObservedClearanceMm = res.minClearanceMm;
    }
    allHazards.push(...res.hazards);
  }

  const hasCollisions = allHazards.some((h) => h.category === 'collision');
  const hasSingularities = allHazards.some((h) => h.category === 'singularity');
  const hasRapidWarnings = allHazards.some((h) => h.category === 'rapid_warning');
  const hasErrors = allHazards.some((h) => h.severity === 'error');
  const minClear = Number.isFinite(minObservedClearanceMm) ? r3(minObservedClearanceMm) : 999;

  const summary_cs = hasErrors
    ? `Kontrola digitálního dvojčete zablokovala dráhu: ${allHazards.filter((h) => h.severity === 'error').length} kritických chyb (kolize=${String(hasCollisions)}, singularita=${String(hasSingularities)}).`
    : allHazards.length > 0
      ? `Dráha průchozí s ${allHazards.length} varováními (rychloposuv=${String(hasRapidWarnings)}, min. vůle ${minClear} mm).`
      : `Multi-osá kontrola bez kolizí a singularit (${steps.length} kroků, ${checkedSubSamples} podvzorků, min. vůle ${minClear} mm).`;

  return {
    machineName: scene.machine.machineName,
    safeToRun: !hasErrors,
    hasCollisions,
    hasSingularities,
    hasRapidWarnings,
    checkedSteps: steps.length,
    checkedSubSamples,
    minObservedClearanceMm: minClear,
    hazards: allHazards,
    summary_cs,
  };
}
