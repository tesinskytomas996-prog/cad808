import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBlockWithHoleDocument } from '../../../data/examples/blockWithHole';
import { createBlockWithHoleFilletedDocument } from '../../../data/examples/blockWithHoleFilleted';
import { toggleFeatureEnabled } from '../../../data/featureHistory';
import { updateParameterValue } from '../../../data/loader';
import { resolveCadDocument, type CadDocument } from '../../../data/schema';
import { OcctKernel } from './occtKernel';

describe('kernel/opencascade (real WASM B-Rep)', () => {
  const kernel = new OcctKernel();

  beforeAll(async () => {
    await kernel.init();
  }, 20000);

  afterAll(() => {
    kernel.dispose();
  });

  it('computes exact box volume matching width * height * depth', async () => {
    const doc: CadDocument = {
      schemaVersion: 2,
      id: 'test-box',
      name: 'Testovací kvádr',
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'box-1',
          name: 'Kvádr',
          kind: 'box',
          position: [0, 16, 0],
          rotationDeg: [0, 0, 0],
          material: 'aluminum-brushed',
          width: 80,
          height: 32,
          depth: 54,
        },
      ],
    };

    const result = await kernel.buildScene(resolveCadDocument(doc, 1));
    expect(result.backend).toBe('opencascade-wasm');
    expect(result.parts).toHaveLength(1);
    expect(result.totalVolumeMm3).toBeCloseTo(80 * 32 * 54, 1);
    expect(result.parts[0]?.faceRanges.length).toBe(6);
    expect(result.parts[0]?.edges.length).toBe(12);
  });

  it('subtracts cylinder from block accurately and updates volume on parameter change', async () => {
    const doc = createBlockWithHoleDocument();
    const res1 = await kernel.buildScene(resolveCadDocument(doc, 1));
    const expected1 = 80 * 32 * 54 - Math.PI * 10 * 10 * 32;
    expect(res1.totalVolumeMm3).toBeCloseTo(expected1, 0);

    const updated = updateParameterValue(doc, 'holeDiameter', 30);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;

    const res2 = await kernel.buildScene(resolveCadDocument(updated.data, 2));
    const expected2 = 80 * 32 * 54 - Math.PI * 15 * 15 * 32;
    expect(res2.totalVolumeMm3).toBeCloseTo(expected2, 0);
  });

  it('supports sphere, boolean union, extrude, revolve, chamfer, and shell', async () => {
    const doc: CadDocument = {
      schemaVersion: 2,
      id: 'test-ops-suite',
      name: 'Sada operací',
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'sph',
          name: 'Koule',
          kind: 'sphere',
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          material: 'brass',
          radius: 10,
          widthSegments: 24,
          heightSegments: 16,
        },
        {
          id: 'ext',
          name: 'Vysunutí',
          kind: 'extrude',
          position: [40, 0, 0],
          rotationDeg: [0, 0, 0],
          material: 'steel-machined',
          profile: [[0, 0], [20, 0], [20, 10], [0, 10]],
          height: 15,
        },
        {
          id: 'rev',
          name: 'Rotace',
          kind: 'revolve',
          position: [90, 0, 0],
          rotationDeg: [0, 0, 0],
          material: 'steel-anodized',
          profile: [[5, 0], [10, 0], [10, 10], [5, 10]],
          angleDeg: 360,
        },
        {
          id: 'box-ch',
          name: 'Kvádr ke sražení',
          kind: 'box',
          position: [-50, 10, 0],
          rotationDeg: [0, 0, 0],
          material: 'aluminum-brushed',
          width: 40,
          height: 20,
          depth: 30,
        },
        {
          id: 'ch',
          name: 'Chamfer',
          kind: 'chamfer',
          targetId: 'box-ch',
          distance: 2,
          edgeRefs: [{ entityId: 'selector:outer-top', expectedKind: 'edge' }],
        },
        {
          id: 'box-sh',
          name: 'Kvádr ke skořepině',
          kind: 'box',
          position: [-110, 10, 0],
          rotationDeg: [0, 0, 0],
          material: 'polymer-slate',
          width: 40,
          height: 20,
          depth: 40,
        },
        {
          id: 'sh',
          name: 'Shell',
          kind: 'shell',
          targetId: 'box-sh',
          thickness: 2,
          openFaceRefs: [{ entityId: 'selector:top', expectedKind: 'face' }],
        },
      ],
    };

    const res = await kernel.buildScene(resolveCadDocument(doc, 1));
    const sph = res.parts.find((p) => p.partId === 'sph');
    const ext = res.parts.find((p) => p.partId === 'ext');
    const rev = res.parts.find((p) => p.partId === 'rev');
    const ch = res.parts.find((p) => p.partId === 'ch');
    const sh = res.parts.find((p) => p.partId === 'sh');

    expect(sph?.volumeMm3).toBeCloseTo((4 / 3) * Math.PI * 1000, 0);
    expect(ext?.volumeMm3).toBeCloseTo(20 * 10 * 15, 0);
    expect(rev?.volumeMm3).toBeCloseTo(Math.PI * (100 - 25) * 10, 0);
    expect(ch && ch.volumeMm3 < 40 * 20 * 30).toBe(true);
    expect(sh && sh.volumeMm3 < 40 * 20 * 40 * 0.5).toBe(true);
  });

  it('fillet survives parameter resize and reuses unchanged prefix via incremental cache', async () => {
    const doc = createBlockWithHoleFilletedDocument();
    const res1 = await kernel.buildScene(resolveCadDocument(doc, 1));
    expect(res1.parts).toHaveLength(1);
    const unfilletedVol1 = 80 * 32 * 54 - Math.PI * 10 * 10 * 32;
    expect(res1.totalVolumeMm3).toBeLessThan(unfilletedVol1);

    // Změníme jen poslední prvek (vypneme fillet) -> první 3 prvky musí přijít z cache!
    const toggled = toggleFeatureEnabled(doc, 'top-edge-fillet', false);
    const resCached = await kernel.buildScene(resolveCadDocument(toggled, 2));
    expect(resCached.cacheStats?.reusedFeatures).toBe(3);
    expect(resCached.cacheStats?.rebuiltFeatures).toBe(1);
    expect(resCached.totalVolumeMm3).toBeCloseTo(unfilletedVol1, 0);

    // Znovu zapneme fillet a zvětšíme šířku i hloubku -> persistentní selektor hran přežije!
    const resized = updateParameterValue(doc, 'width', 120);
    expect(resized.ok).toBe(true);
    if (!resized.ok) return;
    const resResized = await kernel.buildScene(resolveCadDocument(resized.data, 3));
    const unfilletedResized = 120 * 32 * 54 - Math.PI * 10 * 10 * 32;
    expect(resResized.totalVolumeMm3).toBeLessThan(unfilletedResized);
  });

  it('exports and re-imports STEP B-Rep preserving volume, and exports IGES', async () => {
    const doc: CadDocument = {
      schemaVersion: 2,
      id: 'test-exchange',
      name: 'Exchange Box',
      units: 'mm',
      parameters: {},
      features: [
        {
          id: 'bx',
          name: 'Box',
          kind: 'box',
          position: [0, 10, 0],
          rotationDeg: [0, 0, 0],
          material: 'aluminum-brushed',
          width: 40,
          height: 20,
          depth: 30,
        },
      ],
    };

    const resolved = resolveCadDocument(doc, 1);
    const stepText = await kernel.exportStep(resolved);
    expect(stepText.startsWith('ISO-10303-21')).toBe(true);

    const reimported = await kernel.importStep(stepText, 'RoundTrip');
    expect(reimported.totalVolumeMm3).toBeCloseTo(24000, 0);

    const igesText = await kernel.exportIges(resolved);
    expect(igesText.length).toBeGreaterThan(200);
  });
});
