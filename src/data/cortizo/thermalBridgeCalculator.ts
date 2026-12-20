import {
  EN_AW_6063_CONSTANTS,
  PA66_GF25_CONSTANTS,
  type ValidatedCortizoDagProfile,
} from './dagProfileGuards';
import {
  CortizoProfileBoundaryParser,
  type IsothermPoint,
  type ProfileBoundary,
} from './profileBoundaryParser';

/**
 * Třída pro výpočet tepelných mostů specificky pro profily systému Cortizo.
 * Propojuje materiálové konstanty (EN AW-6063, PA66 GF25) a geometrickou obálku
 * (`ProfileBoundary`) s izotermickými body a uzly DAG grafu pro navazující
 * termomechanickou analýzu a 5-osé NC obrábění.
 */

export interface ThermalBridgeCatalogConstants {
  readonly system: string;
  readonly aluminumCtePerK: number;
  readonly youngsModulusMPa: number;
  readonly yieldStrengthMPa: number;
  readonly thermalBreakMaterial: string;
  readonly thermalBreakConductivityWPerMK: number;
  readonly ptmMm: number;
  readonly hasThermalBreak: boolean;
}

export interface ThermalBridgeEvaluationInput {
  readonly profile: ValidatedCortizoDagProfile;
  readonly boundary: ProfileBoundary;
  readonly lengthMm: number;
  readonly exteriorTempC: number;
  readonly interiorTempC?: number;
  readonly referenceTempC?: number;
  readonly designLoadN?: number;
}

export interface ThermalBridgeCalculationResult {
  readonly profileCode: string;
  readonly system: string;
  readonly constants: ThermalBridgeCatalogConstants;
  readonly exteriorTempC: number;
  readonly interiorTempC: number;
  readonly deltaTFromReferenceK: number;
  readonly ufEstimateWPerM2K: number;
  readonly axialThermalExpansionMm: number;
  readonly thermalBowEstimateMm: number;
  readonly thermalStressEstimateMPa: number;
  readonly interiorSurfaceTempC: number;
  readonly condensationRisk: boolean;
  readonly isotherms: readonly IsothermPoint[];
  readonly verifiedFromCatalog: boolean;
  readonly approximate: boolean;
  readonly notice_cs: string;
}

export interface ThermalBridgeDagNodeSpec {
  readonly id: string;
  readonly kind: 'result';
  readonly label: string;
  readonly dependsOn: readonly string[];
  readonly payload: Readonly<Record<string, unknown>>;
  readonly approximate: boolean;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export class CortizoThermalBridgeCalculator {
  private readonly parser: CortizoProfileBoundaryParser;

  constructor(parser: CortizoProfileBoundaryParser = new CortizoProfileBoundaryParser()) {
    this.parser = parser;
  }

  /**
   * Extrahuje materiálové a tepelné konstanty přímo z validovaného profilu Cortizo.
   */
  extractCatalogConstants(profile: ValidatedCortizoDagProfile): ThermalBridgeCatalogConstants {
    return {
      system: profile.system,
      aluminumCtePerK: profile.aluminumCtePerK ?? EN_AW_6063_CONSTANTS.ctePerK,
      youngsModulusMPa: profile.youngsModulusMPa ?? EN_AW_6063_CONSTANTS.youngsModulusMPa,
      yieldStrengthMPa: profile.yieldStrengthMPa ?? EN_AW_6063_CONSTANTS.yieldStrengthMPa,
      thermalBreakMaterial: profile.hasThermalBreak
        ? profile.thermalBreakMaterial
        : PA66_GF25_CONSTANTS.materialLabel + ' (chybí)',
      thermalBreakConductivityWPerMK: profile.thermalBreakConductivityWPerMK,
      ptmMm: profile.ptmMm,
      hasThermalBreak: profile.hasThermalBreak,
    };
  }

  /**
   * Vyhodnotí tepelný most, orientační Uf, osovou dilataci, tepelný průhyb
   * a izotermické body profilu Cortizo.
   */
  evaluate(input: ThermalBridgeEvaluationInput): ThermalBridgeCalculationResult {
    const constants = this.extractCatalogConstants(input.profile);
    const tInt = input.interiorTempC ?? 21;
    const tRef = input.referenceTempC ?? 20;
    const deltaTRef = input.exteriorTempC - tRef;

    const isotherms = this.parser.extractIsothermPoints(input.boundary, {
      exteriorTempC: input.exteriorTempC,
      interiorTempC: tInt,
      samples: 9,
    });

    const interiorSurfaceTempC = isotherms[isotherms.length - 1]!.temperatureC;
    const condensationRisk =
      !constants.hasThermalBreak || (input.exteriorTempC <= 0 && interiorSurfaceTempC < 12.6);

    // Orientační součinitel prostupu tepla Uf (W/m²K) podle šířky tepelného mostu PA66
    const ufEstimateWPerM2K = constants.hasThermalBreak
      ? r3(Math.max(1.15, Math.min(3.2, 2.8 - Math.max(10, constants.ptmMm) * 0.042)))
      : 5.8;

    const axialThermalExpansionMm = r3(
      input.lengthMm * constants.aluminumCtePerK * deltaTRef,
    );

    // Orientační bimetalický průhyb rámu od rozdílu teplot (exteriér vs interiér)
    const acrossDeltaT = Math.abs(tInt - input.exteriorTempC);
    const spanM = input.lengthMm / 1000;
    const thermalBowEstimateMm = r3(
      (acrossDeltaT * spanM * spanM * 0.14) / Math.max(0.5, input.boundary.heightMm / 40),
    );

    // Odhad částečně omezeného tepelného napětí + vnějšího zatížení větrem
    const restraintFactor = 0.25;
    const thermalStressMPa = Math.abs(
      constants.youngsModulusMPa * constants.aluminumCtePerK * deltaTRef * restraintFactor,
    );
    const windStressMPa =
      ((input.designLoadN ?? 120) * Math.max(100, input.lengthMm) * 0.25 * (input.boundary.heightMm * 0.5)) /
      Math.max(1000, input.profile.estimatedInertiaMm4);
    const thermalStressEstimateMPa = r3(thermalStressMPa + windStressMPa);

    const notice_cs = input.profile.verifiedFromCatalog
      ? `Tepelný most profilu ${input.profile.code} spočten ze zadané geometrie; hodnoty Uf a průhybu jsou orientační (nenahrazují certifikovaný výpočet EN ISO 10077-2).`
      : `Profil ${input.profile.code} nemá ověřenou DXF/PDF konturu — tepelný most i materiálové odezvy jsou orientační.`;

    return {
      profileCode: input.profile.code,
      system: input.profile.system,
      constants,
      exteriorTempC: input.exteriorTempC,
      interiorTempC: tInt,
      deltaTFromReferenceK: r3(deltaTRef),
      ufEstimateWPerM2K,
      axialThermalExpansionMm,
      thermalBowEstimateMm,
      thermalStressEstimateMPa,
      interiorSurfaceTempC,
      condensationRisk,
      isotherms,
      verifiedFromCatalog: input.profile.verifiedFromCatalog,
      approximate: !input.profile.verifiedFromCatalog || true,
      notice_cs,
    };
  }

  /**
   * Převede výsledek tepelného mostu přímo na definici uzlu DAG grafu
   * navázaného na uzel profilu a geometrického řezu.
   */
  toDagNodeSpec(
    result: ThermalBridgeCalculationResult,
    dependsOnNodeIds: readonly string[],
  ): ThermalBridgeDagNodeSpec {
    return {
      id: `thermal_bridge:${result.profileCode}`,
      kind: 'result',
      label: `Tepelný most ${result.profileCode} (${result.system})`,
      dependsOn: dependsOnNodeIds,
      payload: {
        profileCode: result.profileCode,
        system: result.system,
        ufEstimateWPerM2K: result.ufEstimateWPerM2K,
        axialThermalExpansionMm: result.axialThermalExpansionMm,
        thermalBowEstimateMm: result.thermalBowEstimateMm,
        thermalStressEstimateMPa: result.thermalStressEstimateMPa,
        interiorSurfaceTempC: result.interiorSurfaceTempC,
        condensationRisk: result.condensationRisk,
        thermalBreakMaterial: result.constants.thermalBreakMaterial,
        conductivityWPerMK: result.constants.thermalBreakConductivityWPerMK,
        ptmMm: result.constants.ptmMm,
        isothermCount: result.isotherms.length,
        isotherms: result.isotherms,
      },
      approximate: result.approximate,
    };
  }

  /**
   * Namapuje tepelné vodivosti λ (W/m·K) z konfigurace Cortizo přímo na uzly
   * grafu závislostí (`profile:{code}`), aby termomechanický solver pracoval
   * s materiálovými vlastnostmi specifickými pro každou sérii profilů.
   */
  mapThermalConductivity(
    profiles: readonly ValidatedCortizoDagProfile[],
    config: ThermalConfig = DEFAULT_CORTIZO_THERMAL_CONFIG,
  ): readonly ThermalConductivityNodeMapping[] {
    return profiles.map((profile) => {
      const seriesOverride = config.seriesConductivityOverrides?.[profile.system];
      const aluminumLambda = seriesOverride?.aluminumWPerMK ?? config.aluminumWPerMK;
      const thermalBreakLambda = profile.hasThermalBreak
        ? (seriesOverride?.thermalBreakWPerMK ?? config.polyamideBreakWPerMK)
        : aluminumLambda;
      const effectiveLambda = profile.hasThermalBreak
        ? r3((thermalBreakLambda * 0.72 + aluminumLambda * 0.28) / Math.max(1, 1 + profile.ptmMm * 0.03))
        : aluminumLambda;
      const thermalResistanceM2KPerW = r3(
        (Math.max(10, profile.depthMm) / 1000) / Math.max(0.05, effectiveLambda),
      );

      return {
        nodeId: `profile:${profile.code}`,
        profileCode: profile.code,
        system: profile.system,
        aluminumLambdaWPerMK: aluminumLambda,
        thermalBreakLambdaWPerMK: thermalBreakLambda,
        gasketLambdaWPerMK: config.epdmGasketWPerMK,
        effectiveLambdaWPerMK: effectiveLambda,
        thermalResistanceM2KPerW,
        hasThermalBreak: profile.hasThermalBreak,
        sourceOverrideApplied: Boolean(seriesOverride),
      };
    });
  }

  /**
   * Vypočítá 4×4 tepelnou deformační matici (column-major) zohledňující
   * rovnoměrnou osovou dilataci i teplotní gradient mezi exteriérem a interiérem.
   */
  computeThermalDeformationMatrix(
    input: ThermalDeformationMatrixInput,
  ): ThermalDeformationMatrixResult {
    const tRef = input.referenceTempC ?? 20;
    const avgTemp = (input.exteriorTempC + input.interiorTempC) * 0.5;
    const uniformDeltaT = avgTemp - tRef;
    const gradientDeltaT = input.interiorTempC - input.exteriorTempC;
    const axialExpansionStrain = input.ctePerK * uniformDeltaT + (input.extraAxialStrain ?? 0);
    const scaleZ = 1 + axialExpansionStrain;

    // Gradient napříč výškou průřezu vyvolává bimetalický průhyb a sklon osy
    const curvaturePerMm = (input.ctePerK * gradientDeltaT) / Math.max(10, input.sectionHeightMm);
    const thermalBowMm = r3(0.125 * curvaturePerMm * input.lengthMm * input.lengthMm);
    const endSlopeRad = curvaturePerMm * input.lengthMm * 0.5;

    // Column-major 4×4 matice pro přímé nahrání do WebGPU uniform bufferu
    const matrixColMajor = new Float32Array([
      1, 0, 0, 0,
      0, 1, endSlopeRad, 0,
      0, -endSlopeRad, scaleZ, 0,
      0, thermalBowMm, 0, 1,
    ]);

    return {
      matrixColMajor,
      uniformDeltaT: r3(uniformDeltaT),
      gradientDeltaT: r3(gradientDeltaT),
      axialExpansionStrain,
      thermalBowMm,
      endSlopeRad,
    };
  }
}

export interface ThermalSeriesOverride {
  readonly aluminumWPerMK?: number;
  readonly thermalBreakWPerMK?: number;
}

export interface ThermalConfig {
  readonly aluminumWPerMK: number;
  readonly polyamideBreakWPerMK: number;
  readonly epdmGasketWPerMK: number;
  readonly seriesConductivityOverrides?: Readonly<Record<string, ThermalSeriesOverride>>;
}

export const DEFAULT_CORTIZO_THERMAL_CONFIG: ThermalConfig = {
  aluminumWPerMK: 160,
  polyamideBreakWPerMK: 0.3,
  epdmGasketWPerMK: 0.25,
  seriesConductivityOverrides: {
    'COR 70 Evolution': { aluminumWPerMK: 160, thermalBreakWPerMK: 0.28 },
    'COR 60': { aluminumWPerMK: 160, thermalBreakWPerMK: 0.3 },
    'COR 2000': { aluminumWPerMK: 160, thermalBreakWPerMK: 160 },
  },
};

export interface ThermalConductivityNodeMapping {
  readonly nodeId: string;
  readonly profileCode: string;
  readonly system: string;
  readonly aluminumLambdaWPerMK: number;
  readonly thermalBreakLambdaWPerMK: number;
  readonly gasketLambdaWPerMK: number;
  readonly effectiveLambdaWPerMK: number;
  readonly thermalResistanceM2KPerW: number;
  readonly hasThermalBreak: boolean;
  readonly sourceOverrideApplied: boolean;
}

export interface ThermalDeformationMatrixInput {
  readonly lengthMm: number;
  readonly sectionHeightMm: number;
  readonly ctePerK: number;
  readonly exteriorTempC: number;
  readonly interiorTempC: number;
  readonly referenceTempC?: number;
  readonly extraAxialStrain?: number;
}

export interface ThermalDeformationMatrixResult {
  readonly matrixColMajor: Float32Array;
  readonly uniformDeltaT: number;
  readonly gradientDeltaT: number;
  readonly axialExpansionStrain: number;
  readonly thermalBowMm: number;
  readonly endSlopeRad: number;
}

