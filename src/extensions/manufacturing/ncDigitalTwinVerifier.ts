import type { CompensatedToolpathPlan } from './cncToleranceCompensation';
import type { JointToolpathPlan } from './jointToToolpath';

/**
 * Asynchronní systém pro verifikaci NC kódu s digitálním dvojčetem 5-osého CNC stroje.
 * Kontroluje:
 *  - kinematické limity lineárních os (X, Y, Z) a rotačních os (A, C),
 *  - skokovou změnu úhlu rotačních os (ochrana před přetočením/singularitou),
 *  - limity posuvu (F) a otáček vřetene (S),
 *  - kolizi obálky obráběcí hlavy/nástroje s upínacími svěráky (clamping fixtures) a stolem,
 *  - bezpečnou výšku rychloposuvu (G0).
 */

export interface AxisRange {
  readonly min: number;
  readonly max: number;
}

export interface ClampFixtureBox {
  readonly id: string;
  readonly label: string;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface CncMachineDigitalTwinConfig {
  readonly machineName: string;
  readonly xRangeMm: AxisRange;
  readonly yRangeMm: AxisRange;
  readonly zRangeMm: AxisRange;
  readonly aRangeDeg: AxisRange;
  readonly cRangeDeg: AxisRange;
  readonly maxFeedMmMin: number;
  readonly maxSpindleRpm: number;
  /** Maximální povolená změna úhlu A/C v jednom segmentu (ochrana před singularitou). */
  readonly maxRotaryStepDeg: number;
  /** Poloměr vřetenové/obráběcí hlavy pro kolizní kontrolu (mm). */
  readonly headRadiusMm: number;
  /** Bezpečnostní odstup hlavy od svěráků (mm). */
  readonly clampClearanceMm: number;
  /** Minimální bezpečná výška Z pro rychloposuv G0 (mm). */
  readonly safeRapidZMm: number;
  /** Upínací systémy / svěráky / dorazy na pracovním stole. */
  readonly clampingFixtures: readonly ClampFixtureBox[];
}

export const DEFAULT_5AXIS_PROFILE_MACHINE: CncMachineDigitalTwinConfig = {
  machineName: 'Generic 5-Axis Profile Center (Proxy Twin)',
  xRangeMm: { min: -200, max: 6500 },
  yRangeMm: { min: -300, max: 3000 },
  zRangeMm: { min: -120, max: 450 },
  aRangeDeg: { min: -95, max: 95 },
  cRangeDeg: { min: -185, max: 185 },
  maxFeedMmMin: 12000,
  maxSpindleRpm: 24000,
  maxRotaryStepDeg: 110,
  headRadiusMm: 28,
  clampClearanceMm: 5,
  safeRapidZMm: 40,
  clampingFixtures: [],
};

export interface NcVerificationStep {
  readonly lineOrOpId: string;
  readonly kind: 'rapid' | 'plunge' | 'cut' | 'retract';
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly aDeg: number;
  readonly cDeg: number;
  readonly feedMmMin?: number;
  readonly spindleRpm?: number;
}

export type NcViolationCode =
  | 'KINEMATIC_LIMIT_XYZ'
  | 'ROTARY_LIMIT_AC'
  | 'ROTARY_STEP_SINGULARITY'
  | 'FEED_LIMIT_EXCEEDED'
  | 'SPINDLE_LIMIT_EXCEEDED'
  | 'CLAMP_COLLISION'
  | 'RAPID_BELOW_SAFE_Z';

export interface NcVerificationViolation {
  readonly code: NcViolationCode;
  readonly severity: 'error' | 'warning';
  readonly stepId: string;
  readonly message_cs: string;
  readonly position: readonly [number, number, number];
  readonly fixtureId?: string;
}

export interface NcDigitalTwinReport {
  readonly machineName: string;
  readonly safeToRun: boolean;
  readonly checkedStepCount: number;
  readonly interpolatedSampleCount: number;
  readonly violations: readonly NcVerificationViolation[];
  readonly maxObservedFeedMmMin: number;
  readonly maxObservedSpindleRpm: number;
  readonly cancelled: boolean;
  readonly durationMs: number;
}

export interface NcVerifyOptions {
  readonly signal?: AbortSignal;
  readonly sampleSpacingMm?: number;
  readonly chunkSize?: number;
  readonly onProgress?: (progress01: number, checked: number, total: number) => void;
}

function inRange(val: number, range: AxisRange): boolean {
  return val >= range.min - 1e-6 && val <= range.max + 1e-6;
}

function sphereIntersectsBox(
  point: readonly [number, number, number],
  radius: number,
  box: ClampFixtureBox,
): boolean {
  const cx = Math.max(box.min[0], Math.min(point[0], box.max[0]));
  const cy = Math.max(box.min[1], Math.min(point[1], box.max[1]));
  const cz = Math.max(box.min[2], Math.min(point[2], box.max[2]));
  const distSq =
    (point[0] - cx) * (point[0] - cx) +
    (point[1] - cy) * (point[1] - cy) +
    (point[2] - cz) * (point[2] - cz);
  return distSq <= radius * radius;
}

/**
 * Převede textový G-kód na sekvenci kroků pro digitální dvojče stroje.
 */
export function parseGCodeToVerificationSteps(gcode: string): NcVerificationStep[] {
  const lines = gcode.split(/\r?\n/);
  const steps: NcVerificationStep[] = [];
  let x = 0;
  let y = 0;
  let z = 0;
  let a = 0;
  let c = 0;
  let feed: number | undefined;
  let spindle: number | undefined;
  let mode: 'rapid' | 'cut' = 'rapid';

  const extractNum = (line: string, letter: string): number | undefined => {
    const match = new RegExp(`\\b${letter}(-?\\d+(?:\\.\\d+)?)`, 'i').exec(line);
    return match ? Number(match[1]) : undefined;
  };

  lines.forEach((rawLine, idx) => {
    const clean = rawLine.replace(/\(.*?\)|;.*$/g, '').trim();
    if (!clean) return;

    if (/\bG0?0\b/i.test(clean)) mode = 'rapid';
    else if (/\bG0?[123]\b/i.test(clean)) mode = 'cut';

    const nx = extractNum(clean, 'X');
    const ny = extractNum(clean, 'Y');
    const nz = extractNum(clean, 'Z');
    const na = extractNum(clean, 'A');
    const nc = extractNum(clean, 'C');
    const nf = extractNum(clean, 'F');
    const ns = extractNum(clean, 'S');

    if (nx !== undefined) x = nx;
    if (ny !== undefined) y = ny;
    if (nz !== undefined) z = nz;
    if (na !== undefined) a = na;
    if (nc !== undefined) c = nc;
    if (nf !== undefined) feed = nf;
    if (ns !== undefined) spindle = ns;

    if (
      nx !== undefined ||
      ny !== undefined ||
      nz !== undefined ||
      na !== undefined ||
      nc !== undefined
    ) {
      steps.push({
        lineOrOpId: `L${idx + 1}`,
        kind: mode,
        x,
        y,
        z,
        aDeg: a,
        cDeg: c,
        feedMmMin: feed,
        spindleRpm: spindle,
      });
    }
  });

  return steps;
}

/**
 * Převede plán drah nástroje (surový i kompenzovaný) na kroky pro verifikaci.
 */
export function toolpathPlanToVerificationSteps(
  plan: JointToolpathPlan | CompensatedToolpathPlan,
): NcVerificationStep[] {
  const steps: NcVerificationStep[] = [];
  for (const op of plan.operations) {
    op.moves.forEach((m, idx) => {
      steps.push({
        lineOrOpId: `${op.opId}#${idx + 1}`,
        kind: m.kind,
        x: m.x,
        y: m.y,
        z: m.z,
        aDeg: m.aDeg,
        cDeg: m.cDeg,
        feedMmMin: m.feedMmMin,
      });
    });
  }
  return steps;
}

/**
 * Asynchronně ověří sekvenci NC pohybů na digitálním dvojčeti 5-osého stroje.
 * Pravidelně předává řízení event-loopu, aby neblokoval hlavní vlákno UI.
 */
export async function verifyNcWithDigitalTwinAsync(
  steps: readonly NcVerificationStep[],
  machine: CncMachineDigitalTwinConfig = DEFAULT_5AXIS_PROFILE_MACHINE,
  options?: NcVerifyOptions,
): Promise<NcDigitalTwinReport> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const sampleSpacing = Math.max(2, options?.sampleSpacingMm ?? 15);
  const chunkSize = Math.max(1, options?.chunkSize ?? 32);
  const effectiveRadius = machine.headRadiusMm + machine.clampClearanceMm;

  const violations: NcVerificationViolation[] = [];
  let interpolatedSampleCount = 0;
  let maxObservedFeedMmMin = 0;
  let maxObservedSpindleRpm = 0;
  let prev: NcVerificationStep | undefined;

  for (let i = 0; i < steps.length; i += 1) {
    if (options?.signal?.aborted) {
      return {
        machineName: machine.machineName,
        safeToRun: false,
        checkedStepCount: i,
        interpolatedSampleCount,
        violations,
        maxObservedFeedMmMin,
        maxObservedSpindleRpm,
        cancelled: true,
        durationMs: Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) / 100,
      };
    }

    const step = steps[i]!;
    const pos: readonly [number, number, number] = [step.x, step.y, step.z];

    // 1. Lineární kinematické limity
    if (
      !inRange(step.x, machine.xRangeMm) ||
      !inRange(step.y, machine.yRangeMm) ||
      !inRange(step.z, machine.zRangeMm)
    ) {
      violations.push({
        code: 'KINEMATIC_LIMIT_XYZ',
        severity: 'error',
        stepId: step.lineOrOpId,
        message_cs: `Překročen lineární limit stroje v kroku "${step.lineOrOpId}" ([${step.x}, ${step.y}, ${step.z}] mm).`,
        position: pos,
      });
    }

    // 2. Limity rotačních os A / C
    if (!inRange(step.aDeg, machine.aRangeDeg) || !inRange(step.cDeg, machine.cRangeDeg)) {
      violations.push({
        code: 'ROTARY_LIMIT_AC',
        severity: 'error',
        stepId: step.lineOrOpId,
        message_cs: `Překročen limit rotační osy v kroku "${step.lineOrOpId}" (A=${step.aDeg}°, C=${step.cDeg}°).`,
        position: pos,
      });
    }

    // 3. Náhlý skok rotační osy (singularita / přetočení hlavy)
    if (prev) {
      const dA = Math.abs(step.aDeg - prev.aDeg);
      const dC = Math.abs(step.cDeg - prev.cDeg);
      if (dA > machine.maxRotaryStepDeg || dC > machine.maxRotaryStepDeg) {
        violations.push({
          code: 'ROTARY_STEP_SINGULARITY',
          severity: 'warning',
          stepId: step.lineOrOpId,
          message_cs: `Velký rotační skok v kroku "${step.lineOrOpId}" (ΔA=${dA.toFixed(1)}°, ΔC=${dC.toFixed(1)}°).`,
          position: pos,
        });
      }
    }

    // 4. Posuv a otáčky
    if (step.feedMmMin !== undefined) {
      if (step.feedMmMin > maxObservedFeedMmMin) maxObservedFeedMmMin = step.feedMmMin;
      if (step.feedMmMin > machine.maxFeedMmMin) {
        violations.push({
          code: 'FEED_LIMIT_EXCEEDED',
          severity: 'error',
          stepId: step.lineOrOpId,
          message_cs: `Posuv ${step.feedMmMin} mm/min překračuje limit stroje (${machine.maxFeedMmMin} mm/min).`,
          position: pos,
        });
      }
    }
    if (step.spindleRpm !== undefined) {
      if (step.spindleRpm > maxObservedSpindleRpm) maxObservedSpindleRpm = step.spindleRpm;
      if (step.spindleRpm > machine.maxSpindleRpm) {
        violations.push({
          code: 'SPINDLE_LIMIT_EXCEEDED',
          severity: 'error',
          stepId: step.lineOrOpId,
          message_cs: `Otáčky vřetene ${step.spindleRpm} rpm překračují limit (${machine.maxSpindleRpm} rpm).`,
          position: pos,
        });
      }
    }

    // 5. Kontrola bezpečné výšky při rychloposuvu
    if (step.kind === 'rapid' && step.z < machine.safeRapidZMm && machine.clampingFixtures.length > 0) {
      violations.push({
        code: 'RAPID_BELOW_SAFE_Z',
        severity: 'warning',
        stepId: step.lineOrOpId,
        message_cs: `Rychloposuv v kroku "${step.lineOrOpId}" pod bezpečnou výškou Z=${machine.safeRapidZMm} mm (Z=${step.z} mm).`,
        position: pos,
      });
    }

    // 6. Interpolovaná kontrola kolize hlavy se svěrákovými/upínacími systémy
    if (machine.clampingFixtures.length > 0) {
      const startPos: readonly [number, number, number] = prev ? [prev.x, prev.y, prev.z] : pos;
      const dist = Math.hypot(pos[0] - startPos[0], pos[1] - startPos[1], pos[2] - startPos[2]);
      const segments = Math.max(1, Math.ceil(dist / sampleSpacing));
      const reportedFixtures = new Set<string>();

      for (let s = 0; s <= segments; s += 1) {
        const t = segments === 0 ? 1 : s / segments;
        const samplePt: readonly [number, number, number] = [
          startPos[0] + (pos[0] - startPos[0]) * t,
          startPos[1] + (pos[1] - startPos[1]) * t,
          startPos[2] + (pos[2] - startPos[2]) * t,
        ];
        interpolatedSampleCount += 1;

        for (const fixture of machine.clampingFixtures) {
          if (reportedFixtures.has(fixture.id)) continue;
          if (sphereIntersectsBox(samplePt, effectiveRadius, fixture)) {
            reportedFixtures.add(fixture.id);
            violations.push({
              code: 'CLAMP_COLLISION',
              severity: 'error',
              stepId: step.lineOrOpId,
              fixtureId: fixture.id,
              message_cs: `Riziko kolize hlavy s upínacím systémem "${fixture.label}" v kroku "${step.lineOrOpId}" (rezerva ${machine.clampClearanceMm} mm).`,
              position: samplePt,
            });
          }
        }
      }
    }

    prev = step;

    if ((i + 1) % chunkSize === 0 || i === steps.length - 1) {
      options?.onProgress?.((i + 1) / steps.length, i + 1, steps.length);
      if (i < steps.length - 1) {
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    }
  }

  const hasErrors = violations.some((v) => v.severity === 'error');
  const durationMs =
    Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
    100;

  return {
    machineName: machine.machineName,
    safeToRun: !hasErrors,
    checkedStepCount: steps.length,
    interpolatedSampleCount,
    violations,
    maxObservedFeedMmMin,
    maxObservedSpindleRpm,
    cancelled: false,
    durationMs,
  };
}
