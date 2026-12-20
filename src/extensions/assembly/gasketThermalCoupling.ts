import {
  GASKET_MATERIAL_LIBRARY,
  type GasketMaterialKind,
} from './fastenerAndGasketLibrary';

/**
 * Termo-mechanický most (Thermo-Mechanical Coupling Bridge):
 * Propojuje deformační a kontaktní pole z mechanického řešiče uzlů
 * s termálním modelem (výpočet koeficientu prostupu tepla U a tepelných mostů).
 *
 * Princip:
 * - Stlačení EPDM/silikonového těsnění mění jeho tloušťku a efektivní hustotu materiálu.
 * - Změna tloušťky a kontaktní plochy přímo ovlivňuje měrnou tepelnou vodivost λ(ε)
 *   a lokální součinitel prostupu tepla U_gasket v místě spáry.
 */

export interface GasketThermalCouplingInput {
  readonly gasketKind: GasketMaterialKind;
  /** Nominální tloušťka těsnění v nezatíženém stavu [mm]. */
  readonly nominalThicknessMm: number;
  /** Mechanicky vypočtené stlačení těsnění z řešiče [mm] (kladné = stlačení). */
  readonly mechanicalDisplacementMm: number;
  /** Základní součinitel prostupu tepla přilehlého profilu U_f [W/m²·K]. */
  readonly baseProfileUfWPerM2K: number;
}

export interface GasketThermalCouplingResult {
  readonly gasketKind: GasketMaterialKind;
  readonly nominalThicknessMm: number;
  readonly deformedThicknessMm: number;
  readonly compressionRatioPct: number;
  /** Efektivní tepelná vodivost λ_eff [W/m·K] závislá na stlačení. */
  readonly effectiveConductivityWPerMK: number;
  /** Korigovaný koeficient prostupu tepla spáry U_joint [W/m²·K]. */
  readonly correctedJointUfWPerM2K: number;
  readonly thermalImprovementPct: number;
  readonly withinOptimalSealingRange: boolean;
  readonly diagnostics_cs: string;
}

/**
 * Spočítá vazbu mezi deformačním polem těsnění a termickým modelem prostupu tepla.
 */
export function solveGasketThermalCoupling(
  input: GasketThermalCouplingInput,
): GasketThermalCouplingResult {
  const gasket = GASKET_MATERIAL_LIBRARY[input.gasketKind];
  const tNom = Math.max(0.5, input.nominalThicknessMm);
  const disp = Math.max(-tNom * 0.2, input.mechanicalDisplacementMm);
  const deformedThicknessMm = Math.max(0.25 * tNom, tNom - disp);
  const compressionRatioPct = Math.round(((tNom - deformedThicknessMm) / tNom) * 100 * 10) / 10;

  // Vyšší stlačení zvyšuje hustotu kontaktu a tím mírně zvyšuje efektivní vodivost λ
  const compactionFactor = 1.0 + Math.max(0, compressionRatioPct - 20) * 0.0035;
  const effectiveConductivityWPerMK =
    Math.round(gasket.thermalConductivityWPerMK * compactionFactor * 1000) / 1000;

  // Koeficient prostupu tepla spáry U = λ / d_eff (s korekcí na rámeček)
  const thermalResistance = deformedThicknessMm / (effectiveConductivityWPerMK * 1000); // m²K/W
  const jointUfRaw = thermalResistance > 0 ? 1 / thermalResistance : input.baseProfileUfWPerM2K;
  const correctedJointUfWPerM2K =
    Math.round(Math.min(input.baseProfileUfWPerM2K * 1.2, Math.max(0.4, jointUfRaw * 2.5)) * 100) / 100;

  const thermalImprovementPct =
    Math.round(((input.baseProfileUfWPerM2K - correctedJointUfWPerM2K) / input.baseProfileUfWPerM2K) * 100 * 10) / 10;

  const withinOptimalSealingRange =
    compressionRatioPct >= gasket.nominalCompressionPct * 0.7 &&
    compressionRatioPct <= gasket.maxAllowableCompressionPct;

  return {
    gasketKind: input.gasketKind,
    nominalThicknessMm: tNom,
    deformedThicknessMm: Math.round(deformedThicknessMm * 100) / 100,
    compressionRatioPct,
    effectiveConductivityWPerMK,
    correctedJointUfWPerM2K,
    thermalImprovementPct,
    withinOptimalSealingRange,
    diagnostics_cs: `Termo-mechanické propojení (${gasket.labelCs}): stlačení=${compressionRatioPct}%, λ_eff=${effectiveConductivityWPerMK} W/m·K, U_joint=${correctedJointUfWPerM2K} W/m²·K [${withinOptimalSealingRange ? 'OPTIMÁLNÍ TĚSNOST' : 'KONTROLA KOMPRESE'}].`,
  };
}
