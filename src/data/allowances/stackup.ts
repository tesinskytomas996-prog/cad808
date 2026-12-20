import type { SlotCatalog } from './catalogValidator';
import type {
  AllowanceSide,
  AllowanceStackUpChain,
  AllowanceToleranceSpec,
  AllowanceValidationIssue,
  SystemAllowanceSet,
} from './generatedSchemas';
import {
  resolveAllowance,
  type AllowanceResolutionContext,
  type AllowanceResolverCache,
} from './resolver';

/**
 * KROK 17A — Toleranční řetězce (src/data/allowances/stackup.ts).
 * - Výpočet nominální hodnoty + krajních hodnot metodou Worst-Case i RSS (Root Sum of Squares).
 * - Explicitní příspěvek každého členu vč. označení členů bez tolerance (`tolerance: null`).
 * - Pokud libovolný člen chybí nebo je nejednoznačný, vrací `status: 'incomplete'` ("neúplný") a nehádá.
 */

export interface NormalizedToleranceBand {
  readonly minus: number;
  readonly plus: number;
  readonly halfBand: number;
  readonly centerShift: number;
}

export interface StackUpMemberContribution {
  readonly index: number;
  readonly label: string;
  readonly kind: 'slot' | 'constant';
  readonly slotId: string | null;
  readonly side: AllowanceSide | null;
  readonly sign: 1 | -1;
  readonly multiplier: number;
  readonly rawNominal: number;
  readonly nominalContribution: number;
  readonly hasTolerance: boolean;
  readonly worstCaseMinus: number;
  readonly worstCasePlus: number;
  readonly rssHalfBand: number;
  readonly rssCenterShift: number;
  readonly rssVarianceContribution: number;
}

export interface StackUpMissingMember {
  readonly index: number;
  readonly label: string;
  readonly slotId: string;
  readonly side: AllowanceSide;
  readonly issue: AllowanceValidationIssue;
}

export interface StackUpResult {
  readonly chainId: string;
  readonly label_cs: string;
  readonly unit: 'mm' | 'deg';
  readonly status: 'complete' | 'partial_tolerance' | 'incomplete';
  readonly statusLabel: 'úplný' | 'chybí_tolerance' | 'neúplný';
  readonly toleranceComplete: boolean;
  readonly nominal: number | null;
  readonly worstCase: {
    readonly min: number;
    readonly max: number;
    readonly minus: number;
    readonly plus: number;
  } | null;
  readonly rss: {
    readonly center: number;
    readonly halfBand: number;
    readonly min: number;
    readonly max: number;
  } | null;
  readonly contributions: readonly StackUpMemberContribution[];
  readonly membersWithoutTolerance: readonly string[];
  readonly missingMembers: readonly StackUpMissingMember[];
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function normalizeToleranceSpec(
  nominal: number,
  tol: AllowanceToleranceSpec | null,
): NormalizedToleranceBand | null {
  if (tol === null) {
    return null;
  }
  let rawLo: number;
  let rawHi: number;
  if ('minus' in tol) {
    rawLo = nominal - tol.minus;
    rawHi = nominal + tol.plus;
  } else {
    rawLo = Math.min(tol.min, tol.max);
    rawHi = Math.max(tol.min, tol.max);
  }
  const minus = nominal - rawLo;
  const plus = rawHi - nominal;
  const halfBand = (rawHi - rawLo) / 2;
  const centerShift = (rawLo + rawHi) / 2 - nominal;
  return { minus, plus, halfBand, centerShift };
}

export function computeStackUp(
  chain: AllowanceStackUpChain,
  context: AllowanceResolutionContext,
  catalog: SlotCatalog,
  allowanceSet: SystemAllowanceSet,
  cache?: AllowanceResolverCache,
): StackUpResult {
  const contributions: StackUpMemberContribution[] = [];
  const membersWithoutTolerance: string[] = [];
  const missingMembers: StackUpMissingMember[] = [];

  for (let i = 0; i < chain.terms.length; i += 1) {
    const term = chain.terms[i];
    if (!term) continue;
    const coeff = term.sign * term.multiplier;

    if (term.kind === 'constant') {
      const band = normalizeToleranceSpec(term.nominal, term.tolerance);
      const hasTol = band !== null;
      if (!hasTol) {
        membersWithoutTolerance.push(term.label);
      }

      const wcMinus = band ? (coeff >= 0 ? coeff * band.minus : Math.abs(coeff) * band.plus) : 0;
      const wcPlus = band ? (coeff >= 0 ? coeff * band.plus : Math.abs(coeff) * band.minus) : 0;
      const rssHalfBand = band ? Math.abs(coeff) * band.halfBand : 0;
      const rssCenterShift = band ? coeff * band.centerShift : 0;

      contributions.push({
        index: i,
        label: term.label,
        kind: 'constant',
        slotId: null,
        side: null,
        sign: term.sign,
        multiplier: term.multiplier,
        rawNominal: round6(term.nominal),
        nominalContribution: round6(coeff * term.nominal),
        hasTolerance: hasTol,
        worstCaseMinus: round6(wcMinus),
        worstCasePlus: round6(wcPlus),
        rssHalfBand: round6(rssHalfBand),
        rssCenterShift: round6(rssCenterShift),
        rssVarianceContribution: round6(rssHalfBand * rssHalfBand),
      });
      continue;
    }

    const side: AllowanceSide = term.side ?? 'all';
    const memberLabel = term.label ?? `${term.slotId} (${side})`;
    const resolved = resolveAllowance(
      term.slotId,
      side,
      context,
      catalog,
      allowanceSet,
      cache,
    );

    if (!resolved.ok) {
      missingMembers.push({
        index: i,
        label: memberLabel,
        slotId: term.slotId,
        side,
        issue: resolved.issue,
      });
      continue;
    }

    const band = normalizeToleranceSpec(resolved.value, resolved.tolerance);
    const hasTol = band !== null;
    if (!hasTol) {
      membersWithoutTolerance.push(memberLabel);
    }

    const wcMinus = band ? (coeff >= 0 ? coeff * band.minus : Math.abs(coeff) * band.plus) : 0;
    const wcPlus = band ? (coeff >= 0 ? coeff * band.plus : Math.abs(coeff) * band.minus) : 0;
    const rssHalfBand = band ? Math.abs(coeff) * band.halfBand : 0;
    const rssCenterShift = band ? coeff * band.centerShift : 0;

    contributions.push({
      index: i,
      label: memberLabel,
      kind: 'slot',
      slotId: term.slotId,
      side,
      sign: term.sign,
      multiplier: term.multiplier,
      rawNominal: round6(resolved.value),
      nominalContribution: round6(coeff * resolved.value),
      hasTolerance: hasTol,
      worstCaseMinus: round6(wcMinus),
      worstCasePlus: round6(wcPlus),
      rssHalfBand: round6(rssHalfBand),
      rssCenterShift: round6(rssCenterShift),
      rssVarianceContribution: round6(rssHalfBand * rssHalfBand),
    });
  }

  if (missingMembers.length > 0) {
    return {
      chainId: chain.chainId,
      label_cs: chain.label_cs,
      unit: chain.unit,
      status: 'incomplete',
      statusLabel: 'neúplný',
      toleranceComplete: false,
      nominal: null,
      worstCase: null,
      rss: null,
      contributions,
      membersWithoutTolerance,
      missingMembers,
    };
  }

  let totalNominal = 0;
  let totalWcMinus = 0;
  let totalWcPlus = 0;
  let totalCenterShift = 0;
  let sumVariance = 0;

  for (const c of contributions) {
    totalNominal += c.nominalContribution;
    totalWcMinus += c.worstCaseMinus;
    totalWcPlus += c.worstCasePlus;
    totalCenterShift += c.rssCenterShift;
    sumVariance += c.rssHalfBand * c.rssHalfBand;
  }

  const rssHalfBand = Math.sqrt(sumVariance);
  const rssCenter = totalNominal + totalCenterShift;
  const toleranceComplete = membersWithoutTolerance.length === 0;

  return {
    chainId: chain.chainId,
    label_cs: chain.label_cs,
    unit: chain.unit,
    status: toleranceComplete ? 'complete' : 'partial_tolerance',
    statusLabel: toleranceComplete ? 'úplný' : 'chybí_tolerance',
    toleranceComplete,
    nominal: round6(totalNominal),
    worstCase: {
      min: round6(totalNominal - totalWcMinus),
      max: round6(totalNominal + totalWcPlus),
      minus: round6(totalWcMinus),
      plus: round6(totalWcPlus),
    },
    rss: {
      center: round6(rssCenter),
      halfBand: round6(rssHalfBand),
      min: round6(rssCenter - rssHalfBand),
      max: round6(rssCenter + rssHalfBand),
    },
    contributions,
    membersWithoutTolerance,
    missingMembers: [],
  };
}

/**
 * Sestaví standardní toleranční řetězec pro rozměr křídla (šířka nebo výška):
 * Světlost polodrážky rámu + 2× překrytí křídla − vůle na protilehlých stranách ± výrobní tolerance řezu.
 */
export function createSashDimensionChain(
  axis: 'width' | 'height',
  frameRabbetOpeningMm: number,
  frameRabbetTolerance: AllowanceToleranceSpec | null,
): AllowanceStackUpChain {
  const sideA: AllowanceSide = axis === 'width' ? 'hinge_side' : 'top';
  const sideB: AllowanceSide = axis === 'width' ? 'lock_side' : 'bottom';
  const axisLabel = axis === 'width' ? 'Šířka křídla' : 'Výška křídla';

  return {
    chainId: `stackup.sash_${axis}`,
    label_cs: `${axisLabel} (světlost rámu + překrytí − vůle ± tolerance řezu)`,
    unit: 'mm',
    terms: [
      {
        kind: 'constant',
        label: `Světlý otvor polodrážky rámu (${axis === 'width' ? 'šířka' : 'výška'})`,
        nominal: frameRabbetOpeningMm,
        tolerance: frameRabbetTolerance,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Překrytí křídla (${sideA})`,
        slotId: 'sash.overlap',
        side: sideA,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Překrytí křídla (${sideB})`,
        slotId: 'sash.overlap',
        side: sideB,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Vůle křídla (${sideA})`,
        slotId: 'sash.clearance',
        side: sideA,
        sign: -1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Vůle křídla (${sideB})`,
        slotId: 'sash.clearance',
        side: sideB,
        sign: -1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: 'Výrobní tolerance délky řezu',
        slotId: 'cut.tolerance_length',
        side: 'all',
        sign: 1,
        multiplier: 1,
      },
    ],
  };
}

/**
 * Sestaví toleranční řetězec pro rozměr objednávaného skla:
 * Světlost zasklívacího otvoru + 2× zapuštění skla − 2× obvodová vůle zasklení + tolerance rozměru skla.
 */
export function createGlassDimensionChain(
  axis: 'width' | 'height',
  glazingOpeningClearMm: number,
  glazingOpeningTolerance: AllowanceToleranceSpec | null,
): AllowanceStackUpChain {
  const sideA: AllowanceSide = axis === 'width' ? 'left' : 'top';
  const sideB: AllowanceSide = axis === 'width' ? 'right' : 'bottom';
  const axisLabel = axis === 'width' ? 'Šířka skla' : 'Výška skla';

  return {
    chainId: `stackup.glass_${axis}`,
    label_cs: `${axisLabel} (světlost otvoru + zapuštění − vůle zasklení ± tolerance skla)`,
    unit: 'mm',
    terms: [
      {
        kind: 'constant',
        label: `Světlý zasklívací otvor (${axis === 'width' ? 'šířka' : 'výška'})`,
        nominal: glazingOpeningClearMm,
        tolerance: glazingOpeningTolerance,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Zapuštění skla (${sideA})`,
        slotId: 'glass.bite',
        side: sideA,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Zapuštění skla (${sideB})`,
        slotId: 'glass.bite',
        side: sideB,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Obvodová vůle zasklení (${sideA})`,
        slotId: 'glazing.edge_clearance',
        side: sideA,
        sign: -1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Obvodová vůle zasklení (${sideB})`,
        slotId: 'glazing.edge_clearance',
        side: sideB,
        sign: -1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: 'Výrobní tolerance rozměru skla',
        slotId: 'glass.size_tolerance',
        side: 'all',
        sign: 1,
        multiplier: 1,
      },
    ],
  };
}

/**
 * Sestaví toleranční řetězec pro řeznou délku zasklívací lišty:
 * Světlost zasklívacího otvoru − zkrácení lišty + výrobní tolerance délky řezu.
 */
export function createGlazingBeadLengthChain(
  side: 'top' | 'bottom' | 'left' | 'right',
  glazingOpeningClearMm: number,
  glazingOpeningTolerance: AllowanceToleranceSpec | null,
): AllowanceStackUpChain {
  return {
    chainId: `stackup.bead_${side}`,
    label_cs: `Délka zasklívací lišty (${side})`,
    unit: 'mm',
    terms: [
      {
        kind: 'constant',
        label: `Světlá délka pro lištu (${side})`,
        nominal: glazingOpeningClearMm,
        tolerance: glazingOpeningTolerance,
        sign: 1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: `Zkrácení zasklívací lišty (${side})`,
        slotId: 'bead.length_reduction',
        side,
        sign: -1,
        multiplier: 1,
      },
      {
        kind: 'slot',
        label: 'Výrobní tolerance délky řezu',
        slotId: 'cut.tolerance_length',
        side: 'all',
        sign: 1,
        multiplier: 1,
      },
    ],
  };
}
