/**
 * 1D optimalizace dělení tyčí (First-Fit Decreasing + lokální opravná fáze) — KROK 12.
 *
 * Zachování materiálu (invariant):
 *   součet délek řezaných kusů + součet šířek řezů (kerf) + součet zbytků = součet délek všech tyčí.
 */

export interface BarOptimizationPiece {
  readonly id: string;
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
}

export interface BarOptimizationParams {
  readonly barLengthMm: number;
  readonly kerfMm: number;
  readonly minRemnantMm: number;
}

export interface OptimizedBarPlan {
  readonly barIndex: number;
  readonly profileCode: string;
  readonly barLengthMm: number;
  readonly pieces: readonly BarOptimizationPiece[];
  readonly usedPiecesLengthMm: number;
  readonly kerfLossMm: number;
  readonly remnantMm: number;
  readonly reusableRemnant: boolean;
}

export interface BarOptimizationSummary {
  readonly params: BarOptimizationParams;
  readonly bars: readonly OptimizedBarPlan[];
  readonly totalBarLengthMm: number;
  readonly totalPiecesLengthMm: number;
  readonly totalKerfLossMm: number;
  readonly totalRemnantMm: number;
  readonly utilizationPct: number;
  readonly conservationErrorMm: number;
  readonly oversizedPieces: readonly BarOptimizationPiece[];
}

interface MutableBar {
  readonly profileCode: string;
  readonly pieces: BarOptimizationPiece[];
}

function calcBarUsed(bar: MutableBar, kerfMm: number): {
  piecesLen: number;
  kerfLen: number;
  totalUsed: number;
} {
  const piecesLen = bar.pieces.reduce((s, p) => s + p.lengthMm, 0);
  // Každý kus potřebuje řez za sebou (pro poslední kus ponecháváme kerf jen pokud zbývá místo)
  const kerfLen = bar.pieces.length * kerfMm;
  return { piecesLen, kerfLen, totalUsed: piecesLen + kerfLen };
}

/**
 * Optimalizuje dělení kusů po jednotlivých kódech profilů (FFD + lokální přesuny z nejméně využité tyče).
 */
export function optimizeBarCutting(
  pieces: readonly BarOptimizationPiece[],
  params: BarOptimizationParams,
): BarOptimizationSummary {
  if (!Number.isFinite(params.barLengthMm) || params.barLengthMm <= 0) {
    throw new Error('Délka tyče musí být kladné konečné číslo.');
  }
  if (!Number.isFinite(params.kerfMm) || params.kerfMm < 0) {
    throw new Error('Šířka řezu (kerf) nesmí být záporná.');
  }
  if (!Number.isFinite(params.minRemnantMm) || params.minRemnantMm < 0) {
    throw new Error('Minimální zbytek nesmí být záporný.');
  }

  const byProfile = new Map<string, BarOptimizationPiece[]>();
  const oversizedPieces: BarOptimizationPiece[] = [];

  for (const p of pieces) {
    if (p.lengthMm + params.kerfMm > params.barLengthMm + 1e-6) {
      oversizedPieces.push(p);
      continue;
    }
    const list = byProfile.get(p.profileCode) ?? [];
    list.push(p);
    byProfile.set(p.profileCode, list);
  }

  const finalBars: OptimizedBarPlan[] = [];
  let barCounter = 1;

  for (const [profileCode, groupPieces] of byProfile.entries()) {
    // 1. First-Fit Decreasing
    const sorted = [...groupPieces].sort((a, b) => b.lengthMm - a.lengthMm);
    const bars: MutableBar[] = [];

    for (const piece of sorted) {
      let placed = false;
      for (const bar of bars) {
        const usage = calcBarUsed(bar, params.kerfMm);
        if (usage.totalUsed + piece.lengthMm + params.kerfMm <= params.barLengthMm + 1e-6) {
          bar.pieces.push(piece);
          placed = true;
          break;
        }
      }
      if (!placed) {
        bars.push({ profileCode, pieces: [piece] });
      }
    }

    // 2. Opravná fáze: pokusíme se rozpustit poslední (nejméně využitou) tyč přesunem kusů do dřívějších tyčí
    let improved = true;
    while (improved && bars.length > 1) {
      improved = false;
      bars.sort((a, b) => calcBarUsed(b, params.kerfMm).totalUsed - calcBarUsed(a, params.kerfMm).totalUsed);
      const last = bars[bars.length - 1]!;
      const targets = bars.slice(0, -1).map((b) => ({ profileCode: b.profileCode, pieces: [...b.pieces] }));

      let allMoved = true;
      for (const p of [...last.pieces].sort((a, b) => b.lengthMm - a.lengthMm)) {
        const slot = targets.find(
          (t) => calcBarUsed(t, params.kerfMm).totalUsed + p.lengthMm + params.kerfMm <= params.barLengthMm + 1e-6,
        );
        if (!slot) {
          allMoved = false;
          break;
        }
        slot.pieces.push(p);
      }

      if (allMoved) {
        bars.length = 0;
        bars.push(...targets);
        improved = true;
      }
    }

    for (const bar of bars) {
      const { piecesLen, kerfLen } = calcBarUsed(bar, params.kerfMm);
      const remnantMm = Math.max(0, params.barLengthMm - piecesLen - kerfLen);
      finalBars.push({
        barIndex: barCounter++,
        profileCode,
        barLengthMm: params.barLengthMm,
        pieces: bar.pieces,
        usedPiecesLengthMm: piecesLen,
        kerfLossMm: kerfLen,
        remnantMm,
        reusableRemnant: remnantMm >= params.minRemnantMm,
      });
    }
  }

  const totalBarLengthMm = finalBars.reduce((s, b) => s + b.barLengthMm, 0);
  const totalPiecesLengthMm = finalBars.reduce((s, b) => s + b.usedPiecesLengthMm, 0);
  const totalKerfLossMm = finalBars.reduce((s, b) => s + b.kerfLossMm, 0);
  const totalRemnantMm = finalBars.reduce((s, b) => s + b.remnantMm, 0);
  const utilizationPct =
    totalBarLengthMm > 0 ? (totalPiecesLengthMm / totalBarLengthMm) * 100 : 0;
  const conservationErrorMm = Math.abs(
    totalPiecesLengthMm + totalKerfLossMm + totalRemnantMm - totalBarLengthMm,
  );

  return {
    params,
    bars: finalBars,
    totalBarLengthMm,
    totalPiecesLengthMm,
    totalKerfLossMm,
    totalRemnantMm,
    utilizationPct,
    conservationErrorMm,
    oversizedPieces,
  };
}
