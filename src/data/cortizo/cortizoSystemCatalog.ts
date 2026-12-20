import {
  ALUMINUM_DENSITY_G_PER_CM3,
  PROFILE_SCHEMA_VERSION,
  type ProfileRecord,
} from './schema';
import {
  EN_AW_6063_CONSTANTS,
  assertCortizoProfileForDag,
  type ValidatedCortizoDagProfile,
} from './dagProfileGuards';

/**
 * Katalogová registrace specifických architektonických systémů Cortizo pro DAG solver:
 * - COR 2000 (standardní provedení),
 * - COR 2000 Corredera (posuvná varianta s dvoukolejnicovým vedením a koncovými dorazy),
 * - COR Vision (minimalistický posuvný systém s přerušeným tepelným mostem),
 * - COR 4200 (posuvný systém s tepelným mostem pro velkoformátová okna a dveře).
 */

export type CortizoSystemKey =
  | 'COR-2000'
  | 'COR-2000-CORREDERA'
  | 'COR-VISION'
  | 'COR-4200';

export interface CortizoCrossSectionMatrix {
  readonly areaMm2: number;
  readonly inertiaIxMm4: number;
  readonly inertiaIyMm4: number;
  readonly sectionModulusWxMm3: number;
  readonly torsionalConstantJmm4: number;
  readonly nominalUfWPerM2K: number;
  readonly ctePerK: number;
}

export interface CortizoSlidingSpec {
  readonly supportsLinearSlide: boolean;
  readonly defaultTrackCount: number;
  readonly trackWidthMm: number;
  readonly interlockOverlapMm: number;
  readonly endStopBufferMm: number;
  readonly rollingFrictionCoeff: number;
  readonly maxSashWeightKg: number;
}

export interface RegisteredCortizoSystemEntry {
  readonly systemKey: CortizoSystemKey;
  readonly rawProfile: ProfileRecord;
  readonly dagProfile: ValidatedCortizoDagProfile;
  readonly crossSectionMatrix: CortizoCrossSectionMatrix;
  readonly slidingSpec: CortizoSlidingSpec;
  readonly thresholdProfileCode: string;
  readonly fanlightTransomCode: string;
  readonly gasketProfileCode: string;
  readonly gasketNominalCompressionMm: number;
}

export interface ThermalCrossSectionState {
  readonly systemKey: CortizoSystemKey;
  readonly spanMm: number;
  readonly deltaTempC: number;
  readonly linearThermalDilationMm: number;
  readonly expandedSpanMm: number;
  readonly effectiveAreaMm2: number;
  readonly effectiveInertiaIxMm4: number;
  readonly effectiveInertiaIyMm4: number;
  readonly effectiveSectionModulusWxMm3: number;
  readonly thermallyAdjustedClearanceMm: number;
  readonly effectiveYoungsModulusMPa: number;
}

const CATALOG_RAW_SYSTEMS: Readonly<
  Record<
    CortizoSystemKey,
    {
      readonly raw: ProfileRecord;
      readonly matrix: CortizoCrossSectionMatrix;
      readonly slidingSpec: CortizoSlidingSpec;
      readonly thresholdProfileCode: string;
      readonly fanlightTransomCode: string;
      readonly gasketProfileCode: string;
      readonly gasketNominalCompressionMm: number;
    }
  >
> = {
  'COR-2000': {
    raw: {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      code: '2001',
      category: 'Otvíravý rám',
      system: 'COR 2000',
      type: 'Rám 45 mm bez PTM',
      descriptionCs: 'Cortizo COR 2000 obvodový rám 45 mm pro okna a interiérové sestavy',
      descriptionEs: 'Marco 45 mm COR 2000',
      weightGPerM: 1296,
      surfaceDm2PerM: 2.15,
      depthMm: 45,
      note: 'Registrováno pro DAG solver COR 2000',
      approximate: false,
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [0, 0], end: [45, 0] },
          { kind: 'line', start: [45, 0], end: [45, 48] },
          { kind: 'line', start: [45, 48], end: [0, 48] },
          { kind: 'line', start: [0, 48], end: [0, 0] },
        ],
        holes: [],
      },
    },
    matrix: {
      areaMm2: Math.round((1296 / ALUMINUM_DENSITY_G_PER_CM3) * 100) / 100,
      inertiaIxMm4: 182_400,
      inertiaIyMm4: 118_500,
      sectionModulusWxMm3: 7_600,
      torsionalConstantJmm4: 64_200,
      nominalUfWPerM2K: 5.4,
      ctePerK: EN_AW_6063_CONSTANTS.ctePerK,
    },
    slidingSpec: {
      supportsLinearSlide: false,
      defaultTrackCount: 0,
      trackWidthMm: 45,
      interlockOverlapMm: 0,
      endStopBufferMm: 0,
      rollingFrictionCoeff: 0,
      maxSashWeightKg: 90,
    },
    thresholdProfileCode: '2090-PRAH',
    fanlightTransomCode: '2014-SVETLIK',
    gasketProfileCode: '261110-EPDM-KROK',
    gasketNominalCompressionMm: 1.8,
  },
  'COR-2000-CORREDERA': {
    raw: {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      code: '2200',
      category: 'Posuvný rám dvoukolejnicový',
      system: 'COR 2000 Corredera',
      type: 'Posuvná varianta COR 2000',
      descriptionCs: 'Cortizo COR 2000 Corredera posuvný dvoukolejnicový rám s kolejnicemi a dorazy',
      descriptionEs: 'Marco 2 carriles COR 2000 Corredera',
      weightGPerM: 1755,
      surfaceDm2PerM: 2.84,
      depthMm: 60,
      note: 'Posuvná varianta COR 2000 integrovaná do kinematického DAG solveru',
      approximate: false,
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [0, 0], end: [60, 0] },
          { kind: 'line', start: [60, 0], end: [60, 52] },
          { kind: 'line', start: [60, 52], end: [0, 52] },
          { kind: 'line', start: [0, 52], end: [0, 0] },
        ],
        holes: [],
      },
    },
    matrix: {
      areaMm2: Math.round((1755 / ALUMINUM_DENSITY_G_PER_CM3) * 100) / 100,
      inertiaIxMm4: 248_900,
      inertiaIyMm4: 205_300,
      sectionModulusWxMm3: 9_570,
      torsionalConstantJmm4: 91_400,
      nominalUfWPerM2K: 5.1,
      ctePerK: EN_AW_6063_CONSTANTS.ctePerK,
    },
    slidingSpec: {
      supportsLinearSlide: true,
      defaultTrackCount: 2,
      trackWidthMm: 60,
      interlockOverlapMm: 34,
      endStopBufferMm: 16,
      rollingFrictionCoeff: 0.015,
      maxSashWeightKg: 140,
    },
    thresholdProfileCode: '2291-POSUV-PRAH',
    fanlightTransomCode: '2218-NADSVETLIK',
    gasketProfileCode: '261140-KARTAC-STEP',
    gasketNominalCompressionMm: 2.1,
  },
  'COR-VISION': {
    raw: {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      code: '7401',
      category: 'Minimalistický posuvný rám',
      system: 'COR Vision',
      type: 'Posuvný systém s PTM',
      descriptionCs: 'Cortizo COR Vision posuvný rám se skrytým křídlem a 20 mm sloupkem',
      descriptionEs: 'Marco perimetral COR Vision RPT',
      weightGPerM: 3429,
      surfaceDm2PerM: 4.12,
      depthMm: 116,
      ptmMm: 32,
      note: 'Minimalistický posuvný systém COR Vision s přerušeným tepelným mostem PA66 GF25',
      approximate: false,
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [0, 0], end: [116, 0] },
          { kind: 'line', start: [116, 0], end: [116, 68] },
          { kind: 'line', start: [116, 68], end: [0, 68] },
          { kind: 'line', start: [0, 68], end: [0, 0] },
        ],
        holes: [],
      },
    },
    matrix: {
      areaMm2: Math.round((3429 / ALUMINUM_DENSITY_G_PER_CM3) * 100) / 100,
      inertiaIxMm4: 842_000,
      inertiaIyMm4: 1_120_000,
      sectionModulusWxMm3: 24_760,
      torsionalConstantJmm4: 295_000,
      nominalUfWPerM2K: 1.45,
      ctePerK: EN_AW_6063_CONSTANTS.ctePerK,
    },
    slidingSpec: {
      supportsLinearSlide: true,
      defaultTrackCount: 2,
      trackWidthMm: 116,
      interlockOverlapMm: 20,
      endStopBufferMm: 24,
      rollingFrictionCoeff: 0.008,
      maxSashWeightKg: 400,
    },
    thresholdProfileCode: '7490-PRAH-ZAPUST',
    fanlightTransomCode: '7422-SVETLIK-RPT',
    gasketProfileCode: '264020-EPDM-TROJITE',
    gasketNominalCompressionMm: 2.5,
  },
  'COR-4200': {
    raw: {
      schemaVersion: PROFILE_SCHEMA_VERSION,
      code: '4201',
      category: 'Posuvný systém RPT',
      system: 'COR 4200',
      type: 'Posuvný rám s tepelným mostem',
      descriptionCs: 'Cortizo COR 4200 posuvný rám s tepelným mostem pro okna a dveře',
      descriptionEs: 'Marco perimetral COR 4200 RPT',
      weightGPerM: 2376,
      surfaceDm2PerM: 3.35,
      depthMm: 82,
      ptmMm: 24,
      note: 'Posuvný systém COR 4200 s přerušeným tepelným mostem registrovaný do DAG solveru',
      approximate: false,
      crossSection: {
        source: 'contour',
        outerLoop: [
          { kind: 'line', start: [0, 0], end: [82, 0] },
          { kind: 'line', start: [82, 0], end: [82, 56] },
          { kind: 'line', start: [82, 56], end: [0, 56] },
          { kind: 'line', start: [0, 56], end: [0, 0] },
        ],
        holes: [],
      },
    },
    matrix: {
      areaMm2: Math.round((2376 / ALUMINUM_DENSITY_G_PER_CM3) * 100) / 100,
      inertiaIxMm4: 492_000,
      inertiaIyMm4: 586_000,
      sectionModulusWxMm3: 17_570,
      torsionalConstantJmm4: 174_500,
      nominalUfWPerM2K: 1.9,
      ctePerK: EN_AW_6063_CONSTANTS.ctePerK,
    },
    slidingSpec: {
      supportsLinearSlide: true,
      defaultTrackCount: 2,
      trackWidthMm: 82,
      interlockOverlapMm: 30,
      endStopBufferMm: 20,
      rollingFrictionCoeff: 0.011,
      maxSashWeightKg: 240,
    },
    thresholdProfileCode: '4290-PRAH-RPT',
    fanlightTransomCode: '4215-NADSVETLIK-RPT',
    gasketProfileCode: '263210-EPDM-KROK-RPT',
    gasketNominalCompressionMm: 2.2,
  },
};

/**
 * Registruje specifické systémy Cortizo (COR 2000, COR 2000 Corredera, COR Vision, COR 4200)
 * do validovaného slovníku pro DAG solver.
 */
export function registerCortizoSystemProfilesForDag(
  systemKeys: readonly CortizoSystemKey[] = [
    'COR-2000',
    'COR-2000-CORREDERA',
    'COR-VISION',
    'COR-4200',
  ],
): Readonly<Record<CortizoSystemKey, RegisteredCortizoSystemEntry>> {
  const out = {} as Record<CortizoSystemKey, RegisteredCortizoSystemEntry>;

  for (const key of systemKeys) {
    const spec = CATALOG_RAW_SYSTEMS[key];
    const dagProfile = assertCortizoProfileForDag(spec.raw);
    out[key] = {
      systemKey: key,
      rawProfile: spec.raw,
      dagProfile,
      crossSectionMatrix: spec.matrix,
      slidingSpec: spec.slidingSpec,
      thresholdProfileCode: spec.thresholdProfileCode,
      fanlightTransomCode: spec.fanlightTransomCode,
      gasketProfileCode: spec.gasketProfileCode,
      gasketNominalCompressionMm: spec.gasketNominalCompressionMm,
    };
  }

  return out;
}

/**
 * Získá konkrétní registrovaný systém Cortizo podle klíče.
 */
export function getRegisteredCortizoSystem(
  systemKey: CortizoSystemKey,
): RegisteredCortizoSystemEntry {
  const map = registerCortizoSystemProfilesForDag([systemKey]);
  return map[systemKey];
}

/**
 * Aktualizuje matice průřezů a vypočítá tepelnou dilataci profilu ΔL = L · α · ΔT
 * včetně teplotně korigovaného modulu pružnosti E(T) a dilatační vůle spáry.
 */
export function computeCrossSectionThermalMatrix(
  entry: RegisteredCortizoSystemEntry,
  spanMm: number,
  deltaTempC: number,
  nominalClearanceMm = 4.0,
): ThermalCrossSectionState {
  const alpha = entry.crossSectionMatrix.ctePerK;
  const strain = alpha * deltaTempC;
  const linearThermalDilationMm = Math.round(spanMm * strain * 10000) / 10000;
  const expandedSpanMm = Math.round((spanMm + linearThermalDilationMm) * 10000) / 10000;

  // Termická korekce průřezových charakteristik (plocha roste s (1 + ε)^2, I roste s (1 + ε)^4)
  const scale1 = 1 + strain;
  const scale2 = scale1 * scale1;
  const scale3 = scale2 * scale1;
  const scale4 = scale2 * scale2;

  // Teplotní pokles E-modulu hliníku (~0.045 % / K nad referenčních 20 °C)
  const modulusTempFactor = Math.max(0.85, 1 - Math.max(0, deltaTempC) * 0.00045);
  const effectiveYoungsModulusMPa =
    Math.round(entry.dagProfile.youngsModulusMPa * modulusTempFactor * 10) / 10;

  return {
    systemKey: entry.systemKey,
    spanMm,
    deltaTempC,
    linearThermalDilationMm,
    expandedSpanMm,
    effectiveAreaMm2: Math.round(entry.crossSectionMatrix.areaMm2 * scale2 * 100) / 100,
    effectiveInertiaIxMm4: Math.round(entry.crossSectionMatrix.inertiaIxMm4 * scale4),
    effectiveInertiaIyMm4: Math.round(entry.crossSectionMatrix.inertiaIyMm4 * scale4),
    effectiveSectionModulusWxMm3:
      Math.round(entry.crossSectionMatrix.sectionModulusWxMm3 * scale3 * 10) / 10,
    thermallyAdjustedClearanceMm:
      Math.round((nominalClearanceMm - Math.max(0, linearThermalDilationMm)) * 1000) / 1000,
    effectiveYoungsModulusMPa,
  };
}
