/**
 * Analytická matice tuhosti propojená se stupni volnosti (DOF) geometrického
 * DAG řešiče. Přímo integruje:
 *  - ohybovou/osovou tuhost hliníkových profilů,
 *  - redukovanou tuhost a výrobní toleranci tepelných mostů (PA66 GF25),
 *  - elastickou pružinovou tuhost a přípustné stlačení těsnění (EPDM).
 */

export interface ThermalBreakSpec {
  readonly materialLabel: string;
  /** Tuhost smyku / příčná tuhost tepelného mostu (N/mm). */
  readonly shearStiffnessNPerMm: number;
  /** Výrobní tolerance uložení tepelného mostu (mm). */
  readonly toleranceMm: number;
}

export interface GasketElasticSpec {
  readonly materialLabel: string;
  /** Elastická tuhost stlačení těsnění na uzel (N/mm). */
  readonly compressionStiffnessNPerMm: number;
  /** Nominální výška těsnění (mm). */
  readonly nominalHeightMm: number;
  /** Přípustné rozmezí stlačení (%). */
  readonly minCompressionPct: number;
  readonly maxCompressionPct: number;
}

export interface CoupledStiffnessInput {
  /** Počet svázaných stupňů volnosti / uzlů (min. 2). */
  readonly profileLengthMm: number;
  readonly profileAreaMm2: number;
  readonly profileYoungsModulusMPa?: number;
  /** Vnější zatížení působící na uzly [u0_N, u1_N] (např. síla od větru / zavírání). */
  readonly nodalLoadsN: readonly [number, number];
  readonly thermalBreak: ThermalBreakSpec;
  readonly gasket: GasketElasticSpec;
  /** Výchozí předpětí / stlačení těsnění při montáži (mm). */
  readonly gasketPreloadMm?: number;
}

export interface CoupledStiffnessResult {
  /** Globální 2×2 matice tuhosti [ [k00, k01], [k10, k11] ] (N/mm). */
  readonly stiffnessMatrixNPerMm: readonly [
    readonly [number, number],
    readonly [number, number],
  ];
  /** Vypočítané posuny stupňů volnosti [u0, u1] (mm). */
  readonly nodalDisplacementsMm: readonly [number, number];
  /** Relativní posun přes tepelný most (mm). */
  readonly thermalBreakMismatchMm: number;
  readonly thermalBreakWithinTolerance: boolean;
  /** Výsledné stlačení těsnění (%). */
  readonly gasketCompressionPct: number;
  readonly gasketWithinElasticRange: boolean;
  readonly withinTolerance: boolean;
  readonly diagnostics_cs: readonly string[];
}

export const DEFAULT_PA66_THERMAL_BREAK: ThermalBreakSpec = {
  materialLabel: 'PA66 GF25',
  shearStiffnessNPerMm: 850,
  toleranceMm: 0.45,
};

export const DEFAULT_EPDM_GASKET: GasketElasticSpec = {
  materialLabel: 'EPDM 60 ShA',
  compressionStiffnessNPerMm: 45,
  nominalHeightMm: 6.0,
  minCompressionPct: 15,
  maxCompressionPct: 45,
};

/**
 * Sestaví a vyřeší spřaženou analytickou matici tuhosti profil–tepelný most–těsnění.
 */
export function solveCoupledStiffnessWithTolerances(
  input: CoupledStiffnessInput,
): CoupledStiffnessResult {
  const E = input.profileYoungsModulusMPa ?? 69000;
  const L = Math.max(10, input.profileLengthMm);
  const kProfile = (E * Math.max(10, input.profileAreaMm2)) / L;
  const kTB = Math.max(1, input.thermalBreak.shearStiffnessNPerMm);
  const kGasket = Math.max(0.5, input.gasket.compressionStiffnessNPerMm);

  // 2-DOF model:
  // u0 = vnější skořepina profilu (zatížena větrem/předpětím, podložena těsněním kGasket)
  // u1 = vnitřní skořepina přes tepelný most (spojena s u0 pružinou kTB a uchycena přes kProfile)
  const k00 = kTB + kGasket;
  const k01 = -kTB;
  const k10 = -kTB;
  const k11 = kTB + kProfile;

  const det = k00 * k11 - k01 * k10;
  if (Math.abs(det) < 1e-12) {
    throw new Error('Matice tuhosti je singulární — zkontrolujte okrajové podmínky uložení.');
  }

  const [f0, f1] = input.nodalLoadsN;
  const u0 = (k11 * f0 - k01 * f1) / det;
  const u1 = (-k10 * f0 + k00 * f1) / det;

  const thermalBreakMismatchMm = Math.abs(u0 - u1);
  const thermalBreakWithinTolerance =
    thermalBreakMismatchMm <= input.thermalBreak.toleranceMm + 1e-6;

  const preloadMm = Math.max(0, input.gasketPreloadMm ?? input.gasket.nominalHeightMm * 0.25);
  const totalCompressionMm = Math.max(0, preloadMm + Math.max(0, u0));
  const gasketCompressionPct =
    (totalCompressionMm / Math.max(0.5, input.gasket.nominalHeightMm)) * 100;
  const gasketWithinElasticRange =
    gasketCompressionPct >= input.gasket.minCompressionPct - 1e-6 &&
    gasketCompressionPct <= input.gasket.maxCompressionPct + 1e-6;

  const diagnostics: string[] = [];
  if (!thermalBreakWithinTolerance) {
    diagnostics.push(
      `Prokluz tepelného mostu (${thermalBreakMismatchMm.toFixed(3)} mm) překračuje toleranci ${input.thermalBreak.toleranceMm} mm.`,
    );
  }
  if (!gasketWithinElasticRange) {
    diagnostics.push(
      `Stlačení těsnění (${gasketCompressionPct.toFixed(1)} %) je mimo elastický rozsah ${input.gasket.minCompressionPct}–${input.gasket.maxCompressionPct} %.`,
    );
  }

  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  return {
    stiffnessMatrixNPerMm: [
      [r4(k00), r4(k01)],
      [r4(k10), r4(k11)],
    ],
    nodalDisplacementsMm: [r4(u0), r4(u1)],
    thermalBreakMismatchMm: r4(thermalBreakMismatchMm),
    thermalBreakWithinTolerance,
    gasketCompressionPct: Math.round(gasketCompressionPct * 100) / 100,
    gasketWithinElasticRange,
    withinTolerance: thermalBreakWithinTolerance && gasketWithinElasticRange,
    diagnostics_cs: diagnostics,
  };
}
