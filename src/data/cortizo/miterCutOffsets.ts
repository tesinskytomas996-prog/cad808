/**
 * Specializovaný kalkulátor a parser řezů a pokosů Cortizo (Krok 3 & Technologické vazby).
 * Vypočítává automatické odsazení pokosových řezů (45°, 90° T-spoje, proměnné úhly),
 * ověřuje lícování tepelných mostů (polyamidových pásků), počítá technologické vůle těsnění
 * a validuje výrobní limity pil a obráběcích CNC center.
 *
 * Dodržuje striktní izolaci: patří do src/data, neimportuje žádné vyšší vrstvy ani Three.js.
 */

export interface CortizoMiterCutParams {
  readonly profileCode: string;
  readonly systemSeries: 'COR 60' | 'COR 70 Evolution' | 'COR 4200 Sliding' | string;
  readonly overallDimensionMm: number;
  readonly profileDepthMm: number;
  readonly sightWidthMm: number;
  readonly startCutAngleDeg: number; // Např. 45° pro rámový roh, 90° pro rovný řez
  readonly endCutAngleDeg: number;
  readonly isTransom?: boolean;
  readonly frameRebateDepthMm?: number;
  readonly gasketClearanceMm?: number;
  readonly polyamideOffsetMm?: number;
}

export interface CortizoMiterCutResult {
  readonly profileCode: string;
  readonly systemSeries: string;
  readonly cutLengthOuterMm: number;
  readonly cutLengthInnerMm: number;
  readonly startOffsetMm: number;
  readonly endOffsetMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly thermalBreakContinuous: boolean;
  readonly thermalBreakMismatchMm: number;
  readonly gasketAllowanceMm: number;
  readonly isValidManufacturing: boolean;
  readonly warnings: readonly string[];
  readonly cncOperations: readonly {
    readonly type: 'miter_saw' | 'notch_milling' | 'drainage_slot' | 'corner_cleat_punch';
    readonly positionMm: number;
    readonly parameter: string;
  }[];
}

export interface SashDeductionParams {
  readonly frameOuterWidthMm: number;
  readonly frameOuterHeightMm: number;
  readonly frameSightWidthMm: number;
  readonly sashOverlapMm: number; // Přesah křídla přes rám (typicky 8 mm)
  readonly gasketAirGapMm: number; // Vzduchová mezera / vůle těsnění (typicky 4 mm)
  readonly glassClearanceMm: number; // Vůle zasklení v polodrážce (typicky 5 mm)
  readonly glassRebateHeightMm: number; // Výška zasklívací polodrážky (typicky 20 mm)
}

export interface SashDeductionResult {
  readonly sashOuterWidthMm: number;
  readonly sashOuterHeightMm: number;
  readonly glassWidthMm: number;
  readonly glassHeightMm: number;
  readonly perimeterGasketLengthMm: number;
  readonly diagnostics: readonly string[];
}

/**
 * Spočítá pokosové odsazení pro daný úhel řezu a hloubku profilu.
 * U úhlu 45° je offset roven přesně hloubce profilu D * tan(45°) = D.
 * U úhlu 90° je offset 0 mm.
 */
export function calculateMiterOffset(profileDepthMm: number, cutAngleDeg: number): number {
  if (cutAngleDeg >= 89.9 && cutAngleDeg <= 90.1) {
    return 0;
  }
  // Úhel řezu se měří od podélné osy profilu (0° = podélně, 45° = pokos, 90° = kolmý řez)
  const rad = (cutAngleDeg * Math.PI) / 180;
  const sin = Math.sin(rad);
  if (Math.abs(sin) < 1e-4) return 0;
  const cos = Math.cos(rad);
  return Math.round(profileDepthMm * (cos / sin) * 100) / 100;
}

/**
 * Vyhodnotí kompletní specifikaci řezu profilu Cortizo včetně výrobních operací a kontrol.
 */
export function evaluateCortizoCut(params: CortizoMiterCutParams): CortizoMiterCutResult {
  const warnings: string[] = [];
  const cncOps: Array<{
    type: 'miter_saw' | 'notch_milling' | 'drainage_slot' | 'corner_cleat_punch';
    positionMm: number;
    parameter: string;
  }> = [];

  const depth = params.profileDepthMm > 0 ? params.profileDepthMm : 70;
  const startAngle = params.startCutAngleDeg;
  const endAngle = params.endCutAngleDeg;

  let startOffset = 0;
  let endOffset = 0;
  let cutOuter = params.overallDimensionMm;
  let cutInner = params.overallDimensionMm;

  if (params.isTransom) {
    // Příčník (T-spoj): rovné řezy 90° s odfrézováním čepu (coping) do polodrážky rámu
    const rebateDepth = params.frameRebateDepthMm ?? 20;
    cutOuter = params.overallDimensionMm + 2 * rebateDepth;
    cutInner = params.overallDimensionMm;
    startOffset = rebateDepth;
    endOffset = rebateDepth;

    cncOps.push({
      type: 'notch_milling',
      positionMm: 0,
      parameter: `Čepování začátku hloubka=${rebateDepth}mm`,
    });
    cncOps.push({
      type: 'notch_milling',
      positionMm: cutOuter,
      parameter: `Čepování konce hloubka=${rebateDepth}mm`,
    });
  } else {
    // Rámový nebo křídlový profil s pokosy
    startOffset = Math.abs(calculateMiterOffset(depth, startAngle));
    endOffset = Math.abs(calculateMiterOffset(depth, endAngle));

    cutOuter = params.overallDimensionMm;
    cutInner = Math.max(0, cutOuter - startOffset - endOffset);

    cncOps.push({
      type: 'miter_saw',
      positionMm: 0,
      parameter: `Pokos začátek ${startAngle}°`,
    });
    cncOps.push({
      type: 'miter_saw',
      positionMm: cutOuter,
      parameter: `Pokos konec ${endAngle}°`,
    });

    // Pro rohové spoje se automaticky generují body pro rohové spojovníky (corner cleats)
    cncOps.push({
      type: 'corner_cleat_punch',
      positionMm: Math.min(35, cutOuter * 0.1),
      parameter: 'Lisování rohovníku začátek (rozteč 35mm)',
    });
    cncOps.push({
      type: 'corner_cleat_punch',
      positionMm: Math.max(cutOuter - 35, cutOuter * 0.9),
      parameter: 'Lisování rohovníku konec (rozteč 35mm)',
    });
  }

  // Odvodňovací drážky pro spodní profily
  if (params.profileCode.toLowerCase().includes('bottom') || params.profileCode.toLowerCase().includes('rail')) {
    cncOps.push({
      type: 'drainage_slot',
      positionMm: Math.round(cutOuter * 0.25),
      parameter: 'Odvodnění 5x30mm',
    });
    cncOps.push({
      type: 'drainage_slot',
      positionMm: Math.round(cutOuter * 0.75),
      parameter: 'Odvodnění 5x30mm',
    });
  }

  // Kontrola lícování tepelného mostu (polyamidového pásku)
  const polyOffset = params.polyamideOffsetMm ?? depth * 0.45;
  const thermalBreakMismatchMm = polyOffset < 0 || polyOffset > depth ? Math.abs(polyOffset - depth * 0.45) : 0;
  const thermalBreakContinuous = Math.abs(thermalBreakMismatchMm) <= 0.5;

  const gasketAllowance = params.gasketClearanceMm ?? 4.0;

  // Kontrola výrobních limitů
  const MIN_SAW_LENGTH_MM = 220; // Minimální délka pro bezpečné upnutí v dvousoustružné pile
  const MAX_SAW_LENGTH_MM = 6500; // Maximální délka tyče

  if (cutOuter < MIN_SAW_LENGTH_MM) {
    warnings.push(
      `Délka řezu ${cutOuter.toFixed(1)} mm je pod minimem dvousoustružné pily (${MIN_SAW_LENGTH_MM} mm). Vyžaduje ruční zařezání.`,
    );
  }
  if (cutOuter > MAX_SAW_LENGTH_MM) {
    warnings.push(
      `Délka ${cutOuter.toFixed(1)} mm překračuje maximální délku surové tyče Cortizo (${MAX_SAW_LENGTH_MM} mm).`,
    );
  }

  const isValidManufacturing = warnings.length === 0;

  return {
    profileCode: params.profileCode,
    systemSeries: params.systemSeries,
    cutLengthOuterMm: Math.round(cutOuter * 100) / 100,
    cutLengthInnerMm: Math.round(cutInner * 100) / 100,
    startOffsetMm: Math.round(startOffset * 100) / 100,
    endOffsetMm: Math.round(endOffset * 100) / 100,
    startCutAngleDeg: startAngle,
    endCutAngleDeg: endAngle,
    thermalBreakContinuous,
    thermalBreakMismatchMm,
    gasketAllowanceMm: gasketAllowance,
    isValidManufacturing,
    warnings,
    cncOperations: cncOps,
  };
}

/**
 * Top-down odvození rozměrů křídla a izolačního dvojskla/trojskla z celkového vnějšího rozměru rámu.
 */
export function calculateSashAndGlassDeductions(params: SashDeductionParams): SashDeductionResult {
  const diagnostics: string[] = [];

  // Vnější rozměr křídla:
  // W_sash = W_frame - 2 * (FrameSightWidth - Overlap + GasketAirGap)
  const widthDeductionPerSide = params.frameSightWidthMm - params.sashOverlapMm + params.gasketAirGapMm;
  const sashWidth = Math.max(100, params.frameOuterWidthMm - 2 * widthDeductionPerSide);
  const sashHeight = Math.max(100, params.frameOuterHeightMm - 2 * widthDeductionPerSide);

  // Rozměr izolačního skla:
  // Sklo leží v polodrážce křídla s vůlí glassClearanceMm (typicky 5 mm)
  // W_glass = W_sash - 2 * (SashSightWidth - GlassRebateHeight + GlassClearance)
  const glassDeductionPerSide = params.frameSightWidthMm - params.glassRebateHeightMm + params.glassClearanceMm;
  const glassWidth = Math.max(50, sashWidth - 2 * glassDeductionPerSide);
  const glassHeight = Math.max(50, sashHeight - 2 * glassDeductionPerSide);

  const perimeterGasket = 2 * (sashWidth + sashHeight);

  diagnostics.push(
    `Křídlo spočteno: ${sashWidth.toFixed(1)} x ${sashHeight.toFixed(1)} mm (odečet z rámu: ${widthDeductionPerSide.toFixed(1)} mm/stranu).`,
  );
  diagnostics.push(
    `Sklo spočteno: ${glassWidth.toFixed(1)} x ${glassHeight.toFixed(1)} mm (obvodové těsnění: ${(perimeterGasket / 1000).toFixed(2)} m).`,
  );

  return {
    sashOuterWidthMm: Math.round(sashWidth * 10) / 10,
    sashOuterHeightMm: Math.round(sashHeight * 10) / 10,
    glassWidthMm: Math.round(glassWidth * 10) / 10,
    glassHeightMm: Math.round(glassHeight * 10) / 10,
    perimeterGasketLengthMm: Math.round(perimeterGasket * 10) / 10,
    diagnostics,
  };
}
