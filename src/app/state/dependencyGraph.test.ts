import { describe, expect, it } from 'vitest';
import { UnifiedDependencyGraph, assertAcyclicGraph, type DagNode } from './dependencyGraph';

function makePipelineNodes(dxfApprox: boolean): DagNode[] {
  return [
    {
      id: 'src-dxf',
      kind: 'source',
      label: 'Profil COR-6022.dxf',
      dependsOn: [],
      payload: { file: 'COR-6022.dxf', mode: dxfApprox ? 'equivalent' : 'contour' },
      approximate: dxfApprox,
      provenance: { sourceName: 'COR-6022.dxf', sourceHash: dxfApprox ? 'aaaa1111' : 'bbbb2222' },
    },
    {
      id: 'param-width',
      kind: 'parameter',
      label: 'Šířka okna',
      dependsOn: [],
      payload: { widthMm: 1200 },
      approximate: false,
      provenance: {},
    },
    {
      id: 'param-unrelated',
      kind: 'parameter',
      label: 'Barva laku',
      dependsOn: [],
      payload: { ral: 'RAL 7016' },
      approximate: false,
      provenance: {},
    },
    {
      id: 'res-mass',
      kind: 'result',
      label: 'Hmotnost sestavy',
      dependsOn: ['src-dxf', 'param-width'],
      payload: {},
      approximate: false,
      provenance: { engineVersion: '1.0.0' },
    },
    {
      id: 'res-sim',
      kind: 'result',
      label: 'Simulace',
      dependsOn: ['res-mass'],
      payload: {},
      approximate: false,
      provenance: { engineVersion: '0.1.0' },
    },
    {
      id: 'res-cut',
      kind: 'result',
      label: 'Řezný plán',
      dependsOn: ['res-mass'],
      payload: {},
      approximate: false,
      provenance: { engineVersion: '1.0.0' },
    },
    {
      id: 'res-gcode',
      kind: 'result',
      label: 'G-kód',
      dependsOn: ['res-cut'],
      payload: {},
      approximate: false,
      provenance: { engineVersion: '1.0.0' },
    },
    {
      id: 'res-paint',
      kind: 'result',
      label: 'Spotřeba barvy',
      dependsOn: ['param-unrelated'],
      payload: {},
      approximate: false,
      provenance: { engineVersion: '1.0.0' },
    },
  ];
}

describe('app/state/dependencyGraph (KROK 13)', () => {
  it('odhalí cyklus v grafu s jasnou českou chybou', () => {
    const cyclic: Record<string, DagNode> = {
      a: { id: 'a', kind: 'parameter', label: 'A', dependsOn: ['b'], payload: {}, approximate: false, provenance: {} },
      b: { id: 'b', kind: 'parameter', label: 'B', dependsOn: ['c'], payload: {}, approximate: false, provenance: {} },
      c: { id: 'c', kind: 'parameter', label: 'C', dependsOn: ['a'], payload: {}, approximate: false, provenance: {} },
    };
    expect(() => assertAcyclicGraph(cyclic)).toThrow(/cyklus/i);
  });

  it('šíří approximate grafem, odebere ho po přechodu na přesný DXF a zastará jen potomky', async () => {
    const graph = new UnifiedDependencyGraph(makePipelineNodes(true), 'Revize 1 (approximate)');
    const rev1 = graph.getActiveRevision();
    expect(rev1.effectiveApproximateByNode['res-mass']).toBe(true);
    expect(rev1.effectiveApproximateByNode['res-sim']).toBe(true);
    expect(rev1.effectiveApproximateByNode['res-gcode']).toBe(true);
    expect(rev1.effectiveApproximateByNode['res-paint']).toBe(false);

    // Přepočet všech výsledků -> cache miss
    const r1 = await graph.recomputeNodes(
      ['res-mass', 'res-sim', 'res-cut', 'res-gcode', 'res-paint'],
      async (node, approx) => `${node.id}:${approx ? 'approx' : 'exact'}`,
    );
    expect(r1.computedNodeIds).toHaveLength(5);
    expect(r1.cacheHits).toHaveLength(0);

    // Opakovaný přepočet -> cache hit
    const r1Hit = await graph.recomputeNodes(
      ['res-mass', 'res-sim'],
      async (node) => node.id,
    );
    expect(r1Hit.computedNodeIds).toHaveLength(0);
    expect(r1Hit.cacheHits).toEqual(['res-mass', 'res-sim']);

    // Změna DXF na přesnou konturu -> zastará jen potomky, res-paint zůstane current!
    const { revision: rev2, staledNodeIds } = graph.updateNode(
      {
        ...rev1.nodes['src-dxf']!,
        payload: { file: 'COR-6022.dxf', mode: 'contour' },
        approximate: false,
        provenance: { sourceName: 'COR-6022.dxf', sourceHash: 'bbbb2222' },
      },
      'Import přesného DXF',
    );
    expect([...staledNodeIds].sort()).toEqual(['res-cut', 'res-gcode', 'res-mass', 'res-sim']);
    expect(rev2.nodeStatuses['res-paint']).toBe('current');
    expect(rev2.effectiveApproximateByNode['res-gcode']).toBe(false);

    // Návrat k revizi 1 obnoví výsledky z cache a stav approximate
    const rolled = graph.checkoutRevision(rev1.revisionHash);
    expect(rolled.nodeStatuses['res-gcode']).toBe('current');
    expect(rolled.effectiveApproximateByNode['res-gcode']).toBe(true);

    // Větvení bez ztráty historie
    graph.branchFrom(rev1.revisionHash, 'varianta-sirka-1500');
    const { revision: branchRev } = graph.updateNode({
      ...rev1.nodes['param-width']!,
      payload: { widthMm: 1500 },
    });
    expect(branchRev.branchName).toBe('varianta-sirka-1500');
    expect(graph.listRevisions().length).toBeGreaterThanOrEqual(3);
  });

  it('resetToLastValidBaseline přeruší běžící přepočet, vyčistí dirty stavy a obnoví validní topologii', async () => {
    const graph = new UnifiedDependencyGraph(makePipelineNodes(false), 'Validní základ');
    const baseRev = graph.getActiveRevision();

    // Změníme parametr, čímž se potomci označí jako stale (dirty)
    const { revision: dirtyRev } = graph.updateNode(
      {
        ...baseRev.nodes['param-width']!,
        payload: { widthMm: 1800 },
      },
      'Změna šířky',
    );
    expect(dirtyRev.nodeStatuses['res-mass']).toBe('stale');

    // Spustíme asynchronní přepočet, který bude během běhu přerušen resetem
    let resolvePending!: (val: string) => void;
    const pendingPromise = graph.recomputeNodes(['res-mass', 'res-sim'], async (node) => {
      if (node.id === 'res-mass') {
        return new Promise<string>((resolve) => {
          resolvePending = resolve;
        });
      }
      return 'done';
    });

    expect(graph.getPendingTransactionCount()).toBeGreaterThanOrEqual(1);

    const reset = graph.resetToLastValidBaseline();
    expect(reset.abortedActiveRecalculation).toBe(true);
    expect(reset.clearedTransactionCount).toBeGreaterThanOrEqual(1);
    expect(reset.clearedDirtyNodeIds).toEqual(
      expect.arrayContaining(['res-mass', 'res-sim', 'res-cut', 'res-gcode']),
    );
    expect(reset.topologicalOrder.indexOf('param-width')).toBeLessThan(
      reset.topologicalOrder.indexOf('res-mass'),
    );
    expect(graph.getPendingTransactionCount()).toBe(0);
    expect(reset.revision.nodeStatuses['res-mass']).toBe('uncomputed');
    expect(reset.revision.nodeStatuses['param-width']).toBe('current');

    // Dokončení přerušené úlohy nesmí přepsat čistý stav po resetu na 'cancelled'
    resolvePending('late-value');
    const abortedOutcome = await pendingPromise;
    expect(abortedOutcome.cancelled).toBe(true);
    expect(graph.getActiveRevision().nodeStatuses['res-mass']).toBe('uncomputed');
  });
});
