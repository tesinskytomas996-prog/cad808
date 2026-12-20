/**
 * Kompletní knihovna příslušenství, těsnících materiálů (EPDM, silikon)
 * a spojovacího materiálu (šrouby, nerezové kotvy) pro přesnou simulaci
 * přenosu sil, tuhosti montážních uzlů a utahovacích momentů v sestavách Cortizo.
 */

export type GasketMaterialKind = 'epdm-60sha' | 'silicone-mvq' | 'brush-pile' | 'tpe-coex';

export interface GasketMaterialSpec {
  readonly kind: GasketMaterialKind;
  readonly labelCs: string;
  readonly shoreHardness: number;
  /** Pevnost v tahu (MPa). */
  readonly tensileStrengthMPa: number;
  /** Modul pružnosti v tlaku E_compression (MPa). */
  readonly compressionModulusMPa: number;
  /** Součinitel tepelné vodivosti (W/m·K). */
  readonly thermalConductivityWPerMK: number;
  /** Doporučené stlačení v montážní pozici (%). */
  readonly nominalCompressionPct: number;
  readonly maxAllowableCompressionPct: number;
}

export const GASKET_MATERIAL_LIBRARY: Readonly<Record<GasketMaterialKind, GasketMaterialSpec>> = {
  'epdm-60sha': {
    kind: 'epdm-60sha',
    labelCs: 'EPDM pryž (60 ShA) — standardní těsnění okenních křídel',
    shoreHardness: 60,
    tensileStrengthMPa: 9.5,
    compressionModulusMPa: 14.0,
    thermalConductivityWPerMK: 0.25,
    nominalCompressionPct: 25,
    maxAllowableCompressionPct: 45,
  },
  'silicone-mvq': {
    kind: 'silicone-mvq',
    labelCs: 'Silikon MVQ — vysoce elastické těsnění pro extrémní teploty',
    shoreHardness: 50,
    tensileStrengthMPa: 8.0,
    compressionModulusMPa: 9.8,
    thermalConductivityWPerMK: 0.33,
    nominalCompressionPct: 30,
    maxAllowableCompressionPct: 50,
  },
  'brush-pile': {
    kind: 'brush-pile',
    labelCs: 'Kartáčové těsnění s polypropylenovou vložkou pro posuvné systémy',
    shoreHardness: 40,
    tensileStrengthMPa: 4.2,
    compressionModulusMPa: 3.5,
    thermalConductivityWPerMK: 0.12,
    nominalCompressionPct: 20,
    maxAllowableCompressionPct: 35,
  },
  'tpe-coex': {
    kind: 'tpe-coex',
    labelCs: 'TPE koextrudované těsnění pro profilové drážky',
    shoreHardness: 65,
    tensileStrengthMPa: 11.0,
    compressionModulusMPa: 18.5,
    thermalConductivityWPerMK: 0.28,
    nominalCompressionPct: 22,
    maxAllowableCompressionPct: 40,
  },
};

export type FastenerKind = 'metric-screw-m6' | 'metric-screw-m8' | 'anchor-bolt-m10' | 'stainless-rivet-4.8';

export interface FastenerSpec {
  readonly kind: FastenerKind;
  readonly labelCs: string;
  /** Průměr dříku (mm). */
  readonly diameterMm: number;
  /** Jmenovitá tahová únosnost (kN). */
  readonly yieldCapacityKn: number;
  /** Axiální tuhost šroubu/kotvy k_fastener (N/mm). */
  readonly axialStiffnessNPerMm: number;
  /** Doporučený utahovací moment M_A (N·m). */
  readonly recommendedTorqueNm: number;
  /** Sklzová/smyková únosnost v řezu (kN). */
  readonly shearCapacityKn: number;
}

export const FASTENER_LIBRARY: Readonly<Record<FastenerKind, FastenerSpec>> = {
  'metric-screw-m6': {
    kind: 'metric-screw-m6',
    labelCs: 'Metrický šroub DIN 912 M6 (A2-70 nerez)',
    diameterMm: 6.0,
    yieldCapacityKn: 12.4,
    axialStiffnessNPerMm: 185_000,
    recommendedTorqueNm: 9.8,
    shearCapacityKn: 7.6,
  },
  'metric-screw-m8': {
    kind: 'metric-screw-m8',
    labelCs: 'Metrický šroub DIN 912 M8 (A2-70 nerez)',
    diameterMm: 8.0,
    yieldCapacityKn: 22.5,
    axialStiffnessNPerMm: 310_000,
    recommendedTorqueNm: 24.0,
    shearCapacityKn: 13.9,
  },
  'anchor-bolt-m10': {
    kind: 'anchor-bolt-m10',
    labelCs: 'Rámová ocelová kotva M10 do betonu / zdiva',
    diameterMm: 10.0,
    yieldCapacityKn: 34.0,
    axialStiffnessNPerMm: 420_000,
    recommendedTorqueNm: 45.0,
    shearCapacityKn: 21.5,
  },
  'stainless-rivet-4.8': {
    kind: 'stainless-rivet-4.8',
    labelCs: 'Trhací nýt nerez/nerez Ø 4,8 mm pro rohové vložky',
    diameterMm: 4.8,
    yieldCapacityKn: 5.1,
    axialStiffnessNPerMm: 95_000,
    recommendedTorqueNm: 0,
    shearCapacityKn: 4.3,
  },
};

export interface JointAssemblyInput {
  readonly jointNodeId: string;
  readonly fastenerKind: FastenerKind;
  readonly fastenerCount: number;
  readonly gasketKind: GasketMaterialKind;
  readonly gasketLengthMm: number;
  readonly gasketCrossSectionMm2: number;
  /** Aplikované zatížení v uzlu (síla v ose N, např. od větru nebo předpětí). */
  readonly appliedAxialForceN: number;
  /** Aplikovaná smyková síla v uzlu (N). */
  readonly appliedShearForceN: number;
  readonly appliedTorqueNm?: number;
}

export interface JointAssemblyEvaluation {
  readonly jointNodeId: string;
  readonly fastener: FastenerSpec;
  readonly gasket: GasketMaterialSpec;
  readonly totalAxialStiffnessNPerMm: number;
  readonly totalGasketStiffnessNPerMm: number;
  readonly fastenerPreloadForceN: number;
  readonly resultingAxialDisplacementMm: number;
  readonly resultingGasketCompressionPct: number;
  readonly gasketWithinLimits: boolean;
  readonly fastenerSafetyFactorYield: number;
  readonly fastenerSafetyFactorShear: number;
  readonly jointSecure: boolean;
  readonly diagnostics_cs: string;
}

/**
 * Vyhodnotí chování a únosnost montážního/spojovacího uzlu včetně tuhosti šroubů,
 * předpětí utahovacího momentu a stlačení těsnění EPDM/silikonu pod zatížením.
 */
export function evaluateJointAssemblyNode(
  input: JointAssemblyInput,
): JointAssemblyEvaluation {
  const fastener = FASTENER_LIBRARY[input.fastenerKind];
  const gasket = GASKET_MATERIAL_LIBRARY[input.gasketKind];

  const nFasteners = Math.max(1, input.fastenerCount);
  const totalAxialStiffnessNPerMm = fastener.axialStiffnessNPerMm * nFasteners;

  // Tuhost těsnění v tlaku k_gasket = (E_compression * Area) / thickness
  const nominalThicknessMm = 6.0;
  const totalGasketStiffnessNPerMm =
    (gasket.compressionModulusMPa * Math.max(10, input.gasketCrossSectionMm2) * Math.max(1, input.gasketLengthMm / 100)) /
    nominalThicknessMm;

  // Předpětí šroubů od utahovacího momentu M_A ≈ 0.2 * F_preload * d
  const torqueNm = input.appliedTorqueNm ?? fastener.recommendedTorqueNm;
  const dM = Math.max(0.001, fastener.diameterMm * 0.001); // v metrech
  const fastenerPreloadForceN =
    torqueNm > 0 ? Math.round((torqueNm / (0.2 * dM)) * nFasteners * 100) / 100 : nFasteners * 1500;

  const netAxialLoadN = fastenerPreloadForceN + input.appliedAxialForceN;
  const resultingAxialDisplacementMm =
    Math.round((netAxialLoadN / Math.max(1, totalAxialStiffnessNPerMm + totalGasketStiffnessNPerMm)) * 10000) / 10000;

  const totalCompressionMm = Math.max(0, (nominalThicknessMm * gasket.nominalCompressionPct) / 100 + resultingAxialDisplacementMm);
  const resultingGasketCompressionPct =
    Math.round((totalCompressionMm / nominalThicknessMm) * 100 * 10) / 10;
  const gasketWithinLimits =
    resultingGasketCompressionPct >= gasket.nominalCompressionPct * 0.6 &&
    resultingGasketCompressionPct <= gasket.maxAllowableCompressionPct;

  const maxAxialLoadPerFastener = Math.abs(netAxialLoadN) / nFasteners;
  const maxShearLoadPerFastener = Math.abs(input.appliedShearForceN) / nFasteners;

  const yieldCapacityN = fastener.yieldCapacityKn * 1000;
  const shearCapacityN = fastener.shearCapacityKn * 1000;

  const fastenerSafetyFactorYield =
    maxAxialLoadPerFastener > 1e-6 ? Math.round((yieldCapacityN / maxAxialLoadPerFastener) * 100) / 100 : 999;
  const fastenerSafetyFactorShear =
    maxShearLoadPerFastener > 1e-6 ? Math.round((shearCapacityN / maxShearLoadPerFastener) * 100) / 100 : 999;

  const jointSecure =
    fastenerSafetyFactorYield >= 1.5 && fastenerSafetyFactorShear >= 1.5 && gasketWithinLimits;

  return {
    jointNodeId: input.jointNodeId,
    fastener,
    gasket,
    totalAxialStiffnessNPerMm,
    totalGasketStiffnessNPerMm,
    fastenerPreloadForceN,
    resultingAxialDisplacementMm,
    resultingGasketCompressionPct,
    gasketWithinLimits,
    fastenerSafetyFactorYield,
    fastenerSafetyFactorShear,
    jointSecure,
    diagnostics_cs: `Spoj "${input.jointNodeId}" (${fastener.labelCs} + ${gasket.labelCs}): předpětí=${fastenerPreloadForceN} N, stlačení těsnění=${resultingGasketCompressionPct}%, bezpečnost v tahu=${fastenerSafetyFactorYield}, smyku=${fastenerSafetyFactorShear} [${jointSecure ? 'BEZPEČNÝ' : 'KONTROLA UZNELU'}].`,
  };
}
