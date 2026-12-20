import { describe, expect, it } from 'vitest';
import {
  FASTENER_LIBRARY,
  GASKET_MATERIAL_LIBRARY,
  evaluateJointAssemblyNode,
} from './extensions/assembly';

describe('Knihovna příslušenství, těsnění (EPDM/silikon) a spojovacího materiálu (šrouby/kotvy)', () => {
  it('obsahuje kompletní materiálové specifikace těsnění a spojovacího materiálu', () => {
    expect(GASKET_MATERIAL_LIBRARY['epdm-60sha'].shoreHardness).toBe(60);
    expect(GASKET_MATERIAL_LIBRARY['silicone-mvq'].compressionModulusMPa).toBeLessThan(
      GASKET_MATERIAL_LIBRARY['epdm-60sha'].compressionModulusMPa,
    );
    expect(FASTENER_LIBRARY['metric-screw-m8'].recommendedTorqueNm).toBe(24.0);
    expect(FASTENER_LIBRARY['anchor-bolt-m10'].axialStiffnessNPerMm).toBeGreaterThan(
      FASTENER_LIBRARY['metric-screw-m6'].axialStiffnessNPerMm,
    );
  });

  it('vyhodnotí montážní uzel s předpětím šroubů a stlačením těsnění pod vnějším zatížením', () => {
    const evalResult = evaluateJointAssemblyNode({
      jointNodeId: 'corner-joint-m8-epdm',
      fastenerKind: 'metric-screw-m8',
      fastenerCount: 12,
      gasketKind: 'silicone-mvq',
      gasketLengthMm: 1200,
      gasketCrossSectionMm2: 36,
      appliedAxialForceN: 450,
      appliedShearForceN: 180,
    });

    expect(evalResult.fastenerPreloadForceN).toBeGreaterThan(0);
    expect(evalResult.resultingGasketCompressionPct).toBeGreaterThan(20);
    expect(evalResult.gasketWithinLimits).toBe(true);
    expect(evalResult.fastenerSafetyFactorYield).toBeGreaterThanOrEqual(1.5);
    expect(evalResult.fastenerSafetyFactorShear).toBeGreaterThan(1.5);
    expect(evalResult.jointSecure).toBe(true);
    expect(evalResult.diagnostics_cs).toContain('BEZPEČNÝ');
  });
});
