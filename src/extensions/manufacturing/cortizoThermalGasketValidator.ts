import type { ProfileBoundary } from '../../data/cortizo/profileBoundaryParser';
import type { NcVerificationStep } from './ncDigitalTwinVerifier';
import { parseGCodeToVerificationSteps } from './ncDigitalTwinVerifier';

/**
 * Validátor geometrických tolerancí profilů Cortizo pro vygenerovaný NC/G-kód
 * a 5-osé dráhy nástroje. Zajišťuje, že před spuštěním CNC stroje dráha
 * nepoškodí polyamidové izolační můstky (PA66 GF25) ani drážky pro těsnění (EPDM).
 */

export interface CortizoGasketChannelZone {
  readonly id: string;
  readonly label: string;
  /** Rozsah souřadnice X v lokálním průřezu profilu (mm). */
  readonly xMinMm: number;
  readonly xMaxMm: number;
  /** Rozsah souřadnice Y v lokálním průřezu profilu (mm). */
  readonly yMinMm: number;
  readonly yMaxMm: number;
}

export interface CortizoThermalGasketGuardConfig {
  /** Rádius řezného nástroje (mm) pro výpočet obálky řezu. */
  readonly toolRadiusMm: number;
  /** Ochranný bezpečnostní odstup od PA66 izolačního můstku (mm). */
  readonly thermalBreakSafetyMarginMm: number;
  /** Ochranný odstup od drážky EPDM těsnění (mm). */
  readonly gasketSafetyMarginMm: number;
  /** Povolená odchylka geometrické obálky řezu vůči toleranci profilu (mm). */
  readonly profileToleranceEnvelopeMm: number;
  /** Volitelný seznam drážek EPDM těsnění v profilu (výchozí se odvodí z boundary). */
  readonly gasketChannels?: readonly CortizoGasketChannelZone[];
  /** Pokud jde o operaci v oblasti můstku (např. drážka pro odvodnění), explicitní výjimka povolena jen při dráze mimo hlavní můstek. */
  readonly allowPlungeInThermalZone?: boolean;
}

export type CortizoToleranceViolationCode =
  | 'THERMAL_BREAK_BRIDGE_DAMAGE'
  | 'EPDM_GASKET_CHANNEL_DAMAGE'
  | 'PROFILE_GEOMETRIC_TOLERANCE_EXCEEDED';

export interface CortizoToleranceViolation {
  readonly code: CortizoToleranceViolationCode;
  readonly severity: 'error' | 'warning';
  readonly stepId: string;
  readonly zoneLabel: string;
  readonly intrusionMm: number;
  readonly message_cs: string;
}

export interface CortizoThermalGasketValidationReport {
  readonly valid: boolean;
  readonly profileCode: string;
  readonly checkedCuttingSteps: number;
  readonly thermalBreakProtected: boolean;
  readonly gasketChannelsProtected: boolean;
  readonly violations: readonly CortizoToleranceViolation[];
  readonly summary_cs: string;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function deriveDefaultGasketChannels(boundary: ProfileBoundary): readonly CortizoGasketChannelZone[] {
  // Typická zasklívací / dorazová EPDM těsnění na obvodovém okraji komory profilu Cortizo
  const h = boundary.heightMm;
  return [
    {
      id: 'epdm-outer-rabbet',
      label: 'Drážka vnějšího dorazového EPDM těsnění',
      xMinMm: 2,
      xMaxMm: 9,
      yMinMm: h - 7,
      yMaxMm: h,
    },
    {
      id: 'epdm-center-glazing',
      label: 'Středová drážka EPDM těsnění',
      xMinMm: Math.max(10, boundary.thermalBreakStartMm - 5),
      xMaxMm: Math.min(boundary.widthMm - 8, boundary.thermalBreakEndMm + 5),
      yMinMm: h - 6,
      yMaxMm: h,
    },
  ];
}

export class CortizoThermalAndGasketToleranceValidator {
  /**
   * Prověří G-kód vůči geometrii `ProfileBoundary`, izolačním můstkům (PA66)
   * a drážkám EPDM těsnění.
   */
  validateGCode(
    gcode: string,
    boundary: ProfileBoundary,
    config: CortizoThermalGasketGuardConfig,
    originMm: readonly [number, number, number] = [0, 0, 0],
  ): CortizoThermalGasketValidationReport {
    const steps = parseGCodeToVerificationSteps(gcode);
    return this.validateSteps(steps, boundary, config, originMm);
  }

  /**
   * Prověří 5-osé kroky dráhy vůči izolačnímu můstku a drážkám těsnění v profilu Cortizo.
   */
  validateSteps(
    steps: readonly NcVerificationStep[],
    boundary: ProfileBoundary,
    config: CortizoThermalGasketGuardConfig,
    originMm: readonly [number, number, number] = [0, 0, 0],
  ): CortizoThermalGasketValidationReport {
    const violations: CortizoToleranceViolation[] = [];
    const cuttingSteps = steps.filter((s) => s.kind === 'cut' || s.kind === 'plunge');
    const gasketChannels = config.gasketChannels ?? deriveDefaultGasketChannels(boundary);

    const tbStart = boundary.thermalBreakStartMm;
    const tbEnd = boundary.thermalBreakEndMm;
    const tbMargin = Math.max(0, config.thermalBreakSafetyMarginMm);
    const gasketMargin = Math.max(0, config.gasketSafetyMarginMm);
    const tolEnvelope = Math.max(0.05, config.profileToleranceEnvelopeMm);

    let thermalDamage = false;
    let gasketDamage = false;

    for (const step of cuttingSteps) {
      // Lokální souřadnice průřezu vůči počátku profilu
      const localX = step.x - originMm[0];
      const localY = step.y - originMm[1];
      const toolOuterRadius = Math.max(0, config.toolRadiusMm);

      // 1. Kontrola narušení polyamidového izolačního můstku PA66 (v oblasti Y těla profilu a Z v záběru)
      if (boundary.hasThermalBreak && !config.allowPlungeInThermalZone) {
        const cutWindowMinX = localX - toolOuterRadius - tbMargin;
        const cutWindowMaxX = localX + toolOuterRadius + tbMargin;
        const overlapsThermalX = cutWindowMaxX > tbStart && cutWindowMinX < tbEnd;
        const insideProfileBodyY = localY >= -toolOuterRadius && localY <= boundary.heightMm + toolOuterRadius;
        const cuttingDepthIntoCore = step.z <= originMm[2] - 2;

        if (overlapsThermalX && insideProfileBodyY && cuttingDepthIntoCore) {
          thermalDamage = true;
          const intrusionMm = r3(
            Math.min(cutWindowMaxX - tbStart, tbEnd - cutWindowMinX),
          );
          violations.push({
            code: 'THERMAL_BREAK_BRIDGE_DAMAGE',
            severity: 'error',
            stepId: step.lineOrOpId,
            zoneLabel: `PA66 tepelný most [${tbStart}..${tbEnd} mm]`,
            intrusionMm,
            message_cs: `Dráha v kroku "${step.lineOrOpId}" zasahuje do polyamidového izolačního můstku "${boundary.profileCode}" (přesah ${intrusionMm} mm při X_lok=${r3(localX)} mm).`,
          });
        }
      }

      // 2. Kontrola poškození drážky EPDM těsnění
      for (const ch of gasketChannels) {
        const minX = localX - toolOuterRadius - gasketMargin;
        const maxX = localX + toolOuterRadius + gasketMargin;
        const minY = localY - toolOuterRadius - gasketMargin;
        const maxY = localY + toolOuterRadius + gasketMargin;
        const hitsX = maxX > ch.xMinMm && minX < ch.xMaxMm;
        const hitsY = maxY > ch.yMinMm && minY < ch.yMaxMm;
        const cutsGasketLip = step.z <= originMm[2] + 1 && step.z >= originMm[2] - 10;

        if (hitsX && hitsY && cutsGasketLip) {
          gasketDamage = true;
          const intrusion = r3(Math.min(maxX - ch.xMinMm, ch.xMaxMm - minX, maxY - ch.yMinMm, ch.yMaxMm - minY));
          violations.push({
            code: 'EPDM_GASKET_CHANNEL_DAMAGE',
            severity: 'error',
            stepId: step.lineOrOpId,
            zoneLabel: ch.label,
            intrusionMm: intrusion,
            message_cs: `Krok "${step.lineOrOpId}" poškozuje drážku těsnění "${ch.label}" (průnik ${intrusion} mm).`,
          });
        }
      }

      // 3. Geometrická toleranční obálka řezu vůči průřezu
      const maxAllowedSpan = boundary.widthMm + tolEnvelope + toolOuterRadius * 4;
      if (localX < -tolEnvelope - toolOuterRadius * 2 || localX > maxAllowedSpan) {
        violations.push({
          code: 'PROFILE_GEOMETRIC_TOLERANCE_EXCEEDED',
          severity: 'warning',
          stepId: step.lineOrOpId,
          zoneLabel: `Obálka průřezu ${boundary.profileCode}`,
          intrusionMm: r3(Math.abs(localX)),
          message_cs: `Řezný pohyb "${step.lineOrOpId}" vybočuje mimo geometrickou obálku průřezu (X_lok=${r3(localX)} mm).`,
        });
      }
    }

    const hasErrors = violations.some((v) => v.severity === 'error');
    const summary_cs = !hasErrors
      ? `Validace tolerancí Cortizo "${boundary.profileCode}" úspěšná: izolační můstky i EPDM těsnění bez poškození.`
      : `Validace Cortizo zablokovala program (${violations.filter((v) => v.severity === 'error').length} kolizí s můstkem/těsněním).`;

    return {
      valid: !hasErrors,
      profileCode: boundary.profileCode,
      checkedCuttingSteps: cuttingSteps.length,
      thermalBreakProtected: !thermalDamage,
      gasketChannelsProtected: !gasketDamage,
      violations,
      summary_cs,
    };
  }
}
