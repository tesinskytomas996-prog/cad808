import {
  ALUMINUM_DENSITY_G_PER_CM3,
  PLAUSIBLE_AREA_MAX_MM2,
  PLAUSIBLE_AREA_MIN_MM2,
  profileRecordSchema,
  type ProfileRecord,
} from './schema';

/**
 * Striktní rozhraní a běhové type guardy pro Cortizo profily před vstupem
 * do DAG solveru. Zajišťují, že graf závislostí, BIM vazby, tepelně-tuhostní
 * matice i generátor 5-osého NC kódu pracují výhradně s validovanými,
 * konečnými a fyzikálně konzistentními daty.
 */

export type CortizoCrossSectionSource = 'contour' | 'pdf_vector' | 'equivalent';

export interface ValidatedCortizoDagProfile {
  readonly code: string;
  readonly category: string;
  readonly system: string;
  readonly type: string;
  readonly descriptionCs: string;
  readonly weightGPerM: number;
  readonly surfaceDm2PerM: number;
  readonly depthMm: number;
  readonly areaMm2: number;
  readonly estimatedInertiaMm4: number;
  readonly ptmMm: number;
  readonly hasThermalBreak: boolean;
  readonly thermalBreakMaterial: string;
  readonly thermalBreakConductivityWPerMK: number;
  readonly aluminumCtePerK: number;
  readonly youngsModulusMPa: number;
  readonly yieldStrengthMPa: number;
  readonly crossSectionSource: CortizoCrossSectionSource;
  readonly verifiedFromCatalog: boolean;
  readonly approximate: boolean;
}

export type CortizoDagProfileValidationResult =
  | { readonly ok: true; readonly value: ValidatedCortizoDagProfile }
  | { readonly ok: false; readonly errors: readonly string[] };

/** Výchozí fyzikální konstanty slitiny EN AW-6063 T66 a polyamidového tepelného mostu PA66 GF25. */
export const EN_AW_6063_CONSTANTS = {
  ctePerK: 23.4e-6,
  youngsModulusMPa: 69_000,
  yieldStrengthMPa: 195,
  densityGPerCm3: ALUMINUM_DENSITY_G_PER_CM3,
} as const;

export const PA66_GF25_CONSTANTS = {
  materialLabel: 'PA66 GF25',
  conductivityWPerMK: 0.3,
} as const;

const VALID_SOURCES = new Set<string>(['contour', 'pdf_vector', 'equivalent']);

export function isFinitePositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/**
 * Type guard ověřující, zda neznámá hodnota splňuje základní tvar `ProfileRecord`
 * včetně věrohodné plochy průřezu hliníkového profilu.
 */
export function isProfileRecordLike(value: unknown): value is ProfileRecord {
  return profileRecordSchema.safeParse(value).success;
}

/**
 * Striktní runtime type guard pro `ValidatedCortizoDagProfile` — bezpečný
 * vstup pro uzly grafu závislostí a výpočetní jádro.
 */
export function isValidatedCortizoDagProfile(
  value: unknown,
): value is ValidatedCortizoDagProfile {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  if (
    typeof v['code'] !== 'string' ||
    v['code'].trim().length === 0 ||
    typeof v['category'] !== 'string' ||
    v['category'].trim().length === 0 ||
    typeof v['system'] !== 'string' ||
    v['system'].trim().length === 0 ||
    typeof v['type'] !== 'string' ||
    v['type'].trim().length === 0 ||
    typeof v['descriptionCs'] !== 'string' ||
    typeof v['thermalBreakMaterial'] !== 'string' ||
    typeof v['hasThermalBreak'] !== 'boolean' ||
    typeof v['verifiedFromCatalog'] !== 'boolean' ||
    typeof v['approximate'] !== 'boolean' ||
    typeof v['crossSectionSource'] !== 'string' ||
    !VALID_SOURCES.has(v['crossSectionSource'])
  ) {
    return false;
  }

  return (
    isFinitePositive(v['weightGPerM']) &&
    isFinitePositive(v['surfaceDm2PerM']) &&
    isFinitePositive(v['depthMm']) &&
    isFinitePositive(v['areaMm2']) &&
    v['areaMm2'] >= PLAUSIBLE_AREA_MIN_MM2 &&
    v['areaMm2'] <= PLAUSIBLE_AREA_MAX_MM2 &&
    isFinitePositive(v['estimatedInertiaMm4']) &&
    isFiniteNonNegative(v['ptmMm']) &&
    isFiniteNonNegative(v['thermalBreakConductivityWPerMK']) &&
    isFinitePositive(v['aluminumCtePerK']) &&
    isFinitePositive(v['youngsModulusMPa']) &&
    isFinitePositive(v['yieldStrengthMPa'])
  );
}

/**
 * Odhadne moment setrvačnosti Ixx (mm⁴) pro tenkostěnný komorový hliníkový průřez.
 */
function estimateInertiaMm4(areaMm2: number, depthMm: number): number {
  const rGyration = Math.max(4, depthMm * 0.38);
  return Math.round(areaMm2 * rGyration * rGyration);
}

/**
 * Ověří a převede surový objekt profilu Cortizo (`ProfileRecord` nebo neznámý vstup)
 * na striktně typovaný, neměnný objekt pro DAG solver.
 */
export function validateCortizoProfileForDag(
  raw: unknown,
): CortizoDagProfileValidationResult {
  const parsed = profileRecordSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join('.') || 'profil'}: ${issue.message}`,
      ),
    };
  }

  const record = parsed.data;
  const areaMm2 = Math.round((record.weightGPerM / EN_AW_6063_CONSTANTS.densityGPerCm3) * 100) / 100;
  const depthMm = record.depthMm ?? 60;
  if (!isFinitePositive(depthMm)) {
    return {
      ok: false,
      errors: [`Profil "${record.code}": neplatná hloubka profilu (${String(record.depthMm)}).`],
    };
  }

  const ptmMm = record.ptmMm ?? 0;
  const hasThermalBreak = ptmMm > 0 || record.system.toUpperCase().includes('COR 60') || record.system.toUpperCase().includes('COR 70');
  const source: CortizoCrossSectionSource = record.crossSection?.source ?? 'equivalent';
  const verifiedFromCatalog = source === 'contour' || source === 'pdf_vector';
  const approximate = record.approximate ?? !verifiedFromCatalog;

  const validated: ValidatedCortizoDagProfile = {
    code: record.code.trim(),
    category: record.category.trim(),
    system: record.system.trim(),
    type: record.type.trim(),
    descriptionCs: record.descriptionCs.trim(),
    weightGPerM: record.weightGPerM,
    surfaceDm2PerM: record.surfaceDm2PerM,
    depthMm,
    areaMm2,
    estimatedInertiaMm4: estimateInertiaMm4(areaMm2, depthMm),
    ptmMm,
    hasThermalBreak,
    thermalBreakMaterial: hasThermalBreak ? PA66_GF25_CONSTANTS.materialLabel : 'bez tepelného mostu',
    thermalBreakConductivityWPerMK: hasThermalBreak ? PA66_GF25_CONSTANTS.conductivityWPerMK : 160,
    aluminumCtePerK: EN_AW_6063_CONSTANTS.ctePerK,
    youngsModulusMPa: EN_AW_6063_CONSTANTS.youngsModulusMPa,
    yieldStrengthMPa: EN_AW_6063_CONSTANTS.yieldStrengthMPa,
    crossSectionSource: source,
    verifiedFromCatalog,
    approximate,
  };

  if (!isValidatedCortizoDagProfile(validated)) {
    return {
      ok: false,
      errors: [`Profil "${record.code}": vnitřní normalizace selhala při kontrole fyzikálních mezí.`],
    };
  }

  return { ok: true, value: validated };
}

/**
 * Validující assertion — při neplatném profilu vyhodí srozumitelnou českou chybu
 * dříve, než se objekt dostane do DAG solveru.
 */
export function assertCortizoProfileForDag(raw: unknown): ValidatedCortizoDagProfile {
  const result = validateCortizoProfileForDag(raw);
  if (!result.ok) {
    throw new Error(
      `Neplatný Cortizo profil pro DAG solver:\n- ${result.errors.join('\n- ')}`,
    );
  }
  return result.value;
}
