import {
  parseGCodeToVerificationSteps,
  type NcVerificationStep,
} from './ncDigitalTwinVerifier';

/**
 * Asynchronní worker pipeline pro kontinuální validaci NC/G-kódu v reálném čase
 * proti AABB/BVH obálkám geometrie profilů s kontrolou kompenzace tloušťky laku.
 * Zajišťuje, že dráha nástroje neporuší integritu dílu ani při přidané vrstvě laku.
 */

export interface ProfileBvhEnvelope {
  readonly componentId: string;
  readonly profileCode: string;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  /** Je-li true, dráha nesmí zasahovat do těla pod ochrannou vrstvou laku. */
  readonly protectBodyIntegrity: boolean;
}

export interface ContinuousValidationOptions {
  /** Tloušťka laku v mm (např. 0.08 mm pro 80 µm). */
  readonly coatingThicknessMm: number;
  /** Povolená pracovní hloubka/vnik nástroje na obráběné straně (mm). */
  readonly allowedCutPenetrationMm: number;
  readonly toolRadiusMm: number;
  readonly chunkSize?: number;
  readonly signal?: AbortSignal;
}

export type NcIntegrityViolationKind = 'COATING_GOUGE' | 'PROFILE_BODY_INTRUSION';

export interface NcProfileIntegrityViolation {
  readonly kind: NcIntegrityViolationKind;
  readonly stepId: string;
  readonly componentId: string;
  readonly penetrationMm: number;
  readonly message_cs: string;
}

export interface ContinuousNcBvhReport {
  readonly safe: boolean;
  readonly checkedSteps: number;
  readonly cancelled: boolean;
  readonly violations: readonly NcProfileIntegrityViolation[];
  readonly maxPenetrationMm: number;
}

function pointToBoxDepthMm(
  pt: readonly [number, number, number],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  inflate: number,
): number {
  const dx = Math.min(pt[0] - (min[0] - inflate), max[0] + inflate - pt[0]);
  const dy = Math.min(pt[1] - (min[1] - inflate), max[1] + inflate - pt[1]);
  const dz = Math.min(pt[2] - (min[2] - inflate), max[2] + inflate - pt[2]);
  if (dx < 0 || dy < 0 || dz < 0) return 0;
  return Math.min(dx, dy, dz);
}

/**
 * Kontinuálně a asynchronně ověří NC/G-kód proti BVH obálkám profilů včetně tloušťky laku.
 */
export async function validateNcAgainstProfileBvhAsync(
  gcodeOrSteps: string | readonly NcVerificationStep[],
  envelopes: readonly ProfileBvhEnvelope[],
  options: ContinuousValidationOptions,
): Promise<ContinuousNcBvhReport> {
  const steps =
    typeof gcodeOrSteps === 'string'
      ? parseGCodeToVerificationSteps(gcodeOrSteps)
      : gcodeOrSteps;
  const chunkSize = Math.max(1, options.chunkSize ?? 16);
  const violations: NcProfileIntegrityViolation[] = [];
  let maxPenetrationMm = 0;

  for (let i = 0; i < steps.length; i += 1) {
    if (options.signal?.aborted) {
      return {
        safe: false,
        checkedSteps: i,
        cancelled: true,
        violations,
        maxPenetrationMm,
      };
    }

    const step = steps[i]!;
    const pt: readonly [number, number, number] = [step.x, step.y, step.z];

    for (const env of envelopes) {
      if (!env.protectBodyIntegrity) continue;

      const bodyDepth = pointToBoxDepthMm(pt, env.min, env.max, options.toolRadiusMm);
      const coatedDepth = pointToBoxDepthMm(
        pt,
        env.min,
        env.max,
        options.toolRadiusMm + options.coatingThicknessMm,
      );

      if (coatedDepth > maxPenetrationMm) maxPenetrationMm = coatedDepth;

      if (bodyDepth > options.allowedCutPenetrationMm) {
        violations.push({
          kind: 'PROFILE_BODY_INTRUSION',
          stepId: step.lineOrOpId,
          componentId: env.componentId,
          penetrationMm: Math.round(bodyDepth * 1000) / 1000,
          message_cs: `Dráha "${step.lineOrOpId}" zasahuje ${bodyDepth.toFixed(2)} mm do těla profilu "${env.profileCode}" (limit ${options.allowedCutPenetrationMm} mm).`,
        });
      } else if (
        coatedDepth > options.allowedCutPenetrationMm &&
        coatedDepth <= options.allowedCutPenetrationMm + options.coatingThicknessMm + 0.05
      ) {
        violations.push({
          kind: 'COATING_GOUGE',
          stepId: step.lineOrOpId,
          componentId: env.componentId,
          penetrationMm: Math.round(coatedDepth * 1000) / 1000,
          message_cs: `Dráha "${step.lineOrOpId}" porušuje kompenzovanou vrstvu laku (${options.coatingThicknessMm} mm) u profilu "${env.profileCode}".`,
        });
      }
    }

    if ((i + 1) % chunkSize === 0 && i < steps.length - 1) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }

  return {
    safe: violations.length === 0,
    checkedSteps: steps.length,
    cancelled: false,
    violations,
    maxPenetrationMm: Math.round(maxPenetrationMm * 1000) / 1000,
  };
}
