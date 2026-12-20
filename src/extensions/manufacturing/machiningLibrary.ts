import {
  generateDrillToolpath,
  generatePocketToolpath,
  type ToolpathPlan,
  type UserCuttingParams,
} from '../cam/toolpath2d';

/**
 * Knihovna obráběcích prvků profilu (data), polotovar/upnutí a validace limitů stroje (KROK 12).
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Validace kolize nástroje s upínači (`ToolClampCollisionCheckContract`) je POUZE kontrakt (`implemented: false`).
 * - Veškeré řezné parametry zadává výhradně uživatel (žádné ověřené předvolby).
 */

export interface MachiningStockAndClamps {
  readonly stockProfileCode: string;
  readonly stockLengthMm: number;
  readonly zeroPointMm: readonly [number, number, number];
  readonly clampZonesXMm: readonly (readonly [number, number])[];
  readonly safeZMm: number;
}

export interface ProfileMachiningFeature {
  readonly id: string;
  readonly kind: 'drainage-slot' | 'lock-pocket' | 'hardware-hole';
  readonly name: string;
  readonly persistentFaceId: string;
  readonly localOriginMm: readonly [number, number];
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly diameterMm?: number;
  readonly depthMm: number;
  readonly throughHole?: boolean;
  readonly peckDrill?: boolean;
}

export const PROFILE_MACHINING_LIBRARY: readonly ProfileMachiningFeature[] = [
  {
    id: 'feat-drainage-1',
    kind: 'drainage-slot',
    name: 'Odvodňovací drážka 25×5 mm',
    persistentFaceId: 'frame:face:outer-bottom',
    localOriginMm: [80, 12],
    widthMm: 25,
    heightMm: 5,
    depthMm: 4,
  },
  {
    id: 'feat-lock-pocket',
    kind: 'lock-pocket',
    name: 'Kapsa pro zámek 60×22 mm',
    persistentFaceId: 'stile:face:inner-edge',
    localOriginMm: [950, 10],
    widthMm: 60,
    heightMm: 22,
    depthMm: 14,
  },
  {
    id: 'feat-hinge-hole',
    kind: 'hardware-hole',
    name: 'Otvor pro kování Ø6 mm',
    persistentFaceId: 'stile:face:outer-edge',
    localOriginMm: [150, 20],
    diameterMm: 6,
    depthMm: 8,
    throughHole: false,
    peckDrill: true,
  },
];

export interface MachineAxisLimits {
  readonly maxXMm: number;
  readonly maxYMm: number;
  readonly maxZMm: number;
  readonly maxRpm: number;
  readonly maxFeedMmMin: number;
}

export interface MachineLimitCheckResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

export function validateToolpathAgainstMachineLimits(
  plan: ToolpathPlan,
  limits: MachineAxisLimits,
): MachineLimitCheckResult {
  const violations: string[] = [];
  if (plan.params.spindleRpm > limits.maxRpm) {
    violations.push(`Otáčky ${plan.params.spindleRpm} překračují limit stroje ${limits.maxRpm} ot/min.`);
  }
  if (plan.params.cutFeedMmMin > limits.maxFeedMmMin) {
    violations.push(`Posuv ${plan.params.cutFeedMmMin} překračuje limit stroje ${limits.maxFeedMmMin} mm/min.`);
  }
  const spanX = plan.stats.bounds.max[0] - plan.stats.bounds.min[0];
  const spanY = plan.stats.bounds.max[1] - plan.stats.bounds.min[1];
  const spanZ = plan.stats.bounds.max[2] - plan.stats.bounds.min[2];
  if (spanX > limits.maxXMm) violations.push(`Rozsah X (${spanX.toFixed(1)} mm) překračuje ${limits.maxXMm} mm.`);
  if (spanY > limits.maxYMm) violations.push(`Rozsah Y (${spanY.toFixed(1)} mm) překračuje ${limits.maxYMm} mm.`);
  if (spanZ > limits.maxZMm) violations.push(`Rozsah Z (${spanZ.toFixed(1)} mm) překračuje ${limits.maxZMm} mm.`);
  return { ok: violations.length === 0, violations };
}

/**
 * POUZE KONTRAKT: Kolize nástroje s upínači (zatím bez 3D B-Rep kontroly).
 */
export interface ToolClampCollisionCheckContract {
  readonly implemented: false;
  check(
    plan: ToolpathPlan,
    stock: MachiningStockAndClamps,
  ): Promise<{ readonly hasCollision: boolean; readonly note: string }>;
}

/**
 * Vygeneruje 2D CAM dráhu pro obráběcí prvek z knihovny.
 */
export function buildToolpathForProfileFeature(
  feature: ProfileMachiningFeature,
  params: UserCuttingParams,
  stepOverRatio = 0.45,
): ToolpathPlan {
  if (feature.kind === 'hardware-hole') {
    return generateDrillToolpath({
      name: feature.name,
      holes: [feature.localOriginMm],
      peckDepthMm: feature.peckDrill ? params.stepDownMm : undefined,
      params: { ...params, targetDepthMm: feature.depthMm },
    });
  }
  const [ox, oy] = feature.localOriginMm;
  const w = feature.widthMm ?? 20;
  const h = feature.heightMm ?? 10;
  return generatePocketToolpath({
    name: feature.name,
    boundary: [
      [ox, oy],
      [ox + w, oy],
      [ox + w, oy + h],
      [ox, oy + h],
    ],
    stepOverRatio,
    params: { ...params, targetDepthMm: feature.depthMm },
  });
}
