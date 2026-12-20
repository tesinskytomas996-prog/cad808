import { describe, expect, it, vi } from 'vitest';
import {
  CortizoCadKernelEngine,
  exportBomToCsv,
  exportBomToJson,
} from './app/cortizoCadKernelEngine';
import { CommandDispatcher, SceneObjectModel } from './app/sceneTransactionSystem';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';

describe('Cortizo CAD Kernel Engine (Hierarchy, Constraints, BoM, Proxy Sync)', () => {
  it('sestaví z JSON extrakce COR 70 2D skicu s vazbami, 3D hierarchii, BoM a proxy síť', () => {
    const graph = new UnifiedDependencyGraph(
      [
        {
          id: 'params:window',
          kind: 'parameter',
          label: 'Parametry okna',
          dependsOn: [],
          payload: { widthMm: 1200, heightMm: 1500 },
          approximate: false,
          provenance: {},
        },
      ],
      'Test init',
    );
    const model = new SceneObjectModel(graph);
    const dispatcher = new CommandDispatcher(model);

    const engine = new CortizoCadKernelEngine(
      {
        profileQuery: 'COR 70',
        sirkaMm: 1400,
        delkaMm: 1600,
        posuvKridlaMm: 150,
      },
      dispatcher,
    );

    const snap = engine.getSnapshot();
    expect(snap.hierarchy.hlavniRam.hloubkaMm).toBe(70);
    expect(snap.hierarchy.tepelnyMost.enabled).toBe(true);
    expect(snap.hierarchy.tepelnyMost.stripWidthMm).toBe(34);
    expect(snap.hierarchy.kovani.fastenerKind).toBe('metric-screw-m8');
    expect(snap.sketch2d.constraints.every((c) => c.satisfied)).toBe(true);
    expect(snap.allTolerancesPassed).toBe(true);
    expect(snap.bom.length).toBeGreaterThanOrEqual(6);
    expect(snap.totalMassKg).toBeGreaterThan(0);
    expect(snap.proxyMesh.parts.length).toBeGreaterThanOrEqual(15);
    expect(snap.proxyMesh.parts.some((p) => p.materialKey === 'glass-clear')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.materialKey === 'gasket-epdm')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.materialKey === 'handle-steel')).toBe(true);
    expect(snap.history.length).toBe(1);
    expect(model.getState().brepBodies.length).toBe(1);
  });

  it('automaticky přepíná tepelný most a kování podle hloubky a propaguje změny do proxy sítě a callbacku', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 2000',
      sirkaMm: 1200,
      delkaMm: 1500,
    });
    const syncSpy = vi.fn();
    engine.subscribeSceneSync(syncSpy);

    const before = engine.getSnapshot();
    expect(before.hierarchy.tepelnyMost.enabled).toBe(false);
    expect(before.hierarchy.kovani.fastenerKind).toBe('metric-screw-m6');

    const after = engine.updateParameters({
      profileQuery: 'COR 70',
      sirkaMm: 2200,
      posuvKridlaMm: 250,
    });
    expect(after.hierarchy.tepelnyMost.enabled).toBe(true);
    expect(after.hierarchy.kovani.fastenerKind).toBe('metric-screw-m8');
    expect(after.hierarchy.kridlo.sirkaMm).toBeGreaterThan(before.hierarchy.kridlo.sirkaMm);
    expect(after.totalMassKg).toBeGreaterThan(before.totalMassKg);
    expect(after.history.length).toBe(2);
    expect(syncSpy).toHaveBeenCalledTimes(2);
  });

  it('detekuje překročení výrobní tolerance při příliš tenké stěně nebo skle a zvýrazní díly ve 3D', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
      tloustkaStenyMm: 1.2,
      glazingThicknessMm: 62,
    });
    const snap = engine.getSnapshot();
    expect(snap.allTolerancesPassed).toBe(false);
    expect(snap.tolerances.find((t) => t.id === 'tol-wall-thickness')?.passed).toBe(false);
    expect(snap.tolerances.find((t) => t.id === 'tol-glazing-max')?.passed).toBe(false);
    expect(snap.alertPartIds.length).toBeGreaterThan(0);
    expect(snap.proxyMesh.parts.some((p) => p.materialKey === 'alert-collision')).toBe(true);
  });

  it('podporuje šablonu posuvných dveří s nadsvětlíkem a exportuje BoM + nářezový plán do CSV/JSON', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 1200,
      delkaMm: 1500,
    });
    const snap = engine.applyPreset('sliding-door-fanlight');
    expect(snap.preset).toBe('sliding-door-fanlight');
    expect(snap.hierarchy.hlavniRam.includeThreshold).toBe(true);
    expect(snap.hierarchy.hlavniRam.includeFanlight).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'fanlight-transom')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'fanlight-glass')).toBe(true);
    expect(snap.proxyMesh.parts.some((p) => p.partId === 'sliding-track-rail-1')).toBe(true);
    expect(snap.cuttingPlan.totalBars).toBeGreaterThanOrEqual(2);

    const csv = exportBomToCsv(snap);
    expect(csv).toContain('KUSOVNIK');
    expect(csv).toContain('NAREZ-TYC-1');

    const json = JSON.parse(exportBomToJson(snap)) as {
      preset: string;
      cuttingPlan: { totalBars: number };
      bom: unknown[];
    };
    expect(json.preset).toBe('sliding-door-fanlight');
    expect(json.cuttingPlan.totalBars).toBe(snap.cuttingPlan.totalBars);
    expect(json.bom.length).toBe(snap.bom.length);
  });

  it('podporuje více-křídlé sestavy, rozpad sestavy, RAL povrch a cenovou kalkulaci v Kč', () => {
    const engine = new CortizoCadKernelEngine({
      profileQuery: 'COR 70',
      sirkaMm: 2200,
      delkaMm: 1500,
      sashLayout: 'double-sash',
      profileFinishId: 'ral-7016',
      glassTypeId: 'solar-grey',
      explodedFactor: 0.8,
    });
    const doubleSnap = engine.getSnapshot();
    expect(doubleSnap.hierarchy.kridlo.leafCount).toBe(2);
    expect(doubleSnap.proxyMesh.parts.some((p) => p.partId === 'frame-mullion')).toBe(true);
    expect(doubleSnap.proxyMesh.parts.some((p) => p.partId === 'sash-left-glass')).toBe(true);
    expect(doubleSnap.proxyMesh.parts.some((p) => p.partId === 'sash-right-glass')).toBe(true);
    expect(doubleSnap.profileFinish.code).toBe('RAL 7016');
    expect(doubleSnap.glassType.id).toBe('solar-grey');
    expect(doubleSnap.priceBreakdown.finishSurchargeCzk).toBeGreaterThan(0);
    expect(doubleSnap.priceBreakdown.totalIncVatCzk).toBeGreaterThan(doubleSnap.priceBreakdown.subtotalExVatCzk);

    const fixedSnap = engine.updateParameters({ sashLayout: 'fixed-plus-sash', explodedFactor: 0 });
    expect(fixedSnap.proxyMesh.parts.some((p) => p.partId === 'fixed-glass-left')).toBe(true);

    const csv = exportBomToCsv(doubleSnap);
    expect(csv).toContain('BEZ_DPH');
    expect(csv).toContain('S_DPH');
  });
});
