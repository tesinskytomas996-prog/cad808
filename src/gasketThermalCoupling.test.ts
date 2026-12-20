import { describe, expect, it } from 'vitest';
import { solveGasketThermalCoupling } from './extensions/assembly';

describe('Termo-mechanické propojení těsnění a tepelného modelu (U-hodnota)', () => {
  it('přepočítá efektivní tepelnou vodivost a součinitel prostupu tepla U podle mechanického stlačení těsnění', () => {
    const thermalCoupling = solveGasketThermalCoupling({
      gasketKind: 'epdm-60sha',
      nominalThicknessMm: 6.0,
      mechanicalDisplacementMm: 1.8, // 30% stlačení
      baseProfileUfWPerM2K: 2.1,
    });

    expect(thermalCoupling.compressionRatioPct).toBe(30);
    expect(thermalCoupling.effectiveConductivityWPerMK).toBeGreaterThan(0);
    expect(thermalCoupling.correctedJointUfWPerM2K).toBeGreaterThan(0);
    expect(thermalCoupling.withinOptimalSealingRange).toBe(true);
    expect(thermalCoupling.diagnostics_cs).toContain('OPTIMÁLNÍ TĚSNOST');
  });
});
