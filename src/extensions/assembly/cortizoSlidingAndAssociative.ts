import {
  ALUMINUM_DENSITY_G_PER_CM3,
  computeCrossSectionThermalMatrix,
  getRegisteredCortizoSystem,
  type CortizoSystemKey,
  type RegisteredCortizoSystemEntry,
  type ThermalCrossSectionState,
} from '../../data/cortizo';
import { mat4Translation, type Mat4 } from './kinematics';

/**
 * Kinematický řešič lineárního posuvu s koncovými dorazy (COR 2000 Corredera,
 * COR Vision, COR 4200), komplexní úhlové vazby a asociativní moduly pro rámy,
 * nadsvětlíky, dveře, prahové profily a krokové těsnící gumy navázané na hlavní
 * uzel sestavy v DAG.
 */

export type CortizoGasketSystemKind =
  | 'stepped-epdm-dual'
  | 'brush-pile-sliding'
  | 'triple-epdm-acoustic';

export interface LinearSlidingNodeInput {
  readonly systemKey: CortizoSystemKey;
  readonly sashId: string;
  readonly trackAxis: 'x' | 'y' | 'z';
  readonly trackLengthMm: number;
  readonly sashWidthMm: number;
  readonly sashWeightKg?: number;
  readonly requestedDisplacementMm: number;
  readonly deltaTempC: number;
  readonly endStopStiffnessNPerMm?: number;
  readonly actuatorForceN?: number;
}

export interface LinearSlidingNodeResult {
  readonly sashId: string;
  readonly systemKey: CortizoSystemKey;
  readonly trackAxis: 'x' | 'y' | 'z';
  readonly minTravelMm: number;
  readonly maxTravelMm: number;
  readonly thermallyAdjustedMaxTravelMm: number;
  readonly thermalDilationMm: number;
  readonly clampedDisplacementMm: number;
  readonly hitMinStop: boolean;
  readonly hitMaxStop: boolean;
  readonly endStopReactionForceN: number;
  readonly rollingFrictionForceN: number;
  readonly worldMatrix: Mat4;
  readonly withinClearance: boolean;
  readonly diagnostics_cs: string;
}

export interface AngularJointInput {
  readonly jointId: string;
  readonly segmentAId: string;
  readonly segmentBId: string;
  readonly nominalAngleDeg: number;
  readonly solvedAngleDeg: number;
  readonly toleranceDeg: number;
  readonly profileDepthMm: number;
  readonly segmentLengthMm: number;
  readonly ctePerK?: number;
}

export interface AngularJointEvaluation {
  readonly jointId: string;
  readonly segmentAId: string;
  readonly segmentBId: string;
  readonly nominalAngleDeg: number;
  readonly sawMiterBevelDeg: number;
  readonly solvedAngleDeg: number;
  readonly angularDeviationDeg: number;
  readonly miterTipGapMm: number;
  readonly thermalExpansionMm: number;
  readonly withinGeometricTolerance: boolean;
  readonly diagnostics_cs: string;
}

export type AssociativeModuleKind =
  | 'frame'
  | 'sliding-sash'
  | 'fanlight'
  | 'door'
  | 'threshold'
  | 'stepped-gasket';

export interface CortizoAssociativeModuleNode {
  readonly moduleId: string;
  readonly parentNodeId: 'assembly-root';
  readonly kind: AssociativeModuleKind;
  readonly profileCode: string;
  readonly label_cs: string;
  readonly lengthMm: number;
  readonly quantity: number;
  readonly massKg: number;
  readonly miterAngleDeg: number;
}

export interface AssociativeBomEntry {
  readonly moduleId: string;
  readonly kind: AssociativeModuleKind;
  readonly profileCode: string;
  readonly description_cs: string;
  readonly cutLengthMm: number;
  readonly quantity: number;
  readonly totalLengthMm: number;
  readonly unitMassKg: number;
  readonly totalMassKg: number;
}

export interface AssociativeCamMillingOp {
  readonly operationId: string;
  readonly targetModuleId: string;
  readonly operationType:
    | 'miter-saw'
    | 'slot-drainage'
    | 'end-stop-pocket'
    | 'threshold-mill'
    | 'transom-notch'
    | 'lock-keep';
  readonly bevelAngleDeg: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly depthMm: number;
  readonly estimatedCycleSec: number;
}

export interface AssociativeThermomechanicalSummary {
  readonly systemKey: CortizoSystemKey;
  readonly crossSectionThermalState: ThermalCrossSectionState;
  readonly windPressurePa: number;
  readonly maxBendingStressMPa: number;
  readonly yieldStrengthMPa: number;
  readonly safetyFactorYield: number;
  readonly effectiveUfWPerM2K: number;
  readonly totalAssemblyMassKg: number;
  readonly totalGasketLengthMm: number;
}

export interface CortizoAssociativeAssemblyInput {
  readonly systemKey: CortizoSystemKey;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly deltaTempC?: number;
  readonly windPressurePa?: number;
  readonly requestedSlideMm?: number;
  readonly includeDoor?: boolean;
  readonly doorHeightMm?: number;
  readonly includeFanlight?: boolean;
  readonly fanlightHeightMm?: number;
  readonly includeThreshold?: boolean;
  readonly gasketSystem?: CortizoGasketSystemKind;
  readonly angularJoints?: readonly AngularJointInput[];
}

export interface CortizoAssociativeAssemblyResult {
  readonly systemEntry: RegisteredCortizoSystemEntry;
  readonly rootNodeId: 'assembly-root';
  readonly modules: readonly CortizoAssociativeModuleNode[];
  readonly slidingKinematics: LinearSlidingNodeResult | null;
  readonly angularEvaluations: readonly AngularJointEvaluation[];
  readonly allAngularTolerancesMet: boolean;
  readonly bomItems: readonly AssociativeBomEntry[];
  readonly millingOperations: readonly AssociativeCamMillingOp[];
  readonly totalCamCycleSec: number;
  readonly thermomechanical: AssociativeThermomechanicalSummary;
}

/**
 * Vyřeší lineární posuv křídla v kolejnici s ohledem na koncové dorazy,
 * valivý odpor a teplotní dilataci rámu/křídla.
 */
export function solveLinearSlidingKinematics(
  input: LinearSlidingNodeInput,
): LinearSlidingNodeResult {
  const entry = getRegisteredCortizoSystem(input.systemKey);
  if (!entry.slidingSpec.supportsLinearSlide) {
    throw new Error(
      `Systém ${entry.dagProfile.system} nepodporuje lineární posuvný uzel v kinematickém solveru.`,
    );
  }

  const thermalState = computeCrossSectionThermalMatrix(
    entry,
    input.trackLengthMm,
    input.deltaTempC,
  );

  const bufferMm = entry.slidingSpec.endStopBufferMm;
  const nominalTravel = Math.max(
    0,
    input.trackLengthMm - input.sashWidthMm + entry.slidingSpec.interlockOverlapMm - 2 * bufferMm,
  );
  // Při oteplení (kladné ΔL) se efektivní dráha pojezdu zkrátí o dilataci profilu
  const thermalMarginShrink = Math.max(0, thermalState.linearThermalDilationMm * 1.15);
  const minTravelMm = 0;
  const thermallyAdjustedMaxTravelMm = Math.max(
    0,
    Math.round((nominalTravel - thermalMarginShrink) * 1000) / 1000,
  );

  const clampedDisplacementMm = Math.max(
    minTravelMm,
    Math.min(thermallyAdjustedMaxTravelMm, input.requestedDisplacementMm),
  );
  const hitMinStop = input.requestedDisplacementMm <= minTravelMm + 1e-6;
  const hitMaxStop = input.requestedDisplacementMm >= thermallyAdjustedMaxTravelMm - 1e-6;

  const overshootMm =
    input.requestedDisplacementMm < minTravelMm
      ? minTravelMm - input.requestedDisplacementMm
      : input.requestedDisplacementMm > thermallyAdjustedMaxTravelMm
        ? input.requestedDisplacementMm - thermallyAdjustedMaxTravelMm
        : 0;

  const stopStiffness = input.endStopStiffnessNPerMm ?? 120;
  const endStopReactionForceN =
    Math.round((overshootMm * stopStiffness + (overshootMm > 0 ? (input.actuatorForceN ?? 40) : 0)) * 100) /
    100;

  const sashMassKg = Math.min(entry.slidingSpec.maxSashWeightKg, input.sashWeightKg ?? 85);
  const rollingFrictionForceN =
    Math.round(sashMassKg * 9.81 * entry.slidingSpec.rollingFrictionCoeff * 100) / 100;

  const tx = input.trackAxis === 'x' ? clampedDisplacementMm : 0;
  const ty = input.trackAxis === 'y' ? clampedDisplacementMm : 0;
  const tz = input.trackAxis === 'z' ? clampedDisplacementMm : 0;

  return {
    sashId: input.sashId,
    systemKey: input.systemKey,
    trackAxis: input.trackAxis,
    minTravelMm,
    maxTravelMm: Math.round(nominalTravel * 1000) / 1000,
    thermallyAdjustedMaxTravelMm,
    thermalDilationMm: thermalState.linearThermalDilationMm,
    clampedDisplacementMm: Math.round(clampedDisplacementMm * 1000) / 1000,
    hitMinStop,
    hitMaxStop,
    endStopReactionForceN,
    rollingFrictionForceN,
    worldMatrix: mat4Translation(tx, ty, tz),
    withinClearance: thermalState.thermallyAdjustedClearanceMm > 0.25,
    diagnostics_cs: `Posuv "${input.sashId}" (${entry.dagProfile.system}): pojezd ${clampedDisplacementMm.toFixed(2)}/${thermallyAdjustedMaxTravelMm.toFixed(2)} mm, doraz=${hitMaxStop ? 'MAX' : hitMinStop ? 'MIN' : 'VOLNÝ'}, F_doraz=${endStopReactionForceN} N.`,
  };
}

/**
 * Vyhodnotí úhlové vazby pro libovolné úhly řezů a rohů včetně geometrické
 * tolerance čelní spáry a tepelné dilatace ramen spoje.
 */
export function evaluateAngularJointTolerances(
  joints: readonly AngularJointInput[],
  deltaTempC = 0,
): readonly AngularJointEvaluation[] {
  return joints.map((j) => {
    const cte = j.ctePerK ?? 23.4e-6;
    const sawMiterBevelDeg = Math.round((j.nominalAngleDeg * 0.5) * 1000) / 1000;
    const angularDeviationDeg =
      Math.round(Math.abs(j.solvedAngleDeg - j.nominalAngleDeg) * 10000) / 10000;
    const devRad = (angularDeviationDeg * Math.PI) / 180;
    const miterTipGapMm = Math.round(j.profileDepthMm * Math.sin(devRad) * 10000) / 10000;
    const thermalExpansionMm =
      Math.round(j.segmentLengthMm * cte * deltaTempC * 10000) / 10000;
    const withinGeometricTolerance =
      angularDeviationDeg <= j.toleranceDeg + 1e-6 && miterTipGapMm <= 0.35;

    return {
      jointId: j.jointId,
      segmentAId: j.segmentAId,
      segmentBId: j.segmentBId,
      nominalAngleDeg: j.nominalAngleDeg,
      sawMiterBevelDeg,
      solvedAngleDeg: j.solvedAngleDeg,
      angularDeviationDeg,
      miterTipGapMm,
      thermalExpansionMm,
      withinGeometricTolerance,
      diagnostics_cs: `Spoj "${j.jointId}": jmenovitý úhel ${j.nominalAngleDeg}° (pokos ${sawMiterBevelDeg}°), odchylka ${angularDeviationDeg}°, spára=${miterTipGapMm} mm [${withinGeometricTolerance ? 'OK' : 'MIMO TOLERANCI'}].`,
    };
  });
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Sestaví a přepočítá všechny asociativní moduly (rám, posuvné křídlo, nadsvětlík,
 * dveře, prahový profil, krokové těsnění) navázané na hlavní uzel sestavy v DAG,
 * včetně kusovníku, frézovacích drah CAM a termomechanických vlastností.
 */
export function evaluateAssociativeCortizoModules(
  input: CortizoAssociativeAssemblyInput,
): CortizoAssociativeAssemblyResult {
  const entry = getRegisteredCortizoSystem(input.systemKey);
  const deltaTempC = input.deltaTempC ?? 15;
  const windPressurePa = input.windPressurePa ?? 1200;
  const includeFanlight = input.includeFanlight ?? false;
  const includeDoor = input.includeDoor ?? false;
  const includeThreshold = input.includeThreshold ?? includeDoor;
  const fanlightHeightMm = includeFanlight ? Math.max(240, input.fanlightHeightMm ?? 420) : 0;
  const doorHeightMm = includeDoor
    ? Math.max(1800, input.doorHeightMm ?? input.heightMm - fanlightHeightMm)
    : input.heightMm - fanlightHeightMm;

  const weightKgPerMm = entry.dagProfile.weightGPerM / 1_000_000;
  const modules: CortizoAssociativeModuleNode[] = [];
  const bomItems: AssociativeBomEntry[] = [];
  const millingOperations: AssociativeCamMillingOp[] = [];

  // 1. Hlavní obvodový rám (svisle + vodorovný nadpražník)
  const verticalStileCount = 2;
  const topRailCount = includeThreshold ? 1 : 2;
  const frameDepth = entry.dagProfile.depthMm;

  const frameHorizLen = input.widthMm;
  const frameVertLen = input.heightMm;

  const frameTotalLen = frameHorizLen * topRailCount + frameVertLen * verticalStileCount;
  const frameMass = round2(frameTotalLen * weightKgPerMm);

  modules.push({
    moduleId: 'mod-frame-perimeter',
    parentNodeId: 'assembly-root',
    kind: 'frame',
    profileCode: entry.dagProfile.code,
    label_cs: `Obvodový rám ${entry.dagProfile.system}`,
    lengthMm: frameTotalLen,
    quantity: verticalStileCount + topRailCount,
    massKg: frameMass,
    miterAngleDeg: 45,
  });

  bomItems.push(
    {
      moduleId: 'mod-frame-horiz',
      kind: 'frame',
      profileCode: `${entry.dagProfile.code}-H`,
      description_cs: `${entry.dagProfile.system} vodorovný profil rámu`,
      cutLengthMm: frameHorizLen,
      quantity: topRailCount,
      totalLengthMm: frameHorizLen * topRailCount,
      unitMassKg: round2(frameHorizLen * weightKgPerMm),
      totalMassKg: round2(frameHorizLen * topRailCount * weightKgPerMm),
    },
    {
      moduleId: 'mod-frame-vert',
      kind: 'frame',
      profileCode: `${entry.dagProfile.code}-V`,
      description_cs: `${entry.dagProfile.system} svislý stojinový profil rámu`,
      cutLengthMm: frameVertLen,
      quantity: verticalStileCount,
      totalLengthMm: frameVertLen * verticalStileCount,
      unitMassKg: round2(frameVertLen * weightKgPerMm),
      totalMassKg: round2(frameVertLen * verticalStileCount * weightKgPerMm),
    },
  );

  millingOperations.push(
    {
      operationId: 'cam-frame-miter-cuts',
      targetModuleId: 'mod-frame-perimeter',
      operationType: 'miter-saw',
      bevelAngleDeg: 45,
      xMm: 0,
      yMm: 0,
      depthMm: frameDepth,
      estimatedCycleSec: 28,
    },
    {
      operationId: 'cam-frame-drainage',
      targetModuleId: 'mod-frame-perimeter',
      operationType: 'slot-drainage',
      bevelAngleDeg: 90,
      xMm: Math.round(input.widthMm * 0.25),
      yMm: 12,
      depthMm: 6,
      estimatedCycleSec: 18,
    },
  );

  // 2. Prahový profil (pokud aktivní nebo u dveří)
  if (includeThreshold) {
    const thresholdMassPerMm = weightKgPerMm * 0.88;
    const thresholdMass = round2(input.widthMm * thresholdMassPerMm);
    modules.push({
      moduleId: 'mod-threshold',
      parentNodeId: 'assembly-root',
      kind: 'threshold',
      profileCode: entry.thresholdProfileCode,
      label_cs: `Prahový profil ${entry.thresholdProfileCode}`,
      lengthMm: input.widthMm,
      quantity: 1,
      massKg: thresholdMass,
      miterAngleDeg: 90,
    });
    bomItems.push({
      moduleId: 'mod-threshold',
      kind: 'threshold',
      profileCode: entry.thresholdProfileCode,
      description_cs: `Bezbariérový/tepelný práh ${entry.dagProfile.system}`,
      cutLengthMm: input.widthMm,
      quantity: 1,
      totalLengthMm: input.widthMm,
      unitMassKg: thresholdMass,
      totalMassKg: thresholdMass,
    });
    millingOperations.push({
      operationId: 'cam-threshold-mill',
      targetModuleId: 'mod-threshold',
      operationType: 'threshold-mill',
      bevelAngleDeg: 90,
      xMm: Math.round(input.widthMm * 0.5),
      yMm: 15,
      depthMm: 8,
      estimatedCycleSec: 24,
    });
  }

  // 3. Nadsvětlík (fanlight / transom)
  if (includeFanlight) {
    const transomLen = Math.max(200, input.widthMm - 2 * frameDepth * 0.65);
    const transomMass = round2(transomLen * weightKgPerMm * 0.94);
    modules.push({
      moduleId: 'mod-fanlight',
      parentNodeId: 'assembly-root',
      kind: 'fanlight',
      profileCode: entry.fanlightTransomCode,
      label_cs: `Nadsvětlíkový příčník ${entry.fanlightTransomCode} (v=${fanlightHeightMm} mm)`,
      lengthMm: round2(transomLen),
      quantity: 1,
      massKg: transomMass,
      miterAngleDeg: 90,
    });
    bomItems.push({
      moduleId: 'mod-fanlight',
      kind: 'fanlight',
      profileCode: entry.fanlightTransomCode,
      description_cs: `Nadsvětlíkový příčník včetně výztuhy`,
      cutLengthMm: round2(transomLen),
      quantity: 1,
      totalLengthMm: round2(transomLen),
      unitMassKg: transomMass,
      totalMassKg: transomMass,
    });
    millingOperations.push({
      operationId: 'cam-fanlight-notch',
      targetModuleId: 'mod-fanlight',
      operationType: 'transom-notch',
      bevelAngleDeg: 90,
      xMm: round2(transomLen),
      yMm: Math.round(input.heightMm - fanlightHeightMm),
      depthMm: 14,
      estimatedCycleSec: 22,
    });
  }

  // 4. Dveřní modul (pokud aktivní)
  if (includeDoor) {
    const doorStileLen = Math.max(600, doorHeightMm - 40);
    const doorRailLen = Math.max(400, input.widthMm - 80);
    const doorPerimLen = 2 * doorStileLen + 2 * doorRailLen;
    const doorMass = round2(doorPerimLen * weightKgPerMm * 1.12);
    modules.push({
      moduleId: 'mod-door-leaf',
      parentNodeId: 'assembly-root',
      kind: 'door',
      profileCode: `${entry.dagProfile.code}-DVERE`,
      label_cs: `Asociativní dveřní křídlo (${doorRailLen.toFixed(0)}×${doorStileLen.toFixed(0)} mm)`,
      lengthMm: round2(doorPerimLen),
      quantity: 4,
      massKg: doorMass,
      miterAngleDeg: 45,
    });
    bomItems.push({
      moduleId: 'mod-door-leaf',
      kind: 'door',
      profileCode: `${entry.dagProfile.code}-DVERE`,
      description_cs: `Zesílené dveřní křídlo ${entry.dagProfile.system}`,
      cutLengthMm: round2(doorStileLen),
      quantity: 4,
      totalLengthMm: round2(doorPerimLen),
      unitMassKg: round2(doorMass / 4),
      totalMassKg: doorMass,
    });
    millingOperations.push({
      operationId: 'cam-door-lock-keep',
      targetModuleId: 'mod-door-leaf',
      operationType: 'lock-keep',
      bevelAngleDeg: 90,
      xMm: 22,
      yMm: 1050,
      depthMm: 18,
      estimatedCycleSec: 36,
    });
  }

  // 5. Posuvný uzel v grafu (pro COR 2000 Corredera, COR Vision, COR 4200)
  let slidingKinematics: LinearSlidingNodeResult | null = null;
  if (entry.slidingSpec.supportsLinearSlide) {
    const sashWidthMm = round2(input.widthMm * 0.5 + entry.slidingSpec.interlockOverlapMm * 0.5);
    const sashHeightMm = Math.max(400, doorHeightMm - 48);
    const sashPerimMm = 2 * sashWidthMm + 2 * sashHeightMm;
    const sashMass = round2(sashPerimMm * weightKgPerMm * 0.92);

    slidingKinematics = solveLinearSlidingKinematics({
      systemKey: input.systemKey,
      sashId: `sliding-sash-${input.systemKey.toLowerCase()}`,
      trackAxis: 'x',
      trackLengthMm: input.widthMm - 40,
      sashWidthMm,
      sashWeightKg: Math.max(45, sashMass + (sashWidthMm * sashHeightMm * 1e-6) * 20),
      requestedDisplacementMm: input.requestedSlideMm ?? Math.round((input.widthMm - 40) * 0.35),
      deltaTempC,
    });

    modules.push({
      moduleId: slidingKinematics.sashId,
      parentNodeId: 'assembly-root',
      kind: 'sliding-sash',
      profileCode: `${entry.dagProfile.code}-POSUV`,
      label_cs: `Posuvné křídlo ${entry.dagProfile.system} (pojezd max. ${slidingKinematics.thermallyAdjustedMaxTravelMm} mm)`,
      lengthMm: round2(sashPerimMm),
      quantity: 4,
      massKg: sashMass,
      miterAngleDeg: 45,
    });

    bomItems.push({
      moduleId: slidingKinematics.sashId,
      kind: 'sliding-sash',
      profileCode: `${entry.dagProfile.code}-POSUV`,
      description_cs: `Posuvné křídlo + kolečkový vozík + dorazy ${entry.dagProfile.system}`,
      cutLengthMm: round2(sashHeightMm),
      quantity: 4,
      totalLengthMm: round2(sashPerimMm),
      unitMassKg: round2(sashMass / 4),
      totalMassKg: sashMass,
    });

    millingOperations.push({
      operationId: 'cam-sliding-end-stops',
      targetModuleId: slidingKinematics.sashId,
      operationType: 'end-stop-pocket',
      bevelAngleDeg: 90,
      xMm: entry.slidingSpec.endStopBufferMm,
      yMm: 18,
      depthMm: 11,
      estimatedCycleSec: 20,
    });
  }

  // 6. Krokové a obvodové těsnicí systémy (EPDM / kartáčové těsnění)
  const gasketKind: CortizoGasketSystemKind =
    input.gasketSystem ??
    (entry.slidingSpec.supportsLinearSlide ? 'stepped-epdm-dual' : 'triple-epdm-acoustic');
  const gasketCircuitCount =
    gasketKind === 'triple-epdm-acoustic' ? 3 : gasketKind === 'stepped-epdm-dual' ? 2 : 2;
  const perimeterMm = 2 * input.widthMm + 2 * input.heightMm + (includeFanlight ? input.widthMm : 0);
  const totalGasketLengthMm = round2(perimeterMm * gasketCircuitCount);
  const gasketMassKg = round2((totalGasketLengthMm / 1000) * 0.145);

  modules.push({
    moduleId: 'mod-stepped-gasket',
    parentNodeId: 'assembly-root',
    kind: 'stepped-gasket',
    profileCode: entry.gasketProfileCode,
    label_cs: `Krokové těsnění (${gasketKind}, ${gasketCircuitCount}× obvod)`,
    lengthMm: totalGasketLengthMm,
    quantity: gasketCircuitCount,
    massKg: gasketMassKg,
    miterAngleDeg: 90,
  });
  bomItems.push({
    moduleId: 'mod-stepped-gasket',
    kind: 'stepped-gasket',
    profileCode: entry.gasketProfileCode,
    description_cs: `Kroková/obvodová těsnicí guma (${gasketKind}, stlačení ${entry.gasketNominalCompressionMm} mm)`,
    cutLengthMm: round2(perimeterMm),
    quantity: gasketCircuitCount,
    totalLengthMm: totalGasketLengthMm,
    unitMassKg: round2(gasketMassKg / gasketCircuitCount),
    totalMassKg: gasketMassKg,
  });

  // 7. Úhlové vazby a geometrické tolerance komplexních rohů
  const defaultJoints: readonly AngularJointInput[] = input.angularJoints ?? [
    {
      jointId: 'corner-top-left',
      segmentAId: 'mod-frame-horiz',
      segmentBId: 'mod-frame-vert',
      nominalAngleDeg: 90,
      solvedAngleDeg: 90,
      toleranceDeg: 0.25,
      profileDepthMm: frameDepth,
      segmentLengthMm: input.heightMm,
    },
    ...(includeFanlight
      ? [
          {
            jointId: 'fanlight-transom-joint',
            segmentAId: 'mod-fanlight',
            segmentBId: 'mod-frame-vert',
            nominalAngleDeg: 90,
            solvedAngleDeg: 90,
            toleranceDeg: 0.2,
            profileDepthMm: frameDepth,
            segmentLengthMm: input.widthMm,
          },
        ]
      : []),
  ];
  const angularEvaluations = evaluateAngularJointTolerances(defaultJoints, deltaTempC);
  const allAngularTolerancesMet = angularEvaluations.every((a) => a.withinGeometricTolerance);

  // 8. Termomechanické vlastnosti po přepočtu
  const criticalSpanMm = Math.max(input.widthMm, input.heightMm);
  const crossSectionThermalState = computeCrossSectionThermalMatrix(entry, criticalSpanMm, deltaTempC);
  const tribWidthMm = Math.min(input.widthMm, input.heightMm) * 0.5;
  const lineLoadNPerMm = windPressurePa * 1e-6 * tribWidthMm;
  const maxMomentNmm = (lineLoadNPerMm * criticalSpanMm * criticalSpanMm) / 8;
  const maxBendingStressMPa = round2(
    maxMomentNmm / Math.max(1, crossSectionThermalState.effectiveSectionModulusWxMm3),
  );
  const safetyFactorYield = round2(
    entry.dagProfile.yieldStrengthMPa / Math.max(0.1, maxBendingStressMPa),
  );
  const thermalPenaltyFactor = includeDoor ? 1.04 : 1.0;
  const gasketThermalGain = gasketKind === 'triple-epdm-acoustic' ? 0.96 : 1.0;
  const effectiveUfWPerM2K = round2(
    entry.crossSectionMatrix.nominalUfWPerM2K * thermalPenaltyFactor * gasketThermalGain,
  );

  const totalAssemblyMassKg = round2(
    bomItems.reduce((acc, item) => acc + item.totalMassKg, 0),
  );
  const totalCamCycleSec = round2(
    millingOperations.reduce((acc, op) => acc + op.estimatedCycleSec, 0),
  );

  // Kontrola fyzikální konzistence hustoty
  if (ALUMINUM_DENSITY_G_PER_CM3 <= 0) {
    throw new Error('Neplatná hustota slitiny EN AW-6063.');
  }

  return {
    systemEntry: entry,
    rootNodeId: 'assembly-root',
    modules,
    slidingKinematics,
    angularEvaluations,
    allAngularTolerancesMet,
    bomItems,
    millingOperations,
    totalCamCycleSec,
    thermomechanical: {
      systemKey: input.systemKey,
      crossSectionThermalState,
      windPressurePa,
      maxBendingStressMPa,
      yieldStrengthMPa: entry.dagProfile.yieldStrengthMPa,
      safetyFactorYield,
      effectiveUfWPerM2K,
      totalAssemblyMassKg,
      totalGasketLengthMm,
    },
  };
}
