import type { GlobalCuttingBar, GlobalCuttingCut, GlobalCuttingGroup, GlobalCuttingPlan } from './cortizoOrderManager';

export const CORTIZO_REMNANTS_STORAGE_KEY = 'cortizo:remnants-warehouse-v1';

export interface CortizoBarRemnant {
  readonly id: string;
  readonly profileId: string;
  readonly finishCode: string;
  readonly finishHex: string;
  readonly lengthMm: number;
  readonly sourceQuoteNumber: string;
  readonly note: string;
  readonly createdAtIso: string;
}

export interface RemnantOptimizationResult {
  readonly originalPlan: GlobalCuttingPlan;
  readonly updatedPlan: GlobalCuttingPlan;
  readonly savedBars: number;
  readonly reusedRemnants: readonly CortizoBarRemnant[];
  readonly consumedRemnantIds: readonly string[];
  readonly allocatedBarMap: Readonly<Record<string, CortizoBarRemnant>>;
}

export function createRemnantRecord(input: {
  readonly profileId: string;
  readonly finishCode: string;
  readonly finishHex: string;
  readonly lengthMm: number;
  readonly sourceQuoteNumber?: string;
  readonly note?: string;
}): CortizoBarRemnant {
  return {
    id: `rem-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
    profileId: input.profileId.trim(),
    finishCode: input.finishCode.trim(),
    finishHex: input.finishHex || '#94a3b8',
    lengthMm: Math.max(200, Math.min(5950, Math.round(input.lengthMm))),
    sourceQuoteNumber: input.sourceQuoteNumber?.trim() || 'RUČNÍ',
    note: input.note?.trim() || '',
    createdAtIso: new Date().toISOString(),
  };
}

export function loadRemnantsWarehouse(): readonly CortizoBarRemnant[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(CORTIZO_REMNANTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is CortizoBarRemnant =>
        typeof x === 'object' &&
        x !== null &&
        typeof (x as CortizoBarRemnant).id === 'string' &&
        typeof (x as CortizoBarRemnant).profileId === 'string' &&
        typeof (x as CortizoBarRemnant).lengthMm === 'number',
    );
  } catch {
    return [];
  }
}

export function saveRemnantsWarehouse(items: readonly CortizoBarRemnant[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CORTIZO_REMNANTS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Bezpečný fallback při nedostupném localStorage
  }
}

/**
 * Získá použitelné odřezky (≥ minLengthMm) ze všech tyčí globálního nářezového plánu.
 */
export function buildRemnantsFromGlobalCuttingPlan(
  plan: GlobalCuttingPlan,
  minLengthMm = 400,
  sourceQuoteNumber = 'ZAKÁZKA',
): readonly CortizoBarRemnant[] {
  const out: CortizoBarRemnant[] = [];
  for (const group of plan.groups) {
    for (const bar of group.bars) {
      if (bar.wasteMm >= minLengthMm && bar.wasteMm < bar.stockLengthMm) {
        out.push(
          createRemnantRecord({
            profileId: group.profileId,
            finishCode: group.finishCode,
            finishHex: group.finishHex,
            lengthMm: bar.wasteMm,
            sourceQuoteNumber,
            note: `Zbytek z tyče #${bar.barNumber}`,
          }),
        );
      }
    }
  }
  return out;
}

/**
 * Best-Fit Decreasing optimalizace nářezu se zohledněním skladových odřezků.
 * Nejdříve se snaží umístit řezy do existujících zbytků stejného systému a barvy,
 * teprve zbytek skládá do nových tyčí 6000 mm.
 */
export function applyRemnantsToCuttingPlan(
  plan: GlobalCuttingPlan,
  remnants: readonly CortizoBarRemnant[],
): RemnantOptimizationResult {
  if (remnants.length === 0 || plan.groups.length === 0) {
    return {
      originalPlan: plan,
      updatedPlan: plan,
      savedBars: 0,
      reusedRemnants: [],
      consumedRemnantIds: [],
      allocatedBarMap: {},
    };
  }

  const availablePool = remnants.map((r) => ({ remnant: r, used: false }));
  const reusedRemnants: CortizoBarRemnant[] = [];
  const consumedRemnantIds: string[] = [];
  const allocatedBarMap: Record<string, CortizoBarRemnant> = {};

  let totalNewBars = 0;
  let totalUsedAll = 0;
  let totalWasteAll = 0;
  let totalCapacityAll = 0;
  const newGroups: GlobalCuttingGroup[] = [];

  for (const group of plan.groups) {
    const kerf = group.sawKerfMm;
    const stockLen = group.stockLengthMm;
    const cuts: GlobalCuttingCut[] = group.bars
      .flatMap((b) => b.cuts)
      .sort((a, b) => b.lengthMm - a.lengthMm);

    interface WorkingBar {
      stockLengthMm: number;
      usedMm: number;
      cuts: GlobalCuttingCut[];
      fromRemnant: CortizoBarRemnant | null;
    }

    const activeRemnantBars: WorkingBar[] = [];
    const newStockBars: WorkingBar[] = [];

    // Vyber kompatibilní zbytky stejného systému a barvy (kratší nejdříve — best fit)
    const matching = availablePool
      .filter(
        (entry) =>
          !entry.used &&
          entry.remnant.profileId === group.profileId &&
          entry.remnant.finishCode === group.finishCode,
      )
      .sort((a, b) => a.remnant.lengthMm - b.remnant.lengthMm);

    const remainingCuts: GlobalCuttingCut[] = [];

    for (const cut of cuts) {
      // 1. Zkus umístit do již rozřezaného zbytku
      let bestActiveIdx = -1;
      let bestActiveLeftover = Number.POSITIVE_INFINITY;
      for (let i = 0; i < activeRemnantBars.length; i += 1) {
        const b = activeRemnantBars[i]!;
        const needed = b.cuts.length === 0 ? cut.lengthMm : cut.lengthMm + kerf;
        const left = b.stockLengthMm - b.usedMm - needed;
        if (left >= 0 && left < bestActiveLeftover) {
          bestActiveLeftover = left;
          bestActiveIdx = i;
        }
      }
      if (bestActiveIdx >= 0) {
        const b = activeRemnantBars[bestActiveIdx]!;
        b.usedMm += b.cuts.length === 0 ? cut.lengthMm : cut.lengthMm + kerf;
        b.cuts.push(cut);
        continue;
      }

      // 2. Zkus otevřít nový kompatibilní skladový zbytek (nejmenší vyhovující)
      const fit = matching.find((m) => !m.used && m.remnant.lengthMm >= cut.lengthMm);
      if (fit) {
        fit.used = true;
        reusedRemnants.push(fit.remnant);
        consumedRemnantIds.push(fit.remnant.id);
        activeRemnantBars.push({
          stockLengthMm: fit.remnant.lengthMm,
          usedMm: cut.lengthMm,
          cuts: [cut],
          fromRemnant: fit.remnant,
        });
        continue;
      }

      remainingCuts.push(cut);
    }

    // 3. Zbývající řezy vlož do nových 6000 mm tyčí (First-Fit Decreasing)
    for (const cut of remainingCuts) {
      let bestIdx = -1;
      let bestLeftover = Number.POSITIVE_INFINITY;
      for (let i = 0; i < newStockBars.length; i += 1) {
        const b = newStockBars[i]!;
        const needed = b.cuts.length === 0 ? cut.lengthMm : cut.lengthMm + kerf;
        const left = b.stockLengthMm - b.usedMm - needed;
        if (left >= 0 && left < bestLeftover) {
          bestLeftover = left;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const b = newStockBars[bestIdx]!;
        b.usedMm += b.cuts.length === 0 ? cut.lengthMm : cut.lengthMm + kerf;
        b.cuts.push(cut);
      } else {
        newStockBars.push({
          stockLengthMm: stockLen,
          usedMm: cut.lengthMm,
          cuts: [cut],
          fromRemnant: null,
        });
      }
    }

    const combined = [...activeRemnantBars, ...newStockBars];
    const bars: GlobalCuttingBar[] = combined.map((wb, idx) => {
      const barNumber = idx + 1;
      const wasteMm = Math.max(0, wb.stockLengthMm - wb.usedMm);
      const fillPct = Math.round((wb.usedMm / Math.max(1, wb.stockLengthMm)) * 100);
      if (wb.fromRemnant) {
        allocatedBarMap[`${group.groupKey}:${barNumber}`] = wb.fromRemnant;
      }
      return {
        barNumber,
        stockLengthMm: wb.stockLengthMm,
        usedMm: wb.usedMm,
        wasteMm,
        fillPct,
        cuts: wb.cuts,
      };
    });

    const gUsed = bars.reduce((a, b) => a + b.usedMm, 0);
    const gWaste = bars.reduce((a, b) => a + b.wasteMm, 0);
    const gCap = bars.reduce((a, b) => a + b.stockLengthMm, 0);
    const gWastePct = gCap > 0 ? Math.round((gWaste / gCap) * 1000) / 10 : 0;

    totalNewBars += newStockBars.length;
    totalUsedAll += gUsed;
    totalWasteAll += gWaste;
    totalCapacityAll += gCap;

    newGroups.push({
      ...group,
      totalBars: newStockBars.length,
      totalUsedMm: gUsed,
      totalWasteMm: gWaste,
      wastePct: gWastePct,
      bars,
    });
  }

  const savedBars = Math.max(0, plan.totalBars - totalNewBars);
  const updatedPlan: GlobalCuttingPlan = {
    ...plan,
    totalBars: totalNewBars,
    totalUsedMm: totalUsedAll,
    totalWasteMm: totalWasteAll,
    wastePct: totalCapacityAll > 0 ? Math.round((totalWasteAll / totalCapacityAll) * 1000) / 10 : 0,
    groups: newGroups,
  };

  return {
    originalPlan: plan,
    updatedPlan,
    savedBars,
    reusedRemnants,
    consumedRemnantIds,
    allocatedBarMap,
  };
}
