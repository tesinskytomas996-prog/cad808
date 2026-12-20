import type { BarOptimizationPiece } from './barOptimization';

/**
 * Modul pro automatické 1D hnízdění (nesting) profilů při řezání dlouhých prutů.
 * Porovnává strategie First-Fit Decreasing (FFD), Best-Fit Decreasing (BFD)
 * a párování komplementárních pokosů (např. 45°/45°), podporuje více skladových
 * délek prutů i opětovné použití zbytků a dodržuje zákon zachování materiálu.
 */

export type NestingStrategy = 'ffd' | 'bfd' | 'miter_paired_bfd';

export interface StockBarOption {
  readonly id: string;
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly isRemnant?: boolean;
  /** Počet dostupných kusů (neuvedeno = neomezený sklad). */
  readonly availableCount?: number;
}

export interface ProfileNestingParams {
  /** Dostupné skladové pruty / zbytky. */
  readonly stockBars: readonly StockBarOption[];
  /** Šířka pilového kotouče (mm). */
  readonly kerfMm: number;
  /** Ořez náběhového konce prutu (mm). */
  readonly leadingTrimMm?: number;
  /** Ořez zadního konce prutu (mm). */
  readonly trailingTrimMm?: number;
  /** Minimální délka zbytku vhodná k opětovnému zaskladnění (mm). */
  readonly minReusableRemnantMm?: number;
  /** Úspora délky při společném pokosovém řezu 45°/45° (mm). */
  readonly miterPairSavingMm?: number;
}

export interface NestedBarCutItem {
  readonly piece: BarOptimizationPiece;
  readonly startOffsetMm: number;
  readonly endOffsetMm: number;
  readonly pairedWithPreviousMiter: boolean;
  readonly miterSavingAppliedMm: number;
}

export interface NestedBarResult {
  readonly barIndex: number;
  readonly stockId: string;
  readonly profileCode: string;
  readonly barLengthMm: number;
  readonly isFromRemnant: boolean;
  readonly items: readonly NestedBarCutItem[];
  readonly trimLossMm: number;
  readonly kerfLossMm: number;
  readonly miterSavingMm: number;
  readonly usedPiecesLengthMm: number;
  readonly remnantMm: number;
  readonly reusableRemnant: boolean;
  readonly utilizationPct: number;
}

export interface ProfileNestingResult {
  readonly strategyUsed: NestingStrategy;
  readonly strategyComparison: ReadonlyArray<{
    readonly strategy: NestingStrategy;
    readonly barCount: number;
    readonly wasteMm: number;
    readonly utilizationPct: number;
  }>;
  readonly bars: readonly NestedBarResult[];
  readonly oversizedPieces: readonly BarOptimizationPiece[];
  readonly totalStockLengthMm: number;
  readonly totalPiecesLengthMm: number;
  readonly totalTrimLossMm: number;
  readonly totalKerfLossMm: number;
  readonly totalMiterSavingMm: number;
  readonly totalRemnantMm: number;
  readonly totalScrapMm: number;
  readonly totalReusableRemnantMm: number;
  readonly utilizationPct: number;
  readonly conservationErrorMm: number;
}

interface MutableNestedBar {
  readonly stockId: string;
  readonly profileCode: string;
  readonly barLengthMm: number;
  readonly isFromRemnant: boolean;
  readonly items: NestedBarCutItem[];
  cursorMm: number;
  trimLossMm: number;
  kerfLossMm: number;
  miterSavingMm: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function canPairMiter(prev: BarOptimizationPiece, next: BarOptimizationPiece): boolean {
  const prevEnd = Math.abs(prev.endCutAngleDeg);
  const nextStart = Math.abs(next.startCutAngleDeg);
  return (
    Math.abs(prevEnd - 45) <= 2 &&
    Math.abs(nextStart - 45) <= 2 &&
    prev.profileCode === next.profileCode
  );
}

function getStockPool(
  stockBars: readonly StockBarOption[],
  profileCode: string,
): StockBarOption[] {
  const exact = stockBars.filter((s) => s.profileCode === profileCode);
  const pool = exact.length > 0 ? exact : stockBars.filter((s) => s.profileCode === '*');
  // Upřednostni zbytky před novými tyčemi, pak kratší vhodné délky
  return [...pool].sort((a, b) => {
    const remA = a.isRemnant ? 0 : 1;
    const remB = b.isRemnant ? 0 : 1;
    if (remA !== remB) return remA - remB;
    return a.lengthMm - b.lengthMm;
  });
}

function runSingleStrategy(
  strategy: NestingStrategy,
  piecesByProfile: ReadonlyMap<string, readonly BarOptimizationPiece[]>,
  params: ProfileNestingParams,
): { readonly bars: NestedBarResult[]; readonly oversized: BarOptimizationPiece[] } {
  const leadingTrim = Math.max(0, params.leadingTrimMm ?? 0);
  const trailingTrim = Math.max(0, params.trailingTrimMm ?? 0);
  const minReusable = Math.max(0, params.minReusableRemnantMm ?? 500);
  const pairSavingBase = Math.max(0, params.miterPairSavingMm ?? 0);
  const kerf = Math.max(0, params.kerfMm);

  const allBars: MutableNestedBar[] = [];
  const oversized: BarOptimizationPiece[] = [];
  const stockUsedCounts = new Map<string, number>();

  const takeStockForLength = (
    profileCode: string,
    neededUsableMm: number,
  ): StockBarOption | undefined => {
    const pool = getStockPool(params.stockBars, profileCode);
    for (const s of pool) {
      const used = stockUsedCounts.get(s.id) ?? 0;
      if (s.availableCount !== undefined && used >= s.availableCount) continue;
      if (s.lengthMm - leadingTrim - trailingTrim >= neededUsableMm - 1e-6) {
        stockUsedCounts.set(s.id, used + 1);
        return s;
      }
    }
    return undefined;
  };

  for (const [profileCode, rawPieces] of piecesByProfile.entries()) {
    const ordered = [...rawPieces].sort((a, b) => {
      if (strategy === 'miter_paired_bfd') {
        const miterA = Math.abs(Math.abs(a.startCutAngleDeg) - 45) <= 2 ? 0 : 1;
        const miterB = Math.abs(Math.abs(b.startCutAngleDeg) - 45) <= 2 ? 0 : 1;
        if (miterA !== miterB && Math.abs(b.lengthMm - a.lengthMm) < 50) return miterA - miterB;
      }
      return b.lengthMm - a.lengthMm;
    });

    const profileBars: MutableNestedBar[] = [];

    for (const piece of ordered) {
      const maxUsableForPiece = piece.lengthMm + kerf;
      let bestBarIdx = -1;
      let bestRemaining = Number.POSITIVE_INFINITY;
      let bestPaired = false;
      let bestSaving = 0;

      for (let i = 0; i < profileBars.length; i += 1) {
        const bar = profileBars[i]!;
        const lastItem = bar.items[bar.items.length - 1];
        const paired =
          strategy === 'miter_paired_bfd' && lastItem !== undefined && canPairMiter(lastItem.piece, piece);
        const saving = paired ? Math.min(pairSavingBase, piece.lengthMm * 0.25) : 0;
        const extraKerf = bar.items.length > 0 ? kerf : kerf;
        const needed = piece.lengthMm + extraKerf - saving;
        const usableEnd = bar.barLengthMm - trailingTrim;
        const remainingAfter = usableEnd - (bar.cursorMm + needed);

        if (remainingAfter >= -1e-6) {
          if (strategy === 'ffd') {
            bestBarIdx = i;
            bestPaired = paired;
            bestSaving = saving;
            break;
          }
          if (remainingAfter < bestRemaining) {
            bestRemaining = remainingAfter;
            bestBarIdx = i;
            bestPaired = paired;
            bestSaving = saving;
          }
        }
      }

      if (bestBarIdx >= 0) {
        const bar = profileBars[bestBarIdx]!;
        const startOffset = bar.cursorMm;
        const effectiveAdvance = piece.lengthMm + kerf - bestSaving;
        bar.items.push({
          piece,
          startOffsetMm: round3(startOffset),
          endOffsetMm: round3(startOffset + piece.lengthMm),
          pairedWithPreviousMiter: bestPaired,
          miterSavingAppliedMm: round3(bestSaving),
        });
        bar.cursorMm += effectiveAdvance;
        bar.kerfLossMm += kerf;
        bar.miterSavingMm += bestSaving;
        continue;
      }

      const stock = takeStockForLength(profileCode, maxUsableForPiece);
      if (!stock) {
        oversized.push(piece);
        continue;
      }

      const newBar: MutableNestedBar = {
        stockId: stock.id,
        profileCode,
        barLengthMm: stock.lengthMm,
        isFromRemnant: Boolean(stock.isRemnant),
        items: [
          {
            piece,
            startOffsetMm: round3(leadingTrim),
            endOffsetMm: round3(leadingTrim + piece.lengthMm),
            pairedWithPreviousMiter: false,
            miterSavingAppliedMm: 0,
          },
        ],
        cursorMm: leadingTrim + piece.lengthMm + kerf,
        trimLossMm: leadingTrim + trailingTrim,
        kerfLossMm: kerf,
        miterSavingMm: 0,
      };
      profileBars.push(newBar);
    }

    allBars.push(...profileBars);
  }

  const results: NestedBarResult[] = allBars.map((bar, idx) => {
    const usedPiecesLengthMm = bar.items.reduce((s, item) => s + item.piece.lengthMm, 0);
    // Remnant = délka prutu - ořezy - délka kusů - prořez + úspora ze společného pokosu
    const remnantMm = Math.max(
      0,
      bar.barLengthMm - bar.trimLossMm - usedPiecesLengthMm - bar.kerfLossMm + bar.miterSavingMm,
    );
    const utilizationPct =
      bar.barLengthMm > 0 ? Math.round((usedPiecesLengthMm / bar.barLengthMm) * 10000) / 100 : 0;

    return {
      barIndex: idx + 1,
      stockId: bar.stockId,
      profileCode: bar.profileCode,
      barLengthMm: bar.barLengthMm,
      isFromRemnant: bar.isFromRemnant,
      items: bar.items,
      trimLossMm: round3(bar.trimLossMm),
      kerfLossMm: round3(bar.kerfLossMm),
      miterSavingMm: round3(bar.miterSavingMm),
      usedPiecesLengthMm: round3(usedPiecesLengthMm),
      remnantMm: round3(remnantMm),
      reusableRemnant: remnantMm >= minReusable,
      utilizationPct,
    };
  });

  return { bars: results, oversized };
}

/**
 * Automaticky vygeneruje optimální hnízdění profilů výběrem nejlepší ze tří strategií
 * (FFD, BFD, párovaný BFD pro 45° pokosy).
 */
export function generateOptimalProfileNesting(
  pieces: readonly BarOptimizationPiece[],
  params: ProfileNestingParams,
): ProfileNestingResult {
  if (params.stockBars.length === 0) {
    throw new Error('Musí být definována alespoň jedna skladová délka prutu.');
  }
  if (!Number.isFinite(params.kerfMm) || params.kerfMm < 0) {
    throw new Error('Šířka řezu (kerf) nesmí být záporná.');
  }

  const piecesByProfile = new Map<string, BarOptimizationPiece[]>();
  for (const p of pieces) {
    const group = piecesByProfile.get(p.profileCode) ?? [];
    group.push(p);
    piecesByProfile.set(p.profileCode, group);
  }

  const strategies: readonly NestingStrategy[] = ['ffd', 'bfd', 'miter_paired_bfd'];
  const evaluated = strategies.map((strategy) => {
    const res = runSingleStrategy(strategy, piecesByProfile, params);
    const totalStock = res.bars.reduce((s, b) => s + b.barLengthMm, 0);
    const totalPieces = res.bars.reduce((s, b) => s + b.usedPiecesLengthMm, 0);
    const waste = res.bars.reduce(
      (s, b) => s + b.trimLossMm + b.kerfLossMm + (b.reusableRemnant ? 0 : b.remnantMm) - b.miterSavingMm,
      0,
    );
    const utilizationPct =
      totalStock > 0 ? Math.round((totalPieces / totalStock) * 10000) / 100 : 0;
    return { strategy, res, totalStock, waste: round3(waste), utilizationPct };
  });

  // Vyber strategii s nejmenším odpadem (při shodě méně prutů, pak vyšší využití)
  const best = [...evaluated].sort((a, b) => {
    if (Math.abs(a.waste - b.waste) > 0.1) return a.waste - b.waste;
    if (a.res.bars.length !== b.res.bars.length) return a.res.bars.length - b.res.bars.length;
    return b.utilizationPct - a.utilizationPct;
  })[0]!;

  const bars = best.res.bars;
  const totalStockLengthMm = round3(bars.reduce((s, b) => s + b.barLengthMm, 0));
  const totalPiecesLengthMm = round3(bars.reduce((s, b) => s + b.usedPiecesLengthMm, 0));
  const totalTrimLossMm = round3(bars.reduce((s, b) => s + b.trimLossMm, 0));
  const totalKerfLossMm = round3(bars.reduce((s, b) => s + b.kerfLossMm, 0));
  const totalMiterSavingMm = round3(bars.reduce((s, b) => s + b.miterSavingMm, 0));
  const totalRemnantMm = round3(bars.reduce((s, b) => s + b.remnantMm, 0));
  const totalReusableRemnantMm = round3(
    bars.filter((b) => b.reusableRemnant).reduce((s, b) => s + b.remnantMm, 0),
  );
  const totalScrapMm = round3(
    bars.filter((b) => !b.reusableRemnant).reduce((s, b) => s + b.remnantMm, 0),
  );
  const utilizationPct =
    totalStockLengthMm > 0
      ? Math.round((totalPiecesLengthMm / totalStockLengthMm) * 10000) / 100
      : 0;
  const conservationErrorMm = round3(
    Math.abs(
      totalPiecesLengthMm +
        totalTrimLossMm +
        totalKerfLossMm +
        totalRemnantMm -
        totalMiterSavingMm -
        totalStockLengthMm,
    ),
  );

  return {
    strategyUsed: best.strategy,
    strategyComparison: evaluated.map((e) => ({
      strategy: e.strategy,
      barCount: e.res.bars.length,
      wasteMm: e.waste,
      utilizationPct: e.utilizationPct,
    })),
    bars,
    oversizedPieces: best.res.oversized,
    totalStockLengthMm,
    totalPiecesLengthMm,
    totalTrimLossMm,
    totalKerfLossMm,
    totalMiterSavingMm,
    totalRemnantMm,
    totalScrapMm,
    totalReusableRemnantMm,
    utilizationPct,
    conservationErrorMm,
  };
}
