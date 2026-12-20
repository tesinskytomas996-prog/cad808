import { describe, it, expect } from 'vitest';
import { CadIntegrationService } from './cadIntegrationService';

describe('CadIntegrationService AutoCAD & Fusion 360 Bridge', () => {
  it('generates valid AutoCAD .scr script commands', () => {
    const service = new CadIntegrationService();
    const pkg = service.generateAutoCadScript({
      hierarchy: {
        hlavniRam: {
          sirkaMm: 1200,
          delkaMm: 1500,
          profileId: 'COR 70',
        },
      },
    } as any);

    expect(pkg.format).toBe('autocad_scr');
    expect(pkg.content).toContain('RECTANGLE 0,0 1200,1500');
    expect(pkg.filename).toContain('COR_70');
  });

  it('generates valid Fusion 360 assembly JSON payload', () => {
    const service = new CadIntegrationService();
    const pkg = service.generateFusionPayload([
      {
        id: 'pos-1',
        code: 'P-01',
        label: 'Okno obývák',
        widthMm: 1200,
        heightMm: 1500,
        depthMm: 70,
        profileId: 'COR 70',
        sashLayout: 'double-sash',
        finishCode: 'RAL 7016',
        uwWPerM2K: 0.78,
      } as any,
    ]);

    expect(pkg.format).toBe('fusion_json');
    expect(pkg.content).toContain('Cortizo CAD 3D Fusion 360 Bridge');
    expect(pkg.content).toContain('Okno obývák');
  });
});
