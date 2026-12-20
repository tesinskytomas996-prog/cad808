import type { CortizoKernelSnapshot } from './cortizoCadKernelEngine';
import type { CortizoOrderPosition } from './cortizoOrderManager';

export interface CadExportPackage {
  readonly format: 'autocad_scr' | 'fusion_json' | 'cortizo_xml';
  readonly filename: string;
  readonly content: string;
}

export class CadIntegrationService {
  public generateAutoCadScript(snapshot: CortizoKernelSnapshot | null): CadExportPackage {
    if (!snapshot) {
      return { format: 'autocad_scr', filename: 'cortizo_empty.scr', content: '; Empty snapshot\n' };
    }
    const w = snapshot.hierarchy.hlavniRam.sirkaMm;
    const h = snapshot.hierarchy.hlavniRam.delkaMm;
    const lines = [
      '; Cortizo AutoCAD Parametric Generation Script',
      '_.RECTANGLE 0,0 ' + `${w},${h}`,
      '_.ZOOM _E',
      '; Generated successfully',
    ];
    return {
      format: 'autocad_scr',
      filename: `cortizo_${snapshot.hierarchy.hlavniRam.profileId.replace(/\s+/g, '_')}_${w}x${h}.scr`,
      content: lines.join('\n'),
    };
  }

  public generateFusionPayload(positions: readonly CortizoOrderPosition[]): CadExportPackage {
    const payload = {
      generator: 'Cortizo CAD 3D Fusion 360 Bridge',
      version: '2.4.0',
      timestampIso: new Date().toISOString(),
      positionCount: positions.length,
      positions: positions.map((p) => ({
        id: p.id,
        code: p.code,
        label: p.label,
        dimensions: { widthMm: p.widthMm, heightMm: p.heightMm, depthMm: p.depthMm },
        profile: p.profileId,
        sashLayout: p.sashLayout,
        finish: p.finishCode,
        uw: p.uwWPerM2K,
      })),
    };
    return {
      format: 'fusion_json',
      filename: `cortizo_fusion_assembly_${Date.now()}.json`,
      content: JSON.stringify(payload, null, 2),
    };
  }
}

export const globalCadIntegration = new CadIntegrationService();
