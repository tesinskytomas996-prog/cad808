import type { SlotCatalog } from './catalogValidator';
import type {
  AllowanceOutputTarget,
  AllowanceProvenanceStatus,
  AllowanceSide,
  SystemAllowanceEntry,
  SystemAllowanceSet,
} from './generatedSchemas';
import { isRoundingRuleComplete } from './rounding';

/**
 * KROK 17A — Vyhodnocení úplnosti matice vůlí a tolerancí pro cílový výstup (`readiness`).
 * Bez úplnosti nelze odemknout přesný řezný plán (`exact_cuts`), objednávku skel (`glass_order`)
 * ani export pro pilu (`export_saw`).
 */

export interface SlotFillSummary {
  readonly slotId: string;
  readonly side: AllowanceSide;
  readonly status: AllowanceProvenanceStatus;
  readonly hasValue: boolean;
  readonly hasSource: boolean;
}

export interface AllowanceCompletenessReport {
  readonly systemId: string;
  readonly outputTarget: AllowanceOutputTarget;
  readonly requiredSlotIds: readonly string[];
  readonly missingSlots: readonly string[];
  readonly needsReviewSlots: readonly string[];
  readonly fromCatalogSlots: readonly string[];
  readonly verifiedSlots: readonly string[];
  readonly conflictSlotIds: readonly string[];
  readonly roundingComplete: boolean;
  readonly missingRoundingRules: readonly string[];
  readonly ready: boolean;
  readonly blocked: boolean;
  readonly blockers: readonly string[];
}

export interface SystemAllowancesReadinessSummary {
  readonly systemId: string;
  readonly isFixture: boolean;
  readonly byOutput: Readonly<Record<AllowanceOutputTarget, AllowanceCompletenessReport>>;
  readonly readyForExactCuts: boolean;
  readonly readyForGlassOrder: boolean;
  readonly readyForCuttingOptimization: boolean;
  readonly readyForSimulation: boolean;
  readonly readyForExportSaw: boolean;
  readonly allBlockers: readonly string[];
}

function classifySlotEntries(
  entries: readonly SystemAllowanceEntry[],
): {
  readonly effectiveStatus: AllowanceProvenanceStatus;
  readonly hasConflict: boolean;
} {
  if (entries.length === 0) {
    return { effectiveStatus: 'missing', hasConflict: false };
  }

  const filled = entries.filter(
    (e) => e.value !== null && e.provenance.status !== 'missing',
  );
  if (filled.length === 0) {
    return { effectiveStatus: 'missing', hasConflict: false };
  }

  // Zjisti konflikt na stejné straně a stejné podmínce platnosti
  const byBucket = new Map<string, number>();
  let hasConflict = false;
  for (const e of filled) {
    const key = `${e.side ?? 'all'}|${JSON.stringify(e.applicability)}`;
    const nominal = e.value?.nominal ?? Number.NaN;
    const prev = byBucket.get(key);
    if (prev !== undefined && Math.abs(prev - nominal) > 1e-6) {
      hasConflict = true;
    } else {
      byBucket.set(key, nominal);
    }
  }

  if (filled.some((e) => e.provenance.status === 'needs_review')) {
    return { effectiveStatus: 'needs_review', hasConflict };
  }
  if (filled.every((e) => e.provenance.status === 'verified')) {
    return { effectiveStatus: 'verified', hasConflict };
  }
  return { effectiveStatus: 'from_catalog', hasConflict };
}

function getMissingRoundingForOutput(
  outputTarget: AllowanceOutputTarget,
  allowanceSet: SystemAllowanceSet,
): string[] {
  const missing: string[] = [];
  if (outputTarget === 'exact_cuts' || outputTarget === 'export_saw') {
    if (!isRoundingRuleComplete(allowanceSet.rounding.cutLength)) {
      missing.push('rounding.cutLength');
    }
    if (!isRoundingRuleComplete(allowanceSet.rounding.cutAngle_deg)) {
      missing.push('rounding.cutAngle_deg');
    }
  }
  if (outputTarget === 'glass_order') {
    if (!isRoundingRuleComplete(allowanceSet.rounding.glassSize)) {
      missing.push('rounding.glassSize');
    }
  }
  return missing;
}

export function checkAllowanceCompleteness(
  systemId: string,
  outputTarget: AllowanceOutputTarget,
  catalog: SlotCatalog,
  allowanceSet: SystemAllowanceSet,
  familyId?: string,
): AllowanceCompletenessReport {
  const requiredSlots = catalog.slots.filter((slot) => {
    if (!slot.requiredFor.includes(outputTarget)) {
      return false;
    }
    if (familyId && slot.families.length > 0) {
      return slot.families.includes(familyId);
    }
    return true;
  });
  const requiredSlotIds = requiredSlots.map((s) => s.id);

  const missingSlots: string[] = [];
  const needsReviewSlots: string[] = [];
  const fromCatalogSlots: string[] = [];
  const verifiedSlots: string[] = [];
  const conflictSlotIds: string[] = [];

  for (const slot of requiredSlots) {
    const entries = allowanceSet.entries.filter((e) => e.slotId === slot.id);
    const { effectiveStatus, hasConflict } = classifySlotEntries(entries);
    if (hasConflict) {
      conflictSlotIds.push(slot.id);
    }
    switch (effectiveStatus) {
      case 'missing':
        missingSlots.push(slot.id);
        break;
      case 'needs_review':
        needsReviewSlots.push(slot.id);
        break;
      case 'from_catalog':
        fromCatalogSlots.push(slot.id);
        break;
      case 'verified':
        verifiedSlots.push(slot.id);
        break;
    }
  }

  const missingRoundingRules = getMissingRoundingForOutput(outputTarget, allowanceSet);
  const roundingComplete = missingRoundingRules.length === 0;
  const blockers: string[] = [];

  if (allowanceSet.systemId !== systemId) {
    blockers.push(
      `Nesoulad systému: očekáváno "${systemId}", načtena matice "${allowanceSet.systemId}".`,
    );
  }
  if (allowanceSet.isFixture) {
    blockers.push('Systém je testovací FIXTURA — nesmí být použit pro produkční výstup.');
  }
  if (missingSlots.length > 0) {
    blockers.push(
      `Chybí povinné sloty pro výstup "${outputTarget}": ${missingSlots.join(', ')}.`,
    );
  }
  if (conflictSlotIds.length > 0) {
    blockers.push(
      `Konfliktní záznamy ve slotech: ${conflictSlotIds.join(', ')}.`,
    );
  }
  if (!roundingComplete) {
    blockers.push(
      `Chybí pravidla zaokrouhlení pro "${outputTarget}": ${missingRoundingRules.join(', ')}.`,
    );
  }

  const ready =
    allowanceSet.systemId === systemId &&
    missingSlots.length === 0 &&
    conflictSlotIds.length === 0 &&
    roundingComplete;

  return {
    systemId,
    outputTarget,
    requiredSlotIds,
    missingSlots,
    needsReviewSlots,
    fromCatalogSlots,
    verifiedSlots,
    conflictSlotIds,
    roundingComplete,
    missingRoundingRules,
    ready,
    blocked: !ready,
    blockers,
  };
}

export function computeAllOutputsCompleteness(
  systemId: string,
  catalog: SlotCatalog,
  allowanceSet: SystemAllowanceSet,
  familyId?: string,
): SystemAllowancesReadinessSummary {
  const exactCuts = checkAllowanceCompleteness(systemId, 'exact_cuts', catalog, allowanceSet, familyId);
  const glassOrder = checkAllowanceCompleteness(systemId, 'glass_order', catalog, allowanceSet, familyId);
  const cuttingOpt = checkAllowanceCompleteness(systemId, 'cutting_optimization', catalog, allowanceSet, familyId);
  const simulation = checkAllowanceCompleteness(systemId, 'simulation', catalog, allowanceSet, familyId);
  const exportSaw = checkAllowanceCompleteness(systemId, 'export_saw', catalog, allowanceSet, familyId);

  const allBlockersSet = new Set<string>();
  for (const rep of [exactCuts, glassOrder, cuttingOpt, simulation, exportSaw]) {
    for (const blocker of rep.blockers) {
      allBlockersSet.add(blocker);
    }
  }

  return {
    systemId,
    isFixture: allowanceSet.isFixture,
    byOutput: {
      exact_cuts: exactCuts,
      glass_order: glassOrder,
      cutting_optimization: cuttingOpt,
      simulation,
      export_saw: exportSaw,
    },
    readyForExactCuts: exactCuts.ready && !allowanceSet.isFixture,
    readyForGlassOrder: glassOrder.ready && !allowanceSet.isFixture,
    readyForCuttingOptimization: cuttingOpt.ready && !allowanceSet.isFixture,
    readyForSimulation: simulation.ready && !allowanceSet.isFixture,
    readyForExportSaw: exportSaw.ready && !allowanceSet.isFixture,
    allBlockers: Array.from(allBlockersSet),
  };
}
