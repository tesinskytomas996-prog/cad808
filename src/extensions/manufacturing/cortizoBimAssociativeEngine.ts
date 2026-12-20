import type { ProfileRecord } from '../../data/cortizo/schema';
import type { AssemblyDocument } from '../assembly/schema';
import {
  DEFAULT_EPDM_GASKET,
  DEFAULT_PA66_THERMAL_BREAK,
  solveCoupledStiffnessWithTolerances,
} from '../assembly/stiffnessThermalCoupler';
import { evaluateNonlinearBilinearStress } from './fusionEcosystemExtensions';

/**
 * Modul parametrických BIM vazeb a asociativního kusovníku propojeného
 * s katalogovými daty profilů Cortizo, tepelnými mosty, elastickým těsněním
 * a odhadem nelineární tepelně-deformační odezvy podle okolní teploty.
 */

export type IfcEntityClass = 'IfcWindow' | 'IfcMember' | 'IfcPlate' | 'IfcDiscreteAccessory';

export interface BimLinkedProfileItem {
  readonly componentId: string;
  readonly profileCode: string;
  readonly ifcClass: IfcEntityClass;
  readonly system: string;
  readonly standardRef: string;
  readonly nominalLengthMm: number;
  readonly thermalLengthDeltaMm: number;
  readonly effectiveLengthAtTempMm: number;
  readonly estimatedInertiaMm4: number;
  readonly thermalBreakLabel: string;
  readonly gasketLabel: string;
  readonly weightKg: number;
  readonly surfaceAreaM2: number;
  readonly verifiedFromCatalog: boolean;
}

export interface BimAssociativeBundle {
  readonly assemblyId: string;
  readonly ifcWindowClass: 'IfcWindow';
  readonly standardCompliance: readonly string[];
  readonly ambientTempC: number;
  readonly referenceTempC: number;
  readonly items: readonly BimLinkedProfileItem[];
  readonly totalWeightKg: number;
  readonly totalSurfaceAreaM2: number;
  readonly maxThermalExpansionMm: number;
  readonly coupledStiffnessWithinTolerance: boolean;
  readonly nonlinearMaxStressMPa: number;
  readonly nonlinearYielded: boolean;
  readonly bomNotices_cs: readonly string[];
}

const ALUMINUM_CTE_PER_K = 23.4e-6;
const ALUMINUM_DENSITY_G_MM3 = 0.0027;

/**
 * Odhadne moment setrvačnosti průřezu Ixx (mm⁴) z plochy a výšky profilu,
 * pokud není k dispozici přesný katalogový údaj ze skutečného DXF řezu.
 */
function estimateSecondMomentInertiaMm4(
  weightGPerM: number,
  sectionHeightMm: number,
): number {
  const areaMm2 = (weightGPerM / 1000) / ALUMINUM_DENSITY_G_MM3;
  // Tenkostěnný komorový průřez: I ≈ A * (0.38 * H)^2
  const rGyration = Math.max(4, sectionHeightMm * 0.38);
  return Math.round(areaMm2 * rGyration * rGyration);
}

/**
 * Sestaví parametricky svázaný BIM model a asociativní kusovník pro sestavu
 * při zadané okolní teplotě a provozním zatížení.
 */
export function buildCortizoBimAssociativeBundle(input: {
  readonly assembly: AssemblyDocument;
  readonly profileCatalog: ReadonlyMap<string, ProfileRecord>;
  readonly ambientTempC: number;
  readonly referenceTempC?: number;
  readonly designWindForceN?: number;
}): BimAssociativeBundle {
  const refTemp = input.referenceTempC ?? 20;
  const deltaT = input.ambientTempC - refTemp;
  const windForceN = input.designWindForceN ?? 120;

  let totalWeightKg = 0;
  let totalSurfaceAreaM2 = 0;
  let maxThermalExpansionMm = 0;
  let allVerified = true;
  let maxStressMPa = 0;
  let anyYielded = false;
  const notices: string[] = [];

  const items: BimLinkedProfileItem[] = input.assembly.components.map((comp) => {
    const profile = input.profileCatalog.get(comp.profileCode);
    const verified =
      profile?.crossSection?.source === 'contour' ||
      profile?.crossSection?.source === 'pdf_vector';
    if (!verified) allVerified = false;

    const weightGPerM = profile?.weightGPerM ?? 1450;
    const surfaceDm2PerM = profile?.surfaceDm2PerM ?? 4.0;
    const depthMm = profile?.depthMm ?? comp.sectionHeightMm;
    const estimatedInertiaMm4 = estimateSecondMomentInertiaMm4(weightGPerM, depthMm);

    const thermalLengthDeltaMm = Math.round(comp.lengthMm * ALUMINUM_CTE_PER_K * deltaT * 1000) / 1000;
    const effectiveLengthAtTempMm = Math.round((comp.lengthMm + thermalLengthDeltaMm) * 1000) / 1000;
    if (Math.abs(thermalLengthDeltaMm) > Math.abs(maxThermalExpansionMm)) {
      maxThermalExpansionMm = thermalLengthDeltaMm;
    }

    const weightKg = Math.round(((weightGPerM * comp.lengthMm) / 1_000_000) * 10000) / 10000;
    const surfaceAreaM2 = Math.round(((surfaceDm2PerM * comp.lengthMm) / 100_000) * 10000) / 10000;
    totalWeightKg += weightKg;
    totalSurfaceAreaM2 += surfaceAreaM2;

    // Odhad přetvoření ze změny teploty + ohybu od zatížení větrem
    const thermalStrain = Math.abs(ALUMINUM_CTE_PER_K * deltaT);
    const mechStrain = (windForceN * Math.max(200, comp.lengthMm) * 0.25 * (depthMm * 0.5)) / (69000 * Math.max(1000, estimatedInertiaMm4));
    const nl = evaluateNonlinearBilinearStress(thermalStrain + mechStrain);
    if (nl.stressMPa > maxStressMPa) maxStressMPa = nl.stressMPa;
    if (nl.yielded) anyYielded = true;

    return {
      componentId: comp.id,
      profileCode: comp.profileCode,
      ifcClass: 'IfcMember',
      system: profile?.system ?? 'COR 60',
      standardRef: 'EN 12020-2 / EN 14351-1',
      nominalLengthMm: comp.lengthMm,
      thermalLengthDeltaMm,
      effectiveLengthAtTempMm,
      estimatedInertiaMm4,
      thermalBreakLabel: DEFAULT_PA66_THERMAL_BREAK.materialLabel,
      gasketLabel: DEFAULT_EPDM_GASKET.materialLabel,
      weightKg,
      surfaceAreaM2,
      verifiedFromCatalog: Boolean(verified),
    };
  });

  // Spřažená kontrola matice tuhosti (tepelný most + elastické těsnění)
  const avgLength =
    input.assembly.components.reduce((s, c) => s + c.lengthMm, 0) /
    Math.max(1, input.assembly.components.length);
  const stiffnessCheck = solveCoupledStiffnessWithTolerances({
    profileLengthMm: avgLength,
    profileAreaMm2: 520,
    nodalLoadsN: [windForceN * 0.3, 0],
    thermalBreak: DEFAULT_PA66_THERMAL_BREAK,
    gasket: DEFAULT_EPDM_GASKET,
  });

  if (!allVerified) {
    notices.push(
      'Část profilů nemá ověřenou DXF/PDF konturu z katalogu Cortizo — hmotnosti, momenty setrvačnosti a tepelné parametry jsou orientační.',
    );
  }
  notices.push(...stiffnessCheck.diagnostics_cs);

  return {
    assemblyId: input.assembly.id,
    ifcWindowClass: 'IfcWindow',
    standardCompliance: ['EN 12020-2', 'EN 14351-1', 'ISO 2768-m'],
    ambientTempC: input.ambientTempC,
    referenceTempC: refTemp,
    items,
    totalWeightKg: Math.round(totalWeightKg * 10000) / 10000,
    totalSurfaceAreaM2: Math.round(totalSurfaceAreaM2 * 10000) / 10000,
    maxThermalExpansionMm,
    coupledStiffnessWithinTolerance: stiffnessCheck.withinTolerance,
    nonlinearMaxStressMPa: maxStressMPa,
    nonlinearYielded: anyYielded,
    bomNotices_cs: notices,
  };
}
