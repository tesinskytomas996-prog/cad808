/**
 * Parser a mapovač Cortizo BIM metadat.
 * Převede profilové geometrie na interní reprezentaci, namapuje tepelné mosty
 * (polyamidové izolační pásky), materiálové parametry a těsnění (EPDM) do uzlů grafu.
 */

export interface ThermalBreakData {
  readonly stripWidthMm: number;
  readonly stripMaterial: 'polyamide_66_gf25' | 'polyurethane';
  readonly thermalConductivityWPerMK: number;
  readonly ufValueWPerM2K: number;
}

export interface MaterialPropertiesData {
  readonly alloy: string;
  readonly temper: string;
  readonly densityKgPerM3: number;
  readonly youngModulusGpa: number;
  readonly yieldStrengthMpa: number;
  readonly surfaceTreatment: 'anodized' | 'powder_coated' | 'mill_finish';
  readonly coatingThicknessMicrons?: number;
}

export interface GasketSystemData {
  readonly centralGasketType: 'epdm_tubular' | 'coextruded';
  readonly glazingGasketType: 'epdm_wedge';
  readonly acousticRatingDb: number;
  readonly airPermeabilityClass: string;
  readonly waterTightnessClass: string;
  readonly windResistanceClass: string;
}

export interface CortizoBimProfileNode {
  readonly profileCode: string;
  readonly seriesName: string;
  readonly frameDepthMm: number;
  readonly sashDepthMm: number;
  readonly glazingMaxThicknessMm: number;
  readonly thermalBreak: ThermalBreakData;
  readonly material: MaterialPropertiesData;
  readonly gaskets: GasketSystemData;
  readonly bRepAttributes: Readonly<Record<string, string | number | boolean>>;
}

/**
 * Standardní knihovna BIM metadat pro řady Cortizo (COR 60, COR 70 Evolution, COR 4200, COR 4600).
 */
export const CORTIZO_BIM_SERIES_DEFAULTS: Readonly<Record<string, Omit<CortizoBimProfileNode, 'profileCode'>>> = {
  'COR 60': {
    seriesName: 'COR 60 Okenní a dveřní systém',
    frameDepthMm: 60,
    sashDepthMm: 68,
    glazingMaxThicknessMm: 48,
    thermalBreak: {
      stripWidthMm: 24,
      stripMaterial: 'polyamide_66_gf25',
      thermalConductivityWPerMK: 0.3,
      ufValueWPerM2K: 1.8,
    },
    material: {
      alloy: 'EN-AW-6063',
      temper: 'T5',
      densityKgPerM3: 2700,
      youngModulusGpa: 69.5,
      yieldStrengthMpa: 160,
      surfaceTreatment: 'powder_coated',
      coatingThicknessMicrons: 60,
    },
    gaskets: {
      centralGasketType: 'epdm_tubular',
      glazingGasketType: 'epdm_wedge',
      acousticRatingDb: 42,
      airPermeabilityClass: 'Class 4',
      waterTightnessClass: 'Class E1200',
      windResistanceClass: 'Class C5',
    },
    bRepAttributes: {
      hasThermalBreakFace: true,
      chamberCount: 3,
      drainageChannelWidthMm: 8,
    },
  },
  'COR 70 Evolution': {
    seriesName: 'COR 70 Evolution skrytý/standardní systém',
    frameDepthMm: 70,
    sashDepthMm: 78,
    glazingMaxThicknessMm: 55,
    thermalBreak: {
      stripWidthMm: 34,
      stripMaterial: 'polyamide_66_gf25',
      thermalConductivityWPerMK: 0.3,
      ufValueWPerM2K: 1.2,
    },
    material: {
      alloy: 'EN-AW-6063',
      temper: 'T5',
      densityKgPerM3: 2700,
      youngModulusGpa: 69.5,
      yieldStrengthMpa: 160,
      surfaceTreatment: 'anodized',
      coatingThicknessMicrons: 20,
    },
    gaskets: {
      centralGasketType: 'coextruded',
      glazingGasketType: 'epdm_wedge',
      acousticRatingDb: 46,
      airPermeabilityClass: 'Class 4',
      waterTightnessClass: 'Class E1500',
      windResistanceClass: 'Class C5',
    },
    bRepAttributes: {
      hasThermalBreakFace: true,
      chamberCount: 5,
      drainageChannelWidthMm: 10,
    },
  },
  'COR 4200 Sliding': {
    seriesName: 'COR 4200 Posuvný systém s přerušeným tepelným mostem',
    frameDepthMm: 86,
    sashDepthMm: 42,
    glazingMaxThicknessMm: 30,
    thermalBreak: {
      stripWidthMm: 14.8,
      stripMaterial: 'polyamide_66_gf25',
      thermalConductivityWPerMK: 0.3,
      ufValueWPerM2K: 2.4,
    },
    material: {
      alloy: 'EN-AW-6063',
      temper: 'T5',
      densityKgPerM3: 2700,
      youngModulusGpa: 69.5,
      yieldStrengthMpa: 160,
      surfaceTreatment: 'powder_coated',
      coatingThicknessMicrons: 60,
    },
    gaskets: {
      centralGasketType: 'coextruded',
      glazingGasketType: 'epdm_wedge',
      acousticRatingDb: 38,
      airPermeabilityClass: 'Class 3',
      waterTightnessClass: 'Class 7A',
      windResistanceClass: 'Class C4',
    },
    bRepAttributes: {
      hasThermalBreakFace: true,
      chamberCount: 3,
      rollerTrackWidthMm: 28,
    },
  },
};

/**
 * Převede vstupní BIM data nebo název řady na strukturovaný uzel s B-Rep atributy.
 */
export function parseCortizoBimMetadata(
  profileCode: string,
  seriesKey = 'COR 70 Evolution',
  customAttributes?: Partial<CortizoBimProfileNode>,
): CortizoBimProfileNode {
  const base = CORTIZO_BIM_SERIES_DEFAULTS[seriesKey] ?? CORTIZO_BIM_SERIES_DEFAULTS['COR 70 Evolution']!;

  return {
    profileCode,
    seriesName: customAttributes?.seriesName ?? base.seriesName,
    frameDepthMm: customAttributes?.frameDepthMm ?? base.frameDepthMm,
    sashDepthMm: customAttributes?.sashDepthMm ?? base.sashDepthMm,
    glazingMaxThicknessMm: customAttributes?.glazingMaxThicknessMm ?? base.glazingMaxThicknessMm,
    thermalBreak: {
      ...base.thermalBreak,
      ...(customAttributes?.thermalBreak ?? {}),
    },
    material: {
      ...base.material,
      ...(customAttributes?.material ?? {}),
    },
    gaskets: {
      ...base.gaskets,
      ...(customAttributes?.gaskets ?? {}),
    },
    bRepAttributes: {
      ...base.bRepAttributes,
      ...(customAttributes?.bRepAttributes ?? {}),
      profileCode,
    },
  };
}
