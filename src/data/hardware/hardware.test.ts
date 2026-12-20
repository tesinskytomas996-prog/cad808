import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkHardwareCompatibility, loadHardwareCatalogFromDir } from './hardwareCatalog';

describe('hardware/catalog', () => {
  it('loads hardware items from hardware directory and checks compatibility', () => {
    const res = loadHardwareCatalogFromDir(path.resolve(process.cwd(), 'hardware'));
    expect(res.ok).toBe(true);
    expect(res.filesLoaded.length).toBeGreaterThanOrEqual(3);

    const tiltGear = res.catalog.itemsById['hw_tilt_turn_std'];
    expect(tiltGear).toBeDefined();
    if (!tiltGear) return;

    const compOk = checkHardwareCompatibility(tiltGear, 'window_turn_tilt', 100);
    expect(compOk.compatible).toBe(true);

    const compFailFamily = checkHardwareCompatibility(tiltGear, 'sliding', 100);
    expect(compFailFamily.compatible).toBe(false);

    const compFailWeight = checkHardwareCompatibility(tiltGear, 'window_turn_tilt', 150);
    expect(compFailWeight.compatible).toBe(false);
    expect(compFailWeight.reasons.some((r) => r.includes('překračuje limit'))).toBe(true);
  });
});
