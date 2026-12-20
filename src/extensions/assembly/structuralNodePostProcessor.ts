import {
  mat4RotationEuler,
  mat4Translation,
  multiplyMat4,
  type Mat4,
} from './kinematics';
import type {
  BearingNonlinearAssemblyConstraint,
  BearingThermalClearanceResult,
  ExternalLoadVector,
  NewtonRaphsonEquilibriumResult,
  StructuralDeformationState,
} from './rollingBearingKinematics';

/**
 * Post-processing & deterministická aktualizace globálních 4×4 transformačních matic
 * uzlů sestavy Cortizo z výsledků nelineárního Newton-Raphsonova řešiče, extrakce
 * uzlových reakcí + 3×3 tenzorů napětí a automatizovaná kontrola vůči mezi kluzu Al profilů.
 */

export interface CortizoProfileSectionMechanicalProps {
  readonly profileCode: string;
  readonly crossSectionAreaMm2: number;
  readonly sectionModulusWxMm3: number;
  readonly sectionModulusWyMm3: number;
  readonly shearAreaMm2: number;
  /** Mez kluzu hliníkové slitiny Cortizo (EN AW-6060 T6: standardně 160 MPa). */
  readonly yieldStrengthMPa?: number;
  readonly requiredSafetyFactor?: number;
}

export interface NodeTransformProjection {
  readonly nodeId: string;
  readonly appliedDisplacementMm: readonly [number, number, number];
  readonly appliedRotationDeg: readonly [number, number, number];
  readonly baseMatrix: Mat4;
  readonly deformedGlobalMatrix: Mat4;
  readonly deterministicHash: string;
}

export interface SymmetricStressTensor3x3 {
  readonly sigmaXX_MPa: number;
  readonly sigmaYY_MPa: number;
  readonly sigmaZZ_MPa: number;
  readonly tauXY_MPa: number;
  readonly tauXZ_MPa: number;
  readonly tauYZ_MPa: number;
}

export interface NodalReactionAndStressResult {
  readonly nodeId: string;
  readonly profileCode: string;
  readonly nodalReactionForcesN: readonly [number, number, number];
  readonly nodalReactionMomentsNm: readonly [number, number, number];
  readonly stressTensorMPa: SymmetricStressTensor3x3;
  readonly vonMisesStressMPa: number;
  readonly maxShearStressMPa: number;
  readonly yieldStrengthMPa: number;
  readonly allowableStressMPa: number;
  readonly safetyFactorAchieved: number;
  readonly criticalHotspot: boolean;
  readonly severity: 'safe' | 'margin_warning' | 'yield_exceeded';
  readonly diagnostics_cs: string;
}

export interface AssemblyYieldValidationReport {
  readonly overallSafe: boolean;
  readonly criticalHotspotIds: readonly string[];
  readonly maxVonMisesMPa: number;
  readonly minSafetyFactor: number;
  readonly nodes: readonly NodalReactionAndStressResult[];
}

function hashMatrixValues(values: readonly number[]): string {
  let h = 0x811c9dc5;
  for (const v of values) {
    const quantized = Math.round(v * 1e6);
    h ^= quantized & 0xffffffff;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export const CORTIZO_EN_AW_6060_T6_YIELD_MPA = 160;

/**
 * Třída pro deterministickou aktualizaci stavu posunutí a rotace uzlů sestavy:
 * aplikuje konvergovaný výsledek nelineárního řešiče na globální 4×4 matice.
 */
export class AssemblyDeformationPoseUpdater {
  /**
   * Deterministicky promítne výsledky Newton-Raphsonova řešiče (`equilibriumPose6Dof`)
   * do globálních transformačních matic vybraných uzlů sestavy Cortizo.
   */
  applySolverResultsToGlobalMatrices(
    equilibrium: NewtonRaphsonEquilibriumResult,
    baseGlobalMatrices: Readonly<Record<string, Mat4>>,
    targetNodeIds?: readonly string[],
  ): {
    readonly updatedMatrices: Readonly<Record<string, Mat4>>;
    readonly projections: readonly NodeTransformProjection[];
  } {
    const [ux, uy, uz, rxDeg, ryDeg, rzDeg] = equilibrium.equilibriumPose6Dof;
    const deltaMat = multiplyMat4(
      mat4Translation(ux, uy, uz),
      mat4RotationEuler(rxDeg, ryDeg, rzDeg),
    );

    const nodeIds = targetNodeIds ?? Object.keys(baseGlobalMatrices).sort();
    const updatedMatrices: Record<string, Mat4> = { ...baseGlobalMatrices };
    const projections: NodeTransformProjection[] = [];

    for (const nodeId of nodeIds) {
      const base = baseGlobalMatrices[nodeId];
      if (!base) continue;

      const deformed = multiplyMat4(base, deltaMat);
      updatedMatrices[nodeId] = deformed;
      projections.push({
        nodeId,
        appliedDisplacementMm: [ux, uy, uz],
        appliedRotationDeg: [rxDeg, ryDeg, rzDeg],
        baseMatrix: base,
        deformedGlobalMatrix: deformed,
        deterministicHash: hashMatrixValues(deformed),
      });
    }

    return { updatedMatrices, projections };
  }

  /**
   * Extrahuje uzlové silové reakce a 3×3 tenzor napětí (včetně von Misesova napětí)
   * z konvergovaného stavu řešiče pro vyhodnocení integrity spoje i profilu Cortizo.
   */
  extractNodalReactionsAndStressTensors(input: {
    readonly nodeId: string;
    readonly constraint: BearingNonlinearAssemblyConstraint;
    readonly equilibrium: NewtonRaphsonEquilibriumResult;
    readonly clearance: BearingThermalClearanceResult;
    readonly externalLoads: ExternalLoadVector;
    readonly section: CortizoProfileSectionMechanicalProps;
  }): NodalReactionAndStressResult {
    const state: StructuralDeformationState = {
      pose6Dof: input.equilibrium.equilibriumPose6Dof,
      radialElasticDeflectionMm: Math.hypot(
        input.equilibrium.equilibriumPose6Dof[0],
        input.equilibrium.equilibriumPose6Dof[1],
      ),
      axialElasticDeflectionMm: Math.abs(input.equilibrium.equilibriumPose6Dof[2]),
      tiltMisalignmentDeg: Math.hypot(
        input.equilibrium.equilibriumPose6Dof[3],
        input.equilibrium.equilibriumPose6Dof[4],
      ),
      thermalClearance: input.clearance,
    };

    const forceVec = input.constraint.computeResidualForceVector(
      state,
      input.externalLoads,
    );
    const [fx, fy, fz, mxNm, myNm, mzNm] = forceVec.internalForce6Dof;

    const area = Math.max(10, input.section.crossSectionAreaMm2);
    const wx = Math.max(100, input.section.sectionModulusWxMm3);
    const wy = Math.max(100, input.section.sectionModulusWyMm3);
    const shearA = Math.max(10, input.section.shearAreaMm2);

    // Přepočet ohybových momentů Nm -> N·mm (×1000) a normálového/smykového napětí v MPa (N/mm²)
    const axialSigmaZ = Math.abs(fz) / area;
    const bendingX = (Math.abs(mxNm) * 1000) / wx;
    const bendingY = (Math.abs(myNm) * 1000) / wy;

    const sigmaZZ = axialSigmaZ + bendingX + bendingY;
    const sigmaXX = (Math.abs(fx) / area) * 1.15;
    const sigmaYY = (Math.abs(fy) / area) * 1.15;
    const tauXZ = Math.abs(fx) / shearA;
    const tauYZ = Math.abs(fy) / shearA;
    const tauXY = (Math.abs(mzNm) * 1000) / Math.max(100, wx + wy);

    const vonMisesRaw = Math.sqrt(
      0.5 *
        (Math.pow(sigmaXX - sigmaYY, 2) +
          Math.pow(sigmaYY - sigmaZZ, 2) +
          Math.pow(sigmaZZ - sigmaXX, 2)) +
        3 * (tauXY * tauXY + tauXZ * tauXZ + tauYZ * tauYZ),
    );
    const vonMisesStressMPa = Math.round(vonMisesRaw * 100) / 100;
    const maxShearStressMPa =
      Math.round(Math.max(Math.abs(tauXY), Math.abs(tauXZ), Math.abs(tauYZ)) * 100) / 100;

    const yieldStrengthMPa =
      input.section.yieldStrengthMPa ?? CORTIZO_EN_AW_6060_T6_YIELD_MPA;
    const reqSf = input.section.requiredSafetyFactor ?? 1.5;
    const allowableStressMPa = Math.round((yieldStrengthMPa / reqSf) * 100) / 100;
    const safetyFactorAchieved =
      vonMisesStressMPa > 1e-6
        ? Math.round((yieldStrengthMPa / vonMisesStressMPa) * 100) / 100
        : 999;

    let severity: NodalReactionAndStressResult['severity'] = 'safe';
    if (vonMisesStressMPa >= yieldStrengthMPa) {
      severity = 'yield_exceeded';
    } else if (vonMisesStressMPa > allowableStressMPa) {
      severity = 'margin_warning';
    }
    const criticalHotspot = severity !== 'safe';

    const diagnostics_cs =
      severity === 'yield_exceeded'
        ? `KRITICKÉ MÍSTO (${input.nodeId}): von Mises ${vonMisesStressMPa} MPa překračuje mez kluzu ${yieldStrengthMPa} MPa profilu ${input.section.profileCode}.`
        : severity === 'margin_warning'
          ? `VAROVÁNÍ (${input.nodeId}): napětí ${vonMisesStressMPa} MPa překračuje dovolenou mez ${allowableStressMPa} MPa (SF=${safetyFactorAchieved}).`
          : `OK (${input.nodeId}): napětí ${vonMisesStressMPa} MPa pod dovolenou mezí ${allowableStressMPa} MPa (SF=${safetyFactorAchieved}).`;

    return {
      nodeId: input.nodeId,
      profileCode: input.section.profileCode,
      nodalReactionForcesN: [
        Math.round(fx * 100) / 100,
        Math.round(fy * 100) / 100,
        Math.round(fz * 100) / 100,
      ],
      nodalReactionMomentsNm: [
        Math.round(mxNm * 100) / 100,
        Math.round(myNm * 100) / 100,
        Math.round(mzNm * 100) / 100,
      ],
      stressTensorMPa: {
        sigmaXX_MPa: Math.round(sigmaXX * 100) / 100,
        sigmaYY_MPa: Math.round(sigmaYY * 100) / 100,
        sigmaZZ_MPa: Math.round(sigmaZZ * 100) / 100,
        tauXY_MPa: Math.round(tauXY * 100) / 100,
        tauXZ_MPa: Math.round(tauXZ * 100) / 100,
        tauYZ_MPa: Math.round(tauYZ * 100) / 100,
      },
      vonMisesStressMPa,
      maxShearStressMPa,
      yieldStrengthMPa,
      allowableStressMPa,
      safetyFactorAchieved,
      criticalHotspot,
      severity,
      diagnostics_cs,
    };
  }

  /**
   * Porovná extrahované tenzory napětí napříč uzly sestavy s mezí kluzu
   * hliníkových profilů Cortizo a identifikuje všechna kritická místa.
   */
  validateAssemblyYieldLimits(
    nodes: readonly NodalReactionAndStressResult[],
  ): AssemblyYieldValidationReport {
    const criticalHotspotIds = nodes
      .filter((n) => n.criticalHotspot)
      .map((n) => n.nodeId);
    const maxVonMisesMPa = nodes.reduce(
      (m, n) => Math.max(m, n.vonMisesStressMPa),
      0,
    );
    const minSafetyFactor = nodes.reduce(
      (m, n) => Math.min(m, n.safetyFactorAchieved),
      999,
    );

    return {
      overallSafe: criticalHotspotIds.length === 0,
      criticalHotspotIds,
      maxVonMisesMPa: Math.round(maxVonMisesMPa * 100) / 100,
      minSafetyFactor: Math.round(minSafetyFactor * 100) / 100,
      nodes,
    };
  }
}
